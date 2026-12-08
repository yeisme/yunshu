package app_test

import (
	"context"
	"testing"
	"yunshu/internal/app"
)

func TestSubscriptionBookCharge(t *testing.T) {
	for _, tc := range []struct {
		period, next string
		price        *int64
	}{{"monthly", "2027-02-28", int64p(850)}, {"yearly", "2028-01-31", nil}} {
		t.Run(tc.period, func(t *testing.T) {
			ctx := context.Background()
			a, s := openTestApp(t)
			acct := unified(t, a, "wallet", "cash_account", "CNY", int64p(1000))
			sub, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{IdempotencyKey: "sub", MerchantName: "Music", AccountID: &acct.AccountID, PriceMinor: tc.price, BillingPeriod: tc.period, NextRenewalAt: strp("2027-01-31")})
			if err != nil {
				t.Fatal(err)
			}
			req := app.SubscriptionBookChargeRequest{SubscriptionID: sub.SubscriptionID, IdempotencyKey: "charge", BusinessDate: "2027-01-30", AccountID: acct.AccountID, BillingCycleKey: "2027-01", CategoryID: strp("cat_food")}
			if tc.price == nil {
				if _, err := a.BookSubscriptionCharge(ctx, req); app.ErrorCode(err) != app.CodeInvalidArgument {
					t.Fatal(err)
				}
				req.AmountMinor = int64p(850)
			}
			got, err := a.BookSubscriptionCharge(ctx, req)
			if err != nil {
				t.Fatal(err)
			}
			if got.NextBillingDate == nil || *got.NextBillingDate != tc.next || got.Link.EntryID != got.Entry.EntryID || got.Entry.Status != "confirmed" {
				t.Fatal(got)
			}
			replay, err := a.BookSubscriptionCharge(ctx, req)
			if err != nil || !replay.IdempotentReplay || replay.Link != got.Link {
				t.Fatal(replay, err)
			}
			req.IdempotencyKey = "repeat"
			if _, err := a.BookSubscriptionCharge(ctx, req); app.ErrorCode(err) != app.CodeDuplicate {
				t.Fatal(err)
			}
			links, err := a.ListSubscriptionChargeLinks(ctx, sub.SubscriptionID)
			if err != nil || len(links) != 1 || links[0] != got.Link {
				t.Fatal(links, err)
			}
			checkMinor(t, balance(t, a, acct.AccountID, req.BusinessDate).ComputedBalanceMinor, 150)
			if n := countQuery(t, s, "SELECT count(*) FROM ledger_entries"); n != 1 {
				t.Fatal(n)
			}
		})
	}
}
