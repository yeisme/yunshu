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

func demoCashflowSource(asOf time.Time) planning.CashflowSource {
	sh := asOf.In(model.Shanghai)
	today := time.Date(sh.Year(), sh.Month(), sh.Day(), 0, 0, 0, 0, model.Shanghai)
	price1 := int64(3800)
	price2 := int64(9800)
	return planning.CashflowSource{
		DataScope: "cashflow; dataset=demo",
		Anchors: []planning.BalanceAnchor{
			{
				SnapshotID:        "abs_demo_checking",
				AccountID:         "acct_cmb",
				AsOf:              sh.Format(time.RFC3339),
				BalanceMinor:      1485000,
				Currency:          "CNY",
				SourceRef:         "demo:checking",
				StaleAfterSeconds: 7 * 86400,
			},
		},
		Recurring: []planning.RecurringCashflow{
			{
				RecurringID: "rcf_demo_rent",
				Kind:        "expense",
				Label:       "房租",
				AmountMinor: 420000,
				Currency:    "CNY",
				Cadence:     "monthly",
				AnchorDate:  today.AddDate(0, 0, 5).Format(time.DateOnly),
				Status:      "active",
			},
			{
				RecurringID: "rcf_demo_salary",
				Kind:        "income",
				Label:       "工资",
				AmountMinor: 1850000,
				Currency:    "CNY",
				Cadence:     "monthly",
				AnchorDate:  today.AddDate(0, 0, 11).Format(time.DateOnly),
				Status:      "active",
			},
			{
				RecurringID: "rcf_demo_groceries",
				Kind:        "expense",
				Label:       "日常通勤餐饮预留",
				AmountMinor: 85000,
				Currency:    "CNY",
				Cadence:     "biweekly",
				AnchorDate:  today.AddDate(0, 0, 2).Format(time.DateOnly),
				Status:      "active",
			},
		},
		Subscriptions: []planning.CashflowSubscription{
			{
				SubscriptionID:  "sub_demo_icloud",
				MerchantName:    "iCloud+",
				PriceMinor:      &price1,
				Currency:        "CNY",
				BillingPeriod:   "monthly",
				NextRenewalAt:   today.AddDate(0, 0, 7).Format(time.DateOnly) + "T00:00:00+08:00",
				LifecycleStatus: "active",
			},
			{
				SubscriptionID:  "sub_demo_copilot",
				MerchantName:    "效率工具年费分摊",
				PriceMinor:      &price2,
				Currency:        "CNY",
				BillingPeriod:   "monthly",
				NextRenewalAt:   today.AddDate(0, 0, 15).Format(time.DateOnly) + "T00:00:00+08:00",
				LifecycleStatus: "active",
			},
		},
	}
}

// ForecastCashflow computes Safe-to-Spend and the 30/90-day cashflow trajectory
// cleanly for either the demo dataset or persisted real SQLite facts.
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
	if s.rt.Dataset() == DatasetDemo {
		return planning.Forecast(demoCashflowSource(asOf), q)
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
