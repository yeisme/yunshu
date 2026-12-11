package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

type deferReasonError struct {
	reason string
}

func (e deferReasonError) Error() string {
	return "deferred: " + e.reason
}

func deferMissingFK(parent string) error {
	return deferReasonError{reason: "missing_fk:" + parent}
}

func deferUnknownEntity(entityType string) error {
	return deferReasonError{reason: "unknown_entity_type:" + entityType}
}

func isDeferError(err error) (string, bool) {
	var de deferReasonError
	if errors.As(err, &de) {
		return de.reason, true
	}
	return "", false
}

// decryptedEnvelope carries a verified plaintext payload ready for topological sorting and apply.
type decryptedEnvelope struct {
	Seq        int64
	ChangeID   string
	DeviceID   string
	ProfileID  string
	EntityType string
	EntityID   string
	Op         string
	ClientRev  int
	OccurredAt string
	PayloadRaw []byte
	Snapshot   map[string]any
}

// applyStats summarizes one batch apply or deferred replay pass.
type applyStats struct {
	AppliedCount  int
	DeferredCount int
	ConflictCount int
	SkippedCount  int
	BlobsNeeded   []blobRef
}

type blobRef struct {
	SHA256  string
	RelPath string
	Size    int64
}

// ApplyRemoteEnvelopes decrypts pulled envelopes with strict AAD verification, sorts them in
// topological dependency order across Schema v1-v23, performs 3-way field-level merge (recording
// conflicts in sync_conflicts), defers unknown entity types or missing FK parents into
// sync_deferred_queue, and advances last_pulled_seq atomically.
func (c *Client) ApplyRemoteEnvelopes(ctx context.Context, envelopes []PullEnvelope, nextSeq int64) (applyStats, error) {
	var stats applyStats
	if ctx == nil {
		ctx = context.Background()
	}
	if len(envelopes) == 0 && nextSeq == 0 {
		return stats, nil
	}

	state, err := c.loadSyncState(ctx)
	if err != nil {
		return stats, err
	}
	dataKey, err := c.requireDataKey(ctx, state)
	if err != nil {
		return stats, err
	}

	// Decrypt and verify strict AAD outside the SQLite write lock.
	decrypted := make([]decryptedEnvelope, 0, len(envelopes))
	for _, env := range envelopes {
		if env.DeviceID != "" && env.DeviceID == state.DeviceID {
			stats.SkippedCount++
			continue
		}
		prof := env.ProfileID
		if prof == "" {
			prof = c.profileID
		}
		pt, err := DecryptEnvelope(
			dataKey,
			state.HubID,
			prof,
			env.EntityType,
			env.EntityID,
			env.ChangeID,
			env.Nonce,
			env.Ciphertext,
		)
		if err != nil {
			return stats, fmt.Errorf("decrypt envelope %s (%s/%s): %w", env.ChangeID, env.EntityType, env.EntityID, err)
		}
		snap, err := extractSnapshotFromPayload(pt)
		if err != nil {
			return stats, fmt.Errorf("parse envelope %s JSON: %w", env.ChangeID, err)
		}
		decrypted = append(decrypted, decryptedEnvelope{
			Seq:        env.Seq,
			ChangeID:   env.ChangeID,
			DeviceID:   env.DeviceID,
			ProfileID:  prof,
			EntityType: env.EntityType,
			EntityID:   env.EntityID,
			Op:         env.Op,
			ClientRev:  env.ClientRev,
			OccurredAt: env.OccurredAt,
			PayloadRaw: pt,
			Snapshot:   snap,
		})
	}

	// Sort in topological parent-before-child order, preserving server seq within same priority tier.
	sort.SliceStable(decrypted, func(i, j int) bool {
		pi := entityApplyOrder(decrypted[i].EntityType)
		pj := entityApplyOrder(decrypted[j].EntityType)
		if pi < 0 {
			pi = 1000
		}
		if pj < 0 {
			pj = 1000
		}
		if pi != pj {
			return pi < pj
		}
		return decrypted[i].Seq < decrypted[j].Seq
	})

	nowStr := c.nowShanghai().Format(time.RFC3339Nano)
	err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		for _, item := range decrypted {
			applied, conflicted, blob, err := c.applyOneEnvelopeTx(ctx, tx, item, nowStr)
			if err != nil {
				if reason, ok := isDeferError(err); ok {
					if derr := enqueueDeferredTx(ctx, tx, c.profileID, item, reason, nowStr); derr != nil {
						return derr
					}
					stats.DeferredCount++
					continue
				}
				return fmt.Errorf("apply envelope %s (%s/%s): %w", item.ChangeID, item.EntityType, item.EntityID, err)
			}
			if applied {
				stats.AppliedCount++
			}
			if conflicted {
				stats.ConflictCount++
			}
			if blob != nil {
				stats.BlobsNeeded = append(stats.BlobsNeeded, *blob)
			}
		}
		if nextSeq > 0 {
			if _, err := tx.ExecContext(ctx,
				`UPDATE sync_state SET last_pulled_seq = MAX(last_pulled_seq, ?) WHERE profile_id = ?`,
				nextSeq, c.profileID); err != nil {
				return err
			}
		}
		return nil
	})
	return stats, err
}

// ReplayDeferredQueue attempts to re-apply any pending items in sync_deferred_queue.
// Runs iteratively until no additional deferred items make progress (handling multi-hop FKs).
func (c *Client) ReplayDeferredQueue(ctx context.Context) (int, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	totalReplayed := 0
	nowStr := c.nowShanghai().Format(time.RFC3339Nano)

	for pass := 0; pass < 8; pass++ {
		replayedInPass := 0
		err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
			if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
				return err
			}
			rows, err := tx.QueryContext(ctx, `
				SELECT id, seq, change_id, entity_type, entity_id, op, client_rev, payload_json, occurred_at
				FROM sync_deferred_queue
				WHERE profile_id = ? AND replayed_at IS NULL
				ORDER BY id ASC`, c.profileID)
			if err != nil {
				return err
			}
			type deferredRow struct {
				id int64
				decryptedEnvelope
			}
			var pending []deferredRow
			for rows.Next() {
				var dr deferredRow
				var raw string
				if err := rows.Scan(&dr.id, &dr.Seq, &dr.ChangeID, &dr.EntityType, &dr.EntityID, &dr.Op, &dr.ClientRev, &raw, &dr.OccurredAt); err != nil {
					rows.Close()
					return err
				}
				dr.ProfileID = c.profileID
				dr.PayloadRaw = []byte(raw)
				snap, err := extractSnapshotFromPayload(dr.PayloadRaw)
				if err != nil {
					rows.Close()
					return err
				}
				dr.Snapshot = snap
				pending = append(pending, dr)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}

			// Sort deferred rows topologically so newly arrived parents unblock children in one pass.
			sort.SliceStable(pending, func(i, j int) bool {
				pi := entityApplyOrder(pending[i].EntityType)
				pj := entityApplyOrder(pending[j].EntityType)
				if pi < 0 {
					pi = 1000
				}
				if pj < 0 {
					pj = 1000
				}
				if pi != pj {
					return pi < pj
				}
				return pending[i].id < pending[j].id
			})

			for _, dr := range pending {
				_, _, _, err := c.applyOneEnvelopeTx(ctx, tx, dr.decryptedEnvelope, nowStr)
				if err != nil {
					if reason, ok := isDeferError(err); ok {
						_, _ = tx.ExecContext(ctx, `UPDATE sync_deferred_queue SET reason = ? WHERE id = ?`, reason, dr.id)
						continue
					}
					return err
				}
				if _, err := tx.ExecContext(ctx, `UPDATE sync_deferred_queue SET replayed_at = ? WHERE id = ?`, nowStr, dr.id); err != nil {
					return err
				}
				replayedInPass++
			}
			return nil
		})
		if err != nil {
			return totalReplayed, err
		}
		totalReplayed += replayedInPass
		if replayedInPass == 0 {
			break
		}
	}
	return totalReplayed, nil
}

func enqueueDeferredTx(ctx context.Context, tx *sql.Tx, profileID string, item decryptedEnvelope, reason, nowStr string) error {
	payloadStr := string(item.PayloadRaw)
	if strings.TrimSpace(payloadStr) == "" {
		raw, _ := json.Marshal(item.Snapshot)
		payloadStr = string(raw)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sync_deferred_queue(
			profile_id, seq, change_id, entity_type, entity_id, op, client_rev, payload_json, reason, occurred_at, created_at, replayed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
		ON CONFLICT(profile_id, change_id) DO UPDATE SET
			reason = excluded.reason,
			payload_json = excluded.payload_json,
			replayed_at = NULL`,
		profileID, item.Seq, item.ChangeID, item.EntityType, item.EntityID, item.Op, max(1, item.ClientRev), payloadStr, reason, item.OccurredAt, nowStr,
	); err != nil {
		return err
	}
	// Mark hydrated_at = NULL in sync_entity_state so silent drift is visibly tracked.
	ct := canonicalEntityType(item.EntityType)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO sync_entity_state(profile_id, entity_type, entity_id, last_seq, last_rev, base_snapshot_json, hydrated_at, updated_at)
		VALUES (?, ?, ?, ?, ?, '{}', NULL, ?)
		ON CONFLICT(profile_id, entity_type, entity_id) DO UPDATE SET
			last_seq = MAX(sync_entity_state.last_seq, excluded.last_seq),
			hydrated_at = NULL,
			updated_at = excluded.updated_at`,
		profileID, ct, item.EntityID, item.Seq, max(1, item.ClientRev), nowStr,
	)
	return err
}

func (c *Client) applyOneEnvelopeTx(ctx context.Context, tx *sql.Tx, item decryptedEnvelope, nowStr string) (applied bool, conflicted bool, blob *blobRef, err error) {
	ct := canonicalEntityType(item.EntityType)
	if entityApplyOrder(ct) < 0 {
		return false, false, nil, deferUnknownEntity(item.EntityType)
	}

	remoteSnap := cloneJSONMap(item.Snapshot)
	// Load existing local row & tracked sync base snapshot for 3-way merge.
	localSnap, existsLocal, err := readEntitySnapshotTx(ctx, tx, ct, item.EntityID)
	if err != nil {
		return false, false, nil, err
	}

	var baseJSONStr string
	var trackedRev int
	err = tx.QueryRowContext(ctx,
		`SELECT base_snapshot_json, last_rev FROM sync_entity_state WHERE profile_id = ? AND entity_type = ? AND entity_id = ?`,
		c.profileID, ct, item.EntityID,
	).Scan(&baseJSONStr, &trackedRev)
	hasBase := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, false, nil, err
	}

	effectiveSnap := remoteSnap
	if existsLocal && !isImmutableEntity(ct) && item.Op != "void" {
		baseSnap := map[string]any{}
		if hasBase && strings.TrimSpace(baseJSONStr) != "" {
			if decoded, decErr := decodeJSONMap([]byte(baseJSONStr)); decErr == nil {
				baseSnap = decoded
			}
		}
		// Compare local vs base on fields present in remote to detect true concurrent divergence.
		localChanged := false
		for k := range remoteSnap {
			if isInternalSyncMetaKey(k) {
				continue
			}
			lv, hasL := localSnap[k]
			bv, hasB := baseSnap[k]
			if !hasBase {
				// Both devices created same entity independently; compare local vs remote.
				if hasL && !jsonValueEqual(lv, remoteSnap[k]) {
					localChanged = true
					break
				}
			} else if hasL != hasB || (hasL && !jsonValueEqual(lv, bv)) {
				localChanged = true
				break
			}
		}
		if localChanged {
			merged, conflictFields := MergeThreeWay(baseSnap, localSnap, remoteSnap)
			effectiveSnap = merged
			if len(conflictFields) > 0 {
				conflicted = true
				if cerr := insertConflictTx(ctx, tx, c.profileID, ct, item.EntityID, max(1, trackedRev), max(1, item.ClientRev), baseSnap, localSnap, remoteSnap, merged, conflictFields, nowStr); cerr != nil {
					return false, false, nil, cerr
				}
			}
		}
	}

	blob, err = c.applyEntitySnapshotTx(ctx, tx, ct, item.EntityID, item.Op, item.ChangeID, effectiveSnap, nowStr)
	if err != nil {
		return false, false, nil, err
	}

	// Re-read canonical stored row (falling back to effectiveSnap) as the new 3-way base.
	storedSnap := effectiveSnap
	if reread, ok, rerr := readEntitySnapshotTx(ctx, tx, ct, item.EntityID); rerr == nil && ok {
		storedSnap = reread
	}
	baseRaw, err := json.Marshal(stripInternalKeys(storedSnap))
	if err != nil {
		return false, false, nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sync_entity_state(profile_id, entity_type, entity_id, last_seq, last_rev, base_snapshot_json, hydrated_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(profile_id, entity_type, entity_id) DO UPDATE SET
			last_seq = MAX(sync_entity_state.last_seq, excluded.last_seq),
			last_rev = MAX(sync_entity_state.last_rev, excluded.last_rev),
			base_snapshot_json = excluded.base_snapshot_json,
			hydrated_at = excluded.hydrated_at,
			updated_at = excluded.updated_at`,
		c.profileID, ct, item.EntityID, item.Seq, max(1, item.ClientRev), string(baseRaw), nowStr, nowStr,
	); err != nil {
		return false, false, nil, err
	}
	return true, conflicted, blob, nil
}

func stripInternalKeys(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		if isInternalSyncMetaKey(k) {
			continue
		}
		out[k] = v
	}
	return out
}

func insertConflictTx(
	ctx context.Context,
	tx *sql.Tx,
	profileID, entityType, entityID string,
	localRev, remoteRev int,
	base, local, remote, merged map[string]any,
	conflictFields []string,
	nowStr string,
) error {
	baseJSON, _ := json.Marshal(stripInternalKeys(base))
	localJSON, _ := json.Marshal(stripInternalKeys(local))
	remoteJSON, _ := json.Marshal(stripInternalKeys(remote))
	mergedJSON, _ := json.Marshal(stripInternalKeys(merged))
	fieldsJSON, _ := json.Marshal(conflictFields)
	conflictID := "cnf_" + model.NewRequestID()
	_, err := tx.ExecContext(ctx, `
		INSERT INTO sync_conflicts(
			conflict_id, profile_id, entity_type, entity_id, local_rev, remote_rev,
			base_json, local_json, remote_json, merged_json, conflict_fields_json,
			status, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
		conflictID, profileID, entityType, entityID, localRev, remoteRev,
		string(baseJSON), string(localJSON), string(remoteJSON), string(mergedJSON), string(fieldsJSON),
		nowStr,
	)
	return err
}

func ensureLocalSyncAuditIDTx(ctx context.Context, tx *sql.Tx, entityType, entityID, changeID, nowStr string) (string, error) {
	writer := &app.SQLAuditWriter{}
	auditEntry, err := writer.Append(ctx, tx, app.AuditRecord{
		TraceID:        "sync_" + model.NewRequestID(),
		ActorID:        "sync-client",
		ActorType:      "system",
		Entrypoint:     "native",
		Action:         "sync.remote_apply",
		PermissionUsed: "C",
		ResourceRefs:   []string{entityType + ":" + entityID},
		EvidenceRefs:   []string{"change:" + changeID},
		IdempotencyKey: fmt.Sprintf("sync_apply:%s:%s:%s:%s", entityType, entityID, changeID, model.NewRequestID()),
		OccurredAt:     nowStr,
	})
	if err != nil {
		return "", err
	}
	return auditEntry.AuditID, nil
}

// applyEntitySnapshotTx writes one entity snapshot across ALL Schema v1–v23 tables,
// respecting every FK, CHECK constraint, append-only trigger, and the no-delete ledger invariant.
func (c *Client) applyEntitySnapshotTx(ctx context.Context, tx *sql.Tx, ct, entityID, op, changeID string, snap map[string]any, nowStr string) (*blobRef, error) {
	switch ct {
	case "source":
		return nil, applySourceTx(ctx, tx, entityID, snap)
	case "account":
		return nil, applyAccountTx(ctx, tx, entityID, snap)
	case "category":
		return nil, applyCategoryTx(ctx, tx, entityID, snap)
	case "tag":
		return nil, applyTagTx(ctx, tx, entityID, snap, nowStr)
	case "venture":
		return nil, applyVentureTx(ctx, tx, entityID, snap, nowStr)
	case "venture_link":
		return nil, applyVentureLinkTx(ctx, tx, entityID, op, snap)
	case "classification_rule":
		return nil, applyClassificationRuleTx(ctx, tx, entityID, snap, nowStr)
	case "fx_default_rate":
		return nil, applyFXDefaultRateTx(ctx, tx, entityID, snap, nowStr)
	case "fx_rate_snapshot":
		return nil, applyFXRateSnapshotTx(ctx, tx, entityID, changeID, snap, nowStr)
	case "ledger_entry":
		return nil, applyLedgerEntryTx(ctx, tx, entityID, op, snap, nowStr)
	case "ledger_entry_split":
		return nil, applyLedgerEntrySplitTx(ctx, tx, entityID, snap)
	case "ledger_entry_tag":
		return nil, applyLedgerEntryTagTx(ctx, tx, entityID, snap)
	case "subscription":
		return nil, applySubscriptionTx(ctx, tx, entityID, snap)
	case "subscription_charge_link":
		return nil, applySubscriptionChargeLinkTx(ctx, tx, entityID, snap, nowStr)
	case "goal":
		return nil, applyGoalTx(ctx, tx, entityID, snap)
	case "planning_baseline":
		return nil, applyPlanningBaselineTx(ctx, tx, entityID, snap, nowStr)
	case "planning_task":
		return nil, applyPlanningTaskTx(ctx, tx, entityID, snap, nowStr)
	case "planning_subtask":
		return nil, applyPlanningSubtaskTx(ctx, tx, entityID, snap, nowStr)
	case "budget":
		return nil, applyBudgetTx(ctx, tx, entityID, snap, nowStr)
	case "account_balance_snapshot":
		return nil, applyAccountBalanceSnapshotTx(ctx, tx, entityID, changeID, snap, nowStr)
	case "recurring_cashflow":
		return nil, applyRecurringCashflowTx(ctx, tx, entityID, snap, nowStr)
	case "asset":
		return nil, applyAssetTx(ctx, tx, entityID, snap)
	case "liability":
		return nil, applyLiabilityTx(ctx, tx, entityID, snap)
	case "asset_valuation_history":
		return nil, applyAssetValuationHistoryTx(ctx, tx, entityID, snap, nowStr)
	case "investment_instrument":
		return nil, applyInvestmentInstrumentTx(ctx, tx, entityID, snap)
	case "investment_trade":
		return nil, applyInvestmentTradeTx(ctx, tx, entityID, op, snap, nowStr)
	case "investment_quote_snapshot":
		return nil, applyInvestmentQuoteSnapshotTx(ctx, tx, entityID, snap, nowStr)
	case "reimbursement_claim":
		return nil, applyReimbursementClaimTx(ctx, tx, entityID, snap, nowStr)
	case "reimbursement_claim_item":
		return nil, applyReimbursementClaimItemTx(ctx, tx, entityID, changeID, snap, nowStr)
	case "reimbursement_settlement":
		return nil, applyReimbursementSettlementTx(ctx, tx, entityID, changeID, snap, nowStr)
	case "entry_settlement":
		return nil, applyEntrySettlementTx(ctx, tx, entityID, changeID, snap, nowStr)
	case "entity_appearance":
		return nil, applyEntityAppearanceTx(ctx, tx, entityID, snap, nowStr)
	case "entity_memo":
		return nil, applyEntityMemoTx(ctx, tx, entityID, snap, nowStr)
	case "attachment_blob":
		return applyAttachmentBlobTx(ctx, tx, entityID, snap, nowStr)
	case "attachment_link":
		return applyAttachmentLinkTx(ctx, tx, entityID, snap, nowStr)
	default:
		return nil, deferUnknownEntity(ct)
	}
}

func applySourceTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "source_id", entityID)
	name := stringOrDefault(snap, "name", id)
	sourceType := stringOrDefault(snap, "source_type", "manual")
	status := stringOrDefault(snap, "status", "active")
	metadata := jsonTextField(snap, "metadata", "{}")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO source(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status, credential_ref, metadata)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(source_id) DO UPDATE SET
			name = excluded.name,
			source_type = excluded.source_type,
			last_success_at = excluded.last_success_at,
			coverage_start = excluded.coverage_start,
			coverage_end = excluded.coverage_end,
			status = excluded.status,
			credential_ref = excluded.credential_ref,
			metadata = excluded.metadata`,
		id, name, sourceType, nullableStrField(snap, "last_success_at"), nullableStrField(snap, "coverage_start"),
		nullableStrField(snap, "coverage_end"), status, nullableStrField(snap, "credential_ref"), metadata,
	); err != nil {
		return err
	}
	// Mirror into legacy ledger_sources for older FKs (subscriptions, goals, assets).
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(source_id) DO UPDATE SET
			name = excluded.name,
			source_type = excluded.source_type,
			last_success_at = excluded.last_success_at,
			coverage_start = excluded.coverage_start,
			coverage_end = excluded.coverage_end,
			status = excluded.status`,
		id, name, sourceType, nullableStrField(snap, "last_success_at"), nullableStrField(snap, "coverage_start"),
		nullableStrField(snap, "coverage_end"), status,
	)
	return err
}

func applyAccountTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "account_id", entityID)
	if srcID := strField(snap, "source_id"); srcID != "" {
		ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM source WHERE source_id = ?)`, srcID)
		if err != nil {
			return err
		}
		if !ok {
			return deferMissingFK("source:" + srcID)
		}
	}
	name := stringOrDefault(snap, "name", id)
	acctType := stringOrDefault(snap, "account_type", "other")
	currency := stringOrDefault(snap, "currency", "CNY")
	status := stringOrDefault(snap, "status", "active")
	cardNet := strField(snap, "card_network")
	balMode := stringOrDefault(snap, "balance_mode", "manual")
	incNW := boolIntField(snap, "include_in_net_worth", 1)

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO account(
			account_id, name, account_type, institution, currency, last4, status, source_id,
			opened_on, closed_on, card_network, opening_balance_minor, opening_balance_date,
			balance_mode, credit_limit_minor, statement_day, due_day, include_in_net_worth
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			name = excluded.name,
			account_type = excluded.account_type,
			institution = excluded.institution,
			currency = excluded.currency,
			last4 = excluded.last4,
			status = excluded.status,
			source_id = excluded.source_id,
			opened_on = excluded.opened_on,
			closed_on = excluded.closed_on,
			card_network = excluded.card_network,
			opening_balance_minor = excluded.opening_balance_minor,
			opening_balance_date = excluded.opening_balance_date,
			balance_mode = excluded.balance_mode,
			credit_limit_minor = excluded.credit_limit_minor,
			statement_day = excluded.statement_day,
			due_day = excluded.due_day,
			include_in_net_worth = excluded.include_in_net_worth`,
		id, name, acctType, nullableStrField(snap, "institution"), currency, nullableStrField(snap, "last4"),
		status, nullableStrField(snap, "source_id"), nullableStrField(snap, "opened_on"), nullableStrField(snap, "closed_on"),
		cardNet, nullableInt64Field(snap, "opening_balance_minor"), nullableStrField(snap, "opening_balance_date"),
		balMode, nullableInt64Field(snap, "credit_limit_minor"), nullableInt64Field(snap, "statement_day"),
		nullableInt64Field(snap, "due_day"), incNW,
	); err != nil {
		return err
	}
	// Mirror into legacy ledger_accounts for FKs in subscriptions/assets/liabilities/account_balance_snapshot.
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id, card_network)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			name = excluded.name,
			account_type = excluded.account_type,
			institution = excluded.institution,
			currency = excluded.currency,
			status = excluded.status,
			source_id = excluded.source_id,
			card_network = excluded.card_network`,
		id, name, acctType, nullableStrField(snap, "institution"), currency, status, nullableStrField(snap, "source_id"), cardNet,
	)
	return err
}

func applyCategoryTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "category_id", entityID)
	name := stringOrDefault(snap, "name", id)
	kind := stringOrDefault(snap, "kind", "expense")
	isSystem := boolIntField(snap, "is_system", 0)
	sortOrder, _ := int64FieldVal(snap, "sort_order")
	status := stringOrDefault(snap, "status", "active")
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO category(category_id, name, kind, is_system, sort_order, status)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(category_id) DO UPDATE SET
			name = excluded.name,
			kind = excluded.kind,
			is_system = excluded.is_system,
			sort_order = excluded.sort_order,
			status = excluded.status`,
		id, name, kind, isSystem, sortOrder, status,
	); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO ledger_categories(category_id) VALUES (?) ON CONFLICT(category_id) DO NOTHING`, id)
	return err
}

func applyTagTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "tag_id", entityID)
	name := stringOrDefault(snap, "name", id)
	color := stringOrDefault(snap, "color_token", "slate")
	createdAt := stringOrDefault(snap, "created_at", nowStr)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO tags(tag_id, name, color_token, archived_at, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(tag_id) DO UPDATE SET
			name = excluded.name,
			color_token = excluded.color_token,
			archived_at = excluded.archived_at`,
		id, name, color, nullableStrField(snap, "archived_at"), createdAt,
	)
	return err
}

func applyVentureTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "venture_id", entityID)
	name := stringOrDefault(snap, "name", id)
	kind := stringOrDefault(snap, "kind", "other")
	startedOn := stringOrDefault(snap, "started_on", nowStr[:10])
	status := stringOrDefault(snap, "status", "active")
	createdAt := stringOrDefault(snap, "created_at", nowStr)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO venture(venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(venture_id) DO UPDATE SET
			name = excluded.name,
			kind = excluded.kind,
			started_on = excluded.started_on,
			ended_on = excluded.ended_on,
			status = excluded.status,
			revenue_target_minor = excluded.revenue_target_minor,
			notes = excluded.notes`,
		id, name, kind, startedOn, nullableStrField(snap, "ended_on"), status,
		nullableInt64Field(snap, "revenue_target_minor"), nullableStrField(snap, "notes"), createdAt,
	)
	return err
}

func applyVentureLinkTx(ctx context.Context, tx *sql.Tx, entityID, op string, snap map[string]any) error {
	ventureID := strField(snap, "venture_id")
	subjectKind := strField(snap, "subject_kind")
	subjectID := strField(snap, "subject_id")
	if op == "void" {
		if ventureID != "" && subjectKind != "" && subjectID != "" {
			_, err := tx.ExecContext(ctx, `DELETE FROM venture_link WHERE venture_id = ? AND subject_kind = ? AND subject_id = ?`, ventureID, subjectKind, subjectID)
			return err
		}
		return nil
	}
	ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM venture WHERE venture_id = ?)`, ventureID)
	if err != nil {
		return err
	}
	if !ok {
		return deferMissingFK("venture:" + ventureID)
	}
	linkID := stringOrDefault(snap, "link_id", entityID)
	role := stringOrDefault(snap, "role", "cost")
	shareBP, hasShare := int64FieldVal(snap, "share_bp")
	if !hasShare {
		shareBP = 10000
	}
	attribution := stringOrDefault(snap, "attribution", "direct")
	_, err = tx.ExecContext(ctx, `
		INSERT INTO venture_link(link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution, note)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(venture_id, subject_kind, subject_id) DO UPDATE SET
			role = excluded.role,
			share_bp = excluded.share_bp,
			attribution = excluded.attribution,
			note = excluded.note`,
		linkID, ventureID, subjectKind, subjectID, role, shareBP, attribution, nullableStrField(snap, "note"),
	)
	return err
}

func applyClassificationRuleTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "rule_id", entityID)
	matcherType := stringOrDefault(snap, "matcher_type", "merchant_exact")
	matcherValue := strField(snap, "matcher_value")
	categoryID := strField(snap, "category_id")
	priority, hasP := int64FieldVal(snap, "priority")
	if !hasP {
		priority = 100
	}
	enabled := boolIntField(snap, "enabled", 1)
	confirmedCount, _ := int64FieldVal(snap, "confirmed_count")
	createdBy := stringOrDefault(snap, "created_by", "user")
	rev, hasRev := int64FieldVal(snap, "revision")
	if !hasRev || rev <= 0 {
		rev = 1
	}
	createdAt := stringOrDefault(snap, "created_at", nowStr)
	updatedAt := stringOrDefault(snap, "updated_at", nowStr)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO classification_rule(rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(rule_id) DO UPDATE SET
			matcher_type = excluded.matcher_type,
			matcher_value = excluded.matcher_value,
			category_id = excluded.category_id,
			priority = excluded.priority,
			enabled = excluded.enabled,
			confirmed_count = excluded.confirmed_count,
			revision = MAX(classification_rule.revision, excluded.revision),
			updated_at = excluded.updated_at`,
		id, matcherType, matcherValue, categoryID, priority, enabled, confirmedCount, createdBy, rev, createdAt, updatedAt,
	)
	return err
}

func applyFXDefaultRateTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	base := strings.ToUpper(stringOrDefault(snap, "base_currency", entityID))
	quote := strings.ToUpper(stringOrDefault(snap, "quote_currency", "CNY"))
	rateNum, _ := int64FieldVal(snap, "rate_num")
	rateDen, _ := int64FieldVal(snap, "rate_den")
	if rateNum <= 0 || rateDen <= 0 {
		return fmt.Errorf("invalid fx_default_rate rational %d/%d", rateNum, rateDen)
	}
	enabled := boolIntField(snap, "enabled", 1)
	updatedAt := stringOrDefault(snap, "updated_at", nowStr)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO fx_default_rates(base_currency, quote_currency, rate_num, rate_den, enabled, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(base_currency) DO UPDATE SET
			quote_currency = excluded.quote_currency,
			rate_num = excluded.rate_num,
			rate_den = excluded.rate_den,
			enabled = excluded.enabled,
			updated_at = excluded.updated_at`,
		base, quote, rateNum, rateDen, enabled, updatedAt,
	)
	return err
}

func applyFXRateSnapshotTx(ctx context.Context, tx *sql.Tx, entityID, changeID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "snapshot_id", entityID)
	exists, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM fx_rate_snapshot WHERE snapshot_id = ?)`, id)
	if err != nil || exists {
		return err
	}
	auditID, err := ensureLocalSyncAuditIDTx(ctx, tx, "fx_rate_snapshot", id, changeID, nowStr)
	if err != nil {
		return err
	}
	base := strings.ToUpper(strField(snap, "base_currency"))
	quote := strings.ToUpper(strField(snap, "quote_currency"))
	rateNum, _ := int64FieldVal(snap, "rate_num")
	rateDen, _ := int64FieldVal(snap, "rate_den")
	rateRef := stringOrDefault(snap, "rate_ref", "sync")
	rateTS := stringOrDefault(snap, "rate_timestamp", nowStr)
	epochMS, hasEpoch := int64FieldVal(snap, "rate_timestamp_epoch_ms")
	if !hasEpoch {
		if t, parseErr := time.Parse(time.RFC3339, rateTS); parseErr == nil {
			epochMS = t.UnixMilli()
		}
	}
	staleSec, hasStale := int64FieldVal(snap, "stale_after_seconds")
	if !hasStale || staleSec <= 0 {
		staleSec = 86400
	}
	confirmedBy := stringOrDefault(snap, "confirmed_by", "sync-client")
	createdAt := stringOrDefault(snap, "created_at", nowStr)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO fx_rate_snapshot(
			snapshot_id, base_currency, quote_currency, rate_num, rate_den, rate_ref,
			rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds, rounding_mode,
			confirmed_by, audit_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'half_away_from_zero', ?, ?, ?)
		ON CONFLICT(snapshot_id) DO NOTHING`,
		id, base, quote, rateNum, rateDen, rateRef, rateTS, epochMS, staleSec, confirmedBy, auditID, createdAt,
	)
	return err
}

func applyLedgerEntryTx(ctx context.Context, tx *sql.Tx, entityID, op string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "entry_id", entityID)
	accountID := strField(snap, "account_id")
	if accountID == "" {
		return deferMissingFK("account:empty")
	}
	ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM account WHERE account_id = ?)`, accountID)
	if err != nil {
		return err
	}
	if !ok {
		return deferMissingFK("account:" + accountID)
	}
	if catID := strField(snap, "category_id"); catID != "" {
		catOK, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, catID)
		if err != nil {
			return err
		}
		if !catOK {
			return deferMissingFK("category:" + catID)
		}
	}

	occurredAt := stringOrDefault(snap, "occurred_at", nowStr)
	parsedTime, parseErr := time.Parse(time.RFC3339, occurredAt)
	if parseErr != nil {
		parsedTime, parseErr = time.Parse(time.RFC3339Nano, occurredAt)
	}
	businessDate := strField(snap, "business_date")
	epochMS, hasEpoch := int64FieldVal(snap, "occurred_at_epoch_ms")
	if parseErr == nil {
		if businessDate == "" {
			businessDate = parsedTime.In(model.Shanghai).Format(time.DateOnly)
		}
		if !hasEpoch {
			epochMS = parsedTime.UnixMilli()
		}
	}
	amountMinor, _ := int64FieldVal(snap, "amount_minor")
	currency := strings.ToUpper(stringOrDefault(snap, "currency", "CNY"))
	direction := stringOrDefault(snap, "direction", "expense")
	sourceID := stringOrDefault(snap, "source_id", "src_manual")

	status := stringOrDefault(snap, "status", "confirmed")
	if op == "void" {
		status = "voided"
	} else if op == "confirm" {
		status = "confirmed"
	}

	pendingReason := nullableStrField(snap, "pending_reason")
	confirmedAt := nullableStrField(snap, "confirmed_at")
	excludedReason := nullableStrField(snap, "excluded_reason")
	voidedAt := nullableStrField(snap, "voided_at")
	voidReason := nullableStrField(snap, "void_reason")

	// Extract embedded metadata if present.
	metaRev := int64(1)
	sourceRefsJSON := `["` + sourceID + `"]`
	if metaMap, ok := snap["_metadata"].(map[string]any); ok {
		if r, ok := int64FieldVal(metaMap, "revision"); ok && r > 0 {
			metaRev = r
		}
		if s := strField(metaMap, "source_refs"); s != "" {
			sourceRefsJSON = s
		}
		if voidedAt == nil {
			voidedAt = nullableStrField(metaMap, "voided_at")
		}
		if voidReason == nil {
			voidReason = nullableStrField(metaMap, "void_reason")
		}
	} else if r, ok := int64FieldVal(snap, "revision"); ok && r > 0 {
		metaRev = r
	}
	if sr, ok := snap["source_refs"]; ok && sr != nil {
		if s, isStr := sr.(string); isStr && strings.TrimSpace(s) != "" {
			sourceRefsJSON = s
		} else if raw, err := json.Marshal(sr); err == nil {
			sourceRefsJSON = string(raw)
		}
	}

	// Normalize ledger_entries status CHECK invariants.
	switch status {
	case "pending":
		if pendingReason == nil {
			pendingReason = "missing_evidence"
		}
		confirmedAt = nil
		excludedReason = nil
	case "confirmed":
		if confirmedAt == nil {
			confirmedAt = nowStr
		}
		pendingReason = nil
		excludedReason = nil
	case "excluded":
		if excludedReason == nil {
			excludedReason = "user_excluded"
		}
		pendingReason = nil
		confirmedAt = nil
	case "voided":
		pendingReason = nil
		if voidedAt == nil {
			voidedAt = nowStr
		}
	}

	// Ensure immutable lineage_records parent exists.
	lineageID := stringOrDefault(snap, "lineage_id", "lin_sync_"+id)
	linSrc := sourceID
	linHash := "sync_" + id
	linLoc := id
	linRawLabel := nullableStrField(snap, "merchant_name")
	linImportedAt := occurredAt
	linRawRow := `{}`
	if linMap, ok := snap["_lineage"].(map[string]any); ok {
		lineageID = stringOrDefault(linMap, "lineage_id", lineageID)
		linSrc = stringOrDefault(linMap, "source_id", linSrc)
		linHash = stringOrDefault(linMap, "content_hash", linHash)
		linLoc = stringOrDefault(linMap, "locator", linLoc)
		if rl := nullableStrField(linMap, "raw_label"); rl != nil {
			linRawLabel = rl
		}
		linImportedAt = stringOrDefault(linMap, "imported_at", linImportedAt)
		linRawRow = stringOrDefault(linMap, "raw_row", linRawRow)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row, immutable)
		VALUES (?, ?, ?, ?, ?, ?, ?, 1)
		ON CONFLICT(lineage_id) DO NOTHING`,
		lineageID, linSrc, linHash, linLoc, linRawLabel, linImportedAt, linRawRow,
	); err != nil {
		return err
	}

	// Ensure optional import_batches parent exists.
	importBatchID := nullableStrField(snap, "import_batch_id")
	if importBatchID != nil {
		if batchMap, ok := snap["_import_batch"].(map[string]any); ok {
			_, err := tx.ExecContext(ctx, `
				INSERT INTO import_batches(import_batch_id, source_id, file_hash, status, row_count, accepted_count, duplicate_count, error_count, started_at, finished_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(import_batch_id) DO NOTHING`,
				importBatchID,
				stringOrDefault(batchMap, "source_id", sourceID),
				stringOrDefault(batchMap, "file_hash", "sync"),
				stringOrDefault(batchMap, "status", "applied"),
				max(1, func() int64 { v, _ := int64FieldVal(batchMap, "row_count"); return v }()),
				max(0, func() int64 { v, _ := int64FieldVal(batchMap, "accepted_count"); return v }()),
				max(0, func() int64 { v, _ := int64FieldVal(batchMap, "duplicate_count"); return v }()),
				max(0, func() int64 { v, _ := int64FieldVal(batchMap, "error_count"); return v }()),
				stringOrDefault(batchMap, "started_at", occurredAt),
				stringOrDefault(batchMap, "finished_at", occurredAt),
			)
			if err != nil {
				return err
			}
		} else {
			_, err := tx.ExecContext(ctx, `
				INSERT INTO import_batches(import_batch_id, source_id, file_hash, status, row_count, accepted_count, duplicate_count, error_count, started_at, finished_at)
				VALUES (?, ?, 'sync', 'applied', 1, 1, 0, 0, ?, ?)
				ON CONFLICT(import_batch_id) DO NOTHING`,
				importBatchID, sourceID, occurredAt, occurredAt,
			)
			if err != nil {
				return err
			}
		}
	}

	dedupeKey := stringOrDefault(snap, "dedupe_key", "sync:"+id)
	matchFP := strField(snap, "match_fingerprint")
	if matchFP == "" {
		merchantPtr := (*string)(nil)
		if m := strField(snap, "merchant_name"); m != "" {
			merchantPtr = &m
		}
		matchFP = store.MatchFingerprint(model.LedgerEntry{
			EntryID:      id,
			OccurredAt:   occurredAt,
			BusinessDate: businessDate,
			AmountMinor:  amountMinor,
			Currency:     currency,
			Direction:    direction,
			AccountID:    accountID,
			MerchantName: merchantPtr,
		})
	}

	exists, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, id)
	if err != nil {
		return err
	}

	if !exists {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entries(
				entry_id, occurred_at, business_date, amount_minor, currency, direction,
				account_id, category_id, merchant_name, note, status, pending_reason,
				confirmed_at, excluded_reason, dedupe_key, import_batch_id, lineage_id,
				external_ref, source_id, match_fingerprint, occurred_at_epoch_ms,
				transfer_group_id, transfer_role
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, occurredAt, businessDate, amountMinor, currency, direction,
			accountID, nullableStrField(snap, "category_id"), nullableStrField(snap, "merchant_name"), nullableStrField(snap, "note"),
			status, pendingReason, confirmedAt, excludedReason, dedupeKey, importBatchID, lineageID,
			nullableStrField(snap, "external_ref"), sourceID, matchFP, epochMS,
			nullableStrField(snap, "transfer_group_id"), nullableStrField(snap, "transfer_role"),
		); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, voided_at, void_reason, updated_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(entry_id) DO UPDATE SET
				revision = MAX(ledger_entry_metadata.revision, excluded.revision),
				source_refs = excluded.source_refs,
				voided_at = COALESCE(excluded.voided_at, ledger_entry_metadata.voided_at),
				void_reason = COALESCE(excluded.void_reason, ledger_entry_metadata.void_reason),
				updated_at = excluded.updated_at`,
			id, metaRev, sourceRefsJSON, voidedAt, voidReason, nowStr,
		)
		return err
	}

	// Existing ledger entry: ALWAYS update ledger_entry_metadata BEFORE updating ledger_entries
	// so trigger ledger_entries_void_requires_timestamp sees voided_at when status transitions to 'voided'!
	// NEVER execute DELETE FROM ledger_entries.
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, voided_at, void_reason, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(entry_id) DO UPDATE SET
			revision = MAX(ledger_entry_metadata.revision, excluded.revision),
			source_refs = excluded.source_refs,
			voided_at = CASE WHEN ? = 'voided' THEN COALESCE(excluded.voided_at, ledger_entry_metadata.voided_at, ?) ELSE ledger_entry_metadata.voided_at END,
			void_reason = COALESCE(excluded.void_reason, ledger_entry_metadata.void_reason),
			updated_at = excluded.updated_at`,
		id, metaRev, sourceRefsJSON, voidedAt, voidReason, nowStr, status, nowStr,
	); err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE ledger_entries SET
			occurred_at = ?,
			business_date = ?,
			amount_minor = ?,
			currency = ?,
			direction = ?,
			account_id = ?,
			category_id = ?,
			merchant_name = ?,
			note = ?,
			status = ?,
			pending_reason = ?,
			confirmed_at = ?,
			excluded_reason = ?,
			match_fingerprint = ?,
			occurred_at_epoch_ms = ?
		WHERE entry_id = ?`,
		occurredAt, businessDate, amountMinor, currency, direction,
		accountID, nullableStrField(snap, "category_id"), nullableStrField(snap, "merchant_name"), nullableStrField(snap, "note"),
		status, pendingReason, confirmedAt, excludedReason, matchFP, epochMS,
		id,
	)
	return err
}

func applyLedgerEntrySplitTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	// Support batched {"entry_id": "...", "splits": [...]} or single split object.
	if rawSplits, ok := snap["splits"].([]any); ok {
		entryID := stringOrDefault(snap, "entry_id", entityID)
		ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID)
		if err != nil {
			return err
		}
		if !ok {
			return deferMissingFK("ledger_entry:" + entryID)
		}
		for _, item := range rawSplits {
			sm, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if err := upsertOneSplitTx(ctx, tx, entryID, sm); err != nil {
				return err
			}
		}
		return nil
	}
	entryID := strField(snap, "entry_id")
	ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID)
	if err != nil {
		return err
	}
	if !ok {
		return deferMissingFK("ledger_entry:" + entryID)
	}
	if strField(snap, "split_id") == "" {
		snap["split_id"] = entityID
	}
	return upsertOneSplitTx(ctx, tx, entryID, snap)
}

func upsertOneSplitTx(ctx context.Context, tx *sql.Tx, entryID string, sm map[string]any) error {
	if catID := strField(sm, "category_id"); catID != "" {
		ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, catID)
		if err != nil {
			return err
		}
		if !ok {
			return deferMissingFK("category:" + catID)
		}
	}
	splitID := stringOrDefault(sm, "split_id", "spl_"+model.NewRequestID())
	amountMinor, _ := int64FieldVal(sm, "amount_minor")
	note := strField(sm, "note")
	isAA := boolIntField(sm, "is_aa_receivable", 0)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_entry_splits(split_id, entry_id, category_id, amount_minor, note, is_aa_receivable, counterparty, reimbursement_id, settled_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(split_id) DO UPDATE SET
			category_id = excluded.category_id,
			amount_minor = excluded.amount_minor,
			note = excluded.note,
			is_aa_receivable = excluded.is_aa_receivable,
			counterparty = excluded.counterparty,
			reimbursement_id = excluded.reimbursement_id,
			settled_at = excluded.settled_at`,
		splitID, entryID, nullableStrField(sm, "category_id"), amountMinor, note, isAA,
		nullableStrField(sm, "counterparty"), nullableStrField(sm, "reimbursement_id"), nullableStrField(sm, "settled_at"),
	)
	return err
}

func applyLedgerEntryTagTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	entryID := stringOrDefault(snap, "entry_id", entityID)
	if strings.Contains(entityID, ":") && strField(snap, "entry_id") == "" {
		entryID, _, _ = strings.Cut(entityID, ":")
	}
	ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID)
	if err != nil {
		return err
	}
	if !ok {
		return deferMissingFK("ledger_entry:" + entryID)
	}
	var tagIDs []string
	if single := strField(snap, "tag_id"); single != "" {
		tagIDs = append(tagIDs, single)
	}
	if list, ok := snap["tag_ids"].([]any); ok {
		for _, item := range list {
			if s, ok := item.(string); ok && s != "" {
				tagIDs = append(tagIDs, s)
			}
		}
	}
	for _, tid := range tagIDs {
		tok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM tags WHERE tag_id = ?)`, tid)
		if err != nil {
			return err
		}
		if !tok {
			return deferMissingFK("tag:" + tid)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO ledger_entry_tags(entry_id, tag_id) VALUES (?, ?) ON CONFLICT(entry_id, tag_id) DO NOTHING`, entryID, tid); err != nil {
			return err
		}
	}
	return nil
}

func applySubscriptionTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "subscription_id", entityID)
	srcID := stringOrDefault(snap, "source_id", "src_manual")
	ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, srcID)
	if err != nil {
		return err
	}
	if !ok {
		return deferMissingFK("source:" + srcID)
	}
	if acctID := strField(snap, "account_id"); acctID != "" {
		aok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, acctID)
		if err != nil {
			return err
		}
		if !aok {
			return deferMissingFK("account:" + acctID)
		}
	}
	rev, hasRev := int64FieldVal(snap, "revision")
	if !hasRev || rev <= 0 {
		rev = 1
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO subscriptions(
			subscription_id, account_id, source_id, merchant_name, plan_name,
			price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(subscription_id) DO UPDATE SET
			account_id = excluded.account_id,
			source_id = excluded.source_id,
			merchant_name = excluded.merchant_name,
			plan_name = excluded.plan_name,
			price_minor = excluded.price_minor,
			currency = excluded.currency,
			billing_period = excluded.billing_period,
			next_renewal_at = excluded.next_renewal_at,
			lifecycle_status = excluded.lifecycle_status,
			revision = MAX(subscriptions.revision, excluded.revision)`,
		id, nullableStrField(snap, "account_id"), srcID, strField(snap, "merchant_name"), nullableStrField(snap, "plan_name"),
		nullableInt64Field(snap, "price_minor"), strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		stringOrDefault(snap, "billing_period", "monthly"), nullableStrField(snap, "next_renewal_at"),
		stringOrDefault(snap, "lifecycle_status", "active"), rev,
	)
	return err
}

func applySubscriptionChargeLinkTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "link_id", entityID)
	subID := strField(snap, "subscription_id")
	entryID := strField(snap, "entry_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM subscriptions WHERE subscription_id = ?)`, subID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("subscription:" + subID)
	}
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("ledger_entry:" + entryID)
	}
	bookedMinor, _ := int64FieldVal(snap, "booked_amount_minor")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO subscription_charge_links(link_id, subscription_id, billing_cycle_key, entry_id, booked_amount_minor, currency, booked_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(link_id) DO UPDATE SET
			booked_amount_minor = excluded.booked_amount_minor,
			currency = excluded.currency,
			booked_at = excluded.booked_at`,
		id, subID, strField(snap, "billing_cycle_key"), entryID, bookedMinor,
		strings.ToUpper(stringOrDefault(snap, "currency", "CNY")), stringOrDefault(snap, "booked_at", nowStr),
	)
	return err
}

func applyGoalTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "goal_id", entityID)
	if srcID := strField(snap, "source_id"); srcID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, srcID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("source:" + srcID)
		}
	}
	priorityRank, _ := int64FieldVal(snap, "priority_rank")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO goals(goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason, target_amount_minor, priority_rank, status, source_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(goal_id) DO UPDATE SET
			name = excluded.name,
			currency = excluded.currency,
			target_date = excluded.target_date,
			funds_needed_by = excluded.funds_needed_by,
			funds_needed_reason = excluded.funds_needed_reason,
			target_amount_minor = excluded.target_amount_minor,
			priority_rank = excluded.priority_rank,
			status = excluded.status,
			source_id = excluded.source_id`,
		id, strField(snap, "name"), strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		strField(snap, "target_date"), stringOrDefault(snap, "funds_needed_by", strField(snap, "target_date")),
		nullableStrField(snap, "funds_needed_reason"), nullableInt64Field(snap, "target_amount_minor"),
		priorityRank, stringOrDefault(snap, "status", "active"), nullableStrField(snap, "source_id"),
	)
	return err
}

func applyPlanningBaselineTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "baseline_id", entityID)
	if id == "" {
		id = "default"
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO planning_baseline(baseline_id, monthly_income_minor, monthly_expense_minor, monthly_debt_service_minor, currency, note, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(baseline_id) DO UPDATE SET
			monthly_income_minor = excluded.monthly_income_minor,
			monthly_expense_minor = excluded.monthly_expense_minor,
			monthly_debt_service_minor = excluded.monthly_debt_service_minor,
			currency = excluded.currency,
			note = excluded.note,
			updated_at = excluded.updated_at`,
		id, nullableInt64Field(snap, "monthly_income_minor"), nullableInt64Field(snap, "monthly_expense_minor"),
		nullableInt64Field(snap, "monthly_debt_service_minor"), strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		strField(snap, "note"), stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyPlanningTaskTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "task_id", entityID)
	sortOrder, _ := int64FieldVal(snap, "sort_order")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO planning_tasks(
			task_id, subject_kind, subject_id, title, notes, due_date, priority,
			starred, done, completed_at, target_amount_minor, status, sort_order, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(task_id) DO UPDATE SET
			subject_kind = excluded.subject_kind,
			subject_id = excluded.subject_id,
			title = excluded.title,
			notes = excluded.notes,
			due_date = excluded.due_date,
			priority = excluded.priority,
			starred = excluded.starred,
			done = excluded.done,
			completed_at = excluded.completed_at,
			target_amount_minor = excluded.target_amount_minor,
			status = excluded.status,
			sort_order = excluded.sort_order,
			updated_at = excluded.updated_at`,
		id, stringOrDefault(snap, "subject_kind", "standalone"), strField(snap, "subject_id"),
		strField(snap, "title"), strField(snap, "notes"), nullableStrField(snap, "due_date"),
		stringOrDefault(snap, "priority", "normal"), boolIntField(snap, "starred", 0), boolIntField(snap, "done", 0),
		nullableStrField(snap, "completed_at"), nullableInt64Field(snap, "target_amount_minor"),
		stringOrDefault(snap, "status", "active"), sortOrder,
		stringOrDefault(snap, "created_at", nowStr), stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyPlanningSubtaskTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "subtask_id", entityID)
	taskID := strField(snap, "task_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM planning_tasks WHERE task_id = ?)`, taskID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("planning_task:" + taskID)
	}
	sortOrder, _ := int64FieldVal(snap, "sort_order")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO planning_subtasks(subtask_id, task_id, title, done, status, sort_order, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(subtask_id) DO UPDATE SET
			title = excluded.title,
			done = excluded.done,
			status = excluded.status,
			sort_order = excluded.sort_order,
			updated_at = excluded.updated_at`,
		id, taskID, strField(snap, "title"), boolIntField(snap, "done", 0),
		stringOrDefault(snap, "status", "active"), sortOrder,
		stringOrDefault(snap, "created_at", nowStr), stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyBudgetTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "budget_id", entityID)
	scope := stringOrDefault(snap, "scope", "overall")
	catID := strField(snap, "category_id")
	if scope == "category" && catID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, catID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("category:" + catID)
		}
	}
	month := stringOrDefault(snap, "month", "default")
	limitMinor, _ := int64FieldVal(snap, "limit_minor")
	warnPct, hasWarn := int64FieldVal(snap, "warn_pct")
	if !hasWarn || warnPct < 1 || warnPct > 100 {
		warnPct = 80
	}
	enabled := boolIntField(snap, "enabled", 1)
	currency := strings.ToUpper(stringOrDefault(snap, "currency", "CNY"))
	rollover := stringOrDefault(snap, "rollover_mode", "none")
	updatedAt := stringOrDefault(snap, "updated_at", nowStr)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO category_budgets(budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at, currency, rollover_mode)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(budget_id) DO UPDATE SET
			scope = excluded.scope,
			category_id = excluded.category_id,
			month = excluded.month,
			limit_minor = excluded.limit_minor,
			warn_pct = excluded.warn_pct,
			enabled = excluded.enabled,
			updated_at = excluded.updated_at,
			currency = excluded.currency,
			rollover_mode = excluded.rollover_mode`,
		id, scope, catID, month, limitMinor, warnPct, enabled, updatedAt, currency, rollover,
	)
	return err
}

func applyAccountBalanceSnapshotTx(ctx context.Context, tx *sql.Tx, entityID, changeID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "snapshot_id", entityID)
	exists, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM account_balance_snapshot WHERE snapshot_id = ?)`, id)
	if err != nil || exists {
		return err
	}
	acctID := strField(snap, "account_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, acctID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("account:" + acctID)
	}
	auditID, err := ensureLocalSyncAuditIDTx(ctx, tx, "account_balance_snapshot", id, changeID, nowStr)
	if err != nil {
		return err
	}
	asOf := stringOrDefault(snap, "as_of", nowStr)
	epochMS, hasEpoch := int64FieldVal(snap, "as_of_epoch_ms")
	if !hasEpoch {
		if t, parseErr := time.Parse(time.RFC3339, asOf); parseErr == nil {
			epochMS = t.UnixMilli()
		}
	}
	balMinor, _ := int64FieldVal(snap, "balance_minor")
	staleSec, hasStale := int64FieldVal(snap, "stale_after_seconds")
	if !hasStale || staleSec <= 0 {
		staleSec = 86400
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO account_balance_snapshot(snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor, currency, source_ref, stale_after_seconds, audit_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(snapshot_id) DO NOTHING`,
		id, acctID, asOf, epochMS, balMinor, strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		stringOrDefault(snap, "source_ref", "sync"), staleSec, auditID, stringOrDefault(snap, "created_at", nowStr),
	)
	return err
}

func applyRecurringCashflowTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "recurring_id", entityID)
	amtMinor, _ := int64FieldVal(snap, "amount_minor")
	rev, hasRev := int64FieldVal(snap, "revision")
	if !hasRev || rev <= 0 {
		rev = 1
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO recurring_cashflow(recurring_id, kind, label, amount_minor, currency, cadence, anchor_date, end_date, status, source_ref, revision, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(recurring_id) DO UPDATE SET
			kind = excluded.kind,
			label = excluded.label,
			amount_minor = excluded.amount_minor,
			currency = excluded.currency,
			cadence = excluded.cadence,
			anchor_date = excluded.anchor_date,
			end_date = excluded.end_date,
			status = excluded.status,
			source_ref = excluded.source_ref,
			revision = MAX(recurring_cashflow.revision, excluded.revision),
			updated_at = excluded.updated_at`,
		id, stringOrDefault(snap, "kind", "expense"), strField(snap, "label"), amtMinor,
		strings.ToUpper(stringOrDefault(snap, "currency", "CNY")), stringOrDefault(snap, "cadence", "monthly"),
		strField(snap, "anchor_date"), nullableStrField(snap, "end_date"), stringOrDefault(snap, "status", "active"),
		nullableStrField(snap, "source_ref"), rev, stringOrDefault(snap, "created_at", nowStr), stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyAssetTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "asset_id", entityID)
	acctID := strField(snap, "account_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, acctID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("account:" + acctID)
	}
	if srcID := strField(snap, "valuation_source_id"); srcID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, srcID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("source:" + srcID)
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO assets(
			asset_id, asset_type, account_id, asset_class, quantity_decimal, market_value_minor,
			currency, valuation_status, valuation_at, valuation_source_id, name, liquidity,
			cost_minor, valuation_source, stale_after_days, goal_id, auto_inflow_minor, note, archived_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(asset_id) DO UPDATE SET
			asset_type = excluded.asset_type,
			account_id = excluded.account_id,
			asset_class = excluded.asset_class,
			quantity_decimal = excluded.quantity_decimal,
			market_value_minor = excluded.market_value_minor,
			currency = excluded.currency,
			valuation_status = excluded.valuation_status,
			valuation_at = excluded.valuation_at,
			valuation_source_id = excluded.valuation_source_id,
			name = excluded.name,
			liquidity = excluded.liquidity,
			cost_minor = excluded.cost_minor,
			valuation_source = excluded.valuation_source,
			stale_after_days = excluded.stale_after_days,
			goal_id = excluded.goal_id,
			auto_inflow_minor = excluded.auto_inflow_minor,
			note = excluded.note,
			archived_at = excluded.archived_at`,
		id, stringOrDefault(snap, "asset_type", "cash"), acctID, nullableStrField(snap, "asset_class"),
		nullableStrField(snap, "quantity_decimal"), nullableInt64Field(snap, "market_value_minor"),
		strings.ToUpper(stringOrDefault(snap, "currency", "CNY")), stringOrDefault(snap, "valuation_status", "observed"),
		nullableStrField(snap, "valuation_at"), nullableStrField(snap, "valuation_source_id"),
		strField(snap, "name"), stringOrDefault(snap, "liquidity", "T+1"),
		nullableInt64Field(snap, "cost_minor"), stringOrDefault(snap, "valuation_source", "statement"),
		nullableInt64Field(snap, "stale_after_days"), nullableStrField(snap, "goal_id"),
		nullableInt64Field(snap, "auto_inflow_minor"), strField(snap, "note"), nullableStrField(snap, "archived_at"),
	)
	return err
}

func applyLiabilityTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "liability_id", entityID)
	if acctID := strField(snap, "account_id"); acctID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, acctID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("account:" + acctID)
		}
	}
	unbilledKnown := boolIntField(snap, "unbilled_known", 0)
	unbilledMinor := nullableInt64Field(snap, "unbilled_minor")
	if unbilledKnown == 0 {
		unbilledMinor = nil
	} else if unbilledMinor == nil {
		unbilledMinor = int64(0)
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO liabilities(
			liability_id, account_id, liability_type, principal_minor, billed_minor,
			unbilled_minor, unbilled_known, repayment, currency, link_status, due_on,
			name, short_term_minor, annual_rate_bps, apr_bps, note, archived_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(liability_id) DO UPDATE SET
			account_id = excluded.account_id,
			liability_type = excluded.liability_type,
			principal_minor = excluded.principal_minor,
			billed_minor = excluded.billed_minor,
			unbilled_minor = excluded.unbilled_minor,
			unbilled_known = excluded.unbilled_known,
			repayment = excluded.repayment,
			currency = excluded.currency,
			link_status = excluded.link_status,
			due_on = excluded.due_on,
			name = excluded.name,
			short_term_minor = excluded.short_term_minor,
			annual_rate_bps = excluded.annual_rate_bps,
			apr_bps = excluded.apr_bps,
			note = excluded.note,
			archived_at = excluded.archived_at`,
		id, nullableStrField(snap, "account_id"), stringOrDefault(snap, "liability_type", "other"),
		nullableInt64Field(snap, "principal_minor"), nullableInt64Field(snap, "billed_minor"),
		unbilledMinor, unbilledKnown, nullableJSONTextField(snap, "repayment"),
		strings.ToUpper(stringOrDefault(snap, "currency", "CNY")), stringOrDefault(snap, "link_status", "manual"),
		nullableStrField(snap, "due_on"), strField(snap, "name"), nullableInt64Field(snap, "short_term_minor"),
		nullableInt64Field(snap, "annual_rate_bps"), nullableInt64Field(snap, "apr_bps"),
		strField(snap, "note"), nullableStrField(snap, "archived_at"),
	)
	return err
}

func applyAssetValuationHistoryTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "valuation_id", entityID)
	assetID := strField(snap, "asset_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM assets WHERE asset_id = ?)`, assetID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("asset:" + assetID)
	}
	mvMinor, _ := int64FieldVal(snap, "market_value_minor")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO asset_valuation_history(
			valuation_id, asset_id, market_value_minor, currency, cny_equivalent_minor,
			fx_rate_num, fx_rate_den, valuation_at, valuation_source, note, recorded_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(valuation_id) DO NOTHING`,
		id, assetID, mvMinor, strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		nullableInt64Field(snap, "cny_equivalent_minor"), nullableInt64Field(snap, "fx_rate_num"),
		nullableInt64Field(snap, "fx_rate_den"), stringOrDefault(snap, "valuation_at", nowStr),
		stringOrDefault(snap, "valuation_source", "statement"), strField(snap, "note"),
		stringOrDefault(snap, "recorded_at", nowStr),
	)
	return err
}

func applyInvestmentInstrumentTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any) error {
	id := stringOrDefault(snap, "instrument_id", entityID)
	acctID := strField(snap, "account_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM account WHERE account_id = ?)`, acctID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("account:" + acctID)
	}
	if linkedAsset := strField(snap, "linked_asset_id"); linkedAsset != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM assets WHERE asset_id = ?)`, linkedAsset); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("asset:" + linkedAsset)
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO investment_instrument(instrument_id, symbol, market, name, asset_class, currency, account_id, linked_asset_id, status)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(instrument_id) DO UPDATE SET
			symbol = excluded.symbol,
			market = excluded.market,
			name = excluded.name,
			asset_class = excluded.asset_class,
			currency = excluded.currency,
			linked_asset_id = excluded.linked_asset_id,
			status = excluded.status`,
		id, strField(snap, "symbol"), stringOrDefault(snap, "market", "OTHER"), strField(snap, "name"),
		stringOrDefault(snap, "asset_class", "equity"), strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		acctID, nullableStrField(snap, "linked_asset_id"), stringOrDefault(snap, "status", "active"),
	)
	return err
}

func applyInvestmentTradeTx(ctx context.Context, tx *sql.Tx, entityID, op string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "trade_id", entityID)
	insID := strField(snap, "instrument_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM investment_instrument WHERE instrument_id = ?)`, insID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("investment_instrument:" + insID)
	}
	if linkedEntry := strField(snap, "linked_entry_id"); linkedEntry != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, linkedEntry); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("ledger_entry:" + linkedEntry)
		}
	}
	exists, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM investment_trade WHERE trade_id = ?)`, id)
	if err != nil {
		return err
	}
	voidedAt := nullableStrField(snap, "voided_at")
	if op == "void" && voidedAt == nil {
		voidedAt = nowStr
	}
	if exists {
		if voidedAt != nil {
			_, err = tx.ExecContext(ctx, `UPDATE investment_trade SET voided_at = ? WHERE trade_id = ? AND voided_at IS NULL`, voidedAt, id)
		}
		return err
	}
	amtMinor, _ := int64FieldVal(snap, "amount_minor")
	feeMinor, _ := int64FieldVal(snap, "fee_minor")
	_, err = tx.ExecContext(ctx, `
		INSERT INTO investment_trade(
			trade_id, instrument_id, trade_type, trade_date, quantity_decimal, unit_price_minor,
			amount_minor, fee_minor, currency, linked_entry_id, note, voided_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, insID, stringOrDefault(snap, "trade_type", "buy"), strField(snap, "trade_date"),
		stringOrDefault(snap, "quantity_decimal", "0"), nullableInt64Field(snap, "unit_price_minor"),
		amtMinor, feeMinor, strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		nullableStrField(snap, "linked_entry_id"), strField(snap, "note"), voidedAt,
		stringOrDefault(snap, "created_at", nowStr),
	)
	return err
}

func applyInvestmentQuoteSnapshotTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "quote_id", entityID)
	insID := strField(snap, "instrument_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM investment_instrument WHERE instrument_id = ?)`, insID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("investment_instrument:" + insID)
	}
	priceMinor, _ := int64FieldVal(snap, "price_minor")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO investment_quote_snapshot(quote_id, instrument_id, price_minor, currency, as_of, source, recorded_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(quote_id) DO NOTHING`,
		id, insID, priceMinor, strings.ToUpper(stringOrDefault(snap, "currency", "CNY")),
		stringOrDefault(snap, "as_of", nowStr), stringOrDefault(snap, "source", "manual"),
		stringOrDefault(snap, "recorded_at", nowStr),
	)
	return err
}

func applyReimbursementClaimTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "claim_id", entityID)
	rev, hasRev := int64FieldVal(snap, "revision")
	if !hasRev || rev <= 0 {
		rev = 1
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO reimbursement_claim(claim_id, title, counterparty, currency, status, submitted_on, revision, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(claim_id) DO UPDATE SET
			title = excluded.title,
			counterparty = excluded.counterparty,
			currency = excluded.currency,
			status = excluded.status,
			submitted_on = excluded.submitted_on,
			revision = MAX(reimbursement_claim.revision, excluded.revision),
			updated_at = excluded.updated_at`,
		id, strField(snap, "title"), nullableStrField(snap, "counterparty"),
		strings.ToUpper(stringOrDefault(snap, "currency", "CNY")), stringOrDefault(snap, "status", "draft"),
		nullableStrField(snap, "submitted_on"), rev,
		stringOrDefault(snap, "created_at", nowStr), stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyReimbursementClaimItemTx(ctx context.Context, tx *sql.Tx, entityID, changeID string, snap map[string]any, nowStr string) error {
	claimID := strField(snap, "claim_id")
	entryID := strField(snap, "entry_id")
	addedAt := stringOrDefault(snap, "added_at", nowStr)
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM reimbursement_claim WHERE claim_id = ?)`, claimID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("reimbursement_claim:" + claimID)
	}
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("ledger_entry:" + entryID)
	}
	if fxID := strField(snap, "fx_snapshot_id"); fxID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM fx_rate_snapshot WHERE snapshot_id = ?)`, fxID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("fx_rate_snapshot:" + fxID)
		}
	}
	exists, err := rowExistsTx(ctx, tx,
		`SELECT EXISTS(SELECT 1 FROM reimbursement_claim_item WHERE claim_id = ? AND entry_id = ? AND added_at = ?)`,
		claimID, entryID, addedAt)
	if err != nil {
		return err
	}
	removedAt := nullableStrField(snap, "removed_at")
	if exists {
		if removedAt != nil {
			auditID, err := ensureLocalSyncAuditIDTx(ctx, tx, "reimbursement_claim_item", entityID, changeID, nowStr)
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx,
				`UPDATE reimbursement_claim_item SET removed_at = ?, removed_audit_id = ? WHERE claim_id = ? AND entry_id = ? AND added_at = ? AND removed_at IS NULL`,
				removedAt, auditID, claimID, entryID, addedAt)
			return err
		}
		return nil
	}
	auditID, err := ensureLocalSyncAuditIDTx(ctx, tx, "reimbursement_claim_item", entityID, changeID, nowStr)
	if err != nil {
		return err
	}
	var removedAudit any
	if removedAt != nil {
		removedAudit = auditID
	}
	claimedMinor, _ := int64FieldVal(snap, "claimed_minor")
	_, err = tx.ExecContext(ctx, `
		INSERT INTO reimbursement_claim_item(claim_id, entry_id, claimed_minor, fx_snapshot_id, added_at, audit_id, removed_at, removed_audit_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		claimID, entryID, claimedMinor, nullableStrField(snap, "fx_snapshot_id"), addedAt, auditID, removedAt, removedAudit,
	)
	return err
}

func applyReimbursementSettlementTx(ctx context.Context, tx *sql.Tx, entityID, changeID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "settlement_id", entityID)
	exists, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM reimbursement_settlement WHERE settlement_id = ?)`, id)
	if err != nil || exists {
		return err
	}
	claimID := strField(snap, "claim_id")
	entryID := strField(snap, "entry_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM reimbursement_claim WHERE claim_id = ?)`, claimID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("reimbursement_claim:" + claimID)
	}
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("ledger_entry:" + entryID)
	}
	if fxID := strField(snap, "fx_snapshot_id"); fxID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM fx_rate_snapshot WHERE snapshot_id = ?)`, fxID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("fx_rate_snapshot:" + fxID)
		}
	}
	auditID, err := ensureLocalSyncAuditIDTx(ctx, tx, "reimbursement_settlement", id, changeID, nowStr)
	if err != nil {
		return err
	}
	settledMinor, _ := int64FieldVal(snap, "settled_minor")
	_, err = tx.ExecContext(ctx, `
		INSERT INTO reimbursement_settlement(settlement_id, claim_id, entry_id, settled_minor, fx_snapshot_id, settled_on, audit_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(settlement_id) DO NOTHING`,
		id, claimID, entryID, settledMinor, nullableStrField(snap, "fx_snapshot_id"),
		strField(snap, "settled_on"), auditID, stringOrDefault(snap, "created_at", nowStr),
	)
	return err
}

func applyEntrySettlementTx(ctx context.Context, tx *sql.Tx, entityID, changeID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "settlement_id", entityID)
	entryID := strField(snap, "entry_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID); err != nil {
		return err
	} else if !ok {
		return deferMissingFK("ledger_entry:" + entryID)
	}
	if fxID := strField(snap, "fx_snapshot_id"); fxID != "" {
		if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM fx_rate_snapshot WHERE snapshot_id = ?)`, fxID); err != nil {
			return err
		} else if !ok {
			return deferMissingFK("fx_rate_snapshot:" + fxID)
		}
	}
	exists, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM entry_settlement WHERE settlement_id = ?)`, id)
	if err != nil {
		return err
	}
	supAt := nullableStrField(snap, "superseded_at")
	supBy := nullableStrField(snap, "superseded_by")
	if exists {
		if supAt != nil && supBy != nil {
			_, err = tx.ExecContext(ctx,
				`UPDATE entry_settlement SET superseded_at = ?, superseded_by = ? WHERE settlement_id = ? AND superseded_at IS NULL`,
				supAt, supBy, id)
		}
		return err
	}
	auditID, err := ensureLocalSyncAuditIDTx(ctx, tx, "entry_settlement", id, changeID, nowStr)
	if err != nil {
		return err
	}
	amtMinor, _ := int64FieldVal(snap, "settlement_amount_minor")
	rateNum, _ := int64FieldVal(snap, "effective_rate_num")
	rateDen, _ := int64FieldVal(snap, "effective_rate_den")
	if rateNum <= 0 {
		rateNum = 1
	}
	if rateDen <= 0 {
		rateDen = 1
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO entry_settlement(
			settlement_id, entry_id, settlement_currency, settlement_amount_minor, settlement_mode,
			settlement_date, fx_snapshot_id, effective_rate_num, effective_rate_den,
			rate_ref, source_ref, audit_id, created_at, superseded_at, superseded_by
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, entryID, strings.ToUpper(stringOrDefault(snap, "settlement_currency", "CNY")), amtMinor,
		stringOrDefault(snap, "settlement_mode", "actual_billed"), strField(snap, "settlement_date"),
		nullableStrField(snap, "fx_snapshot_id"), rateNum, rateDen,
		nullableStrField(snap, "rate_ref"), nullableStrField(snap, "source_ref"), auditID,
		stringOrDefault(snap, "created_at", nowStr), supAt, supBy,
	)
	return err
}

func applyEntityAppearanceTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "appearance_id", entityID)
	et := strField(snap, "entity_type")
	eid := strField(snap, "entity_id")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO entity_appearance(appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(entity_type, entity_id) DO UPDATE SET
			icon_mode = excluded.icon_mode,
			icon_value = excluded.icon_value,
			card_style = excluded.card_style,
			updated_at = excluded.updated_at`,
		id, et, eid, stringOrDefault(snap, "icon_mode", "auto"),
		strField(snap, "icon_value"), strField(snap, "card_style"),
		stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyEntityMemoTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) error {
	id := stringOrDefault(snap, "memo_id", entityID)
	et := strField(snap, "entity_type")
	eid := strField(snap, "entity_id")
	tagsJSON := jsonTextField(snap, "tags_json", "[]")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO entity_memo(
			memo_id, entity_type, entity_id, tags_json, order_no, warranty_until,
			companion, location, external_url, vision_story, memo_markdown, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(entity_type, entity_id) DO UPDATE SET
			tags_json = excluded.tags_json,
			order_no = excluded.order_no,
			warranty_until = excluded.warranty_until,
			companion = excluded.companion,
			location = excluded.location,
			external_url = excluded.external_url,
			vision_story = excluded.vision_story,
			memo_markdown = excluded.memo_markdown,
			updated_at = excluded.updated_at`,
		id, et, eid, tagsJSON, strField(snap, "order_no"), nullableStrField(snap, "warranty_until"),
		strField(snap, "companion"), strField(snap, "location"), strField(snap, "external_url"),
		strField(snap, "vision_story"), strField(snap, "memo_markdown"), stringOrDefault(snap, "updated_at", nowStr),
	)
	return err
}

func applyAttachmentBlobTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) (*blobRef, error) {
	blobID := stringOrDefault(snap, "blob_id", entityID)
	shaHex := strField(snap, "sha256")
	byteSize, _ := int64FieldVal(snap, "byte_size")
	relPath := stringOrDefault(snap, "rel_path", "blobs/"+shaHex)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO attachment_blob(
			blob_id, sha256, mime_type, ext, byte_size, width, height,
			orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(blob_id) DO NOTHING`,
		blobID, shaHex, stringOrDefault(snap, "mime_type", "application/octet-stream"),
		stringOrDefault(snap, "ext", ".bin"), max(1, byteSize),
		nullableInt64Field(snap, "width"), nullableInt64Field(snap, "height"),
		strField(snap, "orig_filename"), boolIntField(snap, "exif_stripped", 1),
		relPath, strField(snap, "thumb_rel_path"), stringOrDefault(snap, "created_at", nowStr),
	)
	if err != nil {
		return nil, err
	}
	if shaHex == "" {
		return nil, nil
	}
	return &blobRef{SHA256: shaHex, RelPath: relPath, Size: byteSize}, nil
}

func applyAttachmentLinkTx(ctx context.Context, tx *sql.Tx, entityID string, snap map[string]any, nowStr string) (*blobRef, error) {
	var ref *blobRef
	if blobMap, ok := snap["_blob"].(map[string]any); ok {
		var err error
		ref, err = applyAttachmentBlobTx(ctx, tx, strField(blobMap, "blob_id"), blobMap, nowStr)
		if err != nil {
			return nil, err
		}
	}
	blobID := strField(snap, "blob_id")
	if ok, err := rowExistsTx(ctx, tx, `SELECT EXISTS(SELECT 1 FROM attachment_blob WHERE blob_id = ?)`, blobID); err != nil {
		return nil, err
	} else if !ok {
		return nil, deferMissingFK("attachment_blob:" + blobID)
	}
	linkID := stringOrDefault(snap, "link_id", entityID)
	sortOrder, _ := int64FieldVal(snap, "sort_order")
	_, err := tx.ExecContext(ctx, `
		INSERT INTO attachment_link(link_id, blob_id, entity_type, entity_id, role, caption, sort_order, created_at, removed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(link_id) DO UPDATE SET
			caption = excluded.caption,
			sort_order = excluded.sort_order,
			removed_at = COALESCE(excluded.removed_at, attachment_link.removed_at)`,
		linkID, blobID, strField(snap, "entity_type"), strField(snap, "entity_id"),
		stringOrDefault(snap, "role", "other"), strField(snap, "caption"), sortOrder,
		stringOrDefault(snap, "created_at", nowStr), nullableStrField(snap, "removed_at"),
	)
	return ref, err
}
