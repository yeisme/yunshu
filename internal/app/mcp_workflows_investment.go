package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math/big"
	"sort"
	"strings"
	"time"

	"yunshu/internal/model"
)

// defaultInvestmentStaleAfter is how far a position's latest valuation may lag
// as_of before QueryInvestmentPositions marks the position stale.
const defaultInvestmentStaleAfter = 24 * time.Hour

// --- R & D: investments.positions / investments.reconcile_draft ---

// InvestmentPositionsQuery filters read-only security positions.
type InvestmentPositionsQuery struct {
	AsOf        string   `json:"as_of,omitempty"`
	AccountIDs  []string `json:"account_ids,omitempty"`
	Symbol      string   `json:"symbol,omitempty"`
	IncludeLots bool     `json:"include_lots,omitempty"`
}

// InvestmentLot represents a read-only holding lot snapshot.
type InvestmentLot struct {
	AssetID         string  `json:"asset_id"`
	QuantityDecimal *string `json:"quantity_decimal"`
	Currency        string  `json:"currency"`
	ValuationAt     *string `json:"valuation_at"`
}

// InvestmentPosition is the read-only projection of a security asset.
type InvestmentPosition struct {
	AssetID          string          `json:"asset_id"`
	AccountID        string          `json:"account_id"`
	Symbol           string          `json:"symbol"`
	AssetClass       *string         `json:"asset_class"`
	QuantityDecimal  *string         `json:"quantity_decimal"`
	CostMinor        *int64          `json:"cost_minor"`
	MarketValueMinor *int64          `json:"market_value_minor"`
	Currency         string          `json:"currency"`
	ValuationStatus  string          `json:"valuation_status"`
	PriceAsOf        *string         `json:"price_as_of"`
	PriceSource      *string         `json:"price_source"`
	Stale            bool            `json:"stale"`
	Lots             []InvestmentLot `json:"lots,omitempty"`
}

// InvestmentPositionsResult is returned by App.QueryInvestmentPositions (strictly read-only).
type InvestmentPositionsResult struct {
	Positions     []InvestmentPosition `json:"positions"`
	ValuationTime *string              `json:"valuation_time"`
	PriceSources  []string             `json:"price_sources"`
	StaleAfter    string               `json:"stale_after"`
	StaleCount    int                  `json:"stale_count"`
	Coverage      model.Coverage       `json:"coverage"`
	AsOf          time.Time            `json:"-"`
}

func deriveSymbolFromAssetID(assetID string) string {
	s := strings.TrimPrefix(assetID, "ast_")
	s = strings.TrimPrefix(s, "sec_")
	return strings.ToUpper(s)
}

// QueryInvestmentPositions reads security holdings strictly read-only, marking
// stale or missing valuations honestly (unknown stays nil, never 0).
func (a *App) QueryInvestmentPositions(ctx context.Context, q InvestmentPositionsQuery) (InvestmentPositionsResult, error) {
	if err := a.requireStore(); err != nil {
		return InvestmentPositionsResult{}, err
	}
	asOf := a.now().In(model.Shanghai)
	if strings.TrimSpace(q.AsOf) != "" {
		t, ok, err := parseRangeBoundary("as_of", q.AsOf, true)
		if err != nil || !ok {
			return InvestmentPositionsResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("as_of 时间格式无效: %q", q.AsOf)).WithDetail("field", "as_of")
		}
		asOf = t.In(model.Shanghai)
	}
	acctIDs, err := cleanIDFilter("account_ids", q.AccountIDs)
	if err != nil {
		return InvestmentPositionsResult{}, err
	}
	acctFilter := map[string]bool{}
	for _, id := range acctIDs {
		acctFilter[id] = true
	}
	symFilter := strings.ToUpper(strings.TrimSpace(q.Symbol))

	out := InvestmentPositionsResult{
		Positions:    []InvestmentPosition{},
		PriceSources: []string{},
		StaleAfter:   "PT24H",
		Coverage:     model.EmptyCoverage(),
		AsOf:         asOf,
	}

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		out.Coverage = computeCoverage(sources, earliestCoverageStart(sources, asOf), dayStartShanghai(asOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT asset_id, account_id, asset_class, quantity_decimal,
			       market_value_minor, currency, valuation_status, valuation_at, valuation_source_id
			FROM assets
			WHERE asset_type = 'security'
			ORDER BY account_id ASC, asset_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		seenSrc := map[string]bool{}
		var latestValTime time.Time
		hasValTime := false

		for rows.Next() {
			var assetID, accountID, currency, valStatus string
			var assetClass, qty, valAt, valSrc sql.NullString
			var mv sql.NullInt64
			if err := rows.Scan(&assetID, &accountID, &assetClass, &qty, &mv, &currency, &valStatus, &valAt, &valSrc); err != nil {
				return err
			}
			if len(acctFilter) > 0 && !acctFilter[accountID] {
				continue
			}
			sym := deriveSymbolFromAssetID(assetID)
			if symFilter != "" && sym != symFilter && strings.ToUpper(assetID) != symFilter {
				continue
			}

			pos := InvestmentPosition{
				AssetID:         assetID,
				AccountID:       accountID,
				Symbol:          sym,
				Currency:        currency,
				ValuationStatus: valStatus,
				Stale:           valStatus != "observed",
			}
			if assetClass.Valid {
				v := assetClass.String
				pos.AssetClass = &v
			}
			if qty.Valid {
				v := qty.String
				pos.QuantityDecimal = &v
			}
			if mv.Valid {
				v := mv.Int64
				pos.MarketValueMinor = &v
			} else {
				pos.Stale = true
			}
			if valAt.Valid {
				v := valAt.String
				pos.PriceAsOf = &v
				if vt, err := time.Parse(time.RFC3339Nano, v); err == nil {
					if asOf.Sub(vt) > defaultInvestmentStaleAfter || vt.After(asOf) {
						pos.Stale = true
					}
					if !hasValTime || vt.After(latestValTime) {
						latestValTime = vt
						hasValTime = true
					}
				} else {
					pos.Stale = true
				}
			} else {
				pos.Stale = true
			}
			if valSrc.Valid {
				v := valSrc.String
				pos.PriceSource = &v
				if !seenSrc[v] {
					seenSrc[v] = true
					out.PriceSources = append(out.PriceSources, v)
				}
			}
			if q.IncludeLots {
				pos.Lots = []InvestmentLot{{
					AssetID:         pos.AssetID,
					QuantityDecimal: pos.QuantityDecimal,
					Currency:        pos.Currency,
					ValuationAt:     pos.PriceAsOf,
				}}
			}
			if pos.Stale {
				out.StaleCount++
			}
			out.Positions = append(out.Positions, pos)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if hasValTime {
			s := latestValTime.In(model.Shanghai).Format(time.RFC3339)
			out.ValuationTime = &s
		}
		sort.Strings(out.PriceSources)
		return nil
	})
	if err != nil {
		return InvestmentPositionsResult{}, MapError(err)
	}
	return out, nil
}

// ObservedPosition is one broker/statement position supplied to investments.reconcile_draft.
type ObservedPosition struct {
	AssetID          string `json:"asset_id,omitempty"`
	Symbol           string `json:"symbol"`
	QuantityDecimal  string `json:"quantity_decimal"`
	MarketValueMinor *int64 `json:"market_value_minor,omitempty"`
	Currency         string `json:"currency"`
}

// InvestmentReconcileDraftRequest builds a D-level reconciliation diff draft ONLY.
// It NEVER executes orders, trades, transfers, or balance mutations.
type InvestmentReconcileDraftRequest struct {
	AccountID         string             `json:"account_id"`
	StatementRef      string             `json:"statement_ref"`
	ObservedPositions []ObservedPosition `json:"observed_positions"`
	IdempotencyKey    string             `json:"idempotency_key"`
	ActorType         string             `json:"actor_type,omitempty"`
	ActorID           string             `json:"actor_id,omitempty"`
	Entrypoint        string             `json:"entrypoint,omitempty"`
	TraceID           string             `json:"trace_id,omitempty"`
}

// InvestmentReconcileDiff describes a single position reconciliation discrepancy.
type InvestmentReconcileDiff struct {
	Kind                    string  `json:"kind"` // missing_in_ledger|missing_in_statement|quantity_mismatch|valuation_mismatch|currency_mismatch|matched
	AssetID                 string  `json:"asset_id,omitempty"`
	Symbol                  string  `json:"symbol"`
	LedgerQuantityDecimal   *string `json:"ledger_quantity_decimal"`
	ObservedQuantityDecimal *string `json:"observed_quantity_decimal"`
	LedgerValueMinor        *int64  `json:"ledger_market_value_minor"`
	ObservedValueMinor      *int64  `json:"observed_market_value_minor"`
	ValueDeltaMinor         *int64  `json:"market_value_delta_minor"`
	LedgerCurrency          string  `json:"ledger_currency,omitempty"`
	ObservedCurrency        string  `json:"observed_currency,omitempty"`
}

// InvestmentReconcileDraftResult is returned by App.DraftInvestmentReconcile.
type InvestmentReconcileDraftResult struct {
	DraftID               string                    `json:"draft_id"`
	AccountID             string                    `json:"account_id"`
	StatementRef          string                    `json:"statement_ref"`
	Differences           []InvestmentReconcileDiff `json:"differences"`
	Evidence              []string                  `json:"evidence"`
	TradeExecutionAllowed bool                      `json:"trade_execution_allowed"`
	AuditID               string                    `json:"audit_id"`
	AfterHash             string                    `json:"after_hash"`
	EventHash             string                    `json:"event_hash"`
	OccurredAt            string                    `json:"occurred_at"`
	IdempotentReplay      bool                      `json:"idempotent_replay"`
}

func parseExactDecimal(raw string) (*big.Rat, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, fmt.Errorf("empty decimal")
	}
	lower := strings.ToLower(s)
	if strings.ContainsAny(lower, "einfan+ ") || strings.Contains(lower, "nan") {
		return nil, fmt.Errorf("invalid decimal %q", raw)
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() < 0 {
		return nil, fmt.Errorf("decimal must be non-negative: %q", raw)
	}
	return r, nil
}

// DraftInvestmentReconcile compares observed statement positions against stored
// security assets and persists a D-level diff draft only (no trade execution).
func (a *App) DraftInvestmentReconcile(ctx context.Context, req InvestmentReconcileDraftRequest) (InvestmentReconcileDraftResult, error) {
	if err := a.requireStore(); err != nil {
		return InvestmentReconcileDraftResult{}, err
	}
	accountID := strings.TrimSpace(req.AccountID)
	if accountID == "" {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "account_id 必填").WithDetail("field", "account_id")
	}
	statementRef := strings.TrimSpace(req.StatementRef)
	if statementRef == "" {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "statement_ref 必填").WithDetail("field", "statement_ref")
	}
	if len(statementRef) > 512 {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "statement_ref 长度超过 512 字节上限").WithDetail("field", "statement_ref")
	}
	if len(req.ObservedPositions) == 0 {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "observed_positions 至少需要 1 项").WithDetail("field", "observed_positions")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return InvestmentReconcileDraftResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return InvestmentReconcileDraftResult{}, err
	}

	cleanedObs := make([]ObservedPosition, len(req.ObservedPositions))
	seenSym := map[string]bool{}
	for i, op := range req.ObservedPositions {
		sym := strings.ToUpper(strings.TrimSpace(op.Symbol))
		if sym == "" || len(sym) > 64 {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "observed_positions.symbol 必填且长度不超过 64").WithDetail("field", "observed_positions")
		}
		if seenSym[sym] {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("observed_positions 包含重复 symbol: %s", sym)).WithDetail("field", "observed_positions")
		}
		seenSym[sym] = true
		if _, err := parseExactDecimal(op.QuantityDecimal); err != nil {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("observed_positions[%d].quantity_decimal 无效: %v", i, err)).WithDetail("field", "observed_positions")
		}
		if op.MarketValueMinor != nil && *op.MarketValueMinor < 0 {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "market_value_minor 不能为负数").WithDetail("field", "observed_positions")
		}
		cur := strings.ToUpper(strings.TrimSpace(op.Currency))
		if !validCurrency(cur) {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("observed_positions[%d].currency 无效: %q", i, op.Currency)).WithDetail("field", "observed_positions")
		}
		cleanedObs[i] = ObservedPosition{
			AssetID:          strings.TrimSpace(op.AssetID),
			Symbol:           sym,
			QuantityDecimal:  strings.TrimSpace(op.QuantityDecimal),
			MarketValueMinor: op.MarketValueMinor,
			Currency:         cur,
		}
	}

	inputHash := HashSnapshot(struct {
		Action            string             `json:"action"`
		AccountID         string             `json:"account_id"`
		StatementRef      string             `json:"statement_ref"`
		ObservedPositions []ObservedPosition `json:"observed_positions"`
		ActorType         string             `json:"actor_type"`
		ActorID           string             `json:"actor_id"`
		Entrypoint        string             `json:"entrypoint"`
	}{
		Action: ActionInvestmentReconcileDraft, AccountID: accountID, StatementRef: statementRef,
		ObservedPositions: cleanedObs, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var out InvestmentReconcileDraftResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[InvestmentReconcileDraftResult](ctx, tx, ActionInvestmentReconcileDraft, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		// Verify account exists.
		var acctExists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE account_id = ?) OR EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, accountID, accountID).Scan(&acctExists); err != nil {
			return err
		}
		if !acctExists {
			return NewError(CodeNotFound, false, fmt.Sprintf("账户不存在: %s", accountID)).WithDetail("account_id", accountID)
		}

		type storedSec struct {
			assetID  string
			symbol   string
			qty      *string
			mv       *int64
			currency string
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT asset_id, quantity_decimal, market_value_minor, currency
			FROM assets
			WHERE asset_type = 'security' AND account_id = ?
			ORDER BY asset_id ASC`, accountID)
		if err != nil {
			return err
		}
		defer rows.Close()

		bySym := map[string]storedSec{}
		byID := map[string]storedSec{}
		evidence := []string{statementRef}
		for rows.Next() {
			var s storedSec
			var qty sql.NullString
			var mv sql.NullInt64
			if err := rows.Scan(&s.assetID, &qty, &mv, &s.currency); err != nil {
				return err
			}
			s.symbol = deriveSymbolFromAssetID(s.assetID)
			if qty.Valid {
				v := qty.String
				s.qty = &v
			}
			if mv.Valid {
				v := mv.Int64
				s.mv = &v
			}
			bySym[s.symbol] = s
			byID[s.assetID] = s
			evidence = append(evidence, s.assetID)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		matchedIDs := map[string]bool{}
		diffs := make([]InvestmentReconcileDiff, 0, len(cleanedObs))

		for _, obs := range cleanedObs {
			obsQty := obs.QuantityDecimal
			st, ok := byID[obs.AssetID]
			if !ok {
				st, ok = bySym[obs.Symbol]
			}
			if !ok {
				diffs = append(diffs, InvestmentReconcileDiff{
					Kind:                    "missing_in_ledger",
					AssetID:                 obs.AssetID,
					Symbol:                  obs.Symbol,
					ObservedQuantityDecimal: &obsQty,
					ObservedValueMinor:      obs.MarketValueMinor,
					ObservedCurrency:        obs.Currency,
				})
				continue
			}
			matchedIDs[st.assetID] = true

			var valDelta *int64
			if st.mv != nil && obs.MarketValueMinor != nil && st.currency == obs.Currency {
				d := *obs.MarketValueMinor - *st.mv
				valDelta = &d
			}

			diffKind := "matched"
			if st.currency != obs.Currency {
				diffKind = "currency_mismatch"
			} else {
				qtyMismatch := false
				if st.qty == nil {
					qtyMismatch = true
				} else {
					r1, err1 := parseExactDecimal(*st.qty)
					r2, err2 := parseExactDecimal(obs.QuantityDecimal)
					if err1 != nil || err2 != nil || r1.Cmp(r2) != 0 {
						qtyMismatch = true
					}
				}
				if qtyMismatch {
					diffKind = "quantity_mismatch"
				} else if (st.mv == nil) != (obs.MarketValueMinor == nil) || (valDelta != nil && *valDelta != 0) {
					diffKind = "valuation_mismatch"
				}
			}

			diffs = append(diffs, InvestmentReconcileDiff{
				Kind:                    diffKind,
				AssetID:                 st.assetID,
				Symbol:                  obs.Symbol,
				LedgerQuantityDecimal:   st.qty,
				ObservedQuantityDecimal: &obsQty,
				LedgerValueMinor:        st.mv,
				ObservedValueMinor:      obs.MarketValueMinor,
				ValueDeltaMinor:         valDelta,
				LedgerCurrency:          st.currency,
				ObservedCurrency:        obs.Currency,
			})
		}

		for _, st := range byID {
			if matchedIDs[st.assetID] {
				continue
			}
			diffs = append(diffs, InvestmentReconcileDiff{
				Kind:                  "missing_in_statement",
				AssetID:               st.assetID,
				Symbol:                st.symbol,
				LedgerQuantityDecimal: st.qty,
				LedgerValueMinor:      st.mv,
				LedgerCurrency:        st.currency,
			})
		}
		sort.Slice(diffs, func(i, j int) bool {
			if diffs[i].Symbol != diffs[j].Symbol {
				return diffs[i].Symbol < diffs[j].Symbol
			}
			return diffs[i].Kind < diffs[j].Kind
		})

		draftID := "invrec_" + model.NewRequestID()
		payloadBytes, err := json.Marshal(struct {
			AccountID         string             `json:"account_id"`
			StatementRef      string             `json:"statement_ref"`
			ObservedPositions []ObservedPosition `json:"observed_positions"`
		}{AccountID: accountID, StatementRef: statementRef, ObservedPositions: cleanedObs})
		if err != nil {
			return err
		}
		previewBytes, err := json.Marshal(struct {
			Differences           []InvestmentReconcileDiff `json:"differences"`
			TradeExecutionAllowed bool                      `json:"trade_execution_allowed"`
		}{Differences: diffs, TradeExecutionAllowed: false})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionInvestmentReconcileDraft,
			PermissionUsed: "D",
			ResourceRefs:   []string{accountID, draftID},
			EvidenceRefs:   evidence,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      HashSnapshot(diffs),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				actor_type, actor_id, entrypoint, payload_json, preview_json,
				audit_id, applied_audit_id, created_at, updated_at
			) VALUES (?, 'investment_reconcile', ?, 1, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, accountID, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(previewBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = InvestmentReconcileDraftResult{
			DraftID:               draftID,
			AccountID:             accountID,
			StatementRef:          statementRef,
			Differences:           diffs,
			Evidence:              evidence,
			TradeExecutionAllowed: false,
			AuditID:               auditEntry.AuditID,
			AfterHash:             auditEntry.AfterHash,
			EventHash:             auditEntry.EventHash,
			OccurredAt:            nowStr,
			IdempotentReplay:      false,
		}
		return saveIdempotency(ctx, tx, ActionInvestmentReconcileDraft, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return InvestmentReconcileDraftResult{}, MapError(err)
	}
	return out, nil
}
