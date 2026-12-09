-- Read-only comparison against the pinned Git inventory at 1b8525e98a58cf606fabb41f3139dac7f2dfb855.
-- Regenerate the inventory from a verified revision before using on another release.
-- History is not proof of effects. Do not apply or resolve migrations from this report.
WITH repo(name) AS (VALUES
  ('20241003_add_review_started_at'),
  ('20261001_add_roleplay_v2'),
  ('20261001_unify_onboarding'),
  ('20261012_reconcile_production_runtime'),
  ('20261012_z_align_roleplay_status_default'),
  ('20261019_drop_recruitment_candidate_status'),
  ('20261019_roleplay_response_unique_scenario'),
  ('20261025_versioned_legal_agreements'),
  ('20261026_roleplay_candidate_active_session_unique'),
  ('20261101_archive_unreviewed_legal_seed'),
  ('20261101_legal_agreement_review_gate'),
  ('20261101_legal_review_fingerprint'),
  ('20261101_roleplay_orphaned_history_check'),
  ('20261102_legal_agreement_rls'),
  ('20261103220000_company_directory'),
  ('20261103222000_interpreter_account_assignments'),
  ('20261103224000_company_production_reports'),
  ('20261103232000_company_report_reviews'),
  ('20261103235000_account_platforms'),
  ('20261105140000_client_directory'),
  ('20261105150000_account_names_per_client'),
  ('20261105180000_client_directory'),
  ('20261108120000_operational_account_holder_details'),
  ('20261108143000_roleplay_audio_job_queue'),
  ('20261108170000_roleplay_base_audio_path'),
  ('20261111090000_call_production_ledger'),
  ('20261112220000_roleplay_library_archives'),
  ('20261114233000_roleplay_studio_turn_metadata'),
  ('20261117130000_account_platform_vpn_config'),
  ('20261117163103_seed_interpretation_companies_20261117'),
  ('20261121210000_roleplay_creation_idempotency_ledger')
), history AS (
  SELECT migration_name AS name,count(*) AS records,
    count(*) FILTER(WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS finished,
    count(*) FILTER(WHERE rolled_back_at IS NOT NULL) AS rolled_back,
    count(*) FILTER(WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished
  FROM public._prisma_migrations GROUP BY migration_name
)
SELECT jsonb_build_object(
  'revision','1b8525e98a58cf606fabb41f3139dac7f2dfb855',
  'repo_count',(SELECT count(*) FROM repo),
  'history_count',(SELECT count(*) FROM history),
  'missing',(SELECT coalesce(jsonb_agg(r.name ORDER BY r.name),'[]') FROM repo r WHERE NOT EXISTS(SELECT 1 FROM history h WHERE h.name=r.name)),
  'extra',(SELECT coalesce(jsonb_agg(h.name ORDER BY h.name),'[]') FROM history h WHERE NOT EXISTS(SELECT 1 FROM repo r WHERE r.name=h.name)),
  'irregular',(SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.name),'[]') FROM history h WHERE records<>1 OR finished<>1 OR rolled_back<>0 OR unfinished<>0),
  'full_history_visibility',NOT pg_catalog.row_security_active('public._prisma_migrations'::regclass),
  'roleplay_indicators',jsonb_build_object(
    'candidate_active_index',to_regclass('public.roleplay_candidate_active_session_key') IS NOT NULL,
    'response_unique',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',conname,'validated',convalidated,'definition',pg_get_constraintdef(oid))), '[]') FROM pg_constraint WHERE conrelid='public.roleplay_responses'::regclass AND contype='u'),
    'ownership_checks',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',conname,'validated',convalidated,'definition',pg_get_constraintdef(oid))), '[]') FROM pg_constraint WHERE conrelid='public.roleplay_sessions'::regclass AND contype='c'),
    'session_default',(SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='roleplay_sessions' AND column_name='status'),
    'base_audio_path',EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='roleplay_sessions' AND column_name='base_audio_path'),
    'studio_columns',(SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='roleplay_scenarios' AND column_name IN ('studio_turn','studio_speaker','studio_language','source_start_sec','source_end_sec')),
    'audio_jobs',to_regclass('public.roleplay_audio_jobs') IS NOT NULL,
    'archives',to_regclass('public.roleplay_library_archives') IS NOT NULL,
    'creation_receipts',to_regclass('public.roleplay_creation_requests') IS NOT NULL,
    'full_session_response_visibility',NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass) AND NOT pg_catalog.row_security_active('public.roleplay_responses'::regclass),
    'response_duplicate_groups',(SELECT count(*) FROM (SELECT scenario_id FROM public.roleplay_responses GROUP BY scenario_id HAVING count(*)>1) d),
    'dual_owner_sessions',(SELECT count(*) FROM public.roleplay_sessions WHERE interpreter_id IS NOT NULL AND recruitment_candidate_id IS NOT NULL),
    'unowned_sessions',(SELECT count(*) FROM public.roleplay_sessions WHERE interpreter_id IS NULL AND recruitment_candidate_id IS NULL)
  ),
  'activation_authorized',false
) AS report;
