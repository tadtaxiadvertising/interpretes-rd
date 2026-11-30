-- Apply after transcription-studio-sources.sql, before enabling upload.
-- Preserve IDs forever; only verified deletion releases a reservation.
ALTER TABLE transcription_private.studio_sources
  ADD COLUMN IF NOT EXISTS released_at timestamptz;
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='transcription_private.studio_sources'::regclass
      AND conname='transcription_studio_source_release_guard') THEN
    ALTER TABLE transcription_private.studio_sources ADD CONSTRAINT transcription_studio_source_release_guard
      CHECK (released_at IS NULL OR (status='REVOKED' AND released_at>=expires_at));
  END IF;
END
$migration$;
CREATE INDEX IF NOT EXISTS transcription_studio_source_unreleased_idx
  ON transcription_private.studio_sources(expires_at) WHERE released_at IS NULL;
