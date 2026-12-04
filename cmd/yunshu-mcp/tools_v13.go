package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

const (
	toolBudgetSet       = "yunshu.budget.set"
	toolBudgetCopy      = "yunshu.budget.copy"
	toolRulesList       = "yunshu.rules.list"
	toolRulesCreate     = "yunshu.rules.create"
	toolGoalsSimulate   = "yunshu.goals.simulate"
	toolGoalsCoordinate = "yunshu.goals.coordinate"
)

func v13Tools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolBudgetSet,
				Description: "Create or update an overall or category monthly budget limit (CNY minor units) with idempotency_key. Denied for account-scoped sessions. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"scope":           map[string]any{"type": "string", "enum": []string{"overall", "category"}},
					"category_id":     map[string]any{"type": "string"},
					"month":           map[string]any{"type": "string", "pattern": "^(default|[0-9]{4}-(0[1-9]|1[0-2]))$", "description": "default or YYYY-MM (defaults to default)"},
					"limit_minor":     map[string]any{"type": "integer", "minimum": 1},
					"warn_pct":        map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
				}, "scope", "limit_minor", "idempotency_key"),
				Annotations: writeDAnnotations("Set Monthly Budget", false),
			},
			handler: handleBudgetSet,
		},
		{
			def: ToolDefinition{
				Name:        toolBudgetCopy,
				Description: "Copy enabled budgets from one YYYY-MM month to another with idempotency_key. Denied for account-scoped sessions. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"from_month":      map[string]any{"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])$"},
					"to_month":        map[string]any{"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])$"},
					"overwrite":       map[string]any{"type": "boolean"},
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
				}, "from_month", "to_month", "idempotency_key"),
				Annotations: writeDAnnotations("Copy Monthly Budgets", false),
			},
			handler: handleBudgetCopy,
		},
		{
			def: ToolDefinition{
				Name:        toolRulesList,
				Description: "List persisted classification rules ordered by priority. Matcher values and category names are marked untrusted_text. Denied for account-scoped sessions. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"enabled_only": map[string]any{"type": "boolean"},
					"limit":        map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
				}),
				Annotations: readAnnotations("List Classification Rules"),
			},
			handler: handleRulesList,
		},
		{
			def: ToolDefinition{
				Name:        toolRulesCreate,
				Description: "Create a new classification rule with idempotency_key, audit trail, and changelog. Matcher value and category name are marked untrusted_text. Denied for account-scoped sessions. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"matcher_type":    map[string]any{"type": "string", "enum": []string{"merchant_exact", "merchant_contains", "source_exact"}},
					"matcher_value":   map[string]any{"type": "string", "minLength": 1, "maxLength": 256},
					"category_id":     map[string]any{"type": "string", "minLength": 1},
					"priority":        map[string]any{"type": "integer", "minimum": 0},
					"enabled":         map[string]any{"type": "boolean"},
					"created_by":      map[string]any{"type": "string", "enum": []string{"user", "system"}},
					"reason":          map[string]any{"type": "string", "maxLength": 512},
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
				}, "matcher_type", "matcher_value", "category_id", "idempotency_key"),
				Annotations: writeDAnnotations("Create Classification Rule", false),
			},
			handler: handleRulesCreate,
		},
		{
			def: ToolDefinition{
				Name:        toolGoalsSimulate,
				Description: "Read-only goal savings pace simulation via live planning service without mutating persisted goals. Goal names are marked untrusted_text. Denied for account-scoped sessions. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"goal_id":     map[string]any{"type": "string", "minLength": 1},
					"pace_minor":  map[string]any{"type": "integer", "minimum": 0},
					"annual_rate": map[string]any{"type": "number", "minimum": 0, "maximum": 3},
				}, "goal_id", "pace_minor"),
				Annotations: readAnnotations("Simulate Goal Savings"),
			},
			handler: handleGoalsSimulate,
		},
		{
			def: ToolDefinition{
				Name:        toolGoalsCoordinate,
				Description: "Read-only multi-goal cashflow coordination what-if simulation, populating omitted profile/goal defaults from live planning state. Goal and loan names are marked untrusted_text. Denied for account-scoped sessions. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"income_minor":         map[string]any{"type": "integer", "minimum": 0},
					"outflow_minor":        map[string]any{"type": "integer", "minimum": 0},
					"debt_service_minor":   map[string]any{"type": "integer", "minimum": 0},
					"emergency_fund_minor": map[string]any{"type": "integer", "minimum": 0},
					"allocation_ratio":     map[string]any{"type": "number", "minimum": 0, "maximum": 1},
					"annual_rate":          map[string]any{"type": "number", "minimum": 0, "maximum": 3},
					"goals": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type":                 "object",
							"additionalProperties": false,
							"required":             []string{"goal_id"},
							"properties": map[string]any{
								"goal_id":     map[string]any{"type": "string", "minLength": 1},
								"enabled":     map[string]any{"type": "boolean"},
								"priority":    map[string]any{"type": "integer", "minimum": 1},
								"target_date": map[string]any{"type": "string"},
								"pace_minor":  map[string]any{"type": "integer", "minimum": 0},
							},
						},
					},
				}),
				Annotations: readAnnotations("Coordinate Multiple Goals"),
			},
			handler: handleGoalsCoordinate,
		},
	}
}

func (s *Server) requireWholeLedgerAccess() error {
	if len(s.policy.ResourceScope.AccountIDs) > 0 {
		return app.NewError(app.CodePermissionDenied, false, "此工具需要完整账本的访问权限")
	}
	return nil
}

func lookupServerIdempotency[T any](ctx context.Context, s *Server, action, key, inputHash string) (T, bool, error) {
	var zero T
	if s.store == nil {
		return zero, false, nil
	}
	var out T
	var hit bool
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
	nowStr := now.In(model.Shanghai).Format(time.RFC3339Nano)
	return s.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO app_idempotency(action, idempotency_key, actor_id, entrypoint, input_hash, result_json, created_at)
			VALUES(?, ?, ?, 'mcp', ?, ?, ?)
			ON CONFLICT(action, idempotency_key) DO NOTHING`,
			action, key, s.policy.ActorID, inputHash, string(raw), nowStr,
		)
		return err
	})
}

// --- yunshu.budget.set ---

type budgetSetArgs struct {
	Scope          string `json:"scope"`
	CategoryID     string `json:"category_id,omitempty"`
	Month          string `json:"month,omitempty"`
	LimitMinor     *int64 `json:"limit_minor"`
	WarnPct        *int   `json:"warn_pct,omitempty"`
	IdempotencyKey string `json:"idempotency_key"`
}

type budgetSetData struct {
	app.BudgetItem
	IdempotencyKey   string `json:"idempotency_key"`
	IdempotentReplay bool   `json:"idempotent_replay"`
}

func handleBudgetSet(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scopeName, formula = "budget.set", "budget-v1"
	now := s.now()
	if err := s.requireWholeLedgerAccess(); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	if err := validateStrictInt64Keys(rawArgs, "limit_minor", "warn_pct"); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var args budgetSetArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	key := strings.TrimSpace(args.IdempotencyKey)
	if key == "" || len(key) > 200 {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填且长度不能超过 200"))
	}
	if args.LimitMinor == nil || *args.LimitMinor <= 0 {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "limit_minor 必须为正整数"))
	}
	month := strings.TrimSpace(args.Month)
	if month == "" {
		month = "default"
	}
	warnPct := 80
	if args.WarnPct != nil {
		warnPct = *args.WarnPct
	}
	req := app.BudgetUpsertRequest{
		Scope:      strings.TrimSpace(args.Scope),
		CategoryID: strings.TrimSpace(args.CategoryID),
		Month:      month,
		LimitMinor: *args.LimitMinor,
		WarnPct:    warnPct,
	}
	inputHash := app.HashSnapshot(struct {
		Action string                  `json:"action"`
		Actor  string                  `json:"actor"`
		Req    app.BudgetUpsertRequest `json:"req"`
	}{Action: toolBudgetSet, Actor: s.policy.ActorID, Req: req})

	if prev, hit, err := lookupServerIdempotency[budgetSetData](ctx, s, toolBudgetSet, key, inputHash); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	} else if hit {
		prev.IdempotentReplay = true
		return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scopeName, formula, model.EmptyCoverage(), &prev, []string{prev.BudgetID}, []string{"idempotent_replay=true"}), false)
	}

	saved, err := s.app.UpsertBudget(ctx, req)
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	data := budgetSetData{
		BudgetItem:       saved,
		IdempotencyKey:   key,
		IdempotentReplay: false,
	}
	if err := saveServerIdempotency(ctx, s, toolBudgetSet, key, inputHash, data, now); err != nil {
		return s.errorToolResult(now, scopeName, formula, app.MapError(err))
	}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scopeName, formula, model.EmptyCoverage(), &data, []string{saved.BudgetID}, nil), false)
}

// --- yunshu.budget.copy ---

type budgetCopyArgs struct {
	FromMonth      string `json:"from_month"`
	ToMonth        string `json:"to_month"`
	Overwrite      bool   `json:"overwrite,omitempty"`
	IdempotencyKey string `json:"idempotency_key"`
}

type budgetCopyData struct {
	app.CopyMonthBudgetsResult
	IdempotencyKey   string `json:"idempotency_key"`
	IdempotentReplay bool   `json:"idempotent_replay"`
}

func handleBudgetCopy(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scopeName, formula = "budget.copy", "budget-v1"
	now := s.now()
	if err := s.requireWholeLedgerAccess(); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var args budgetCopyArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	key := strings.TrimSpace(args.IdempotencyKey)
	if key == "" || len(key) > 200 {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填且长度不能超过 200"))
	}
	req := app.CopyMonthBudgetsRequest{
		FromMonth: strings.TrimSpace(args.FromMonth),
		ToMonth:   strings.TrimSpace(args.ToMonth),
		Overwrite: args.Overwrite,
	}
	inputHash := app.HashSnapshot(struct {
		Action string                      `json:"action"`
		Actor  string                      `json:"actor"`
		Req    app.CopyMonthBudgetsRequest `json:"req"`
	}{Action: toolBudgetCopy, Actor: s.policy.ActorID, Req: req})

	if prev, hit, err := lookupServerIdempotency[budgetCopyData](ctx, s, toolBudgetCopy, key, inputHash); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	} else if hit {
		prev.IdempotentReplay = true
		refs := make([]string, 0, len(prev.Items))
		for _, it := range prev.Items {
			refs = append(refs, it.BudgetID)
		}
		return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scopeName, formula, model.EmptyCoverage(), &prev, refs, []string{"idempotent_replay=true"}), false)
	}

	copied, err := s.app.CopyMonthBudgets(ctx, req)
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	data := budgetCopyData{
		CopyMonthBudgetsResult: copied,
		IdempotencyKey:         key,
		IdempotentReplay:       false,
	}
	if err := saveServerIdempotency(ctx, s, toolBudgetCopy, key, inputHash, data, now); err != nil {
		return s.errorToolResult(now, scopeName, formula, app.MapError(err))
	}
	refs := make([]string, 0, len(copied.Items))
	for _, it := range copied.Items {
		refs = append(refs, it.BudgetID)
	}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scopeName, formula, model.EmptyCoverage(), &data, refs, nil), false)
}

// --- yunshu.rules.list & yunshu.rules.create ---

type mcpClassificationRule struct {
	RuleID         string        `json:"rule_id"`
	MatcherType    string        `json:"matcher_type"`
	MatcherValue   UntrustedText `json:"matcher_value"`
	CategoryID     string        `json:"category_id"`
	CategoryName   UntrustedText `json:"category_name"`
	CategoryKind   string        `json:"category_kind"`
	Priority       int           `json:"priority"`
	Enabled        bool          `json:"enabled"`
	ConfirmedCount int           `json:"confirmed_count"`
	CreatedBy      string        `json:"created_by"`
	Revision       int           `json:"revision"`
	CreatedAt      string        `json:"created_at"`
	UpdatedAt      string        `json:"updated_at"`
}

func projectClassificationRule(r app.ClassificationRuleSnapshot) mcpClassificationRule {
	return mcpClassificationRule{
		RuleID:         r.RuleID,
		MatcherType:    r.MatcherType,
		MatcherValue:   markUntrusted("rule_matcher_value", r.MatcherValue),
		CategoryID:     r.CategoryID,
		CategoryName:   markUntrusted("category_name", r.CategoryName),
		CategoryKind:   r.CategoryKind,
		Priority:       r.Priority,
		Enabled:        r.Enabled,
		ConfirmedCount: r.ConfirmedCount,
		CreatedBy:      r.CreatedBy,
		Revision:       r.Revision,
		CreatedAt:      r.CreatedAt,
		UpdatedAt:      r.UpdatedAt,
	}
}

type rulesListArgs struct {
	EnabledOnly *bool `json:"enabled_only,omitempty"`
	Limit       int   `json:"limit,omitempty"`
}

type rulesListData struct {
	Items []mcpClassificationRule `json:"items"`
	Total int                     `json:"total"`
}

func handleRulesList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scopeName, formula = "rules.list", "rules-v1"
	now := s.now()
	if err := s.requireWholeLedgerAccess(); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	if err := validateStrictInt64Keys(rawArgs, "limit"); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var args rulesListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	enabledOnly := true
	if args.EnabledOnly != nil {
		enabledOnly = *args.EnabledOnly
	}
	res, err := s.app.ListClassificationRules(ctx, app.ListClassificationRulesQuery{
		IncludeDisabled: !enabledOnly,
		Limit:           args.Limit,
	})
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	items := make([]mcpClassificationRule, 0, len(res.Items))
	refs := make([]string, 0, len(res.Items))
	for _, r := range res.Items {
		items = append(items, projectClassificationRule(r))
		refs = append(refs, r.RuleID)
	}
	state := model.StateComplete
	if res.Total == 0 {
		state = model.StateEmpty
	}
	data := rulesListData{Items: items, Total: res.Total}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, state, scopeName, formula, model.EmptyCoverage(), &data, refs, nil), false)
}

type rulesCreateArgs struct {
	MatcherType    string `json:"matcher_type"`
	MatcherValue   string `json:"matcher_value"`
	CategoryID     string `json:"category_id"`
	Priority       *int   `json:"priority,omitempty"`
	Enabled        *bool  `json:"enabled,omitempty"`
	CreatedBy      string `json:"created_by,omitempty"`
	Reason         string `json:"reason,omitempty"`
	IdempotencyKey string `json:"idempotency_key"`
}

type rulesCreateData struct {
	RuleID  string                `json:"rule_id"`
	Rule    mcpClassificationRule `json:"rule"`
	Receipt draftReceipt          `json:"receipt"`
}

func handleRulesCreate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scopeName, formula = "rules.create", "rules-v1"
	now := s.now()
	if err := s.requireWholeLedgerAccess(); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	if err := validateStrictInt64Keys(rawArgs, "priority"); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var args rulesCreateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	res, err := s.app.CreateClassificationRule(ctx, app.ClassificationRuleWriteRequest{
		IdempotencyKey: args.IdempotencyKey,
		ActorType:      "agent",
		ActorID:        s.policy.ActorID,
		Entrypoint:     "mcp",
		MatcherType:    args.MatcherType,
		MatcherValue:   args.MatcherValue,
		CategoryID:     args.CategoryID,
		Priority:       args.Priority,
		Enabled:        args.Enabled,
		CreatedBy:      args.CreatedBy,
		Reason:         args.Reason,
	})
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var warnings []string
	if res.IdempotentReplay {
		warnings = append(warnings, "idempotent_replay=true")
	}
	data := rulesCreateData{
		RuleID: res.RuleID,
		Rule:   projectClassificationRule(res.Rule),
		Receipt: draftReceipt{
			AuditID:          res.AuditID,
			ChangeID:         res.ChangeID,
			ChangeSeq:        res.ChangeSeq,
			IdempotencyKey:   args.IdempotencyKey,
			IdempotentReplay: res.IdempotentReplay,
			AfterHash:        res.AfterHash,
			EventHash:        res.EventHash,
			OccurredAt:       res.OccurredAt,
		},
	}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scopeName, formula, model.EmptyCoverage(), &data, []string{res.RuleID, res.AuditID, res.ChangeID}, warnings), false)
}

// --- yunshu.goals.simulate ---

type goalsSimulateArgs struct {
	GoalID     string  `json:"goal_id"`
	PaceMinor  *int64  `json:"pace_minor"`
	AnnualRate float64 `json:"annual_rate,omitempty"`
}

type mcpGoalsSimulateData struct {
	planning.SimulateResult
	GoalName *UntrustedText `json:"goal_name,omitempty"`
}

func handleGoalsSimulate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scopeName, formula = "goals.simulate", "plan-v1"
	now := s.now()
	if err := s.requireWholeLedgerAccess(); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	if err := validateStrictInt64Keys(rawArgs, "pace_minor"); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var args goalsSimulateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	if strings.TrimSpace(args.GoalID) == "" {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "goal_id 必填"))
	}
	if args.PaceMinor == nil || *args.PaceMinor < 0 {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "pace_minor 必须为非负整数"))
	}

	svc, err := s.app.BuildLivePlanningService(ctx)
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var goalName *UntrustedText
	if screen, err := svc.Goals(); err == nil {
		for _, g := range screen.Goals {
			if g.GoalID == args.GoalID {
				goalName = markUntrustedPtr("goal_name", &g.Name)
				break
			}
		}
	}

	env := svc.SimulateEnvelope(args.GoalID, *args.PaceMinor, args.AnnualRate)
	if env.State == model.StateError && env.Error != nil {
		return s.errorToolResult(now, scopeName, formula, app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}
	if env.Data == nil {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "无法模拟指定目标"))
	}
	data := mcpGoalsSimulateData{
		SimulateResult: *env.Data,
		GoalName:       goalName,
	}
	outEnv := makeSuccessEnvelope(now, env.State, env.DataScope, env.Formula, env.Coverage, &data, env.Refs, env.Warnings)
	return s.packEnvelopeResult(outEnv, false)
}

// --- yunshu.goals.coordinate ---

type coordinateGoalArg struct {
	GoalID     string `json:"goal_id"`
	Enabled    *bool  `json:"enabled,omitempty"`
	Priority   *int   `json:"priority,omitempty"`
	TargetDate string `json:"target_date,omitempty"`
	PaceMinor  *int64 `json:"pace_minor,omitempty"`
}

type goalsCoordinateArgs struct {
	IncomeMinor        *int64              `json:"income_minor,omitempty"`
	OutflowMinor       *int64              `json:"outflow_minor,omitempty"`
	DebtServiceMinor   *int64              `json:"debt_service_minor,omitempty"`
	EmergencyFundMinor *int64              `json:"emergency_fund_minor,omitempty"`
	AllocationRatio    *float64            `json:"allocation_ratio,omitempty"`
	AnnualRate         *float64            `json:"annual_rate,omitempty"`
	Goals              []coordinateGoalArg `json:"goals,omitempty"`
}

type mcpCoordinateLoanImpactItem struct {
	GoalID             string        `json:"goal_id"`
	Name               UntrustedText `json:"name"`
	LoanName           UntrustedText `json:"loan_name"`
	PrincipalMinor     int64         `json:"principal_minor"`
	AnnualRate         float64       `json:"annual_rate"`
	TermMonths         int           `json:"term_months"`
	PaymentMinor       int64         `json:"payment_minor"`
	TotalInterestMinor int64         `json:"total_interest_minor"`
	RateSource         string        `json:"rate_source"`
}

type mcpCoordinateLoanImpact struct {
	Loans              []mcpCoordinateLoanImpactItem `json:"loans"`
	TotalPaymentMinor  int64                         `json:"total_payment_minor"`
	TotalInterestMinor int64                         `json:"total_interest_minor"`
	Dti                *float64                      `json:"dti"`
	EmergencyMonths    *float64                      `json:"emergency_months"`
}

type mcpGoalsCoordinateData struct {
	State       string                          `json:"state"`
	Allocation  []planning.CoordinateAllocation `json:"allocation"`
	Conflicts   []planning.CoordinateConflict   `json:"conflicts"`
	LoanImpact  mcpCoordinateLoanImpact         `json:"loan_impact"`
	Feasibility planning.CoordinateFeasibility  `json:"feasibility"`
	Assumptions []string                        `json:"assumptions"`
	Coverage    model.Coverage                  `json:"coverage"`
	AsOf        string                          `json:"as_of"`
	GoalNames   map[string]UntrustedText        `json:"goal_names,omitempty"`
}

func handleGoalsCoordinate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scopeName, formula = "goals.coordinate", "plan-coordinate-v1"
	now := s.now()
	if err := s.requireWholeLedgerAccess(); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	if err := validateStrictInt64Keys(rawArgs, "income_minor", "outflow_minor", "debt_service_minor", "emergency_fund_minor"); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	var goalWrap struct {
		Goals []json.RawMessage `json:"goals"`
	}
	if json.Unmarshal(rawArgs, &goalWrap) == nil {
		for _, itemRaw := range goalWrap.Goals {
			if err := validateStrictInt64Keys(itemRaw, "pace_minor", "priority"); err != nil {
				return s.errorToolResult(now, scopeName, formula, err)
			}
		}
	}
	var args goalsCoordinateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}

	svc, err := s.app.BuildLivePlanningService(ctx)
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}
	screen, err := svc.Goals()
	if err != nil {
		return s.errorToolResult(now, scopeName, formula, err)
	}

	in := planning.CoordinateInput{
		IncomeMinor:      screen.Profile.IncomeMinor,
		OutflowMinor:     screen.Profile.ExpenseMinor,
		DebtServiceMinor: screen.Profile.DebtServiceMinor,
	}
	if args.IncomeMinor != nil {
		in.IncomeMinor = *args.IncomeMinor
	}
	if args.OutflowMinor != nil {
		in.OutflowMinor = *args.OutflowMinor
	}
	if args.DebtServiceMinor != nil {
		in.DebtServiceMinor = *args.DebtServiceMinor
	}
	if args.EmergencyFundMinor != nil {
		in.EmergencyFundMinor = *args.EmergencyFundMinor
	}
	if args.AllocationRatio != nil {
		in.Investment.AllocationRatio = *args.AllocationRatio
	}
	if args.AnnualRate != nil {
		in.Investment.AnnualRate = *args.AnnualRate
	}

	goalByID := make(map[string]planning.Goal, len(screen.Goals))
	goalNames := make(map[string]UntrustedText, len(screen.Goals))
	for _, g := range screen.Goals {
		goalByID[g.GoalID] = g
		goalNames[g.GoalID] = markUntrusted("goal_name", g.Name)
	}

	if len(args.Goals) == 0 {
		for _, g := range screen.Goals {
			in.Goals = append(in.Goals, planning.CoordinateGoalInput{
				GoalID:     g.GoalID,
				Enabled:    true,
				Priority:   g.PriorityRank,
				TargetDate: g.TargetDate,
				PaceMinor:  g.Pace.VMinor,
			})
		}
	} else {
		for _, ag := range args.Goals {
			g, ok := goalByID[ag.GoalID]
			enabled := true
			if ag.Enabled != nil {
				enabled = *ag.Enabled
			}
			prio := 1
			targetDate := ""
			var paceMinor int64
			if ok {
				prio = g.PriorityRank
				targetDate = g.TargetDate
				paceMinor = g.Pace.VMinor
			}
			if ag.Priority != nil {
				prio = *ag.Priority
			}
			if strings.TrimSpace(ag.TargetDate) != "" {
				targetDate = strings.TrimSpace(ag.TargetDate)
			}
			if ag.PaceMinor != nil {
				paceMinor = *ag.PaceMinor
			}
			in.Goals = append(in.Goals, planning.CoordinateGoalInput{
				GoalID:     ag.GoalID,
				Enabled:    enabled,
				Priority:   prio,
				TargetDate: targetDate,
				PaceMinor:  paceMinor,
			})
		}
	}

	env := svc.CoordinateEnvelope(in)
	if env.State == model.StateError && env.Error != nil {
		return s.errorToolResult(now, scopeName, formula, app.NewError(env.Error.Code, env.Error.Retryable, env.Error.Message))
	}
	if env.Data == nil {
		return s.errorToolResult(now, scopeName, formula, app.NewError(app.CodeInvalidArgument, false, "无法生成多目标统筹结果"))
	}

	loans := make([]mcpCoordinateLoanImpactItem, 0, len(env.Data.LoanImpact.Loans))
	for _, l := range env.Data.LoanImpact.Loans {
		loans = append(loans, mcpCoordinateLoanImpactItem{
			GoalID:             l.GoalID,
			Name:               markUntrusted("goal_name", l.Name),
			LoanName:           markUntrusted("loan_name", l.LoanName),
			PrincipalMinor:     l.PrincipalMinor,
			AnnualRate:         l.AnnualRate,
			TermMonths:         l.TermMonths,
			PaymentMinor:       l.PaymentMinor,
			TotalInterestMinor: l.TotalInterestMinor,
			RateSource:         l.RateSource,
		})
	}
	data := mcpGoalsCoordinateData{
		State:      env.Data.State,
		Allocation: env.Data.Allocation,
		Conflicts:  env.Data.Conflicts,
		LoanImpact: mcpCoordinateLoanImpact{
			Loans:              loans,
			TotalPaymentMinor:  env.Data.LoanImpact.TotalPaymentMinor,
			TotalInterestMinor: env.Data.LoanImpact.TotalInterestMinor,
			Dti:                env.Data.LoanImpact.Dti,
			EmergencyMonths:    env.Data.LoanImpact.EmergencyMonths,
		},
		Feasibility: env.Data.Feasibility,
		Assumptions: env.Data.Assumptions,
		Coverage:    env.Data.Coverage,
		AsOf:        env.Data.AsOf,
		GoalNames:   goalNames,
	}
	outEnv := makeSuccessEnvelope(now, env.State, env.DataScope, env.Formula, env.Coverage, &data, env.Refs, env.Warnings)
	return s.packEnvelopeResult(outEnv, false)
}
