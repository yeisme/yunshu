package app

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

type ledgerCursor struct {
	EpochMS int64  `json:"e"`
	EntryID string `json:"i"`
}

type subCursor struct {
	SortKey string `json:"k"`
	SubID   string `json:"i"`
}

type auditCursor struct {
	RowID int64 `json:"r"`
}

func encodeCursor(prefix string, v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return prefix + base64.RawURLEncoding.EncodeToString(raw)
}

func decodeCursor[T any](prefix, raw string) (T, error) {
	var zero T
	if !strings.HasPrefix(raw, prefix) {
		return zero, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(raw, prefix))
	if err != nil {
		return zero, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
	}
	var out T
	if err := json.Unmarshal(b, &out); err != nil {
		return zero, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
	}
	return out, nil
}

func normalizePageSize(pageSize int) (int, error) {
	if pageSize < 0 || pageSize > MaxPageSize {
		return 0, NewError(CodeInvalidArgument, false, fmt.Sprintf("page_size 必须在 1 到 %d 之间", MaxPageSize)).WithDetail("field", "page_size")
	}
	if pageSize == 0 {
		return DefaultPageSize, nil
	}
	return pageSize, nil
}

func cleanIDFilter(field string, raw []string) ([]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, id := range raw {
		s := strings.TrimSpace(id)
		if s == "" {
			return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 不允许包含空元素", field)).WithDetail("field", field)
		}
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out, nil
}

func parseRangeBoundary(field, raw string, endOfDay bool) (time.Time, bool, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false, nil
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, true, nil
	}
	if d, err := time.ParseInLocation(time.DateOnly, s, model.Shanghai); err == nil {
		if endOfDay {
			return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 999999999, model.Shanghai), true, nil
		}
		return d, true, nil
	}
	return time.Time{}, false, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 时间格式无效（需 RFC3339 或 YYYY-MM-DD）: %q", field, raw)).WithDetail("field", field)
}

const querySourcesSQL = `
SELECT s.source_id, s.name, s.source_type, s.last_success_at, s.coverage_start, s.coverage_end, s.status
FROM source s
WHERE json_extract(s.metadata, '$.import_capture_only') IS NOT 1
   OR EXISTS (SELECT 1 FROM ledger_sources l WHERE l.source_id = s.source_id)
UNION ALL
SELECT l.source_id, l.name, l.source_type, l.last_success_at, l.coverage_start, l.coverage_end, l.status
FROM ledger_sources l
LEFT JOIN source s USING(source_id)
WHERE s.source_id IS NULL
ORDER BY source_id`

func loadSourcesTx(ctx context.Context, tx *sql.Tx) ([]model.Source, error) {
	rows, err := tx.QueryContext(ctx, querySourcesSQL)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Source{}
	for rows.Next() {
		var s model.Source
		var last, start, end sql.NullString
		if err := rows.Scan(&s.SourceID, &s.Name, &s.SourceType, &last, &start, &end, &s.Status); err != nil {
			return nil, err
		}
		if last.Valid {
			v := last.String
			s.LastSuccessAt = &v
		}
		if start.Valid {
			v := start.String
			s.CoverageStart = &v
		}
		if end.Valid {
			v := end.String
			s.CoverageEnd = &v
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func dayStartShanghai(t time.Time) time.Time {
	sh := t.In(model.Shanghai)
	return time.Date(sh.Year(), sh.Month(), sh.Day(), 0, 0, 0, 0, model.Shanghai)
}

func computeCoverage(sources []model.Source, from, to time.Time) model.Coverage {
	cov := model.EmptyCoverage()
	if len(sources) == 0 {
		return cov
	}
	type span struct {
		start time.Time
		end   time.Time
		ok    bool
	}
	spans := make([]span, 0, len(sources))
	for _, s := range sources {
		cov.Sources = append(cov.Sources, model.CoverageSource{
			SourceID:      s.SourceID,
			Name:          s.Name,
			SourceType:    s.SourceType,
			Status:        s.Status,
			CoverageStart: s.CoverageStart,
			CoverageEnd:   s.CoverageEnd,
			LastSuccessAt: s.LastSuccessAt,
		})
		if s.CoverageStart == nil || s.CoverageEnd == nil {
			continue
		}
		st, err1 := time.ParseInLocation(time.DateOnly, *s.CoverageStart, model.Shanghai)
		en, err2 := time.ParseInLocation(time.DateOnly, *s.CoverageEnd, model.Shanghai)
		if err1 == nil && err2 == nil && !en.Before(st) {
			spans = append(spans, span{start: st, end: en, ok: true})
		}
	}
	if from.IsZero() || to.IsZero() || to.Before(from) {
		return cov
	}
	coveredDay := func(day time.Time) bool {
		for _, sp := range spans {
			if sp.ok && !day.Before(sp.start) && !day.After(sp.end) {
				return true
			}
		}
		return false
	}
	inGap := false
	for day, end := dayStartShanghai(from), dayStartShanghai(to); !day.After(end); day = day.AddDate(0, 0, 1) {
		if coveredDay(day) {
			cov.CoveredDays++
			inGap = false
			continue
		}
		date := day.Format(time.DateOnly)
		if !inGap {
			cov.MissingRanges = append(cov.MissingRanges, model.DateRange{From: date, To: date, Reason: "source_lag"})
			inGap = true
		} else {
			cov.MissingRanges[len(cov.MissingRanges)-1].To = date
		}
	}
	return cov
}

func earliestCoverageStart(sources []model.Source, fallback time.Time) time.Time {
	best := dayStartShanghai(fallback)
	for _, s := range sources {
		if s.CoverageStart == nil {
			continue
		}
		if d, err := time.ParseInLocation(time.DateOnly, *s.CoverageStart, model.Shanghai); err == nil && d.Before(best) {
			best = d
		}
	}
	return best
}
