package sync

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"yunshu/server/internal/httpmw"
)

// Handler exposes HTTP endpoints for /v1/sync/push, /v1/sync/pull, and /v1/sync/state.
type Handler struct {
	svc *Service
}

// NewHandler creates an HTTP Handler for sync endpoints.
func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// HandlePush serves POST /v1/sync/push.
func (h *Handler) HandlePush(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}

	var in PushInput
	if err := httpmw.DecodeJSON(w, r, &in); err != nil {
		if errors.Is(err, httpmw.ErrBodyTooLarge) {
			httpmw.WriteError(w, r, http.StatusRequestEntityTooLarge,
				"YUNSHU_PAYLOAD_TOO_LARGE",
				"request body exceeds 1048576 byte limit",
				false,
			)
			return
		}
		httpmw.WriteError(w, r, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
		return
	}

	// Accept Idempotency-Key header as fallback (must match body if both are supplied).
	hdrKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if in.IdempotencyKey == "" && hdrKey != "" {
		in.IdempotencyKey = hdrKey
	} else if in.IdempotencyKey != "" && hdrKey != "" && in.IdempotencyKey != hdrKey {
		httpmw.WriteError(w, r, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "Idempotency-Key header disagrees with body idempotency_key", false)
		return
	}

	res, err := h.svc.Push(r.Context(), p.UserID, p.DeviceID, in)
	if err != nil {
		writeSyncError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, res)
}

// HandlePull serves GET /v1/sync/pull?after=<seq>&limit=500.
func (h *Handler) HandlePull(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}

	q := r.URL.Query()
	var after int64
	if rawAfter := strings.TrimSpace(q.Get("after")); rawAfter != "" {
		v, err := strconv.ParseInt(rawAfter, 10, 64)
		if err != nil || v < 0 {
			httpmw.WriteError(w, r, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "after must be a non-negative integer", false)
			return
		}
		after = v
	}

	limit := DefaultPullLimit
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			httpmw.WriteError(w, r, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", "limit must be a positive integer", false)
			return
		}
		limit = v
	}

	res, err := h.svc.Pull(r.Context(), p.UserID, after, limit)
	if err != nil {
		writeSyncError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, res)
}

// HandleState serves GET /v1/sync/state.
func (h *Handler) HandleState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}

	res, err := h.svc.State(r.Context(), p.UserID)
	if err != nil {
		writeSyncError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, res)
}

func writeSyncError(w http.ResponseWriter, r *http.Request, err error) {
	var se *Error
	if errors.As(err, &se) {
		if len(se.Conflicts) > 0 {
			payload := map[string]any{
				"request_id": httpmw.RequestIDFrom(r.Context()),
				"server_seq": se.ServerSeq,
				"conflicts":  se.Conflicts,
				"error": httpmw.ErrorBody{
					Code:      se.Code,
					Message:   se.Message,
					Retryable: se.Retryable,
				},
			}
			if se.ServerRevision != nil {
				payload["server_revision"] = *se.ServerRevision
			}
			httpmw.WriteJSON(w, se.HTTPStatus, payload)
			return
		}
		httpmw.WriteError(w, r, se.HTTPStatus, se.Code, se.Message, se.Retryable)
		return
	}
	httpmw.WriteError(w, r, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "internal server error", true)
}
