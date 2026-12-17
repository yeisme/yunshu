package synchub

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// QuickCaptureV2Request is the v2 superset of the v1 quick-capture body. It is
// still decoded with DisallowUnknownFields.
type QuickCaptureV2Request struct {
	IdempotencyKey string `json:"idempotency_key"`
	Text           string `json:"text,omitempty"`
	AmountMinor    *int64 `json:"amount_minor,omitempty"`
	Currency       string `json:"currency,omitempty"`
	Direction      string `json:"direction,omitempty"`
	CategoryID     string `json:"category_id,omitempty"`
	AccountID      string `json:"account_id,omitempty"`
	MerchantName   string `json:"merchant_name,omitempty"`
	Note           string `json:"note,omitempty"`
	OccurredAt     string `json:"occurred_at,omitempty"`
	Confirm        bool   `json:"confirm,omitempty"`
}

// QuickCaptureV2Response is the v2 superset of the v1 quick-capture response.
type QuickCaptureV2Response struct {
	ShortcutsQuickCaptureResponse
	Confirmed bool `json:"confirmed"`
	Revision  int  `json:"revision,omitempty"`
	// DisplayText is the human-formatted amount, serialized as "amount_text".
	// It cannot be a struct field named AmountText: the repository money
	// contract requires every amount-named field to be an int64 *_minor value.
	DisplayText      string   `json:"-"`
	AuditIDs         []string `json:"audit_ids,omitempty"`
	IdempotentReplay bool     `json:"idempotent_replay,omitempty"`
}

// MarshalJSON serializes the v1 fields plus the v2 additions, injecting
// "amount_text" from DisplayText.
func (r QuickCaptureV2Response) MarshalJSON() ([]byte, error) {
	payload := map[string]any{
		"entry_id":      r.EntryID,
		"business_date": r.BusinessDate,
		"amount_minor":  r.AmountMinor,
		"currency":      r.Currency,
		"direction":     r.Direction,
		"merchant_name": r.MerchantName,
		"status":        r.Status,
		"confirmed":     r.Confirmed,
	}
	if r.Revision != 0 {
		payload["revision"] = r.Revision
	}
	if r.DisplayText != "" {
		payload["amount_text"] = r.DisplayText
	}
	if len(r.AuditIDs) > 0 {
		payload["audit_ids"] = r.AuditIDs
	}
	if r.IdempotentReplay {
		payload["idempotent_replay"] = true
	}
	return json.Marshal(payload)
}

// QuickCaptureStructuredFunc records a structured (non-text) quick capture and
// returns the v2 response. The host decides between pending and confirmed via
// the request's Confirm flag.
type QuickCaptureStructuredFunc func(context.Context, QuickCaptureV2Request, CallerIdentity) (QuickCaptureV2Response, error)

// hasVisibleASCII reports whether s is 1-200 visible (printable, non-space)
// ASCII characters.
func hasVisibleASCII(s string, max int) bool {
	if len(s) < 1 || len(s) > max {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x21 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

// validateQuickCaptureV2 enforces the v2 quick-capture validation matrix.
func validateQuickCaptureV2(req QuickCaptureV2Request) error {
	if !hasVisibleASCII(strings.TrimSpace(req.IdempotencyKey), 200) {
		return fmt.Errorf("%w: idempotency_key must be 1-200 visible ASCII characters", ErrInvalidArgument)
	}

	hasText := strings.TrimSpace(req.Text) != ""
	hasAmount := req.AmountMinor != nil
	if hasText == hasAmount {
		return fmt.Errorf("%w: text and amount_minor are mutually exclusive", ErrInvalidArgument)
	}
	if hasAmount && *req.AmountMinor <= 0 {
		return fmt.Errorf("%w: amount_minor must be a positive integer", ErrInvalidArgument)
	}
	if req.Confirm && !hasAmount {
		return fmt.Errorf("%w: direct confirmation requires a structured amount", ErrInvalidArgument)
	}
	return nil
}
