package store

import (
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/text/unicode/norm"
	"yunshu/internal/model"
)

type ImportMapping struct {
	Date        string `json:"date"`
	Amount      string `json:"amount"`
	Merchant    string `json:"merchant"`
	Note        string `json:"note"`
	Currency    string `json:"currency"`
	Direction   string `json:"direction"`
	Status      string `json:"status"`
	Account     string `json:"account"`
	ExternalRef string `json:"external_ref"`
}
type ImportFailure struct {
	Row    int    `json:"row"`
	Reason string `json:"reason"`
}
type ImportDraft struct {
	Row    int               `json:"row"`
	Entry  model.LedgerEntry `json:"entry"`
	RawRow string            `json:"raw_row"`
}
type ImportPreview struct {
	PreviewID      string          `json:"preview_id"`
	BatchID        string          `json:"batch_id"`
	SourceID       string          `json:"source_id"`
	FileHash       string          `json:"file_hash"`
	Mapping        ImportMapping   `json:"mapping"`
	Drafts         []ImportDraft   `json:"drafts"`
	Failures       []ImportFailure `json:"failures"`
	DuplicateCount int             `json:"duplicate_count"`
}
type ImportResult struct {
	Imported      int             `json:"imported"`
	Duplicates    int             `json:"duplicates"`
	FailureReport []ImportFailure `json:"failure_report"`
	EntryIDs      []string        `json:"entry_ids"`
}

// Importer keeps previews server-side: commit cannot promote or alter a submitted draft.
type Importer struct {
	store    *Store
	mu       sync.Mutex
	mapping  ImportMapping
	sourceID string
	previews map[string]ImportPreview
}

func NewImporter(s *Store) *Importer { return &Importer{store: s} }

// ConfigureSource associates repeat exports with the same upstream source.
// Without a source hint each file is its own source (legacy CSV behavior).
func (i *Importer) ConfigureSource(sourceID string) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.sourceID = strings.TrimSpace(sourceID)
}

func (i *Importer) ConfigureMapping(mapping ImportMapping) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.mapping = mapping
}

var amountPattern = regexp.MustCompile(`^[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]{1,2})?$`)

func parseAmountMinor(raw string) (int64, error) {
	s := strings.TrimSpace(raw)
	// Currency symbol is permitted before or after the sign, not inside digits.
	sign := ""
	if len(s) > 0 && (s[0] == '-' || s[0] == '+') {
		sign = s[:1]
		s = s[1:]
	}
	if strings.HasPrefix(s, "¥") {
		s = strings.TrimSpace(strings.TrimPrefix(s, "¥"))
	} else if strings.HasPrefix(s, "￥") {
		s = strings.TrimSpace(strings.TrimPrefix(s, "￥"))
	}
	if sign != "" && (strings.HasPrefix(s, "+") || strings.HasPrefix(s, "-")) {
		return 0, fmt.Errorf("multiple amount signs %q", raw)
	}
	s = sign + s
	if !amountPattern.MatchString(s) {
		return 0, fmt.Errorf("invalid amount %q", raw)
	}
	s = strings.ReplaceAll(s, ",", "")
	negative := strings.HasPrefix(s, "-")
	s = strings.TrimLeft(s, "+-")
	p := strings.Split(s, ".")
	fraction := "00"
	if len(p) == 2 {
		fraction = p[1]
		if len(fraction) == 1 {
			fraction += "0"
		}
	}
	n, ok := new(big.Int).SetString(p[0]+fraction, 10)
	if !ok || !n.IsInt64() {
		return 0, errors.New("amount overflows int64")
	}
	if negative {
		return -n.Int64(), nil
	}
	return n.Int64(), nil
}
func normalizeMerchant(s string) string {
	return strings.Join(strings.Fields(strings.ToLower(norm.NFKC.String(s))), " ")
}
func hashText(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }

// matchFingerprint is a candidate key only. Distinguish currencies and refunds.
func matchFingerprint(e model.LedgerEntry) string {
	merchant := ""
	if e.MerchantName != nil {
		merchant = normalizeMerchant(*e.MerchantName)
	}
	fields, _ := json.Marshal([]any{e.AmountMinor, e.BusinessDate, merchant, e.Currency, e.Direction})
	return hashText(string(fields))
}
func dedupeKey(source string, e model.LedgerEntry) string {
	m := ""
	if e.MerchantName != nil {
		m = normalizeMerchant(*e.MerchantName)
	}
	return hashText(fmt.Sprintf("%s|%d|%s|%s", source, e.AmountMinor, e.BusinessDate, m))
}
func parseCSVTime(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, strings.TrimSpace(raw)); err == nil {
		return t, nil
	}
	for _, layout := range []string{"2006-01-02", "2006/01/02", "2006-01-02 15:04:05", "2006/01/02 15:04:05"} {
		if t, err := time.ParseInLocation(layout, strings.TrimSpace(raw), model.Shanghai); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid date %q", raw)
}
func pickHeader(h []string, names ...string) string {
	for _, n := range names {
		for _, s := range h {
			if strings.ToLower(strings.TrimSpace(s)) == n {
				return s
			}
		}
	}
	return ""
}
func defaultMapping(h []string) ImportMapping {
	return ImportMapping{
		Date: pickHeader(h, "date", "occurred_at", "日期", "交易日期", "时间"), Amount: pickHeader(h, "amount", "金额", "交易金额"), Merchant: pickHeader(h, "merchant", "merchant_name", "商户", "商户名称", "交易对方"), Note: pickHeader(h, "note", "备注"), Currency: pickHeader(h, "currency", "币种"), Status: pickHeader(h, "status", "状态"), Direction: pickHeader(h, "direction", "方向"), Account: pickHeader(h, "account_id", "账户"), ExternalRef: pickHeader(h, "external_ref", "流水号")}
}
func mergeMapping(a, b ImportMapping) ImportMapping {
	if a.Date != "" {
		b.Date = a.Date
	}
	if a.Amount != "" {
		b.Amount = a.Amount
	}
	if a.Merchant != "" {
		b.Merchant = a.Merchant
	}
	if a.Note != "" {
		b.Note = a.Note
	}
	if a.Currency != "" {
		b.Currency = a.Currency
	}
	if a.Status != "" {
		b.Status = a.Status
	}
	if a.Direction != "" {
		b.Direction = a.Direction
	}
	if a.Account != "" {
		b.Account = a.Account
	}
	if a.ExternalRef != "" {
		b.ExternalRef = a.ExternalRef
	}
	return b
}
func draftCSV(row []string, h []string, m ImportMapping, p ImportPreview, line int, now time.Time) (ImportDraft, error) {
	get := func(name string) string {
		for idx, s := range h {
			if s == name && idx < len(row) {
				return strings.TrimSpace(row[idx])
			}
		}
		return ""
	}
	at, err := parseCSVTime(get(m.Date))
	if err != nil {
		return ImportDraft{}, err
	}
	minor, err := parseAmountMinor(get(m.Amount))
	if err != nil {
		return ImportDraft{}, err
	}
	direction := strings.ToLower(get(m.Direction))
	if direction == "" {
		direction = "expense"
		if minor < 0 {
			direction = "refund"
		}
	}
	if direction != "expense" && direction != "income" && direction != "refund" && direction != "transfer" {
		return ImportDraft{}, errors.New("invalid direction")
	}
	if minor < 0 {
		minor = -minor
	}
	currency := strings.ToUpper(get(m.Currency))
	if currency == "" {
		currency = "CNY"
	}
	if !validCurrency(currency) {
		return ImportDraft{}, errors.New("invalid currency")
	}
	merchant := get(m.Merchant)
	if merchant == "" {
		return ImportDraft{}, errors.New("merchant is empty")
	}
	account := get(m.Account)
	if account == "" {
		account = defaultCSVAccount(p.SourceID, currency)
	}
	status := get(m.Status)
	confirmed := strings.EqualFold(status, "confirmed") || status == "已确认"
	e := model.LedgerEntry{OccurredAt: at.Format(time.RFC3339Nano), BusinessDate: at.In(model.Shanghai).Format(time.DateOnly), AmountMinor: minor, Currency: currency, Direction: direction, AccountID: account, MerchantName: &merchant, Status: "pending", PendingReason: strp("missing_evidence"), ImportBatchID: &p.BatchID, Revision: 1, SourceRefs: []string{p.SourceID}}
	if confirmed {
		e.Status = "confirmed"
		e.PendingReason = nil
		e.ConfirmedAt = strp(now.Format(time.RFC3339))
	}
	if v := get(m.Note); v != "" {
		e.Note = &v
	}
	if v := get(m.ExternalRef); v != "" {
		e.ExternalRef = &v
	}
	e.DedupeKey = dedupeKey(p.SourceID, e)
	raw, _ := json.Marshal(row)
	e.LineageID = "lin_" + hashText(fmt.Sprintf("%s:%s:%d", p.SourceID, hashText(string(raw)), line))
	e.EntryID = "led_" + strings.TrimPrefix(e.LineageID, "lin_")
	return ImportDraft{Row: line, Entry: e, RawRow: string(raw)}, nil
}
func (i *Importer) PreviewCSV(pathOrContent string) (ImportPreview, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	content := pathOrContent
	if !strings.ContainsAny(content, "\n\r") {
		// Existing paths may themselves contain a comma. Missing path errors stay visible.
		if _, err := os.Stat(pathOrContent); err == nil || !strings.Contains(content, ",") {
			b, err := os.ReadFile(pathOrContent)
			if err != nil {
				return ImportPreview{}, err
			}
			content = string(b)
		}
	}
	r := csv.NewReader(strings.NewReader(strings.TrimPrefix(content, "\ufeff")))
	r.FieldsPerRecord = -1
	headers, err := r.Read()
	if err != nil {
		return ImportPreview{}, fmt.Errorf("CSV header: %w", err)
	}
	seenHeaders := map[string]bool{}
	for _, h := range headers {
		if seenHeaders[h] {
			return ImportPreview{}, fmt.Errorf("duplicate column %q", h)
		}
		seenHeaders[h] = true
	}
	mapping := mergeMapping(i.mapping, defaultMapping(headers))
	for _, name := range []string{mapping.Date, mapping.Amount, mapping.Merchant} {
		if name == "" || !seenHeaders[name] {
			return ImportPreview{}, errors.New("CSV requires date, amount and merchant mappings")
		}
	}
	for _, name := range []string{mapping.Note, mapping.Currency, mapping.Direction, mapping.Status, mapping.Account, mapping.ExternalRef} {
		if name != "" && !seenHeaders[name] {
			return ImportPreview{}, fmt.Errorf("unknown mapped column %q", name)
		}
	}
	fileHash := hashText(content)
	p := ImportPreview{PreviewID: "preview_" + model.NewRequestID(), BatchID: "imp_" + fileHash, SourceID: "src_csv_" + fileHash, FileHash: fileHash, Mapping: mapping, Drafts: []ImportDraft{}, Failures: []ImportFailure{}}
	if i.sourceID != "" {
		p.SourceID = i.sourceID
		p.BatchID = "imp_" + hashText(p.SourceID+":"+fileHash)
	}
	existing := map[string]bool{}
	if i.store == nil {
		return ImportPreview{}, errors.New("store unavailable")
	}
	entries, err := i.store.Entries()
	if err != nil {
		return ImportPreview{}, err
	}
	candidates := map[string]bool{}
	for _, e := range entries {
		if e.SourceID == p.SourceID {
			existing[importIdentity(e)] = true
			existing["lineage:"+e.LineageID] = true
		} else {
			candidates[e.MatchFingerprint] = true
		}
	}
	for {
		row, readErr := r.Read()
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			p.Failures = append(p.Failures, ImportFailure{Reason: readErr.Error()})
			if pe, ok := readErr.(*csv.ParseError); ok {
				p.Failures[len(p.Failures)-1].Row = pe.StartLine
			}
			continue
		}
		lineNo, _ := r.FieldPos(0)
		if len(row) != len(headers) {
			p.Failures = append(p.Failures, ImportFailure{lineNo, "column count does not match header"})
			continue
		}
		d, err := draftCSV(row, headers, mapping, p, lineNo, time.Now().In(model.Shanghai))
		if err != nil {
			p.Failures = append(p.Failures, ImportFailure{lineNo, err.Error()})
			continue
		}
		key := importIdentity(d.Entry)
		if existing[key] {
			p.DuplicateCount++
		} else if candidates[matchFingerprint(d.Entry)] {
			d.Entry = duplicateCandidate(d.Entry)
		}
		existing[key] = true
		p.Drafts = append(p.Drafts, d)
	}
	if i.previews == nil {
		i.previews = map[string]ImportPreview{}
	}
	// Clone to prevent direct Go callers mutating the server-side copy.
	raw, _ := json.Marshal(p)
	var saved ImportPreview
	if err := json.Unmarshal(raw, &saved); err != nil {
		return ImportPreview{}, err
	}
	i.previews[p.PreviewID] = saved
	return p, nil
}
func (i *Importer) CommitImport(batch ImportPreview) (ImportResult, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	p, ok := i.previews[batch.PreviewID]
	if !ok {
		return ImportResult{}, errors.New("unknown preview; preview CSV before committing")
	}
	// Only the server-side preview is authoritative; the client supplies its token.
	return i.store.commitPreview(p)
}
func (s *Store) commitPreview(p ImportPreview) (ImportResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := ImportResult{FailureReport: p.Failures, EntryIDs: []string{}}
	if len(p.Drafts) == 0 {
		return out, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	now := s.now().In(model.Shanghai).Format(time.RFC3339)
	if _, err = tx.Exec(`INSERT INTO import_batches VALUES(?,?,?,'applied',?,0,0,?,?,?) ON CONFLICT DO NOTHING`, p.BatchID, p.SourceID, p.FileHash, len(p.Drafts)+len(p.Failures), len(p.Failures), now, now); err != nil {
		return ImportResult{}, err
	}
	start, end := p.Drafts[0].Entry.BusinessDate, p.Drafts[0].Entry.BusinessDate
	for _, d := range p.Drafts {
		e, err := normalizeEntry(d.Entry)
		if err != nil {
			return ImportResult{}, err
		}
		if e.BusinessDate < start {
			start = e.BusinessDate
		}
		if e.BusinessDate > end {
			end = e.BusinessDate
		}
		locator := fmt.Sprintf("row:%d", d.Row)
		// A v1 row used a different ID hash. Resolve the immutable lineage by
		// its natural key, which is independent of the version of the export.
		rawHash := hashText(d.RawRow)
		var replay bool
		if err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM ledger_entries e JOIN lineage_records l USING(lineage_id) WHERE l.source_id=? AND l.locator=? AND l.content_hash=?)`, p.SourceID, locator, rawHash).Scan(&replay); err != nil {
			return ImportResult{}, err
		}
		if replay {
			out.Duplicates++
			continue
		}
		// A source-specific default ID prevents unrelated CSV sources from
		// sharing an account. The stable ID also gives unnamed accounts a
		// deterministic, unique display label without guessing an institution.
		accountName := csvAccountName(e.AccountID)
		if _, err = tx.Exec(`INSERT INTO ledger_accounts VALUES(?,?,'other',NULL,?,'active',?) ON CONFLICT(account_id) DO NOTHING`, e.AccountID, accountName, e.Currency, p.SourceID); err != nil {
			return ImportResult{}, err
		}
		var candidate bool
		if err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM ledger_entries WHERE match_fingerprint=? AND source_id<>?)`, e.MatchFingerprint, p.SourceID).Scan(&candidate); err != nil {
			return ImportResult{}, err
		}
		if candidate && e.Status != "excluded" {
			e = duplicateCandidate(e)
		}
		if _, err = tx.Exec(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, e.LineageID, p.SourceID, rawHash, locator, nullable(e.MerchantName), now, d.RawRow); err != nil {
			return ImportResult{}, err
		}
		if err := tx.QueryRow(`SELECT lineage_id FROM lineage_records WHERE source_id=? AND content_hash=? AND locator=?`, p.SourceID, rawHash, locator).Scan(&e.LineageID); err != nil {
			return ImportResult{}, err
		}
		added, err := insertEntry(tx, e)
		if err != nil {
			return ImportResult{}, err
		}
		if added {
			out.Imported++
			out.EntryIDs = append(out.EntryIDs, e.EntryID)
		} else {
			out.Duplicates++
		}
	}
	if _, err = tx.Exec(`INSERT INTO ledger_sources VALUES(?,'CSV 导入','csv',?,?,?,'active') ON CONFLICT(source_id) DO UPDATE SET last_success_at=excluded.last_success_at, coverage_start=excluded.coverage_start, coverage_end=excluded.coverage_end`, p.SourceID, now, start, end); err != nil {
		return ImportResult{}, err
	}
	if _, err = tx.Exec(`UPDATE import_batches SET accepted_count=accepted_count+?,duplicate_count=duplicate_count+?,finished_at=? WHERE import_batch_id=?`, out.Imported, out.Duplicates, now, p.BatchID); err != nil {
		return ImportResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return ImportResult{}, err
	}
	return out, nil
}

func importIdentity(e model.LedgerEntry) string {
	if e.ExternalRef != nil {
		return "ref:" + *e.ExternalRef
	}
	return "lineage:" + e.LineageID
}

func duplicateCandidate(e model.LedgerEntry) model.LedgerEntry {
	e.Status, e.ConfirmedAt, e.PendingReason = "pending", nil, strp("duplicate_candidate")
	return e
}

func strp(s string) *string { return &s }
