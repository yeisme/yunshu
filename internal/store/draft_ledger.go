package store

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"yunshu/internal/model"
)

const ledgerDraftTool = "yunshu.ledger.draft"

type draftTool struct{ permission, target string }

// Catalogue: design/agent-integration.md §2.2. Recognition does not imply
// activation. Only ledger.draft has an enabled local writer in this release.
var draftTools = map[string]draftTool{
	"yunshu.ledger.query":                 {"R", ""},
	ledgerDraftTool:                       {"D", "ledger_entry"},
	"yunshu.ledger.confirm":               {"C", "ledger_entry"},
	"yunshu.ledger.reverse":               {"C", "ledger_entry"},
	"yunshu.subscriptions.list":           {"R", ""},
	"yunshu.subscriptions.draft_change":   {"D", "subscription"},
	"yunshu.subscriptions.confirm_change": {"C", "subscription"},
	"yunshu.anomalies.list":               {"R", ""},
	"yunshu.anomalies.triage_draft":       {"D", "anomaly"},
	"yunshu.anomalies.confirm_triage":     {"C", "anomaly"},
	"yunshu.amortization.preview":         {"R", ""},
	"yunshu.amortization.draft_apply":     {"D", "ledger_entry"},
	"yunshu.investments.positions":        {"R", ""},
	"yunshu.investments.reconcile_draft":  {"D", ""},
	"yunshu.reports.generate":             {"R", ""},
	"yunshu.audit.query":                  {"R", ""},
}

type LedgerDraftPayload struct {
	IdempotencyKey string   `json:"idempotency_key,omitempty"`
	OccurredAt     string   `json:"occurred_at"`
	Currency       string   `json:"currency"`
	AmountMinor    *int64   `json:"amount_minor"`
	Direction      string   `json:"direction"`
	AccountID      string   `json:"account_id"`
	CategoryID     *string  `json:"category_id,omitempty"`
	Merchant       *string  `json:"merchant,omitempty"`
	Note           *string  `json:"note,omitempty"`
	SourceRef      string   `json:"source_ref,omitempty"`
	Confidence     *float64 `json:"confidence,omitempty"`
}

// Decode only the allowed wire fields, including duplicate-key rejection. The
// canonical representation hashes typed values, so object ordering/spacing
// cannot mint another draft. The client key itself is not a business field.
func parseLedgerDraft(raw json.RawMessage) (LedgerDraftPayload, json.RawMessage, error) {
	var p LedgerDraftPayload
	invalid := func(reason string) (LedgerDraftPayload, json.RawMessage, error) {
		return p, nil, fmt.Errorf("%w: %s", ErrDraftInvalid, reason)
	}
	if len(raw) > 16<<10 || !uniqueDraftFields(raw) {
		return invalid("expected a single unambiguous JSON object of at most 16 KiB")
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&p); err != nil {
		return invalid(err.Error())
	}
	at, err := time.Parse(time.RFC3339Nano, p.OccurredAt)
	if err != nil || at.Year() < 1 {
		return invalid("occurred_at must be RFC3339 with offset")
	}
	if p.AmountMinor == nil || *p.AmountMinor < 0 || !validCurrency(p.Currency) {
		return invalid("a non-negative integer amount and currency are required")
	}
	switch p.Direction {
	case "expense", "income", "refund", "transfer":
	default:
		return invalid("unsupported ledger direction")
	}
	if !draftRef(p.AccountID, "acct_") || (p.CategoryID != nil && !draftRef(*p.CategoryID, "cat_")) {
		return invalid("invalid account or category ID")
	}
	if p.Confidence != nil && (*p.Confidence < 0 || *p.Confidence > 1) {
		return invalid("confidence must be within [0,1]")
	}
	if len(p.SourceRef) > 512 || (p.Merchant != nil && len(*p.Merchant) > 512) || (p.Note != nil && len(*p.Note) > 4096) {
		return invalid("metadata too long")
	}
	if p.IdempotencyKey != "" && !validDraftKey(p.IdempotencyKey) {
		return invalid("idempotency_key must have 16–200 printable ASCII characters")
	}
	stored := p
	stored.IdempotencyKey = ""
	out, err := json.Marshal(stored)
	return p, out, err
}

func uniqueDraftFields(raw []byte) bool {
	d := json.NewDecoder(bytes.NewReader(raw))
	head, err := d.Token()
	if err != nil || head != json.Delim('{') {
		return false
	}
	seen := map[string]bool{}
	for d.More() {
		field, err := d.Token()
		if err != nil {
			return false
		}
		name, ok := field.(string)
		if !ok || strings.ToLower(name) != name || seen[name] {
			return false
		}
		seen[name] = true
		var value json.RawMessage
		if err = d.Decode(&value); err != nil {
			return false
		}
	}
	if _, err = d.Token(); err != nil {
		return false
	}
	_, err = d.Token()
	return err == io.EOF
}

func validDraftKey(key string) bool {
	if len(key) < 16 || len(key) > 200 {
		return false
	}
	for _, c := range key {
		if c < 33 || c > 126 {
			return false
		}
	}
	return true
}

func draftRef(id, prefix string) bool {
	return strings.HasPrefix(id, prefix) && len(id) > len(prefix) && len(id) <= 200 && strings.TrimSpace(id) == id
}

type ledgerTargetSnapshot struct {
	AccountID, AccountName, Currency, AccountType, AccountStatus string
	CategoryID, CategoryName, CategoryKind, CategoryStatus       string
}

func ledgerDraftTarget(tx *sql.Tx, p LedgerDraftPayload, now time.Time) (ledgerTargetSnapshot, error) {
	var target ledgerTargetSnapshot
	at, _ := time.Parse(time.RFC3339Nano, p.OccurredAt)
	if at.After(now) {
		return target, fmt.Errorf("%w: future ledger entry", ErrDraftInvalid)
	}
	err := tx.QueryRow(`SELECT account_id,name,currency,account_type,status FROM account WHERE account_id=?`, p.AccountID).Scan(&target.AccountID, &target.AccountName, &target.Currency, &target.AccountType, &target.AccountStatus)
	if errors.Is(err, sql.ErrNoRows) {
		return target, ErrDraftNotFound
	}
	if err != nil {
		return target, err
	}
	if target.AccountStatus != "active" || target.Currency != p.Currency {
		return target, fmt.Errorf("%w: account inactive or currency differs", ErrDraftInvalid)
	}
	if p.CategoryID != nil {
		err = tx.QueryRow(`SELECT category_id,name,kind,status FROM category WHERE category_id=?`, *p.CategoryID).Scan(&target.CategoryID, &target.CategoryName, &target.CategoryKind, &target.CategoryStatus)
		if errors.Is(err, sql.ErrNoRows) {
			return target, ErrDraftNotFound
		}
		if err != nil {
			return target, err
		}
		kind := p.Direction
		if kind == "refund" {
			kind = "expense"
		}
		if target.CategoryStatus != "active" || target.CategoryKind != kind {
			return target, fmt.Errorf("%w: category inactive or incompatible with direction", ErrDraftInvalid)
		}
	}
	e := p.entry()
	var duplicate bool
	// A matching fingerprint is normally just a candidate. For this automatic
	// proposal path, refuse the exact account/time match and route it to a human.
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE match_fingerprint=? AND account_id=? AND occurred_at_epoch_ms=? AND status NOT IN ('excluded','voided'))`, matchFingerprint(e), p.AccountID, at.UnixMilli()).Scan(&duplicate); err != nil {
		return target, err
	}
	if duplicate {
		return target, ErrDraftDuplicate
	}
	return target, nil
}

func checkDraftTarget(tx *sql.Tx, r draftRecord, now time.Time) (LedgerDraftPayload, error) {
	if r.ToolName != ledgerDraftTool || r.TargetKind != "ledger_entry" || r.Actor.Permission != "D" {
		return LedgerDraftPayload{}, ErrDraftPermission
	}
	input, _, err := parseLedgerDraft(r.Payload)
	if err != nil {
		return input, err
	}
	target, err := ledgerDraftTarget(tx, input, now)
	if errors.Is(err, ErrDraftNotFound) || errors.Is(err, ErrDraftInvalid) {
		return input, ErrRevisionConflict
	}
	if err != nil {
		return input, err
	}
	if digestJSON(target) != r.targetHash {
		return input, ErrRevisionConflict
	}
	return input, nil
}

func (p LedgerDraftPayload) entry() model.LedgerEntry {
	at, _ := time.Parse(time.RFC3339Nano, p.OccurredAt)
	return model.LedgerEntry{OccurredAt: p.OccurredAt, BusinessDate: at.In(model.Shanghai).Format(time.DateOnly), OccurredAtEpochMS: at.UnixMilli(), AmountMinor: *p.AmountMinor, Currency: p.Currency, Direction: p.Direction, AccountID: p.AccountID, CategoryID: p.CategoryID, MerchantName: p.Merchant, Note: p.Note}
}

func applyLedgerDraft(tx *sql.Tx, r draftRecord, p LedgerDraftPayload, now time.Time) (DraftReceipt, error) {
	stamp := nowText(now)
	e := p.entry()
	e.EntryID = "led_" + r.ID
	e.LineageID = "lin_" + r.ID
	e.Status, e.ConfirmedAt, e.Revision = "confirmed", &stamp, 1
	// A manual source attests only this business day, not a continuous range
	// between separate Agent entries. The legacy projection stays available.
	e.SourceID = "src_agent_manual_" + e.BusinessDate
	e.SourceRefs = []string{e.SourceID}
	e.DedupeKey = dedupeKey(e.SourceID, e)
	if _, err := tx.Exec(`INSERT INTO ledger_sources VALUES(?,'人工确认的 Agent 记账','manual',?,?,?,'active') ON CONFLICT(source_id) DO NOTHING`, e.SourceID, stamp, e.BusinessDate, e.BusinessDate); err != nil {
		return DraftReceipt{}, err
	}
	if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,?,?,?,?,?,?)`, e.LineageID, e.SourceID, hashText(string(r.Payload)), r.ID, nullable(e.MerchantName), stamp, string(r.Payload)); err != nil {
		return DraftReceipt{}, err
	}
	added, err := insertEntry(tx, e)
	if err != nil {
		return DraftReceipt{}, err
	}
	if !added {
		return DraftReceipt{}, ErrDraftDuplicate
	}
	receipt := DraftReceipt{ID: "receipt_" + model.NewRequestID(), DraftID: r.ID, EntryID: e.EntryID, AuditID: "aud_" + model.NewRequestID(), Status: e.Status, Revision: e.Revision}
	refs := []string{e.LineageID}
	if p.SourceRef != "" {
		refs = append(refs, p.SourceRef)
	}
	evidence, err := json.Marshal(refs)
	if err != nil {
		return DraftReceipt{}, err
	}
	if err = appendAudit(tx, auditEvent{id: receipt.AuditID, trace: r.ID, actor: r.Actor.ID, actorType: r.Actor.Type, entrypoint: r.Actor.Entrypoint, action: "agent_draft.commit", resource: e.EntryID, evidenceRefs: string(evidence), before: digestJSON(nil), after: digestJSON(e), revision: r.ticketRevision, key: r.IdempotencyKey, at: stamp}); err != nil {
		return DraftReceipt{}, err
	}
	return receipt, nil
}
