package agentrt

// ProviderPreset describes a supported LLM provider option for configuration UI.
type ProviderPreset struct {
	Provider        string `json:"provider"`
	Label           string `json:"label"`
	DefaultBaseURL  string `json:"default_base_url"`
	DefaultModel    string `json:"default_model"`
	RequiresKey     bool   `json:"requires_key"`
	EnvKeyAvailable bool   `json:"env_key_available"`
	EnvKeyLabel     string `json:"env_key_label,omitempty"`
}

// ProviderProfile is the sanitized view of a persisted AI provider profile.
// Plaintext API keys are never returned to callers.
type ProviderProfile struct {
	ProfileID     string `json:"profile_id"`
	Name          string `json:"name"`
	Provider      string `json:"provider"`
	BaseURL       string `json:"base_url"`
	Model         string `json:"model"`
	HasAPIKey     bool   `json:"has_api_key"`
	KeyHint       string `json:"key_hint"`
	IsDefault     bool   `json:"is_default"`
	Enabled       bool   `json:"enabled"`
	MaxSteps      int    `json:"max_steps"`
	TemperatureBP int    `json:"temperature_bp"`
	CreatedAt     string `json:"created_at"`
	UpdatedAt     string `json:"updated_at"`
}

// ProviderProfileSaveRequest creates or updates a persisted AI provider profile.
type ProviderProfileSaveRequest struct {
	ProfileID     string `json:"profile_id,omitempty"`
	Name          string `json:"name"`
	Provider      string `json:"provider"`
	BaseURL       string `json:"base_url"`
	Model         string `json:"model"`
	APIKey        string `json:"api_key,omitempty"`
	UseEnvKey     bool   `json:"use_env_key,omitempty"`
	ClearAPIKey   bool   `json:"clear_api_key,omitempty"`
	IsDefault     bool   `json:"is_default"`
	Enabled       *bool  `json:"enabled,omitempty"`
	MaxSteps      int    `json:"max_steps,omitempty"`
	TemperatureBP int    `json:"temperature_bp,omitempty"`
}

// ProviderTestRequest tests connectivity to a saved profile or unsaved draft settings.
type ProviderTestRequest struct {
	ProfileID string `json:"profile_id,omitempty"`
	Provider  string `json:"provider,omitempty"`
	BaseURL   string `json:"base_url,omitempty"`
	Model     string `json:"model,omitempty"`
	APIKey    string `json:"api_key,omitempty"`
	UseEnvKey bool   `json:"use_env_key,omitempty"`
}

// ProviderTestResult reports live model endpoint verification metrics.
type ProviderTestResult struct {
	OK          bool   `json:"ok"`
	Provider    string `json:"provider"`
	BaseURL     string `json:"base_url"`
	Model       string `json:"model"`
	LatencyMS   int64  `json:"latency_ms"`
	SampleReply string `json:"sample_reply,omitempty"`
	Error       string `json:"error,omitempty"`
}

// WorkspaceSnapshot aggregates provider profiles, presets, sessions, artifacts,
// memories, and the native tool catalog for the Agent Workspace screen.
type WorkspaceSnapshot struct {
	Providers []ProviderProfile `json:"providers"`
	Presets   []ProviderPreset  `json:"presets"`
	Sessions  []SessionSummary  `json:"sessions"`
	Artifacts []ArtifactRecord  `json:"artifacts"`
	Memories  []MemoryRecord    `json:"memories"`
	Tools     []ToolCatalogItem `json:"tools"`
}

// ToolCatalogItem describes one native financial tool exposed to the Agent runtime.
type ToolCatalogItem struct {
	Name           string `json:"name"`
	Title          string `json:"title"`
	Category       string `json:"category"`
	Permission     string `json:"permission"` // R | D | P
	Description    string `json:"description"`
	ConcurrentSafe bool   `json:"concurrent_safe"`
}

// SessionSummary describes a persisted Agent conversation / mission thread.
type SessionSummary struct {
	SessionID      string `json:"session_id"`
	Title          string `json:"title"`
	ContextRoute   string `json:"context_route"`
	ContextSummary string `json:"context_summary"`
	Status         string `json:"status"`
	RunCount       int    `json:"run_count"`
	LastRunStatus  string `json:"last_run_status,omitempty"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

// SessionCreateRequest creates a new Agent session.
type SessionCreateRequest struct {
	Title          string `json:"title,omitempty"`
	ContextRoute   string `json:"context_route,omitempty"`
	ContextSummary string `json:"context_summary,omitempty"`
}

// SessionDetail returns a session together with its ordered runs and artifacts.
type SessionDetail struct {
	Session   SessionSummary   `json:"session"`
	Runs      []RunSnapshot    `json:"runs"`
	Artifacts []ArtifactRecord `json:"artifacts"`
}

// PlanStep represents one live step in an Agent run's structured execution plan.
type PlanStep struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"` // pending | in_progress | completed | failed | skipped
	Detail string `json:"detail,omitempty"`
}

// AgentProposal represents an actionable draft or mutation produced by an Agent run.
type AgentProposal struct {
	ProposalID    string   `json:"proposal_id"`
	Kind          string   `json:"kind"` // ledger_draft | subscription_change | anomaly_triage | budget | rule | task
	Action        string   `json:"action"`
	TargetID      string   `json:"target_id"`
	TokenID       string   `json:"token_id,omitempty"`
	Title         string   `json:"title"`
	Summary       string   `json:"summary"`
	AmountMinor   *int64   `json:"amount_minor,omitempty"`
	Currency      string   `json:"currency,omitempty"`
	NeedsApproval bool     `json:"needs_approval"`
	Status        string   `json:"status"` // pending | applied | approved | rejected
	Refs          []string `json:"refs"`
}

// RunStep records one persisted trace step (tool call, plan update, proposal, artifact, error).
type RunStep struct {
	StepID     string   `json:"step_id"`
	RunID      string   `json:"run_id"`
	Seq        int      `json:"seq"`
	Kind       string   `json:"kind"`
	ToolName   string   `json:"tool_name"`
	Title      string   `json:"title"`
	Status     string   `json:"status"`
	InputJSON  string   `json:"input_json"`
	OutputJSON string   `json:"output_json"`
	Refs       []string `json:"refs"`
	Summary    string   `json:"summary"`
	DurationMS int64    `json:"duration_ms"`
	CreatedAt  string   `json:"created_at"`
	UpdatedAt  string   `json:"updated_at"`
}

// RunContext carries optional UI screen context into an Agent run.
type RunContext struct {
	Route    string `json:"route,omitempty"`
	EntityID string `json:"entity_id,omitempty"`
	Month    string `json:"month,omitempty"`
	Note     string `json:"note,omitempty"`
}

// RunStartRequest launches a new asynchronous Agent run inside a session.
type RunStartRequest struct {
	SessionID    string     `json:"session_id,omitempty"`
	Prompt       string     `json:"prompt"`
	ProfileID    string     `json:"profile_id,omitempty"`
	Context      RunContext `json:"context,omitempty"`
	MaxSteps     int        `json:"max_steps,omitempty"`
	SessionTitle string     `json:"session_title,omitempty"`
}

// RunSnapshot is the complete persisted snapshot of an Agent run.
type RunSnapshot struct {
	RunID            string           `json:"run_id"`
	SessionID        string           `json:"session_id"`
	Prompt           string           `json:"prompt"`
	Context          RunContext       `json:"context"`
	Provider         string           `json:"provider"`
	Model            string           `json:"model"`
	Status           string           `json:"status"`
	Plan             []PlanStep       `json:"plan"`
	Steps            []RunStep        `json:"steps"`
	Proposals        []AgentProposal  `json:"proposals"`
	Artifacts        []ArtifactRecord `json:"artifacts"`
	FinalAnswer      string           `json:"final_answer"`
	ErrorCode        string           `json:"error_code,omitempty"`
	ErrorMessage     string           `json:"error_message,omitempty"`
	ToolCallCount    int              `json:"tool_call_count"`
	DraftCount       int              `json:"draft_count"`
	ArtifactCount    int              `json:"artifact_count"`
	PromptTokens     int              `json:"prompt_tokens"`
	CompletionTokens int              `json:"completion_tokens"`
	StartedAt        string           `json:"started_at"`
	FinishedAt       string           `json:"finished_at,omitempty"`
	UpdatedAt        string           `json:"updated_at"`
}

// RunEvent is one live streaming event persisted in agent_run_events and broadcast via SSE.
type RunEvent struct {
	EventID     int64  `json:"event_id"`
	RunID       string `json:"run_id"`
	EventType   string `json:"event_type"`
	PayloadJSON string `json:"payload_json"`
	CreatedAt   string `json:"created_at"`
}

// RunEventsPage returns incremental run events plus the latest run snapshot.
type RunEventsPage struct {
	Run         RunSnapshot `json:"run"`
	Events      []RunEvent  `json:"events"`
	LastEventID int64       `json:"last_event_id"`
	Done        bool        `json:"done"`
}

// ArtifactRecord is a persisted reusable financial artifact produced by an Agent run.
type ArtifactRecord struct {
	ArtifactID string   `json:"artifact_id"`
	SessionID  string   `json:"session_id"`
	RunID      string   `json:"run_id,omitempty"`
	Kind       string   `json:"kind"`
	Title      string   `json:"title"`
	Summary    string   `json:"summary"`
	ContentMD  string   `json:"content_md"`
	DataJSON   string   `json:"data_json"`
	Refs       []string `json:"refs"`
	Pinned     bool     `json:"pinned"`
	CreatedAt  string   `json:"created_at"`
	UpdatedAt  string   `json:"updated_at"`
}

// ArtifactUpdateRequest allows users to edit, annotate, or pin saved artifacts.
type ArtifactUpdateRequest struct {
	Title     *string `json:"title,omitempty"`
	Summary   *string `json:"summary,omitempty"`
	ContentMD *string `json:"content_md,omitempty"`
	Pinned    *bool   `json:"pinned,omitempty"`
}

// MemoryRecord is a persisted cross-session financial preference or lesson.
type MemoryRecord struct {
	MemoryID    string  `json:"memory_id"`
	Scope       string  `json:"scope"`
	Title       string  `json:"title"`
	Content     string  `json:"content"`
	SourceRunID string  `json:"source_run_id,omitempty"`
	Confidence  float64 `json:"confidence"`
	Enabled     bool    `json:"enabled"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
}

// MemoryUpsertRequest creates or updates a persisted Agent memory entry.
type MemoryUpsertRequest struct {
	MemoryID   string   `json:"memory_id,omitempty"`
	Scope      string   `json:"scope"`
	Title      string   `json:"title"`
	Content    string   `json:"content"`
	Confidence *float64 `json:"confidence,omitempty"`
	Enabled    *bool    `json:"enabled,omitempty"`
}
