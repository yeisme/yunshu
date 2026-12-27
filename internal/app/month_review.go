package app

import (
	"context"
	"time"

	"yunshu/internal/model"
)

// MonthReview groups the current ledger by business date. Earlier months end
// at the last Shanghai instant of the month, including the FX snapshot cutoff.
func (a *App) MonthReview(ctx context.Context, month string) (model.MonthReview, error) {
	if err := a.requireStore(); err != nil {
		return model.MonthReview{}, err
	}
	now := a.now().In(model.Shanghai)
	m, start, _, err := resolveMonthBounds(month, now)
	if err != nil {
		return model.MonthReview{}, err
	}
	if m > now.Format("2006-01") || m < "1900-01" {
		return model.MonthReview{}, NewError(CodeInvalidArgument, false, "请选择账本截止月或更早的月份").WithDetail("field", "month")
	}
	if err := ctx.Err(); err != nil {
		return model.MonthReview{}, err
	}
	at := now
	if m < now.Format("2006-01") {
		first, err := time.ParseInLocation(time.DateOnly, start, model.Shanghai)
		if err != nil {
			return model.MonthReview{}, err
		}
		at = first.AddDate(0, 1, 0).Add(-time.Nanosecond)
	}
	ds, err := a.store.Dataset(at)
	if err != nil {
		return model.MonthReview{}, MapError(err)
	}
	return ds.MonthReview(), nil
}
