#!/usr/bin/env bash
# CI-only. Fresh network-disabled postgres:16 container; no mounted DB or secrets.
set -Eeuo pipefail
umask 077
if [[ "${CI:-}" != true || "${NODE_ENV:-}" == production || "${CI_OUTBOX_RESTORE:-}" != true || "$(id -u)" != 0 || ! -x "$(command -v gosu)" ]]; then
  echo 'Disposable outbox restore container required.' >&2
  exit 1
fi
tmp="$(mktemp -d /tmp/ci-outbox-restore.XXXXXXXX)"
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -f "$tmp/data/postmaster.pid" ]]; then
    gosu postgres pg_ctl -D "$tmp/data" -m fast -w stop >/dev/null 2>&1 || status=1
  fi
  rm -rf -- "$tmp" || status=1
  exit "$status"
}
trap cleanup EXIT
mkdir "$tmp/socket"
chown -R postgres:postgres "$tmp"
chmod 700 "$tmp/socket"
gosu postgres initdb -D "$tmp/data" --auth-local=trust --auth-host=reject --no-locale --encoding=UTF8 >/dev/null
gosu postgres pg_ctl -D "$tmp/data" -l "$tmp/server.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$tmp/socket -c unix_socket_permissions=0700" -w start >/dev/null
unset PGSERVICE PGSERVICEFILE PGPASSWORD PGPASSFILE PGHOSTADDR PGOPTIONS PGSSLMODE
export PGHOST="$tmp/socket" PGPORT=5432 PGUSER=postgres PGDATABASE=postgres PGTZ=UTC
query() { psql -X -q -v ON_ERROR_STOP=1 -d "$1" "${@:2}"; }
[[ "$(query postgres -Atc "SELECT current_setting('server_version_num')::int / 10000")" == 16 ]]
[[ "$(query postgres -Atc "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses') = ''")" == t ]]
query postgres <<'SQL'
CREATE ROLE ci_restore_owner NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS;
CREATE ROLE ci_restore_consumer NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS;
CREATE ROLE ci_restore_legacy NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS;
SQL
for database in ci_outbox_source ci_outbox_restored ci_outbox_rejected; do
  createdb --template=template0 "$database"
  query postgres -c "REVOKE CONNECT ON DATABASE $database FROM PUBLIC"
done
query ci_outbox_source <<'SQL'
CREATE SCHEMA ci_audio_outbox;
CREATE TABLE ci_audio_outbox.activation (
 singleton boolean PRIMARY KEY CHECK(singleton), mode text NOT NULL CHECK(mode IN ('PAUSED','OUTBOX')),
 generation bigint NOT NULL CHECK(generation>0), irreversible boolean NOT NULL CHECK(irreversible)
);
INSERT INTO ci_audio_outbox.activation VALUES(true,'OUTBOX',41,true);
CREATE TABLE ci_audio_outbox.events (
 event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event_uuid uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 job_id text NOT NULL, failed_at timestamptz NOT NULL, delivered_at timestamptz
);
CREATE INDEX ci_pending ON ci_audio_outbox.events(event_id) WHERE delivered_at IS NULL;
CREATE TABLE public.user_profiles(id uuid PRIMARY KEY, role text NOT NULL);
INSERT INTO public.user_profiles VALUES ('123e4567-e89b-42d3-a456-426614174000','admin'),
 ('48fb69c9-2ea0-497b-b599-bfd1845ea812','ADMIN'),('123e4567-e89b-42d3-a456-426614174001','interpreter');
CREATE TABLE public.notifications(
 id text PRIMARY KEY,user_id uuid NOT NULL REFERENCES public.user_profiles(id),
 title text NOT NULL,message text NOT NULL,category text NOT NULL,type text NOT NULL,link text NOT NULL,
 is_read boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
BEGIN;
CREATE FUNCTION ci_audio_outbox.deliver_restricted(p_generation bigint,p_limit integer)
RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $ci_delivery$
DECLARE
  state record;
  event record;
  recipient uuid;
  recipients uuid[];
  notice_id text;
  notice record;
  delivered text[] := ARRAY[]::text[];
  affected integer;
BEGIN
  IF p_generation IS NULL OR p_generation < 1 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid delivery bounds' USING ERRCODE = '22023';
  END IF;
  SELECT a.mode,a.generation INTO state
  FROM ci_audio_outbox.activation a WHERE a.singleton=true FOR SHARE;
  IF NOT FOUND OR state.mode <> 'OUTBOX' OR state.generation <> p_generation THEN
    RETURN delivered;
  END IF;
  SELECT array_agg(u.id ORDER BY u.id) INTO recipients
  FROM (SELECT p.id FROM public.user_profiles p WHERE lower(p.role)='admin' ORDER BY p.id LIMIT 101) u;
  IF coalesce(cardinality(recipients),0)=0 THEN RETURN delivered; END IF;
  IF cardinality(recipients)>100 THEN RAISE EXCEPTION 'Recipient budget exceeded'; END IF;
  FOR event IN
    SELECT e.event_id,e.event_uuid FROM ci_audio_outbox.events e
    WHERE e.delivered_at IS NULL ORDER BY e.event_id FOR UPDATE SKIP LOCKED LIMIT p_limit
  LOOP
    FOREACH recipient IN ARRAY recipients LOOP
      -- The components are fixed ASCII and canonical UUIDs;
      -- compact JSON matches notificationEventRow for this CI namespace.
      notice_id := encode(sha256(convert_to(format(
        '["notification-event-v1","%s","ci.roleplay.audio.outbox.v2:%s"]',
        lower(recipient::text),event.event_uuid::text
      ),'UTF8')),'hex');
      INSERT INTO public.notifications(id,user_id,title,message,category,type,link)
      VALUES(notice_id,recipient,'Procesamiento de audio fallido',
        'Una conversión agotó sus intentos. Revisa los trabajos fallidos en la cola de audio.',
        'roleplay','error','/admin/roleplay-audio-jobs')
      ON CONFLICT(id) DO NOTHING;
      SELECT n.user_id,n.title,n.message,n.category,n.type,n.link INTO notice
      FROM public.notifications n WHERE n.id=notice_id;
      IF NOT FOUND OR notice.user_id IS DISTINCT FROM recipient
        OR notice.title IS DISTINCT FROM 'Procesamiento de audio fallido'
        OR notice.message IS DISTINCT FROM 'Una conversión agotó sus intentos. Revisa los trabajos fallidos en la cola de audio.'
        OR notice.category IS DISTINCT FROM 'roleplay'
        OR notice.type IS DISTINCT FROM 'error'
        OR notice.link IS DISTINCT FROM '/admin/roleplay-audio-jobs' THEN
        RAISE EXCEPTION 'Notification identity mismatch';
      END IF;
    END LOOP;
    UPDATE ci_audio_outbox.events e SET delivered_at=clock_timestamp()
    WHERE e.event_id=event.event_id AND e.delivered_at IS NULL;
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>1 THEN RAISE EXCEPTION 'Acknowledgement mismatch'; END IF;
    delivered := array_append(delivered,event.event_id::text);
  END LOOP;
  RETURN delivered;
END;
$ci_delivery$;
REVOKE ALL ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) FROM PUBLIC;
GRANT USAGE,CREATE ON SCHEMA ci_audio_outbox TO ci_restore_owner;
GRANT USAGE ON SCHEMA public TO ci_restore_owner;
GRANT SELECT(id,role) ON public.user_profiles TO ci_restore_owner;
GRANT SELECT,INSERT ON public.notifications TO ci_restore_owner;
GRANT SELECT,UPDATE(delivered_at) ON ci_audio_outbox.events TO ci_restore_owner;
GRANT SELECT,UPDATE(singleton) ON ci_audio_outbox.activation TO ci_restore_owner;
ALTER FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) OWNER TO ci_restore_owner;
REVOKE CREATE ON SCHEMA ci_audio_outbox FROM ci_restore_owner;
GRANT USAGE ON SCHEMA ci_audio_outbox TO ci_restore_consumer,ci_restore_legacy;
GRANT EXECUTE ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) TO ci_restore_consumer;
COMMIT;
INSERT INTO ci_audio_outbox.events(job_id,failed_at) VALUES ('ci-delivered','2026-12-10T00:00:00Z');
SET ROLE ci_restore_consumer;
SELECT ci_audio_outbox.deliver_restricted(41,1);
RESET ROLE;
UPDATE public.notifications SET is_read=true WHERE user_id='123e4567-e89b-42d3-a456-426614174000';
INSERT INTO ci_audio_outbox.events(job_id,failed_at) VALUES ('ci-pending','2026-12-10T00:01:00Z');
BEGIN;
UPDATE ci_audio_outbox.activation SET mode='PAUSED',generation=42;
REVOKE EXECUTE ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) FROM ci_restore_consumer;
COMMIT;
SQL
snapshot() {
 query "$1" -Atc "SELECT jsonb_build_object(
 'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.event_id) FROM ci_audio_outbox.events e),
 'notices',(SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) FROM public.notifications n),
 'profiles',(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.user_profiles p),
 'control',(SELECT to_jsonb(a) FROM ci_audio_outbox.activation a),
 'sequence',(SELECT jsonb_build_object('last',last_value,'called',is_called) FROM ci_audio_outbox.events_event_id_seq),
 'owner',(SELECT rolname FROM pg_proc JOIN pg_roles ON pg_proc.proowner=pg_roles.oid WHERE pg_proc.oid='ci_audio_outbox.deliver_restricted(bigint,integer)'::regprocedure),
 'definition',pg_get_functiondef('ci_audio_outbox.deliver_restricted(bigint,integer)'::regprocedure),
 'acl',(SELECT proacl::text FROM pg_proc WHERE oid='ci_audio_outbox.deliver_restricted(bigint,integer)'::regprocedure),
 'pending_index',pg_get_indexdef('ci_audio_outbox.ci_pending'::regclass)
 )::text"
}
before="$(snapshot ci_outbox_source)"
[[ "$(query ci_outbox_source -Atc 'SELECT count(*) FROM public.notifications')" == 2 ]]
[[ "$(query ci_outbox_source -Atc 'SELECT count(*) FROM ci_audio_outbox.events WHERE delivered_at IS NULL')" == 1 ]]
archive="$tmp/outbox.dump"
# Preserve database object owners and ACLs. Global NOLOGIN roles are
# separately created in this private cluster; pg_dump does not back them up.
pg_dump --format=custom --file="$archive" --dbname=ci_outbox_source
[[ -s "$archive" ]]
sha256sum "$archive" > "$tmp/outbox.sha256"
sha256sum --check --status "$tmp/outbox.sha256"
pg_restore --list "$archive" >/dev/null
pg_restore --exit-on-error --single-transaction --dbname=ci_outbox_restored "$archive"
[[ "$(snapshot ci_outbox_restored)" == "$before" ]]
[[ "$(snapshot ci_outbox_source)" == "$before" ]]
echo 'CI outbox restore: archive, rows, sequence, owners, function and ACL verified.'
query ci_outbox_restored <<'SQL'
DO $ci_check$
BEGIN
 IF has_function_privilege('ci_restore_consumer','ci_audio_outbox.deliver_restricted(bigint,integer)','EXECUTE')
 OR has_function_privilege('ci_restore_legacy','ci_audio_outbox.deliver_restricted(bigint,integer)','EXECUTE')
 OR has_table_privilege('ci_restore_consumer','public.notifications','INSERT')
 OR has_table_privilege('ci_restore_legacy','public.notifications','INSERT')
 OR has_column_privilege('ci_restore_consumer','ci_audio_outbox.events','delivered_at','UPDATE')
 OR NOT has_column_privilege('ci_restore_owner','ci_audio_outbox.events','delivered_at','UPDATE')
 OR has_table_privilege('ci_restore_owner','ci_audio_outbox.events','INSERT') THEN
   RAISE EXCEPTION 'Restored privileges mismatch';
 END IF;
END;
$ci_check$;
SQL
if query ci_outbox_restored -c 'SET ROLE ci_restore_consumer; SELECT ci_audio_outbox.deliver_restricted(42,1)' >/dev/null 2>&1; then
 echo 'Paused restored consumer unexpectedly authorized.' >&2; exit 1
fi
# A source event after the backup and a fresh restored event reuse sequence
# 3. Their UUIDs must differ. Source post-backup changes are NOT restored.
original_uuid="$(query ci_outbox_source -Atc "INSERT INTO ci_audio_outbox.events(job_id,failed_at) VALUES('ci-divergent','2026-12-10T00:02:00Z') RETURNING event_uuid")"
restored_uuid="$(query ci_outbox_restored -Atc "INSERT INTO ci_audio_outbox.events(job_id,failed_at) VALUES('ci-divergent','2026-12-10T00:02:00Z') RETURNING event_uuid")"
[[ -n "$original_uuid" && -n "$restored_uuid" && "$original_uuid" != "$restored_uuid" ]]
[[ "$(query ci_outbox_source -Atc "SELECT event_id FROM ci_audio_outbox.events WHERE job_id='ci-divergent'")" == 3 ]]
[[ "$(query ci_outbox_restored -Atc "SELECT event_id FROM ci_audio_outbox.events WHERE job_id='ci-divergent'")" == 3 ]]
source_after="$(snapshot ci_outbox_source)"
old_notices="$(query ci_outbox_restored -Atc 'SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM public.notifications n')"
# In this fixture only, external approval selects generation 43. Do not
# infer that a restored generation is globally current in a real incident.
query ci_outbox_restored <<'SQL'
BEGIN;
UPDATE ci_audio_outbox.activation SET mode='OUTBOX',generation=43 WHERE mode='PAUSED' AND generation=42;
GRANT EXECUTE ON FUNCTION ci_audio_outbox.deliver_restricted(bigint,integer) TO ci_restore_consumer;
COMMIT;
SQL
[[ "$(query ci_outbox_restored -Atc 'SET ROLE ci_restore_consumer; SELECT ci_audio_outbox.deliver_restricted(42,50)')" == '{}' ]]
[[ "$(query ci_outbox_restored -Atc 'SET ROLE ci_restore_consumer; SELECT ci_audio_outbox.deliver_restricted(43,50)')" == '{2,3}' ]]
[[ "$(query ci_outbox_restored -Atc 'SET ROLE ci_restore_consumer; SELECT ci_audio_outbox.deliver_restricted(43,50)')" == '{}' ]]
[[ "$(query ci_outbox_restored -Atc 'SELECT count(*) FROM public.notifications')" == 6 ]]
[[ "$(query ci_outbox_restored -Atc 'SELECT count(*) FROM ci_audio_outbox.events WHERE delivered_at IS NULL')" == 0 ]]
[[ "$(query ci_outbox_restored -Atc "SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM public.notifications n WHERE id IN (SELECT encode(sha256(convert_to(format('[\"notification-event-v1\",\"%s\",\"ci.roleplay.audio.outbox.v2:%s\"]',lower(p.id::text),e.event_uuid::text),'UTF8')),'hex') FROM public.user_profiles p CROSS JOIN ci_audio_outbox.events e WHERE lower(p.role)='admin' AND e.event_id=1)")" == "$old_notices" ]]
[[ "$(snapshot ci_outbox_source)" == "$source_after" ]]
head -c 8 "$archive" > "$tmp/truncated.dump"
if pg_restore --exit-on-error --single-transaction --dbname=ci_outbox_rejected "$tmp/truncated.dump" >/dev/null 2>&1; then
 echo 'Truncated archive unexpectedly restored.' >&2; exit 1
fi
[[ "$(query ci_outbox_rejected -Atc "SELECT to_regnamespace('ci_audio_outbox') IS NULL AND to_regclass('public.notifications') IS NULL")" == t ]]
query ci_outbox_rejected -c "CREATE TABLE public.notifications(id text PRIMARY KEY); INSERT INTO public.notifications VALUES('ci-sentinel')"
if pg_restore --exit-on-error --single-transaction --dbname=ci_outbox_rejected "$archive" >/dev/null 2>&1; then
 echo 'Conflicting target unexpectedly restored.' >&2; exit 1
fi
[[ "$(query ci_outbox_rejected -Atc 'SELECT id FROM public.notifications')" == ci-sentinel ]]
[[ "$(query ci_outbox_rejected -Atc "SELECT to_regnamespace('ci_audio_outbox') IS NULL AND to_regclass('public.user_profiles') IS NULL")" == t ]]
echo 'CI outbox restore verified: paused snapshot, UUID divergence, preserved reads, gated delivery, corrupt archive and atomic conflict rejection.'
