package app

import (
	"context"
	"database/sql"
	"strings"
	"time"
	"yunshu/internal/model"
)

type SubscriptionBookChargeRequest struct {
	IdempotencyKey   string  `json:"idempotency_key"`
	SubscriptionID   string  `json:"subscription_id"`
	BillingCycleKey  string  `json:"billing_cycle_key"`
	AccountID        string  `json:"account_id"`
	CategoryID       *string `json:"category_id,omitempty"`
	AmountMinor      *int64  `json:"amount_minor,omitempty"`
	BusinessDate     string  `json:"business_date"`
	Note             *string `json:"note,omitempty"`
	ExpectedRevision int     `json:"expected_revision,omitempty"`
}
type SubscriptionChargeLink struct {
	LinkID            string `json:"link_id"`
	SubscriptionID    string `json:"subscription_id"`
	BillingCycleKey   string `json:"billing_cycle_key"`
	EntryID           string `json:"entry_id"`
	BookedAmountMinor int64  `json:"booked_amount_minor"`
	Currency          string `json:"currency"`
	BookedAt          string `json:"booked_at"`
}
type SubscriptionBookChargeResult struct {
	MutationReceipt
	Entry           EntrySnapshot          `json:"entry"`
	Link            SubscriptionChargeLink `json:"link"`
	Subscription    SubscriptionSnapshot   `json:"subscription"`
	NextBillingDate *string                `json:"next_billing_date"`
}

// Clamp to the last valid day in the target month (January 31 -> February 28).
func shiftBillingMonth(t time.Time, months int) time.Time {
	last := time.Date(t.Year(), t.Month()+time.Month(months)+1, 0, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), t.Location())
	return last.AddDate(0, 0, min(t.Day(), last.Day())-last.Day())
}
func nextSubscriptionBilling(s SubscriptionSnapshot, date string) (*string, error) {
	t, _, err := parseOccurredAt(date, time.Time{})
	if err != nil {
		return nil, err
	}
	if s.NextRenewalAt != nil {
		t, _, err = parseOccurredAt(*s.NextRenewalAt, time.Time{})
		if err != nil {
			return nil, err
		}
	}
	t = t.In(model.Shanghai)
	switch s.BillingPeriod {
	case "weekly":
		t = t.AddDate(0, 0, 7)
	case "monthly", "quarterly", "half_yearly", "yearly":
		months := map[string]int{"monthly": 1, "quarterly": 3, "half_yearly": 6, "yearly": 12}
		t = shiftBillingMonth(t, months[s.BillingPeriod])
	case "irregular", "unknown":
		return nil, nil
	default:
		return nil, invalidField("billing_period")
	}
	stamp := t.Format(time.RFC3339Nano)
	return &stamp, nil
}
func (a *App) BookSubscriptionCharge(ctx context.Context, r SubscriptionBookChargeRequest) (SubscriptionBookChargeResult, error) {
	return runAccountMutation(ctx, a, "subscription.book_charge", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *SubscriptionBookChargeResult) error {
		if strings.TrimSpace(r.BillingCycleKey) == "" || strings.TrimSpace(r.BillingCycleKey) != r.BillingCycleKey {
			return invalidField("billing_cycle_key")
		}
		if _, err := validateDateOnly("business_date", r.BusinessDate); err != nil {
			return err
		}
		before, err := loadSubscriptionSnapshot(ctx, m.tx, r.SubscriptionID)
		if err != nil {
			return err
		}
		var exists bool
		if err := m.tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM subscription_charge_links WHERE subscription_id=? AND billing_cycle_key=?)`, r.SubscriptionID, r.BillingCycleKey).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return NewError(CodeDuplicate, false, "此订阅账期已经入账").WithDetail("billing_cycle_key", r.BillingCycleKey)
		}
		if r.ExpectedRevision != 0 && r.ExpectedRevision != before.Revision {
			return NewError(CodeRevisionConflict, false, "订阅版本已变更")
		}
		if before.LifecycleStatus == "ended" {
			return invalidField("lifecycle_status")
		}
		amount := r.AmountMinor
		if amount == nil {
			amount = before.PriceMinor
		}
		if amount == nil || *amount <= 0 {
			return invalidField("amount_minor")
		}
		if r.CategoryID != nil {
			var valid bool
			if err := m.tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id=? AND kind='expense' AND status='active')`, r.CategoryID).Scan(&valid); err != nil {
				return err
			}
			if !valid {
				return invalidField("category_id")
			}
		}
		next, err := nextSubscriptionBilling(before, r.BusinessDate)
		if err != nil {
			return err
		}
		out.Entry, err = m.post(ctx, confirmedPosting{AccountID: r.AccountID, Date: r.BusinessDate, AmountMinor: *amount, Currency: before.Currency, Direction: "expense", Category: r.CategoryID, Merchant: &before.MerchantName, Note: r.Note})
		if err != nil {
			return err
		}
		link := SubscriptionChargeLink{"scl_" + model.NewRequestID(), r.SubscriptionID, r.BillingCycleKey, out.Entry.EntryID, *amount, before.Currency, m.now}
		_, err = m.tx.ExecContext(ctx, `INSERT INTO subscription_charge_links(link_id,subscription_id,billing_cycle_key,entry_id,booked_amount_minor,currency,booked_at) VALUES(?,?,?,?,?,?,?)`, link.LinkID, link.SubscriptionID, link.BillingCycleKey, link.EntryID, link.BookedAmountMinor, link.Currency, link.BookedAt)
		if err != nil {
			return err
		}
		_, err = m.tx.ExecContext(ctx, `UPDATE subscriptions SET next_renewal_at=?,revision=revision+1 WHERE subscription_id=?`, next, r.SubscriptionID)
		if err != nil {
			return err
		}
		out.Link = link
		out.Subscription = before
		out.Subscription.NextRenewalAt = next
		out.Subscription.Revision++
		out.Subscription.UpdatedAt = &m.now
		if next != nil {
			date := (*next)[:10]
			out.NextBillingDate = &date
		}
		out.MutationReceipt, err = m.change(ctx, "subscription", r.SubscriptionID, "update", out.Subscription.Revision, before, out.Subscription)
		if err != nil {
			return err
		}
		_, _, err = appendChangelog(ctx, m.tx, "subscription_charge_link", link.LinkID, "create", 1, link, out.AuditID, m.key, m.actor, m.now)
		return err
	})
}
func (a *App) ListSubscriptionChargeLinks(ctx context.Context, id string) ([]SubscriptionChargeLink, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	out := []SubscriptionChargeLink{}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT link_id,subscription_id,billing_cycle_key,entry_id,booked_amount_minor,currency,booked_at FROM subscription_charge_links WHERE subscription_id=? ORDER BY booked_at DESC,rowid DESC`, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var l SubscriptionChargeLink
			if err := rows.Scan(&l.LinkID, &l.SubscriptionID, &l.BillingCycleKey, &l.EntryID, &l.BookedAmountMinor, &l.Currency, &l.BookedAt); err != nil {
				return err
			}
			out = append(out, l)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, MapError(err)
	}
	return out, nil
}
