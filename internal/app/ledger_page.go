package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// ledgerSeek is a strict tuple comparison. Every order ends in the unique entry
// ID and uses the same direction for every component, including ties.
func ledgerSeek(columns []string, desc bool) string {
	op := " > "
	if desc {
		op = " < "
	}
	return "(" + strings.Join(columns, ", ") + ")" + op + "(" + strings.Repeat("?,", len(columns)-1) + "?)"
}

const ledgerActiveSettlement = ` LEFT JOIN entry_settlement s ON s.settlement_id = (
 SELECT x.settlement_id FROM entry_settlement x
 WHERE x.entry_id=e.entry_id AND x.superseded_at IS NULL
 ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1) `

const (
	ledgerAccountJoin  = ` LEFT JOIN account a ON a.account_id=e.account_id LEFT JOIN ledger_accounts la ON la.account_id=e.account_id `
	ledgerCategoryJoin = ` LEFT JOIN category c ON c.category_id=e.category_id `
	ledgerAccountName  = "coalesce(a.name,la.name,'')"
	ledgerCategoryName = "coalesce(c.name,'未归类')"
	ledgerEvidence     = ` FROM attachment_link l WHERE l.entity_type='entry' AND l.entity_id=e.entry_id AND l.removed_at IS NULL `
	ledgerEpoch        = "e.occurred_at_epoch_ms"
	// SQLite date functions round fractions to milliseconds. The indexed epoch
	// already handles timezone offsets; retain the remaining six decimal places
	// directly from the RFC3339 fraction (zone is either Z or ±HH:MM).
	ledgerSubMS = `CASE WHEN substr(e.occurred_at,20,1) IN ('.',',') THEN
 CAST(substr(substr(e.occurred_at,21,length(e.occurred_at)-CASE WHEN substr(e.occurred_at,-1)='Z' THEN 21 ELSE 26 END)||'000000000',4,6) AS INTEGER) ELSE 0 END`
)

type ledgerJoins uint8

const (
	joinAccount ledgerJoins = 1 << iota
	joinCategory
	joinSettlement
)

type pageSort struct {
	column  string
	numeric bool
}

var ledgerSorts = map[string]pageSort{
	"business_date": {ledgerEpoch, true},
	"merchant_name": {"coalesce(e.merchant_name,'')", false},
	"category_name": {ledgerCategoryName, false},
	"account_name":  {ledgerAccountName, false},
	"status":        {"e.status", false},
	"amount_minor":  {"e.amount_minor", true},
}

type ledgerPageCursor struct {
	AsOf  string          `json:"a"`
	Scope string          `json:"s"`
	Key   json.RawMessage `json:"k"`
	SubMS int             `json:"n,omitempty"`
	ID    string          `json:"i"`
}

type ledgerView struct {
	query      LedgerPageQuery
	asOf       time.Time
	order      pageSort
	desc       bool
	scope      string
	cursor     *ledgerPageCursor
	allVisible bool
	cursorKey  any
	filters    []string
	args       []any
	joins      ledgerJoins
}

func ledgerBadField(field string) error {
	return NewError(CodeInvalidArgument, false, fmt.Sprintf("账本查询参数 %s 无效", field)).WithDetail("field", field)
}

func newLedgerView(q LedgerPageQuery, now time.Time) (*ledgerView, error) {
	var err error
	if q.From, err = validateDateOnly("from", q.From); err != nil {
		return nil, err
	}
	if q.To, err = validateDateOnly("to", q.To); err != nil {
		return nil, err
	}
	if q.From != "" && q.To != "" && q.From > q.To {
		return nil, NewError(CodeInvalidRange, false, "开始日期不能晚于结束日期")
	}
	q.Status = strings.ToLower(strings.TrimSpace(q.Status))
	if q.Status == "draft" {
		q.Status = "pending"
	}
	if !validListStatus(q.Status) {
		return nil, ledgerBadField("status")
	}
	if q.Status == "all" {
		q.Status = ""
	}
	if q.PageSize < 0 || q.PageSize > 200 {
		return nil, ledgerBadField("page_size")
	}
	if q.PageSize == 0 {
		q.PageSize = DefaultPageSize
	}
	switch q.Days {
	case 0:
		q.Days = 30
	case 14, 30, 90:
	default:
		return nil, ledgerBadField("days")
	}
	if q.Sort == "" {
		q.Sort = "business_date"
	}
	order, ok := ledgerSorts[q.Sort]
	if !ok {
		return nil, ledgerBadField("sort")
	}
	desc := q.Sort == "business_date"
	if q.Desc != nil {
		desc = *q.Desc
	}
	q.Desc = &desc
	q.Keyword = strings.ToLower(strings.TrimSpace(q.Keyword))
	q.AccountID = strings.TrimSpace(q.AccountID)
	q.CategoryID = strings.TrimSpace(q.CategoryID)
	if q.EntryIDs, err = cleanIDFilter("entry_ids", q.EntryIDs); err != nil {
		return nil, err
	}
	slices.Sort(q.EntryIDs)
	if q.TagIDs, err = cleanIDFilter("tag_ids", q.TagIDs); err != nil {
		return nil, err
	}
	slices.Sort(q.TagIDs)
	v := &ledgerView{order: order, desc: desc}
	if q.Cursor != "" {
		c, err := decodeCursor[ledgerPageCursor]("lpage_", q.Cursor)
		if err != nil || !strings.HasPrefix(c.ID, "led_") || c.AsOf == "" || string(c.Key) == "null" || c.SubMS < 0 || c.SubMS >= 1_000_000 {
			return nil, ledgerBadField("cursor")
		}
		if order.numeric {
			var k int64
			if err = json.Unmarshal(c.Key, &k); err != nil {
				return nil, ledgerBadField("cursor")
			}
			v.cursorKey = k
		} else {
			var k string
			if err = json.Unmarshal(c.Key, &k); err != nil {
				return nil, ledgerBadField("cursor")
			}
			v.cursorKey = k
		}
		if q.AsOf == "" {
			q.AsOf = c.AsOf
		}
		v.cursor = &c
	}
	v.asOf = now.In(model.Shanghai)
	if q.AsOf != "" {
		at, err := time.Parse(time.RFC3339Nano, q.AsOf)
		if err != nil {
			return nil, ledgerBadField("as_of")
		}
		v.asOf = at.In(model.Shanghai)
	}
	q.AsOf = v.asOf.Format(time.RFC3339Nano)
	v.query = q
	// The cursor remains valid across page size or chart-window changes. Bind
	// it to the result set, sort direction, and exact cutoff.
	q.PageSize, q.Days, q.Cursor = 0, 0, ""
	raw, err := json.Marshal(q)
	if err != nil {
		return nil, err
	}
	h := sha256.Sum256(raw)
	v.scope = hex.EncodeToString(h[:16])
	if v.cursor != nil && (v.cursor.AsOf != q.AsOf || v.cursor.Scope != v.scope) {
		return nil, ledgerBadField("cursor")
	}
	if len(q.TagIDs) > 0 {
		ids, err := json.Marshal(q.TagIDs)
		if err != nil {
			return nil, err
		}
		v.filter("e.rowid IN (SELECT le.rowid FROM ledger_entry_tags et INDEXED BY idx_entry_tags_tag CROSS JOIN ledger_entries le ON le.entry_id=et.entry_id WHERE et.tag_id IN (SELECT value FROM json_each(?)))", string(ids))
	}
	if q.From != "" {
		v.filter("e.business_date >= ?", q.From)
	}
	if q.To != "" {
		v.filter("e.business_date <= ?", q.To)
	}
	if q.Status != "" {
		v.filter("e.status = ?", q.Status)
	}
	if q.AccountID != "" {
		v.filter("e.account_id = ?", q.AccountID)
	}
	switch q.CategoryID {
	case "uncategorized":
		v.filter("e.category_id IS NULL")
	case "":
	default:
		v.filter("e.category_id = ?", q.CategoryID)
	}
	if q.MerchantName != "" {
		v.filter("e.merchant_name = ?", q.MerchantName)
	}
	if q.HasEvidence != nil {
		v.filter("EXISTS(SELECT 1"+ledgerEvidence+") = ?", *q.HasEvidence)
	}
	if len(q.EntryIDs) > 0 {
		ids, err := json.Marshal(q.EntryIDs)
		if err != nil {
			return nil, err
		}
		v.filter("e.entry_id IN (SELECT value FROM json_each(?))", string(ids))
	}
	if q.Keyword != "" {
		v.joins = joinAccount | joinCategory | joinSettlement
		if strings.ContainsRune(q.Keyword, 0) {
			return nil, ledgerBadField("keyword")
		}
		like, glob := keywordPatterns(q.Keyword)
		hay := "(" + ledgerSearchText() + ")"
		v.filter(hay+` LIKE ? ESCAPE '\'`, like)
		if glob != "" {
			v.filter(hay+" GLOB ?", glob)
		}
	}
	return v, nil
}

func (v *ledgerView) addCutoff() {
	v.filter(ledgerEpoch+" <= ? AND ("+ledgerEpoch+" != ? OR "+ledgerSubMS+" <= ?)", v.asOf.UnixMilli(), v.asOf.UnixMilli(), v.asOf.Nanosecond()%1_000_000)
}

func ledgerSearchText() string {
	const native = "CASE WHEN e.currency IN ('JPY','KRW') THEN printf('%d %,d',e.amount_minor,e.amount_minor) WHEN e.currency IN ('KWD','BHD','OMR') THEN printf('%d.%03d %,d.%03d',e.amount_minor/1000,e.amount_minor%1000,e.amount_minor/1000,e.amount_minor%1000) ELSE printf('%d.%02d %,d.%02d',e.amount_minor/100,e.amount_minor%100,e.amount_minor/100,e.amount_minor%100) END"
	const billed = "CASE WHEN s.settlement_amount_minor IS NULL THEN '' ELSE printf(' %d.%02d %,d.%02d',s.settlement_amount_minor/100,s.settlement_amount_minor%100,s.settlement_amount_minor/100,s.settlement_amount_minor%100) END"
	return "coalesce(e.merchant_name,'未知商户')||' '||" + ledgerCategoryName + "||' '||" + ledgerAccountName + "||' '||e.currency||' '||" + native + "||" + billed
}

func (v *ledgerView) filter(condition string, args ...any) {
	v.filters = append(v.filters, condition)
	v.args = append(v.args, args...)
}

func (v *ledgerView) from(needed ledgerJoins) string {
	joins := needed | v.joins
	s := " FROM ledger_entries e"
	if joins&joinAccount != 0 {
		s += ledgerAccountJoin
	}
	if joins&joinCategory != 0 {
		s += ledgerCategoryJoin
	}
	if joins&joinSettlement != 0 {
		s += ledgerActiveSettlement
	}
	return s
}

func (v *ledgerView) where() string {
	if len(v.filters) == 0 {
		return " WHERE 1"
	}
	return " WHERE " + strings.Join(v.filters, " AND ")
}

// Reject stale or fabricated anchors before applying a keyset boundary. Looking up
// the unique row ID keeps this check independent of the number of earlier pages.
func (v *ledgerView) validateAnchor(ctx context.Context, tx *sql.Tx) error {
	if v.cursor == nil {
		return nil
	}
	where := v.where() + " AND e.entry_id=? AND " + v.order.column + "=?"
	args := append(slices.Clone(v.args), v.cursor.ID, v.cursorKey)
	if v.query.Sort == "business_date" {
		where += " AND (" + ledgerSubMS + ")=?"
		args = append(args, v.cursor.SubMS)
	}
	var found bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1"+v.from(joinAccount|joinCategory)+where+")", args...).Scan(&found)
	if err == nil && !found {
		return ledgerBadField("cursor")
	}
	return err
}

// withLedgerRead pins the cutoff, cursor and cache to the same SQLite snapshot.
// Where all entries precede the cutoff, moving the clock within the same day
// changes only the response AsOf. Keep exact nanos in the key otherwise.
func (a *App) withLedgerRead(ctx context.Context, v *ledgerView, now time.Time, fn func(*sql.Tx, *store.ReadCache, string) error) error {
	read := func(tx *sql.Tx, cache *store.ReadCache) error {
		q := v.query
		q.Sort, q.Desc, q.PageSize, q.Cursor, q.Days = "", nil, 0, "", 0
		if cache != nil {
			latest, ok := cache.Get("latest_epoch_ms").(sql.NullInt64)
			if !ok {
				if err := tx.QueryRowContext(ctx, "SELECT max(occurred_at_epoch_ms) FROM ledger_entries").Scan(&latest); err != nil {
					return err
				}
				cache.Put("latest_epoch_ms", latest)
			}
			allVisible := !latest.Valid || latest.Int64 < v.asOf.UnixMilli()
			if latest.Valid && latest.Int64 == v.asOf.UnixMilli() {
				sub, ok := cache.Get("latest_sub_ms").(int)
				if !ok {
					if err := tx.QueryRowContext(ctx, "SELECT max("+ledgerSubMS+") FROM ledger_entries e WHERE "+ledgerEpoch+"=?", latest.Int64).Scan(&sub); err != nil {
						return err
					}
					cache.Put("latest_sub_ms", sub)
				}
				allVisible = sub <= v.asOf.Nanosecond()%1_000_000
			}
			if allVisible {
				q.AsOf = v.asOf.Format(time.DateOnly)
				v.allVisible = true
			}
		}
		if !v.allVisible {
			v.addCutoff()
		}
		if err := v.validateAnchor(ctx, tx); err != nil {
			return err
		}
		raw, err := json.Marshal(q)
		if err != nil {
			return err
		}
		domain := sha256.Sum256(raw)
		return fn(tx, cache, string(domain[:]))
	}
	if st, ok := a.store.(interface {
		WithCachedReadTx(context.Context, string, func(*sql.Tx, *store.ReadCache) error) error
	}); ok {
		return st.WithCachedReadTx(ctx, now.In(model.Shanghai).Format(time.DateOnly), read)
	}
	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error { return read(tx, nil) })
}

func (v *ledgerView) summaryKey(domain string) string {
	return "summary/" + strconv.Itoa(v.query.Days) + "/" + domain
}

// QueryEntriesPage reads only the displayed rows and their global filtered count.
func (a *App) QueryEntriesPage(ctx context.Context, q LedgerPageQuery) (LedgerPage, error) {
	if err := a.requireStore(); err != nil {
		return LedgerPage{}, err
	}
	now := a.now()
	v, err := newLedgerView(q, now)
	if err != nil {
		return LedgerPage{}, err
	}
	out := LedgerPage{Rows: []EntryRow{}, AsOf: v.query.AsOf}
	err = a.withLedgerRead(ctx, v, now, func(tx *sql.Tx, cache *store.ReadCache, domain string) error {
		total, ok := 0, false
		if cache != nil {
			total, ok = cache.Get("count/" + domain).(int)
		}
		if !ok {
			query := "SELECT count(*)" + v.from(0)
			if len(v.filters) > 0 {
				query += v.where()
			}
			if err := tx.QueryRowContext(ctx, query, v.args...).Scan(&total); err != nil {
				return err
			}
			if cache != nil {
				cache.Put("count/"+domain, total)
			}
		}
		out.Total = total
		out.Rows = make([]EntryRow, 0, min(total, v.query.PageSize))
		// Keep the indexed epoch bound on date-sorted pages. SQLite can then
		// find the first millisecond by index and sort only its sub-ms ties.
		if v.query.Sort == "business_date" && v.allVisible {
			v.filter(ledgerEpoch+" <= ?", v.asOf.UnixMilli())
		}
		cols := []string{v.order.column}
		if v.query.Sort == "business_date" {
			cols = append(cols, ledgerSubMS)
		}
		cols = append(cols, "e.entry_id")
		args := slices.Clone(v.args)
		where := v.where()
		if c := v.cursor; c != nil {
			where += " AND " + ledgerSeek(cols, v.desc)
			args = append(args, v.cursorKey)
			if v.query.Sort == "business_date" {
				args = append(args, c.SubMS)
			}
			args = append(args, c.ID)
		}
		dir := " ASC"
		if v.desc {
			dir = " DESC"
		}
		rows, err := tx.QueryContext(ctx, `SELECT e.entry_id,e.business_date,e.occurred_at,e.merchant_name,e.category_id,`+ledgerCategoryName+","+ledgerAccountName+`,
   e.amount_minor,e.currency,e.direction,e.status,e.pending_reason,json_array_length(m.source_refs),m.revision,
   s.settlement_currency,s.settlement_amount_minor,s.settlement_mode,s.settlement_date,s.effective_rate_num,s.effective_rate_den,s.fx_snapshot_id,s.rate_ref,
   e.transfer_group_id,(SELECT count(*) FROM ledger_entry_splits WHERE entry_id=e.entry_id),
   (SELECT json_group_array(json_object('tag_id',t.tag_id,'name',t.name,'color_token',t.color_token) ORDER BY t.name) FROM ledger_entry_tags et JOIN tags t USING(tag_id) WHERE et.entry_id=e.entry_id),
   (SELECT COUNT(*)`+ledgerEvidence+`),`+v.order.column+v.from(joinAccount|joinCategory|joinSettlement)+" JOIN ledger_entry_metadata m ON m.entry_id=e.entry_id"+where+" ORDER BY "+strings.Join(cols, dir+", ")+dir+" LIMIT ?", append(args, v.query.PageSize+1)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		var lastKey any
		for rows.Next() {
			if len(out.Rows) == v.query.PageSize {
				last := out.Rows[len(out.Rows)-1]
				key, err := json.Marshal(lastKey)
				if err != nil {
					return err
				}
				c := ledgerPageCursor{AsOf: out.AsOf, Scope: v.scope, Key: key, ID: last.EntryID}
				if v.query.Sort == "business_date" {
					t, err := time.Parse(time.RFC3339Nano, last.OccurredAt)
					if err != nil {
						return err
					}
					c.SubMS = t.Nanosecond() % 1_000_000
				}
				next := encodeCursor("lpage_", c)
				out.NextCursor = &next
				break
			}
			var r EntryRow
			var tagsJSON string
			if err := rows.Scan(&r.EntryID, &r.BusinessDate, &r.OccurredAt, &r.MerchantName, &r.CategoryID, &r.CategoryName, &r.AccountName, &r.AmountMinor, &r.Currency, &r.Direction, &r.Status, &r.PendingReason, &r.SourceRefCount, &r.Revision, &r.SettlementCurrency, &r.SettlementAmountMinor, &r.SettlementMode, &r.SettlementDate, &r.EffectiveRateNum, &r.EffectiveRateDen, &r.FXSnapshotID, &r.SettlementRateRef, &r.TransferGroupID, &r.SplitCount, &tagsJSON, &r.AttachmentCount, &lastKey); err != nil {
				return err
			}
			if tagsJSON != "[]" {
				if err := json.Unmarshal([]byte(tagsJSON), &r.Tags); err != nil {
					return err
				}
			}
			out.Rows = append(out.Rows, r)
		}
		return rows.Err()
	})
	if err != nil {
		return LedgerPage{}, MapError(err)
	}
	return out, nil
}
