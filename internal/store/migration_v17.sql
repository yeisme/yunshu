-- Migration v16 -> v17: rebuild entity_appearance preserving all existing rows so entity_type CHECK allows 'venture'.
CREATE TABLE entity_appearance_v17 (
    appearance_id TEXT PRIMARY KEY NOT NULL CHECK (appearance_id GLOB 'apr_?*'),
    entity_type   TEXT NOT NULL CHECK (entity_type IN ('account', 'subscription', 'asset', 'liability', 'goal', 'category', 'venture')),
    entity_id     TEXT NOT NULL,
    icon_mode     TEXT NOT NULL CHECK (icon_mode IN ('auto', 'preset', 'url', 'attachment', 'none')),
    icon_value    TEXT NOT NULL DEFAULT '',
    card_style    TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL,
    UNIQUE(entity_type, entity_id)
);

INSERT INTO entity_appearance_v17(appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at)
SELECT appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at
FROM entity_appearance;

DROP TABLE entity_appearance;
ALTER TABLE entity_appearance_v17 RENAME TO entity_appearance;
CREATE INDEX IF NOT EXISTS idx_entity_appearance_type_id ON entity_appearance(entity_type, entity_id);
