package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	actionSettlementDraft   = "reimbursement.draft_settlement"
	actionSettlementConfirm = "yunshu.settlement.confirm"
	v06DraftKindSettlement  = "reimbursement_settlement"
)

type cliSettlementDraftPayload struct {
	ClaimID          string  `json:"claim_id"`
	EntryID          string  `json:"entry_id"`
	SettledMinor     int64   `json:"settled_minor"`
	SettledOn        string  `json:"settled_on"`
	FXSnapshotID     *string `json:"fx_snapshot_id,omitempty"`
	ExpectedRevision int     `json:"expected_revision"`
	Reason           string  `json:"reason,omitempty"`
}

type cliClaimSummary struct {
	ClaimID                 string `json:"claim_id"`
	Status                  string `json:"status"`
	Currency                string `json:"currency"`
	Revision                int    `json:"revision"`
	ClaimedMinor            int64  `json:"claimed_minor"`
	SettledMinor            int64  `json:"settled_minor"`
	RemainingMinor          int64  `json:"remaining_minor"`
	ProjectedRemainingMinor int64  `json:"projected_remaining_minor"`
}

type cliSettlementDraftResult struct {
	SettlementDraftID    string                    `json:"settlement_draft_id"`
	Status               string                    `json:"status"`
	ClaimID              string                    `json:"claim_id"`
	EntryID              string                    `json:"entry_id"`
	SettledMinor         int64                     `json:"settled_minor"`
	SettledOn            string                    `json:"settled_on"`
	Currency             string                    `json:"currency"`
	ClaimBalanceMinor    int64                     `json:"claim_balance_minor"`
	ClaimTotals          cliClaimSummary           `json:"claim_totals"`
	RequiredConfirmation app.ConfirmationEntryInfo `json:"required_confirmation"`
	AuditID              string                    `json:"audit_id"`
	AfterHash            string                    `json:"after_hash"`
	EventHash            string                    `json:"event_hash"`
	IdempotencyKey       string                    `json:"idempotency_key"`
	IdempotentReplay     bool                      `json:"idempotent_replay"`
	CreatedAt            string                    `json:"created_at"`
}

func (r *completeRunner) cmdSettlement(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("settlement")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.settlementList(ctx, args[1:], "")
	case "pending":
		return r.settlementList(ctx, args[1:], "in_transit")
	case "claim":
		return r.settlementClaim(ctx, args[1:])
	case "draft":
		return r.settlementDraft(ctx, args[1:])
	case "confirm":
		return r.settlementConfirm(ctx, args[1:])
	default:
		r.usage("settlement")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 settlement 子命令"))
	}
}

func (r *completeRunner) settlementList(ctx context.Context, args []string, forcedStatus string) int {
	fs := flag.NewFlagSet("settlement list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var status, currency string
	var limit int
	fs.StringVar(&status, "status", forcedStatus, "status filter")
	fs.StringVar(&currency, "currency", "", "currency")
	fs.IntVar(&limit, "limit", 50, "limit")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("settlement") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "settlement list/pending 不接受位置参数"))
	}
	if forcedStatus != "" {
		status = forcedStatus
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	res, err := a.ListReimbursementClaims(ctx, app.ListReimbursementClaimsQuery{
		Status:   status,
		Currency: currency,
		Limit:    limit,
	})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		scope := "settlement.list"
		if forcedStatus == "in_transit" {
			scope = "settlement.pending"
		}
		return r.emit(res, scope)
	}
	for _, c := range res.Items {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\tclaimed=%s\tsettled=%s\tremaining=%s\tv%d\n",
			c.ClaimID, c.Title, c.Status,
			cli.FormatMinor(c.ClaimedMinor, c.Currency),
			cli.FormatMinor(c.SettledMinor, c.Currency),
			cli.FormatMinor(c.RemainingMinor, c.Currency),
			c.Revision,
		)
	}
	fmt.Fprintf(r.stdout, "共 %d 条（在途应收 %s）\n", res.Total, cli.FormatMinor(res.InTransitReceivableMinor, res.Currency))
	return cli.ExitOK
}

func (r *completeRunner) settlementClaim(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("settlement claim", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var title, counterparty, currency, idem, reason string
	var dry, yes bool
	fs.StringVar(&title, "title", "", "claim title")
	fs.StringVar(&counterparty, "counterparty", "", "counterparty")
	fs.StringVar(&currency, "currency", "CNY", "currency")
	fs.StringVar(&idem, "idempotency-key", "", "idempotency key")
	fs.StringVar(&reason, "reason", "", "reason")
	fs.BoolVar(&dry, "dry-run", false, "preview only")
	fs.BoolVar(&yes, "yes", false, "write")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("settlement") }); handled {
		return code
	}
	if strings.TrimSpace(title) == "" {
		if fs.NArg() != 1 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "claim 需要 <claim-id> 或 --title <title>"))
		}
		a, closeFn, err := r.open()
		if err != nil {
			return r.fail(err)
		}
		defer closeFn()
		claim, err := a.GetReimbursementClaim(ctx, fs.Arg(0))
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(claim, "settlement.claim", claim.ClaimID)
		}
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\tremaining=%s\tv%d\n", claim.ClaimID, claim.Title, claim.Status, cli.FormatMinor(claim.RemainingMinor, claim.Currency), claim.Revision)
		return cli.ExitOK
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "创建报销单不接受位置参数"))
	}
	key := strings.TrimSpace(idem)
	if key == "" {
		key = cli.NewIdempotencyKey("reimbursement-claim", r.now())
	}
	if dry || !yes {
		preview := map[string]any{
			"dry_run":         true,
			"action":          app.ActionReimbursementCreate,
			"title":           title,
			"counterparty":    counterparty,
			"currency":        currency,
			"idempotency_key": key,
		}
		if r.json {
			return r.emit(preview, "settlement.claim; dry_run=true")
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将创建报销申领单 %q (%s)。未落库。\n", title, currency)
		return cli.ExitOK
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	var cp *string
	if strings.TrimSpace(counterparty) != "" {
		v := strings.TrimSpace(counterparty)
		cp = &v
	}
	res, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: key,
		ActorType:      "user",
		ActorID:        "cli-user",
		Entrypoint:     "cli",
		Reason:         reason,
		Title:          title,
		Counterparty:   cp,
		Currency:       currency,
	})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "settlement.claim", res.ClaimID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "报销申领单 %s 已创建，status=%s，revision=%d\n", res.ClaimID, res.Status, res.Revision)
	return cli.ExitOK
}

func (r *completeRunner) settlementDraft(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("settlement draft", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var claimID, entryID, settledOn, fxID, idem, reason, amountStr string
	var settledMinor int64
	var expectedRev int
	var dry, yes bool
	fs.StringVar(&claimID, "claim-id", "", "reimbursement claim ID")
	fs.StringVar(&entryID, "entry-id", "", "incoming settlement entry ID")
	fs.Int64Var(&settledMinor, "settled-minor", 0, "settled amount in minor units")
	fs.StringVar(&amountStr, "amount", "", "settled amount in yuan (alternative to --settled-minor)")
	fs.StringVar(&settledOn, "settled-on", "", "settlement date YYYY-MM-DD")
	fs.StringVar(&fxID, "fx-snapshot-id", "", "optional FX snapshot ID")
	fs.IntVar(&expectedRev, "expected-revision", 0, "expected claim revision")
	fs.StringVar(&idem, "idempotency-key", "", "idempotency key")
	fs.StringVar(&reason, "reason", "", "reason")
	fs.BoolVar(&dry, "dry-run", false, "preview only")
	fs.BoolVar(&yes, "yes", false, "persist draft")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("settlement") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "settlement draft 不接受位置参数"))
	}
	if strings.TrimSpace(claimID) == "" || strings.TrimSpace(entryID) == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "settlement draft 需要 --claim-id 和 --entry-id"))
	}
	if settledMinor <= 0 && strings.TrimSpace(amountStr) != "" {
		v, err := cli.ParseYuanToMinor(amountStr)
		if err != nil {
			return r.fail(err)
		}
		settledMinor = v
	}
	if settledMinor <= 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--settled-minor 必须为正整数"))
	}
	key := strings.TrimSpace(idem)
	if key == "" {
		key = cli.NewIdempotencyKey("settlement-draft", r.now())
	}
	if strings.TrimSpace(settledOn) == "" {
		settledOn = r.now().Format(time.DateOnly)
	}
	a, st, closeFn, err := r.openWithStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	var fxPtr *string
	if strings.TrimSpace(fxID) != "" {
		v := strings.TrimSpace(fxID)
		fxPtr = &v
	}

	if dry || !yes {
		claim, err := a.GetReimbursementClaim(ctx, claimID)
		if err != nil {
			return r.fail(err)
		}
		if expectedRev > 0 && claim.Revision != expectedRev {
			return r.fail(app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", expectedRev, claim.Revision)))
		}
		preview := map[string]any{
			"dry_run":             true,
			"action":              actionSettlementDraft,
			"claim_id":            claim.ClaimID,
			"entry_id":            entryID,
			"settled_minor":       settledMinor,
			"settled_on":          settledOn,
			"expected_revision":   claim.Revision,
			"claim_balance_minor": claim.RemainingMinor,
			"idempotency_key":     key,
		}
		if r.json {
			return r.emit(preview, "settlement.draft; dry_run=true", claim.ClaimID, entryID)
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将为报销单 %s 创建结清草稿（%s，v%d）。未落库。\n", claim.ClaimID, cli.FormatMinor(settledMinor, claim.Currency), claim.Revision)
		return cli.ExitOK
	}

	res, err := createSettlementDraft(ctx, a, st, r.now(), settlementDraftParams{
		ClaimID:          claimID,
		EntryID:          entryID,
		SettledMinor:     settledMinor,
		SettledOn:        settledOn,
		FXSnapshotID:     fxPtr,
		ExpectedRevision: expectedRev,
		IdempotencyKey:   key,
		Reason:           reason,
		ActorType:        "user",
		ActorID:          "cli-user",
		Entrypoint:       "cli",
	})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "settlement.draft", res.SettlementDraftID, res.ClaimID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "结清草稿 %s 已创建（claim=%s, settled=%s, expected_revision=%d）。请使用 --confirm <token> 确认。\n",
		res.SettlementDraftID, res.ClaimID, cli.FormatMinor(res.SettledMinor, res.Currency), res.ClaimTotals.Revision)
	return cli.ExitOK
}

func (r *completeRunner) settlementConfirm(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("settlement confirm", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var token, idem string
	var rev int
	fs.StringVar(&token, "confirm", "", "one-time confirmation token")
	fs.IntVar(&rev, "revision", 0, "expected claim revision")
	fs.StringVar(&idem, "idempotency-key", "", "idempotency key")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("settlement") }); handled {
		return code
	}
	if fs.NArg() != 1 || strings.TrimSpace(token) == "" {
		return r.fail(app.NewError(app.CodePermissionDenied, false, "settlement confirm 需要 <draft-id> 与 --confirm <token>"))
	}
	draftID := strings.TrimSpace(fs.Arg(0))
	a, st, closeFn, err := r.openWithStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	res, err := confirmSettlementDraft(ctx, a, st, r.now(), draftID, token, rev, idem)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "settlement.confirm", res.ClaimID, res.SettlementID, res.AuditID)
	}
	fmt.Fprintf(r.stdout, "已确认报销结清 %s（claim=%s, status=%s, 审计=%s）\n", res.SettlementID, res.ClaimID, res.Status, res.AuditID)
	return cli.ExitOK
}

type settlementDraftParams struct {
	ClaimID          string
	EntryID          string
	SettledMinor     int64
	SettledOn        string
	FXSnapshotID     *string
	ExpectedRevision int
	IdempotencyKey   string
	Reason           string
	ActorType        string
	ActorID          string
	Entrypoint       string
}

func ensureV06DraftsTableTx(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS v06_workflow_drafts (
			draft_id        TEXT PRIMARY KEY NOT NULL,
			kind            TEXT NOT NULL,
			target_id       TEXT NOT NULL,
			base_revision   INTEGER NOT NULL DEFAULT 1,
			state           TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','expired')),
			idempotency_key TEXT NOT NULL,
			input_hash      TEXT NOT NULL,
			payload_json    TEXT NOT NULL CHECK (json_valid(payload_json)),
			result_json     TEXT NOT NULL CHECK (json_valid(result_json)),
			audit_id        TEXT NOT NULL REFERENCES audit_events(audit_id),
			applied_audit_id TEXT,
			created_at      TEXT NOT NULL,
			updated_at      TEXT NOT NULL,
			UNIQUE(kind, idempotency_key)
		)`)
	return err
}

func createSettlementDraft(ctx context.Context, a *app.App, st *store.Store, now time.Time, p settlementDraftParams) (cliSettlementDraftResult, error) {
	if strings.TrimSpace(p.IdempotencyKey) == "" {
		return cliSettlementDraftResult{}, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填")
	}
	if p.SettledMinor <= 0 {
		return cliSettlementDraftResult{}, app.NewError(app.CodeInvalidArgument, false, "settled_minor 必须大于 0")
	}
	settledOn := strings.TrimSpace(p.SettledOn)
	if settledOn == "" {
		settledOn = now.In(model.Shanghai).Format(time.DateOnly)
	}
	if _, err := time.ParseInLocation(time.DateOnly, settledOn, model.Shanghai); err != nil {
		return cliSettlementDraftResult{}, app.NewError(app.CodeInvalidArgument, false, "settled_on 必须为 YYYY-MM-DD")
	}
	claim, err := a.GetReimbursementClaim(ctx, p.ClaimID)
	if err != nil {
		return cliSettlementDraftResult{}, err
	}
	if p.ExpectedRevision > 0 && claim.Revision != p.ExpectedRevision {
		return cliSettlementDraftResult{}, app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", p.ExpectedRevision, claim.Revision))
	}
	if claim.Status != "submitted" && claim.Status != "partially_settled" {
		return cliSettlementDraftResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("仅 submitted / partially_settled 状态允许登记结清，当前状态为 %s", claim.Status))
	}
	if p.SettledMinor > claim.RemainingMinor {
		return cliSettlementDraftResult{}, app.NewError(app.CodeReimbursementExceeded, false,
			fmt.Sprintf("结清金额 %d 分超出报销单 %s 剩余未结清金额 %d 分", p.SettledMinor, claim.ClaimID, claim.RemainingMinor))
	}
	entry, err := a.GetEntry(ctx, p.EntryID)
	if err != nil {
		return cliSettlementDraftResult{}, err
	}
	if entry.Status == "voided" {
		return cliSettlementDraftResult{}, app.NewError(app.CodeInvalidArgument, false, "已作废账目不能用于报销结清")
	}
	if entry.Direction != "income" && entry.Direction != "transfer" {
		return cliSettlementDraftResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("结清回款仅支持 income 或 transfer，当前 direction=%s", entry.Direction))
	}

	payload := cliSettlementDraftPayload{
		ClaimID:          claim.ClaimID,
		EntryID:          entry.EntryID,
		SettledMinor:     p.SettledMinor,
		SettledOn:        settledOn,
		FXSnapshotID:     p.FXSnapshotID,
		ExpectedRevision: claim.Revision,
		Reason:           strings.TrimSpace(p.Reason),
	}
	inputHash := app.HashSnapshot(struct {
		Kind    string                    `json:"kind"`
		Actor   string                    `json:"actor"`
		Payload cliSettlementDraftPayload `json:"payload"`
	}{Kind: v06DraftKindSettlement, Actor: p.ActorID, Payload: payload})

	nowStr := now.In(model.Shanghai).Format(time.RFC3339Nano)
	var out cliSettlementDraftResult
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureV06DraftsTableTx(ctx, tx); err != nil {
			return err
		}
		var prevHash, prevResult string
		rowErr := tx.QueryRowContext(ctx, `
			SELECT input_hash, result_json FROM v06_workflow_drafts
			WHERE kind = ? AND idempotency_key = ?`, v06DraftKindSettlement, p.IdempotencyKey,
		).Scan(&prevHash, &prevResult)
		if rowErr == nil {
			if prevHash != inputHash {
				return app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同的结清草稿请求")
			}
			if err := json.Unmarshal([]byte(prevResult), &out); err != nil {
				return err
			}
			out.IdempotentReplay = true
			return nil
		}
		if !errors.Is(rowErr, sql.ErrNoRows) {
			return rowErr
		}

		var usedByEntry int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(settled_minor), 0) FROM reimbursement_settlement WHERE entry_id = ?`, entry.EntryID).Scan(&usedByEntry); err != nil {
			return err
		}
		if entry.Currency == claim.Currency && usedByEntry+p.SettledMinor > entry.AmountMinor {
			return app.NewError(app.CodeReimbursementExceeded, false,
				fmt.Sprintf("回款账目 %s 累计核销 %d 分超出原账金额 %d 分", entry.EntryID, usedByEntry+p.SettledMinor, entry.AmountMinor))
		}

		draftID := "sd_" + model.NewRequestID()
		summary := cliClaimSummary{
			ClaimID:                 claim.ClaimID,
			Status:                  claim.Status,
			Currency:                claim.Currency,
			Revision:                claim.Revision,
			ClaimedMinor:            claim.ClaimedMinor,
			SettledMinor:            claim.SettledMinor,
			RemainingMinor:          claim.RemainingMinor,
			ProjectedRemainingMinor: claim.RemainingMinor - p.SettledMinor,
		}
		confirmInfo := app.ConfirmationEntryInfo{
			Action:           actionSettlementConfirm,
			TargetID:         draftID,
			ExpectedRevision: claim.Revision,
			UIURI:            "ui://reimbursements/claims/" + claim.ClaimID + "/settlement-draft/" + draftID,
			CLICommand:       fmt.Sprintf("yunshu settlement confirm %s --confirm <token>", draftID),
			Instructions:     fmt.Sprintf("请前往云枢本地确认入口确认结清草稿 %s，或运行 `yunshu settlement confirm %s --confirm <token>`", draftID, draftID),
		}
		afterHash := app.HashSnapshot(struct {
			DraftID string                    `json:"draft_id"`
			Payload cliSettlementDraftPayload `json:"payload"`
		}{DraftID: draftID, Payload: payload})

		auditEntry, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			TraceID:          draftID,
			ActorID:          p.ActorID,
			ActorType:        p.ActorType,
			Entrypoint:       p.Entrypoint,
			Action:           actionSettlementDraft,
			PermissionUsed:   "D",
			ResourceRefs:     []string{draftID, claim.ClaimID, entry.EntryID},
			IdempotencyKey:   p.IdempotencyKey,
			ExpectedRevision: claim.Revision,
			BeforeHash:       app.HashSnapshot(claim),
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		out = cliSettlementDraftResult{
			SettlementDraftID:    draftID,
			Status:               "pending",
			ClaimID:              claim.ClaimID,
			EntryID:              entry.EntryID,
			SettledMinor:         p.SettledMinor,
			SettledOn:            settledOn,
			Currency:             claim.Currency,
			ClaimBalanceMinor:    claim.RemainingMinor,
			ClaimTotals:          summary,
			RequiredConfirmation: confirmInfo,
			AuditID:              auditEntry.AuditID,
			AfterHash:            auditEntry.AfterHash,
			EventHash:            auditEntry.EventHash,
			IdempotencyKey:       p.IdempotencyKey,
			IdempotentReplay:     false,
			CreatedAt:            nowStr,
		}
		payloadBytes, _ := json.Marshal(payload)
		resultBytes, _ := json.Marshal(out)
		_, err = tx.ExecContext(ctx, `
			INSERT INTO v06_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				input_hash, payload_json, result_json, audit_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
			draftID, v06DraftKindSettlement, claim.ClaimID, claim.Revision, p.IdempotencyKey,
			inputHash, string(payloadBytes), string(resultBytes), auditEntry.AuditID, nowStr, nowStr,
		)
		return err
	})
	if err != nil {
		return cliSettlementDraftResult{}, app.MapError(err)
	}
	return out, nil
}

func confirmSettlementDraft(ctx context.Context, a *app.App, st *store.Store, now time.Time, draftID, token string, expectedRev int, idem string) (app.ReimbursementWriteResult, error) {
	if strings.TrimSpace(token) == "" {
		return app.ReimbursementWriteResult{}, app.NewError(app.CodeConfirmationRequired, false, "需要一次性 confirmation_token")
	}
	var payload cliSettlementDraftPayload
	var baseRev int
	var state string

	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	tokenHash := "sha256:" + hex.EncodeToString(sum[:])

	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureV06DraftsTableTx(ctx, tx); err != nil {
			return err
		}
		var payloadJSON string
		err := tx.QueryRowContext(ctx, `
			SELECT base_revision, state, payload_json
			FROM v06_workflow_drafts
			WHERE draft_id = ? AND kind = ?`, draftID, v06DraftKindSettlement,
		).Scan(&baseRev, &state, &payloadJSON)
		if errors.Is(err, sql.ErrNoRows) {
			return app.NewError(app.CodeNotFound, false, "找不到结清草稿 "+draftID)
		}
		if err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
			return err
		}

		var tokenID, action, target string
		var tokenRev int
		var expiresMS int64
		var consumed sql.NullString
		err = tx.QueryRowContext(ctx, `
			SELECT token_id, action, target_id, expected_revision, expires_at_ms, consumed_at
			FROM app_confirmation_tokens
			WHERE token_hash = ?`, tokenHash,
		).Scan(&tokenID, &action, &target, &tokenRev, &expiresMS, &consumed)
		if errors.Is(err, sql.ErrNoRows) {
			return app.NewError(app.CodeAuthInvalidToken, false, "confirmation_token 无效")
		}
		if err != nil {
			return err
		}
		if consumed.Valid || expiresMS <= now.UnixMilli() || action != actionSettlementConfirm || target != draftID {
			return app.NewError(app.CodeAuthInvalidToken, false, "confirmation_token 已失效或与结清草稿不匹配")
		}
		checkRev := expectedRev
		if checkRev <= 0 {
			checkRev = baseRev
		}
		if tokenRev != checkRev || checkRev != baseRev {
			return app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("报销单 revision 不匹配（期望 %d，草稿 %d）", checkRev, baseRev))
		}
		if state != "pending" {
			return app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("结清草稿 %s 当前状态为 %s，不可重复确认", draftID, state))
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE app_confirmation_tokens
			SET consumed_at = ?
			WHERE token_id = ? AND consumed_at IS NULL`,
			now.In(model.Shanghai).Format(time.RFC3339Nano), tokenID,
		); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return app.ReimbursementWriteResult{}, app.MapError(err)
	}

	key := strings.TrimSpace(idem)
	if key == "" {
		key = "confirm_" + draftID
	}
	res, err := a.RecordReimbursementSettlement(ctx, payload.ClaimID, app.ReimbursementSettlementRequest{
		IdempotencyKey:   key,
		ExpectedRevision: baseRev,
		ActorType:        "user",
		ActorID:          "cli-user",
		Entrypoint:       "cli",
		Reason:           payload.Reason,
		EntryID:          payload.EntryID,
		SettledMinor:     payload.SettledMinor,
		SettledOn:        payload.SettledOn,
		FXSnapshotID:     payload.FXSnapshotID,
	})
	if err != nil {
		return app.ReimbursementWriteResult{}, err
	}

	_ = st.WithTx(ctx, func(tx *sql.Tx) error {
		nowStr := now.In(model.Shanghai).Format(time.RFC3339Nano)
		_, _ = tx.ExecContext(ctx, `UPDATE v06_workflow_drafts SET state = 'applied', applied_audit_id = ?, updated_at = ? WHERE draft_id = ?`, res.AuditID, nowStr, draftID)
		_, _ = tx.ExecContext(ctx, `UPDATE app_confirmation_tokens SET consumed_audit_id = ? WHERE token_hash = ?`, res.AuditID, tokenHash)
		return nil
	})
	return res, nil
}

// issueSettlementConfirmToken issues a local CLI single-use confirmation token for settlement confirm.
func issueSettlementConfirmToken(ctx context.Context, st *store.Store, now time.Time, draftID string, expectedRev int, actorID string) (app.ConfirmationToken, error) {
	if strings.TrimSpace(actorID) == "" {
		actorID = "local-owner"
	}
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return app.ConfirmationToken{}, err
	}
	token := "yct_" + hex.EncodeToString(b)
	h := sha256.Sum256([]byte(token))
	tokenHash := "sha256:" + hex.EncodeToString(h[:])
	tokenID := "ctok_" + model.NewRequestID()
	issuedAt := now.In(model.Shanghai)
	expiresAt := issuedAt.Add(app.DefaultConfirmationTokenTTL)

	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureV06DraftsTableTx(ctx, tx); err != nil {
			return err
		}
		var baseRev int
		var state string
		if err := tx.QueryRowContext(ctx, `SELECT base_revision, state FROM v06_workflow_drafts WHERE draft_id = ? AND kind = ?`, draftID, v06DraftKindSettlement).Scan(&baseRev, &state); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeNotFound, false, "找不到结清草稿")
			}
			return err
		}
		if baseRev != expectedRev {
			return app.NewError(app.CodeRevisionConflict, false, "草稿 revision 不匹配")
		}
		if state != "pending" {
			return app.NewError(app.CodeRevisionConflict, false, "草稿非 pending 状态")
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO app_confirmation_tokens(
				token_id, token_hash, action, target_id, expected_revision, summary_hash,
				issued_by, entrypoint, issued_at, expires_at, expires_at_ms, consumed_at, consumed_audit_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'cli', ?, ?, ?, NULL, NULL)`,
			tokenID, tokenHash, actionSettlementConfirm, draftID, expectedRev, "settlement:"+draftID,
			actorID, issuedAt.Format(time.RFC3339Nano), expiresAt.Format(time.RFC3339Nano), expiresAt.UnixMilli(),
		)
		return err
	})
	if err != nil {
		return app.ConfirmationToken{}, app.MapError(err)
	}
	return app.ConfirmationToken{
		TokenID:          tokenID,
		Token:            token,
		Action:           actionSettlementConfirm,
		TargetID:         draftID,
		ExpectedRevision: expectedRev,
		IssuedBy:         actorID,
		Entrypoint:       "cli",
		IssuedAt:         issuedAt.Format(time.RFC3339Nano),
		ExpiresAt:        expiresAt.Format(time.RFC3339Nano),
	}, nil
}
