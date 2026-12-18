package synchub

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/mcpserver"
	"yunshu/internal/model"
)

const (
	SecuritySubjectGlobal = "global"
	defaultZonesJSON      = `["loopback","lan","tailscale","public"]`
)

var allNetworkZones = []string{
	NetworkZoneLoopback,
	NetworkZoneLAN,
	NetworkZoneTailscale,
	NetworkZonePublic,
}

// StepUpVerifier validates a fresh Passkey step-up token or assertion for a session.
type StepUpVerifier func(ctx context.Context, sessionID, stepUpToken string, passkeyAssertion json.RawMessage) error

// QuotaExceededError wraps ErrQuotaExceeded with a RetryAfter duration.
type QuotaExceededError struct {
	RetryAfter time.Duration
	Message    string
}

func (e *QuotaExceededError) Error() string {
	if e == nil || e.Message == "" {
		return CodeQuotaExceeded
	}
	return e.Message
}

func (e *QuotaExceededError) Unwrap() error {
	return ErrQuotaExceeded
}

// SecurityPolicy represents a global or per-subject Security Sentinel policy.
type SecurityPolicy struct {
	PolicyID                string   `json:"policy_id,omitempty"`
	SubjectID               string   `json:"subject_id"`
	SubjectKind             string   `json:"subject_kind"`
	DailyQuota              int      `json:"daily_quota"`
	DailyUsed               int      `json:"daily_used"`
	RPMLimit                int      `json:"rpm_limit"`
	AllowedZones            []string `json:"allowed_zones"`
	AutoTripFailures        int      `json:"auto_trip_failures"`
	RequirePasskeyForCLevel bool     `json:"require_passkey_for_c_level"`
	RequirePasskeyForFreeze bool     `json:"require_passkey_for_freeze,omitempty"`
	Tripped                 bool     `json:"tripped"`
	TrippedAt               string   `json:"tripped_at,omitempty"`
	TrippedReason           string   `json:"tripped_reason,omitempty"`
	UpdatedAt               string   `json:"updated_at,omitempty"`
}

// UpdateSecurityPolicyRequest updates a global or per-subject Security Sentinel policy.
type UpdateSecurityPolicyRequest struct {
	SubjectKind             string   `json:"subject_kind,omitempty"`
	DailyQuota              *int     `json:"daily_quota,omitempty"`
	RPMLimit                *int     `json:"rpm_limit,omitempty"`
	AllowedZones            []string `json:"allowed_zones,omitempty"`
	AutoTripFailures        *int     `json:"auto_trip_failures,omitempty"`
	RequirePasskeyForCLevel *bool    `json:"require_passkey_for_c_level,omitempty"`
	RequirePasskeyCLevel    *bool    `json:"require_passkey_c_level,omitempty"`
	RequirePasskeyForFreeze *bool    `json:"require_passkey_for_freeze,omitempty"`
	ResetTrip               bool     `json:"reset_trip,omitempty"`
}

// SecurityEvent represents one immutable Security Sentinel audit/alert record.
type SecurityEvent struct {
	EventID       string         `json:"event_id"`
	EventType     string         `json:"event_type"`
	Severity      string         `json:"severity"`
	SubjectID     string         `json:"subject_id,omitempty"`
	SubjectKind   string         `json:"subject_kind,omitempty"`
	PrincipalKind string         `json:"principal_kind,omitempty"`
	ActorLabel    string         `json:"actor_label,omitempty"`
	NetworkZone   string         `json:"network_zone,omitempty"`
	ClientIP      string         `json:"client_ip,omitempty"`
	Summary       string         `json:"summary"`
	Detail        string         `json:"detail,omitempty"`
	Metadata      map[string]any `json:"metadata,omitempty"`
	CreatedAt     string         `json:"created_at"`
}

// SecurityStatusResponse summarizes live hub security posture.
type SecurityStatusResponse struct {
	KillSwitch              bool `json:"kill_switch"`
	RequirePasskeyForCLevel bool `json:"require_passkey_for_c_level"`
	ActiveSessions          int  `json:"active_sessions"`
	OnlineAgents            int  `json:"online_agents"`
	PendingApprovals        int  `json:"pending_approvals"`
	ActiveGuestPasses       int  `json:"active_guest_passes"`
	TrippedKeys             int  `json:"tripped_keys"`
	RecentAlerts24h         int  `json:"recent_alerts_24h"`
}

// EmergencyFreezeRequest configures an emergency freeze trigger.
type EmergencyFreezeRequest struct {
	Reason               string          `json:"reason,omitempty"`
	StepUpToken          string          `json:"step_up_token,omitempty"`
	PasskeyAssertion     json.RawMessage `json:"passkey_assertion,omitempty"`
	RevokeOtherSessions  *bool           `json:"revoke_other_sessions,omitempty"`
	PauseGuestPasses     *bool           `json:"pause_guest_passes,omitempty"`
	PauseIngressTokens   *bool           `json:"pause_ingress_tokens,omitempty"`
	AgentVaultPassphrase string          `json:"agent_vault_passphrase,omitempty"`
}

// EmergencyFreezeResponse reports the atomic effects of an emergency freeze.
type EmergencyFreezeResponse struct {
	OK                  bool   `json:"ok"`
	KillSwitch          bool   `json:"kill_switch"`
	RevokedSessions     int    `json:"revoked_sessions"`
	PausedGuestPasses   int    `json:"paused_guest_passes"`
	PausedIngressTokens int    `json:"paused_ingress_tokens"`
	FrozenAt            string `json:"frozen_at"`
}

type subjectRPMBucket struct {
	limit   int
	limiter *RequestRateLimiter
}

// Sentinel enforces network zone policies, per-key daily quotas, RPM limits,
// consecutive-failure auto-tripping, and emergency freeze across all remote surfaces.
type Sentinel struct {
	store          *HubStore
	broker         *EventBroker
	clock          func() time.Time
	agentVaultDir  string
	stepUpVerifier StepUpVerifier

	mu           sync.Mutex
	dailyDay     string
	dailyCounts  map[string]int
	rpmBuckets   map[string]*subjectRPMBucket
	failCounts   map[string]int
	globalFrozen bool
}

// NewSentinel constructs a Security Sentinel backed by store and broker.
func NewSentinel(store *HubStore, broker *EventBroker, clock func() time.Time, agentVaultDir string, stepUp StepUpVerifier) *Sentinel {
	return &Sentinel{
		store:          store,
		broker:         broker,
		clock:          clock,
		agentVaultDir:  strings.TrimSpace(agentVaultDir),
		stepUpVerifier: stepUp,
		dailyCounts:    make(map[string]int),
		rpmBuckets:     make(map[string]*subjectRPMBucket),
		failCounts:     make(map[string]int),
	}
}

func (s *Sentinel) nowShanghai() time.Time {
	return s.clock().In(model.Shanghai)
}

func (s *Sentinel) todayKey() string {
	return s.nowShanghai().Format(time.DateOnly)
}

func (s *Sentinel) dailyUsageFor(subjectID string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	day := s.todayKey()
	if s.dailyDay != day {
		s.dailyDay = day
		s.dailyCounts = make(map[string]int)
	}
	return s.dailyCounts[subjectID]
}

// Evaluate enforces global emergency freeze, subject trip status, network zone
// allowlists, RPM limits, and Asia/Shanghai daily quotas.
func (s *Sentinel) Evaluate(ctx context.Context, principal *Principal, action, clientIP string) error {
	if principal == nil {
		return ErrAuthInvalid
	}
	ip := strings.TrimSpace(clientIP)
	if ip == "" {
		ip = strings.TrimSpace(principal.ClientIP)
	}
	zone := ClassifyNetworkZone(ip)
	if ip == "" && strings.TrimSpace(principal.NetworkZone) != "" {
		zone = strings.TrimSpace(principal.NetworkZone)
	}
	subjectKind := string(principal.Kind)
	subjectID := strings.TrimSpace(principal.SubjectID)

	globalPol, err := s.getGlobalPolicy(ctx)
	if err != nil {
		return err
	}

	// Global emergency freeze blocks all non-owner principals immediately.
	if principal.Kind != PrincipalDeviceSession {
		if globalPol.Tripped || s.isAgentVaultKillSwitchActive(principal.Kind) {
			s.recordSecurityEvent(ctx, "freeze_blocked", "warning", principal, ip, zone,
				fmt.Sprintf("全局冻结总闸已开启，拦截 %s 请求 %s", subjectKind, action),
				map[string]any{"action": action, "reason": globalPol.TrippedReason})
			return fmt.Errorf("%w: global emergency freeze is active", ErrScopeDenied)
		}
	}

	var subjPol *SecurityPolicy
	if subjectID != "" {
		p, perr := s.getPolicyBySubject(ctx, subjectKind, subjectID)
		if perr == nil {
			subjPol = &p
		} else if !errors.Is(perr, ErrNotFound) {
			return perr
		}
	}

	if subjPol != nil && subjPol.Tripped {
		s.recordSecurityEvent(ctx, "subject_tripped_blocked", "warning", principal, ip, zone,
			fmt.Sprintf("凭据 %s 已被安全哨兵熔断，拦截 %s", subjectID, action),
			map[string]any{"action": action, "tripped_reason": subjPol.TrippedReason})
		return fmt.Errorf("%w: credential is tripped by security sentinel", ErrScopeDenied)
	}

	effectiveZones := intersectAllowedZones(globalPol.AllowedZones, subjPol)
	if len(effectiveZones) > 0 && !slices.Contains(effectiveZones, zone) {
		s.RecordFailure(ctx, principal, "network_zone_denied:"+zone, ip)
		s.recordSecurityEvent(ctx, "network_policy_denied", "warning", principal, ip, zone,
			fmt.Sprintf("来源网段 %s 不在允许边界内（操作 %s）", zone, action),
			map[string]any{"action": action, "allowed_zones": effectiveZones, "zone": zone})
		return fmt.Errorf("%w: network zone %q is not allowed", ErrNetworkPolicyDenied, zone)
	}

	rpmLimit := effectivePositiveLimit(globalPol.RPMLimit, subjPol, func(p *SecurityPolicy) int { return p.RPMLimit })
	if rpmLimit > 0 && subjectID != "" {
		if ok, wait := s.allowRPM(subjectID, rpmLimit); !ok {
			s.recordSecurityEvent(ctx, "rpm_limit_exceeded", "warning", principal, ip, zone,
				fmt.Sprintf("凭据 %s 超出每分钟调用速率上限 (%d RPM)", subjectID, rpmLimit),
				map[string]any{"action": action, "rpm_limit": rpmLimit})
			return &QuotaExceededError{
				RetryAfter: wait,
				Message:    fmt.Sprintf("RPM limit (%d/min) exceeded", rpmLimit),
			}
		}
	}

	dailyQuota := effectivePositiveLimit(globalPol.DailyQuota, subjPol, func(p *SecurityPolicy) int { return p.DailyQuota })
	if dailyQuota > 0 && subjectID != "" {
		used := s.consumeDailyQuota(subjectID, dailyQuota)
		if used < 0 {
			now := s.nowShanghai()
			nextMidnight := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, model.Shanghai)
			wait := nextMidnight.Sub(now)
			if wait < time.Second {
				wait = time.Second
			}
			s.recordSecurityEvent(ctx, "daily_quota_exceeded", "warning", principal, ip, zone,
				fmt.Sprintf("凭据 %s 已达今日调用配额上限 (%d)", subjectID, dailyQuota),
				map[string]any{"action": action, "daily_quota": dailyQuota})
			return &QuotaExceededError{
				RetryAfter: wait,
				Message:    fmt.Sprintf("daily quota (%d) exceeded", dailyQuota),
			}
		}
	} else if subjectID != "" {
		s.incrementDailyUsage(subjectID)
	}

	return nil
}

// EvaluateMCPRequest implements mcpserver.PolicyEvaluator so every /v1/mcp call
// passes through Security Sentinel dynamically.
func (s *Sentinel) EvaluateMCPRequest(ctx context.Context, input mcpserver.AuthEvaluationInput) error {
	if s == nil {
		return nil
	}
	keyID := ""
	actorLabel := input.Policy.ActorID
	if input.AuthResult.Key != nil {
		keyID = strings.TrimSpace(input.AuthResult.Key.KeyID)
		if name := strings.TrimSpace(input.AuthResult.Key.Name); name != "" {
			actorLabel = name
		}
	}
	p := &Principal{
		Kind:        PrincipalAgentKey,
		SubjectID:   keyID,
		ActorLabel:  actorLabel,
		Scopes:      input.AuthResult.EffectiveScopes,
		NetworkZone: input.NetworkZone,
		ClientIP:    input.ClientIP,
	}
	err := s.Evaluate(ctx, p, "mcp:"+input.Method, input.ClientIP)
	if err == nil {
		return nil
	}
	var qerr *QuotaExceededError
	switch {
	case errors.As(err, &qerr):
		return &mcpserver.PolicyDecisionError{
			StatusCode: http.StatusTooManyRequests,
			Code:       CodeQuotaExceeded,
			Message:    qerr.Message,
			Retryable:  true,
		}
	case errors.Is(err, ErrNetworkPolicyDenied):
		return &mcpserver.PolicyDecisionError{
			StatusCode: http.StatusForbidden,
			Code:       CodeNetworkPolicyDenied,
			Message:    err.Error(),
			Retryable:  false,
		}
	case errors.Is(err, ErrScopeDenied):
		return &mcpserver.PolicyDecisionError{
			StatusCode: http.StatusForbidden,
			Code:       CodeScopeDenied,
			Message:    err.Error(),
			Retryable:  false,
		}
	default:
		return &mcpserver.PolicyDecisionError{
			StatusCode: http.StatusForbidden,
			Code:       CodeScopeDenied,
			Message:    err.Error(),
			Retryable:  false,
		}
	}
}

// RecordFailure increments consecutive failure count for principal and auto-trips
// when auto_trip_failures is reached.
func (s *Sentinel) RecordFailure(ctx context.Context, principal *Principal, reason, clientIP string) {
	if s == nil || principal == nil || strings.TrimSpace(principal.SubjectID) == "" {
		return
	}
	subjectKind := string(principal.Kind)
	subjectID := strings.TrimSpace(principal.SubjectID)

	globalPol, _ := s.getGlobalPolicy(ctx)
	var subjPol *SecurityPolicy
	if p, err := s.getPolicyBySubject(ctx, subjectKind, subjectID); err == nil {
		subjPol = &p
	}
	threshold := effectivePositiveLimit(globalPol.AutoTripFailures, subjPol, func(p *SecurityPolicy) int { return p.AutoTripFailures })
	if threshold <= 0 {
		return
	}

	s.mu.Lock()
	s.failCounts[subjectID]++
	count := s.failCounts[subjectID]
	s.mu.Unlock()

	if count >= threshold {
		nowStr := s.nowShanghai().Format(time.RFC3339)
		tripReason := fmt.Sprintf("auto-tripped after %d consecutive failures (%s)", count, reason)
		_ = s.markSubjectTripped(ctx, subjectKind, subjectID, nowStr, tripReason)
		ip := strings.TrimSpace(clientIP)
		if ip == "" {
			ip = principal.ClientIP
		}
		zone := ClassifyNetworkZone(ip)
		s.recordSecurityEvent(ctx, "auto_tripped", "critical", principal, ip, zone,
			fmt.Sprintf("凭据 %s 连续失败 %d 次，已自动触发熔断", subjectID, count),
			map[string]any{"failures": count, "threshold": threshold, "reason": reason})
	}
}

// RecordSuccess resets the consecutive failure counter for subjectID.
func (s *Sentinel) RecordSuccess(subjectID string) {
	if s == nil || strings.TrimSpace(subjectID) == "" {
		return
	}
	s.mu.Lock()
	delete(s.failCounts, strings.TrimSpace(subjectID))
	s.mu.Unlock()
}

func (s *Sentinel) isAgentVaultKillSwitchActive(kind PrincipalKind) bool {
	if kind != PrincipalAgentKey || s.agentVaultDir == "" {
		return false
	}
	st, err := agentauth.Status(s.agentVaultDir, s.nowShanghai())
	return err == nil && st.VaultInitialized && st.Policy.KillSwitch
}

func (s *Sentinel) allowRPM(subjectID string, limit int) (bool, time.Duration) {
	s.mu.Lock()
	b, ok := s.rpmBuckets[subjectID]
	if !ok || b.limit != limit {
		b = &subjectRPMBucket{
			limit:   limit,
			limiter: NewRequestRateLimiter(s.clock, float64(limit), float64(limit)/60.0),
		}
		s.rpmBuckets[subjectID] = b
	}
	limiter := b.limiter
	s.mu.Unlock()
	return limiter.Allow(subjectID)
}

func (s *Sentinel) consumeDailyQuota(subjectID string, limit int) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	day := s.todayKey()
	if s.dailyDay != day {
		s.dailyDay = day
		s.dailyCounts = make(map[string]int)
	}
	if s.dailyCounts[subjectID] >= limit {
		return -1
	}
	s.dailyCounts[subjectID]++
	return s.dailyCounts[subjectID]
}

func (s *Sentinel) incrementDailyUsage(subjectID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	day := s.todayKey()
	if s.dailyDay != day {
		s.dailyDay = day
		s.dailyCounts = make(map[string]int)
	}
	s.dailyCounts[subjectID]++
}

func intersectAllowedZones(globalZones []string, subj *SecurityPolicy) []string {
	g := globalZones
	if len(g) == 0 {
		g = allNetworkZones
	}
	if subj == nil || len(subj.AllowedZones) == 0 {
		return g
	}
	out := make([]string, 0, len(subj.AllowedZones))
	for _, z := range subj.AllowedZones {
		if slices.Contains(g, z) {
			out = append(out, z)
		}
	}
	if len(out) == 0 {
		// Disjoint non-empty policies fail closed (no zone allowed).
		return []string{"__none__"}
	}
	return out
}

func effectivePositiveLimit(globalVal int, subj *SecurityPolicy, getter func(*SecurityPolicy) int) int {
	subVal := 0
	if subj != nil {
		subVal = getter(subj)
	}
	switch {
	case globalVal > 0 && subVal > 0:
		if subVal < globalVal {
			return subVal
		}
		return globalVal
	case subVal > 0:
		return subVal
	default:
		return globalVal
	}
}

func normalizeNetworkZones(zones []string) ([]string, error) {
	if len(zones) == 0 {
		return append([]string(nil), allNetworkZones...), nil
	}
	out := make([]string, 0, len(zones))
	seen := make(map[string]bool, len(zones))
	for _, raw := range zones {
		z := strings.ToLower(strings.TrimSpace(raw))
		switch z {
		case NetworkZoneLoopback, NetworkZoneLAN, NetworkZoneTailscale, NetworkZonePublic:
		default:
			return nil, fmt.Errorf("%w: invalid network zone %q", ErrInvalidArgument, raw)
		}
		if !seen[z] {
			seen[z] = true
			out = append(out, z)
		}
	}
	return out, nil
}

func inferSubjectKind(subjectID, explicit string) (string, error) {
	if k := strings.TrimSpace(explicit); k != "" {
		switch k {
		case SecuritySubjectGlobal, string(PrincipalDeviceSession), string(PrincipalAgentKey), string(PrincipalIngressToken), string(PrincipalGuestPass):
			return k, nil
		default:
			return "", fmt.Errorf("%w: invalid subject_kind %q", ErrInvalidArgument, explicit)
		}
	}
	id := strings.TrimSpace(subjectID)
	if id == "" || id == SecuritySubjectGlobal {
		return SecuritySubjectGlobal, nil
	}
	switch {
	case strings.HasPrefix(id, "atk_"):
		return string(PrincipalIngressToken), nil
	case strings.HasPrefix(id, "gsp_"):
		return string(PrincipalGuestPass), nil
	case strings.HasPrefix(id, "dev_"):
		return string(PrincipalDeviceSession), nil
	default:
		return string(PrincipalAgentKey), nil
	}
}

func (s *Sentinel) getGlobalPolicy(ctx context.Context) (SecurityPolicy, error) {
	pol, err := s.getPolicyBySubject(ctx, SecuritySubjectGlobal, "")
	if errors.Is(err, ErrNotFound) {
		return SecurityPolicy{
			SubjectID:    SecuritySubjectGlobal,
			SubjectKind:  SecuritySubjectGlobal,
			AllowedZones: append([]string(nil), allNetworkZones...),
		}, nil
	}
	return pol, err
}

func (s *Sentinel) getPolicyBySubject(ctx context.Context, subjectKind, subjectID string) (SecurityPolicy, error) {
	var pol SecurityPolicy
	var zonesJSON string
	var reqC, reqF int
	err := s.store.db.QueryRowContext(ctx, `
		SELECT policy_id, subject_kind, subject_id, allowed_zones_json, daily_quota, rpm_limit,
		       auto_trip_failures, require_passkey_for_c_level, require_passkey_for_freeze,
		       tripped_at, tripped_reason, updated_at
		FROM security_policies
		WHERE subject_kind = ? AND subject_id = ?`, subjectKind, subjectID).Scan(
		&pol.PolicyID, &pol.SubjectKind, &pol.SubjectID, &zonesJSON,
		&pol.DailyQuota, &pol.RPMLimit, &pol.AutoTripFailures,
		&reqC, &reqF, &pol.TrippedAt, &pol.TrippedReason, &pol.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return SecurityPolicy{}, ErrNotFound
	}
	if err != nil {
		return SecurityPolicy{}, err
	}
	_ = json.Unmarshal([]byte(zonesJSON), &pol.AllowedZones)
	if len(pol.AllowedZones) == 0 {
		pol.AllowedZones = append([]string(nil), allNetworkZones...)
	}
	pol.RequirePasskeyForCLevel = reqC != 0
	pol.RequirePasskeyForFreeze = reqF != 0
	pol.Tripped = strings.TrimSpace(pol.TrippedAt) != ""
	if pol.SubjectKind == SecuritySubjectGlobal && pol.SubjectID == "" {
		pol.SubjectID = SecuritySubjectGlobal
	}
	pol.DailyUsed = s.dailyUsageFor(pol.SubjectID)
	return pol, nil
}

func (s *Sentinel) markSubjectTripped(ctx context.Context, subjectKind, subjectID, trippedAt, reason string) error {
	nowStr := s.nowShanghai().Format(time.RFC3339)
	policyID, err := RandomPrefixedID("pol_")
	if err != nil {
		return err
	}
	_, err = s.store.db.ExecContext(ctx, `
		INSERT INTO security_policies (
			policy_id, subject_kind, subject_id, allowed_zones_json, daily_quota, rpm_limit,
			auto_trip_failures, require_passkey_for_c_level, require_passkey_for_freeze,
			tripped_at, tripped_reason, updated_at
		) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?)
		ON CONFLICT(subject_kind, subject_id) DO UPDATE SET
			tripped_at = excluded.tripped_at,
			tripped_reason = excluded.tripped_reason,
			updated_at = excluded.updated_at`,
		policyID, subjectKind, subjectID, defaultZonesJSON, trippedAt, reason, nowStr,
	)
	return err
}

// UpsertPolicy creates or updates a global or per-subject Security Sentinel policy.
func (s *Sentinel) UpsertPolicy(ctx context.Context, subjectID string, req UpdateSecurityPolicyRequest) (SecurityPolicy, error) {
	trimmedID := strings.TrimSpace(subjectID)
	kind, err := inferSubjectKind(trimmedID, req.SubjectKind)
	if err != nil {
		return SecurityPolicy{}, err
	}
	dbSubjectID := trimmedID
	if kind == SecuritySubjectGlobal || trimmedID == SecuritySubjectGlobal {
		kind = SecuritySubjectGlobal
		dbSubjectID = ""
	}

	cur, err := s.getPolicyBySubject(ctx, kind, dbSubjectID)
	if errors.Is(err, ErrNotFound) {
		cur = SecurityPolicy{
			SubjectKind:  kind,
			SubjectID:    dbSubjectID,
			AllowedZones: append([]string(nil), allNetworkZones...),
		}
	} else if err != nil {
		return SecurityPolicy{}, err
	}

	if req.DailyQuota != nil {
		if *req.DailyQuota < 0 {
			return SecurityPolicy{}, fmt.Errorf("%w: daily_quota must be >= 0", ErrInvalidArgument)
		}
		cur.DailyQuota = *req.DailyQuota
	}
	if req.RPMLimit != nil {
		if *req.RPMLimit < 0 {
			return SecurityPolicy{}, fmt.Errorf("%w: rpm_limit must be >= 0", ErrInvalidArgument)
		}
		cur.RPMLimit = *req.RPMLimit
	}
	if req.AutoTripFailures != nil {
		if *req.AutoTripFailures < 0 {
			return SecurityPolicy{}, fmt.Errorf("%w: auto_trip_failures must be >= 0", ErrInvalidArgument)
		}
		cur.AutoTripFailures = *req.AutoTripFailures
	}
	if req.AllowedZones != nil {
		zones, zerr := normalizeNetworkZones(req.AllowedZones)
		if zerr != nil {
			return SecurityPolicy{}, zerr
		}
		cur.AllowedZones = zones
	}
	if req.RequirePasskeyForCLevel != nil {
		cur.RequirePasskeyForCLevel = *req.RequirePasskeyForCLevel
	}
	if req.RequirePasskeyCLevel != nil {
		cur.RequirePasskeyForCLevel = *req.RequirePasskeyCLevel
	}
	if req.RequirePasskeyForFreeze != nil {
		cur.RequirePasskeyForFreeze = *req.RequirePasskeyForFreeze
	}
	if req.ResetTrip {
		cur.TrippedAt = ""
		cur.TrippedReason = ""
		s.RecordSuccess(dbSubjectID)
	}

	zonesBytes, err := json.Marshal(cur.AllowedZones)
	if err != nil {
		return SecurityPolicy{}, err
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)
	policyID := cur.PolicyID
	if policyID == "" {
		policyID, err = RandomPrefixedID("pol_")
		if err != nil {
			return SecurityPolicy{}, err
		}
	}

	if _, err := s.store.db.ExecContext(ctx, `
		INSERT INTO security_policies (
			policy_id, subject_kind, subject_id, allowed_zones_json, daily_quota, rpm_limit,
			auto_trip_failures, require_passkey_for_c_level, require_passkey_for_freeze,
			tripped_at, tripped_reason, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(subject_kind, subject_id) DO UPDATE SET
			allowed_zones_json = excluded.allowed_zones_json,
			daily_quota = excluded.daily_quota,
			rpm_limit = excluded.rpm_limit,
			auto_trip_failures = excluded.auto_trip_failures,
			require_passkey_for_c_level = excluded.require_passkey_for_c_level,
			require_passkey_for_freeze = excluded.require_passkey_for_freeze,
			tripped_at = excluded.tripped_at,
			tripped_reason = excluded.tripped_reason,
			updated_at = excluded.updated_at`,
		policyID, kind, dbSubjectID, string(zonesBytes),
		cur.DailyQuota, cur.RPMLimit, cur.AutoTripFailures,
		boolToInt(cur.RequirePasskeyForCLevel), boolToInt(cur.RequirePasskeyForFreeze),
		cur.TrippedAt, cur.TrippedReason, nowStr,
	); err != nil {
		return SecurityPolicy{}, err
	}

	return s.getPolicyBySubject(ctx, kind, dbSubjectID)
}

// ListPolicies returns all configured Security Sentinel policies (always including global).
func (s *Sentinel) ListPolicies(ctx context.Context) ([]SecurityPolicy, error) {
	rows, err := s.store.db.QueryContext(ctx, `
		SELECT policy_id, subject_kind, subject_id, allowed_zones_json, daily_quota, rpm_limit,
		       auto_trip_failures, require_passkey_for_c_level, require_passkey_for_freeze,
		       tripped_at, tripped_reason, updated_at
		FROM security_policies
		ORDER BY CASE WHEN subject_kind = 'global' THEN 0 ELSE 1 END, updated_at DESC, subject_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SecurityPolicy, 0, 8)
	hasGlobal := false
	for rows.Next() {
		var pol SecurityPolicy
		var zonesJSON string
		var reqC, reqF int
		if err := rows.Scan(
			&pol.PolicyID, &pol.SubjectKind, &pol.SubjectID, &zonesJSON,
			&pol.DailyQuota, &pol.RPMLimit, &pol.AutoTripFailures,
			&reqC, &reqF, &pol.TrippedAt, &pol.TrippedReason, &pol.UpdatedAt,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(zonesJSON), &pol.AllowedZones)
		if len(pol.AllowedZones) == 0 {
			pol.AllowedZones = append([]string(nil), allNetworkZones...)
		}
		pol.RequirePasskeyForCLevel = reqC != 0
		pol.RequirePasskeyForFreeze = reqF != 0
		pol.Tripped = strings.TrimSpace(pol.TrippedAt) != ""
		if pol.SubjectKind == SecuritySubjectGlobal {
			hasGlobal = true
			if pol.SubjectID == "" {
				pol.SubjectID = SecuritySubjectGlobal
			}
		}
		pol.DailyUsed = s.dailyUsageFor(pol.SubjectID)
		out = append(out, pol)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !hasGlobal {
		globalDefault := SecurityPolicy{
			SubjectID:    SecuritySubjectGlobal,
			SubjectKind:  SecuritySubjectGlobal,
			AllowedZones: append([]string(nil), allNetworkZones...),
		}
		out = append([]SecurityPolicy{globalDefault}, out...)
	}
	return out, nil
}

// RequirePasskeyForCLevel reports whether the global policy mandates Passkey step-up for C-level approvals.
func (s *Sentinel) RequirePasskeyForCLevel(ctx context.Context) bool {
	if s == nil {
		return false
	}
	pol, err := s.getGlobalPolicy(ctx)
	return err == nil && pol.RequirePasskeyForCLevel
}

// recordSecurityEvent persists a security_events row and broadcasts EventSecurityAlert.
func (s *Sentinel) recordSecurityEvent(
	ctx context.Context,
	eventType, severity string,
	principal *Principal,
	clientIP, networkZone, summary string,
	meta map[string]any,
) SecurityEvent {
	if severity != "info" && severity != "warning" && severity != "critical" {
		severity = "info"
	}
	id, err := RandomPrefixedID("sec_")
	if err != nil {
		id = "sec_fallback"
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)
	if meta == nil {
		meta = map[string]any{}
	}
	meta["summary"] = summary
	detailBytes, _ := json.Marshal(meta)

	var pKind, subjID, actorLabel string
	if principal != nil {
		pKind = string(principal.Kind)
		subjID = principal.SubjectID
		actorLabel = principal.ActorLabel
	}
	if networkZone == "" {
		networkZone = ClassifyNetworkZone(clientIP)
	}

	_, _ = s.store.db.ExecContext(ctx, `
		INSERT INTO security_events (
			event_id, event_type, severity, principal_kind, subject_id, actor_label,
			client_ip, network_zone, detail_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, eventType, severity, pKind, subjID, actorLabel, clientIP, networkZone, string(detailBytes), nowStr,
	)

	ev := SecurityEvent{
		EventID:       id,
		EventType:     eventType,
		Severity:      severity,
		SubjectID:     subjID,
		SubjectKind:   pKind,
		PrincipalKind: pKind,
		ActorLabel:    actorLabel,
		NetworkZone:   networkZone,
		ClientIP:      clientIP,
		Summary:       summary,
		Detail:        summary,
		Metadata:      meta,
		CreatedAt:     nowStr,
	}
	if s.broker != nil {
		s.broker.Publish(Event{
			Type: EventSecurityAlert,
			Payload: map[string]any{
				"event_id":       ev.EventID,
				"event_type":     ev.EventType,
				"severity":       ev.Severity,
				"principal_kind": ev.PrincipalKind,
				"subject_id":     ev.SubjectID,
				"actor_label":    ev.ActorLabel,
				"client_ip":      ev.ClientIP,
				"network_zone":   ev.NetworkZone,
				"detail":         ev.Summary,
				"summary":        ev.Summary,
				"created_at":     ev.CreatedAt,
			},
		})
	}
	return ev
}

// ListEvents returns chronological security events filtered by optional severity.
func (s *Sentinel) ListEvents(ctx context.Context, severity string, limit int) ([]SecurityEvent, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	sev := strings.ToLower(strings.TrimSpace(severity))
	if sev != "" && sev != "info" && sev != "warning" && sev != "critical" {
		return nil, fmt.Errorf("%w: invalid severity %q", ErrInvalidArgument, severity)
	}

	query := `
		SELECT event_id, event_type, severity, principal_kind, subject_id, actor_label,
		       client_ip, network_zone, detail_json, created_at
		FROM security_events`
	var args []any
	if sev != "" {
		query += ` WHERE severity = ?`
		args = append(args, sev)
	}
	query += ` ORDER BY created_at DESC, rowid DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.store.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SecurityEvent, 0, 16)
	for rows.Next() {
		var ev SecurityEvent
		var detailJSON string
		if err := rows.Scan(
			&ev.EventID, &ev.EventType, &ev.Severity, &ev.PrincipalKind,
			&ev.SubjectID, &ev.ActorLabel, &ev.ClientIP, &ev.NetworkZone,
			&detailJSON, &ev.CreatedAt,
		); err != nil {
			return nil, err
		}
		ev.SubjectKind = ev.PrincipalKind
		var meta map[string]any
		if err := json.Unmarshal([]byte(detailJSON), &meta); err == nil {
			ev.Metadata = meta
			if sum, ok := meta["summary"].(string); ok && strings.TrimSpace(sum) != "" {
				ev.Summary = sum
			}
		}
		if ev.Summary == "" {
			ev.Summary = ev.EventType
		}
		ev.Detail = ev.Summary
		out = append(out, ev)
	}
	return out, rows.Err()
}

// Status computes live security posture counters.
func (s *Sentinel) Status(ctx context.Context) (SecurityStatusResponse, error) {
	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	cutoff90s := now.Add(-90 * time.Second).Format(time.RFC3339)
	cutoff24h := now.Add(-24 * time.Hour).Format(time.RFC3339)

	globalPol, err := s.getGlobalPolicy(ctx)
	if err != nil {
		return SecurityStatusResponse{}, err
	}
	killSwitch := globalPol.Tripped || s.isAgentVaultKillSwitchActive(PrincipalAgentKey)

	var resp SecurityStatusResponse
	resp.KillSwitch = killSwitch
	resp.RequirePasskeyForCLevel = globalPol.RequirePasskeyForCLevel

	_ = s.store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE status = 'active' AND access_expires_at > ?`, nowStr).Scan(&resp.ActiveSessions)
	_ = s.store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM agent_nodes WHERE last_heartbeat_at >= ?`, cutoff90s).Scan(&resp.OnlineAgents)
	_ = s.store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM remote_approval_requests WHERE state = 'pending' AND expires_at > ?`, nowStr).Scan(&resp.PendingApprovals)
	_ = s.store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM guest_passes WHERE status = 'active' AND expires_at > ? AND (max_uses = 0 OR use_count < max_uses)`, nowStr).Scan(&resp.ActiveGuestPasses)
	_ = s.store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_policies WHERE subject_kind != 'global' AND tripped_at != ''`).Scan(&resp.TrippedKeys)
	_ = s.store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_events WHERE severity IN ('warning', 'critical') AND created_at >= ?`, cutoff24h).Scan(&resp.RecentAlerts24h)

	return resp, nil
}

// EmergencyFreeze atomically enables global agent freeze / KillSwitch, revokes other
// sessions, revokes active guest passes and ingress tokens, logs a critical event,
// and broadcasts an SSE security_alert.
func (s *Sentinel) EmergencyFreeze(ctx context.Context, caller *Principal, req EmergencyFreezeRequest) (EmergencyFreezeResponse, error) {
	globalPol, err := s.getGlobalPolicy(ctx)
	if err != nil {
		return EmergencyFreezeResponse{}, err
	}
	if globalPol.RequirePasskeyForFreeze {
		if err := verifyStepUpAuth(ctx, s.store, s.stepUpVerifier, caller.SessionID, req.StepUpToken, req.PasskeyAssertion); err != nil {
			return EmergencyFreezeResponse{}, err
		}
	}

	nowStr := s.nowShanghai().Format(time.RFC3339)
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = "owner_emergency_freeze"
	}

	revokeOtherSessions := true
	if req.RevokeOtherSessions != nil {
		revokeOtherSessions = *req.RevokeOtherSessions
	}
	pauseGuestPasses := true
	if req.PauseGuestPasses != nil {
		pauseGuestPasses = *req.PauseGuestPasses
	}
	pauseIngressTokens := true
	if req.PauseIngressTokens != nil {
		pauseIngressTokens = *req.PauseIngressTokens
	}

	// Best-effort flip of agentauth KillSwitch when vault is initialized and passphrase supplied.
	if s.agentVaultDir != "" && strings.TrimSpace(req.AgentVaultPassphrase) != "" {
		if st, stErr := agentauth.Status(s.agentVaultDir, s.nowShanghai()); stErr == nil && st.VaultInitialized {
			nextPol := st.Policy
			nextPol.KillSwitch = true
			_, _ = agentauth.UpdatePolicy(s.agentVaultDir, req.AgentVaultPassphrase, nextPol, s.nowShanghai())
		}
	}

	tx, err := s.store.db.BeginTx(ctx, nil)
	if err != nil {
		return EmergencyFreezeResponse{}, err
	}
	defer tx.Rollback()

	policyID, err := RandomPrefixedID("pol_")
	if err != nil {
		return EmergencyFreezeResponse{}, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO security_policies (
			policy_id, subject_kind, subject_id, allowed_zones_json, daily_quota, rpm_limit,
			auto_trip_failures, require_passkey_for_c_level, require_passkey_for_freeze,
			tripped_at, tripped_reason, updated_at
		) VALUES (?, 'global', '', ?, 0, 0, 0, 0, 0, ?, ?, ?)
		ON CONFLICT(subject_kind, subject_id) DO UPDATE SET
			tripped_at = excluded.tripped_at,
			tripped_reason = excluded.tripped_reason,
			updated_at = excluded.updated_at`,
		policyID, defaultZonesJSON, nowStr, reason, nowStr,
	); err != nil {
		return EmergencyFreezeResponse{}, err
	}

	var revokedSessions, pausedGuestPasses, pausedIngressTokens int
	var revokedDeviceIDs []string
	if revokeOtherSessions {
		rows, qerr := tx.QueryContext(ctx, `SELECT DISTINCT device_id FROM sessions WHERE status = 'active' AND session_id != ?`, caller.SessionID)
		if qerr == nil {
			for rows.Next() {
				var did string
				if err := rows.Scan(&did); err == nil && did != "" {
					revokedDeviceIDs = append(revokedDeviceIDs, did)
				}
			}
			_ = rows.Close()
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE sessions SET status = 'revoked', revoked_at = ?
			WHERE status = 'active' AND session_id != ?`, nowStr, caller.SessionID)
		if err != nil {
			return EmergencyFreezeResponse{}, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			revokedSessions = int(n)
		}
	}

	if pauseGuestPasses {
		res, err := tx.ExecContext(ctx, `
			UPDATE guest_passes SET status = 'revoked', revoked_at = ?
			WHERE status = 'active'`, nowStr)
		if err != nil {
			return EmergencyFreezeResponse{}, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			pausedGuestPasses = int(n)
		}
	}

	if pauseIngressTokens {
		res, err := tx.ExecContext(ctx, `
			UPDATE automation_tokens SET status = 'revoked', revoked_at = ?
			WHERE status = 'active'`, nowStr)
		if err != nil {
			return EmergencyFreezeResponse{}, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			pausedIngressTokens = int(n)
		}
	}

	if err := tx.Commit(); err != nil {
		return EmergencyFreezeResponse{}, err
	}

	s.mu.Lock()
	s.globalFrozen = true
	s.mu.Unlock()

	if s.broker != nil {
		for _, did := range revokedDeviceIDs {
			if did != caller.DeviceID {
				s.broker.Publish(Event{
					Type:     EventDeviceRevoked,
					DeviceID: did,
					Payload:  map[string]any{"device_id": did, "reason": "emergency_freeze"},
				})
			}
		}
	}

	s.recordSecurityEvent(ctx, "emergency_freeze", "critical", caller, caller.ClientIP, caller.NetworkZone,
		fmt.Sprintf("已触发紧急冻结总闸：%s（吊销会话 %d，冻结访客证 %d，冻结收件令牌 %d）", reason, revokedSessions, pausedGuestPasses, pausedIngressTokens),
		map[string]any{
			"reason":                reason,
			"revoked_sessions":      revokedSessions,
			"paused_guest_passes":   pausedGuestPasses,
			"paused_ingress_tokens": pausedIngressTokens,
		})

	return EmergencyFreezeResponse{
		OK:                  true,
		KillSwitch:          true,
		RevokedSessions:     revokedSessions,
		PausedGuestPasses:   pausedGuestPasses,
		PausedIngressTokens: pausedIngressTokens,
		FrozenAt:            nowStr,
	}, nil
}

// ServeHTTP handles /v1/security/* endpoints (Owner device_session only).
func (s *Sentinel) ServeHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	p, ok := authenticateOwnerSession(h, w, r)
	if !ok {
		return
	}

	path := r.URL.Path
	switch {
	case path == "/v1/security/status":
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		st, err := s.Status(r.Context())
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, st)

	case path == "/v1/security/policies":
		switch r.Method {
		case http.MethodGet:
			list, err := s.ListPolicies(r.Context())
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusOK, map[string]any{"policies": list})
		case http.MethodPut:
			var req UpdateSecurityPolicyRequest
			if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
				return
			}
			pol, err := s.UpsertPolicy(r.Context(), SecuritySubjectGlobal, req)
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusOK, pol)
		default:
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		}

	case strings.HasPrefix(path, "/v1/security/policies/"):
		if r.Method != http.MethodPut {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		subjectID := strings.TrimPrefix(path, "/v1/security/policies/")
		if subjectID == "" || strings.Contains(subjectID, "/") {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid subject_id")
			return
		}
		var req UpdateSecurityPolicyRequest
		if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		pol, err := s.UpsertPolicy(r.Context(), subjectID, req)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, pol)

	case path == "/v1/security/events":
		if r.Method != http.MethodGet {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		limit := 100
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			v, err := strconv.Atoi(raw)
			if err != nil || v <= 0 {
				WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid limit")
				return
			}
			limit = v
		}
		events, err := s.ListEvents(r.Context(), r.URL.Query().Get("severity"), limit)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"events": events})

	case path == "/v1/security/emergency-freeze":
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		var req EmergencyFreezeRequest
		if !decodeRemoteOptionalStrictJSON(w, r, &req, MaxJSONBodyBytes) {
			return
		}
		res, err := s.EmergencyFreeze(r.Context(), p, req)
		if err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, res)

	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown security endpoint")
	}
}

func defaultStepUpVerifier(store *HubStore, allowedOrigins []string) StepUpVerifier {
	return func(ctx context.Context, sessionID, stepUpToken string, passkeyAssertion json.RawMessage) error {
		if store == nil {
			return ErrPasskeyRequired
		}
		if tok := strings.TrimSpace(stepUpToken); tok != "" {
			if err := store.VerifyStepUpToken(ctx, sessionID, tok); err != nil {
				return fmt.Errorf("%w: %v", ErrPasskeyRequired, err)
			}
			return nil
		}
		if raw := bytes.TrimSpace(passkeyAssertion); len(raw) > 0 && !bytes.Equal(raw, []byte("null")) {
			var assertion PasskeyAssertionPayload
			if err := json.Unmarshal(raw, &assertion); err != nil {
				return fmt.Errorf("%w: invalid passkey_assertion", ErrPasskeyRequired)
			}
			if err := store.VerifyPasskeyStepUpAssertion(ctx, sessionID, "", assertion, allowedOrigins); err != nil {
				return fmt.Errorf("%w: %v", ErrPasskeyRequired, err)
			}
			return nil
		}
		return ErrPasskeyRequired
	}
}

func verifyStepUpAuth(ctx context.Context, store *HubStore, verifier StepUpVerifier, sessionID, stepUpToken string, passkeyAssertion json.RawMessage) error {
	if verifier != nil {
		if err := verifier(ctx, sessionID, strings.TrimSpace(stepUpToken), passkeyAssertion); err != nil {
			if errors.Is(err, ErrPasskeyRequired) {
				return err
			}
			return fmt.Errorf("%w: %v", ErrPasskeyRequired, err)
		}
		return nil
	}
	return defaultStepUpVerifier(store, nil)(ctx, sessionID, strings.TrimSpace(stepUpToken), passkeyAssertion)
}

// --- Shared Auth & HTTP Helpers for Wave 2 Remote Endpoints ---

func extractBearerRaw(r *http.Request) (string, bool) {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) < 8 || !strings.EqualFold(auth[:7], "Bearer ") {
		return "", false
	}
	tok := strings.TrimSpace(auth[7:])
	if tok == "" || strings.ContainsAny(tok, " \t\r\n") {
		return "", false
	}
	return tok, true
}

func isAgentKeyPrefix(tok string) bool {
	return strings.HasPrefix(tok, AgentMCPKeyPrefix) ||
		strings.HasPrefix(tok, AgentCLIKeyPrefix) ||
		strings.HasPrefix(tok, AgentAnyKeyPrefix)
}

// authenticateOwnerSession enforces Owner device_session authentication.
// Any agent_key, ingress_token, or guest_pass is strictly rejected with 403 YUNSHU_SCOPE_DENIED.
func authenticateOwnerSession(h *Handler, w http.ResponseWriter, r *http.Request) (*Principal, bool) {
	if raw, ok := extractBearerRaw(r); ok && isNonSessionCredentialPrefix(raw) {
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "this endpoint requires an owner device_session")
		return nil, false
	}
	if c, err := r.Cookie(SessionCookieName); err == nil && isNonSessionCredentialPrefix(strings.TrimSpace(c.Value)) {
		WriteError(w, http.StatusForbidden, CodeScopeDenied, "this endpoint requires an owner device_session")
		return nil, false
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return nil, false
	}
	return p, true
}

// authenticateAgentKey validates an Authorization: Bearer agent key against agentauth.
// When channel is empty, it infers channel from the token prefix (or tries mcp then cli).
func authenticateAgentKey(vaultDir, expectedPubB64 string, now time.Time, rawToken, channel string) (agentauth.AuthenticateResult, int, string, string) {
	tok := strings.TrimSpace(rawToken)
	if tok == "" {
		return agentauth.AuthenticateResult{}, http.StatusUnauthorized, CodeAuthInvalid, "missing agent key"
	}
	channels := []string{channel}
	if strings.TrimSpace(channel) == "" {
		switch {
		case strings.HasPrefix(tok, AgentCLIKeyPrefix):
			channels = []string{agentauth.ChannelCLI}
		case strings.HasPrefix(tok, AgentMCPKeyPrefix):
			channels = []string{agentauth.ChannelMCP}
		default:
			channels = []string{agentauth.ChannelMCP, agentauth.ChannelCLI}
		}
	}

	var lastErr error
	for _, ch := range channels {
		res, err := agentauth.AuthenticateWithRequest(vaultDir, agentauth.AuthenticateRequest{
			RawToken:       tok,
			Channel:        ch,
			Now:            now,
			ExpectedPubB64: expectedPubB64,
		})
		if err == nil && res.Authenticated && res.Key != nil {
			return res, 0, "", ""
		}
		if err != nil {
			lastErr = err
			if errors.Is(err, agentauth.ErrKillSwitchActive) || errors.Is(err, agentauth.ErrVaultTampered) {
				break
			}
		}
	}

	switch {
	case errors.Is(lastErr, agentauth.ErrKillSwitchActive):
		return agentauth.AuthenticateResult{}, http.StatusForbidden, CodeScopeDenied, "global agent kill switch is active"
	case errors.Is(lastErr, agentauth.ErrChannelMismatch):
		return agentauth.AuthenticateResult{}, http.StatusForbidden, CodeScopeDenied, "agent key channel is not authorized for this endpoint"
	case errors.Is(lastErr, agentauth.ErrVaultTampered):
		return agentauth.AuthenticateResult{}, http.StatusForbidden, CodeScopeDenied, "agent vault verification failed"
	default:
		return agentauth.AuthenticateResult{}, http.StatusUnauthorized, CodeAuthInvalid, "invalid, paused, expired, or revoked agent key"
	}
}

func writeSentinelError(w http.ResponseWriter, err error) {
	var qerr *QuotaExceededError
	if errors.As(err, &qerr) {
		if qerr.RetryAfter > 0 {
			w.Header().Set("Retry-After", RetryAfterSeconds(qerr.RetryAfter))
		}
		WriteError(w, http.StatusTooManyRequests, CodeQuotaExceeded, qerr.Message)
		return
	}
	writeMappedError(w, err)
}

func decodeRemoteOptionalStrictJSON(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	data, err := readLimitedBody(r.Body, limit)
	if err != nil {
		if errors.Is(err, ErrPayloadTooLarge) {
			WriteError(w, http.StatusRequestEntityTooLarge, CodePayloadTooLarge, "request body exceeds limit")
			return false
		}
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, err.Error())
		return false
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return true
	}
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid JSON payload: "+err.Error())
		return false
	}
	if dec.More() {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "trailing data in JSON body")
		return false
	}
	return true
}
