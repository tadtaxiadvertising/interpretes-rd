-- Manual additive migration. Apply after transcription-quota-ledger.sql.
-- Staged credentials are never selected by the transcription runtime.
CREATE TABLE IF NOT EXISTS transcription_private.provider_credentials (
  provider text PRIMARY KEY CHECK (provider = 'groq'),
  revision uuid NOT NULL,
  sealed_key text NOT NULL CHECK (length(sealed_key) BETWEEN 1 AND 2048),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE transcription_private.provider_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.provider_credentials FROM PUBLIC, anon, authenticated, service_role;
-- Server ownership or a separately reviewed least-privilege grant is required.
