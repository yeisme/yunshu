-- Native Autonomous Financial Agent Runtime (v24)
-- Stores encrypted provider profiles, multi-session conversations, async runs,
-- real tool execution traces, live streaming events, reusable artifacts, and
-- user-governed cross-session financial memories.

CREATE TABLE IF NOT EXISTS agent_provider_profiles (
    profile_id TEXT PRIMARY KEY NOT NULL CHECK (profile_id GLOB 'agp_?*'),
    name TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('deepseek','glm','openai_compatible','ollama','gemini')),
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    encrypted_key BLOB,
    key_hint TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    max_steps INTEGER NOT NULL DEFAULT 12 CHECK (max_steps BETWEEN 1 AND 32),
    temperature_bp INTEGER NOT NULL DEFAULT 200 CHECK (temperature_bp BETWEEN 0 AND 2000),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_sessions (
    session_id TEXT PRIMARY KEY NOT NULL CHECK (session_id GLOB 'ags_?*'),
    title TEXT NOT NULL,
    context_route TEXT NOT NULL DEFAULT 'agents',
    context_summary TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_runs (
    run_id TEXT PRIMARY KEY NOT NULL CHECK (run_id GLOB 'agr_?*'),
    session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    context_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context_json)),
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
    plan_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(plan_json)),
    final_answer TEXT NOT NULL DEFAULT '',
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    tool_call_count INTEGER NOT NULL DEFAULT 0,
    draft_count INTEGER NOT NULL DEFAULT 0,
    artifact_count INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_run_steps (
    step_id TEXT PRIMARY KEY NOT NULL CHECK (step_id GLOB 'agst_?*'),
    run_id TEXT NOT NULL REFERENCES agent_runs(run_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('thought','plan','tool_call','proposal','artifact','error','system')),
    tool_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled')),
    input_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input_json)),
    output_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(output_json)),
    refs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(refs_json)),
    summary TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_run_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES agent_runs(run_id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_artifacts (
    artifact_id TEXT PRIMARY KEY NOT NULL CHECK (artifact_id GLOB 'aga_?*'),
    session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
    run_id TEXT REFERENCES agent_runs(run_id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('report','budget_plan','audit_memo','cashflow_plan','rule_pack','checklist','analysis')),
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    content_md TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data_json)),
    refs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(refs_json)),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_memories (
    memory_id TEXT PRIMARY KEY NOT NULL CHECK (memory_id GLOB 'agm_?*'),
    scope TEXT NOT NULL DEFAULT 'ledger' CHECK (scope IN ('ledger','preference','workflow','lesson')),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    source_run_id TEXT REFERENCES agent_runs(run_id) ON DELETE SET NULL,
    confidence REAL NOT NULL DEFAULT 0.9,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
