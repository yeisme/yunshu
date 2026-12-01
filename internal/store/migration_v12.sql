-- v11 -> v12: attachment vault and entity memo lookup indexes.
CREATE INDEX IF NOT EXISTS idx_attachment_link_entity ON attachment_link(entity_type, entity_id, removed_at);
CREATE INDEX IF NOT EXISTS idx_attachment_link_blob ON attachment_link(blob_id);
