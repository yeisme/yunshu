package auth

import (
	"errors"
	"net/http"
	"strconv"

	"yunshu/server/internal/httpmw"
	"yunshu/server/internal/store"
)

// Handler exposes HTTP endpoints for account lifecycle and session management.
type Handler struct {
	svc *Service
}

// NewHandler creates an HTTP Handler for auth endpoints.
func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// HandleRegister serves POST /v1/auth/register.
func (h *Handler) HandleRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var in RegisterInput
	if err := httpmw.DecodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, r, err)
		return
	}
	res, err := h.svc.Register(r.Context(), in)
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusCreated, res)
}

// HandleLogin serves POST /v1/auth/login.
func (h *Handler) HandleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var in LoginInput
	if err := httpmw.DecodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, r, err)
		return
	}
	in.IPAddr = httpmw.ClientIP(r)
	in.UserAgent = r.UserAgent()

	res, err := h.svc.Login(r.Context(), in)
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, res)
}

type refreshRequest struct {
	RefreshToken string `json:"refresh_token"`
}

// HandleRefresh serves POST /v1/auth/refresh.
func (h *Handler) HandleRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req refreshRequest
	if err := httpmw.DecodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, r, err)
		return
	}
	res, err := h.svc.Refresh(r.Context(), req.RefreshToken, httpmw.ClientIP(r), r.UserAgent())
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, res)
}

// HandleLogout serves POST /v1/auth/logout (Bearer protected).
func (h *Handler) HandleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}
	if err := h.svc.RevokeSession(r.Context(), p.UserID, p.DeviceID, p.SessionID, "logout"); err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"session_id": p.SessionID,
		"status":     "revoked",
	})
}

type revokeSessionRequest struct {
	SessionID string `json:"session_id"`
	Reason    string `json:"reason,omitempty"`
}

// HandleRevokeSession serves POST /v1/auth/sessions/revoke (Bearer protected).
func (h *Handler) HandleRevokeSession(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}
	var req revokeSessionRequest
	if err := httpmw.DecodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, r, err)
		return
	}
	targetID := req.SessionID
	if targetID == "" {
		targetID = p.SessionID
	}
	if err := h.svc.RevokeSession(r.Context(), p.UserID, p.DeviceID, targetID, req.Reason); err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"session_id": targetID,
		"status":     "revoked",
	})
}

// HandleListSessions serves GET /v1/auth/sessions (Bearer protected).
func (h *Handler) HandleListSessions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}
	sessions, err := h.svc.ListSessions(r.Context(), p.UserID)
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, map[string]any{
		"sessions": sessions,
	})
}

// HandleChangePassword serves POST /v1/auth/password (Bearer protected).
func (h *Handler) HandleChangePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	p, ok := httpmw.PrincipalFrom(r.Context())
	if !ok {
		httpmw.WriteError(w, r, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID_TOKEN", "authentication required", false)
		return
	}
	var in ChangePasswordInput
	if err := httpmw.DecodeJSON(w, r, &in); err != nil {
		writeDecodeError(w, r, err)
		return
	}
	revoked, err := h.svc.ChangePassword(r.Context(), p.UserID, p.DeviceID, in)
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"revoked_sessions": revoked,
	})
}

type consumeEmailTokenRequest struct {
	Token   string `json:"token"`
	Purpose string `json:"purpose,omitempty"`
}

// HandleConsumeEmailToken serves POST /v1/auth/email-tokens/consume.
func (h *Handler) HandleConsumeEmailToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpmw.WriteError(w, r, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "POST required", false)
		return
	}
	var req consumeEmailTokenRequest
	if err := httpmw.DecodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, r, err)
		return
	}
	userID, err := h.svc.ConsumeEmailToken(r.Context(), req.Token, req.Purpose)
	if err != nil {
		writeAuthError(w, r, err)
		return
	}
	httpmw.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"user_id": userID,
	})
}

func writeDecodeError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, httpmw.ErrBodyTooLarge) {
		httpmw.WriteError(w, r, http.StatusRequestEntityTooLarge,
			"YUNSHU_PAYLOAD_TOO_LARGE",
			"request body exceeds 1048576 byte limit",
			false,
		)
		return
	}
	httpmw.WriteError(w, r, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error(), false)
}

func writeAuthError(w http.ResponseWriter, r *http.Request, err error) {
	var ae *Error
	if errors.As(err, &ae) {
		if ae.LockedUntil != nil {
			secs := int(ae.RetryAfter.Seconds())
			if secs < 1 {
				secs = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			httpmw.WriteJSON(w, ae.HTTPStatus, map[string]any{
				"request_id":   httpmw.RequestIDFrom(r.Context()),
				"locked_until": store.FormatTime(*ae.LockedUntil),
				"error": httpmw.ErrorBody{
					Code:      ae.Code,
					Message:   ae.Message,
					Retryable: ae.Retryable,
				},
			})
			return
		}
		httpmw.WriteError(w, r, ae.HTTPStatus, ae.Code, ae.Message, ae.Retryable)
		return
	}
	httpmw.WriteError(w, r, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "internal server error", true)
}
