package synchub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	AgentNodeOnlineWindow       = 90 * time.Second
	DefaultRoutineSchedulerTick = 15 * time.Second
	MaxRoutinePollWait          = 25 * time.Second
)

// AgentNode represents a registered remote agent worker host.
type AgentNode struct {
	NodeID          string   `json:"node_id"`
	AgentKeyID      string   `json:"agent_key_id"`
	AgentName       string   `json:"agent_name"`
	Hostname        string   `json:"hostname"`
	Platform        string   `json:"platform,omitempty"`
	Version         string   `json:"version,omitempty"`
	Capabilities    []string `json:"capabilities"`
	Status          string   `json:"status"`
	CurrentTask     string   `json:"current_task,omitempty"`
	CurrentRunID    string   `json:"current_run_id,omitempty"`
	ClientIP        string   `json:"client_ip,omitempty"`
	NetworkZone     string   `json:"network_zone,omitempty"`
	LastHeartbeatAt string   `json:"last_heartbeat_at"`
	CreatedAt       string   `json:"created_at,omitempty"`
}

// AgentHeartbeatRequest is accepted by POST /v1/agents/heartbeat.
type AgentHeartbeatRequest struct {
	NodeID       string   `json:"node_id,omitempty"`
	Name         string   `json:"name,omitempty"`
	AgentName    string   `json:"agent_name,omitempty"`
	Hostname     string   `json:"hostname,omitempty"`
	Platform     string   `json:"platform,omitempty"`
	Version      string   `json:"version,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
	Status       string   `json:"status,omitempty"`
	CurrentRunID string   `json:"current_run_id,omitempty"`
	CurrentTask  string   `json:"current_task,omitempty"`
}

// AgentRoutine represents a scheduled, event-driven, or manual financial guard routine.
type AgentRoutine struct {
	RoutineID  string `json:"routine_id"`
	Name       string `json:"name"`
	Template   string `json:"template"`
	Trigger    string `json:"trigger"`
	CronExpr   string `json:"cron_expr,omitempty"`
	EventType  string `json:"event_type,omitempty"`
	Executor   string `json:"executor"`
	AgentKeyID string `json:"agent_key_id,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	Enabled    bool   `json:"enabled"`
	LastRunAt  string `json:"last_run_at,omitempty"`
	NextRunAt  string `json:"next_run_at,omitempty"`
	LastStatus string `json:"last_status,omitempty"`
	CreatedAt  string `json:"created_at"`
	UpdatedAt  string `json:"updated_at,omitempty"`
}

// CreateRoutineRequest is accepted by POST /v1/routines.
type CreateRoutineRequest struct {
	Name       string `json:"name"`
	Template   string `json:"template"`
	Trigger    string `json:"trigger"`
	CronExpr   string `json:"cron_expr,omitempty"`
	EventType  string `json:"event_type,omitempty"`
	Executor   string `json:"executor"`
	AgentKeyID string `json:"agent_key_id,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	Enabled    *bool  `json:"enabled,omitempty"`
}

// UpdateRoutineRequest is accepted by PATCH /v1/routines/{id}.
type UpdateRoutineRequest struct {
	Name       *string `json:"name,omitempty"`
	Template   *string `json:"template,omitempty"`
	Trigger    *string `json:"trigger,omitempty"`
	CronExpr   *string `json:"cron_expr,omitempty"`
	EventType  *string `json:"event_type,omitempty"`
	Executor   *string `json:"executor,omitempty"`
	AgentKeyID *string `json:"agent_key_id,omitempty"`
	Prompt     *string `json:"prompt,omitempty"`
	Enabled    *bool   `json:"enabled,omitempty"`
}

// AgentRoutineRun represents one execution of a routine.
type AgentRoutineRun struct {
	RunID       string         `json:"run_id"`
	RoutineID   string         `json:"routine_id"`
	RoutineName string         `json:"routine_name,omitempty"`
	Template    string         `json:"template,omitempty"`
	Prompt      string         `json:"prompt,omitempty"`
	Config      map[string]any `json:"config,omitempty"`
	Executor    string         `json:"executor"`
	AgentKeyID  string         `json:"agent_key_id,omitempty"`
	NodeID      string         `json:"node_id,omitempty"`
	Status      string         `json:"status"`
	Summary     string         `json:"summary,omitempty"`
	Output      map[string]any `json:"output,omitempty"`
	AuditID     string         `json:"audit_id,omitempty"`
	Error       string         `json:"error,omitempty"`
	StartedAt   string         `json:"started_at"`
	FinishedAt  string         `json:"finished_at,omitempty"`
	DurationMS  int64          `json:"duration_ms,omitempty"`
}

// CompleteRoutineRunRequest is accepted by POST /v1/routines/runs/{run_id}/complete.
type CompleteRoutineRunRequest struct {
	Status       string          `json:"status"`
	SummaryText  string          `json:"summary_text,omitempty"`
	Summary      string          `json:"summary,omitempty"`
	ResultJSON   json.RawMessage `json:"result_json,omitempty"`
	Output       json.RawMessage `json:"output,omitempty"`
	AuditID      string          `json:"audit_id,omitempty"`
	ErrorMessage string          `json:"error_message,omitempty"`
	Error        string          `json:"error,omitempty"`
}

// AgentDispatchConfig configures AgentDispatchManager.
type AgentDispatchConfig struct {
	Store          *HubStore
	Broker         *EventBroker
	Clock          func() time.Time
	Sentinel       *Sentinel
	LedgerProvider LedgerProviderFunc
	AgentVaultDir  string
	ExpectedPubB64 string
	TickInterval   time.Duration
}

// AgentDispatchManager owns Agent Node heartbeats, Financial Routines CRUD,
// the 5-field Asia/Shanghai Cron scheduler, builtin deterministic runners,
// and remote worker poll/complete queues.
type AgentDispatchManager struct {
	store          *HubStore
	broker         *EventBroker
	clock          func() time.Time
	sentinel       *Sentinel
	ledgerProvider LedgerProviderFunc
	agentVaultDir  string
	expectedPubB64 string
	tickInterval   time.Duration

	mu       sync.Mutex
	running  bool
	cancelFn context.CancelFunc
	wg       sync.WaitGroup
}

// NewAgentDispatchManager constructs an AgentDispatchManager.
func NewAgentDispatchManager(cfg AgentDispatchConfig) *AgentDispatchManager {
	tick := cfg.TickInterval
	if tick <= 0 {
		tick = DefaultRoutineSchedulerTick
	}
	return &AgentDispatchManager{
		store:          cfg.Store,
		broker:         cfg.Broker,
		clock:          cfg.Clock,
		sentinel:       cfg.Sentinel,
		ledgerProvider: cfg.LedgerProvider,
		agentVaultDir:  strings.TrimSpace(cfg.AgentVaultDir),
		expectedPubB64: strings.TrimSpace(cfg.ExpectedPubB64),
		tickInterval:   tick,
	}
}

func (m *AgentDispatchManager) nowShanghai() time.Time {
	return m.clock().In(model.Shanghai)
}

// Start begins the background cron scheduler loop. Safe to call multiple times.
func (m *AgentDispatchManager) Start(ctx context.Context) {
	m.mu.Lock()
	if m.running {
		m.mu.Unlock()
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	runCtx, cancel := context.WithCancel(ctx)
	m.cancelFn = cancel
	m.running = true
	m.wg.Add(1)
	m.mu.Unlock()

	go func() {
		defer m.wg.Done()
		ticker := time.NewTicker(m.tickInterval)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				_, _ = m.Tick(runCtx)
			}
		}
	}()
}

// Stop cleanly shuts down the background cron scheduler loop and waits for exit.
func (m *AgentDispatchManager) Stop() {
	m.mu.Lock()
	cancel := m.cancelFn
	wasRunning := m.running
	m.running = false
	m.cancelFn = nil
	m.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if wasRunning {
		m.wg.Wait()
	}
}

// --- Minimal 5-field Cron Matcher (minute hour dom month dow in Asia/Shanghai) ---

// CronSchedule represents a parsed 5-field cron expression.
type CronSchedule struct {
	minutes [60]bool
	hours   [24]bool
	doms    [32]bool // 1..31
	months  [13]bool // 1..12
	dows    [7]bool  // 0..6 (0 = Sunday)
}

// ParseCron parses a standard 5-field cron expression (`minute hour dom month dow`).
func ParseCron(expr string) (*CronSchedule, error) {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return nil, fmt.Errorf("%w: cron_expr must have 5 fields (minute hour dom month dow)", ErrInvalidArgument)
	}
	var cs CronSchedule
	if err := parseCronField(fields[0], 0, 59, cs.minutes[:], false); err != nil {
		return nil, fmt.Errorf("%w: invalid cron minute: %v", ErrInvalidArgument, err)
	}
	if err := parseCronField(fields[1], 0, 23, cs.hours[:], false); err != nil {
		return nil, fmt.Errorf("%w: invalid cron hour: %v", ErrInvalidArgument, err)
	}
	if err := parseCronField(fields[2], 1, 31, cs.doms[:], false); err != nil {
		return nil, fmt.Errorf("%w: invalid cron day-of-month: %v", ErrInvalidArgument, err)
	}
	if err := parseCronField(fields[3], 1, 12, cs.months[:], false); err != nil {
		return nil, fmt.Errorf("%w: invalid cron month: %v", ErrInvalidArgument, err)
	}
	if err := parseCronField(fields[4], 0, 7, cs.dows[:], true); err != nil {
		return nil, fmt.Errorf("%w: invalid cron day-of-week: %v", ErrInvalidArgument, err)
	}
	return &cs, nil
}

func parseCronField(field string, minVal, maxVal int, dst []bool, isDOW bool) error {
	parts := strings.Split(field, ",")
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			return errors.New("empty segment")
		}
		step := 1
		rangePart := part
		if strings.Contains(part, "/") {
			lhs, rhs, ok := strings.Cut(part, "/")
			if !ok || strings.Contains(rhs, "/") {
				return fmt.Errorf("invalid step %q", part)
			}
			s, err := strconv.Atoi(rhs)
			if err != nil || s <= 0 {
				return fmt.Errorf("invalid step %q", rhs)
			}
			step = s
			rangePart = lhs
		}

		start, end := minVal, maxVal
		if rangePart == "*" {
			if isDOW {
				end = 6
			}
		} else if strings.Contains(rangePart, "-") {
			lhs, rhs, ok := strings.Cut(rangePart, "-")
			if !ok {
				return fmt.Errorf("invalid range %q", rangePart)
			}
			a, err := strconv.Atoi(lhs)
			if err != nil {
				return fmt.Errorf("invalid number %q", lhs)
			}
			b, err := strconv.Atoi(rhs)
			if err != nil {
				return fmt.Errorf("invalid number %q", rhs)
			}
			if a < minVal || b > maxVal || a > b {
				return fmt.Errorf("range %d-%d out of bounds [%d,%d]", a, b, minVal, maxVal)
			}
			start, end = a, b
		} else {
			v, err := strconv.Atoi(rangePart)
			if err != nil {
				return fmt.Errorf("invalid number %q", rangePart)
			}
			if v < minVal || v > maxVal {
				return fmt.Errorf("value %d out of bounds [%d,%d]", v, minVal, maxVal)
			}
			start = v
			if strings.Contains(part, "/") {
				end = maxVal
				if isDOW {
					end = 6
				}
			} else {
				end = v
			}
		}

		for v := start; v <= end; v += step {
			idx := v
			if isDOW && idx == 7 {
				idx = 0
			}
			if idx >= 0 && idx < len(dst) {
				dst[idx] = true
			}
		}
	}
	return nil
}

// Matches reports whether t (evaluated in Asia/Shanghai) matches the cron schedule.
func (c *CronSchedule) Matches(t time.Time) bool {
	sh := t.In(model.Shanghai)
	return c.months[int(sh.Month())] &&
		c.doms[sh.Day()] &&
		c.dows[int(sh.Weekday())] &&
		c.hours[sh.Hour()] &&
		c.minutes[sh.Minute()]
}

// Next returns the next matching instant strictly after after in Asia/Shanghai (up to 366 days).
func (c *CronSchedule) Next(after time.Time) (time.Time, bool) {
	cur := after.In(model.Shanghai).Truncate(time.Minute).Add(time.Minute)
	limit := cur.AddDate(1, 0, 1)
	for cur.Before(limit) {
		if !c.months[int(cur.Month())] {
			cur = time.Date(cur.Year(), cur.Month()+1, 1, 0, 0, 0, 0, model.Shanghai)
			continue
		}
		if !c.doms[cur.Day()] || !c.dows[int(cur.Weekday())] {
			cur = time.Date(cur.Year(), cur.Month(), cur.Day()+1, 0, 0, 0, 0, model.Shanghai)
			continue
		}
		if !c.hours[cur.Hour()] {
			cur = cur.Truncate(time.Hour).Add(time.Hour)
			continue
		}
		if !c.minutes[cur.Minute()] {
			cur = cur.Add(time.Minute)
			continue
		}
		return cur, true
	}
	return time.Time{}, false
}

// --- Agent Registry ---

// UpsertHeartbeat records an agent node heartbeat and broadcasts EventAgentHeartbeat.
func (m *AgentDispatchManager) UpsertHeartbeat(ctx context.Context, agentKeyID, defaultAgentName, clientIP string, req AgentHeartbeatRequest) (AgentNode, error) {
	now := m.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	nodeID := strings.TrimSpace(req.NodeID)
	if nodeID == "" {
		var err error
		nodeID, err = RandomPrefixedID("nod_")
		if err != nil {
			return AgentNode{}, err
		}
	}
	agentName := strings.TrimSpace(req.Name)
	if agentName == "" {
		agentName = strings.TrimSpace(req.AgentName)
	}
	if agentName == "" {
		agentName = strings.TrimSpace(defaultAgentName)
	}
	if agentName == "" {
		agentName = agentKeyID
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status == "" {
		status = "online"
	}
	if status != "online" && status != "busy" && status != "offline" {
		return AgentNode{}, fmt.Errorf("%w: status must be online, busy, or offline", ErrInvalidArgument)
	}
	currentRunID := strings.TrimSpace(req.CurrentRunID)
	if currentRunID == "" {
		currentRunID = strings.TrimSpace(req.CurrentTask)
	}
	caps := req.Capabilities
	if caps == nil {
		caps = []string{}
	}
	capsBytes, err := json.Marshal(caps)
	if err != nil {
		return AgentNode{}, err
	}
	zone := ClassifyNetworkZone(clientIP)

	if _, err := m.store.db.ExecContext(ctx, `
		INSERT INTO agent_nodes (
			node_id, agent_key_id, agent_name, hostname, platform, version,
			capabilities_json, status, current_run_id, client_ip, network_zone,
			last_heartbeat_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(node_id) DO UPDATE SET
			agent_key_id = excluded.agent_key_id,
			agent_name = excluded.agent_name,
			hostname = excluded.hostname,
			platform = excluded.platform,
			version = excluded.version,
			capabilities_json = excluded.capabilities_json,
			status = excluded.status,
			current_run_id = excluded.current_run_id,
			client_ip = excluded.client_ip,
			network_zone = excluded.network_zone,
			last_heartbeat_at = excluded.last_heartbeat_at,
			updated_at = excluded.updated_at`,
		nodeID, agentKeyID, agentName, strings.TrimSpace(req.Hostname), strings.TrimSpace(req.Platform),
		strings.TrimSpace(req.Version), string(capsBytes), status, currentRunID, clientIP, zone,
		nowStr, nowStr, nowStr,
	); err != nil {
		return AgentNode{}, err
	}

	node := AgentNode{
		NodeID:          nodeID,
		AgentKeyID:      agentKeyID,
		AgentName:       agentName,
		Hostname:        strings.TrimSpace(req.Hostname),
		Platform:        strings.TrimSpace(req.Platform),
		Version:         strings.TrimSpace(req.Version),
		Capabilities:    caps,
		Status:          status,
		CurrentTask:     currentRunID,
		CurrentRunID:    currentRunID,
		ClientIP:        clientIP,
		NetworkZone:     zone,
		LastHeartbeatAt: nowStr,
		CreatedAt:       nowStr,
	}

	if m.broker != nil {
		m.broker.Publish(Event{
			Type: EventAgentHeartbeat,
			Payload: map[string]any{
				"node_id":           node.NodeID,
				"agent_key_id":      node.AgentKeyID,
				"agent_name":        node.AgentName,
				"status":            node.Status,
				"current_run_id":    node.CurrentRunID,
				"network_zone":      node.NetworkZone,
				"last_heartbeat_at": node.LastHeartbeatAt,
			},
		})
	}
	return node, nil
}

// ListNodes returns all registered agent nodes with live computed online/offline status (90s window).
func (m *AgentDispatchManager) ListNodes(ctx context.Context) ([]AgentNode, error) {
	now := m.nowShanghai()
	rows, err := m.store.db.QueryContext(ctx, `
		SELECT node_id, agent_key_id, agent_name, hostname, platform, version,
		       capabilities_json, status, current_run_id, client_ip, network_zone,
		       last_heartbeat_at, created_at
		FROM agent_nodes
		ORDER BY last_heartbeat_at DESC, node_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AgentNode, 0, 8)
	for rows.Next() {
		var n AgentNode
		var capsJSON string
		if err := rows.Scan(
			&n.NodeID, &n.AgentKeyID, &n.AgentName, &n.Hostname, &n.Platform, &n.Version,
			&capsJSON, &n.Status, &n.CurrentRunID, &n.ClientIP, &n.NetworkZone,
			&n.LastHeartbeatAt, &n.CreatedAt,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(capsJSON), &n.Capabilities)
		if n.Capabilities == nil {
			n.Capabilities = []string{}
		}
		n.CurrentTask = n.CurrentRunID
		if hb, perr := time.Parse(time.RFC3339, n.LastHeartbeatAt); perr != nil || now.Sub(hb) > AgentNodeOnlineWindow {
			n.Status = "offline"
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// --- Routines CRUD, Scheduler, Built-in Runners & Remote Worker Queue ---

func validateRoutineFields(name, trigger, cronExpr, executor string) error {
	if strings.TrimSpace(name) == "" {
		return fmt.Errorf("%w: name is required", ErrInvalidArgument)
	}
	switch trigger {
	case "cron", "event", "manual":
	default:
		return fmt.Errorf("%w: trigger must be cron, event, or manual", ErrInvalidArgument)
	}
	switch executor {
	case "builtin", "remote_agent":
	default:
		return fmt.Errorf("%w: executor must be builtin or remote_agent", ErrInvalidArgument)
	}
	if trigger == "cron" {
		if _, err := ParseCron(cronExpr); err != nil {
			return err
		}
	}
	return nil
}

func computeNextRunAt(trigger, cronExpr string, enabled bool, after time.Time) string {
	if !enabled || trigger != "cron" {
		return ""
	}
	cs, err := ParseCron(cronExpr)
	if err != nil {
		return ""
	}
	if next, ok := cs.Next(after); ok {
		return next.Format(time.RFC3339)
	}
	return ""
}

// CreateRoutine creates a new financial routine.
func (m *AgentDispatchManager) CreateRoutine(ctx context.Context, req CreateRoutineRequest) (AgentRoutine, error) {
	name := strings.TrimSpace(req.Name)
	tmpl := strings.TrimSpace(req.Template)
	if tmpl == "" {
		tmpl = "custom"
	}
	trigger := strings.ToLower(strings.TrimSpace(req.Trigger))
	if trigger == "" {
		trigger = "manual"
	}
	executor := strings.ToLower(strings.TrimSpace(req.Executor))
	if executor == "" {
		executor = "builtin"
	}
	cronExpr := strings.TrimSpace(req.CronExpr)
	if err := validateRoutineFields(name, trigger, cronExpr, executor); err != nil {
		return AgentRoutine{}, err
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	routineID, err := RandomPrefixedID("rtn_")
	if err != nil {
		return AgentRoutine{}, err
	}
	now := m.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	nextRunAt := computeNextRunAt(trigger, cronExpr, enabled, now)

	cfgObj := map[string]any{}
	if p := strings.TrimSpace(req.Prompt); p != "" {
		cfgObj["prompt"] = p
	}
	cfgBytes, _ := json.Marshal(cfgObj)

	if _, err := m.store.db.ExecContext(ctx, `
		INSERT INTO agent_routines (
			routine_id, name, template_kind, executor_kind, target_agent_key_id,
			trigger_kind, cron_expr, event_name, config_json, enabled,
			last_run_at, next_run_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`,
		routineID, name, tmpl, executor, strings.TrimSpace(req.AgentKeyID),
		trigger, cronExpr, strings.TrimSpace(req.EventType), string(cfgBytes), boolToInt(enabled),
		nextRunAt, nowStr, nowStr,
	); err != nil {
		return AgentRoutine{}, err
	}
	return m.GetRoutine(ctx, routineID)
}

// GetRoutine fetches one routine with its latest run status.
func (m *AgentDispatchManager) GetRoutine(ctx context.Context, routineID string) (AgentRoutine, error) {
	var r AgentRoutine
	var cfgJSON string
	var enabledInt int
	err := m.store.db.QueryRowContext(ctx, `
		SELECT routine_id, name, template_kind, executor_kind, target_agent_key_id,
		       trigger_kind, cron_expr, event_name, config_json, enabled,
		       last_run_at, next_run_at, created_at, updated_at
		FROM agent_routines
		WHERE routine_id = ? AND json_extract(config_json, '$.deleted_at') IS NULL`, strings.TrimSpace(routineID)).Scan(
		&r.RoutineID, &r.Name, &r.Template, &r.Executor, &r.AgentKeyID,
		&r.Trigger, &r.CronExpr, &r.EventType, &cfgJSON, &enabledInt,
		&r.LastRunAt, &r.NextRunAt, &r.CreatedAt, &r.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return AgentRoutine{}, ErrNotFound
	}
	if err != nil {
		return AgentRoutine{}, err
	}
	r.Enabled = enabledInt != 0
	var cfg map[string]any
	if json.Unmarshal([]byte(cfgJSON), &cfg) == nil {
		if p, ok := cfg["prompt"].(string); ok {
			r.Prompt = p
		}
	}
	_ = m.store.db.QueryRowContext(ctx, `
		SELECT status FROM agent_routine_runs
		WHERE routine_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, r.RoutineID).Scan(&r.LastStatus)
	return r, nil
}

// ListRoutines lists all configured routines.
func (m *AgentDispatchManager) ListRoutines(ctx context.Context) ([]AgentRoutine, error) {
	rows, err := m.store.db.QueryContext(ctx, `
		SELECT routine_id, name, template_kind, executor_kind, target_agent_key_id,
		       trigger_kind, cron_expr, event_name, config_json, enabled,
		       last_run_at, next_run_at, created_at, updated_at
		FROM agent_routines
		WHERE json_extract(config_json, '$.deleted_at') IS NULL
		ORDER BY created_at DESC, routine_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AgentRoutine, 0, 8)
	for rows.Next() {
		var r AgentRoutine
		var cfgJSON string
		var enabledInt int
		if err := rows.Scan(
			&r.RoutineID, &r.Name, &r.Template, &r.Executor, &r.AgentKeyID,
			&r.Trigger, &r.CronExpr, &r.EventType, &cfgJSON, &enabledInt,
			&r.LastRunAt, &r.NextRunAt, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		r.Enabled = enabledInt != 0
		var cfg map[string]any
		if json.Unmarshal([]byte(cfgJSON), &cfg) == nil {
			if p, ok := cfg["prompt"].(string); ok {
				r.Prompt = p
			}
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		_ = m.store.db.QueryRowContext(ctx, `
			SELECT status FROM agent_routine_runs
			WHERE routine_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, out[i].RoutineID).Scan(&out[i].LastStatus)
	}
	return out, nil
}

// UpdateRoutine updates fields of an existing routine.
func (m *AgentDispatchManager) UpdateRoutine(ctx context.Context, routineID string, req UpdateRoutineRequest) (AgentRoutine, error) {
	cur, err := m.GetRoutine(ctx, routineID)
	if err != nil {
		return AgentRoutine{}, err
	}
	if req.Name != nil {
		cur.Name = strings.TrimSpace(*req.Name)
	}
	if req.Template != nil && strings.TrimSpace(*req.Template) != "" {
		cur.Template = strings.TrimSpace(*req.Template)
	}
	if req.Trigger != nil {
		cur.Trigger = strings.ToLower(strings.TrimSpace(*req.Trigger))
	}
	if req.CronExpr != nil {
		cur.CronExpr = strings.TrimSpace(*req.CronExpr)
	}
	if req.EventType != nil {
		cur.EventType = strings.TrimSpace(*req.EventType)
	}
	if req.Executor != nil {
		cur.Executor = strings.ToLower(strings.TrimSpace(*req.Executor))
	}
	if req.AgentKeyID != nil {
		cur.AgentKeyID = strings.TrimSpace(*req.AgentKeyID)
	}
	if req.Prompt != nil {
		cur.Prompt = strings.TrimSpace(*req.Prompt)
	}
	if req.Enabled != nil {
		cur.Enabled = *req.Enabled
	}

	if err := validateRoutineFields(cur.Name, cur.Trigger, cur.CronExpr, cur.Executor); err != nil {
		return AgentRoutine{}, err
	}
	now := m.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	nextRunAt := computeNextRunAt(cur.Trigger, cur.CronExpr, cur.Enabled, now)

	cfgObj := map[string]any{}
	if cur.Prompt != "" {
		cfgObj["prompt"] = cur.Prompt
	}
	cfgBytes, _ := json.Marshal(cfgObj)

	if _, err := m.store.db.ExecContext(ctx, `
		UPDATE agent_routines
		SET name = ?, template_kind = ?, executor_kind = ?, target_agent_key_id = ?,
		    trigger_kind = ?, cron_expr = ?, event_name = ?, config_json = ?,
		    enabled = ?, next_run_at = ?, updated_at = ?
		WHERE routine_id = ?`,
		cur.Name, cur.Template, cur.Executor, cur.AgentKeyID,
		cur.Trigger, cur.CronExpr, cur.EventType, string(cfgBytes),
		boolToInt(cur.Enabled), nextRunAt, nowStr, cur.RoutineID,
	); err != nil {
		return AgentRoutine{}, err
	}
	return m.GetRoutine(ctx, cur.RoutineID)
}

// DeleteRoutine soft-deletes a routine, cancels any queued runs, and preserves
// historical run audit records cleanly without physical SQLite deletion.
func (m *AgentDispatchManager) DeleteRoutine(ctx context.Context, routineID string) error {
	id := strings.TrimSpace(routineID)
	nowStr := m.nowShanghai().Format(time.RFC3339)
	res, err := m.store.db.ExecContext(ctx, `
		UPDATE agent_routines
		SET enabled = 0, next_run_at = '', config_json = json_set(config_json, '$.deleted_at', ?), updated_at = ?
		WHERE routine_id = ? AND json_extract(config_json, '$.deleted_at') IS NULL`, nowStr, nowStr, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	_, _ = m.store.db.ExecContext(ctx, `
		UPDATE agent_routine_runs
		SET status = 'cancelled', updated_at = ?
		WHERE routine_id = ? AND status = 'queued'`, nowStr, id)
	return nil
}

// TriggerRoutine executes a builtin routine immediately or enqueues a remote_agent run.
func (m *AgentDispatchManager) TriggerRoutine(ctx context.Context, routineID, triggerSource string) (AgentRoutineRun, error) {
	routine, err := m.GetRoutine(ctx, routineID)
	if err != nil {
		return AgentRoutineRun{}, err
	}
	if strings.TrimSpace(triggerSource) == "" {
		triggerSource = "manual"
	}

	runID, err := RandomPrefixedID("run_")
	if err != nil {
		return AgentRoutineRun{}, err
	}
	startTime := m.nowShanghai()
	nowStr := startTime.Format(time.RFC3339)

	if routine.Executor == "remote_agent" {
		if _, err := m.store.db.ExecContext(ctx, `
			INSERT INTO agent_routine_runs (
				run_id, routine_id, trigger_source, executor_kind, claimed_by_node_id, claimed_by_key_id,
				status, summary_text, result_json, audit_id, error_message, started_at, finished_at, duration_ms,
				created_at, updated_at
			) VALUES (?, ?, ?, 'remote_agent', '', '', 'queued', '', '{}', '', '', ?, '', 0, ?, ?)`,
			runID, routine.RoutineID, triggerSource, nowStr, nowStr, nowStr,
		); err != nil {
			return AgentRoutineRun{}, err
		}
		_, _ = m.store.db.ExecContext(ctx, `UPDATE agent_routines SET last_run_at = ?, updated_at = ? WHERE routine_id = ?`, nowStr, nowStr, routine.RoutineID)
		run := AgentRoutineRun{
			RunID:       runID,
			RoutineID:   routine.RoutineID,
			RoutineName: routine.Name,
			Template:    routine.Template,
			Prompt:      routine.Prompt,
			Executor:    "remote_agent",
			AgentKeyID:  routine.AgentKeyID,
			Status:      "queued",
			StartedAt:   nowStr,
		}
		m.publishRoutineRunUpdated(run)
		return run, nil
	}

	// Built-in deterministic execution requires the attached Host Ledger.
	if m.ledgerProvider == nil {
		return AgentRoutineRun{}, ErrHostLedgerRequired
	}
	ledgerApp, _, err := m.ledgerProvider(ctx)
	if err != nil {
		return AgentRoutineRun{}, err
	}
	if ledgerApp == nil {
		return AgentRoutineRun{}, ErrHostLedgerRequired
	}

	if _, err := m.store.db.ExecContext(ctx, `
		INSERT INTO agent_routine_runs (
			run_id, routine_id, trigger_source, executor_kind, claimed_by_node_id, claimed_by_key_id,
			status, summary_text, result_json, audit_id, error_message, started_at, finished_at, duration_ms,
			created_at, updated_at
		) VALUES (?, ?, ?, 'builtin', 'hub-builtin', '', 'running', '', '{}', '', '', ?, '', 0, ?, ?)`,
		runID, routine.RoutineID, triggerSource, nowStr, nowStr, nowStr,
	); err != nil {
		return AgentRoutineRun{}, err
	}

	summaryText, outputObj, runErr := m.executeBuiltinTemplate(ctx, ledgerApp, routine)
	finishTime := m.nowShanghai()
	finishStr := finishTime.Format(time.RFC3339)
	durMS := finishTime.Sub(startTime).Milliseconds()
	if durMS < 0 {
		durMS = 0
	}

	status := "succeeded"
	errMsg := ""
	if runErr != nil {
		status = "failed"
		errMsg = runErr.Error()
	}
	if outputObj == nil {
		outputObj = map[string]any{}
	}
	resBytes, _ := json.Marshal(outputObj)

	_, _ = m.store.db.ExecContext(ctx, `
		UPDATE agent_routine_runs
		SET status = ?, summary_text = ?, result_json = ?, error_message = ?,
		    finished_at = ?, duration_ms = ?, updated_at = ?
		WHERE run_id = ?`,
		status, summaryText, string(resBytes), errMsg, finishStr, durMS, finishStr, runID,
	)
	_, _ = m.store.db.ExecContext(ctx, `UPDATE agent_routines SET last_run_at = ?, updated_at = ? WHERE routine_id = ?`, finishStr, finishStr, routine.RoutineID)

	run := AgentRoutineRun{
		RunID:       runID,
		RoutineID:   routine.RoutineID,
		RoutineName: routine.Name,
		Template:    routine.Template,
		Executor:    "builtin",
		NodeID:      "hub-builtin",
		Status:      status,
		Summary:     summaryText,
		Output:      outputObj,
		Error:       errMsg,
		StartedAt:   nowStr,
		FinishedAt:  finishStr,
		DurationMS:  durMS,
	}
	m.publishRoutineRunUpdated(run)
	return run, nil
}

func (m *AgentDispatchManager) executeBuiltinTemplate(ctx context.Context, a *app.App, routine AgentRoutine) (string, map[string]any, error) {
	now := m.nowShanghai()
	todayStr := now.Format(time.DateOnly)

	switch strings.ToLower(strings.TrimSpace(routine.Template)) {
	case "daily_brief", "daily_spend_brief":
		todayEnv := a.Today(ctx)
		entries, err := a.QueryEntries(ctx, app.EntryQuery{From: todayStr, To: todayStr, Status: "all", PageSize: 100})
		if err != nil {
			return "", nil, err
		}
		var expenseMinor, incomeMinor int64
		pendingCount := 0
		for _, item := range entries.Items {
			if item.Status == "pending" {
				pendingCount++
			}
			switch item.Direction {
			case "expense":
				expenseMinor += item.AmountMinor
			case "income":
				incomeMinor += item.AmountMinor
			}
		}
		summary := fmt.Sprintf("%s 简报：共 %d 笔记录，支出 %.2f 元，收入 %.2f 元，待确认 %d 笔。",
			todayStr, entries.Total, float64(expenseMinor)/100.0, float64(incomeMinor)/100.0, pendingCount)
		return summary, map[string]any{
			"template":            "daily_brief",
			"business_date":       todayStr,
			"entry_count":         entries.Total,
			"today_expense_minor": expenseMinor,
			"today_income_minor":  incomeMinor,
			"pending_count":       pendingCount,
			"today_state":         todayEnv.State,
		}, nil

	case "weekly_subscriptions", "weekly_subscription_alert":
		cutoff := now.AddDate(0, 0, 7).Format(time.RFC3339)
		upcoming, err := a.QuerySubscriptions(ctx, app.SubscriptionQuery{
			Status:       "active",
			RenewsBefore: cutoff,
			PageSize:     100,
		})
		if err != nil {
			return "", nil, err
		}
		var totalMinor int64
		merchants := make([]string, 0, len(upcoming.Items))
		for _, sub := range upcoming.Items {
			merchants = append(merchants, sub.MerchantName)
			if sub.PriceMinor != nil {
				totalMinor += *sub.PriceMinor
			}
		}
		summary := fmt.Sprintf("未来 7 天共 %d 项活跃订阅将续费，已知合计 %.2f 元。",
			upcoming.Total, float64(totalMinor)/100.0)
		return summary, map[string]any{
			"template":             "weekly_subscriptions",
			"renews_before":        cutoff,
			"upcoming_count":       upcoming.Total,
			"upcoming_total_minor": totalMinor,
			"merchants":            merchants,
		}, nil

	case "anomaly_patrol":
		openCases, err := a.QueryAnomalies(ctx, app.AnomalyQuery{Status: "open", PageSize: 100})
		if err != nil {
			return "", nil, err
		}
		detectedCases, err := a.QueryAnomalies(ctx, app.AnomalyQuery{Status: "detected", PageSize: 100})
		if err != nil {
			return "", nil, err
		}
		urgent, attention, notice := 0, 0, 0
		caseIDs := make([]string, 0, len(openCases.Items)+len(detectedCases.Items))
		for _, c := range append(openCases.Items, detectedCases.Items...) {
			caseIDs = append(caseIDs, c.CaseID)
			switch c.Severity {
			case "urgent":
				urgent++
			case "attention":
				attention++
			default:
				notice++
			}
		}
		total := len(caseIDs)
		summary := fmt.Sprintf("异常巡检完成：待处理异常 %d 条（紧急 %d / 关注 %d / 提醒 %d）。", total, urgent, attention, notice)
		return summary, map[string]any{
			"template":        "anomaly_patrol",
			"total_anomalies": total,
			"urgent_count":    urgent,
			"attention_count": attention,
			"notice_count":    notice,
			"case_ids":        caseIDs,
		}, nil

	case "auto_classify_draft", "import_auto_draft_categorize", "import_auto_classify":
		pending, err := a.QueryEntries(ctx, app.EntryQuery{Status: "pending", PageSize: 100})
		if err != nil {
			return "", nil, err
		}
		rules, err := a.ListClassificationRules(ctx, app.ListClassificationRulesQuery{})
		if err != nil {
			return "", nil, err
		}
		uncategorized := 0
		uncatIDs := make([]string, 0)
		for _, item := range pending.Items {
			if item.CategoryID == nil || strings.TrimSpace(*item.CategoryID) == "" {
				uncategorized++
				uncatIDs = append(uncatIDs, item.EntryID)
			}
		}
		summary := fmt.Sprintf("草稿自动归类扫描：待确认草稿 %d 笔，其中未分类 %d 笔，当前可用分类规则 %d 条（仅生成建议，未自动确认入账）。",
			pending.Total, uncategorized, len(rules.Items))
		return summary, map[string]any{
			"template":               "auto_classify_draft",
			"pending_total":          pending.Total,
			"uncategorized_count":    uncategorized,
			"uncategorized_ids":      uncatIDs,
			"active_rule_count":      len(rules.Items),
			"auto_confirmed_entries": 0,
		}, nil

	default:
		summary := fmt.Sprintf("自定义内置任务 %s 执行完成。", routine.Name)
		return summary, map[string]any{
			"template": routine.Template,
			"as_of":    now.Format(time.RFC3339),
			"prompt":   routine.Prompt,
		}, nil
	}
}

// Tick checks all enabled cron routines due at or before now, advances their
// next_run_at, and dispatches each due routine. Returns count of triggered runs.
func (m *AgentDispatchManager) Tick(ctx context.Context) (int, error) {
	now := m.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	rows, err := m.store.db.QueryContext(ctx, `
		SELECT routine_id, cron_expr
		FROM agent_routines
		WHERE enabled = 1 AND trigger_kind = 'cron' AND next_run_at != '' AND next_run_at <= ?
		  AND json_extract(config_json, '$.deleted_at') IS NULL`, nowStr)
	if err != nil {
		return 0, err
	}
	type dueItem struct {
		id       string
		cronExpr string
	}
	var due []dueItem
	for rows.Next() {
		var d dueItem
		if err := rows.Scan(&d.id, &d.cronExpr); err != nil {
			_ = rows.Close()
			return 0, err
		}
		due = append(due, d)
	}
	_ = rows.Close()

	triggered := 0
	for _, item := range due {
		nextAt := computeNextRunAt("cron", item.cronExpr, true, now)
		res, err := m.store.db.ExecContext(ctx, `
			UPDATE agent_routines
			SET next_run_at = ?, updated_at = ?
			WHERE routine_id = ? AND enabled = 1 AND next_run_at <= ?`,
			nextAt, nowStr, item.id, nowStr)
		if err != nil {
			continue
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue
		}
		if _, err := m.TriggerRoutine(ctx, item.id, "cron"); err == nil {
			triggered++
		}
	}
	return triggered, nil
}

// ListRoutineRuns lists recent routine execution history, optionally filtered by routineID.
func (m *AgentDispatchManager) ListRoutineRuns(ctx context.Context, routineID string, limit int) ([]AgentRoutineRun, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	query := `
		SELECT r.run_id, r.routine_id, COALESCE(rt.name, ''), COALESCE(rt.template_kind, ''),
		       r.executor_kind, r.claimed_by_key_id, r.claimed_by_node_id,
		       r.status, r.summary_text, r.result_json, r.audit_id, r.error_message,
		       r.started_at, r.finished_at, r.duration_ms
		FROM agent_routine_runs r
		LEFT JOIN agent_routines rt ON rt.routine_id = r.routine_id`
	var args []any
	if id := strings.TrimSpace(routineID); id != "" {
		query += ` WHERE r.routine_id = ?`
		args = append(args, id)
	}
	query += ` ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`
	args = append(args, limit)

	rows, err := m.store.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AgentRoutineRun, 0, 16)
	for rows.Next() {
		var run AgentRoutineRun
		var resJSON string
		if err := rows.Scan(
			&run.RunID, &run.RoutineID, &run.RoutineName, &run.Template,
			&run.Executor, &run.AgentKeyID, &run.NodeID,
			&run.Status, &run.Summary, &resJSON, &run.AuditID, &run.Error,
			&run.StartedAt, &run.FinishedAt, &run.DurationMS,
		); err != nil {
			return nil, err
		}
		if strings.TrimSpace(resJSON) != "" && resJSON != "{}" {
			var parsed map[string]any
			if json.Unmarshal([]byte(resJSON), &parsed) == nil {
				run.Output = parsed
			}
		}
		out = append(out, run)
	}
	return out, rows.Err()
}

// ClaimNextRemoteRun atomically claims the oldest queued remote_agent run eligible for agentKeyID.
func (m *AgentDispatchManager) ClaimNextRemoteRun(ctx context.Context, agentKeyID, nodeID string) (*AgentRoutineRun, error) {
	tx, err := m.store.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var runID, routineID, routineName, templateKind, cfgJSON string
	err = tx.QueryRowContext(ctx, `
		SELECT r.run_id, r.routine_id, rt.name, rt.template_kind, rt.config_json
		FROM agent_routine_runs r
		JOIN agent_routines rt ON rt.routine_id = r.routine_id
		WHERE r.status = 'queued'
		  AND r.executor_kind = 'remote_agent'
		  AND json_extract(rt.config_json, '$.deleted_at') IS NULL
		  AND (rt.target_agent_key_id = '' OR rt.target_agent_key_id = ?)
		ORDER BY r.created_at ASC, r.rowid ASC
		LIMIT 1`, agentKeyID).Scan(&runID, &routineID, &routineName, &templateKind, &cfgJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	nowStr := m.nowShanghai().Format(time.RFC3339)
	res, err := tx.ExecContext(ctx, `
		UPDATE agent_routine_runs
		SET status = 'running', claimed_by_node_id = ?, claimed_by_key_id = ?,
		    started_at = ?, updated_at = ?
		WHERE run_id = ? AND status = 'queued'`,
		strings.TrimSpace(nodeID), agentKeyID, nowStr, nowStr, runID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	var cfg map[string]any
	_ = json.Unmarshal([]byte(cfgJSON), &cfg)
	prompt, _ := cfg["prompt"].(string)

	claimed := &AgentRoutineRun{
		RunID:       runID,
		RoutineID:   routineID,
		RoutineName: routineName,
		Template:    templateKind,
		Prompt:      prompt,
		Config:      cfg,
		Executor:    "remote_agent",
		AgentKeyID:  agentKeyID,
		NodeID:      strings.TrimSpace(nodeID),
		Status:      "running",
		StartedAt:   nowStr,
	}
	m.publishRoutineRunUpdated(*claimed)
	return claimed, nil
}

// CompleteRemoteRun records a remote agent worker's completion result for a claimed run.
func (m *AgentDispatchManager) CompleteRemoteRun(ctx context.Context, runID, agentKeyID string, req CompleteRoutineRunRequest) (AgentRoutineRun, error) {
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status != "succeeded" && status != "failed" {
		return AgentRoutineRun{}, fmt.Errorf("%w: status must be succeeded or failed", ErrInvalidArgument)
	}

	var routineID, routineName, claimedKey, claimedNode, curStatus, startedAt string
	err := m.store.db.QueryRowContext(ctx, `
		SELECT r.routine_id, COALESCE(rt.name, ''), r.claimed_by_key_id, r.claimed_by_node_id, r.status, r.started_at
		FROM agent_routine_runs r
		LEFT JOIN agent_routines rt ON rt.routine_id = r.routine_id
		WHERE r.run_id = ?`, strings.TrimSpace(runID)).Scan(&routineID, &routineName, &claimedKey, &claimedNode, &curStatus, &startedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return AgentRoutineRun{}, ErrNotFound
	}
	if err != nil {
		return AgentRoutineRun{}, err
	}
	if claimedKey != agentKeyID {
		return AgentRoutineRun{}, fmt.Errorf("%w: run %s was not claimed by this agent key", ErrScopeDenied, runID)
	}
	if curStatus != "running" {
		return AgentRoutineRun{}, fmt.Errorf("%w: run %s is already %s", ErrConflict, runID, curStatus)
	}

	summary := strings.TrimSpace(req.SummaryText)
	if summary == "" {
		summary = strings.TrimSpace(req.Summary)
	}
	errMsg := strings.TrimSpace(req.ErrorMessage)
	if errMsg == "" {
		errMsg = strings.TrimSpace(req.Error)
	}
	rawOut := req.ResultJSON
	if len(strings.TrimSpace(string(rawOut))) == 0 {
		rawOut = req.Output
	}
	resJSONStr := "{}"
	var parsedOut map[string]any
	if trimmed := strings.TrimSpace(string(rawOut)); trimmed != "" {
		if json.Valid([]byte(trimmed)) {
			resJSONStr = trimmed
			_ = json.Unmarshal([]byte(trimmed), &parsedOut)
		}
	}

	finishTime := m.nowShanghai()
	finishStr := finishTime.Format(time.RFC3339)
	var durMS int64
	if st, perr := time.Parse(time.RFC3339, startedAt); perr == nil {
		durMS = finishTime.Sub(st).Milliseconds()
		if durMS < 0 {
			durMS = 0
		}
	}

	if _, err := m.store.db.ExecContext(ctx, `
		UPDATE agent_routine_runs
		SET status = ?, summary_text = ?, result_json = ?, audit_id = ?,
		    error_message = ?, finished_at = ?, duration_ms = ?, updated_at = ?
		WHERE run_id = ? AND status = 'running'`,
		status, summary, resJSONStr, strings.TrimSpace(req.AuditID),
		errMsg, finishStr, durMS, finishStr, strings.TrimSpace(runID),
	); err != nil {
		return AgentRoutineRun{}, err
	}

	out := AgentRoutineRun{
		RunID:       strings.TrimSpace(runID),
		RoutineID:   routineID,
		RoutineName: routineName,
		Executor:    "remote_agent",
		AgentKeyID:  claimedKey,
		NodeID:      claimedNode,
		Status:      status,
		Summary:     summary,
		Output:      parsedOut,
		AuditID:     strings.TrimSpace(req.AuditID),
		Error:       errMsg,
		StartedAt:   startedAt,
		FinishedAt:  finishStr,
		DurationMS:  durMS,
	}
	m.publishRoutineRunUpdated(out)
	return out, nil
}

func (m *AgentDispatchManager) publishRoutineRunUpdated(run AgentRoutineRun) {
	if m.broker == nil {
		return
	}
	m.broker.Publish(Event{
		Type: EventRoutineRunUpdated,
		Payload: map[string]any{
			"run_id":        run.RunID,
			"routine_id":    run.RoutineID,
			"status":        run.Status,
			"executor_kind": run.Executor,
			"summary_text":  run.Summary,
			"audit_id":      run.AuditID,
			"duration_ms":   run.DurationMS,
		},
	})
}

func (m *AgentDispatchManager) authenticateAgentHTTP(w http.ResponseWriter, r *http.Request, action string) (string, string, string, bool) {
	rawTok, ok := extractBearerRaw(r)
	if !ok {
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "missing Authorization Bearer agent key")
		return "", "", "", false
	}
	if !isAgentKeyPrefix(rawTok) {
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "endpoint requires an agent_key credential")
		return "", "", "", false
	}
	authRes, status, code, msg := authenticateAgentKey(m.agentVaultDir, m.expectedPubB64, m.clock().UTC(), rawTok, "")
	if status != 0 {
		WriteError(w, status, code, msg)
		return "", "", "", false
	}
	ip := ClientIP(r)
	if m.sentinel != nil {
		p := &Principal{
			Kind:        PrincipalAgentKey,
			SubjectID:   authRes.Key.KeyID,
			ActorLabel:  authRes.Key.Name,
			Scopes:      authRes.EffectiveScopes,
			ClientIP:    ip,
			NetworkZone: ClassifyNetworkZone(ip),
		}
		if err := m.sentinel.Evaluate(r.Context(), p, action, ip); err != nil {
			writeSentinelError(w, err)
			return "", "", "", false
		}
	}
	return authRes.Key.KeyID, authRes.Key.Name, ip, true
}

// ServeAgentsHTTP handles /v1/agents/heartbeat and /v1/agents/nodes.
func (m *AgentDispatchManager) ServeAgentsHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	switch r.URL.Path {
	case "/v1/agents/heartbeat":
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		keyID, keyName, ip, ok := m.authenticateAgentHTTP(w, r, "agents:heartbeat")
		if !ok {
			return
		}
		var req AgentHeartbeatRequest
		if !decodeRemoteOptionalStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		node, err := m.UpsertHeartbeat(r.Context(), keyID, keyName, ip, req)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, node)

	case "/v1/agents/nodes":
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		if _, ok := authenticateOwnerSession(h, w, r); !ok {
			return
		}
		nodes, err := m.ListNodes(r.Context())
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"nodes": nodes})

	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown agents endpoint")
	}
}

// ServeRoutinesHTTP handles all /v1/routines* endpoints.
func (m *AgentDispatchManager) ServeRoutinesHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	path := r.URL.Path

	// Worker endpoints (agent_key auth)
	if path == "/v1/routines/poll" {
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		keyID, _, _, ok := m.authenticateAgentHTTP(w, r, "routines:poll")
		if !ok {
			return
		}
		nodeID := strings.TrimSpace(r.URL.Query().Get("node_id"))
		waitDur := parseRemoteWaitDuration(r.URL.Query().Get("wait"), MaxRoutinePollWait)

		var subCh <-chan Event
		var unsub func()
		if waitDur > 0 && m.broker != nil {
			subCh, unsub = m.broker.Subscribe("")
			defer unsub()
		}

		claimed, err := m.ClaimNextRemoteRun(r.Context(), keyID, nodeID)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		if claimed != nil {
			WriteJSON(w, http.StatusOK, map[string]any{"run": claimed})
			return
		}
		if waitDur > 0 && subCh != nil {
			timer := time.NewTimer(waitDur)
			defer timer.Stop()
		pollLoop:
			for {
				select {
				case <-r.Context().Done():
					break pollLoop
				case <-m.broker.Done():
					break pollLoop
				case <-timer.C:
					break pollLoop
				case ev, open := <-subCh:
					if !open {
						break pollLoop
					}
					if ev.Type != EventRoutineRunUpdated {
						continue
					}
					claimed, err = m.ClaimNextRemoteRun(r.Context(), keyID, nodeID)
					if err != nil {
						writeMappedError(w, err)
						return
					}
					if claimed != nil {
						WriteJSON(w, http.StatusOK, map[string]any{"run": claimed})
						return
					}
				}
			}
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if strings.HasPrefix(path, "/v1/routines/runs/") && strings.HasSuffix(path, "/complete") {
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		keyID, _, _, ok := m.authenticateAgentHTTP(w, r, "routines:complete")
		if !ok {
			return
		}
		runID := strings.TrimSuffix(strings.TrimPrefix(path, "/v1/routines/runs/"), "/complete")
		if runID == "" || strings.Contains(runID, "/") {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid run_id")
			return
		}
		var req CompleteRoutineRunRequest
		if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		res, err := m.CompleteRemoteRun(r.Context(), runID, keyID, req)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, res)
		return
	}

	// Owner device_session endpoints below
	if _, ok := authenticateOwnerSession(h, w, r); !ok {
		return
	}

	if path == "/v1/routines" {
		switch r.Method {
		case http.MethodGet:
			list, err := m.ListRoutines(r.Context())
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusOK, map[string]any{"routines": list})
		case http.MethodPost:
			var req CreateRoutineRequest
			if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
				return
			}
			created, err := m.CreateRoutine(r.Context(), req)
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusCreated, created)
		default:
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		}
		return
	}

	if path == "/v1/routines/runs" {
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		limit := 50
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			v, err := strconv.Atoi(raw)
			if err != nil || v <= 0 {
				WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid limit")
				return
			}
			limit = v
		}
		runs, err := m.ListRoutineRuns(r.Context(), r.URL.Query().Get("routine_id"), limit)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"runs": runs})
		return
	}

	if !strings.HasPrefix(path, "/v1/routines/") {
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown routines endpoint")
		return
	}

	rest := strings.TrimPrefix(path, "/v1/routines/")
	switch {
	case strings.HasSuffix(rest, "/pause"):
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		id := strings.TrimSuffix(rest, "/pause")
		enabled := false
		updated, err := m.UpdateRoutine(r.Context(), id, UpdateRoutineRequest{Enabled: &enabled})
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, updated)

	case strings.HasSuffix(rest, "/resume"):
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		id := strings.TrimSuffix(rest, "/resume")
		enabled := true
		updated, err := m.UpdateRoutine(r.Context(), id, UpdateRoutineRequest{Enabled: &enabled})
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, updated)

	case strings.HasSuffix(rest, "/run"):
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		id := strings.TrimSuffix(rest, "/run")
		run, err := m.TriggerRoutine(r.Context(), id, "manual")
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, run)

	case strings.HasSuffix(rest, "/runs"):
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		id := strings.TrimSuffix(rest, "/runs")
		limit := 50
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			v, err := strconv.Atoi(raw)
			if err != nil || v <= 0 {
				WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid limit")
				return
			}
			limit = v
		}
		runs, err := m.ListRoutineRuns(r.Context(), id, limit)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"runs": runs})

	default:
		if strings.Contains(rest, "/") {
			WriteError(w, http.StatusNotFound, CodeNotFound, "unknown routines endpoint")
			return
		}
		switch r.Method {
		case http.MethodPatch:
			var req UpdateRoutineRequest
			if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
				return
			}
			updated, err := m.UpdateRoutine(r.Context(), rest, req)
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusOK, updated)
		case http.MethodDelete:
			if err := m.DeleteRoutine(r.Context(), rest); err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "routine_id": rest})
		default:
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		}
	}
}
