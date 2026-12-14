-- DESIGN ONLY: transactional rehearsal, no production migration or grants.
BEGIN;
CREATE TABLE public.interpreter_online_cursor (
  interpreter_id integer PRIMARY KEY REFERENCES public.interpreters(id) ON DELETE CASCADE,
  last_observed_at timestamptz
);
CREATE TABLE public.interpreter_online_month (
  interpreter_id integer NOT NULL REFERENCES public.interpreters(id) ON DELETE CASCADE,
  period_start date NOT NULL CHECK (extract(day FROM period_start)=1),
  observed_ms bigint NOT NULL DEFAULT 0 CHECK (observed_ms BETWEEN 0 AND 2678400000),
  observation_count bigint NOT NULL DEFAULT 0 CHECK (observation_count >= 0),
  PRIMARY KEY (interpreter_id, period_start)
);
ALTER TABLE public.interpreter_online_cursor ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interpreter_online_month ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.interpreter_online_cursor, public.interpreter_online_month
  FROM PUBLIC, anon, authenticated, service_role;

-- Future trusted backend only; never grant browser/client execution.
-- Pass the same server-issued receipt timestamp on a retry. Out-of-order
-- arrivals are discarded conservatively, never charged a second time.
CREATE FUNCTION public.record_interpreter_online_observation(p_interpreter_id integer, p_received_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  stamp timestamptz;
  previous_stamp timestamptz;
  month_start date;
  segment_start timestamptz;
  segment_end timestamptz;
  boundary timestamptz;
  elapsed_ms bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Presence requires read committed';
  END IF;
  IF p_received_at IS NULL OR NOT isfinite(p_received_at)
    OR p_received_at < '2001-01-01 04:00:00+00'::timestamptz
    OR p_received_at > clock_timestamp() THEN
    RAISE EXCEPTION 'Invalid server observation' USING ERRCODE='22023';
  END IF;
  stamp := date_trunc('milliseconds', p_received_at);
  INSERT INTO public.interpreter_online_cursor(interpreter_id)
    VALUES(p_interpreter_id) ON CONFLICT DO NOTHING;
  SELECT last_observed_at INTO STRICT previous_stamp
    FROM public.interpreter_online_cursor WHERE interpreter_id=p_interpreter_id FOR UPDATE;
  IF previous_stamp IS NOT NULL AND stamp <= previous_stamp THEN RETURN false; END IF;

  month_start := date_trunc('month', stamp AT TIME ZONE 'America/Santo_Domingo')::date;
  INSERT INTO public.interpreter_online_month(interpreter_id,period_start,observation_count)
    VALUES(p_interpreter_id,month_start,1)
    ON CONFLICT(interpreter_id,period_start) DO UPDATE
      SET observation_count=interpreter_online_month.observation_count+1;

  IF previous_stamp IS NOT NULL AND stamp-previous_stamp <= interval '90 seconds' THEN
    segment_start := previous_stamp;
    WHILE segment_start < stamp LOOP
      month_start := date_trunc('month', segment_start AT TIME ZONE 'America/Santo_Domingo')::date;
      boundary := (month_start + interval '1 month') AT TIME ZONE 'America/Santo_Domingo';
      segment_end := least(stamp,boundary);
      elapsed_ms := (extract(epoch FROM (segment_end-segment_start))*1000)::bigint;
      INSERT INTO public.interpreter_online_month(interpreter_id,period_start,observed_ms)
        VALUES(p_interpreter_id,month_start,elapsed_ms)
        ON CONFLICT(interpreter_id,period_start) DO UPDATE
          SET observed_ms=interpreter_online_month.observed_ms+EXCLUDED.observed_ms;
      segment_start := segment_end;
    END LOOP;
  END IF;
  UPDATE public.interpreter_online_cursor SET last_observed_at=stamp WHERE interpreter_id=p_interpreter_id;
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.record_interpreter_online_observation(integer,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
-- No policies, activation, backfill or privileged runtime grants.
ROLLBACK;
