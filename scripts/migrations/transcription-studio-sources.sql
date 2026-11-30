-- Additive manual migration after transcription-quota-ledger.sql.
-- Pilot only. No candidate recordings. Storage objects are managed by the Storage API.
CREATE TABLE IF NOT EXISTS transcription_private.studio_sources (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 128),
  format text NOT NULL CHECK (format IN ('mp3','wav','flac','ogg','webm','mp4','m4a')),
  byte_count integer NOT NULL CHECK (byte_count BETWEEN 1 AND 33554432),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  synthetic_confirmed boolean NOT NULL CHECK (synthetic_confirmed),
  status text NOT NULL DEFAULT 'STAGED' CHECK (status IN ('STAGED','READY','REVOKED')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at>created_at AND expires_at<=created_at+interval '24 hours')
);
CREATE INDEX IF NOT EXISTS transcription_studio_source_expiry_idx
  ON transcription_private.studio_sources(expires_at);
ALTER TABLE transcription_private.studio_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.studio_sources FROM PUBLIC,anon,authenticated,service_role;
-- Expiry blocks access; physical deletion and retention of results are separate.
