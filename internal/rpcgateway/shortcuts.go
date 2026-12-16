package rpcgateway

import (
	"context"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

// NewQuickCaptureStructuredHandler wires v2 structured quick capture to the ledger.
func NewQuickCaptureStructuredHandler(st *store.Store, clock func() time.Time) (synchub.QuickCaptureStructuredFunc, error) {
	if st == nil {
		return nil, fmt.Errorf("%w: store is required", synchub.ErrInvalidArgument)
	}
	return NewDynamicQuickCaptureStructuredHandler(func() (*store.Store, error) {
		return st, nil
	}, clock)
}

// NewDynamicQuickCaptureStructuredHandler resolves the active *store.Store per request so
// profile switches or backup restores never hit a closed/stale SQLite handle.
func NewDynamicQuickCaptureStructuredHandler(getStore func() (*store.Store, error), clock func() time.Time) (synchub.QuickCaptureStructuredFunc, error) {
	if getStore == nil {
		return nil, fmt.Errorf("%w: store provider is required", synchub.ErrInvalidArgument)
	}
	if clock == nil {
		return nil, synchub.ErrClockRequired
	}
	return func(ctx context.Context, req synchub.QuickCaptureV2Request, caller synchub.CallerIdentity) (synchub.QuickCaptureV2Response, error) {
		st, err := getStore()
		if err != nil || st == nil {
			return synchub.QuickCaptureV2Response{}, fmt.Errorf("%w: ledger is not attached", synchub.ErrNotFound)
		}
		a := app.New(st, app.WithClock(clock), app.WithConfig(app.Config{DefaultCurrency: "CNY", DefaultEntrypoint: "native", DefaultActorType: "user", DefaultActorID: "shortcuts"}))
		cat, merchant, note, account := optionalString(req.CategoryID), optionalString(req.MerchantName), optionalString(req.Note), optionalString(req.AccountID)
		wr := app.WriteRequest{IdempotencyKey: req.IdempotencyKey, ActorType: "user", ActorID: "shortcuts", Entrypoint: "native", OccurredAt: req.OccurredAt, AmountMinor: valueInt64(req.AmountMinor), Currency: req.Currency, Direction: req.Direction, CategoryID: cat, AccountID: valueString(account), MerchantName: merchant, Note: note, Reason: "shortcuts_quick_capture_v2"}
		if caller.Kind == "automation" {
			wr.ActorID = "automation:" + caller.TokenID
		}
		if req.Confirm {
			res, err := a.RecordAndConfirmEntry(ctx, wr)
			if err != nil {
				return synchub.QuickCaptureV2Response{}, mapAppError(err)
			}
			return synchub.QuickCaptureV2Response{ShortcutsQuickCaptureResponse: synchub.ShortcutsQuickCaptureResponse{EntryID: res.EntryID, AmountMinor: res.Entry.AmountMinor, Currency: res.Entry.Currency, Direction: res.Entry.Direction, Status: res.Status, BusinessDate: res.Entry.BusinessDate, MerchantName: req.MerchantName}, Confirmed: true, Revision: res.Revision, AuditIDs: []string{res.Record.AuditID, res.Confirm.AuditID}, IdempotentReplay: res.IdempotentReplay}, nil
		}
		wr.Status = "pending"
		wr.PendingReason = "missing_evidence"
		res, err := a.RecordEntry(ctx, wr)
		if err != nil {
			return synchub.QuickCaptureV2Response{}, mapAppError(err)
		}
		auditIDs := []string{}
		if res.AuditID != "" {
			auditIDs = append(auditIDs, res.AuditID)
		}
		return synchub.QuickCaptureV2Response{ShortcutsQuickCaptureResponse: synchub.ShortcutsQuickCaptureResponse{EntryID: res.EntryID, AmountMinor: res.Entry.AmountMinor, Currency: res.Entry.Currency, Direction: res.Entry.Direction, Status: res.Status, BusinessDate: res.Entry.BusinessDate, MerchantName: req.MerchantName}, Confirmed: false, Revision: res.Revision, AuditIDs: auditIDs, IdempotentReplay: res.IdempotentReplay}, nil
	}, nil
}

func optionalString(v string) *string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	x := strings.TrimSpace(v)
	return &x
}
func valueInt64(v *int64) int64 {
	if v == nil {
		return 0
	}
	return *v
}
func valueString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// NewShortcutsQuickCaptureHandler wires POST /v1/shortcuts/quick-capture to Importer.ParseQuickCapture + App.RecordEntry.
func NewShortcutsQuickCaptureHandler(st *store.Store, clock func() time.Time) (synchub.ShortcutsQuickCaptureFunc, error) {
	if st == nil {
		return nil, fmt.Errorf("%w: store is required", synchub.ErrInvalidArgument)
	}
	if clock == nil {
		return nil, synchub.ErrClockRequired
	}
	imp := importsvc.NewImporter(st)
	a := app.New(st,
		app.WithClock(clock),
		app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "import",
			DefaultActorType:  "user",
			DefaultActorID:    "ios-shortcuts",
		}),
	)

	return func(ctx context.Context, text, idempotencyKey string) (synchub.ShortcutsQuickCaptureResponse, error) {
		now := clock().In(model.Shanghai)
		draft, err := imp.ParseQuickCapture(text, now.Format(time.RFC3339))
		if err != nil {
			return synchub.ShortcutsQuickCaptureResponse{}, mapAppError(err)
		}

		var merchantPtr *string
		if draft.MerchantName != nil && strings.TrimSpace(*draft.MerchantName) != "" {
			m := strings.TrimSpace(*draft.MerchantName)
			merchantPtr = &m
		}
		var catPtr *string
		if draft.CategoryID != nil && strings.TrimSpace(*draft.CategoryID) != "" {
			c := strings.TrimSpace(*draft.CategoryID)
			catPtr = &c
		}
		var notePtr *string
		if strings.TrimSpace(draft.Note) != "" {
			n := strings.TrimSpace(draft.Note)
			notePtr = &n
		}

		res, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: idempotencyKey,
			ActorType:      "user",
			ActorID:        "ios-shortcuts",
			Entrypoint:     "import",
			OccurredAt:     draft.OccurredAt,
			AmountMinor:    draft.AmountMinor,
			Currency:       draft.Currency,
			Direction:      draft.Direction,
			CategoryID:     catPtr,
			MerchantName:   merchantPtr,
			Note:           notePtr,
			Status:         "pending",
			PendingReason:  "missing_evidence",
			Reason:         "ios_shortcuts_quick_capture",
		})
		if err != nil {
			return synchub.ShortcutsQuickCaptureResponse{}, mapAppError(err)
		}

		merchantOut := ""
		if res.Entry.MerchantName != nil {
			merchantOut = *res.Entry.MerchantName
		} else if merchantPtr != nil {
			merchantOut = *merchantPtr
		}
		return synchub.ShortcutsQuickCaptureResponse{
			EntryID:      res.EntryID,
			BusinessDate: res.Entry.BusinessDate,
			AmountMinor:  res.Entry.AmountMinor,
			Currency:     res.Entry.Currency,
			Direction:    res.Entry.Direction,
			MerchantName: merchantOut,
			Status:       res.Status,
		}, nil
	}, nil
}

func mapAppError(err error) error {
	switch app.ErrorCode(err) {
	case app.CodeInvalidArgument, app.CodeInvalidRange:
		return fmt.Errorf("%w: %s", synchub.ErrInvalidArgument, err.Error())
	case app.CodeDuplicate, app.CodeIdempotencyConflict, app.CodeIdempotencyInProgress, app.CodeRevisionConflict:
		return fmt.Errorf("%w: %s", synchub.ErrConflict, err.Error())
	case app.CodeNotFound:
		return fmt.Errorf("%w: %s", synchub.ErrNotFound, err.Error())
	default:
		return err
	}
}
