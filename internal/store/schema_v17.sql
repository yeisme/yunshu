-- Schema v17: Extend entity_appearance entity_type CHECK to allow 'venture'.
CREATE TABLE IF NOT EXISTS entity_appearance (
    appearance_id TEXT PRIMARY KEY NOT NULL CHECK (appearance_id GLOB 'apr_?*'),
    entity_type   TEXT NOT NULL CHECK (entity_type IN ('account', 'subscription', 'asset', 'liability', 'goal', 'category', 'venture')),
    entity_id     TEXT NOT NULL,
    icon_mode     TEXT NOT NULL CHECK (icon_mode IN ('auto', 'preset', 'url', 'attachment', 'none')),
    icon_value    TEXT NOT NULL DEFAULT '',
    card_style    TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL,
    UNIQUE(entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_appearance_type_id ON entity_appearance(entity_type, entity_id);
