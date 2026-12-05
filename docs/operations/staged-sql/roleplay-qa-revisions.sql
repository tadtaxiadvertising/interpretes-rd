-- DESIGN ONLY. Not an active migration; no production execution authorized.
BEGIN;

-- Integer hundredths of 0..10 dimensions, in canonical roleplay order.
-- Returns hundredths of 0..100 total, exact positive half-up rounding.
CREATE FUNCTION public.roleplay_revision_total(d INTEGER[], critical BOOLEAN)
RETURNS INTEGER LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $score$
  SELECT CASE WHEN array_ndims(d)=1 AND array_lower(d,1)=1 AND cardinality(d)=5
    AND array_position(d,NULL) IS NULL
    AND 0 <= ALL(d) AND 1000 >= ALL(d)
    THEN CASE WHEN critical THEN 0
      ELSE (35*d[1]+40*d[2]+15*d[3]+5*d[4]+5*d[5]+5)/10 END
    ELSE NULL END
$score$;

-- The composite FK prevents a linked original from being detached or deleted.
-- Evaluate retention, lock cost and legacy deletion compatibility before rollout.
ALTER TABLE public.roleplay_sessions ADD CONSTRAINT roleplay_revision_session_qa_key
  UNIQUE(id,qa_score_id);

-- A persisted freeze bit makes the original-row protection independent of
-- a possibly stale MVCC snapshot of the revision table. It changes the row
-- version at the first accepted revision. A direct privileged early freeze
-- fails safe (denial of mutation); authorization/grants remain rollout work.
ALTER TABLE public.qa_scores ADD COLUMN roleplay_revision_frozen BOOLEAN NOT NULL DEFAULT FALSE;

CREATE FUNCTION public.guard_roleplay_revision_original() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF OLD.roleplay_revision_frozen THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'Original roleplay QA is frozen' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.roleplay_revision_frozen AND
      (to_jsonb(NEW)-'roleplay_revision_frozen') IS DISTINCT FROM
      (to_jsonb(OLD)-'roleplay_revision_frozen') THEN
    RAISE EXCEPTION 'Freezing must preserve original QA' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_revision_original_guard BEFORE UPDATE
  ON public.qa_scores FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_revision_original();
-- Also check the final row after other BEFORE UPDATE triggers have run.
CREATE TRIGGER roleplay_revision_original_final_guard AFTER UPDATE
  ON public.qa_scores FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_revision_original();

CREATE TABLE public.roleplay_qa_revisions (
  session_id TEXT NOT NULL,
  original_qa_id INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  request_id UUID NOT NULL UNIQUE,
  requested_by TEXT NOT NULL CHECK(length(btrim(requested_by)) BETWEEN 1 AND 256),
  approved_by TEXT NOT NULL CHECK(length(btrim(approved_by)) BETWEEN 1 AND 256),
  reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
  formula_version TEXT NOT NULL CHECK(formula_version='roleplay-decimal-v2'),
  before_dimensions INTEGER[] NOT NULL,
  before_critical BOOLEAN NOT NULL,
  before_total INTEGER NOT NULL,
  after_dimensions INTEGER[] NOT NULL,
  after_critical BOOLEAN NOT NULL,
  after_total INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(session_id,revision),
  FOREIGN KEY(session_id,original_qa_id)
    REFERENCES public.roleplay_sessions(id,qa_score_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY(original_qa_id) REFERENCES public.qa_scores(id) ON DELETE RESTRICT,
  CHECK(btrim(requested_by)<>btrim(approved_by)),
  CHECK(public.roleplay_revision_total(before_dimensions,before_critical) IS NOT NULL
    AND before_total=public.roleplay_revision_total(before_dimensions,before_critical)),
  CHECK(public.roleplay_revision_total(after_dimensions,after_critical) IS NOT NULL
    AND after_total=public.roleplay_revision_total(after_dimensions,after_critical)),
  CHECK((before_total>=7000)=(after_total>=7000)),
  CHECK((before_dimensions,before_critical) IS DISTINCT FROM (after_dimensions,after_critical))
);

CREATE FUNCTION public.guard_roleplay_qa_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
DECLARE linked_qa INTEGER; linked_status TEXT; q public.qa_scores%ROWTYPE;
  first_revision public.roleplay_qa_revisions%ROWTYPE;
  prior public.roleplay_qa_revisions%ROWTYPE;
  original_dimensions INTEGER[];
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'Roleplay QA revision history is immutable' USING ERRCODE='23514';
  END IF;
  -- Match the retry lock order: session then QA. This does not replace
  -- future recipient locks, eligibility, authorization or reconciliation.
  SELECT qa_score_id,status::text INTO linked_qa,linked_status
    FROM public.roleplay_sessions WHERE id=NEW.session_id FOR UPDATE;
  IF NOT FOUND OR linked_qa IS DISTINCT FROM NEW.original_qa_id OR linked_status<>'EVALUATED' THEN
    RAISE EXCEPTION 'Original roleplay QA link unavailable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO q FROM public.qa_scores WHERE id=linked_qa FOR UPDATE;
  IF NOT FOUND OR q.production_log_id IS NOT NULL OR q.critical_error IS NULL OR q.total_score IS NULL THEN
    RAISE EXCEPTION 'Original roleplay QA evidence unavailable' USING ERRCODE='23514';
  END IF;
  original_dimensions := ARRAY[(q.protocol_score*100)::integer,(q.interpretation_score*100)::integer,
    (q.language_score*100)::integer,(q.service_score*100)::integer,(q.technical_score*100)::integer];
  IF public.roleplay_revision_total(original_dimensions,q.critical_error) IS DISTINCT FROM (q.total_score*100)::integer THEN
    RAISE EXCEPTION 'Original roleplay QA score inconsistent' USING ERRCODE='23514';
  END IF;
  SELECT * INTO prior FROM public.roleplay_qa_revisions
    WHERE session_id=NEW.session_id ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN
    IF NEW.revision<>1 OR (NEW.before_dimensions,NEW.before_critical,NEW.before_total)
      IS DISTINCT FROM (original_dimensions,q.critical_error,(q.total_score*100)::integer) THEN
      RAISE EXCEPTION 'First revision must match original evidence' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO first_revision FROM public.roleplay_qa_revisions WHERE session_id=NEW.session_id AND revision=1;
    IF NOT FOUND OR (first_revision.before_dimensions,first_revision.before_critical,first_revision.before_total)
      IS DISTINCT FROM (original_dimensions,q.critical_error,(q.total_score*100)::integer)
      OR NEW.revision<>prior.revision+1
      OR (NEW.before_dimensions,NEW.before_critical,NEW.before_total)
      IS DISTINCT FROM (prior.after_dimensions,prior.after_critical,prior.after_total) THEN
      RAISE EXCEPTION 'Revision chain or original evidence mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  -- Do not mutate QA in a BEFORE INSERT trigger: ON CONFLICT DO NOTHING
  -- can skip the actual insertion without rolling back BEFORE side effects.
  RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_qa_revision_guard BEFORE INSERT OR UPDATE OR DELETE
  ON public.roleplay_qa_revisions FOR EACH ROW EXECUTE FUNCTION public.guard_roleplay_qa_revision();

-- Only a row actually inserted may freeze its original. The BEFORE guard
-- already holds session and QA locks through the transaction. Any failure
-- of this AFTER trigger rolls back the inserted revision as well.
CREATE FUNCTION public.freeze_roleplay_revision_original() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $freeze$
DECLARE original public.qa_scores%ROWTYPE;
  frozen public.qa_scores%ROWTYPE;
BEGIN
  SELECT * INTO original FROM public.qa_scores WHERE id=NEW.original_qa_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original QA unavailable at freeze' USING ERRCODE='23514';
  END IF;
  IF NOT original.roleplay_revision_frozen THEN
    UPDATE public.qa_scores SET roleplay_revision_frozen=TRUE WHERE id=original.id
      RETURNING * INTO frozen;
    IF NOT FOUND OR frozen.roleplay_revision_frozen IS DISTINCT FROM true OR
      (to_jsonb(frozen)-'roleplay_revision_frozen') IS DISTINCT FROM
      (to_jsonb(original)-'roleplay_revision_frozen') THEN
      RAISE EXCEPTION 'Freezing must preserve original QA' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END
$freeze$;
CREATE TRIGGER roleplay_qa_revision_freeze AFTER INSERT
  ON public.roleplay_qa_revisions FOR EACH ROW EXECUTE FUNCTION public.freeze_roleplay_revision_original();

ALTER TABLE public.roleplay_qa_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_qa_revisions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.roleplay_revision_total(INTEGER[],BOOLEAN),public.guard_roleplay_qa_revision(),public.guard_roleplay_revision_original(),public.freeze_roleplay_revision_original() FROM PUBLIC;
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_qa_revisions FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.roleplay_revision_total(INTEGER[],BOOLEAN),public.guard_roleplay_qa_revision(),public.guard_roleplay_revision_original(),public.freeze_roleplay_revision_original() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- No grants, actual writes, backfill or activation. Fixture harness only may
-- replace the final rollback in a dedicated disposable database.
ROLLBACK;
