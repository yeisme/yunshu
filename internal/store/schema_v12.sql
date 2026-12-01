-- Schema v12: Evidence Vault (content-addressed attachment blobs, append-only entity links) and Entity Memos.
CREATE TABLE IF NOT EXISTS attachment_blob (
    blob_id       TEXT PRIMARY KEY NOT NULL CHECK (blob_id GLOB 'blb_?*'),
    sha256        TEXT NOT NULL UNIQUE,
    mime_type     TEXT NOT NULL,
    ext           TEXT NOT NULL,
    byte_size     INTEGER NOT NULL CHECK (typeof(byte_size) = 'integer' AND byte_size > 0 AND byte_size <= 20971520),
    width         INTEGER,
    height        INTEGER,
    orig_filename TEXT NOT NULL DEFAULT '',
    exif_stripped INTEGER NOT NULL CHECK (exif_stripped IN (0, 1)),
    rel_path      TEXT NOT NULL,
    thumb_rel_path TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachment_link (
    link_id     TEXT PRIMARY KEY NOT NULL CHECK (link_id GLOB 'att_?*'),
    blob_id     TEXT NOT NULL REFERENCES attachment_blob(blob_id),
    entity_type TEXT NOT NULL CHECK (entity_type IN ('entry', 'reimbursement', 'goal', 'asset', 'liability', 'valuation', 'account')),
    entity_id   TEXT NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('receipt', 'invoice', 'payment_proof', 'vision_cover', 'vision_gallery', 'statement', 'contract', 'other')),
    caption     TEXT NOT NULL DEFAULT '',
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    removed_at  TEXT
);

CREATE TRIGGER IF NOT EXISTS trg_attachment_link_no_delete BEFORE DELETE ON attachment_link
BEGIN
    SELECT RAISE(ABORT, 'attachment link is append-only; set removed_at');
END;

CREATE TABLE IF NOT EXISTS entity_memo (
    memo_id       TEXT PRIMARY KEY NOT NULL CHECK (memo_id GLOB 'mem_?*'),
    entity_type   TEXT NOT NULL CHECK (entity_type IN ('entry', 'reimbursement', 'goal', 'asset', 'liability', 'account')),
    entity_id     TEXT NOT NULL,
    tags_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_type(tags_json) = 'array'),
    order_no      TEXT NOT NULL DEFAULT '',
    warranty_until TEXT,
    companion     TEXT NOT NULL DEFAULT '',
    location      TEXT NOT NULL DEFAULT '',
    external_url  TEXT NOT NULL DEFAULT '',
    vision_story  TEXT NOT NULL DEFAULT '',
    memo_markdown TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL,
    UNIQUE(entity_type, entity_id)
);
