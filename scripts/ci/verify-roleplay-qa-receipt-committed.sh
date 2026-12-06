#!/usr/bin/env bash
# Dedicated second database in the disposable PostgreSQL CI service only.
set -euo pipefail
: "${POSTGRES_CONTAINER:?Dedicated PostgreSQL container required}"
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true ]]
root="$(cd "$(dirname "$0")/../.." && pwd)"
maintenance() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_qa_revision_test "$@"
}
db() {
  docker exec -i "$POSTGRES_CONTAINER" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d roleplay_qa_receipt_test "$@"
}
[[ "$(maintenance -c 'SELECT current_database()')" == roleplay_qa_revision_test ]]
[[ "$(maintenance -c "SELECT EXISTS(SELECT 1 FROM public.roleplay_qa_revisions WHERE session_id='session-a' AND revision=3)")" == t ]]
[[ "$(maintenance -c "SELECT NOT EXISTS(SELECT 1 FROM pg_database WHERE datname='roleplay_qa_receipt_test')")" == t ]]
maintenance -c 'CREATE DATABASE roleplay_qa_receipt_test'
workdir="$(mktemp -d)"
writer=''
revoker=''
controller=''
cleanup() {
  if [[ -n "$controller" ]]; then
    # Release the test gate even if an assertion failed; do not wait on EOF
    # because the competing subprocesses can inherit the FIFO descriptor.
    db -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND application_name='qa-lifecycle-controller' AND pid<>pg_backend_pid()" >/dev/null 2>&1 || true
    exec 9>&-
    wait "$controller" || true
  fi
  if [[ -n "$revoker" ]]; then wait "$revoker" || true; fi
  if [[ -n "$writer" ]]; then wait "$writer" || true; fi
  rm -rf "$workdir"
  maintenance -c 'DROP DATABASE roleplay_qa_receipt_test WITH (FORCE)' >/dev/null
}
trap cleanup EXIT
[[ "$(db -c 'SELECT current_database()')" == roleplay_qa_receipt_test ]]
[[ "$(db -c "SELECT to_regclass('public.qa_scores') IS NULL")" == t ]]
db <<'SQL'
CREATE TABLE public.qa_scores (
  id integer PRIMARY KEY, production_log_id integer, critical_error boolean,
  protocol_score numeric(5,2),interpretation_score numeric(5,2),language_score numeric(5,2),
  service_score numeric(5,2),technical_score numeric(5,2),total_score numeric(5,2)
);
CREATE TABLE public.roleplay_sessions (
  id text PRIMARY KEY,status text NOT NULL,qa_score_id integer UNIQUE REFERENCES public.qa_scores(id) ON DELETE SET NULL,
  recruitment_candidate_id integer
);
CREATE TABLE public.rbac_users(id text PRIMARY KEY,role text NOT NULL);
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY);
INSERT INTO public.recruitment_candidates SELECT generate_series(5,32);
INSERT INTO public.rbac_users VALUES ('receipt-requester','ADMIN'),('receipt-approver','ADMIN');
INSERT INTO public.qa_scores VALUES(1,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions VALUES('receipt-session','EVALUATED',1,5);
SQL
for name in roleplay-qa-revisions roleplay-qa-actor-permissions roleplay-qa-correction-approvals roleplay-qa-finalization-binding; do
  python3 - "$root/docs/operations/staged-sql/$name.sql" <<'PY' | db
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text().rstrip()
assert s.splitlines().count('BEGIN;')==1 and s.splitlines().count('ROLLBACK;')==1 and s.endswith('ROLLBACK;')
print(s[:-len('ROLLBACK;')]+'COMMIT;')
PY
done
db <<'SQL'
INSERT INTO public.roleplay_qa_actor_permissions(actor_id,duty) VALUES ('receipt-requester','request'),('receipt-approver','approve');
-- Explicit grants for the fixed synthetic candidates used by this pilot.
INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty)
SELECT p.actor_id,c.id,p.duty FROM public.roleplay_qa_actor_permissions p CROSS JOIN public.recruitment_candidates c;
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,expected_revision,
 requested_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total,payload_digest)
VALUES('00000000-0000-0000-0000-000000000041','receipt-session',5,1,0,'receipt-requester',
 'Synthetic committed receipt','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex'));
INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
SELECT request_id,requested_by,payload_digest,'receipt-approver' FROM public.roleplay_qa_correction_requests;
SQL
key='00000000-0000-0000-0000-000000000041'
digest="$(db -c "SELECT encode(payload_digest,'hex') FROM public.roleplay_qa_correction_requests WHERE request_id='$key'")"
[[ "$digest" =~ ^[a-f0-9]{64}$ ]]
receipt_sql="SELECT row_to_json(r)::text FROM public.read_qa_revision_receipt('$key','receipt-session',5,decode('$digest','hex'),'receipt-approver') r"
insert_sql="INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total) SELECT r.session_id,r.original_qa_id,r.expected_revision+1,r.request_id,r.requested_by,a.approved_by,r.reason,r.formula_version,r.before_dimensions,r.before_critical,r.before_total,r.after_dimensions,r.after_critical,r.after_total FROM public.roleplay_qa_correction_requests r JOIN public.roleplay_qa_correction_approvals a USING(request_id) WHERE r.request_id='$key'"
[[ -z "$(db -c "$receipt_sql")" ]]
# Rollback across a real connection: neither revision nor freeze may survive.
db -c "BEGIN; $insert_sql; ROLLBACK;"
[[ -z "$(db -c "$receipt_sql")" ]]
[[ "$(db -c 'SELECT NOT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=1')" == t ]]
# The writer retains its locks while a separate reader must not see an
# uncommitted receipt. A revocation must wait for the writer's SHARE locks.
# Synchronize using pg_stat_activity, not an assumed startup duration.
db >"$workdir/writer" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL application_name='qa-receipt-writer';
SET LOCAL statement_timeout='20s';
$insert_sql;
SELECT pg_sleep(8);
COMMIT;
SQL
writer=$!
ready=false
for _ in $(seq 1 100); do
  if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='qa-receipt-writer' AND wait_event='PgSleep')")" == t ]]; then ready=true; break; fi
  sleep .05
done
[[ "$ready" == true ]]
[[ -z "$(db -c "$receipt_sql")" ]]
if db -v VERBOSITY=verbose -c "BEGIN; SET LOCAL lock_timeout='500ms'; UPDATE public.roleplay_qa_actor_permissions SET duty='request' WHERE actor_id='receipt-approver'; COMMIT;" >"$workdir/revocation" 2>&1; then
  echo 'Concurrent revocation bypassed finalization lock' >&2; exit 1
fi
grep -q '55P03' "$workdir/revocation"
if db -v VERBOSITY=verbose -c "BEGIN; SET LOCAL lock_timeout='500ms'; DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='receipt-approver' AND candidate_id=5 AND duty='approve'; COMMIT;" >"$workdir/scope-revocation" 2>&1; then
  echo 'Concurrent candidate scope revocation bypassed finalization lock' >&2; exit 1
fi
grep -q '55P03' "$workdir/scope-revocation"
# Discard the writer's response. A fresh connection recovers the durable row.
wait "$writer"
writer=''
first="$(db -c "$receipt_sql")"
[[ -n "$first" ]]
python3 - "$first" "$key" <<'PY'
import json,sys
r=json.loads(sys.argv[1])
assert r['request_id']==sys.argv[2] and r['session_id']=='receipt-session'
assert r['original_qa_id']==1 and r['revision']==1 and r['after_total']==9000
assert r['created_at']
PY
[[ "$(db -c "$receipt_sql")" == "$first" ]]
# A duplicate finalization is not an implicit success. Recover by read.
if db -c "$insert_sql" >"$workdir/duplicate" 2>&1; then
  echo 'Duplicate finalization accepted' >&2; exit 1
fi
grep -Eq 'Revision chain or original evidence mismatch|duplicate key value violates unique constraint|Correction request is no longer open' "$workdir/duplicate"
[[ "$(db -c "$receipt_sql")" == "$first" ]]
[[ "$(db -c 'SELECT count(*) FROM public.roleplay_qa_revisions')" == 1 ]]
[[ "$(db -c 'SELECT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=1')" == t ]]
db -c "UPDATE public.roleplay_qa_actor_permissions SET duty='request' WHERE actor_id='receipt-approver'"
[[ -z "$(db -c "$receipt_sql")" ]]
[[ "$(db -c 'SELECT count(*) FROM public.roleplay_qa_revisions')" == 1 ]]
# Reverse ordering: revocation acquires its lock before finalization.
db <<'SQL'
UPDATE public.roleplay_qa_actor_permissions SET duty='approve' WHERE actor_id='receipt-approver';
-- Restoring the duty is insufficient; the fixture explicitly reissues scope.
DO $test$
BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_candidate_permissions g JOIN public.roleplay_qa_actor_permissions p
    ON p.actor_id=g.actor_id AND p.duty=g.duty AND p.grant_epoch=g.grant_epoch WHERE g.actor_id='receipt-approver')
    THEN RAISE EXCEPTION 'Restored duty inherited candidate grants'; END IF;
END
$test$;
INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty)
SELECT p.actor_id,c.id,p.duty FROM public.roleplay_qa_actor_permissions p CROSS JOIN public.recruitment_candidates c
WHERE p.actor_id='receipt-approver';
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
VALUES(2,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions VALUES('reverse-session','EVALUATED',2,6);
SQL
# Each race uses a new reviewed request. A restored permission cannot
# authorize a prior decision, so never recycle its UUID or approval.
prepare_reverse_request() {
  reverse_key="$1"
  db <<SQL
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,expected_revision,
 requested_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total,payload_digest)
VALUES('$reverse_key','reverse-session',6,2,0,'receipt-requester',
 'Synthetic reverse entitlement race','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex'));
INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
SELECT request_id,requested_by,payload_digest,'receipt-approver' FROM public.roleplay_qa_correction_requests WHERE request_id='$reverse_key';
SQL
  reverse_insert="$(printf '%s' "$insert_sql" | sed "s/$key/$reverse_key/g")"
  reverse_digest="$(db -c "SELECT encode(payload_digest,'hex') FROM public.roleplay_qa_correction_requests WHERE request_id='$reverse_key'")"
  [[ "$reverse_digest" =~ ^[a-f0-9]{64}$ ]]
  reverse_receipt="SELECT row_to_json(r)::text FROM public.read_qa_revision_receipt('$reverse_key','reverse-session',6,decode('$reverse_digest','hex'),'receipt-approver') r"
}
race_number=60
for race in approve-duty requester-role reviewer-scope requester-scope; do
  race_number=$((race_number+1))
  prepare_reverse_request "$(printf '00000000-0000-0000-0000-%012d' "$race_number")"
  case "$race" in
    approve-duty)
      revoke_sql="UPDATE public.roleplay_qa_actor_permissions SET duty='request' WHERE actor_id='receipt-approver'"
      restore_sql="UPDATE public.roleplay_qa_actor_permissions SET duty='approve' WHERE actor_id='receipt-approver'"
      ;;
    requester-role)
      revoke_sql="UPDATE public.rbac_users SET role='HOLDER' WHERE id='receipt-requester'"
      restore_sql="UPDATE public.rbac_users SET role='ADMIN' WHERE id='receipt-requester'"
      ;;
    reviewer-scope)
      revoke_sql="DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='receipt-approver' AND candidate_id=6 AND duty='approve'"
      restore_sql="INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('receipt-approver',6,'approve')"
      ;;
    requester-scope)
      revoke_sql="DELETE FROM public.roleplay_qa_candidate_permissions WHERE actor_id='receipt-requester' AND candidate_id=6 AND duty='request'"
      restore_sql="INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) VALUES('receipt-requester',6,'request')"
      ;;
  esac
  db >"$workdir/reverse-revoker" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL application_name='qa-reverse-revoker';
SET LOCAL statement_timeout='25s';
$revoke_sql;
SELECT pg_sleep(10);
COMMIT;
SQL
  revoker=$!
  ready=false
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='qa-reverse-revoker' AND wait_event='PgSleep')")" == t ]]; then ready=true; break; fi
    sleep .05
  done
  [[ "$ready" == true ]]
  db -v VERBOSITY=verbose >"$workdir/reverse-writer" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL application_name='qa-reverse-writer';
SET LOCAL statement_timeout='25s';
$reverse_insert;
COMMIT;
SQL
  writer=$!
  blocked=false
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity w JOIN pg_stat_activity r ON r.pid=ANY(pg_blocking_pids(w.pid)) WHERE w.datname=current_database() AND r.datname=current_database() AND w.application_name='qa-reverse-writer' AND r.application_name='qa-reverse-revoker')")" == t ]]; then blocked=true; break; fi
    sleep .05
  done
  [[ "$blocked" == true ]]
  wait "$revoker"
  revoker=''
  if wait "$writer"; then
    writer=''
    echo "Finalization accepted stale entitlement: $race" >&2; exit 1
  fi
  writer=''
  grep -q '23514' "$workdir/reverse-writer"
  grep -q 'Revision actor entitlement no longer available' "$workdir/reverse-writer"
  [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE request_id='$reverse_key'")" == 0 ]]
  [[ "$(db -c 'SELECT NOT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=2')" == t ]]
  [[ -z "$(db -c "$reverse_receipt")" ]]
  db -c "$restore_sql"
  # A global-duty or ADMIN restoration needs new explicit scope rows; only
  # the isolated fixture grants these again. Verify the old scope is inert.
  if [[ "$race" == approve-duty || "$race" == requester-role ]]; then
    if [[ "$race" == approve-duty ]]; then restored_actor=receipt-approver; else restored_actor=receipt-requester; fi
    [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_candidate_permissions g JOIN public.roleplay_qa_actor_permissions p ON p.actor_id=g.actor_id AND p.duty=g.duty AND p.grant_epoch=g.grant_epoch WHERE g.actor_id='$restored_actor'")" == 0 ]]
    db -c "INSERT INTO public.roleplay_qa_candidate_permissions(actor_id,candidate_id,duty) SELECT p.actor_id,c.id,p.duty FROM public.roleplay_qa_actor_permissions p CROSS JOIN public.recruitment_candidates c WHERE p.actor_id='$restored_actor'"
  fi
  if db -v VERBOSITY=verbose -c "$reverse_insert" >"$workdir/reverse-restored" 2>&1; then
    echo "Replacement grant revived old approval: $race" >&2; exit 1
  fi
  grep -q '23514' "$workdir/reverse-restored"
  grep -q 'Revision actor entitlement no longer available' "$workdir/reverse-restored"
  [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE request_id='$reverse_key'")" == 0 ]]
  [[ -z "$(db -c "$reverse_receipt")" ]]
done
# Only a fresh request and independently recorded approval can finish.
prepare_reverse_request '00000000-0000-0000-0000-000000000065'
db -c "$reverse_insert"
[[ -n "$(db -c "$reverse_receipt")" ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE request_id='$reverse_key'")" == 1 ]]
[[ "$(db -c 'SELECT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=2')" == t ]]
[[ "$(db -c "$receipt_sql")" == "$first" ]]
# Cancellation is a separate immutable event. It may withdraw an approved
# but unapplied request; a completed request cannot be cancelled.
db <<'SQL'
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
VALUES(3,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions VALUES('cancel-session','EVALUATED',3,7);
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,expected_revision,
 requested_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total,payload_digest)
VALUES('00000000-0000-0000-0000-000000000043','cancel-session',7,3,0,'receipt-requester',
 'Synthetic cancellation test','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex'));
INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
SELECT request_id,requested_by,payload_digest,'receipt-approver' FROM public.roleplay_qa_correction_requests WHERE session_id='cancel-session';
DO $test$
DECLARE k uuid:='00000000-0000-0000-0000-000000000043'; d bytea;
BEGIN
  SELECT payload_digest INTO STRICT d FROM public.roleplay_qa_correction_requests WHERE request_id=k;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason)
      VALUES(k,'receipt-approver',d,'Wrong actor cancellation');
    RAISE EXCEPTION 'Foreign actor cancelled request';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason)
      VALUES(k,'receipt-requester',decode(repeat('00',32),'hex'),'Wrong digest cancellation');
    RAISE EXCEPTION 'Wrong digest cancelled request';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF (SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id=k) IS DISTINCT FROM 'open'
    THEN RAISE EXCEPTION 'Rejected cancellation changed state'; END IF;
  INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason)
    VALUES(k,'receipt-requester',d,'Synthetic withdrawal reason');
  IF (SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id=k) IS DISTINCT FROM 'cancelled'
    THEN RAISE EXCEPTION 'Cancellation state missing'; END IF;
  BEGIN
    UPDATE public.roleplay_qa_correction_cancellations SET reason='Changed cancellation reason' WHERE request_id=k;
    RAISE EXCEPTION 'Cancellation rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_qa_correction_cancellations WHERE request_id=k;
    RAISE EXCEPTION 'Cancellation deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'receipt-requester',d,'receipt-approver');
    RAISE EXCEPTION 'Cancelled request approved';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason)
    SELECT request_id,requested_by,payload_digest,'Attempt after finalization'
    FROM public.roleplay_qa_correction_requests WHERE session_id='receipt-session';
    RAISE EXCEPTION 'Finalized request cancelled';
  EXCEPTION WHEN check_violation THEN NULL; END;
END
$test$;
SQL
cancel_key='00000000-0000-0000-0000-000000000043'
cancel_insert="$(printf '%s' "$insert_sql" | sed "s/$key/$cancel_key/g")"
if db -c "$cancel_insert" >"$workdir/cancelled" 2>&1; then
  echo 'Cancelled request finalized' >&2; exit 1
fi
grep -q 'Correction request is no longer open' "$workdir/cancelled"
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE request_id='$cancel_key'")" == 0 ]]
[[ "$(db -c 'SELECT NOT roleplay_revision_frozen AND total_score=80 FROM public.qa_scores WHERE id=3')" == t ]]
[[ "$(db -c "$receipt_sql")" == "$first" ]]
# Check private lifecycle tables and the durable state of both completed rows.
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_correction_lifecycle WHERE state='finalized'")" == 2 ]]
[[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_correction_lifecycle WHERE state='cancelled'")" == 1 ]]
# Cancellation/finalization and approval/rejection must be mutually exclusive,
# including when the competing transaction holds an older snapshot.
# Every case has its own request and never-revised original.
for case_id in 4 5 6 7 13 14 15 16; do
  case "$case_id" in
    4) isolation='READ COMMITTED'; winner_state=cancelled ;;
    5) isolation='READ COMMITTED'; winner_state=finalized ;;
    6) isolation='REPEATABLE READ'; winner_state=cancelled ;;
    7) isolation='REPEATABLE READ'; winner_state=finalized ;;
    13) isolation='READ COMMITTED'; winner_state=approved ;;
    14) isolation='READ COMMITTED'; winner_state=rejected ;;
    15) isolation='REPEATABLE READ'; winner_state=approved ;;
    16) isolation='REPEATABLE READ'; winner_state=rejected ;;
  esac
  race_session="lifecycle-race-$case_id"
  race_key="$(printf '00000000-0000-0000-0000-%012d' "$((40+case_id))")"
  candidate=$((case_id+10))
  db <<SQL
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
VALUES($case_id,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions VALUES('$race_session','EVALUATED',$case_id,$candidate);
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,expected_revision,
 requested_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total,payload_digest)
VALUES('$race_key','$race_session',$candidate,$case_id,0,'receipt-requester',
 'Synthetic lifecycle race','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex'));
INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
SELECT request_id,requested_by,payload_digest,'receipt-approver' FROM public.roleplay_qa_correction_requests WHERE request_id='$race_key' AND $case_id<8;
SQL
  race_digest="$(db -c "SELECT encode(payload_digest,'hex') FROM public.roleplay_qa_correction_requests WHERE request_id='$race_key'")"
  [[ "$race_digest" =~ ^[a-f0-9]{64}$ ]]
  race_finalize="$(printf '%s' "$insert_sql" | sed "s/$key/$race_key/g")"
  race_cancel="INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason) VALUES('$race_key','receipt-requester',decode('$race_digest','hex'),'Synthetic concurrent cancellation')"
  race_receipt="SELECT row_to_json(r)::text FROM public.read_qa_revision_receipt('$race_key','$race_session',$candidate,decode('$race_digest','hex'),'receipt-approver') r"
  race_approve="INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by) VALUES('$race_key','receipt-requester',decode('$race_digest','hex'),'receipt-approver')"
  race_reject="INSERT INTO public.roleplay_qa_correction_rejections(request_id,requested_by,reviewed_digest,rejected_by,reason) VALUES('$race_key','receipt-requester',decode('$race_digest','hex'),'receipt-approver','Synthetic concurrent rejection')"
  expected_state="$winner_state"
  expected_approvals=1; expected_rejections=0; expected_revisions=0; expected_cancellations=0; expected_frozen=f
  expected_error='Correction request is no longer open'
  case "$winner_state" in
    cancelled)
      winning_sql="$race_cancel"; losing_sql="$race_finalize"
      expected_cancellations=1 ;;
    finalized)
      winning_sql="$race_finalize"; losing_sql="$race_cancel"
      expected_revisions=1; expected_frozen=t ;;
    approved)
      winning_sql="$race_approve"; losing_sql="$race_reject"
      expected_state=open; expected_error='Approved request cannot be rejected' ;;
    rejected)
      winning_sql="$race_reject"; losing_sql="$race_approve"
      expected_approvals=0; expected_rejections=1 ;;
  esac
  # Use database-observed advisory-lock synchronization rather than sleeping
  # for a fixed interval and hoping the contender starts before COMMIT.
  # A controller holds a test-only advisory lock using a separate psql
  # connection; a transaction that has written waits on it until released.
  gate=$((64000+case_id))
  fifo="$workdir/lifecycle-gate-$case_id"
  mkfifo "$fifo"
  db >"$workdir/lifecycle-controller" 2>&1 <"$fifo" &
  controller=$!
  exec 9>"$fifo"
  printf "SET application_name='qa-lifecycle-controller'; SET statement_timeout='35s'; SELECT pg_advisory_lock(%s);\n" "$gate" >&9
  ready=false
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid WHERE a.datname=current_database() AND a.application_name='qa-lifecycle-controller' AND l.locktype='advisory' AND l.granted AND l.objid=$gate)")" == t ]]; then ready=true; break; fi
    sleep .05
  done
  [[ "$ready" == true ]]
  db -v VERBOSITY=verbose >"$workdir/lifecycle-winner" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL application_name='qa-lifecycle-winner';
SET LOCAL statement_timeout='30s';
$winning_sql;
SELECT pg_advisory_xact_lock($gate);
COMMIT;
SQL
  writer=$!
  ready=false
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity w JOIN pg_stat_activity c ON c.pid=ANY(pg_blocking_pids(w.pid)) WHERE w.datname=current_database() AND c.datname=current_database() AND w.application_name='qa-lifecycle-winner' AND c.application_name='qa-lifecycle-controller')")" == t ]]; then ready=true; break; fi
    sleep .05
  done
  [[ "$ready" == true ]]
  [[ "$(db -c "SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id='$race_key'")" == open ]]
  [[ -z "$(db -c "$race_receipt")" ]]
  db -v VERBOSITY=verbose >"$workdir/lifecycle-loser" 2>&1 <<SQL &
BEGIN ISOLATION LEVEL $isolation;
SET LOCAL application_name='qa-lifecycle-loser';
SET LOCAL statement_timeout='30s';
SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id='$race_key';
$losing_sql;
COMMIT;
SQL
  revoker=$!
  blocked=false
  for _ in $(seq 1 100); do
    if [[ "$(db -c "SELECT EXISTS(SELECT 1 FROM pg_stat_activity l JOIN pg_stat_activity w ON w.pid=ANY(pg_blocking_pids(l.pid)) WHERE l.datname=current_database() AND w.datname=current_database() AND l.application_name='qa-lifecycle-loser' AND w.application_name='qa-lifecycle-winner')")" == t ]]; then blocked=true; break; fi
    sleep .05
  done
  [[ "$blocked" == true ]]
  printf "SELECT pg_advisory_unlock(%s);\n\\q\n" "$gate" >&9
  exec 9>&-
  wait "$controller"
  controller=''
  wait "$writer"
  writer=''
  if wait "$revoker"; then
    revoker=''
    echo "Both lifecycle operations committed: $isolation / $winner_state" >&2; exit 1
  fi
  revoker=''
  if [[ "$isolation" == 'READ COMMITTED' ]]; then
    grep -q '23514' "$workdir/lifecycle-loser"
    grep -Fq "$expected_error" "$workdir/lifecycle-loser"
  else
    grep -q '40001' "$workdir/lifecycle-loser"
  fi
  [[ "$(db -c "SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id='$race_key'")" == "$expected_state" ]]
  [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_revisions WHERE request_id='$race_key'")" == "$expected_revisions" ]]
  [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_correction_cancellations WHERE request_id='$race_key'")" == "$expected_cancellations" ]]
  [[ "$(db -c "SELECT roleplay_revision_frozen FROM public.qa_scores WHERE id=$case_id AND total_score=80")" == "$expected_frozen" ]]
  [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_correction_approvals WHERE request_id='$race_key'")" == "$expected_approvals" ]]
  [[ "$(db -c "SELECT count(*) FROM public.roleplay_qa_correction_rejections WHERE request_id='$race_key'")" == "$expected_rejections" ]]
  if [[ "$winner_state" == finalized ]]; then
    durable_receipt="$(db -c "$race_receipt")"
    [[ -n "$durable_receipt" && "$(db -c "$race_receipt")" == "$durable_receipt" ]]
  else
    [[ -z "$(db -c "$race_receipt")" ]]
  fi
  [[ "$(db -c "$receipt_sql")" == "$first" ]]
done
echo 'Isolated cancellation/finalization and approval/rejection races passed in both orders and isolation levels.'
# Verify the actual clock-based guards with a short lifetime ONLY in the
# disposable database. Never weaken the staged default in application code.
[[ "$(db -c "SELECT public.qa_correction_request_lifetime()=interval '24 hours'")" == t ]]
{
cat <<'SQL'
BEGIN;
CREATE OR REPLACE FUNCTION public.qa_correction_request_lifetime() RETURNS INTERVAL
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $ttl$ SELECT INTERVAL '5 seconds' $ttl$;
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
SELECT i,NULL,false,8,8,8,8,8,80 FROM generate_series(8,10) i;
INSERT INTO public.roleplay_sessions
SELECT 'expiry-session-'||i,'EVALUATED',i,i+20 FROM generate_series(8,10) i;
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,expected_revision,
 requested_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total,payload_digest,created_at,expires_at)
SELECT ('00000000-0000-0000-0000-0000000000'||(40+i))::uuid,'expiry-session-'||i,i+20,i,0,'receipt-requester',
 'Synthetic expiry fixture','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,
 decode(repeat('00',32),'hex'),clock_timestamp()-interval '100 days',clock_timestamp()+interval '100 days'
FROM generate_series(8,10) i;
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.roleplay_qa_correction_requests WHERE session_id LIKE 'expiry-session-%'
    AND created_at>=transaction_timestamp() AND expires_at-created_at=interval '5 seconds')<>3 THEN
    RAISE EXCEPTION 'Request accepted client timestamps'; END IF;
END
$test$;
INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by,approved_at)
SELECT request_id,requested_by,payload_digest,'receipt-approver',clock_timestamp()-interval '100 days'
FROM public.roleplay_qa_correction_requests WHERE session_id IN ('expiry-session-9','expiry-session-10');
DO $test$
BEGIN
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_correction_approvals a JOIN public.roleplay_qa_correction_requests r USING(request_id)
    WHERE r.session_id LIKE 'expiry-session-%' AND (a.approved_at<r.created_at OR a.approved_at>=r.expires_at)) THEN
    RAISE EXCEPTION 'Approval accepted client timestamp'; END IF;
END
$test$;

SQL
  printf '%s;\n' "$(printf '%s' "$insert_sql" | sed "s/$key/00000000-0000-0000-0000-000000000050/g")"
  cat <<'SQL'
SELECT pg_sleep(GREATEST(0,extract(epoch FROM ((SELECT max(expires_at) FROM public.roleplay_qa_correction_requests WHERE session_id LIKE 'expiry-session-%')-clock_timestamp())))+0.1);
DO $test$
DECLARE pending uuid:='00000000-0000-0000-0000-000000000048';
  approved uuid:='00000000-0000-0000-0000-000000000049';
  finished uuid:='00000000-0000-0000-0000-000000000050';
BEGIN
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
    SELECT request_id,requested_by,payload_digest,'receipt-approver' FROM public.roleplay_qa_correction_requests WHERE request_id=pending;
    RAISE EXCEPTION 'Expired request was approved';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Correction request expired' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO public.roleplay_qa_revisions(session_id,original_qa_id,revision,request_id,requested_by,approved_by,
      reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total)
    SELECT r.session_id,r.original_qa_id,r.expected_revision+1,r.request_id,r.requested_by,a.approved_by,r.reason,r.formula_version,
      r.before_dimensions,r.before_critical,r.before_total,r.after_dimensions,r.after_critical,r.after_total
    FROM public.roleplay_qa_correction_requests r JOIN public.roleplay_qa_correction_approvals a USING(request_id) WHERE r.request_id=approved;
    RAISE EXCEPTION 'Expired approved request finalized';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Correction request expired' THEN RAISE; END IF;
  END;
  IF EXISTS(SELECT 1 FROM public.roleplay_qa_correction_approvals WHERE request_id=pending)
    OR EXISTS(SELECT 1 FROM public.roleplay_qa_revisions WHERE request_id IN(pending,approved))
    OR EXISTS(SELECT 1 FROM public.qa_scores WHERE id IN(8,9) AND (roleplay_revision_frozen OR total_score<>80))
    OR (SELECT count(*) FROM public.roleplay_qa_correction_lifecycle WHERE request_id IN(pending,approved) AND state='open')<>2 THEN
    RAISE EXCEPTION 'Expired operations left partial state'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(finished,'expiry-session-10',30,
    (SELECT payload_digest FROM public.roleplay_qa_correction_requests WHERE request_id=finished),'receipt-approver')
    WHERE revision=1 AND after_total=9000) THEN
    RAISE EXCEPTION 'Expired historical receipt unavailable'; END IF;
  -- Cancellation remains possible for an expired, unapplied request.
  INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason)
  SELECT request_id,requested_by,payload_digest,'Withdraw expired request' FROM public.roleplay_qa_correction_requests WHERE request_id=approved;
  IF (SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id=approved) IS DISTINCT FROM 'cancelled'
    THEN RAISE EXCEPTION 'Expired cancellation not recorded'; END IF;
END
$test$;
ROLLBACK;
SQL
} | db
[[ "$(db -c "SELECT public.qa_correction_request_lifetime()=interval '24 hours'")" == t ]]
[[ "$(db -c "$receipt_sql")" == "$first" ]]
echo 'Isolated request expiry and historical receipt checks passed.'
# Rejection is terminal, but cannot rewrite an existing approval.
db <<'SQL'
INSERT INTO public.qa_scores(id,production_log_id,critical_error,protocol_score,interpretation_score,language_score,service_score,technical_score,total_score)
VALUES(11,NULL,false,8,8,8,8,8,80),(12,NULL,false,8,8,8,8,8,80);
INSERT INTO public.roleplay_sessions VALUES('rejection-session','EVALUATED',11,31),('approved-rejection-session','EVALUATED',12,32);
INSERT INTO public.roleplay_qa_correction_requests(request_id,session_id,candidate_id,original_qa_id,expected_revision,
 requested_by,reason,formula_version,before_dimensions,before_critical,before_total,after_dimensions,after_critical,after_total,payload_digest)
VALUES('00000000-0000-0000-0000-000000000051','rejection-session',31,11,0,'receipt-requester',
 'Synthetic rejection fixture','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex')),
 ('00000000-0000-0000-0000-000000000052','approved-rejection-session',32,12,0,'receipt-requester',
 'Synthetic approved fixture','roleplay-decimal-v2',array_fill(800,ARRAY[5]),false,8000,array_fill(900,ARRAY[5]),false,9000,decode(repeat('00',32),'hex'));
INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
SELECT request_id,requested_by,payload_digest,'receipt-approver' FROM public.roleplay_qa_correction_requests WHERE session_id='approved-rejection-session';
DO $test$
DECLARE k uuid:='00000000-0000-0000-0000-000000000051';
  a uuid:='00000000-0000-0000-0000-000000000052'; d bytea;
BEGIN
  SELECT payload_digest INTO STRICT d FROM public.roleplay_qa_correction_requests WHERE request_id=k;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_rejections(request_id,requested_by,reviewed_digest,rejected_by,reason)
      VALUES(k,'receipt-requester',d,'receipt-requester','Self rejection attempt');
    RAISE EXCEPTION 'Requester rejected own request';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_rejections(request_id,requested_by,reviewed_digest,rejected_by,reason)
      VALUES(k,'receipt-requester',decode(repeat('00',32),'hex'),'receipt-approver','Foreign digest rejection');
    RAISE EXCEPTION 'Wrong digest accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_rejections(request_id,requested_by,reviewed_digest,rejected_by,reason)
      SELECT request_id,requested_by,payload_digest,'receipt-approver','Attempt to reject approved request'
      FROM public.roleplay_qa_correction_requests WHERE request_id=a;
    RAISE EXCEPTION 'Approved request rejected';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Approved request cannot be rejected' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.roleplay_qa_correction_lifecycle WHERE request_id IN(k,a) AND state='open')<>2
    THEN RAISE EXCEPTION 'Failed rejection changed lifecycle'; END IF;
  INSERT INTO public.roleplay_qa_correction_rejections(request_id,requested_by,reviewed_digest,rejected_by,reason,rejected_at)
    VALUES(k,'receipt-requester',d,'receipt-approver','Synthetic rejection reason',clock_timestamp()-interval '100 days');
  IF NOT EXISTS(SELECT 1 FROM public.roleplay_qa_correction_rejections x JOIN public.roleplay_qa_correction_requests r USING(request_id)
    WHERE x.request_id=k AND x.rejected_at>=r.created_at AND x.rejected_at<r.expires_at)
    THEN RAISE EXCEPTION 'Rejection timestamp not DB owned'; END IF;
  BEGIN
    UPDATE public.roleplay_qa_correction_rejections SET reason='Rewritten rejection reason' WHERE request_id=k;
    RAISE EXCEPTION 'Rejection rewritten';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    DELETE FROM public.roleplay_qa_correction_rejections WHERE request_id=k;
    RAISE EXCEPTION 'Rejection deleted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_approvals(request_id,requested_by,reviewed_digest,approved_by)
      VALUES(k,'receipt-requester',d,'receipt-approver');
    RAISE EXCEPTION 'Rejected request approved';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Correction request is no longer open' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO public.roleplay_qa_correction_cancellations(request_id,requested_by,reviewed_digest,reason)
      VALUES(k,'receipt-requester',d,'Cancel rejected request');
    RAISE EXCEPTION 'Rejected request cancelled';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Correction request is no longer open' THEN RAISE; END IF;
  END;
  IF (SELECT state FROM public.roleplay_qa_correction_lifecycle WHERE request_id=k) IS DISTINCT FROM 'rejected'
    OR EXISTS(SELECT 1 FROM public.roleplay_qa_correction_approvals WHERE request_id=k)
    OR EXISTS(SELECT 1 FROM public.roleplay_qa_revisions WHERE request_id=k)
    OR EXISTS(SELECT 1 FROM public.read_qa_revision_receipt(k,'rejection-session',31,d,'receipt-approver'))
    OR EXISTS(SELECT 1 FROM public.qa_scores WHERE id IN(11,12) AND (roleplay_revision_frozen OR total_score<>80))
    THEN RAISE EXCEPTION 'Rejection changed QA or returned a receipt'; END IF;
END
$test$;
SQL
[[ "$(db -c "$receipt_sql")" == "$first" ]]
echo 'Isolated rejection and historical receipt checks passed.'
echo 'Isolated committed receipt, rollback, duplicate and entitlement-lock checks passed.'
