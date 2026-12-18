CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(session_id, started_at ASC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_run_steps_run_seq ON agent_run_steps(run_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_agent_run_events_run_id ON agent_run_events(run_id, event_id ASC);
CREATE INDEX IF NOT EXISTS idx_agent_artifacts_session ON agent_artifacts(session_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_artifacts_pinned ON agent_artifacts(pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_memories_enabled ON agent_memories(enabled, scope, updated_at DESC);
