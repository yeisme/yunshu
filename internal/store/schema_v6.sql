-- Schema v6: Venture P&L entities (spec/venture-pnl.md §2.2 & §2.3).
-- Cross-cutting dimension orthogonal to ledger categories and goals.

CREATE TABLE IF NOT EXISTS venture (
    venture_id TEXT PRIMARY KEY NOT NULL CHECK (venture_id GLOB 'vn_?*'),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    kind TEXT NOT NULL CHECK (kind IN ('content','service','product','other')),
    started_on TEXT NOT NULL CHECK (started_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    ended_on TEXT CHECK (ended_on IS NULL OR (ended_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND ended_on >= started_on)),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','ended')),
    revenue_target_minor INTEGER CHECK (revenue_target_minor IS NULL OR (typeof(revenue_target_minor) = 'integer' AND revenue_target_minor >= 0)),
    notes TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS venture_link (
    link_id TEXT PRIMARY KEY NOT NULL CHECK (link_id GLOB 'vln_?*'),
    venture_id TEXT NOT NULL REFERENCES venture(venture_id) ON DELETE CASCADE,
    subject_kind TEXT NOT NULL CHECK (subject_kind IN ('entry','subscription','asset')),
    subject_id TEXT NOT NULL CHECK (length(trim(subject_id)) > 0),
    role TEXT NOT NULL CHECK (role IN ('cost','revenue','both','shared')),
    share_bp INTEGER NOT NULL DEFAULT 10000 CHECK (typeof(share_bp) = 'integer' AND share_bp >= 0 AND share_bp <= 10000),
    attribution TEXT NOT NULL DEFAULT 'direct' CHECK (attribution IN ('direct','allocated')),
    note TEXT,
    UNIQUE(venture_id, subject_kind, subject_id)
);

-- Hard honesty constraint #5: never double-count a shared subject across ventures.
-- Sum of share_bp for any (subject_kind, subject_id) across all ventures must be <= 10000.
CREATE TRIGGER IF NOT EXISTS venture_link_share_cap_insert AFTER INSERT ON venture_link
WHEN (SELECT COALESCE(SUM(share_bp), 0) FROM venture_link WHERE subject_kind = NEW.subject_kind AND subject_id = NEW.subject_id) > 10000
BEGIN SELECT RAISE(ABORT, 'YUNSHU_VENTURE_SHARE_EXCEEDED'); END;

CREATE TRIGGER IF NOT EXISTS venture_link_share_cap_update AFTER UPDATE OF share_bp, subject_kind, subject_id ON venture_link
WHEN (SELECT COALESCE(SUM(share_bp), 0) FROM venture_link WHERE subject_kind = NEW.subject_kind AND subject_id = NEW.subject_id) > 10000
BEGIN SELECT RAISE(ABORT, 'YUNSHU_VENTURE_SHARE_EXCEEDED'); END;
