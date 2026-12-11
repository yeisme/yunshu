package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// canonicalEntityType normalizes legacy/app changelog aliases into canonical sync entity_type names.
func canonicalEntityType(raw string) string {
	switch strings.TrimSpace(raw) {
	case "entry_splits":
		return "ledger_entry_split"
	case "entry_tags":
		return "ledger_entry_tag"
	default:
		return strings.TrimSpace(raw)
	}
}

// entityApplyOrder returns topological priority so parents apply before children.
// Unknown future entity types return -1 and are routed to sync_deferred_queue.
func entityApplyOrder(entityType string) int {
	switch canonicalEntityType(entityType) {
	case "source":
		return 10
	case "account", "category", "tag", "venture":
		return 20
	case "classification_rule", "fx_default_rate", "fx_rate_snapshot":
		return 30
	case "ledger_entry":
		return 40
	case "ledger_entry_split", "ledger_entry_tag", "entry_settlement",
		"subscription", "goal", "planning_baseline", "budget",
		"account_balance_snapshot", "recurring_cashflow",
		"asset", "liability", "reimbursement_claim":
		return 50
	case "subscription_charge_link", "planning_task", "asset_valuation_history",
		"investment_instrument", "reimbursement_claim_item",
		"reimbursement_settlement", "venture_link":
		return 60
	case "planning_subtask", "investment_trade", "investment_quote_snapshot":
		return 70
	case "attachment_blob":
		return 75
	case "entity_appearance", "entity_memo", "attachment_link":
		return 80
	default:
		return -1
	}
}

// isImmutableEntity reports whether an entity table is append-only (no 3-way field merge conflicts).
func isImmutableEntity(entityType string) bool {
	switch canonicalEntityType(entityType) {
	case "fx_rate_snapshot", "account_balance_snapshot", "asset_valuation_history",
		"investment_quote_snapshot", "reimbursement_settlement", "attachment_blob":
		return true
	default:
		return false
	}
}

// readEntitySnapshotTx reads the current authoritative row from SQLite as a map[string]any.
// Returns (nil, false, nil) if the row does not exist or entityType is unknown.
func readEntitySnapshotTx(ctx context.Context, tx *sql.Tx, entityType, entityID string) (map[string]any, bool, error) {
	ct := canonicalEntityType(entityType)
	switch ct {
	case "source":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT source_id, name, source_type, last_success_at, coverage_start, coverage_end, status, credential_ref, metadata FROM source WHERE source_id = ?`,
			entityID)
	case "account":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT account_id, name, account_type, institution, currency, last4, status, source_id, opened_on, closed_on, card_network, opening_balance_minor, opening_balance_date, balance_mode, credit_limit_minor, statement_day, due_day, include_in_net_worth FROM account WHERE account_id = ?`,
			entityID)
	case "category":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT category_id, name, kind, is_system, sort_order, status FROM category WHERE category_id = ?`,
			entityID)
	case "tag":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT tag_id, name, color_token, archived_at, created_at FROM tags WHERE tag_id = ?`,
			entityID)
	case "venture":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at FROM venture WHERE venture_id = ?`,
			entityID)
	case "venture_link":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution, note FROM venture_link WHERE link_id = ?`,
			entityID)
	case "classification_rule":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at FROM classification_rule WHERE rule_id = ?`,
			entityID)
	case "fx_default_rate":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT base_currency, quote_currency, rate_num, rate_den, enabled, updated_at FROM fx_default_rates WHERE base_currency = ?`,
			entityID)
	case "fx_rate_snapshot":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT snapshot_id, base_currency, quote_currency, rate_num, rate_den, rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds, rounding_mode, confirmed_by, audit_id, created_at FROM fx_rate_snapshot WHERE snapshot_id = ?`,
			entityID)
	case "ledger_entry":
		row, ok, err := scanSingleRowMapTx(ctx, tx,
			`SELECT entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, note, status, pending_reason, confirmed_at, excluded_reason, dedupe_key, import_batch_id, lineage_id, external_ref, source_id, match_fingerprint, occurred_at_epoch_ms, transfer_group_id, transfer_role FROM ledger_entries WHERE entry_id = ?`,
			entityID)
		if err != nil || !ok {
			return row, ok, err
		}
		if meta, hasMeta, err := scanSingleRowMapTx(ctx, tx,
			`SELECT entry_id, revision, source_refs, voided_at, void_reason, updated_at FROM ledger_entry_metadata WHERE entry_id = ?`,
			entityID); err == nil && hasMeta {
			row["_metadata"] = meta
			row["revision"] = meta["revision"]
			if v, ok := meta["voided_at"]; ok && v != nil {
				row["voided_at"] = v
			}
			if v, ok := meta["void_reason"]; ok && v != nil {
				row["void_reason"] = v
			}
		}
		if linID := strField(row, "lineage_id"); linID != "" {
			if lin, hasLin, err := scanSingleRowMapTx(ctx, tx,
				`SELECT lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row FROM lineage_records WHERE lineage_id = ?`,
				linID); err == nil && hasLin {
				row["_lineage"] = lin
			}
		}
		if batchID := strField(row, "import_batch_id"); batchID != "" {
			if batch, hasBatch, err := scanSingleRowMapTx(ctx, tx,
				`SELECT import_batch_id, source_id, file_hash, status, row_count, accepted_count, duplicate_count, error_count, started_at, finished_at FROM import_batches WHERE import_batch_id = ?`,
				batchID); err == nil && hasBatch {
				row["_import_batch"] = batch
			}
		}
		return row, true, nil
	case "ledger_entry_split":
		if strings.HasPrefix(entityID, "spl_") {
			return scanSingleRowMapTx(ctx, tx,
				`SELECT split_id, entry_id, category_id, amount_minor, note, is_aa_receivable, counterparty, reimbursement_id, settled_at FROM ledger_entry_splits WHERE split_id = ?`,
				entityID)
		}
		// Entry-keyed splits list (from app.SaveEntrySplits).
		splits, err := scanRowsMapSliceTx(ctx, tx,
			`SELECT split_id, entry_id, category_id, amount_minor, note, is_aa_receivable, counterparty, reimbursement_id, settled_at FROM ledger_entry_splits WHERE entry_id = ? ORDER BY rowid`,
			entityID)
		if err != nil {
			return nil, false, err
		}
		if len(splits) == 0 {
			return nil, false, nil
		}
		return map[string]any{"entry_id": entityID, "splits": splits}, true, nil
	case "ledger_entry_tag":
		if eID, tID, ok := strings.Cut(entityID, ":"); ok && eID != "" && tID != "" {
			return scanSingleRowMapTx(ctx, tx,
				`SELECT entry_id, tag_id FROM ledger_entry_tags WHERE entry_id = ? AND tag_id = ?`,
				eID, tID)
		}
		rows, err := scanRowsMapSliceTx(ctx, tx,
			`SELECT entry_id, tag_id FROM ledger_entry_tags WHERE entry_id = ? ORDER BY tag_id`,
			entityID)
		if err != nil {
			return nil, false, err
		}
		tagIDs := make([]any, 0, len(rows))
		for _, r := range rows {
			if rm, ok := r.(map[string]any); ok {
				if tid := strField(rm, "tag_id"); tid != "" {
					tagIDs = append(tagIDs, tid)
				}
			}
		}
		if len(tagIDs) == 0 {
			return nil, false, nil
		}
		return map[string]any{"entry_id": entityID, "tag_ids": tagIDs}, true, nil
	case "subscription":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT subscription_id, account_id, source_id, merchant_name, plan_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision FROM subscriptions WHERE subscription_id = ?`,
			entityID)
	case "subscription_charge_link":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT link_id, subscription_id, billing_cycle_key, entry_id, booked_amount_minor, currency, booked_at FROM subscription_charge_links WHERE link_id = ?`,
			entityID)
	case "goal":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason, target_amount_minor, priority_rank, status, source_id FROM goals WHERE goal_id = ?`,
			entityID)
	case "planning_baseline":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT baseline_id, monthly_income_minor, monthly_expense_minor, monthly_debt_service_minor, currency, note, updated_at FROM planning_baseline WHERE baseline_id = ?`,
			entityID)
	case "planning_task":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT task_id, subject_kind, subject_id, title, notes, due_date, priority, starred, done, completed_at, target_amount_minor, status, sort_order, created_at, updated_at FROM planning_tasks WHERE task_id = ?`,
			entityID)
	case "planning_subtask":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT subtask_id, task_id, title, done, status, sort_order, created_at, updated_at FROM planning_subtasks WHERE subtask_id = ?`,
			entityID)
	case "budget":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at, currency, rollover_mode FROM category_budgets WHERE budget_id = ?`,
			entityID)
	case "account_balance_snapshot":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor, currency, source_ref, stale_after_seconds, audit_id, created_at FROM account_balance_snapshot WHERE snapshot_id = ?`,
			entityID)
	case "recurring_cashflow":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT recurring_id, kind, label, amount_minor, currency, cadence, anchor_date, end_date, status, source_ref, revision, created_at, updated_at FROM recurring_cashflow WHERE recurring_id = ?`,
			entityID)
	case "asset":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT asset_id, asset_type, account_id, asset_class, quantity_decimal, market_value_minor, currency, valuation_status, valuation_at, valuation_source_id, name, liquidity, cost_minor, valuation_source, stale_after_days, goal_id, auto_inflow_minor, note, archived_at FROM assets WHERE asset_id = ?`,
			entityID)
	case "liability":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT liability_id, account_id, liability_type, principal_minor, billed_minor, unbilled_minor, unbilled_known, repayment, currency, link_status, due_on, name, short_term_minor, annual_rate_bps, apr_bps, note, archived_at FROM liabilities WHERE liability_id = ?`,
			entityID)
	case "asset_valuation_history":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT valuation_id, asset_id, market_value_minor, currency, cny_equivalent_minor, fx_rate_num, fx_rate_den, valuation_at, valuation_source, note, recorded_at FROM asset_valuation_history WHERE valuation_id = ?`,
			entityID)
	case "investment_instrument":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT instrument_id, symbol, market, name, asset_class, currency, account_id, linked_asset_id, status FROM investment_instrument WHERE instrument_id = ?`,
			entityID)
	case "investment_trade":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT trade_id, instrument_id, trade_type, trade_date, quantity_decimal, unit_price_minor, amount_minor, fee_minor, currency, linked_entry_id, note, voided_at, created_at FROM investment_trade WHERE trade_id = ?`,
			entityID)
	case "investment_quote_snapshot":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT quote_id, instrument_id, price_minor, currency, as_of, source, recorded_at FROM investment_quote_snapshot WHERE quote_id = ?`,
			entityID)
	case "reimbursement_claim":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT claim_id, title, counterparty, currency, status, submitted_on, revision, created_at, updated_at FROM reimbursement_claim WHERE claim_id = ?`,
			entityID)
	case "reimbursement_claim_item":
		parts := strings.SplitN(entityID, "|", 3)
		if len(parts) == 3 {
			return scanSingleRowMapTx(ctx, tx,
				`SELECT claim_id, entry_id, claimed_minor, fx_snapshot_id, added_at, audit_id, removed_at, removed_audit_id FROM reimbursement_claim_item WHERE claim_id = ? AND entry_id = ? AND added_at = ?`,
				parts[0], parts[1], parts[2])
		}
		return nil, false, nil
	case "reimbursement_settlement":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT settlement_id, claim_id, entry_id, settled_minor, fx_snapshot_id, settled_on, audit_id, created_at FROM reimbursement_settlement WHERE settlement_id = ?`,
			entityID)
	case "entry_settlement":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT settlement_id, entry_id, settlement_currency, settlement_amount_minor, settlement_mode, settlement_date, fx_snapshot_id, effective_rate_num, effective_rate_den, rate_ref, source_ref, audit_id, created_at, superseded_at, superseded_by FROM entry_settlement WHERE settlement_id = ?`,
			entityID)
	case "entity_appearance":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at FROM entity_appearance WHERE appearance_id = ?`,
			entityID)
	case "entity_memo":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT memo_id, entity_type, entity_id, tags_json, order_no, warranty_until, companion, location, external_url, vision_story, memo_markdown, updated_at FROM entity_memo WHERE memo_id = ?`,
			entityID)
	case "attachment_blob":
		return scanSingleRowMapTx(ctx, tx,
			`SELECT blob_id, sha256, mime_type, ext, byte_size, width, height, orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at FROM attachment_blob WHERE blob_id = ? OR sha256 = ?`,
			entityID, entityID)
	case "attachment_link":
		row, ok, err := scanSingleRowMapTx(ctx, tx,
			`SELECT link_id, blob_id, entity_type, entity_id, role, caption, sort_order, created_at, removed_at FROM attachment_link WHERE link_id = ?`,
			entityID)
		if err != nil || !ok {
			return row, ok, err
		}
		if blobID := strField(row, "blob_id"); blobID != "" {
			if blob, hasBlob, err := scanSingleRowMapTx(ctx, tx,
				`SELECT blob_id, sha256, mime_type, ext, byte_size, width, height, orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at FROM attachment_blob WHERE blob_id = ?`,
				blobID); err == nil && hasBlob {
				row["_blob"] = blob
			}
		}
		return row, true, nil
	default:
		return nil, false, nil
	}
}

func scanSingleRowMapTx(ctx context.Context, tx *sql.Tx, query string, args ...any) (map[string]any, bool, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, false, err
	}
	if !rows.Next() {
		return nil, false, rows.Err()
	}
	row, err := scanCurrentRowToMap(rows, cols)
	if err != nil {
		return nil, false, err
	}
	return row, true, rows.Err()
}

func scanRowsMapSliceTx(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]any, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := []any{}
	for rows.Next() {
		row, err := scanCurrentRowToMap(rows, cols)
		if err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func scanCurrentRowToMap(rows *sql.Rows, cols []string) (map[string]any, error) {
	rawVals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range rawVals {
		ptrs[i] = &rawVals[i]
	}
	if err := rows.Scan(ptrs...); err != nil {
		return nil, err
	}
	m := make(map[string]any, len(cols))
	for i, col := range cols {
		switch v := rawVals[i].(type) {
		case []byte:
			m[col] = string(v)
		default:
			m[col] = v
		}
	}
	return m, nil
}

// extractSnapshotFromPayload normalizes a changelog or wire payload into a flat entity map.
// Handles both direct row objects and {"before":..., "after":...} wrappers produced by internal/app.
func extractSnapshotFromPayload(raw []byte) (map[string]any, error) {
	m, err := decodeJSONMap(raw)
	if err != nil {
		return nil, err
	}
	if afterRaw, ok := m["after"]; ok {
		if afterMap, ok := afterRaw.(map[string]any); ok && len(afterMap) > 0 {
			out := cloneJSONMap(afterMap)
			for k, v := range m {
				if isInternalSyncMetaKey(k) {
					out[k] = cloneJSONValue(v)
				}
			}
			return out, nil
		}
	}
	if snapRaw, ok := m["snapshot"]; ok {
		if snapMap, ok := snapRaw.(map[string]any); ok && len(snapMap) > 0 {
			return cloneJSONMap(snapMap), nil
		}
	}
	return m, nil
}

func strField(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return x
	case json.Number:
		return x.String()
	default:
		return fmt.Sprint(x)
	}
}

func nullableStrField(m map[string]any, key string) any {
	v, ok := m[key]
	if !ok || v == nil {
		return nil
	}
	s := strField(m, key)
	if s == "" {
		return nil
	}
	return s
}

func int64FieldVal(m map[string]any, key string) (int64, bool) {
	v, ok := m[key]
	if !ok || v == nil {
		return 0, false
	}
	switch x := v.(type) {
	case int64:
		return x, true
	case int:
		return int64(x), true
	case int32:
		return int64(x), true
	case float64:
		return int64(x), true
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return i, true
		}
		if f, err := x.Float64(); err == nil {
			return int64(f), true
		}
		return 0, false
	case bool:
		if x {
			return 1, true
		}
		return 0, true
	default:
		return 0, false
	}
}

func nullableInt64Field(m map[string]any, key string) any {
	v, ok := int64FieldVal(m, key)
	if !ok {
		return nil
	}
	return v
}

func boolIntField(m map[string]any, key string, def int) int {
	v, ok := m[key]
	if !ok || v == nil {
		return def
	}
	switch x := v.(type) {
	case bool:
		if x {
			return 1
		}
		return 0
	case int64:
		if x != 0 {
			return 1
		}
		return 0
	case int:
		if x != 0 {
			return 1
		}
		return 0
	case float64:
		if x != 0 {
			return 1
		}
		return 0
	case json.Number:
		if i, err := x.Int64(); err == nil && i != 0 {
			return 1
		}
		return 0
	default:
		return def
	}
}

func stringOrDefault(m map[string]any, key, def string) string {
	s := strField(m, key)
	if s == "" {
		return def
	}
	return s
}

func rowExistsTx(ctx context.Context, tx *sql.Tx, query string, args ...any) (bool, error) {
	var exists bool
	err := tx.QueryRowContext(ctx, query, args...).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return exists, err
}

func jsonTextField(m map[string]any, key, def string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return def
	}
	if s, ok := v.(string); ok {
		if strings.TrimSpace(s) == "" {
			return def
		}
		return s
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return def
	}
	return string(raw)
}

func nullableJSONTextField(m map[string]any, key string) any {
	v, ok := m[key]
	if !ok || v == nil {
		return nil
	}
	if s, ok := v.(string); ok {
		if strings.TrimSpace(s) == "" {
			return nil
		}
		return s
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return string(raw)
}
