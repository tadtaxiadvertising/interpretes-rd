-- Apply after transcription-fragments.sql. One pilot batch per immutable source.
-- If duplicates already exist, index creation fails; review them manually.
-- Do not resolve conflicts by deleting completed results or resending audio.
CREATE UNIQUE INDEX IF NOT EXISTS transcription_studio_one_batch_per_source
  ON transcription_private.batches(source_id) WHERE source_kind='audio_studio';
