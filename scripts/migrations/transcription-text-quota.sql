-- Manual additive migration after transcription-quota-ledger.sql.
-- Store reservations only: no prompts, transcripts, secrets or identifiers.
CREATE TABLE IF NOT EXISTS transcription_private.text_quota_reservations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  model text NOT NULL CHECK (model IN ('openai/gpt-oss-20b','openai/gpt-oss-120b')),
  estimated_tokens integer NOT NULL CHECK (estimated_tokens BETWEEN 1 AND 7200),
  reserved_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX IF NOT EXISTS transcription_text_quota_time_idx
  ON transcription_private.text_quota_reservations(reserved_at);
ALTER TABLE transcription_private.text_quota_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.text_quota_reservations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE transcription_private.text_quota_reservations_id_seq FROM PUBLIC, anon, authenticated, service_role;
