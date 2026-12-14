-- Read-only catalog diagnostic; run using the actual backend DB identity.
-- No application data, role names, policy expressions or function source returned.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
SET LOCAL search_path = pg_catalog;
WITH target AS (
  SELECT c.oid,c.relname,c.relowner,c.relacl,c.relrowsecurity,c.relkind
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname IN ('interpreter_online_cursor','interpreter_online_month')
), ext AS (
  SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
), fn AS (
  SELECT p.oid,p.proowner,p.proacl,p.prosecdef,p.prorettype,p.proconfig
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.oid=to_regprocedure('public.record_interpreter_online_observation(integer,timestamp with time zone)')
), required_columns(rel,col,typ,required_not_null) AS (
  VALUES ('interpreter_online_cursor','interpreter_id','integer',true),
    ('interpreter_online_cursor','last_observed_at','timestamp with time zone',false),
    ('interpreter_online_month','interpreter_id','integer',true),
    ('interpreter_online_month','period_start','date',true),
    ('interpreter_online_month','observed_ms','bigint',true),
    ('interpreter_online_month','observation_count','bigint',true)
), required_pk(rel,cols) AS (
  VALUES ('interpreter_online_cursor',ARRAY['interpreter_id']::text[]),
    ('interpreter_online_month',ARRAY['interpreter_id','period_start']::text[])
)
SELECT json_build_object(
  'tablesPresent',(SELECT count(*)=2 AND coalesce(bool_and(relkind='r'),false) FROM target),
  'columnsMatch',NOT EXISTS (
    SELECT 1 FROM required_columns r WHERE NOT EXISTS (
      SELECT 1 FROM target t JOIN pg_attribute a ON a.attrelid=t.oid
      WHERE t.relname=r.rel AND a.attname=r.col AND a.attnum>0 AND NOT a.attisdropped
        AND format_type(a.atttypid,a.atttypmod)=r.typ AND a.attnotnull=r.required_not_null
    )
  ),
  'primaryKeysMatch',NOT EXISTS (
    SELECT 1 FROM required_pk r WHERE NOT EXISTS (
      SELECT 1 FROM target t JOIN pg_constraint k ON k.conrelid=t.oid
      WHERE t.relname=r.rel AND k.contype='p' AND r.cols=(
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(k.conkey) WITH ORDINALITY u(attnum,ord)
        JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=u.attnum
      )
    )
  ),
  'rlsEnabled',(SELECT count(*)=2 AND coalesce(bool_and(relrowsecurity),false) FROM target),
  'noTablePolicies',(SELECT count(*)=2 FROM target) AND NOT EXISTS (
    SELECT 1 FROM target t JOIN pg_policy p ON p.polrelid=t.oid
  ),
  'functionContractMatches',EXISTS (
    SELECT 1 FROM fn WHERE NOT prosecdef AND prorettype='boolean'::regtype
      AND 'search_path=pg_catalog'=ANY(proconfig)
  ),
  'externalRolesPresent',(SELECT count(*)=3 FROM ext),
  'externalTableAccessDenied',(SELECT count(*)=2 FROM target) AND (SELECT count(*)=3 FROM ext)
    AND NOT EXISTS (
      SELECT 1 FROM target t CROSS JOIN ext r
      WHERE has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')
    ) AND NOT EXISTS (
      SELECT 1 FROM target t CROSS JOIN LATERAL aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a WHERE a.grantee=0
    ) AND NOT EXISTS (
      SELECT 1 FROM target t JOIN pg_attribute c ON c.attrelid=t.oid
      CROSS JOIN LATERAL aclexplode(c.attacl) a WHERE c.attnum>0 AND NOT c.attisdropped AND a.grantee=0
    ),
  'externalFunctionAccessDenied',EXISTS(SELECT 1 FROM fn) AND (SELECT count(*)=3 FROM ext)
    AND NOT EXISTS(SELECT 1 FROM fn f CROSS JOIN ext r WHERE has_function_privilege(r.oid,f.oid,'EXECUTE'))
    AND NOT EXISTS(SELECT 1 FROM fn f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a WHERE a.grantee=0),
  'runtimeTableDmlGranted',(SELECT count(*)=2 AND coalesce(bool_and(
    has_schema_privilege(current_user,'public','USAGE') AND has_table_privilege(current_user,t.oid,'SELECT')
      AND has_table_privilege(current_user,t.oid,'INSERT') AND has_table_privilege(current_user,t.oid,'UPDATE')
    ),false) FROM target t),
  'runtimeFunctionExecuteGranted',EXISTS(SELECT 1 FROM fn f WHERE has_function_privilege(current_user,f.oid,'EXECUTE')),
  'runtimeRlsActive',EXISTS(SELECT 1 FROM target t WHERE row_security_active(t.oid)),
  'runtimeElevatedRole',coalesce((SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user),true),
  'runtimeOwnsTarget',EXISTS(SELECT 1 FROM target t WHERE pg_has_role(current_user,t.relowner,'USAGE'))
    OR EXISTS(SELECT 1 FROM fn f WHERE pg_has_role(current_user,f.proowner,'USAGE'))
) AS result;
COMMIT;
