package app

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/model"
)

// SubscriptionQuery filters subscriptions for read adapters (spec/agent-api.md §3).
type SubscriptionQuery struct {
	Status       string `json:"status,omitempty"`
	RenewsBefore string `json:"renews_before,omitempty"`
	Merchant     string `json:"merchant,omitempty"`
	Cursor       string `json:"cursor,omitempty"`
	PageSize     int    `json:"page_size,omitempty"`
}

// SubscriptionQueryResult is returned by App.ListSubscriptions.
type SubscriptionQueryResult struct {
	Items      []model.Subscription `json:"items"`
	Total      int                  `json:"total"`
	NextCursor *string              `json:"next_cursor"`
	Coverage   model.Coverage       `json:"coverage"`
	AsOf       time.Time            `json:"-"`
}

func validSubscriptionStatus(s string) bool {
	switch s {
	case "", "all", "trial", "active", "cancelled_pending_end", "suspected_stopped", "ended":
		return true
	default:
		return false
	}
}

// ListSubscriptions queries persisted subscriptions with exact instant renewal
// filtering, nullable unknown prices (nil != 0), and keyset cursor pagination.
func (a *App) QuerySubscriptions(ctx context.Context, q SubscriptionQuery) (SubscriptionQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	status := strings.ToLower(strings.TrimSpace(q.Status))
	if !validSubscriptionStatus(status) {
		return SubscriptionQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的订阅状态: %q（可选 all|trial|active|cancelled_pending_end|suspected_stopped|ended）", q.Status)).WithDetail("field", "status")
	}

	renewsBefore, hasRenewsBefore, err := parseRangeBoundary("renews_before", q.RenewsBefore, true)
	if err != nil {
		return SubscriptionQueryResult{}, err
	}

	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return SubscriptionQueryResult{}, err
	}

	var cur *subCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[subCursor]("scur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.SubID == "" {
			return SubscriptionQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	merchantFilter := strings.ToLower(strings.TrimSpace(q.Merchant))
	out := SubscriptionQueryResult{Items: []model.Subscription{}, Coverage: model.EmptyCoverage(), AsOf: asOf}

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		out.Coverage = computeCoverage(sources, earliestCoverageStart(sources, asOf), dayStartShanghai(asOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT subscription_id, account_id, source_id, merchant_name, plan_name,
			       price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
			FROM subscriptions`)
		if err != nil {
			return err
		}
		defer rows.Close()

		type sortableSub struct {
			sub     model.Subscription
			sortKey string
		}
		var filtered []sortableSub
		for rows.Next() {
			var sub model.Subscription
			var acctID, planName, nextRenewal sql.NullString
			var priceMinor sql.NullInt64
			if err := rows.Scan(
				&sub.SubscriptionID, &acctID, &sub.SourceID, &sub.MerchantName, &planName,
				&priceMinor, &sub.Currency, &sub.BillingPeriod, &nextRenewal, &sub.LifecycleStatus, &sub.Revision,
			); err != nil {
				return err
			}
			if acctID.Valid {
				v := acctID.String
				sub.AccountID = &v
			}
			if planName.Valid {
				v := planName.String
				sub.PlanName = &v
			}
			if priceMinor.Valid {
				v := priceMinor.Int64
				sub.PriceMinor = &v
			}
			if nextRenewal.Valid {
				v := nextRenewal.String
				sub.NextRenewalAt = &v
			}

			if status != "" && status != "all" && sub.LifecycleStatus != status {
				continue
			}
			if merchantFilter != "" {
				mHit := strings.Contains(strings.ToLower(sub.MerchantName), merchantFilter)
				pHit := sub.PlanName != nil && strings.Contains(strings.ToLower(*sub.PlanName), merchantFilter)
				if !mHit && !pHit {
					continue
				}
			}

			sortKey := "9999-12-31T23:59:59Z"
			if sub.NextRenewalAt != nil {
				rt, ok, err := parseRangeBoundary("next_renewal_at", *sub.NextRenewalAt, false)
				if err == nil && ok {
					if hasRenewsBefore && rt.After(renewsBefore) {
						continue
					}
					sortKey = rt.UTC().Format(time.RFC3339Nano)
				} else if hasRenewsBefore {
					continue
				}
			} else if hasRenewsBefore {
				continue
			}

			filtered = append(filtered, sortableSub{sub: sub, sortKey: sortKey})
		}
		if err := rows.Err(); err != nil {
			return err
		}

		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].sortKey != filtered[j].sortKey {
				return filtered[i].sortKey < filtered[j].sortKey
			}
			return filtered[i].sub.SubscriptionID < filtered[j].sub.SubscriptionID
		})

		out.Total = len(filtered)
		for _, item := range filtered {
			if cur != nil {
				if item.sortKey < cur.SortKey || (item.sortKey == cur.SortKey && item.sub.SubscriptionID <= cur.SubID) {
					continue
				}
			}
			if len(out.Items) == pageSize {
				last := out.Items[len(out.Items)-1]
				lastKey := "9999-12-31T23:59:59Z"
				if last.NextRenewalAt != nil {
					if rt, ok, err := parseRangeBoundary("next_renewal_at", *last.NextRenewalAt, false); err == nil && ok {
						lastKey = rt.UTC().Format(time.RFC3339Nano)
					}
				}
				next := encodeCursor("scur_", subCursor{SortKey: lastKey, SubID: last.SubscriptionID})
				out.NextCursor = &next
				break
			}
			out.Items = append(out.Items, item.sub)
		}
		return nil
	})
	if err != nil {
		return SubscriptionQueryResult{}, MapError(err)
	}
	return out, nil
}
