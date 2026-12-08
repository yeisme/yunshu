-- Schema v19: cross-module planning tasks and subtasks for timeline progress tracking.
CREATE TABLE IF NOT EXISTS planning_tasks (
    task_id             TEXT PRIMARY KEY NOT NULL CHECK (task_id GLOB 'tsk_?*'),
    subject_kind        TEXT NOT NULL CHECK (subject_kind IN ('goal', 'venture', 'subscription', 'budget', 'standalone')),
    subject_id          TEXT NOT NULL DEFAULT '',
    title               TEXT NOT NULL CHECK (length(trim(title)) > 0),
    notes               TEXT NOT NULL DEFAULT '',
    due_date            TEXT,
    priority            TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
    starred             INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
    done                INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
    completed_at        TEXT,
    target_amount_minor INTEGER CHECK (target_amount_minor IS NULL OR (typeof(target_amount_minor) = 'integer' AND target_amount_minor >= 0)),
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    sort_order          INTEGER NOT NULL DEFAULT 0,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_planning_tasks_subject ON planning_tasks(status, subject_kind, subject_id);

CREATE TABLE IF NOT EXISTS planning_subtasks (
    subtask_id TEXT PRIMARY KEY NOT NULL CHECK (subtask_id GLOB 'subt_?*'),
    task_id    TEXT NOT NULL REFERENCES planning_tasks(task_id),
    title      TEXT NOT NULL CHECK (length(trim(title)) > 0),
    done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
    status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_planning_subtasks_task ON planning_subtasks(task_id, status, sort_order);
