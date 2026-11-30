-- Manual, additive migration. Use scripts/run-migration.ts with --transaction.
-- No provider credentials, candidate identifiers, audio or transcript content.
CREATE SCHEMA IF NOT EXISTS transcription_private;
REVOKE ALL ON SCHEMA transcription_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS transcription_private.quota_reservations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL CHECK (provider = 'groq'),
  audio_seconds integer NOT NULL CHECK (audio_seconds BETWEEN 10 AND 6480),
  reserved_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX IF NOT EXISTS transcription_quota_provider_time_idx
  ON transcription_private.quota_reservations (provider, reserved_at);
ALTER TABLE transcription_private.quota_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.quota_reservations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA transcription_private FROM PUBLIC, anon, authenticated, service_role;
-- Direct server connection must own the table or have a separately reviewed
-- least-privilege grant and RLS policy. No browser or service-role API access.
