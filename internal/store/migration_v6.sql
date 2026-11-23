-- v5 -> v6 is additive: introduce venture and venture_link tables.
-- Idempotent index installation after schema_v6.sql is applied.
CREATE INDEX IF NOT EXISTS idx_venture_status ON venture(status);
CREATE INDEX IF NOT EXISTS idx_venture_link_venture ON venture_link(venture_id);
CREATE INDEX IF NOT EXISTS idx_venture_link_subject ON venture_link(subject_kind, subject_id);
