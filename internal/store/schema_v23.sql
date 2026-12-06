CREATE TABLE IF NOT EXISTS ledger_entry_splits (
    split_id TEXT PRIMARY KEY NOT NULL CHECK (split_id GLOB 'spl_?*'),
    entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    category_id TEXT REFERENCES category(category_id),
    amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor)='integer' AND amount_minor>0),
    note TEXT NOT NULL DEFAULT '',
    is_aa_receivable INTEGER NOT NULL DEFAULT 0 CHECK (is_aa_receivable IN (0,1)),
    counterparty TEXT,
    reimbursement_id TEXT,
    settled_at TEXT
);
CREATE TABLE IF NOT EXISTS tags (
    tag_id TEXT PRIMARY KEY NOT NULL CHECK (tag_id GLOB 'tag_?*'),
    name TEXT NOT NULL UNIQUE,
    color_token TEXT NOT NULL DEFAULT 'slate',
    archived_at TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_entry_tags (
    entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    tag_id TEXT NOT NULL REFERENCES tags(tag_id),
    PRIMARY KEY(entry_id,tag_id)
);

-- Local AI preferences; only ciphertext is stored with the ledger. The
-- per-ledger encryption key stays in a separate owner-readable local file.
CREATE TABLE IF NOT EXISTS local_ai_preferences (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    provider TEXT NOT NULL CHECK (provider IN ('none','ollama','openai_compatible')),
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    encrypted_key BLOB
);
