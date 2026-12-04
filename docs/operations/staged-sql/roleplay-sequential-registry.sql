-- DESIGN PROPOSAL ONLY. Never execute against production or add to active
-- migrations. No grants, backfill, routes or activation are authorized.
-- Requires isolated PostgreSQL validation and explicit retention/deletion review.
BEGIN;

CREATE TABLE public.roleplay_projects (
  id UUID PRIMARY KEY,
  created_by TEXT NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 256),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.roleplay_project_versions (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.roleplay_projects(id) ON DELETE RESTRICT,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  part_count INTEGER NOT NULL CHECK (part_count BETWEEN 1 AND 500),
  manifest_digest TEXT NOT NULL CHECK (manifest_digest ~ '^[a-f0-9]{64}$'),
  sealed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, version_number),
  UNIQUE (id, sealed)
);

CREATE TABLE public.roleplay_project_parts (
  version_id UUID NOT NULL REFERENCES public.roleplay_project_versions(id) ON DELETE RESTRICT,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 500),
  part_digest TEXT NOT NULL CHECK (part_digest ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (version_id, part_number),
  UNIQUE (version_id, part_digest),
  UNIQUE (version_id, part_number, part_digest)
);

-- Only a complete, contiguous version can be sealed. Version metadata
-- never changes; parts cannot be added after sealing. All writes serialize
-- on the parent version row. Digest correctness still needs a server adapter.
CREATE FUNCTION public.guard_sequential_project_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.sealed THEN RAISE EXCEPTION 'Version must be assembled before sealing' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Version deletion requires approved retention operation' USING ERRCODE='23514'; END IF;
  IF OLD.sealed OR NOT NEW.sealed OR
      (NEW.id, NEW.project_id, NEW.version_number, NEW.part_count, NEW.manifest_digest, NEW.created_at)
      IS DISTINCT FROM
      (OLD.id, OLD.project_id, OLD.version_number, OLD.part_count, OLD.manifest_digest, OLD.created_at) THEN
    RAISE EXCEPTION 'Only sealing an unchanged draft version is permitted' USING ERRCODE='23514';
  END IF;
  IF (SELECT count(*) FROM public.roleplay_project_parts WHERE version_id=OLD.id) <> OLD.part_count OR
     EXISTS (SELECT 1 FROM public.roleplay_project_parts WHERE version_id=OLD.id AND part_number>OLD.part_count) THEN
    RAISE EXCEPTION 'Version parts are incomplete' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;

CREATE TRIGGER roleplay_project_version_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.roleplay_project_versions
FOR EACH ROW EXECUTE FUNCTION public.guard_sequential_project_version();

CREATE FUNCTION public.guard_sequential_project_part() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
DECLARE parent_sealed BOOLEAN; parent_count INTEGER;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Project parts are immutable' USING ERRCODE='23514'; END IF;
  SELECT sealed, part_count INTO parent_sealed, parent_count
    FROM public.roleplay_project_versions WHERE id=NEW.version_id FOR UPDATE;
  IF NOT FOUND OR parent_sealed OR NEW.part_number>parent_count THEN
    RAISE EXCEPTION 'Cannot add part to this version' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;

CREATE TRIGGER roleplay_project_part_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.roleplay_project_parts
FOR EACH ROW EXECUTE FUNCTION public.guard_sequential_project_part();

-- Declarative ownership prevents later legacy UPDATEs (including concurrent
-- changes at higher isolation) from detaching a bound session. Candidate
-- precedence is preserved even when a provisional interpreter ID exists.
-- STORED generated column can rewrite the existing table: assess lock/disk
-- costs before considering any actual migration.
ALTER TABLE public.roleplay_sessions ADD COLUMN sequential_owner_key TEXT
  GENERATED ALWAYS AS (CASE WHEN recruitment_candidate_id IS NOT NULL
    THEN 'candidate:' || recruitment_candidate_id::text
    WHEN interpreter_id IS NOT NULL THEN 'interpreter:' || interpreter_id::text
    ELSE NULL END) STORED;
ALTER TABLE public.roleplay_sessions ADD CONSTRAINT roleplay_session_sequential_owner_key
  UNIQUE (id, sequential_owner_key);

CREATE TABLE public.roleplay_project_assignments (
  session_id TEXT PRIMARY KEY REFERENCES public.roleplay_sessions(id) ON DELETE RESTRICT,
  version_id UUID NOT NULL,
  version_sealed BOOLEAN NOT NULL DEFAULT TRUE CHECK (version_sealed),
  part_number INTEGER NOT NULL,
  part_digest TEXT NOT NULL,
  candidate_id INTEGER REFERENCES public.recruitment_candidates(id) ON DELETE RESTRICT,
  interpreter_id INTEGER REFERENCES public.interpreters(id) ON DELETE RESTRICT,
  owner_key TEXT GENERATED ALWAYS AS (CASE WHEN candidate_id IS NOT NULL
    THEN 'candidate:' || candidate_id::text
    WHEN interpreter_id IS NOT NULL THEN 'interpreter:' || interpreter_id::text
    ELSE NULL END) STORED NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (num_nonnulls(candidate_id, interpreter_id)=1),
  FOREIGN KEY (session_id, owner_key) REFERENCES public.roleplay_sessions(id, sequential_owner_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (version_id, version_sealed) REFERENCES public.roleplay_project_versions(id, sealed) ON DELETE RESTRICT,
  FOREIGN KEY (version_id, part_number, part_digest) REFERENCES public.roleplay_project_parts(version_id, part_number, part_digest) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX roleplay_project_candidate_part_key
ON public.roleplay_project_assignments(candidate_id,version_id,part_number) WHERE candidate_id IS NOT NULL;
CREATE UNIQUE INDEX roleplay_project_interpreter_part_key
ON public.roleplay_project_assignments(interpreter_id,version_id,part_number) WHERE interpreter_id IS NOT NULL;
CREATE INDEX roleplay_project_assignment_part_idx
ON public.roleplay_project_assignments(version_id,part_number,part_digest);

-- Verify the existing session's authoritative owner when binding. Legacy
-- candidate-owned sessions may also have interpreter_id; candidate wins.
-- The composite foreign key additionally prevents later changes of effective owner.
CREATE FUNCTION public.guard_sequential_project_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
DECLARE owner_candidate INTEGER; owner_interpreter INTEGER;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Assignment identity is immutable' USING ERRCODE='23514'; END IF;
  SELECT recruitment_candidate_id, interpreter_id INTO owner_candidate, owner_interpreter
    FROM public.roleplay_sessions WHERE id=NEW.session_id FOR UPDATE;
  IF NOT FOUND OR (NEW.candidate_id IS NOT NULL AND NEW.candidate_id IS DISTINCT FROM owner_candidate)
    OR (NEW.interpreter_id IS NOT NULL AND (owner_candidate IS NOT NULL OR NEW.interpreter_id IS DISTINCT FROM owner_interpreter)) THEN
    RAISE EXCEPTION 'Assignment owner mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER roleplay_project_assignment_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.roleplay_project_assignments
FOR EACH ROW EXECUTE FUNCTION public.guard_sequential_project_assignment();

-- No public policies or client grants. Explicit runtime grants and owner/
-- bypass-RLS/default ACL checks are separate, mandatory rollout work.
ALTER TABLE public.roleplay_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_project_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_project_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roleplay_project_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roleplay_projects, public.roleplay_project_versions,
  public.roleplay_project_parts, public.roleplay_project_assignments FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_sequential_project_version(),
  public.guard_sequential_project_part(), public.guard_sequential_project_assignment() FROM PUBLIC;

-- Revoke direct grants from standard Supabase client roles if present.
-- Memberships, other custom roles and owner/bypass access still require audit.
DO $acl$
DECLARE role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.roleplay_projects, public.roleplay_project_versions, public.roleplay_project_parts, public.roleplay_project_assignments FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.guard_sequential_project_version(), public.guard_sequential_project_part(), public.guard_sequential_project_assignment() FROM %I',role_name);
    END IF;
  END LOOP;
END
$acl$;

-- Deliberately roll back even if opened accidentally in psql. To test,
-- an isolated fixture harness must explicitly replace this final rollback.
ROLLBACK;
