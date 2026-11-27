package obs

import (
	"log/slog"
	"strings"
)

const RedactedValue = "[REDACTED]"

var sensitiveKeyTokens = []string{
	"password",
	"passphrase",
	"mnemonic",
	"recovery",
	"token",
	"secret",
	"authorization",
	"cookie",
	"apikey",
	"api_key",
	"dek",
	"kek",
	"private_key",
	"card_no",
	"card_number",
	"iban",
	"cvv",
	"pin",
}

// IsSensitiveKey reports whether an attribute or JSON field key should be redacted.
func IsSensitiveKey(key string) bool {
	k := strings.ToLower(strings.TrimSpace(key))
	if k == "" {
		return false
	}
	// Preserve benign non-secret identifiers and metadata counters.
	switch k {
	case "token_count", "token_id", "idempotency_key", "key", "dataset_key", "icon_key", "state_key":
		return false
	}
	for _, tok := range sensitiveKeyTokens {
		if strings.Contains(k, tok) {
			return true
		}
	}
	return false
}

// RedactString masks Bearer credentials and JWT-like tokens embedded in free text.
func RedactString(s string) string {
	if s == "" {
		return s
	}
	lower := strings.ToLower(s)
	if strings.Contains(lower, "bearer ") {
		parts := strings.Split(s, " ")
		for i := 0; i+1 < len(parts); i++ {
			if strings.EqualFold(parts[i], "bearer") && parts[i+1] != "" {
				parts[i+1] = RedactedValue
			}
		}
		s = strings.Join(parts, " ")
	}
	if strings.HasPrefix(s, "eyJ") && strings.Count(s, ".") == 2 && len(s) >= 24 {
		return RedactedValue
	}
	return s
}

// RedactAttr implements slog.HandlerOptions.ReplaceAttr to strip secrets before
// logs reach stderr, disk files, or the in-memory ring buffer.
func RedactAttr(_ []string, a slog.Attr) slog.Attr {
	if IsSensitiveKey(a.Key) {
		return slog.String(a.Key, RedactedValue)
	}
	switch a.Value.Kind() {
	case slog.KindString:
		return slog.String(a.Key, RedactString(a.Value.String()))
	case slog.KindGroup:
		group := a.Value.Group()
		next := make([]slog.Attr, len(group))
		for i, child := range group {
			next[i] = RedactAttr(nil, child)
		}
		return slog.Attr{Key: a.Key, Value: slog.GroupValue(next...)}
	default:
		return a
	}
}

// RedactMap deep-clones and redacts sensitive fields from arbitrary JSON-like maps
// (used for client-reported UI errors and diagnostic bundles).
func RedactMap(in map[string]any) map[string]any {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		if IsSensitiveKey(k) {
			out[k] = RedactedValue
			continue
		}
		out[k] = redactAny(v)
	}
	return out
}

func redactAny(v any) any {
	switch val := v.(type) {
	case string:
		return RedactString(val)
	case map[string]any:
		return RedactMap(val)
	case []any:
		next := make([]any, len(val))
		for i, item := range val {
			next[i] = redactAny(item)
		}
		return next
	default:
		return v
	}
}
