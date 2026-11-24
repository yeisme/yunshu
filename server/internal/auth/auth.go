package auth

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
	"yunshu/server/internal/httpmw"
	"yunshu/server/internal/store"
)

const (
	BcryptCost        = 12
	MinPasswordLength = 10
	MaxPasswordBytes  = 72
	AccessTokenTTL    = 15 * time.Minute
	RefreshTokenTTL   = 30 * 24 * time.Hour
	MaxFailedLogins   = 5
	LockoutDuration   = 15 * time.Minute
	EmailTokenTTL     = 24 * time.Hour
)

// Error represents a structured authentication/account domain error.
type Error struct {
	HTTPStatus  int
	Code        string
	Message     string
	Retryable   bool
	LockedUntil *time.Time
	RetryAfter  time.Duration
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func ErrInvalidArgument(msg string) *Error {
	return &Error{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: msg}
}

func ErrWeakPassword(msg string) *Error {
	return &Error{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_WEAK_PASSWORD", Message: msg}
}

func ErrPasswordTooLong(msg string) *Error {
	return &Error{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_PASSWORD_TOO_LONG", Message: msg}
}

func ErrEmailExists() *Error {
	return &Error{HTTPStatus: http.StatusConflict, Code: "YUNSHU_EMAIL_EXISTS", Message: "an account with this email already exists"}
}

func ErrInvalidCredentials() *Error {
	return &Error{HTTPStatus: http.StatusUnauthorized, Code: "YUNSHU_AUTH_INVALID_CREDENTIALS", Message: "invalid email or password"}
}

func ErrInvalidToken(msg string) *Error {
	return &Error{HTTPStatus: http.StatusUnauthorized, Code: "YUNSHU_AUTH_INVALID_TOKEN", Message: msg}
}

func ErrAuthLocked(until time.Time, now time.Time) *Error {
	wait := until.Sub(now)
	if wait < time.Second {
		wait = time.Second
	}
	u := until.UTC()
	return &Error{
		HTTPStatus:  http.StatusTooManyRequests,
		Code:        "YUNSHU_AUTH_LOCKED",
		Message:     "too many failed login attempts; account login temporarily locked for this IP",
		Retryable:   true,
		LockedUntil: &u,
		RetryAfter:  wait,
	}
}

func ErrNotFound(msg string) *Error {
	return &Error{HTTPStatus: http.StatusNotFound, Code: "YUNSHU_NOT_FOUND", Message: msg}
}

var (
	dummyHashOnce sync.Once
	dummyHash     []byte
)

func getDummyBcryptHash() []byte {
	dummyHashOnce.Do(func() {
		h, err := bcrypt.GenerateFromPassword([]byte("yunshu-constant-time-dummy-secret"), BcryptCost)
		if err != nil {
			panic("auth: failed generating dummy bcrypt hash: " + err.Error())
		}
		dummyHash = h
	})
	return dummyHash
}

// Service implements account registration, password verification, session management,
// E2E wrapped_data_key storage, email token lifecycle, and login lockout protection.
type Service struct {
	store      *store.Store
	bcryptCost int
}

// NewService creates an auth Service backed by st with bcrypt cost 12.
func NewService(st *store.Store) *Service {
	return &Service{
		store:      st,
		bcryptCost: BcryptCost,
	}
}

// NormalizeEmail trims whitespace, lowercases, and validates an email address.
func NormalizeEmail(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" || len(trimmed) > 254 {
		return "", ErrInvalidArgument("valid email address is required")
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return "", ErrInvalidArgument("email must not contain whitespace")
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || strings.ToLower(addr.Address) != trimmed {
		return "", ErrInvalidArgument("invalid email address format")
	}
	at := strings.LastIndexByte(trimmed, '@')
	if at <= 0 || at >= len(trimmed)-1 {
		return "", ErrInvalidArgument("invalid email address format")
	}
	domain := trimmed[at+1:]
	if !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") {
		return "", ErrInvalidArgument("invalid email domain")
	}
	return trimmed, nil
}

func normalizePlatform(p string) (string, error) {
	p = strings.ToLower(strings.TrimSpace(p))
	if p == "" {
		return "macos", nil
	}
	switch p {
	case "macos", "ios", "android", "linux", "windows", "cli", "other":
		return p, nil
	default:
		return "", ErrInvalidArgument("invalid device_platform")
	}
}

func normalizeKDFParams(raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "{}", nil
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil || obj == nil {
		return "", ErrInvalidArgument("kdf_params must be a JSON object")
	}
	canon, err := json.Marshal(obj)
	if err != nil {
		return "", ErrInvalidArgument("invalid kdf_params")
	}
	return string(canon), nil
}

// RegisterInput defines account creation fields.
type RegisterInput struct {
	Email          string          `json:"email"`
	Password       string          `json:"password"`
	WrappedDataKey string          `json:"wrapped_data_key"`
	KDFParams      json.RawMessage `json:"kdf_params,omitempty"`
}

// RegisterResult returns created account metadata (never password_hash).
type RegisterResult struct {
	UserID         string          `json:"user_id"`
	Email          string          `json:"email"`
	WrappedDataKey string          `json:"wrapped_data_key"`
	KDFParams      json.RawMessage `json:"kdf_params"`
	Status         string          `json:"status"`
	CreatedAt      string          `json:"created_at"`
}

// Register creates a new app_user with normalized lowercase email, bcrypt cost=12 hash,
// password strength enforcement, opaque E2E wrapped_data_key, and audit trail.
func (s *Service) Register(ctx context.Context, in RegisterInput) (RegisterResult, error) {
	email, err := NormalizeEmail(in.Email)
	if err != nil {
		return RegisterResult{}, err
	}
	if err := ValidatePassword(in.Password, email); err != nil {
		return RegisterResult{}, err
	}
	wrappedKey := strings.TrimSpace(in.WrappedDataKey)
	if wrappedKey == "" {
		return RegisterResult{}, ErrInvalidArgument("wrapped_data_key is required for E2E key custody")
	}
	if len(wrappedKey) > 16384 {
		return RegisterResult{}, ErrInvalidArgument("wrapped_data_key exceeds maximum length")
	}
	kdfJSON, err := normalizeKDFParams(in.KDFParams)
	if err != nil {
		return RegisterResult{}, err
	}

	// Fast pre-check avoids wasting bcrypt CPU on an already-registered email.
	var existingID string
	err = s.store.DB().QueryRowContext(ctx, `SELECT user_id FROM app_user WHERE email = ?`, email).Scan(&existingID)
	if err == nil {
		return RegisterResult{}, ErrEmailExists()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return RegisterResult{}, fmt.Errorf("check email existence: %w", err)
	}

	pwHash, err := bcrypt.GenerateFromPassword([]byte(in.Password), s.bcryptCost)
	if err != nil {
		return RegisterResult{}, fmt.Errorf("hash password: %w", err)
	}

	userID, err := store.NewID("usr_")
	if err != nil {
		return RegisterResult{}, err
	}
	now := s.store.Now()
	nowStr := store.FormatTime(now)

	afterHash, err := store.SHA256JSON(map[string]any{
		"user_id": userID,
		"email":   email,
		"status":  "active",
	})
	if err != nil {
		return RegisterResult{}, err
	}

	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_user (
				user_id, email, password_hash, wrapped_data_key, kdf_params_json,
				status, password_changed_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)
		`, userID, email, string(pwHash), wrappedKey, kdfJSON, nowStr, nowStr, nowStr); err != nil {
			if isUniqueConstraintError(err) {
				return ErrEmailExists()
			}
			return fmt.Errorf("insert app_user: %w", err)
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO user_sync_state (user_id, last_seq, updated_at) VALUES (?, 0, ?)
		`, userID, nowStr); err != nil {
			return fmt.Errorf("init user_sync_state: %w", err)
		}

		if _, err := store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			ActorType:    "user",
			ActorID:      userID,
			Action:       "auth.register",
			ResourceRefs: []string{userID},
			BeforeHash:   store.NullJSONHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		}); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return RegisterResult{}, err
	}

	return RegisterResult{
		UserID:         userID,
		Email:          email,
		WrappedDataKey: wrappedKey,
		KDFParams:      json.RawMessage(kdfJSON),
		Status:         "active",
		CreatedAt:      nowStr,
	}, nil
}

// LoginInput defines login credentials and device registration metadata.
type LoginInput struct {
	Email          string `json:"email"`
	Password       string `json:"password"`
	DeviceID       string `json:"device_id,omitempty"`
	DeviceName     string `json:"device_name,omitempty"`
	DevicePlatform string `json:"device_platform,omitempty"`
	DevicePubKey   string `json:"device_public_key,omitempty"`
	IPAddr         string `json:"-"`
	UserAgent      string `json:"-"`
}

// LoginResult returns freshly issued session tokens and E2E wrapped_data_key metadata.
type LoginResult struct {
	UserID           string          `json:"user_id"`
	DeviceID         string          `json:"device_id"`
	SessionID        string          `json:"session_id"`
	AccessToken      string          `json:"access_token"`
	RefreshToken     string          `json:"refresh_token"`
	TokenType        string          `json:"token_type"`
	ExpiresIn        int64           `json:"expires_in"`
	AccessExpiresAt  string          `json:"access_expires_at"`
	RefreshExpiresAt string          `json:"refresh_expires_at"`
	WrappedDataKey   string          `json:"wrapped_data_key"`
	KDFParams        json.RawMessage `json:"kdf_params"`
}

// Login verifies email+password, enforces 5-failure/15-min lockout per (email, IP),
// registers/updates the device, and issues a 15m access + 30d refresh session (storing SHA-256 only).
func (s *Service) Login(ctx context.Context, in LoginInput) (LoginResult, error) {
	email, err := NormalizeEmail(in.Email)
	if err != nil {
		return LoginResult{}, ErrInvalidCredentials()
	}
	if in.Password == "" || len(in.Password) > MaxPasswordBytes {
		return LoginResult{}, ErrInvalidCredentials()
	}
	platform, err := normalizePlatform(in.DevicePlatform)
	if err != nil {
		return LoginResult{}, err
	}

	ip := strings.TrimSpace(in.IPAddr)
	if ip == "" {
		ip = "unknown"
	}
	attemptKey := email + "|" + ip
	now := s.store.Now()

	// 1. Check active lockout before verifying password.
	if lockedUntil, locked, err := s.checkLockout(ctx, attemptKey, now); err != nil {
		return LoginResult{}, err
	} else if locked {
		return LoginResult{}, ErrAuthLocked(lockedUntil, now)
	}

	// 2. Fetch user record.
	var (
		userID, passwordHash, wrappedKey, kdfJSON, userStatus string
	)
	err = s.store.DB().QueryRowContext(ctx, `
		SELECT user_id, password_hash, wrapped_data_key, kdf_params_json, status
		FROM app_user WHERE email = ?
	`, email).Scan(&userID, &passwordHash, &wrappedKey, &kdfJSON, &userStatus)
	if errors.Is(err, sql.ErrNoRows) {
		// Equalize timing to avoid email enumeration.
		_ = bcrypt.CompareHashAndPassword(getDummyBcryptHash(), []byte(in.Password))
		return LoginResult{}, s.recordLoginFailure(ctx, attemptKey, email, ip, "", now)
	}
	if err != nil {
		return LoginResult{}, fmt.Errorf("lookup user: %w", err)
	}
	if userStatus != "active" {
		_ = bcrypt.CompareHashAndPassword(getDummyBcryptHash(), []byte(in.Password))
		return LoginResult{}, s.recordLoginFailure(ctx, attemptKey, email, ip, userID, now)
	}

	if err := bcrypt.CompareHashAndPassword([]byte(passwordHash), []byte(in.Password)); err != nil {
		return LoginResult{}, s.recordLoginFailure(ctx, attemptKey, email, ip, userID, now)
	}

	// 3. Credentials valid -> issue session inside single transaction.
	accessPlain, accessHash, err := store.NewOpaqueToken("ys_at_")
	if err != nil {
		return LoginResult{}, err
	}
	refreshPlain, refreshHash, err := store.NewOpaqueToken("ys_rt_")
	if err != nil {
		return LoginResult{}, err
	}
	sessionID, err := store.NewID("ses_")
	if err != nil {
		return LoginResult{}, err
	}

	nowStr := store.FormatTime(now)
	accessExp := now.Add(AccessTokenTTL)
	refreshExp := now.Add(RefreshTokenTTL)
	accessExpStr := store.FormatTime(accessExp)
	refreshExpStr := store.FormatTime(refreshExp)

	deviceName := strings.TrimSpace(in.DeviceName)
	if deviceName == "" {
		deviceName = "Yunshu Device"
	}

	var deviceID string
	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		// Clear failure streak on successful login.
		if _, err := tx.ExecContext(ctx, `DELETE FROM login_attempt WHERE attempt_key = ?`, attemptKey); err != nil {
			return fmt.Errorf("clear login_attempt: %w", err)
		}

		if strings.TrimSpace(in.DeviceID) != "" {
			var existingStatus string
			err := tx.QueryRowContext(ctx, `
				SELECT status FROM device WHERE device_id = ? AND user_id = ?
			`, in.DeviceID, userID).Scan(&existingStatus)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrInvalidArgument("device_id not found for user")
			}
			if err != nil {
				return fmt.Errorf("lookup device: %w", err)
			}
			if existingStatus != "active" {
				return ErrInvalidToken("device has been revoked")
			}
			deviceID = in.DeviceID
			if _, err := tx.ExecContext(ctx, `
				UPDATE device SET last_seen_at = ? WHERE device_id = ?
			`, nowStr, deviceID); err != nil {
				return fmt.Errorf("touch device: %w", err)
			}
		} else {
			deviceID, err = store.NewID("dev_")
			if err != nil {
				return err
			}
			var pubKey sql.NullString
			if strings.TrimSpace(in.DevicePubKey) != "" {
				pubKey = sql.NullString{String: strings.TrimSpace(in.DevicePubKey), Valid: true}
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO device (device_id, user_id, name, platform, public_key, status, last_seen_at, created_at)
				VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
			`, deviceID, userID, deviceName, platform, pubKey, nowStr, nowStr); err != nil {
				return fmt.Errorf("insert device: %w", err)
			}
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO session (
				session_id, user_id, device_id, access_token_hash, refresh_token_hash,
				access_expires_at, refresh_expires_at, status, ip_addr, user_agent, created_at, last_used_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
		`, sessionID, userID, deviceID, accessHash, refreshHash,
			accessExpStr, refreshExpStr, ip, truncateString(in.UserAgent, 256), nowStr, nowStr,
		); err != nil {
			return fmt.Errorf("insert session: %w", err)
		}

		afterHash, err := store.SHA256JSON(map[string]any{
			"session_id": sessionID,
			"device_id":  deviceID,
			"status":     "active",
		})
		if err != nil {
			return err
		}
		if _, err := store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			DeviceID:     deviceID,
			ActorType:    "user",
			ActorID:      userID,
			Action:       "auth.login",
			ResourceRefs: []string{sessionID, deviceID},
			BeforeHash:   store.NullJSONHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		}); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return LoginResult{}, err
	}

	return LoginResult{
		UserID:           userID,
		DeviceID:         deviceID,
		SessionID:        sessionID,
		AccessToken:      accessPlain,
		RefreshToken:     refreshPlain,
		TokenType:        "Bearer",
		ExpiresIn:        int64(AccessTokenTTL.Seconds()),
		AccessExpiresAt:  accessExpStr,
		RefreshExpiresAt: refreshExpStr,
		WrappedDataKey:   wrappedKey,
		KDFParams:        json.RawMessage(kdfJSON),
	}, nil
}

func (s *Service) checkLockout(ctx context.Context, attemptKey string, now time.Time) (time.Time, bool, error) {
	var lockedUntil sql.NullString
	err := s.store.DB().QueryRowContext(ctx, `
		SELECT locked_until FROM login_attempt WHERE attempt_key = ?
	`, attemptKey).Scan(&lockedUntil)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("query login_attempt: %w", err)
	}
	if !lockedUntil.Valid || lockedUntil.String == "" {
		return time.Time{}, false, nil
	}
	t, err := store.ParseTime(lockedUntil.String)
	if err != nil {
		return time.Time{}, false, err
	}
	if now.Before(t) {
		return t, true, nil
	}
	return time.Time{}, false, nil
}

func (s *Service) recordLoginFailure(ctx context.Context, attemptKey, email, ip, userID string, now time.Time) error {
	nowStr := store.FormatTime(now)
	var lockedUntil *time.Time

	err := s.store.WithTx(ctx, func(tx *sql.Tx) error {
		var (
			failedCount int
			prevLocked  sql.NullString
		)
		err := tx.QueryRowContext(ctx, `
			SELECT failed_count, locked_until FROM login_attempt WHERE attempt_key = ?
		`, attemptKey).Scan(&failedCount, &prevLocked)

		switch {
		case errors.Is(err, sql.ErrNoRows):
			failedCount = 1
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO login_attempt (attempt_key, email, ip_addr, failed_count, first_failed_at, last_failed_at, locked_until)
				VALUES (?, ?, ?, 1, ?, ?, NULL)
			`, attemptKey, email, ip, nowStr, nowStr); err != nil {
				return fmt.Errorf("insert login_attempt: %w", err)
			}
		case err != nil:
			return fmt.Errorf("select login_attempt: %w", err)
		default:
			// If a previous lockout has already expired, start a new window from 1.
			if prevLocked.Valid && prevLocked.String != "" {
				if prevT, perr := store.ParseTime(prevLocked.String); perr == nil && !now.Before(prevT) {
					failedCount = 0
				}
			}
			failedCount++
			var lockVal sql.NullString
			if failedCount >= MaxFailedLogins {
				until := now.Add(LockoutDuration)
				lockedUntil = &until
				lockVal = sql.NullString{String: store.FormatTime(until), Valid: true}
			}
			firstAt := nowStr
			if failedCount > 1 {
				if _, err := tx.ExecContext(ctx, `
					UPDATE login_attempt
					SET failed_count = ?, last_failed_at = ?, locked_until = ?
					WHERE attempt_key = ?
				`, failedCount, nowStr, lockVal, attemptKey); err != nil {
					return fmt.Errorf("update login_attempt: %w", err)
				}
			} else {
				if _, err := tx.ExecContext(ctx, `
					UPDATE login_attempt
					SET failed_count = 1, first_failed_at = ?, last_failed_at = ?, locked_until = NULL
					WHERE attempt_key = ?
				`, firstAt, nowStr, attemptKey); err != nil {
					return fmt.Errorf("reset login_attempt: %w", err)
				}
			}
		}

		action := "auth.login_failed"
		if lockedUntil != nil {
			action = "auth.login_locked"
		}
		afterHash, err := store.SHA256JSON(map[string]any{
			"email_hash":   store.SHA256String(email),
			"ip_addr":      ip,
			"failed_count": failedCount,
			"locked":       lockedUntil != nil,
		})
		if err != nil {
			return err
		}
		actorID := userID
		actorType := "user"
		if actorID == "" {
			actorType = "system"
			actorID = "ip:" + ip
		}
		if _, err := store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			ActorType:    actorType,
			ActorID:      actorID,
			Action:       action,
			ResourceRefs: []string{"login_attempt:" + store.SHA256String(attemptKey)[:16]},
			BeforeHash:   store.NullJSONHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		}); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	if lockedUntil != nil {
		return ErrAuthLocked(*lockedUntil, now)
	}
	return ErrInvalidCredentials()
}

// AuthenticateAccessToken implements httpmw.TokenAuthenticator.
// Only SHA-256 token hashes are queried against SQLite.
func (s *Service) AuthenticateAccessToken(ctx context.Context, rawToken string) (httpmw.Principal, error) {
	if strings.TrimSpace(rawToken) == "" {
		return httpmw.Principal{}, ErrInvalidToken("empty token")
	}
	tokenHash := store.SHA256String(rawToken)
	now := s.store.Now()

	var (
		sessionID, userID, deviceID, email            string
		sessionStatus, userStatus, deviceStatus       string
		accessExpiresStr                              string
	)
	err := s.store.DB().QueryRowContext(ctx, `
		SELECT s.session_id, s.user_id, s.device_id, u.email,
		       s.status, u.status, d.status, s.access_expires_at
		FROM session s
		JOIN app_user u ON u.user_id = s.user_id
		JOIN device d ON d.device_id = s.device_id
		WHERE s.access_token_hash = ?
	`, tokenHash).Scan(
		&sessionID, &userID, &deviceID, &email,
		&sessionStatus, &userStatus, &deviceStatus, &accessExpiresStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return httpmw.Principal{}, ErrInvalidToken("unknown access token")
	}
	if err != nil {
		return httpmw.Principal{}, fmt.Errorf("query session: %w", err)
	}
	if sessionStatus != "active" || userStatus != "active" || deviceStatus != "active" {
		return httpmw.Principal{}, ErrInvalidToken("session or account is not active")
	}
	exp, err := store.ParseTime(accessExpiresStr)
	if err != nil {
		return httpmw.Principal{}, err
	}
	if !now.Before(exp) {
		return httpmw.Principal{}, ErrInvalidToken("access token expired")
	}

	nowStr := store.FormatTime(now)
	_, _ = s.store.DB().ExecContext(ctx, `UPDATE session SET last_used_at = ? WHERE session_id = ?`, nowStr, sessionID)
	_, _ = s.store.DB().ExecContext(ctx, `UPDATE device SET last_seen_at = ? WHERE device_id = ?`, nowStr, deviceID)

	return httpmw.Principal{
		UserID:    userID,
		DeviceID:  deviceID,
		SessionID: sessionID,
		Email:     email,
	}, nil
}

// Refresh rotates a valid refresh token into a fresh access + refresh session pair.
func (s *Service) Refresh(ctx context.Context, rawRefreshToken, ip, userAgent string) (LoginResult, error) {
	if strings.TrimSpace(rawRefreshToken) == "" {
		return LoginResult{}, ErrInvalidToken("refresh_token is required")
	}
	refreshHash := store.SHA256String(rawRefreshToken)
	now := s.store.Now()
	nowStr := store.FormatTime(now)

	newAccessPlain, newAccessHash, err := store.NewOpaqueToken("ys_at_")
	if err != nil {
		return LoginResult{}, err
	}
	newRefreshPlain, newRefreshHash, err := store.NewOpaqueToken("ys_rt_")
	if err != nil {
		return LoginResult{}, err
	}
	newSessionID, err := store.NewID("ses_")
	if err != nil {
		return LoginResult{}, err
	}

	accessExpStr := store.FormatTime(now.Add(AccessTokenTTL))
	refreshExpStr := store.FormatTime(now.Add(RefreshTokenTTL))

	var out LoginResult
	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		var (
			oldSessionID, userID, deviceID, wrappedKey, kdfJSON string
			sessionStatus, userStatus, deviceStatus             string
			refreshExpRaw                                       string
		)
		err := tx.QueryRowContext(ctx, `
			SELECT s.session_id, s.user_id, s.device_id, u.wrapped_data_key, u.kdf_params_json,
			       s.status, u.status, d.status, s.refresh_expires_at
			FROM session s
			JOIN app_user u ON u.user_id = s.user_id
			JOIN device d ON d.device_id = s.device_id
			WHERE s.refresh_token_hash = ?
		`, refreshHash).Scan(
			&oldSessionID, &userID, &deviceID, &wrappedKey, &kdfJSON,
			&sessionStatus, &userStatus, &deviceStatus, &refreshExpRaw,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvalidToken("invalid refresh token")
		}
		if err != nil {
			return fmt.Errorf("lookup refresh session: %w", err)
		}
		if sessionStatus != "active" || userStatus != "active" || deviceStatus != "active" {
			return ErrInvalidToken("refresh token revoked or rotated")
		}
		exp, err := store.ParseTime(refreshExpRaw)
		if err != nil {
			return err
		}
		if !now.Before(exp) {
			return ErrInvalidToken("refresh token expired")
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE session
			SET status = 'rotated', revoked_at = ?, revoke_reason = 'rotated'
			WHERE session_id = ? AND status = 'active'
		`, nowStr, oldSessionID)
		if err != nil {
			return fmt.Errorf("rotate old session: %w", err)
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return ErrInvalidToken("refresh token already rotated")
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO session (
				session_id, user_id, device_id, access_token_hash, refresh_token_hash,
				access_expires_at, refresh_expires_at, status, ip_addr, user_agent, created_at, last_used_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
		`, newSessionID, userID, deviceID, newAccessHash, newRefreshHash,
			accessExpStr, refreshExpStr, ip, truncateString(userAgent, 256), nowStr, nowStr,
		); err != nil {
			return fmt.Errorf("insert rotated session: %w", err)
		}

		if _, err := tx.ExecContext(ctx, `UPDATE device SET last_seen_at = ? WHERE device_id = ?`, nowStr, deviceID); err != nil {
			return fmt.Errorf("touch device: %w", err)
		}

		beforeHash, _ := store.SHA256JSON(map[string]any{"session_id": oldSessionID, "status": "active"})
		afterHash, _ := store.SHA256JSON(map[string]any{"old_session_id": oldSessionID, "new_session_id": newSessionID})
		if _, err := store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			DeviceID:     deviceID,
			ActorType:    "device",
			ActorID:      deviceID,
			Action:       "auth.refresh",
			ResourceRefs: []string{oldSessionID, newSessionID},
			BeforeHash:   beforeHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		}); err != nil {
			return err
		}

		out = LoginResult{
			UserID:           userID,
			DeviceID:         deviceID,
			SessionID:        newSessionID,
			AccessToken:      newAccessPlain,
			RefreshToken:     newRefreshPlain,
			TokenType:        "Bearer",
			ExpiresIn:        int64(AccessTokenTTL.Seconds()),
			AccessExpiresAt:  accessExpStr,
			RefreshExpiresAt: refreshExpStr,
			WrappedDataKey:   wrappedKey,
			KDFParams:        json.RawMessage(kdfJSON),
		}
		return nil
	})
	if err != nil {
		return LoginResult{}, err
	}
	return out, nil
}

// RevokeSession marks a user's session as revoked inside an audited transaction.
func (s *Service) RevokeSession(ctx context.Context, userID, deviceID, targetSessionID, reason string) error {
	if strings.TrimSpace(targetSessionID) == "" {
		return ErrInvalidArgument("session_id is required")
	}
	if reason == "" {
		reason = "user_revoked"
	}
	now := s.store.Now()
	nowStr := store.FormatTime(now)

	return s.store.WithTx(ctx, func(tx *sql.Tx) error {
		var status string
		err := tx.QueryRowContext(ctx, `
			SELECT status FROM session WHERE session_id = ? AND user_id = ?
		`, targetSessionID, userID).Scan(&status)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound("session not found")
		}
		if err != nil {
			return fmt.Errorf("lookup session: %w", err)
		}
		if status != "active" {
			return nil
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE session SET status = 'revoked', revoked_at = ?, revoke_reason = ?
			WHERE session_id = ? AND user_id = ? AND status = 'active'
		`, nowStr, reason, targetSessionID, userID); err != nil {
			return fmt.Errorf("revoke session: %w", err)
		}

		beforeHash, _ := store.SHA256JSON(map[string]any{"session_id": targetSessionID, "status": "active"})
		afterHash, _ := store.SHA256JSON(map[string]any{"session_id": targetSessionID, "status": "revoked", "reason": reason})
		_, err = store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			DeviceID:     deviceID,
			ActorType:    "user",
			ActorID:      userID,
			Action:       "auth.session_revoked",
			ResourceRefs: []string{targetSessionID},
			BeforeHash:   beforeHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		})
		return err
	})
}

// SessionInfo is the safe public view of a session (never includes token hashes).
type SessionInfo struct {
	SessionID        string  `json:"session_id"`
	DeviceID         string  `json:"device_id"`
	DeviceName       string  `json:"device_name"`
	Platform         string  `json:"platform"`
	Status           string  `json:"status"`
	CreatedAt        string  `json:"created_at"`
	LastUsedAt       string  `json:"last_used_at"`
	AccessExpiresAt  string  `json:"access_expires_at"`
	RefreshExpiresAt string  `json:"refresh_expires_at"`
	RevokedAt        *string `json:"revoked_at"`
}

// ListSessions returns all sessions for userID ordered newest-first.
func (s *Service) ListSessions(ctx context.Context, userID string) ([]SessionInfo, error) {
	rows, err := s.store.DB().QueryContext(ctx, `
		SELECT s.session_id, s.device_id, d.name, d.platform, s.status,
		       s.created_at, s.last_used_at, s.access_expires_at, s.refresh_expires_at, s.revoked_at
		FROM session s
		JOIN device d ON d.device_id = s.device_id
		WHERE s.user_id = ?
		ORDER BY s.created_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]SessionInfo, 0)
	for rows.Next() {
		var item SessionInfo
		var revoked sql.NullString
		if err := rows.Scan(
			&item.SessionID, &item.DeviceID, &item.DeviceName, &item.Platform, &item.Status,
			&item.CreatedAt, &item.LastUsedAt, &item.AccessExpiresAt, &item.RefreshExpiresAt, &revoked,
		); err != nil {
			return nil, err
		}
		if revoked.Valid {
			v := revoked.String
			item.RevokedAt = &v
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// ChangePasswordInput defines password rotation fields (with optional E2E key re-wrap).
type ChangePasswordInput struct {
	CurrentPassword string          `json:"current_password"`
	NewPassword     string          `json:"new_password"`
	WrappedDataKey  string          `json:"wrapped_data_key,omitempty"`
	KDFParams       json.RawMessage `json:"kdf_params,omitempty"`
}

// ChangePassword verifies current_password, enforces strength rules on new_password,
// updates password_hash (and optional wrapped_data_key), and atomically revokes ALL active sessions for the user.
func (s *Service) ChangePassword(ctx context.Context, userID, deviceID string, in ChangePasswordInput) (int64, error) {
	if in.CurrentPassword == "" || in.NewPassword == "" {
		return 0, ErrInvalidArgument("current_password and new_password are required")
	}
	if in.CurrentPassword == in.NewPassword {
		return 0, ErrWeakPassword("new_password must differ from current_password")
	}

	var email, currentHash, currentWrappedKey, currentKDF string
	err := s.store.DB().QueryRowContext(ctx, `
		SELECT email, password_hash, wrapped_data_key, kdf_params_json
		FROM app_user WHERE user_id = ? AND status = 'active'
	`, userID).Scan(&email, &currentHash, &currentWrappedKey, &currentKDF)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound("user not found")
	}
	if err != nil {
		return 0, fmt.Errorf("lookup user: %w", err)
	}

	if err := bcrypt.CompareHashAndPassword([]byte(currentHash), []byte(in.CurrentPassword)); err != nil {
		return 0, ErrInvalidCredentials()
	}
	if err := ValidatePassword(in.NewPassword, email); err != nil {
		return 0, err
	}

	nextWrappedKey := currentWrappedKey
	if strings.TrimSpace(in.WrappedDataKey) != "" {
		if len(in.WrappedDataKey) > 16384 {
			return 0, ErrInvalidArgument("wrapped_data_key exceeds maximum length")
		}
		nextWrappedKey = strings.TrimSpace(in.WrappedDataKey)
	}
	nextKDF := currentKDF
	if len(in.KDFParams) > 0 {
		nextKDF, err = normalizeKDFParams(in.KDFParams)
		if err != nil {
			return 0, err
		}
	}

	newHash, err := bcrypt.GenerateFromPassword([]byte(in.NewPassword), s.bcryptCost)
	if err != nil {
		return 0, fmt.Errorf("hash new password: %w", err)
	}

	now := s.store.Now()
	nowStr := store.FormatTime(now)
	var revokedCount int64

	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			UPDATE app_user
			SET password_hash = ?, wrapped_data_key = ?, kdf_params_json = ?,
			    password_changed_at = ?, updated_at = ?
			WHERE user_id = ?
		`, string(newHash), nextWrappedKey, nextKDF, nowStr, nowStr, userID); err != nil {
			return fmt.Errorf("update password: %w", err)
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE session
			SET status = 'revoked', revoked_at = ?, revoke_reason = 'password_changed'
			WHERE user_id = ? AND status = 'active'
		`, nowStr, userID)
		if err != nil {
			return fmt.Errorf("revoke all user sessions: %w", err)
		}
		revokedCount, _ = res.RowsAffected()

		beforeHash := store.SHA256String(userID + ":password_before")
		afterHash, _ := store.SHA256JSON(map[string]any{
			"user_id":          userID,
			"revoked_sessions": revokedCount,
			"changed_at":       nowStr,
		})
		_, err = store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			DeviceID:     deviceID,
			ActorType:    "user",
			ActorID:      userID,
			Action:       "auth.password_changed",
			ResourceRefs: []string{userID},
			BeforeHash:   beforeHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		})
		return err
	})
	return revokedCount, err
}

// IssueEmailToken creates a single-use SHA-256 hashed token in email_token.
func (s *Service) IssueEmailToken(ctx context.Context, userID, purpose string) (tokenID, plainToken, expiresAt string, err error) {
	switch purpose {
	case "verify_email", "reset_password", "change_email":
	default:
		return "", "", "", ErrInvalidArgument("unsupported email token purpose")
	}
	tokenID, err = store.NewID("etk_")
	if err != nil {
		return "", "", "", err
	}
	plainToken, tokenHash, err := store.NewOpaqueToken("ys_et_")
	if err != nil {
		return "", "", "", err
	}
	now := s.store.Now()
	nowStr := store.FormatTime(now)
	expiresAt = store.FormatTime(now.Add(EmailTokenTTL))

	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO email_token (token_id, user_id, purpose, token_hash, expires_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?)
		`, tokenID, userID, purpose, tokenHash, expiresAt, nowStr); err != nil {
			return fmt.Errorf("insert email_token: %w", err)
		}
		afterHash, _ := store.SHA256JSON(map[string]any{"token_id": tokenID, "purpose": purpose})
		_, err := store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			ActorType:    "system",
			ActorID:      "auth_service",
			Action:       "auth.email_token_issued",
			ResourceRefs: []string{tokenID, userID},
			BeforeHash:   store.NullJSONHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		})
		return err
	})
	if err != nil {
		return "", "", "", err
	}
	return tokenID, plainToken, expiresAt, nil
}

// ConsumeEmailToken validates and consumes a single-use email token (for verify_email, marks email_verified_at).
func (s *Service) ConsumeEmailToken(ctx context.Context, plainToken, expectedPurpose string) (string, error) {
	if strings.TrimSpace(plainToken) == "" {
		return "", ErrInvalidToken("email token is required")
	}
	tokenHash := store.SHA256String(plainToken)
	now := s.store.Now()
	nowStr := store.FormatTime(now)

	var userID string
	err := s.store.WithTx(ctx, func(tx *sql.Tx) error {
		var (
			tokenID, purpose, expiresStr string
			consumedAt                   sql.NullString
		)
		err := tx.QueryRowContext(ctx, `
			SELECT token_id, user_id, purpose, expires_at, consumed_at
			FROM email_token WHERE token_hash = ?
		`, tokenHash).Scan(&tokenID, &userID, &purpose, &expiresStr, &consumedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvalidToken("invalid email token")
		}
		if err != nil {
			return fmt.Errorf("query email_token: %w", err)
		}
		if expectedPurpose != "" && purpose != expectedPurpose {
			return ErrInvalidToken("email token purpose mismatch")
		}
		if consumedAt.Valid {
			return ErrInvalidToken("email token already consumed")
		}
		exp, err := store.ParseTime(expiresStr)
		if err != nil {
			return err
		}
		if !now.Before(exp) {
			return ErrInvalidToken("email token expired")
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE email_token SET consumed_at = ? WHERE token_id = ? AND consumed_at IS NULL
		`, nowStr, tokenID); err != nil {
			return fmt.Errorf("consume email_token: %w", err)
		}
		if purpose == "verify_email" {
			if _, err := tx.ExecContext(ctx, `
				UPDATE app_user SET email_verified_at = ?, updated_at = ? WHERE user_id = ?
			`, nowStr, nowStr, userID); err != nil {
				return fmt.Errorf("mark email verified: %w", err)
			}
		}

		afterHash, _ := store.SHA256JSON(map[string]any{"token_id": tokenID, "purpose": purpose, "consumed_at": nowStr})
		_, err = store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:       userID,
			ActorType:    "user",
			ActorID:      userID,
			Action:       "auth.email_token_consumed",
			ResourceRefs: []string{tokenID, userID},
			BeforeHash:   store.NullJSONHash,
			AfterHash:    afterHash,
			OccurredAt:   now,
		})
		return err
	})
	return userID, err
}

func isUniqueConstraintError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") || strings.Contains(msg, "constraint failed: UNIQUE")
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}
