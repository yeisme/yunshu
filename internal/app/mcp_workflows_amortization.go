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

// --- R & D: amortization.preview / amortization.draft_apply ---

// AmortizationSlice represents one period slice in an amortization schedule.
type AmortizationSlice struct {
	SliceID        string `json:"slice_id,omitempty"`
	Index          int    `json:"index"`
	PeriodStart    string `json:"period_start"`
	PeriodEnd      string `json:"period_end"`
	AmountMinor    int64  `json:"amount_minor"`
	RemainderMinor int64  `json:"remainder_minor"`
	Currency       string `json:"currency"`
	Status         string `json:"status"`
}

// AmortizationPreviewRequest configures App.PreviewAmortization.
type AmortizationPreviewRequest struct {
	SourceEntryID string              `json:"source_entry_id"`
	Method        string              `json:"method"` // straight_line|custom
	StartDate     string              `json:"start_date"`
	EndDate       string              `json:"end_date"`
	Currency      string              `json:"currency,omitempty"`
	CustomSlices  []AmortizationSlice `json:"custom_slices,omitempty"`
	CustomWeights []int64             `json:"custom_weights,omitempty"`
}

// AmortizationPreviewResult is returned by App.PreviewAmortization (read-only).
type AmortizationPreviewResult struct {
	PreviewHash       string              `json:"preview_hash"`
	SourceEntryID     string              `json:"source_entry_id"`
	SourceRevision    int                 `json:"source_revision"`
	AccountID         string              `json:"account_id"`
	Method            string              `json:"method"`
	Currency          string              `json:"currency"`
	TotalAmountMinor  int64               `json:"total_amount_minor"`
	Schedule          []AmortizationSlice `json:"schedule"`
	RoundingRemainder int64               `json:"rounding_remainder"`
	RoundingMode      string              `json:"rounding_mode"`
	SourceRefs        []string            `json:"source_refs"`
	AsOf              time.Time           `json:"-"`
}

// AmortizationDraftApplyRequest stages an amortization schedule as a D-level draft.
type AmortizationDraftApplyRequest struct {
	PreviewHash    string              `json:"preview_hash"`
	SourceEntryID  string              `json:"source_entry_id"`
	Schedule       []AmortizationSlice `json:"schedule"`
	Method         string              `json:"method,omitempty"`
	IdempotencyKey string              `json:"idempotency_key"`
	ActorType      string              `json:"actor_type,omitempty"`
	ActorID        string              `json:"actor_id,omitempty"`
	Entrypoint     string              `json:"entrypoint,omitempty"`
	TraceID        string              `json:"trace_id,omitempty"`
}

// AmortizationDraftApplyResult is returned by App.DraftApplyAmortization.
type AmortizationDraftApplyResult struct {
	DraftID           string              `json:"draft_id"`
	SourceEntryID     string              `json:"source_entry_id"`
	SourceRevision    int                 `json:"source_revision"`
	PreviewHash       string              `json:"preview_hash"`
	Method            string              `json:"method"`
	RoundingRemainder int64               `json:"rounding_remainder"`
	CreatedSlices     []AmortizationSlice `json:"created_slices"`
	AuditID           string              `json:"audit_id"`
	AfterHash         string              `json:"after_hash"`
	EventHash         string              `json:"event_hash"`
	OccurredAt        string              `json:"occurred_at"`
	IdempotentReplay  bool                `json:"idempotent_replay"`
}

func buildMonthlyPeriods(startStr, endStr string) ([][2]string, error) {
	start, err := time.ParseInLocation(time.DateOnly, startStr, model.Shanghai)
	if err != nil {
		return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("start_date 格式无效（需 YYYY-MM-DD）: %q", startStr)).WithDetail("field", "start_date")
	}
	end, err := time.ParseInLocation(time.DateOnly, endStr, model.Shanghai)
	if err != nil {
		return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("end_date 格式无效（需 YYYY-MM-DD）: %q", endStr)).WithDetail("field", "end_date")
	}
	if start.After(end) {
		return nil, NewError(CodeInvalidRange, false, fmt.Sprintf("start_date %s 不能晚于 end_date %s", startStr, endStr))
	}
	periods := [][2]string{}
	cur := start
	for !cur.After(end) {
		monthEnd := time.Date(cur.Year(), cur.Month()+1, 0, 0, 0, 0, 0, model.Shanghai)
		pEnd := monthEnd
		if end.Before(pEnd) {
			pEnd = end
		}
		periods = append(periods, [2]string{cur.Format(time.DateOnly), pEnd.Format(time.DateOnly)})
		cur = monthEnd.AddDate(0, 0, 1)
		if len(periods) > 240 {
			return nil, NewError(CodeInvalidArgument, false, "摊销跨度超过 240 期上限").WithDetail("field", "end_date")
		}
	}
	return periods, nil
}

type canonicalAmortSlice struct {
	PeriodStart string `json:"period_start"`
	PeriodEnd   string `json:"period_end"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
}

func computeAmortizationPreviewHash(sourceEntryID string, sourceRevision int, currency string, schedule []AmortizationSlice) string {
	canon := make([]canonicalAmortSlice, len(schedule))
	for i, s := range schedule {
		c := s.Currency
		if c == "" {
			c = currency
		}
		canon[i] = canonicalAmortSlice{
			PeriodStart: s.PeriodStart,
			PeriodEnd:   s.PeriodEnd,
			AmountMinor: s.AmountMinor,
			Currency:    c,
		}
	}
	return HashSnapshot(struct {
		SourceEntryID  string                `json:"source_entry_id"`
		SourceRevision int                   `json:"source_revision"`
		Currency       string                `json:"currency"`
		Schedule       []canonicalAmortSlice `json:"schedule"`
	}{
		SourceEntryID:  sourceEntryID,
		SourceRevision: sourceRevision,
		Currency:       currency,
		Schedule:       canon,
	})
}

// PreviewAmortization generates a read-only integer-exact amortization schedule
// with explicit rounding_remainder and conservation check (spec/money-and-currency.md §3).
func (a *App) PreviewAmortization(ctx context.Context, req AmortizationPreviewRequest) (AmortizationPreviewResult, error) {
	if err := a.requireStore(); err != nil {
		return AmortizationPreviewResult{}, err
	}
	sourceID := strings.TrimSpace(req.SourceEntryID)
	if sourceID == "" {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "source_entry_id 必填").WithDetail("field", "source_entry_id")
	}
	method := strings.ToLower(strings.TrimSpace(req.Method))
	if method == "" {
		method = "straight_line"
	}
	if method != "straight_line" && method != "custom" {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的摊销方式: %q（可选 straight_line|custom）", req.Method)).WithDetail("field", "method")
	}
	periods, err := buildMonthlyPeriods(strings.TrimSpace(req.StartDate), strings.TrimSpace(req.EndDate))
	if err != nil {
		return AmortizationPreviewResult{}, err
	}
	reqCurrency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if reqCurrency != "" && !validCurrency(reqCurrency) {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", req.Currency)).WithDetail("field", "currency")
	}

	asOf := a.now().In(model.Shanghai)
	var src EntrySnapshot
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		src, err = loadEntrySnapshot(ctx, tx, sourceID)
		return err
	})
	if err != nil {
		return AmortizationPreviewResult{}, MapError(err)
	}
	if src.Status != "confirmed" {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销源账必须为已确认状态（当前状态: %s）", src.Status)).WithDetail("source_entry_id", sourceID)
	}
	if reqCurrency != "" && reqCurrency != src.Currency {
		return AmortizationPreviewResult{}, NewError(CodeCurrencyMixed, false, fmt.Sprintf("请求币种 %s 与源账币种 %s 不一致，禁止隐式换算", reqCurrency, src.Currency))
	}

	var schedule []AmortizationSlice
	var roundingRemainder int64
	roundingMode := "last_slice_remainder"

	switch method {
	case "straight_line":
		n := int64(len(periods))
		q := src.AmountMinor / n
		r := src.AmountMinor - q*n
		roundingRemainder = r
		schedule = make([]AmortizationSlice, len(periods))
		for i, p := range periods {
			amt := q
			rem := int64(0)
			if i == len(periods)-1 {
				amt = q + r
				rem = r
			}
			schedule[i] = AmortizationSlice{
				Index:          i,
				PeriodStart:    p[0],
				PeriodEnd:      p[1],
				AmountMinor:    amt,
				RemainderMinor: rem,
				Currency:       src.Currency,
				Status:         "preview",
			}
		}

	case "custom":
		if len(req.CustomSlices) > 0 {
			roundingMode = "custom_explicit"
			var sum int64
			schedule = make([]AmortizationSlice, len(req.CustomSlices))
			for i, cs := range req.CustomSlices {
				if _, err := buildMonthlyPeriods(strings.TrimSpace(cs.PeriodStart), strings.TrimSpace(cs.PeriodEnd)); err != nil {
					return AmortizationPreviewResult{}, err
				}
				if cs.AmountMinor < 0 {
					return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "自定义摊销切片金额不能为负数").WithDetail("field", "custom_slices")
				}
				c := strings.ToUpper(strings.TrimSpace(cs.Currency))
				if c != "" && c != src.Currency {
					return AmortizationPreviewResult{}, NewError(CodeCurrencyMixed, false, fmt.Sprintf("自定义切片币种 %s 与源账币种 %s 不一致", c, src.Currency))
				}
				sum, err = checkedAddInt64(sum, cs.AmountMinor)
				if err != nil {
					return AmortizationPreviewResult{}, err
				}
				schedule[i] = AmortizationSlice{
					Index:          i,
					PeriodStart:    strings.TrimSpace(cs.PeriodStart),
					PeriodEnd:      strings.TrimSpace(cs.PeriodEnd),
					AmountMinor:    cs.AmountMinor,
					RemainderMinor: cs.RemainderMinor,
					Currency:       src.Currency,
					Status:         "preview",
				}
			}
			if sum != src.AmountMinor {
				return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("自定义摊销切片总额 %d 与源账金额 %d 不守恒", sum, src.AmountMinor)).WithDetail("field", "custom_slices")
			}
		} else if len(req.CustomWeights) > 0 {
			roundingMode = "largest_remainder"
			if len(req.CustomWeights) != len(periods) {
				return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("custom_weights 长度 %d 必须等于分摊期数 %d", len(req.CustomWeights), len(periods))).WithDetail("field", "custom_weights")
			}
			totalWeight := big.NewInt(0)
			for _, w := range req.CustomWeights {
				if w <= 0 {
					return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "custom_weights 各项必须为正整数").WithDetail("field", "custom_weights")
				}
				totalWeight.Add(totalWeight, big.NewInt(w))
			}
			type remEntry struct {
				idx int
				rem *big.Int
			}
			floors := make([]int64, len(periods))
			rems := make([]remEntry, len(periods))
			var floorSum int64
			amtBig := big.NewInt(src.AmountMinor)
			for i, w := range req.CustomWeights {
				num := new(big.Int).Mul(amtBig, big.NewInt(w))
				q, r := new(big.Int).QuoRem(num, totalWeight, new(big.Int))
				if !q.IsInt64() {
					return AmortizationPreviewResult{}, NewError("YUNSHU_AMOUNT_OVERFLOW", false, "摊销中间计算溢出 int64")
				}
				floors[i] = q.Int64()
				floorSum += floors[i]
				rems[i] = remEntry{idx: i, rem: r}
			}
			leftover := src.AmountMinor - floorSum
			roundingRemainder = leftover
			sort.Slice(rems, func(i, j int) bool {
				cmp := rems[i].rem.Cmp(rems[j].rem)
				if cmp != 0 {
					return cmp > 0
				}
				return rems[i].idx < rems[j].idx
			})
			bonus := make([]int64, len(periods))
			for k := int64(0); k < leftover; k++ {
				bonus[rems[k].idx]++
			}
			schedule = make([]AmortizationSlice, len(periods))
			for i, p := range periods {
				schedule[i] = AmortizationSlice{
					Index:          i,
					PeriodStart:    p[0],
					PeriodEnd:      p[1],
					AmountMinor:    floors[i] + bonus[i],
					RemainderMinor: bonus[i],
					Currency:       src.Currency,
					Status:         "preview",
				}
			}
		} else {
			return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "method=custom 必须提供 custom_slices 或 custom_weights").WithDetail("field", "method")
		}
	}

	// Verify integer conservation invariant before returning.
	var checkSum int64
	for _, sl := range schedule {
		if checkSum, err = checkedAddInt64(checkSum, sl.AmountMinor); err != nil {
			return AmortizationPreviewResult{}, err
		}
	}
	if checkSum != src.AmountMinor {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "摊销表守恒校验失败")
	}

	refs := append([]string{src.EntryID, src.LineageID}, src.SourceRefs...)
	return AmortizationPreviewResult{
		PreviewHash:       computeAmortizationPreviewHash(src.EntryID, src.Revision, src.Currency, schedule),
		SourceEntryID:     src.EntryID,
		SourceRevision:    src.Revision,
		AccountID:         src.AccountID,
		Method:            method,
		Currency:          src.Currency,
		TotalAmountMinor:  src.AmountMinor,
		Schedule:          schedule,
		RoundingRemainder: roundingRemainder,
		RoundingMode:      roundingMode,
		SourceRefs:        refs,
		AsOf:              asOf,
	}, nil
}

// DraftApplyAmortization persists a D-level staged amortization schedule in
// preview state without mutating confirmed cash-basis ledger totals.
func (a *App) DraftApplyAmortization(ctx context.Context, req AmortizationDraftApplyRequest) (AmortizationDraftApplyResult, error) {
	if err := a.requireStore(); err != nil {
		return AmortizationDraftApplyResult{}, err
	}
	sourceID := strings.TrimSpace(req.SourceEntryID)
	if sourceID == "" {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, "source_entry_id 必填").WithDetail("field", "source_entry_id")
	}
	previewHash := strings.TrimSpace(req.PreviewHash)
	if previewHash == "" {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, "preview_hash 必填").WithDetail("field", "preview_hash")
	}
	if len(req.Schedule) == 0 {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, "schedule 不能为空").WithDetail("field", "schedule")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AmortizationDraftApplyResult{}, err
	}
	method := strings.ToLower(strings.TrimSpace(req.Method))
	if method == "" {
		method = "straight_line"
	}
	if method != "straight_line" && method != "custom" {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的摊销方式: %q", req.Method)).WithDetail("field", "method")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AmortizationDraftApplyResult{}, err
	}

	inputHash := HashSnapshot(struct {
		Action        string              `json:"action"`
		PreviewHash   string              `json:"preview_hash"`
		SourceEntryID string              `json:"source_entry_id"`
		Method        string              `json:"method"`
		Schedule      []AmortizationSlice `json:"schedule"`
		ActorType     string              `json:"actor_type"`
		ActorID       string              `json:"actor_id"`
		Entrypoint    string              `json:"entrypoint"`
	}{
		Action: ActionAmortizationDraftApply, PreviewHash: previewHash, SourceEntryID: sourceID,
		Method: method, Schedule: req.Schedule, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var out AmortizationDraftApplyResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[AmortizationDraftApplyResult](ctx, tx, ActionAmortizationDraftApply, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		src, err := loadEntrySnapshot(ctx, tx, sourceID)
		if err != nil {
			return err
		}
		if src.Status != "confirmed" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销源账必须为已确认状态（当前状态: %s）", src.Status)).WithDetail("source_entry_id", sourceID)
		}

		var sum, totalRemainder int64
		norm := make([]AmortizationSlice, len(req.Schedule))
		for i, sl := range req.Schedule {
			ps := strings.TrimSpace(sl.PeriodStart)
			pe := strings.TrimSpace(sl.PeriodEnd)
			if _, err := buildMonthlyPeriods(ps, pe); err != nil {
				return err
			}
			if sl.AmountMinor < 0 || sl.RemainderMinor < 0 {
				return NewError(CodeInvalidArgument, false, "摊销切片金额与余数不能为负数").WithDetail("field", "schedule")
			}
			cur := strings.ToUpper(strings.TrimSpace(sl.Currency))
			if cur == "" {
				cur = src.Currency
			}
			if cur != src.Currency {
				return NewError(CodeCurrencyMixed, false, fmt.Sprintf("切片币种 %s 与源账币种 %s 不一致", cur, src.Currency))
			}
			sum, err = checkedAddInt64(sum, sl.AmountMinor)
			if err != nil {
				return err
			}
			totalRemainder, err = checkedAddInt64(totalRemainder, sl.RemainderMinor)
			if err != nil {
				return err
			}
			norm[i] = AmortizationSlice{
				SliceID:        "am_" + model.NewRequestID(),
				Index:          i,
				PeriodStart:    ps,
				PeriodEnd:      pe,
				AmountMinor:    sl.AmountMinor,
				RemainderMinor: sl.RemainderMinor,
				Currency:       cur,
				Status:         "preview",
			}
		}
		if sum != src.AmountMinor {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销切片合计 %d 与源账金额 %d 不相等，拒绝建草稿", sum, src.AmountMinor)).WithDetail("field", "schedule")
		}

		expectedHash := computeAmortizationPreviewHash(src.EntryID, src.Revision, src.Currency, norm)
		if previewHash != expectedHash {
			// Check if preview_hash matched an earlier revision of the source entry.
			for rev := 1; rev < src.Revision; rev++ {
				if previewHash == computeAmortizationPreviewHash(src.EntryID, rev, src.Currency, norm) {
					return NewError(CodeRevisionConflict, false, "源账在预览后已发生版本变更，请重新运行 amortization.preview").WithDetail("source_entry_id", sourceID)
				}
			}
			return NewError(CodeRevisionConflict, false, "preview_hash 与当前源账快照或 schedule 不匹配，请重新运行 amortization.preview").WithDetail("preview_hash", previewHash)
		}

		draftID := "amdrf_" + model.NewRequestID()
		refsJSON, err := json.Marshal([]string{src.EntryID, src.LineageID, previewHash})
		if err != nil {
			return err
		}

		for _, sl := range norm {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO amortization_slices(
					slice_id, draft_id, source_entry_id, slice_index, period_start, period_end,
					amount_minor, currency, method, schedule_hash, remainder_minor, status, source_refs, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'preview', ?, ?)`,
				sl.SliceID, draftID, src.EntryID, sl.Index, sl.PeriodStart, sl.PeriodEnd,
				sl.AmountMinor, sl.Currency, method, previewHash, sl.RemainderMinor, string(refsJSON), nowStr,
			); err != nil {
				return err
			}
		}

		payloadBytes, err := json.Marshal(struct {
			PreviewHash string              `json:"preview_hash"`
			Method      string              `json:"method"`
			Schedule    []AmortizationSlice `json:"schedule"`
		}{PreviewHash: previewHash, Method: method, Schedule: norm})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAmortizationDraftApply,
			PermissionUsed:   "D",
			ResourceRefs:     []string{src.EntryID, draftID},
			EvidenceRefs:     []string{src.LineageID, previewHash},
			IdempotencyKey:   key,
			ExpectedRevision: src.Revision,
			BeforeHash:       HashSnapshot(src),
			AfterHash:        HashSnapshot(norm),
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				actor_type, actor_id, entrypoint, payload_json, preview_json,
				audit_id, applied_audit_id, created_at, updated_at
			) VALUES (?, 'amortization_apply', ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, src.EntryID, src.Revision, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(payloadBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = AmortizationDraftApplyResult{
			DraftID:           draftID,
			SourceEntryID:     src.EntryID,
			SourceRevision:    src.Revision,
			PreviewHash:       previewHash,
			Method:            method,
			RoundingRemainder: totalRemainder,
			CreatedSlices:     norm,
			AuditID:           auditEntry.AuditID,
			AfterHash:         auditEntry.AfterHash,
			EventHash:         auditEntry.EventHash,
			OccurredAt:        nowStr,
			IdempotentReplay:  false,
		}
		return saveIdempotency(ctx, tx, ActionAmortizationDraftApply, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return AmortizationDraftApplyResult{}, MapError(err)
	}
	return out, nil
}

// --- C-level: yunshu.amortization.confirm_apply ---

type amortizationStoredPayload struct {
	PreviewHash string              `json:"preview_hash"`
	Method      string              `json:"method"`
	Schedule    []AmortizationSlice `json:"schedule"`
}

// ConfirmAmortizationApplyRequest confirms a staged amortization draft using a
// single-use confirmation_token and expected_revision (matching source_entry.revision).
type ConfirmAmortizationApplyRequest struct {
	DraftID           string `json:"draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmAmortizationApplyResult is returned by ConfirmAmortizationApply.
type ConfirmAmortizationApplyResult struct {
	DraftID        string              `json:"draft_id"`
	SourceEntryID  string              `json:"source_entry_id"`
	SourceRevision int                 `json:"source_revision"`
	PreviewHash    string              `json:"preview_hash"`
	Method         string              `json:"method"`
	AppliedSlices  []AmortizationSlice `json:"applied_slices"`
	TokenID        string              `json:"token_id"`
	ConfirmedBy    string              `json:"confirmed_by"`
	AuditID        string              `json:"audit_id"`
	BeforeHash     string              `json:"before_hash"`
	AfterHash      string              `json:"after_hash"`
	PrevEventHash  string              `json:"prev_event_hash,omitempty"`
	EventHash      string              `json:"event_hash"`
	ChangeID       string              `json:"change_id"`
	ChangeSeq      int64               `json:"change_seq"`
	OccurredAt     string              `json:"occurred_at"`
}

// ConfirmAmortizationApply transitions staged amortization_slices from preview to
// applied in one transaction while verifying and burning a single-use human
// confirmation_token. It NEVER mutates or deletes confirmed ledger_entries.
func (a *App) ConfirmAmortizationApply(ctx context.Context, req ConfirmAmortizationApplyRequest) (ConfirmAmortizationApplyResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmAmortizationApplyResult{}, err
	}
	draftID := strings.TrimSpace(req.DraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmAmortizationApplyResult{}, requireConfirmationError(ActionConfirmAmortizationApply, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmAmortizationApplyResult{}, NewError(CodeInvalidArgument, false, "draft_id 必填").WithDetail("field", "draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmAmortizationApplyResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmAmortizationApplyResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmAmortizationApplyResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmAmortizationApply, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		draft, err := loadWorkflowDraftTx(ctx, tx, draftID, "amortization_apply")
		if err != nil {
			return err
		}
		if draft.State != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("摊销草稿 %s 当前状态为 %s，无法确认", draftID, draft.State)).WithDetail("draft_id", draftID)
		}

		src, err := loadEntrySnapshot(ctx, tx, draft.TargetID)
		if err != nil {
			return err
		}
		if src.Revision != draft.BaseRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("摊销源账 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, src.Revision)).
				WithDetail("source_entry_id", draft.TargetID)
		}
		if src.Status != "confirmed" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销源账必须为已确认状态（当前状态: %s）", src.Status)).WithDetail("source_entry_id", src.EntryID)
		}

		summaryHash := HashSnapshot(struct {
			DraftID     string        `json:"draft_id"`
			TargetID    string        `json:"target_id"`
			PayloadJSON string        `json:"payload_json"`
			SourceEntry EntrySnapshot `json:"source_entry"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, SourceEntry: src})

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmAmortizationApply, draftID, req.ExpectedRevision, src.Revision, summaryHash, now)
		if err != nil {
			return err
		}

		var payload amortizationStoredPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return err
		}
		if len(payload.Schedule) == 0 {
			return NewError(CodeInvalidArgument, false, "摊销草稿缺少切片数据").WithDetail("draft_id", draftID)
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE amortization_slices
			SET status = 'applied'
			WHERE draft_id = ? AND status = 'preview'`,
			draftID,
		)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("摊销草稿 %s 无待应用切片，请重新生成草稿", draftID)).WithDetail("draft_id", draftID)
		}

		rows, err := tx.QueryContext(ctx, `
			SELECT slice_id, slice_index, period_start, period_end, amount_minor, remainder_minor, currency, status
			FROM amortization_slices
			WHERE draft_id = ?
			ORDER BY slice_index ASC`, draftID)
		if err != nil {
			return err
		}
		defer rows.Close()
		appliedSlices := make([]AmortizationSlice, 0, len(payload.Schedule))
		var sum int64
		for rows.Next() {
			var sl AmortizationSlice
			if err := rows.Scan(&sl.SliceID, &sl.Index, &sl.PeriodStart, &sl.PeriodEnd, &sl.AmountMinor, &sl.RemainderMinor, &sl.Currency, &sl.Status); err != nil {
				return err
			}
			sum, err = checkedAddInt64(sum, sl.AmountMinor)
			if err != nil {
				return err
			}
			appliedSlices = append(appliedSlices, sl)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if sum != src.AmountMinor {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销切片合计 %d 与源账金额 %d 不守恒", sum, src.AmountMinor)).WithDetail("draft_id", draftID)
		}

		auditKey := "confirm:" + tok.TokenID
		beforeHash := HashSnapshot(payload.Schedule)
		afterHash := HashSnapshot(appliedSlices)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAmortizationConfirmApply,
			PermissionUsed:   "C",
			ResourceRefs:     []string{src.EntryID, draftID},
			EvidenceRefs:     []string{draft.AuditID, tok.TokenID, payload.PreviewHash},
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		changePayload := struct {
			DraftID       string              `json:"draft_id"`
			SourceEntryID string              `json:"source_entry_id"`
			PreviewHash   string              `json:"preview_hash"`
			Method        string              `json:"method"`
			AppliedSlices []AmortizationSlice `json:"applied_slices"`
			Reason        string              `json:"reason,omitempty"`
			TokenID       string              `json:"token_id"`
			ConfirmedBy   string              `json:"confirmed_by"`
		}{
			DraftID:       draftID,
			SourceEntryID: src.EntryID,
			PreviewHash:   payload.PreviewHash,
			Method:        payload.Method,
			AppliedSlices: appliedSlices,
			Reason:        reason,
			TokenID:       tok.TokenID,
			ConfirmedBy:   tok.IssuedBy,
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "amortization_draft", draftID, "confirm", 1, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE app_workflow_drafts
			SET state = 'applied', applied_audit_id = ?, updated_at = ?
			WHERE draft_id = ? AND state = 'pending'`,
			auditEntry.AuditID, nowStr, draftID,
		); err != nil {
			return err
		}

		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmAmortizationApplyResult{
			DraftID:        draftID,
			SourceEntryID:  src.EntryID,
			SourceRevision: src.Revision,
			PreviewHash:    payload.PreviewHash,
			Method:         payload.Method,
			AppliedSlices:  appliedSlices,
			TokenID:        tok.TokenID,
			ConfirmedBy:    tok.IssuedBy,
			AuditID:        auditEntry.AuditID,
			BeforeHash:     beforeHash,
			AfterHash:      afterHash,
			PrevEventHash:  auditEntry.PrevEventHash,
			EventHash:      auditEntry.EventHash,
			ChangeID:       changeID,
			ChangeSeq:      changeSeq,
			OccurredAt:     nowStr,
		}
		return nil
	})
	if err != nil {
		return ConfirmAmortizationApplyResult{}, MapError(err)
	}
	return out, nil
}
