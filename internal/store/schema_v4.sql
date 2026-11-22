CREATE TABLE IF NOT EXISTS import_job (
    import_job_id TEXT PRIMARY KEY NOT NULL CHECK (import_job_id GLOB 'job_?*'),
    source_id TEXT NOT NULL REFERENCES source(source_id),
    kind TEXT NOT NULL CHECK (kind IN ('csv','image','voice')),
    content_hash TEXT NOT NULL CHECK (length(content_hash)=71 AND substr(content_hash,1,7)='sha256:' AND substr(content_hash,8) NOT GLOB '*[^0-9a-f]*'),
    status TEXT NOT NULL CHECK (status IN ('created','parsing','previewed','committed','partially_committed','failed','cancelled')),
    attempt_id TEXT,
    mime TEXT, size INTEGER NOT NULL CHECK (size>=0), captured_at TEXT NOT NULL, storage_ref TEXT,
    extractor TEXT CHECK (extractor IN ('csv_parser','ocr','stt')),
    extractor_version TEXT CHECK (kind='csv' OR length(extractor_version)>0),
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
    row_count INTEGER NOT NULL DEFAULT 0 CHECK (row_count>=0), accepted_count INTEGER NOT NULL DEFAULT 0 CHECK (accepted_count>=0),
    pending_count INTEGER NOT NULL DEFAULT 0 CHECK (pending_count>=0), duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count>=0),
    error_count INTEGER NOT NULL DEFAULT 0 CHECK (error_count>=0),
    error_code TEXT, retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0,1)),
    receipt TEXT CHECK (json_valid(receipt)),
    committed_preview_id TEXT REFERENCES import_job_preview(preview_id),
    CHECK (kind='csv' OR extractor_version IS NOT NULL),
    CHECK (row_count=accepted_count+pending_count+duplicate_count+error_count),
    CHECK ((status='failed')=(error_code IS NOT NULL)),
    CHECK ((status IN ('committed','partially_committed','failed','cancelled'))=(finished_at IS NOT NULL)),
    CHECK ((status IN ('committed','partially_committed'))=(receipt IS NOT NULL)),
    CHECK ((receipt IS NULL)=(committed_preview_id IS NULL)),
    UNIQUE (source_id,content_hash)
);
CREATE INDEX IF NOT EXISTS import_job_status ON import_job(status,created_at);

CREATE TRIGGER IF NOT EXISTS import_job_transition BEFORE UPDATE OF status ON import_job
WHEN OLD.status<>NEW.status AND NOT (
    (OLD.status='created' AND NEW.status IN ('parsing','cancelled')) OR
    (OLD.status='parsing' AND NEW.status IN ('previewed','failed')) OR
    (OLD.status='failed' AND NEW.status='parsing') OR
    (OLD.status='previewed' AND NEW.status IN ('committed','partially_committed','failed','cancelled'))
) BEGIN SELECT RAISE(ABORT,'invalid import job transition'); END;

CREATE TABLE IF NOT EXISTS import_attempt (
    attempt_id TEXT PRIMARY KEY NOT NULL,
    import_job_id TEXT NOT NULL REFERENCES import_job(import_job_id),
    extractor_version TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error_code TEXT,
    retryable INTEGER NOT NULL DEFAULT 0 CHECK(retryable IN (0,1))
);

CREATE TABLE IF NOT EXISTS import_job_preview (
    preview_id TEXT PRIMARY KEY NOT NULL,
    import_job_id TEXT NOT NULL REFERENCES import_job(import_job_id),
    attempt_id TEXT NOT NULL REFERENCES import_attempt(attempt_id),
    mapping_hash TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    failures TEXT NOT NULL CHECK(json_type(failures)='array'),
    UNIQUE(import_job_id,attempt_id,mapping_hash)
);
CREATE TABLE IF NOT EXISTS import_job_commit_key (
    idempotency_key TEXT PRIMARY KEY NOT NULL,
    import_job_id TEXT NOT NULL REFERENCES import_job(import_job_id),
    input_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_queue (
    review_id TEXT PRIMARY KEY NOT NULL CHECK(review_id GLOB 'review_?*'),
    draft_id TEXT NOT NULL REFERENCES ledger_entries(entry_id),
    import_job_id TEXT REFERENCES import_job(import_job_id),
    pending_reason TEXT NOT NULL CHECK(pending_reason IN ('missing_evidence','amount_inferred','source_conflict','duplicate_candidate','invalid_mapping')),
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired','confirmed')),
    confidence REAL CHECK(confidence BETWEEN 0 AND 1),
    evidence_refs TEXT NOT NULL CHECK(json_type(evidence_refs)='array' AND json_array_length(evidence_refs)>0),
    assigned_to TEXT,
    revision INTEGER NOT NULL CHECK(revision>0),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS review_queue_active_draft ON review_queue(draft_id) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS review_queue_job ON review_queue(import_job_id);

CREATE TABLE IF NOT EXISTS review_ticket (
    ticket_id TEXT PRIMARY KEY NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    command TEXT NOT NULL CHECK(json_valid(command)),
    summary_hash TEXT NOT NULL,
    issued_at TEXT NOT NULL, expires_at TEXT NOT NULL,
    consumed_at TEXT
);
CREATE TABLE IF NOT EXISTS review_receipt (
    idempotency_key TEXT PRIMARY KEY NOT NULL,
    ticket_id TEXT NOT NULL UNIQUE REFERENCES review_ticket(ticket_id),
    input_hash TEXT NOT NULL,
    receipt TEXT NOT NULL CHECK(json_valid(receipt))
);
