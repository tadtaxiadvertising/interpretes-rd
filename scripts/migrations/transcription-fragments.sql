-- Additive manual migration after transcription-quota-ledger.sql.
-- Separate from the single-file jobs queue; no existing worker can claim these.
CREATE TABLE IF NOT EXISTS transcription_private.batches (
  id uuid PRIMARY KEY,
  source_kind text NOT NULL CHECK (source_kind IN ('audio_studio','roleplay_response')),
  source_id text NOT NULL CHECK (source_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  pcm_sha256 text NOT NULL CHECK (pcm_sha256 ~ '^[0-9a-f]{64}$'),
  total_samples integer NOT NULL CHECK (total_samples BETWEEN 1 AND 115200000),
  chunk_count integer NOT NULL CHECK (chunk_count BETWEEN 1 AND 240),
  language text NOT NULL CHECK (language = 'auto' OR language ~ '^[a-z]{2}$'),
  model text NOT NULL CHECK (model IN ('whisper-large-v3-turbo','whisper-large-v3')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (source_kind,source_id,source_sha256,pcm_sha256,language,model)
);
CREATE TABLE IF NOT EXISTS transcription_private.fragments (
  batch_id uuid NOT NULL REFERENCES transcription_private.batches(id) ON DELETE RESTRICT,
  chunk_index integer NOT NULL CHECK (chunk_index BETWEEN 0 AND 239),
  start_sample integer NOT NULL CHECK (start_sample >= 0),
  end_sample integer NOT NULL CHECK (end_sample <= 115200000 AND end_sample > start_sample AND end_sample-start_sample <= 9600000),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','WAITING_QUOTA','COMPLETED','REVIEW_REQUIRED')),
  lease_token uuid,
  lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  provider text CHECK (provider = 'groq'),
  result jsonb CHECK (result IS NULL OR (jsonb_typeof(result)='object' AND octet_length(result::text)<=500000)),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY(batch_id,chunk_index),
  CHECK ((status='PROCESSING')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_token IS NULL)=(lease_until IS NULL)),
  CHECK ((status='COMPLETED')=(result IS NOT NULL)),
  CHECK ((status='COMPLETED')=(provider IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS transcription_one_active_fragment
  ON transcription_private.fragments(batch_id) WHERE status='PROCESSING';
ALTER TABLE transcription_private.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE transcription_private.fragments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transcription_private.batches,transcription_private.fragments FROM PUBLIC,anon,authenticated,service_role;
-- No API access or real candidate data until source authorization and retention are reviewed.
