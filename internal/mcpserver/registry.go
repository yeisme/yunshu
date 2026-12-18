package mcpserver

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	JSONSchemaDraft202012 = "https://json-schema.org/draft/2020-12/schema"
	jsonSchemaDraft202012 = JSONSchemaDraft202012
)

type ToolAnnotations struct {
	Title             string `json:"title,omitempty"`
	ReadOnlyHint      bool   `json:"readOnlyHint"`
	DestructiveHint   bool   `json:"destructiveHint"`
	IdempotentHint    bool   `json:"idempotentHint"`
	OpenWorldHint     bool   `json:"openWorldHint"`
	PermissionLevel   string `json:"permission_level"`
	HumanConfirmation bool   `json:"human_confirmation"`
}

type ToolDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema map[string]any  `json:"inputSchema"`
	Annotations ToolAnnotations `json:"annotations"`
}

type registeredTool struct {
	def       ToolDefinition
	ownerOnly bool
	handler   func(ctx context.Context, s *Server, rawArgs json.RawMessage) CallToolResult
}

type UntrustedText struct {
	Kind      string `json:"kind"`
	Untrusted bool   `json:"untrusted"`
	Source    string `json:"source"`
	Value     string `json:"value"`
}

func MarkUntrusted(source, value string) UntrustedText {
	return UntrustedText{Kind: "untrusted_text", Untrusted: true, Source: source, Value: value}
}

func MarkUntrustedPtr(source string, p *string) *UntrustedText {
	if p == nil {
		return nil
	}
	u := MarkUntrusted(source, *p)
	return &u
}

func markUntrusted(source, value string) UntrustedText { return MarkUntrusted(source, value) }

func markUntrustedPtr(source string, p *string) *UntrustedText { return MarkUntrustedPtr(source, p) }

func parseStrictInt64Token(key string, raw json.RawMessage) (int64, error) {
	tok := strings.TrimSpace(string(raw))
	if tok == "" || tok == "null" {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s 必须为整数，不能为 null", key))
	}
	for i := 0; i < len(tok); i++ {
		if (i == 0 && tok[i] == '-') || (tok[i] >= '0' && tok[i] <= '9') {
			continue
		}
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s 必须为精确 int64 整数，收到 %s", key, tok))
	}
	v, err := strconv.ParseInt(tok, 10, 64)
	if err != nil {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s int64 溢出: %s", key, tok))
	}
	return v, nil
}

func decodeStrictArgs(raw json.RawMessage, dst any) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		trimmed = []byte("{}")
	}
	if trimmed[0] != '{' {
		return app.NewError(app.CodeInvalidArgument, false, "arguments 必须是 JSON 对象")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("参数校验失败: %v", err))
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return app.NewError(app.CodeInvalidArgument, false, "arguments 包含多余数据")
	}
	return nil
}

func validateStrictInt64Keys(rawArgs json.RawMessage, keys ...string) error {
	trimmed := bytes.TrimSpace(rawArgs)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return nil
	}
	for _, key := range keys {
		if raw, exists := obj[key]; exists {
			if _, err := parseStrictInt64Token(key, raw); err != nil {
				return err
			}
		}
	}
	return nil
}

// --- Compact JSON Schema Draft 2020-12 & annotation builders ---

type M = map[string]any

func objectSchema(properties M, required ...string) M {
	s := M{"$schema": jsonSchemaDraft202012, "type": "object", "additionalProperties": false, "properties": properties}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func sNestedObj(properties M, required ...string) M {
	s := M{"type": "object", "additionalProperties": false, "properties": properties}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func sStr(desc ...string) M {
	m := M{"type": "string"}
	if len(desc) > 0 && desc[0] != "" {
		m["description"] = desc[0]
	}
	return m
}

func sStrLen(minL, maxL int, desc ...string) M {
	m := sStr(desc...)
	if minL > 0 {
		m["minLength"] = minL
	}
	if maxL > 0 {
		m["maxLength"] = maxL
	}
	return m
}

func sPat(pattern string, desc ...string) M {
	m := sStr(desc...)
	m["pattern"] = pattern
	return m
}

func sEnum(vals ...string) M    { return M{"type": "string", "enum": vals} }
func sInt(minV, maxV int) M     { return M{"type": "integer", "minimum": minV, "maximum": maxV} }
func sIntMin(minV int) M        { return M{"type": "integer", "minimum": minV} }
func sNum(minV, maxV float64) M { return M{"type": "number", "minimum": minV, "maximum": maxV} }
func sBool() M                  { return M{"type": "boolean"} }
func sArr(items M, minI ...int) M {
	m := M{"type": "array", "items": items}
	if len(minI) > 0 && minI[0] > 0 {
		m["minItems"] = minI[0]
	}
	return m
}

func readAnnotations(title string) ToolAnnotations {
	return ToolAnnotations{Title: title, ReadOnlyHint: true, IdempotentHint: true, PermissionLevel: "R"}
}

func writeDAnnotations(title string, openWorld bool) ToolAnnotations {
	return ToolAnnotations{Title: title, OpenWorldHint: openWorld, PermissionLevel: "D", HumanConfirmation: true}
}

func writeDIdem(title string) ToolAnnotations {
	return ToolAnnotations{Title: title, IdempotentHint: true, PermissionLevel: "D", HumanConfirmation: true}
}

func writeCAnnotations(title string, destructive bool) ToolAnnotations {
	return ToolAnnotations{Title: title, DestructiveHint: destructive, PermissionLevel: "C", HumanConfirmation: true}
}

// --- Table-driven tool registration engine ---

type toolSpec struct {
	name, desc, scope, formula string
	ann                        ToolAnnotations
	schema                     M
	strictIntKeys              []string
	ownerOnly, wholeLedger     bool
}

type toolResult struct {
	data           any
	state, scope   string
	formula        string
	asOf           time.Time
	cov            *model.Coverage
	refs, warnings []string
}

func regTool[A any](spec toolSpec, fn func(context.Context, *Server, A, time.Time) (toolResult, error)) registeredTool {
	return registeredTool{
		def:       ToolDefinition{Name: spec.name, Description: spec.desc, InputSchema: spec.schema, Annotations: spec.ann},
		ownerOnly: spec.ownerOnly,
		handler: func(ctx context.Context, s *Server, raw json.RawMessage) CallToolResult {
			now := s.now()
			scope, formula := spec.scope, spec.formula
			if spec.wholeLedger {
				if err := s.requireWholeLedgerAccess(); err != nil {
					return s.errorToolResult(now, scope, formula, err)
				}
			}
			if len(spec.strictIntKeys) > 0 {
				if err := validateStrictInt64Keys(raw, spec.strictIntKeys...); err != nil {
					return s.errorToolResult(now, scope, formula, err)
				}
			}
			var args A
			if err := decodeStrictArgs(raw, &args); err != nil {
				return s.errorToolResult(now, scope, formula, err)
			}
			res, err := fn(ctx, s, args, now)
			if err != nil {
				return s.errorToolResult(now, scope, formula, err)
			}
			if res.scope != "" {
				scope = res.scope
			}
			if res.formula != "" {
				formula = res.formula
			}
			if res.state == "" {
				res.state = model.StateComplete
			}
			if res.asOf.IsZero() {
				res.asOf = now
			}
			cov := model.EmptyCoverage()
			if res.cov != nil {
				cov = *res.cov
			}
			return s.packEnvelopeResult(makeSuccessEnvelope(res.asOf, res.state, scope, formula, cov, &res.data, res.refs, res.warnings), false)
		},
	}
}

type PagedList[T any] struct {
	Items      []T     `json:"items"`
	Total      int     `json:"total"`
	NextCursor *string `json:"next_cursor"`
}

type PlainList[T any] struct {
	Items []T `json:"items"`
	Total int `json:"total"`
}

func stateOrEmpty(n int) string {
	if n == 0 {
		return model.StateEmpty
	}
	return model.StateComplete
}

func toSet(ids []string) map[string]bool {
	m := make(map[string]bool, len(ids))
	for _, id := range ids {
		if t := strings.TrimSpace(id); t != "" {
			m[t] = true
		}
	}
	return m
}

func derefStr(p *string, fallback string) string {
	if p == nil {
		return fallback
	}
	return *p
}

func overrideIf[T any](dst *T, src *T) {
	if src != nil {
		*dst = *src
	}
}

func requireConfirmToken(action, targetID string, rev int, tok string) error {
	if strings.TrimSpace(tok) == "" {
		return confirmationRequiredErr(app.BuildConfirmationEntryInfo(action, targetID, rev))
	}
	return nil
}

func resolveManualAccount(acctID, currency string) string {
	if t := strings.TrimSpace(acctID); t != "" {
		return t
	}
	return "acct_manual_" + strings.ToLower(currency)
}

// --- Shared receipt, envelope, scope & idempotency helpers ---

type ConfirmReceipt struct {
	AuditID       string `json:"audit_id"`
	ChangeID      string `json:"change_id"`
	ChangeSeq     int64  `json:"change_seq"`
	TokenID       string `json:"token_id"`
	ConfirmedBy   string `json:"confirmed_by"`
	BeforeHash    string `json:"before_hash"`
	AfterHash     string `json:"after_hash"`
	PrevEventHash string `json:"prev_event_hash,omitempty"`
	EventHash     string `json:"event_hash"`
	OccurredAt    string `json:"occurred_at"`
}

type DraftConfirmationRequirement struct {
	Required         bool   `json:"required"`
	PermissionLevel  string `json:"permission_level"`
	ExpectedRevision int    `json:"expected_revision"`
	EntryPoint       string `json:"entry_point"`
	CLICommand       string `json:"cli_command,omitempty"`
	Reason           string `json:"reason"`
}

type DraftReceipt struct {
	AuditID          string `json:"audit_id"`
	ChangeID         string `json:"change_id"`
	ChangeSeq        int64  `json:"change_seq"`
	IdempotencyKey   string `json:"idempotency_key"`
	IdempotentReplay bool   `json:"idempotent_replay"`
	AfterHash        string `json:"after_hash"`
	EventHash        string `json:"event_hash"`
	OccurredAt       string `json:"occurred_at"`
}

func makeConfirmReq(info app.ConfirmationEntryInfo, rev int) DraftConfirmationRequirement {
	return DraftConfirmationRequirement{Required: true, PermissionLevel: "C", ExpectedRevision: rev, EntryPoint: info.UIURI, CLICommand: info.CLICommand, Reason: info.Instructions}
}

func confirmationRequiredErr(info app.ConfirmationEntryInfo) *app.AppError {
	return app.NewError(app.CodeConfirmationRequired, false, fmt.Sprintf("需要人工确认：%s", info.Instructions)).
		WithDetail("action", info.Action).WithDetail("target_id", info.TargetID).
		WithDetail("confirm_ui_uri", info.UIURI).WithDetail("confirm_cli", info.CLICommand).WithDetail("instructions", info.Instructions)
}

type MCPError struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	Retryable bool              `json:"retryable"`
	Details   map[string]string `json:"details,omitempty"`
}

type MCPErrorEnvelope struct {
	RequestID string         `json:"request_id"`
	State     string         `json:"state"`
	Data      any            `json:"data"`
	AsOf      string         `json:"as_of"`
	Timezone  string         `json:"timezone"`
	DataScope string         `json:"data_scope"`
	Coverage  model.Coverage `json:"coverage"`
	Formula   string         `json:"formula"`
	Refs      []string       `json:"refs"`
	Warnings  []string       `json:"warnings"`
	Error     *MCPError      `json:"error"`
}

func (s *Server) errorToolResult(asOf time.Time, scope, formula string, err error) CallToolResult {
	ae := app.MapError(err)
	return s.packEnvelopeResult(MCPErrorEnvelope{
		RequestID: model.NewRequestID(), State: model.StateError, AsOf: asOf.In(model.Shanghai).Format(time.RFC3339Nano),
		Timezone: model.Shanghai.String(), DataScope: scope, Coverage: model.EmptyCoverage(), Formula: formula,
		Refs: []string{}, Warnings: []string{}, Error: &MCPError{Code: ae.Code, Message: ae.Message, Retryable: ae.Retryable, Details: ae.Details},
	}, true)
}

func makeSuccessEnvelope[T any](asOf time.Time, state, scope, formula string, cov model.Coverage, data *T, refs, warnings []string) model.Envelope[T] {
	if refs == nil {
		refs = []string{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	if cov.MissingRanges == nil {
		cov.MissingRanges = []model.DateRange{}
	}
	if cov.Sources == nil {
		cov.Sources = []model.CoverageSource{}
	}
	return model.Envelope[T]{
		RequestID: model.NewRequestID(), State: state, Data: data, AsOf: asOf.In(model.Shanghai).Format(time.RFC3339Nano),
		Timezone: model.Shanghai.String(), DataScope: scope, Coverage: cov, Formula: formula, Refs: refs, Warnings: warnings,
	}
}

func (s *Server) requireWholeLedgerAccess() error {
	if len(s.policy.ResourceScope.AccountIDs) > 0 {
		return app.NewError(app.CodePermissionDenied, false, "此工具需要完整账本的访问权限")
	}
	return nil
}

func (s *Server) intersectAccountScope(requested []string) ([]string, error) {
	if len(s.policy.ResourceScope.AccountIDs) == 0 {
		return requested, nil
	}
	if len(requested) == 0 {
		return append([]string{}, s.policy.ResourceScope.AccountIDs...), nil
	}
	for _, id := range requested {
		if trimmed := strings.TrimSpace(id); trimmed != "" && !s.policy.ResourceScope.AllowsAccount(trimmed) {
			return nil, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", trimmed))
		}
	}
	return requested, nil
}

func (s *Server) checkEntryAccountScope(ctx context.Context, entryID string) error {
	if len(s.policy.ResourceScope.AccountIDs) == 0 || strings.TrimSpace(entryID) == "" {
		return nil
	}
	if snap, err := s.app.GetEntry(ctx, entryID); err == nil && !s.policy.ResourceScope.AllowsAccount(snap.AccountID) {
		return app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", snap.AccountID))
	}
	return nil
}

func (s *Server) checkSubscriptionScope(ctx context.Context, subID string) error {
	subID = strings.TrimSpace(subID)
	if subID == "" {
		return nil
	}
	if !s.policy.ResourceScope.AllowsSubscription(subID) {
		return app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含订阅 %s", subID))
	}
	if len(s.policy.ResourceScope.AccountIDs) > 0 {
		if snap, err := s.app.GetSubscription(ctx, subID); err == nil && snap.AccountID != nil && !s.policy.ResourceScope.AllowsAccount(*snap.AccountID) {
			return app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含订阅关联账户 %s", *snap.AccountID))
		}
	}
	return nil
}

func lookupServerIdempotency[T any](ctx context.Context, s *Server, action, key, inputHash string) (T, bool, error) {
	var zero, out T
	var hit bool
	if s.store == nil {
		return zero, false, nil
	}
	err := s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var savedHash, savedJSON string
		err := tx.QueryRowContext(ctx, `SELECT input_hash, result_json FROM app_idempotency WHERE action = ? AND idempotency_key = ?`, action, key).Scan(&savedHash, &savedJSON)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if savedHash != inputHash {
			return app.NewError(app.CodeIdempotencyConflict, false, "相同 idempotency_key 已被用于另一笔不同请求").WithDetail("idempotency_key", key)
		}
		if err := json.Unmarshal([]byte(savedJSON), &out); err != nil {
			return err
		}
		hit = true
		return nil
	})
	if err != nil {
		return zero, false, app.MapError(err)
	}
	return out, hit, nil
}

func saveServerIdempotency(ctx context.Context, s *Server, action, key, inputHash string, result any, now time.Time) error {
	if s.store == nil {
		return nil
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return err
	}
	return s.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO app_idempotency(action, idempotency_key, actor_id, entrypoint, input_hash, result_json, created_at) VALUES(?, ?, ?, 'mcp', ?, ?, ?) ON CONFLICT(action, idempotency_key) DO NOTHING`,
			action, key, s.policy.ActorID, inputHash, string(raw), now.In(model.Shanghai).Format(time.RFC3339Nano))
		return err
	})
}

func parseAsOfTimestamp(raw string, fallback time.Time) (time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback.In(model.Shanghai), nil
	}
	if len(trimmed) == 10 {
		d, err := time.ParseInLocation(time.DateOnly, trimmed, model.Shanghai)
		if err != nil {
			return time.Time{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("as_of 格式无效: %q", raw))
		}
		return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, model.Shanghai), nil
	}
	t, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return time.Time{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("as_of 必须是 YYYY-MM-DD 或带 offset 的 RFC 3339 时间: %q", raw))
	}
	return t.In(model.Shanghai), nil
}

func emptyDash(s string) string {
	if t := strings.TrimSpace(s); t != "" {
		return t
	}
	return "—"
}

// --- Central Catalog & Dispatch ---

func allRegisteredTools() []registeredTool {
	return append(append(coreTools(), planningAndOpsTools()...), v20Tools()...)
}

// AllRegisteredToolNames returns the complete ordered slice of registered MCP tool names.
func AllRegisteredToolNames() []string {
	all := allRegisteredTools()
	out := make([]string, 0, len(all))
	for _, rt := range all {
		out = append(out, rt.def.Name)
	}
	return out
}

// AllToolDefinitions returns metadata definitions for every registered MCP tool.
func AllToolDefinitions() []ToolDefinition {
	all := allRegisteredTools()
	out := make([]ToolDefinition, 0, len(all))
	for _, rt := range all {
		out = append(out, rt.def)
	}
	return out
}

// LookupToolDefinition returns the registered ToolDefinition for name, if present.
func LookupToolDefinition(name string) (ToolDefinition, bool) {
	rt, ok := lookupTool(name)
	if !ok {
		return ToolDefinition{}, false
	}
	return rt.def, true
}

// ToolCatalogForPolicy returns the subset of tools authorized by policy.
func ToolCatalogForPolicy(policy Policy) []ToolDefinition {
	all := allRegisteredTools()
	out := make([]ToolDefinition, 0, len(all))
	for _, rt := range all {
		if ok, _ := policy.authorizeTool(rt); ok {
			out = append(out, rt.def)
		}
	}
	return out
}

func lookupTool(name string) (registeredTool, bool) {
	for _, rt := range allRegisteredTools() {
		if rt.def.Name == name {
			return rt, true
		}
	}
	return registeredTool{}, false
}

func (s *Server) dispatchTool(ctx context.Context, name string, rawArgs json.RawMessage) CallToolResult {
	asOf := s.now()
	rt, ok := lookupTool(name)
	if !ok {
		if strings.HasPrefix(name, "yunshu.") {
			return s.errorToolResult(asOf, "mcp.dispatch; tool="+name, "mcp-v2", app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("工具 %s 未在 MCP 能力目录中开放或不允许直接调用", name)))
		}
		return s.errorToolResult(asOf, "mcp.dispatch; tool="+name, "mcp-v2", app.NewError(app.CodeNotFound, false, fmt.Sprintf("未知工具: %s", name)))
	}
	if allowed, reason := s.policy.authorizeTool(rt); !allowed {
		return s.errorToolResult(asOf, "mcp.authz; tool="+name, "mcp-v2", app.NewError(app.CodePermissionDenied, false, reason))
	}
	if rt.def.Annotations.PermissionLevel == "C" && s.policy.TransportMode == TransportModeRemoteScoped {
		if intercepted, res := s.maybeHandleRemoteCLevelApproval(ctx, rt, rawArgs, asOf); intercepted {
			return res
		}
	}
	return rt.handler(ctx, s, rawArgs)
}
