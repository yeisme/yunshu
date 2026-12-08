package desktop

import (
	"context"
	"database/sql"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

// ForecastCashflow computes Safe-to-Spend and the 30/90-day cashflow trajectory
// from persisted SQLite facts.
func (s *Service) ForecastCashflow(horizonDays int) model.Envelope[planning.CashflowResult] {
	asOf := s.now().In(model.Shanghai)
	if horizonDays <= 0 {
		horizonDays = 30
	}
	q := planning.CashflowQuery{
		AsOf:        asOf.Format(time.RFC3339Nano),
		HorizonDays: horizonDays,
		Currency:    "CNY",
	}

	st, err := s.rt.Store()
	if err != nil {
		return ledger.ReadError[planning.CashflowResult](asOf, "cashflow; dataset=real", planning.CashflowFormula, err)
	}
	if st == nil {
		return ledger.ReadError[planning.CashflowResult](asOf, "cashflow; dataset=real", planning.CashflowFormula, errStoreNotReady())
	}

	var src planning.CashflowSource
	src.DataScope = "cashflow; dataset=real"
	err = st.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		anchors, err := store.LatestBalanceSnapshotsTx(context.Background(), tx, asOf.UnixMilli())
		if err != nil {
			return err
		}
		for _, a := range anchors {
			src.Anchors = append(src.Anchors, planning.BalanceAnchor{
				SnapshotID:        a.SnapshotID,
				AccountID:         a.AccountID,
				AsOf:              a.AsOf,
				BalanceMinor:      a.BalanceMinor,
				Currency:          a.Currency,
				SourceRef:         a.SourceRef,
				StaleAfterSeconds: a.StaleAfterSeconds,
			})
		}

		recs, err := store.ListActiveRecurringCashflowsTx(context.Background(), tx)
		if err != nil {
			return err
		}
		for _, r := range recs {
			endDate := ""
			if r.EndDate != nil {
				endDate = *r.EndDate
			}
			srcRef := ""
			if r.SourceRef != nil {
				srcRef = *r.SourceRef
			}
			src.Recurring = append(src.Recurring, planning.RecurringCashflow{
				RecurringID: r.RecurringID,
				Kind:        r.Kind,
				Label:       r.Label,
				AmountMinor: r.AmountMinor,
				Currency:    r.Currency,
				Cadence:     r.Cadence,
				AnchorDate:  r.AnchorDate,
				EndDate:     endDate,
				Status:      r.Status,
				SourceRef:   srcRef,
			})
		}

		subs, err := store.ListCashflowSubscriptionsTx(context.Background(), tx)
		if err != nil {
			return err
		}
		for _, sub := range subs {
			nextRenewal := ""
			if sub.NextRenewalAt != nil {
				nextRenewal = *sub.NextRenewalAt
			}
			src.Subscriptions = append(src.Subscriptions, planning.CashflowSubscription{
				SubscriptionID:  sub.SubscriptionID,
				MerchantName:    sub.MerchantName,
				PriceMinor:      sub.PriceMinor,
				Currency:        sub.Currency,
				BillingPeriod:   sub.BillingPeriod,
				NextRenewalAt:   nextRenewal,
				LifecycleStatus: sub.LifecycleStatus,
			})
		}
		return nil
	})
	if err != nil {
		return ledger.ReadError[planning.CashflowResult](asOf, src.DataScope, planning.CashflowFormula, err)
	}
	return planning.Forecast(src, q)
}
