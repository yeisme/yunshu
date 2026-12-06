package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"regexp"
	"slices"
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
	Pending       int             `json:"-"` // Newly imported rows queued for review; keep the web wire format stable.
	FailureReport []ImportFailure `json:"failure_report"`
	EntryIDs      []string        `json:"entry_ids"`
}

// Importer keeps previews server-side: commit cannot promote or alter a submitted draft.
type Importer struct {
	store    *Store
	mu       sync.Mutex
	mapping  ImportMapping
	sourceID string
}

func NewImporter(s *Store) *Importer {
	if s != nil && s.path != ":memory:" {
		s.importPacing.Store(true)
	}
	return &Importer{store: s}
}

// Called after COMMIT, with no SQLite write lock. Give busy_timeout waiters on
// other connections/processes a turn between consecutive bulk receipts. Check
// changes (including metadata, lineage and audit) rather than counting previews:
// a replay or a small interactive write on this connection needs no delay.
func (s *Store) yieldAfterBulkWriteLocked() {
	var changes int64
	if err := s.db.QueryRow("SELECT total_changes()").Scan(&changes); err != nil {
		return
	}
	previous := s.lastImportChanges
	s.lastImportChanges = changes
	if previous > 0 && changes-previous >= 512 {
		time.Sleep(25 * time.Millisecond)
	}
}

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
var excessPrecision = regexp.MustCompile(`^[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)\.[0-9]{3,}$`)

func parseAmountMinor(raw string) (int64, error) {
	s := strings.TrimSpace(raw)
	// Currency symbol is permitted before or after the sign, not inside digits.
	sign := ""
	if len(s) > 0 && (s[0] == '-' || s[0] == '+') {
		sign = s[:1]
		s = s[1:]
	}
	for _, sym := range []string{"¥", "￥", "$", "€", "£"} {
		if strings.HasPrefix(s, sym) {
			s = strings.TrimSpace(strings.TrimPrefix(s, sym))
			break
		}
	}
	if sign != "" && (strings.HasPrefix(s, "+") || strings.HasPrefix(s, "-")) {
		return 0, fmt.Errorf("multiple amount signs %q", raw)
	}
	s = sign + s
	if !amountPattern.MatchString(s) {
		if excessPrecision.MatchString(s) {
			return 0, csvFieldError{"YUNSHU_AMOUNT_PRECISION", "amount", errors.New("金额超过两位小数")}
		}
		return 0, errors.New("invalid amount")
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
		return 0, csvFieldError{"YUNSHU_AMOUNT_OVERFLOW", "amount", errors.New("amount overflows int64")}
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
	ref := ""
	if e.ExternalRef != nil {
		ref = norm.NFKC.String(strings.TrimSpace(*e.ExternalRef))
	}
	escape := strings.NewReplacer(`\`, `\\`, `|`, `\|`)
	return hashText(strings.Join([]string{escape.Replace(source), fmt.Sprint(e.AmountMinor), e.BusinessDate, escape.Replace(m), escape.Replace(ref)}, "|"))
}
func parseCSVTime(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, strings.TrimSpace(raw)); err == nil {
		return t, nil
	}
	for _, layout := range []string{
		"2006-01-02",
		"2006/01/02",
		"2006-01-02 15:04:05",
		"2006/01/02 15:04:05",
		"2006-01-02 15:04",
		"2006/01/02 15:04",
		"01/02/2006",
		"02-01-2006",
		"02-01-2006 15:04:05",
	} {
		if t, err := time.ParseInLocation(layout, strings.TrimSpace(raw), model.Shanghai); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid date %q", raw)
}
func resolveMapping(headers []string, mapping ImportMapping) (ImportMapping, error) {
	fields := []struct {
		dst     *string
		aliases []string
	}{
		{&mapping.Date, []string{"date", "occurred_at", "日期", "交易日期", "时间"}},
		{&mapping.Amount, []string{"amount", "金额", "交易金额"}},
		{&mapping.Merchant, []string{"merchant", "merchant_name", "商户", "商户名称", "交易对方"}},
		{&mapping.Note, []string{"note", "备注"}}, {&mapping.Currency, []string{"currency", "币种"}},
		{&mapping.Status, []string{"status", "状态"}}, {&mapping.Direction, []string{"direction", "方向"}},
		{&mapping.Account, []string{"account_id", "账户"}}, {&mapping.ExternalRef, []string{"external_ref", "流水号"}},
	}
	used := map[string]bool{}
	for _, f := range fields {
		if *f.dst != "" {
			*f.dst = strings.TrimSpace(norm.NFKC.String(*f.dst))
		} else {
			for _, h := range headers {
				if !slices.Contains(f.aliases, strings.ToLower(h)) {
					continue
				}
				if *f.dst != "" {
					return ImportMapping{}, errors.New("YUNSHU_DUPLICATE_MAPPING: ambiguous CSV columns")
				}
				*f.dst = h
			}
		}
		if *f.dst == "" {
			continue
		}
		if used[*f.dst] {
			return ImportMapping{}, errors.New("YUNSHU_DUPLICATE_MAPPING: column is mapped more than once")
		}
		used[*f.dst] = true
	}
	return mapping, nil
}

// normalizeCSVDirection maps a direction cell onto the four canonical values
// (spec/domain-model.md §2.1). Exports label it in Chinese: WeChat and Alipay write
// 支出/收入 in 收/支, Alipay marks neutral rows 不计收支 and WeChat marks them "/"
// (中性交易 in its summary). A neutral row moves money between the user's own
// accounts, so it is a transfer, neither spend nor income (spec/money-and-currency.md §2).
// An empty cell returns "" so the caller infers from the sign; any other label is
// not a direction and fails the row rather than being guessed.
func normalizeCSVDirection(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(norm.NFKC.String(raw))) {
	case "", "adjustment":
		return "", true
	case "expense", "支出", "消费", "purchase", "debit", "out", "fee", "stripe_fee":
		return "expense", true
	case "income", "收入", "入账", "in", "charge", "deposit":
		return "income", true
	case "refund", "退款", "credit":
		return "refund", true
	case "transfer", "转账", "不计收支", "中性交易", "/", "payment", "payout":
		return "transfer", true
	}
	return "", false
}
func draftCSV(row []string, h []string, m ImportMapping, p ImportPreview, line int, now time.Time, legacy bool) (ImportDraft, error) {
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
		return ImportDraft{}, csvFieldError{"YUNSHU_INVALID_ARGUMENT", "occurred_at", errors.New("invalid transaction date")}
	}
	minor, err := parseAmountMinor(get(m.Amount))
	if err != nil {
		code, _ := classifyCSVFailure(err)
		return ImportDraft{}, csvFieldError{code, "amount", err}
	}
	direction, ok := normalizeCSVDirection(get(m.Direction))
	if !ok {
		return ImportDraft{}, csvFieldError{"YUNSHU_INVALID_MAPPING", "direction", errors.New("invalid direction")}
	}
	explicitDirection := direction != ""
	negative := minor < 0
	if direction == "" {
		direction = "expense"
		if minor < 0 {
			direction = "refund"
		}
	}
	if minor < 0 {
		minor = -minor
	}
	currency := strings.ToUpper(get(m.Currency))
	if currency == "" {
		currency = "CNY"
	}
	if !validCurrency(currency) {
		return ImportDraft{}, csvFieldError{"YUNSHU_INVALID_MAPPING", "currency", errors.New("invalid currency")}
	}
	merchant := get(m.Merchant)
	if merchant == "" {
		return ImportDraft{}, csvFieldError{"YUNSHU_INVALID_ARGUMENT", "merchant", errors.New("merchant is empty")}
	}
	account := get(m.Account)
	// Must mirror schema_v3.sql `CHECK (account_id GLOB 'acct_?*')` in both modes: raw
	// payment-method labels (零钱, 花呗, "/") stay in lineage_records.raw_row only.
	invalidAccount := account != "" && (!strings.HasPrefix(account, "acct_") || len(account) <= len("acct_"))
	if account == "" || invalidAccount {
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
	if negative && explicitDirection && direction != "refund" {
		e.Status, e.ConfirmedAt, e.PendingReason = "pending", nil, strp("source_conflict")
	} else if !legacy {
		e.Status, e.ConfirmedAt = "pending", nil
		e.PendingReason = strp("missing_evidence")
		if negative && !explicitDirection {
			e.PendingReason = strp("amount_inferred")
		}
		if (get(m.Account) == "" || invalidAccount) && !negative {
			e.PendingReason = strp("invalid_mapping")
		}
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
func readCSV(pathOrContent string) (string, error) {
	content := pathOrContent
	const limit = 16 << 20
	if len(content) > limit {
		return "", errors.New("CSV exceeds 16 MiB")
	}
	if !strings.ContainsAny(content, "\n\r") {
		// Existing paths may themselves contain a comma. Missing path errors stay visible.
		if _, err := os.Stat(pathOrContent); err == nil || !strings.Contains(content, ",") {
			return readCSVFile(pathOrContent)
		}
	}
	return content, nil
}

func readCSVFile(path string) (string, error) {
	const limit = 16 << 20
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return "", err
	}
	if len(b) > limit {
		return "", errors.New("CSV exceeds 16 MiB")
	}
	return string(b), nil
}

func parseCSV(q queryer, content, source, previewID string, requested ImportMapping, now time.Time, legacy bool, failures *[]RowFailure) (ImportPreview, error) {
	input := strings.TrimPrefix(content, "\ufeff")
	r := csv.NewReader(strings.NewReader(input))
	r.FieldsPerRecord = -1
	headers, err := r.Read()
	if err != nil {
		return ImportPreview{}, fmt.Errorf("CSV header: %w", err)
	}
	seenHeaders := map[string]bool{}
	for n, h := range headers {
		h = strings.TrimSpace(norm.NFKC.String(h))
		headers[n] = h
		if seenHeaders[h] {
			return ImportPreview{}, errors.New("YUNSHU_DUPLICATE_MAPPING: duplicate CSV column")
		}
		seenHeaders[h] = true
	}
	mapping, err := resolveMapping(headers, requested)
	if err != nil {
		return ImportPreview{}, err
	}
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
	p := ImportPreview{PreviewID: previewID, BatchID: "imp_" + fileHash, SourceID: source, FileHash: fileHash, Mapping: mapping, Drafts: []ImportDraft{}, Failures: []ImportFailure{}}
	if source != "src_csv_"+fileHash {
		p.BatchID = "imp_" + hashText(source+":"+fileHash)
	}
	existing := map[string]bool{}
	entries, err := entries(q, true)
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
		start := r.InputOffset()
		row, readErr := r.Read()
		raw := input[start:r.InputOffset()]
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			line := 0
			if pe, ok := readErr.(*csv.ParseError); ok {
				line = pe.StartLine
			}
			addCSVFailure(&p, failures, line, raw, "YUNSHU_CSV_ROW_INVALID", "row", readErr.Error())
			continue
		}
		lineNo, _ := r.FieldPos(0)
		if len(row) != len(headers) {
			addCSVFailure(&p, failures, lineNo, raw, "YUNSHU_INVALID_MAPPING", "columns", "column count does not match header")
			continue
		}
		d, err := draftCSV(row, headers, mapping, p, lineNo, now, legacy)
		if err != nil {
			code, field := classifyCSVFailure(err)
			addCSVFailure(&p, failures, lineNo, raw, code, field, err.Error())
			continue
		}
		key := importIdentity(d.Entry)
		if existing[key] || existing["lineage:"+d.Entry.LineageID] {
			p.DuplicateCount++
		} else if candidates[matchFingerprint(d.Entry)] {
			d.Entry = duplicateCandidate(d.Entry)
		}
		existing[key] = true
		p.Drafts = append(p.Drafts, d)
	}
	return p, nil
}

// RowFailure is the durable detailed report; the legacy adapter still emits
// only {row, reason} to avoid changing its generated binding contract.
type RowFailure struct {
	Row       int    `json:"row"`
	Locator   string `json:"locator"`
	Code      string `json:"code"`
	Field     string `json:"field"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
	RawHash   string `json:"raw_hash"`
}

func addCSVFailure(p *ImportPreview, report *[]RowFailure, line int, raw, code, field, message string) {
	p.Failures = append(p.Failures, ImportFailure{line, message})
	*report = append(*report, RowFailure{Row: line, Locator: fmt.Sprintf("csv:line:%d", line), Code: code, Field: field, Message: message, RawHash: "sha256:" + hashText(raw)})
}

func classifyCSVFailure(err error) (string, string) {
	var issue csvFieldError
	if errors.As(err, &issue) {
		return issue.code, issue.field
	}
	return "YUNSHU_INVALID_ARGUMENT", "row"
}

type csvFieldError struct {
	code, field string
	cause       error
}

func (e csvFieldError) Error() string { return e.cause.Error() }

func commitCSV(tx *sql.Tx, jobID string, p ImportPreview, now string) (ImportResult, error) {
	out := ImportResult{FailureReport: p.Failures, EntryIDs: []string{}}
	if len(p.Drafts) == 0 {
		return out, nil
	}
	var legacySourceExists bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id=?)`, p.SourceID).Scan(&legacySourceExists); err != nil {
		return ImportResult{}, err
	}
	var err error
	if _, err = tx.Exec(`INSERT INTO import_batches VALUES(?,?,?,'applied',?,0,0,?,?,?) ON CONFLICT DO NOTHING`, p.BatchID, p.SourceID, p.FileHash, len(p.Drafts)+len(p.Failures), len(p.Failures), now, now); err != nil {
		return ImportResult{}, err
	}
	start, end := p.Drafts[0].Entry.BusinessDate, p.Drafts[0].Entry.BusinessDate
	lineage, err := tx.Prepare(`SELECT l.lineage_id,EXISTS(SELECT 1 FROM ledger_entries e WHERE e.lineage_id=l.lineage_id) FROM lineage_records l WHERE l.source_id=? AND l.locator=? AND l.content_hash=?`)
	if err != nil {
		return ImportResult{}, err
	}
	defer lineage.Close()
	createLineage, err := tx.Prepare(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,?,?,?,?,?,?)`)
	if err != nil {
		return ImportResult{}, err
	}
	defer createLineage.Close()
	match, err := tx.Prepare(`SELECT EXISTS (SELECT 1 FROM ledger_entries WHERE match_fingerprint=? AND source_id<>?)`)
	if err != nil {
		return ImportResult{}, err
	}
	defer match.Close()
	insert, err := tx.Prepare(insertEntrySQL)
	if err != nil {
		return ImportResult{}, err
	}
	defer insert.Close()
	metadata, err := tx.Prepare(insertEntryMetadataSQL)
	if err != nil {
		return ImportResult{}, err
	}
	defer metadata.Close()
	seenAccounts := make(map[string]bool)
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
		var existingID string
		var replay bool
		err = lineage.QueryRow(p.SourceID, locator, rawHash).Scan(&existingID, &replay)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return ImportResult{}, err
		}
		if replay {
			out.Duplicates++
			continue
		}
		if err == nil {
			e.LineageID = existingID
		} else {
			if _, err := createLineage.Exec(e.LineageID, p.SourceID, rawHash, locator, nullable(e.MerchantName), now, d.RawRow); err != nil {
				return ImportResult{}, err
			}
		}
		if !seenAccounts[e.AccountID] {
			if _, err = tx.Exec(`INSERT INTO ledger_accounts(account_id,name,account_type,institution,currency,status,source_id) VALUES(?,?,'other',NULL,?,'active',?) ON CONFLICT(account_id) DO NOTHING`, e.AccountID, csvAccountName(e.AccountID), e.Currency, p.SourceID); err != nil {
				return ImportResult{}, err
			}
			seenAccounts[e.AccountID] = true
		}
		var candidate bool
		if err := match.QueryRow(e.MatchFingerprint, p.SourceID).Scan(&candidate); err != nil {
			return ImportResult{}, err
		}
		if candidate && e.Status != "excluded" {
			e = duplicateCandidate(e)
		}
		storedEntry := e
		storedEntry.SourceID = p.SourceID
		added, err := insertNormalizedEntry(tx, storedEntry, insert, metadata)
		if err != nil {
			return ImportResult{}, err
		}
		if added {
			out.Imported++
			out.EntryIDs = append(out.EntryIDs, e.EntryID)
			if e.Status == "pending" {
				if err := enqueueReview(tx, jobID, e, now); err != nil {
					return ImportResult{}, err
				}
				out.Pending++
			} else if e.Status == "confirmed" {
				if err := appendAudit(tx, auditEvent{trace: jobID, actor: "legacy_csv_adapter", actorType: "system", entrypoint: "import", action: "import.confirm", resource: e.EntryID, evidence: e.LineageID, after: digestJSON(e), at: now}); err != nil {
					return ImportResult{}, err
				}
			}
		} else {
			out.Duplicates++
			if e.ExternalRef != nil {
				if err := appendDuplicateEvidence(tx, e, jobID, now); err != nil {
					return ImportResult{}, err
				}
			}
		}
	}
	if _, err = tx.Exec(`INSERT INTO ledger_sources VALUES(?,'CSV 导入','csv',?,?,?,'active') ON CONFLICT(source_id) DO UPDATE SET last_success_at=excluded.last_success_at, coverage_start=excluded.coverage_start, coverage_end=excluded.coverage_end`, p.SourceID, now, start, end); err != nil {
		return ImportResult{}, err
	}
	if _, err = tx.Exec(`UPDATE import_batches SET accepted_count=accepted_count+?,duplicate_count=duplicate_count+?,finished_at=? WHERE import_batch_id=?`, out.Imported, out.Duplicates, now, p.BatchID); err != nil {
		return ImportResult{}, err
	}
	// The compatibility INSERT trigger does not update an existing normalized
	// source. Publish freshness on its first legacy write without replacing metadata.
	if !legacySourceExists {
		if _, err = tx.Exec(`UPDATE source SET last_success_at=?,coverage_start=?,coverage_end=?,status='active' WHERE source_id=? AND last_success_at IS NULL`, now, start, end, p.SourceID); err != nil {
			return ImportResult{}, err
		}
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
