-- Manual additive migration; apply after transcription-credential-vault.sql.
-- Selection is not activation. Runtime still requires explicit deployment gates.
CREATE TABLE IF NOT EXISTS transcription_private.provider_selection (
  provider text PRIMARY KEY CHECK (provider = 'groq'),
  credential_revision uuid NOT NULL,
  verified_model text NOT NULL CHECK (verified_model IN ('whisper-large-v3-turbo','whisper-large-v3')),
  verified_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE transcription_private.provider_selection ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.provider_selection FROM PUBLIC, anon, authenticated, service_role;
-- Runtime joins the current credential revision; replacing it invalidates selection.
