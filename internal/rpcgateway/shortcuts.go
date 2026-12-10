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
