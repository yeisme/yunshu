package synchub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"strings"
)

// WidgetSnapshotRequest is passed to the host snapshot provider.
type WidgetSnapshotRequest struct {
	Masked bool
	Caller CallerIdentity
}

// WidgetSnapshotPayload is returned by the host snapshot provider.
type WidgetSnapshotPayload struct {
	Body          []byte
	ContentRev    string
	PrivacyMasked bool
	GeneratedAt   string
}

// WidgetSnapshotFunc renders a widget snapshot for the HTTP endpoint.
type WidgetSnapshotFunc func(context.Context, WidgetSnapshotRequest) (WidgetSnapshotPayload, error)

// SetWidgetSnapshotProvider mounts (or unmounts with nil) the widget snapshot
// provider. While unmounted, GET /v1/widgets/snapshot returns 404 and
// /v1/healthz must not advertise "widgets.v1".
func (h *Handler) SetWidgetSnapshotProvider(fn WidgetSnapshotFunc) {
	h.widgetSnapshotProvider = fn
}

// parseMaskedParam parses `?masked=0|1|true|false`. Unknown query parameters
// are ignored per contract.
func parseMaskedParam(q url.Values) (bool, bool) {
	values, ok := q["masked"]
	if !ok || len(values) == 0 {
		return false, true
	}
	switch strings.ToLower(strings.TrimSpace(values[0])) {
	case "1", "true":
		return true, true
	case "0", "false":
		return false, true
	default:
		return false, false
	}
}

// etagMatchesWeak performs RFC 7232 weak comparison for If-None-Match.
func etagMatchesWeak(header, etag string) bool {
	header = strings.TrimSpace(header)
	if header == "" {
		return false
	}
	target := strings.TrimPrefix(etag, "W/")
	for _, part := range strings.Split(header, ",") {
		candidate := strings.TrimSpace(part)
		if candidate == "" {
			continue
		}
		if candidate == "*" {
			return true
		}
		if strings.TrimPrefix(candidate, "W/") == target {
			return true
		}
	}
	return false
}

func (h *Handler) handleWidgetsSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if h.widgetSnapshotProvider == nil {
		WriteError(w, http.StatusNotFound, CodeNotFound, "ledger is not attached")
		return
	}
	masked, ok := parseMaskedParam(r.URL.Query())
	if !ok {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "masked must be one of 0, 1, true, false")
		return
	}

	caller, err := h.authenticateCaller(r, ScopeWidgetsRead)
	if err != nil {
		writeCallerError(w, err)
		return
	}

	key := "dev:" + caller.DeviceID
	if caller.Kind == "automation" {
		key = "tok:" + caller.TokenID
	}
	if allowed, wait := h.requestLimiter.Allow(key); !allowed {
		w.Header().Set("Retry-After", retryAfterSeconds(wait))
		WriteError(w, http.StatusTooManyRequests, CodeRateLimited, "rate limit exceeded")
		return
	}

	payload, err := h.widgetSnapshotProvider(r.Context(), WidgetSnapshotRequest{
		Masked: masked || caller.ForceMasked,
		Caller: caller,
	})
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			WriteError(w, http.StatusNotFound, CodeNotFound, "ledger is not attached")
			return
		}
		w.Header().Set("Retry-After", "5")
		WriteError(w, http.StatusServiceUnavailable, CodeStorageUnavailable, "widget snapshot is temporarily unavailable")
		return
	}

	rev := strings.TrimSpace(payload.ContentRev)
	if rev == "" {
		sum := sha256.Sum256(payload.Body)
		rev = hex.EncodeToString(sum[:8])
	}
	etag := `W/"ws1-` + rev + `"`
	effectiveMasked := payload.PrivacyMasked || masked || caller.ForceMasked

	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Vary", "Authorization, Cookie, Accept-Encoding")
	w.Header().Set("X-Yunshu-Masked", boolString(effectiveMasked))
	w.Header().Set("X-Content-Type-Options", "nosniff")

	if etagMatchesWeak(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload.Body)
}

func boolString(v bool) string {
	if v {
		return "1"
	}
	return "0"
}
