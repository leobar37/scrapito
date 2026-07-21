-- 0011_price_observation_source_hash.sql — additive column on price_observations
-- recording why this row exists (FR-006). Nullable so legacy rows remain valid
-- per NFR-005; no destructive operations; no DEFAULT.
ALTER TABLE price_observations ADD COLUMN source_hash TEXT;
-- Inspection aid for retrospective diagnosis (optional, additive, IF NOT EXISTS).
CREATE INDEX IF NOT EXISTS idx_price_observations_source_hash ON price_observations(source_hash);
