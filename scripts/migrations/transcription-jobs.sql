-- Additive manual migration; apply after transcription-quota-ledger.sql.
-- Never expose this schema via the Data API. No remote URLs or API credentials.
CREATE TABLE IF NOT EXISTS transcription_private.jobs (
  id uuid PRIMARY KEY,
  source_kind text NOT NULL CHECK (source_kind IN ('roleplay_response','audio_studio')),
  source_id text NOT NULL CHECK (source_id ~ '^[A-Za-z0-9_-]{1,128}
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN
    ('PENDING','PREPARING','PROCESSING','WAITING_QUOTA','COMPLETED','REVIEW_REQUIRED','FAILED','CANCELLED')),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  provider text CHECK (provider ~ '^[a-z][a-z0-9_-]{0,39}$'),
  result jsonb CHECK (result IS NULL OR (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 2000000)),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (source_kind, source_id, source_sha256),
  CHECK ((status IN ('PREPARING','PROCESSING')) = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((status = 'COMPLETED') = (result IS NOT NULL)),
  CHECK ((status = 'COMPLETED') = (provider IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS transcription_jobs_pending_idx
  ON transcription_private.jobs (available_at, created_at)
  WHERE status IN ('PENDING','WAITING_QUOTA');
CREATE INDEX IF NOT EXISTS transcription_jobs_lease_idx
  ON transcription_private.jobs (lease_until)
  WHERE status IN ('PREPARING','PROCESSING');
ALTER TABLE transcription_private.jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.jobs FROM PUBLIC, anon, authenticated, service_role;
-- Ownership/runtime access and source authorization must be verified separately.
),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN
    ('PENDING','PREPARING','PROCESSING','WAITING_QUOTA','COMPLETED','REVIEW_REQUIRED','FAILED','CANCELLED')),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  provider text CHECK (provider ~ '^[a-z][a-z0-9_-]{0,39}$'),
  result jsonb CHECK (result IS NULL OR (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 2000000)),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (source_kind, source_id, source_sha256),
  CHECK ((status IN ('PREPARING','PROCESSING')) = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((status = 'COMPLETED') = (result IS NOT NULL)),
  CHECK ((status = 'COMPLETED') = (provider IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS transcription_jobs_pending_idx
  ON transcription_private.jobs (available_at, created_at)
  WHERE status IN ('PENDING','WAITING_QUOTA');
CREATE INDEX IF NOT EXISTS transcription_jobs_lease_idx
  ON transcription_private.jobs (lease_until)
  WHERE status IN ('PREPARING','PROCESSING');
ALTER TABLE transcription_private.jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.jobs FROM PUBLIC, anon, authenticated, service_role;
-- Ownership/runtime access and source authorization must be verified separately.
