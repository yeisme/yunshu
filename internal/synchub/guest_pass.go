package synchub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	GuestPassHeaderName     = "X-Yunshu-Guest-Pass"
	DefaultGuestPassTTLHour = 24
	MaxGuestPassTTLHours    = 24 * 90 // 90 days
	RedactedPlaceholder     = "[redacted]"
)

var cardDigitsPattern = regexp.MustCompile(`\d{4,}`)

// GuestPassRedaction mirrors web/src/lib/remote-auth.ts GuestPassRedaction.
type GuestPassRedaction struct {
	MaskMerchant   *bool `json:"mask_merchant,omitempty"`
	MaskNotes      *bool `json:"mask_notes,omitempty"`
	MaskCardDigits *bool `json:"mask_card_digits,omitempty"`
}

// GuestPassRedactionView is the concrete redaction policy returned in responses.
type GuestPassRedactionView struct {
	MaskMerchant   bool `json:"mask_merchant"`
	MaskNotes      bool `json:"mask_notes"`
	MaskCardDigits bool `json:"mask_card_digits"`
}

// GuestPass is the redacted, owner-visible representation of a scoped guest pass.
// Plaintext token and SHA-256 hash are never included.
type GuestPass struct {
	PassID              string                 `json:"pass_id"`
	Label               string                 `json:"label"`
	ProfileID           string                 `json:"profile_id"`
	AccountIDs          []string               `json:"account_ids"`
	Redaction           GuestPassRedactionView `json:"redaction"`
	RedactMerchants     bool                   `json:"redact_merchants"`
	RedactNotes         bool                   `json:"redact_notes"`
	RedactCardDigits    bool                   `json:"redact_card_digits"`
	RedactAccountDigits bool                   `json:"redact_account_digits"`
	AllowedZones        []string               `json:"allowed_zones"`
	MaxUses             int                    `json:"max_uses"`
	UseCount            int                    `json:"use_count"`
	UsedCount           int                    `json:"used_count"`
	Status              string                 `json:"status"`
	CreatedAt           string                 `json:"created_at"`
	ExpiresAt           string                 `json:"expires_at"`
	LastUsedAt          string                 `json:"last_used_at,omitempty"`
	RevokedAt           string                 `json:"revoked_at,omitempty"`
}

// CreateGuestPassRequest is accepted by POST /v1/guest-passes.
type CreateGuestPassRequest struct {
	Label               string              `json:"label"`
	ProfileID           string              `json:"profile_id,omitempty"`
	AccountIDs          []string            `json:"account_ids,omitempty"`
	TTLHours            *int                `json:"ttl_hours,omitempty"`
	ExpiresAt           string              `json:"expires_at,omitempty"`
	MaxUses             int                 `json:"max_uses,omitempty"`
	Redaction           *GuestPassRedaction `json:"redaction,omitempty"`
	RedactMerchants     *bool               `json:"redact_merchants,omitempty"`
	RedactNotes         *bool               `json:"redact_notes,omitempty"`
	RedactCardDigits    *bool               `json:"redact_card_digits,omitempty"`
	RedactAccountDigits *bool               `json:"redact_account_digits,omitempty"`
	AllowedZones        []string            `json:"allowed_zones,omitempty"`
}

// CreateGuestPassResponse carries the one-time plaintext ysg_* token.
type CreateGuestPassResponse struct {
	GuestPass
	Token    string `json:"token"`
	ShareURL string `json:"share_url,omitempty"`
}

// GuestCurrencyTotal holds per-currency int64 minor totals for /v1/guest/summary.
type GuestCurrencyTotal struct {
	ExpenseMinor int64 `json:"expense_minor"`
	IncomeMinor  int64 `json:"income_minor"`
	EntryCount   int   `json:"entry_count"`
}

// GuestAccountSummary is a redacted account projection for /v1/guest/summary.
type GuestAccountSummary struct {
	AccountID   string `json:"account_id"`
	Name        string `json:"name"`
	AccountType string `json:"account_type"`
	Currency    string `json:"currency"`
	Last4       string `json:"last4,omitempty"`
	Status      string `json:"status"`
}

// GuestSummaryResponse is returned by GET /v1/guest/summary.
type GuestSummaryResponse struct {
	PassID            string                        `json:"pass_id"`
	PassLabel         string                        `json:"pass_label"`
	ProfileID         string                        `json:"profile_id"`
	AccountIDs        []string                      `json:"account_ids"`
	TotalExpenseMinor int64                         `json:"total_expense_minor"`
	TotalIncomeMinor  int64                         `json:"total_income_minor"`
	NetMinor          int64                         `json:"net_minor"`
	EntryCount        int                           `json:"entry_count"`
	CurrencyTotals    map[string]GuestCurrencyTotal `json:"currency_totals"`
	Accounts          []GuestAccountSummary         `json:"accounts"`
	Redaction         GuestPassRedactionView        `json:"redaction"`
	RemainingUses     *int                          `json:"remaining_uses,omitempty"`
	AsOf              string                        `json:"as_of"`
}

// GuestEntryItem is a redacted read-only ledger entry projection for /v1/guest/entries.
type GuestEntryItem struct {
	EntryID      string  `json:"entry_id"`
	OccurredAt   string  `json:"occurred_at"`
	BusinessDate string  `json:"business_date"`
	AmountMinor  int64   `json:"amount_minor"`
	Currency     string  `json:"currency"`
	Direction    string  `json:"direction"`
	AccountID    string  `json:"account_id"`
	CategoryID   *string `json:"category_id,omitempty"`
	MerchantName string  `json:"merchant_name"`
	Note         string  `json:"note"`
	Status       string  `json:"status"`
}

// GuestEntriesResponse is returned by GET /v1/guest/entries.
type GuestEntriesResponse struct {
	PassID        string                 `json:"pass_id"`
	ProfileID     string                 `json:"profile_id"`
	Entries       []GuestEntryItem       `json:"entries"`
	Total         int                    `json:"total"`
	NextCursor    *string                `json:"next_cursor"`
	Redaction     GuestPassRedactionView `json:"redaction"`
	RemainingUses *int                   `json:"remaining_uses,omitempty"`
}

// GuestPassConfig configures GuestPassManager.
type GuestPassConfig struct {
	Store          *HubStore
	Broker         *EventBroker
	Clock          func() time.Time
	Sentinel       *Sentinel
	LedgerProvider LedgerProviderFunc
}

// GuestPassManager manages scoped read-only guest passes (/v1/guest-passes/* & /v1/guest/*).
type GuestPassManager struct {
	store          *HubStore
	broker         *EventBroker
	clock          func() time.Time
	sentinel       *Sentinel
	ledgerProvider LedgerProviderFunc
}

// NewGuestPassManager constructs a GuestPassManager.
func NewGuestPassManager(cfg GuestPassConfig) *GuestPassManager {
	return &GuestPassManager{
		store:          cfg.Store,
		broker:         cfg.Broker,
		clock:          cfg.Clock,
		sentinel:       cfg.Sentinel,
		ledgerProvider: cfg.LedgerProvider,
	}
}

func (m *GuestPassManager) nowShanghai() time.Time {
	return m.clock().In(model.Shanghai)
}

// CreatePass issues a new ysg_* guest pass and persists ONLY its SHA-256 hash.
func (m *GuestPassManager) CreatePass(ctx context.Context, req CreateGuestPassRequest, deviceID string) (CreateGuestPassResponse, error) {
	label := strings.TrimSpace(req.Label)
	if n := utf8.RuneCountInString(label); n < 1 || n > 64 {
		return CreateGuestPassResponse{}, fmt.Errorf("%w: label must be 1-64 characters", ErrInvalidArgument)
	}
	prof, err := ValidateProfileID(req.ProfileID)
	if err != nil {
		return CreateGuestPassResponse{}, err
	}
	if req.MaxUses < 0 {
		return CreateGuestPassResponse{}, fmt.Errorf("%w: max_uses must be >= 0", ErrInvalidArgument)
	}

	now := m.nowShanghai()
	var expiresAt time.Time
	if rawExp := strings.TrimSpace(req.ExpiresAt); rawExp != "" {
		parsed, perr := time.Parse(time.RFC3339, rawExp)
		if perr != nil {
			return CreateGuestPassResponse{}, fmt.Errorf("%w: expires_at must be RFC3339", ErrInvalidArgument)
		}
		if !parsed.After(now) {
			return CreateGuestPassResponse{}, fmt.Errorf("%w: expires_at must be in the future", ErrInvalidArgument)
		}
		expiresAt = parsed.In(model.Shanghai)
	} else {
		ttlHours := DefaultGuestPassTTLHour
		if req.TTLHours != nil {
			ttlHours = *req.TTLHours
		}
		if ttlHours < 1 || ttlHours > MaxGuestPassTTLHours {
			return CreateGuestPassResponse{}, fmt.Errorf("%w: ttl_hours must be 1-%d", ErrInvalidArgument, MaxGuestPassTTLHours)
		}
		expiresAt = now.Add(time.Duration(ttlHours) * time.Hour)
	}

	allowedZones, err := normalizeNetworkZones(req.AllowedZones)
	if err != nil {
		return CreateGuestPassResponse{}, err
	}

	redactMerchants := true
	redactNotes := true
	redactCardDigits := true
	if req.Redaction != nil {
		if req.Redaction.MaskMerchant != nil {
			redactMerchants = *req.Redaction.MaskMerchant
		}
		if req.Redaction.MaskNotes != nil {
			redactNotes = *req.Redaction.MaskNotes
		}
		if req.Redaction.MaskCardDigits != nil {
			redactCardDigits = *req.Redaction.MaskCardDigits
		}
	}
	if req.RedactMerchants != nil {
		redactMerchants = *req.RedactMerchants
	}
	if req.RedactNotes != nil {
		redactNotes = *req.RedactNotes
	}
	if req.RedactCardDigits != nil {
		redactCardDigits = *req.RedactCardDigits
	}
	if req.RedactAccountDigits != nil {
		redactCardDigits = *req.RedactAccountDigits
	}

	acctIDs := make([]string, 0, len(req.AccountIDs))
	seenAcct := make(map[string]bool, len(req.AccountIDs))
	for _, raw := range req.AccountIDs {
		id := strings.TrimSpace(raw)
		if id != "" && !seenAcct[id] {
			seenAcct[id] = true
			acctIDs = append(acctIDs, id)
		}
	}

	rawTok, err := RandomToken(32)
	if err != nil {
		return CreateGuestPassResponse{}, err
	}
	passID, err := RandomPrefixedID("gsp_")
	if err != nil {
		return CreateGuestPassResponse{}, err
	}

	acctJSON, _ := json.Marshal(acctIDs)
	zonesJSON, _ := json.Marshal(allowedZones)
	createdStr := now.Format(time.RFC3339)
	expiresStr := expiresAt.Format(time.RFC3339)

	if _, err := m.store.db.ExecContext(ctx, `
		INSERT INTO guest_passes (
			pass_id, label, token_hash, profile_id, account_ids_json,
			redact_merchants, redact_notes, redact_card_digits,
			max_uses, use_count, allowed_zones_json, created_by_device_id,
			status, expires_at, last_used_at, last_ip, revoked_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, '', '', '', ?)`,
		passID, label, HashToken(rawTok), prof, string(acctJSON),
		boolToInt(redactMerchants), boolToInt(redactNotes), boolToInt(redactCardDigits),
		req.MaxUses, string(zonesJSON), deviceID, expiresStr, createdStr,
	); err != nil {
		return CreateGuestPassResponse{}, err
	}

	gp := GuestPass{
		PassID:     passID,
		Label:      label,
		ProfileID:  prof,
		AccountIDs: acctIDs,
		Redaction: GuestPassRedactionView{
			MaskMerchant:   redactMerchants,
			MaskNotes:      redactNotes,
			MaskCardDigits: redactCardDigits,
		},
		RedactMerchants:     redactMerchants,
		RedactNotes:         redactNotes,
		RedactCardDigits:    redactCardDigits,
		RedactAccountDigits: redactCardDigits,
		AllowedZones:        allowedZones,
		MaxUses:             req.MaxUses,
		UseCount:            0,
		UsedCount:           0,
		Status:              "active",
		CreatedAt:           createdStr,
		ExpiresAt:           expiresStr,
	}
	return CreateGuestPassResponse{
		GuestPass: gp,
		Token:     GuestPassPrefix + rawTok,
		ShareURL:  "/v1/guest/summary",
	}, nil
}

// ListPasses returns all guest passes (redacted, never containing secrets or hashes).
func (m *GuestPassManager) ListPasses(ctx context.Context) ([]GuestPass, error) {
	now := m.nowShanghai()
	rows, err := m.store.db.QueryContext(ctx, `
		SELECT pass_id, label, profile_id, account_ids_json,
		       redact_merchants, redact_notes, redact_card_digits,
		       max_uses, use_count, allowed_zones_json, status,
		       expires_at, last_used_at, revoked_at, created_at
		FROM guest_passes
		ORDER BY created_at DESC, pass_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]GuestPass, 0, 8)
	for rows.Next() {
		var gp GuestPass
		var acctJSON, zonesJSON string
		var rMerch, rNotes, rCard int
		if err := rows.Scan(
			&gp.PassID, &gp.Label, &gp.ProfileID, &acctJSON,
			&rMerch, &rNotes, &rCard,
			&gp.MaxUses, &gp.UseCount, &zonesJSON, &gp.Status,
			&gp.ExpiresAt, &gp.LastUsedAt, &gp.RevokedAt, &gp.CreatedAt,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(acctJSON), &gp.AccountIDs)
		if gp.AccountIDs == nil {
			gp.AccountIDs = []string{}
		}
		_ = json.Unmarshal([]byte(zonesJSON), &gp.AllowedZones)
		if len(gp.AllowedZones) == 0 {
			gp.AllowedZones = append([]string(nil), allNetworkZones...)
		}
		gp.RedactMerchants = rMerch != 0
		gp.RedactNotes = rNotes != 0
		gp.RedactCardDigits = rCard != 0
		gp.RedactAccountDigits = gp.RedactCardDigits
		gp.Redaction = GuestPassRedactionView{
			MaskMerchant:   gp.RedactMerchants,
			MaskNotes:      gp.RedactNotes,
			MaskCardDigits: gp.RedactCardDigits,
		}
		gp.UsedCount = gp.UseCount
		if gp.Status == "active" {
			if exp, perr := time.Parse(time.RFC3339, gp.ExpiresAt); perr != nil || !now.Before(exp) {
				gp.Status = "expired"
			} else if gp.MaxUses > 0 && gp.UseCount >= gp.MaxUses {
				gp.Status = "exhausted"
			}
		}
		out = append(out, gp)
	}
	return out, rows.Err()
}

// RevokePass immediately revokes a guest pass.
func (m *GuestPassManager) RevokePass(ctx context.Context, passID string) error {
	nowStr := m.nowShanghai().Format(time.RFC3339)
	res, err := m.store.db.ExecContext(ctx, `
		UPDATE guest_passes SET status = 'revoked', revoked_at = ?
		WHERE pass_id = ? AND status = 'active'`, nowStr, strings.TrimSpace(passID))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// authenticateAndConsumeGuestPass validates a ysg_* token, checks network zone &
// Sentinel policy, verifies expiry & max_uses, and atomically increments use_count.
func (m *GuestPassManager) authenticateAndConsumeGuestPass(ctx context.Context, rawToken, clientIP, action string) (GuestPass, error) {
	tok := strings.TrimSpace(rawToken)
	if !strings.HasPrefix(tok, GuestPassPrefix) {
		return GuestPass{}, ErrAuthInvalid
	}
	secret := strings.TrimPrefix(tok, GuestPassPrefix)
	if len(secret) != 43 {
		return GuestPass{}, ErrAuthInvalid
	}

	now := m.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	zone := ClassifyNetworkZone(clientIP)

	tx, err := m.store.db.BeginTx(ctx, nil)
	if err != nil {
		return GuestPass{}, err
	}
	defer tx.Rollback()

	var gp GuestPass
	var acctJSON, zonesJSON string
	var rMerch, rNotes, rCard int
	err = tx.QueryRowContext(ctx, `
		SELECT pass_id, label, profile_id, account_ids_json,
		       redact_merchants, redact_notes, redact_card_digits,
		       max_uses, use_count, allowed_zones_json, status,
		       expires_at, last_used_at, revoked_at, created_at
		FROM guest_passes
		WHERE token_hash = ?`, HashToken(secret)).Scan(
		&gp.PassID, &gp.Label, &gp.ProfileID, &acctJSON,
		&rMerch, &rNotes, &rCard,
		&gp.MaxUses, &gp.UseCount, &zonesJSON, &gp.Status,
		&gp.ExpiresAt, &gp.LastUsedAt, &gp.RevokedAt, &gp.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return GuestPass{}, ErrAuthInvalid
	}
	if err != nil {
		return GuestPass{}, err
	}

	_ = json.Unmarshal([]byte(acctJSON), &gp.AccountIDs)
	if gp.AccountIDs == nil {
		gp.AccountIDs = []string{}
	}
	_ = json.Unmarshal([]byte(zonesJSON), &gp.AllowedZones)
	if len(gp.AllowedZones) == 0 {
		gp.AllowedZones = append([]string(nil), allNetworkZones...)
	}
	gp.RedactMerchants = rMerch != 0
	gp.RedactNotes = rNotes != 0
	gp.RedactCardDigits = rCard != 0
	gp.RedactAccountDigits = gp.RedactCardDigits
	gp.Redaction = GuestPassRedactionView{
		MaskMerchant:   gp.RedactMerchants,
		MaskNotes:      gp.RedactNotes,
		MaskCardDigits: gp.RedactCardDigits,
	}

	if gp.Status != "active" {
		return GuestPass{}, ErrGuestExpired
	}
	exp, perr := time.Parse(time.RFC3339, gp.ExpiresAt)
	if perr != nil || !now.Before(exp) {
		_, _ = tx.ExecContext(ctx, `UPDATE guest_passes SET status = 'expired' WHERE pass_id = ? AND status = 'active'`, gp.PassID)
		_ = tx.Commit()
		return GuestPass{}, ErrGuestExpired
	}
	if gp.MaxUses > 0 && gp.UseCount >= gp.MaxUses {
		_, _ = tx.ExecContext(ctx, `UPDATE guest_passes SET status = 'expired' WHERE pass_id = ? AND status = 'active'`, gp.PassID)
		_ = tx.Commit()
		return GuestPass{}, ErrGuestExpired
	}
	if len(gp.AllowedZones) > 0 && !slices.Contains(gp.AllowedZones, zone) {
		return GuestPass{}, fmt.Errorf("%w: guest pass is not allowed in network zone %q", ErrNetworkPolicyDenied, zone)
	}

	// Atomically increment use_count while verifying active & max_uses bound.
	res, err := tx.ExecContext(ctx, `
		UPDATE guest_passes
		SET use_count = use_count + 1, last_used_at = ?, last_ip = ?
		WHERE pass_id = ? AND status = 'active' AND (max_uses = 0 OR use_count < max_uses)`,
		nowStr, clientIP, gp.PassID,
	)
	if err != nil {
		return GuestPass{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		_, _ = tx.ExecContext(ctx, `UPDATE guest_passes SET status = 'expired' WHERE pass_id = ? AND status = 'active'`, gp.PassID)
		_ = tx.Commit()
		return GuestPass{}, ErrGuestExpired
	}
	if err := tx.Commit(); err != nil {
		return GuestPass{}, err
	}

	gp.UseCount++
	gp.UsedCount = gp.UseCount
	gp.LastUsedAt = nowStr

	if m.sentinel != nil {
		p := &Principal{
			Kind:        PrincipalGuestPass,
			SubjectID:   gp.PassID,
			ActorLabel:  gp.Label,
			NetworkZone: zone,
			ClientIP:    clientIP,
		}
		if err := m.sentinel.Evaluate(ctx, p, action, clientIP); err != nil {
			return GuestPass{}, err
		}
	}
	return gp, nil
}

func extractGuestToken(r *http.Request) (string, bool) {
	if raw, ok := extractBearerRaw(r); ok {
		return raw, true
	}
	if h := strings.TrimSpace(r.Header.Get(GuestPassHeaderName)); h != "" {
		return h, true
	}
	return "", false
}

func redactCardDigits(s string) string {
	return cardDigitsPattern.ReplaceAllString(s, "****")
}

func remainingUsesPtr(gp GuestPass) *int {
	if gp.MaxUses <= 0 {
		return nil
	}
	rem := gp.MaxUses - gp.UseCount
	if rem < 0 {
		rem = 0
	}
	return &rem
}

// ServeOwnerHTTP handles /v1/guest-passes and /v1/guest-passes/{id}/revoke (Owner device_session only).
func (m *GuestPassManager) ServeOwnerHTTP(w http.ResponseWriter, r *http.Request, h *Handler) {
	p, ok := authenticateOwnerSession(h, w, r)
	if !ok {
		return
	}
	path := r.URL.Path
	switch {
	case path == "/v1/guest-passes":
		switch r.Method {
		case http.MethodGet:
			list, err := m.ListPasses(r.Context())
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusOK, map[string]any{"passes": list})
		case http.MethodPost:
			var req CreateGuestPassRequest
			if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
				return
			}
			created, err := m.CreatePass(r.Context(), req, p.DeviceID)
			if err != nil {
				writeMappedError(w, err)
				return
			}
			WriteJSON(w, http.StatusCreated, created)
		default:
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		}

	case strings.HasPrefix(path, "/v1/guest-passes/") && strings.HasSuffix(path, "/revoke"):
		if r.Method != http.MethodPost {
			WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
			return
		}
		id := strings.TrimSuffix(strings.TrimPrefix(path, "/v1/guest-passes/"), "/revoke")
		if id == "" || strings.Contains(id, "/") {
			WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid pass_id")
			return
		}
		if err := m.RevokePass(r.Context(), id); err != nil {
			writeMappedError(w, err)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "pass_id": id, "status": "revoked"})

	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown guest-passes endpoint")
	}
}

// ServeGuestHTTP handles strictly read-only GET /v1/guest/summary and GET /v1/guest/entries.
func (m *GuestPassManager) ServeGuestHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "guest endpoints are strictly read-only (GET only)")
		return
	}
	if m.ledgerProvider == nil {
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for guest projections")
		return
	}
	ledgerApp, _, err := m.ledgerProvider(r.Context())
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if ledgerApp == nil {
		WriteError(w, http.StatusServiceUnavailable, CodeHostLedgerRequired, "host ledger DB is required for guest projections")
		return
	}

	rawTok, hasTok := extractGuestToken(r)
	if !hasTok || !strings.HasPrefix(rawTok, GuestPassPrefix) {
		WriteError(w, http.StatusUnauthorized, CodeAuthInvalid, "guest pass token (ysg_*) is required")
		return
	}

	switch r.URL.Path {
	case "/v1/guest/summary":
		gp, err := m.authenticateAndConsumeGuestPass(r.Context(), rawTok, ClientIP(r), "guest:summary")
		if err != nil {
			writeSentinelError(w, err)
			return
		}
		m.handleGuestSummary(w, r, ledgerApp, gp)

	case "/v1/guest/entries":
		// Validate requested account_id BEFORE consuming a use if out-of-scope? Or authenticate first:
		gp, err := m.authenticateAndConsumeGuestPass(r.Context(), rawTok, ClientIP(r), "guest:entries")
		if err != nil {
			writeSentinelError(w, err)
			return
		}
		m.handleGuestEntries(w, r, ledgerApp, gp)

	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown guest endpoint")
	}
}

func (m *GuestPassManager) handleGuestSummary(w http.ResponseWriter, r *http.Request, a *app.App, gp GuestPass) {
	q := app.EntryQuery{
		From:       strings.TrimSpace(r.URL.Query().Get("from")),
		To:         strings.TrimSpace(r.URL.Query().Get("to")),
		Status:     "confirmed",
		AccountIDs: gp.AccountIDs,
		PageSize:   100,
	}
	entriesRes, err := a.QueryEntries(r.Context(), q)
	if err != nil {
		writeMappedError(w, mapLedgerErrToSyncHub(err))
		return
	}

	var totalExp, totalInc int64
	currTotals := make(map[string]GuestCurrencyTotal)
	for _, item := range entriesRes.Items {
		ct := currTotals[item.Currency]
		ct.EntryCount++
		switch item.Direction {
		case "expense":
			totalExp += item.AmountMinor
			ct.ExpenseMinor += item.AmountMinor
		case "income":
			totalInc += item.AmountMinor
			ct.IncomeMinor += item.AmountMinor
		}
		currTotals[item.Currency] = ct
	}

	acctsPayload, _ := a.ListAccounts(r.Context(), app.ListAccountsQuery{})
	accounts := make([]GuestAccountSummary, 0, len(acctsPayload.Items))
	for _, acct := range acctsPayload.Items {
		if len(gp.AccountIDs) > 0 && !slices.Contains(gp.AccountIDs, acct.AccountID) {
			continue
		}
		name := acct.Name
		last4 := ""
		if acct.Last4 != nil {
			last4 = *acct.Last4
		}
		if gp.RedactCardDigits {
			name = redactCardDigits(name)
			if last4 != "" {
				last4 = RedactedPlaceholder
			}
		}
		accounts = append(accounts, GuestAccountSummary{
			AccountID:   acct.AccountID,
			Name:        name,
			AccountType: acct.AccountType,
			Currency:    acct.Currency,
			Last4:       last4,
			Status:      acct.Status,
		})
	}

	WriteJSON(w, http.StatusOK, GuestSummaryResponse{
		PassID:            gp.PassID,
		PassLabel:         gp.Label,
		ProfileID:         gp.ProfileID,
		AccountIDs:        gp.AccountIDs,
		TotalExpenseMinor: totalExp,
		TotalIncomeMinor:  totalInc,
		NetMinor:          totalInc - totalExp,
		EntryCount:        entriesRes.Total,
		CurrencyTotals:    currTotals,
		Accounts:          accounts,
		Redaction:         gp.Redaction,
		RemainingUses:     remainingUsesPtr(gp),
		AsOf:              m.nowShanghai().Format(time.RFC3339),
	})
}

func (m *GuestPassManager) handleGuestEntries(w http.ResponseWriter, r *http.Request, a *app.App, gp GuestPass) {
	query := r.URL.Query()
	effectiveAccounts := append([]string(nil), gp.AccountIDs...)
	if reqAcct := strings.TrimSpace(query.Get("account_id")); reqAcct != "" {
		if len(gp.AccountIDs) > 0 && !slices.Contains(gp.AccountIDs, reqAcct) {
			WriteError(w, http.StatusForbidden, CodeScopeDenied, "requested account_id is outside guest pass scope")
			return
		}
		effectiveAccounts = []string{reqAcct}
	}

	pageSize := 50
	if raw := strings.TrimSpace(query.Get("limit")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			pageSize = v
		}
	} else if raw := strings.TrimSpace(query.Get("page_size")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			pageSize = v
		}
	}
	if pageSize > 100 {
		pageSize = 100
	}

	status := strings.TrimSpace(query.Get("status"))
	if status == "" {
		status = "confirmed"
	}

	res, err := a.QueryEntries(r.Context(), app.EntryQuery{
		From:       strings.TrimSpace(query.Get("from")),
		To:         strings.TrimSpace(query.Get("to")),
		Status:     status,
		AccountIDs: effectiveAccounts,
		Cursor:     strings.TrimSpace(query.Get("cursor")),
		PageSize:   pageSize,
	})
	if err != nil {
		writeMappedError(w, mapLedgerErrToSyncHub(err))
		return
	}

	items := make([]GuestEntryItem, 0, len(res.Items))
	for _, entry := range res.Items {
		merchant := ""
		if entry.MerchantName != nil {
			merchant = *entry.MerchantName
		}
		if gp.RedactMerchants {
			merchant = RedactedPlaceholder
		} else if gp.RedactCardDigits {
			merchant = redactCardDigits(merchant)
		}

		note := ""
		if entry.Note != nil {
			note = *entry.Note
		}
		if gp.RedactNotes {
			note = RedactedPlaceholder
		} else if gp.RedactCardDigits {
			note = redactCardDigits(note)
		}

		acctDisplay := entry.AccountID
		if gp.RedactCardDigits {
			acctDisplay = redactCardDigits(acctDisplay)
		}

		items = append(items, GuestEntryItem{
			EntryID:      entry.EntryID,
			OccurredAt:   entry.OccurredAt,
			BusinessDate: entry.BusinessDate,
			AmountMinor:  entry.AmountMinor,
			Currency:     entry.Currency,
			Direction:    entry.Direction,
			AccountID:    acctDisplay,
			CategoryID:   entry.CategoryID,
			MerchantName: merchant,
			Note:         note,
			Status:       entry.Status,
		})
	}

	WriteJSON(w, http.StatusOK, GuestEntriesResponse{
		PassID:        gp.PassID,
		ProfileID:     gp.ProfileID,
		Entries:       items,
		Total:         res.Total,
		NextCursor:    res.NextCursor,
		Redaction:     gp.Redaction,
		RemainingUses: remainingUsesPtr(gp),
	})
}
