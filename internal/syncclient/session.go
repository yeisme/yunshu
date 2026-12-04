package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// RegisterAndLogin creates a new E2E account, generates a random 256-bit data_key,
// derives master_key locally with Argon2id, uploads only wrapped_data_key + kdf_params,
// logs in, keeps access_token in RAM and refresh_token in Keychain, and unlocks the RAM KeyRing.
func (c *Client) RegisterAndLogin(ctx context.Context, email, password, deviceName string) (AuthResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.serverURL == "" {
		return AuthResult{}, errors.New("syncclient: server URL is not configured")
	}
	if strings.TrimSpace(deviceName) != "" {
		c.deviceName = strings.TrimSpace(deviceName)
	}

	kdfParams, err := NewKDFParams(c.kdfMemKiB, c.kdfTime, c.kdfParallel)
	if err != nil {
		return AuthResult{}, err
	}
	masterKey, err := DeriveMasterKey(password, kdfParams)
	if err != nil {
		return AuthResult{}, err
	}
	defer ZeroBytes(masterKey)

	dataKey, err := GenerateDataKey()
	if err != nil {
		return AuthResult{}, err
	}
	defer ZeroBytes(dataKey)

	wrappedKey, err := WrapDataKey(masterKey, dataKey)
	if err != nil {
		return AuthResult{}, err
	}

	regReq := serverRegisterRequest{
		Email:          strings.TrimSpace(email),
		Password:       password,
		WrappedDataKey: wrappedKey,
		KDFParams:      kdfParams,
	}
	var regResp serverRegisterResponse
	if err := c.doJSON(ctx, http.MethodPost, "/v1/auth/register", "", regReq, &regResp); err != nil {
		return AuthResult{}, err
	}

	return c.loginLocked(ctx, regResp.Email, password, c.deviceName)
}

// Login authenticates an existing device/user, derives master_key locally with Argon2id
// from the server-stored kdf_params, unwraps wrapped_data_key into RAM, stores access_token
// in RAM, and stores refresh_token exclusively in Keychain.
func (c *Client) Login(ctx context.Context, email, password, deviceName string) (AuthResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.loginLocked(ctx, email, password, deviceName)
}

func (c *Client) loginLocked(ctx context.Context, email, password, deviceName string) (AuthResult, error) {
	if c.serverURL == "" {
		return AuthResult{}, errors.New("syncclient: server URL is not configured")
	}
	if strings.TrimSpace(deviceName) != "" {
		c.deviceName = strings.TrimSpace(deviceName)
	}

	req := serverLoginRequest{
		Email:          strings.TrimSpace(email),
		Password:       password,
		DeviceID:       c.deviceID,
		DeviceName:     c.deviceName,
		DevicePlatform: c.devicePlatform,
	}
	var resp serverAuthTokenResponse
	if err := c.doJSON(ctx, http.MethodPost, "/v1/auth/login", "", req, &resp); err != nil {
		return AuthResult{}, err
	}

	// Derive master_key locally with Argon2id and unwrap data_key in memory.
	var kdfParams KDFParams
	if err := json.Unmarshal(resp.KDFParams, &kdfParams); err != nil {
		return AuthResult{}, fmt.Errorf("parse server kdf_params: %w", err)
	}
	masterKey, err := DeriveMasterKey(password, kdfParams)
	if err != nil {
		return AuthResult{}, err
	}
	defer ZeroBytes(masterKey)

	dataKey, err := UnwrapDataKey(masterKey, resp.WrappedDataKey)
	if err != nil {
		return AuthResult{}, err
	}
	defer ZeroBytes(dataKey)

	if err := c.keys.SetDataKey(dataKey, 1); err != nil {
		return AuthResult{}, err
	}

	accessExp, _ := parseTimestampFlexible(resp.AccessExpiresAt)
	if _, err := c.custody.StoreSession(resp.UserID, resp.DeviceID, resp.AccessToken, accessExp, resp.RefreshToken); err != nil {
		c.keys.Lock()
		return AuthResult{}, err
	}

	c.userID = resp.UserID
	c.email = strings.ToLower(strings.TrimSpace(email))
	c.deviceID = resp.DeviceID
	c.sessionID = resp.SessionID

	kdfCanonical := "{}"
	if len(resp.KDFParams) > 0 && json.Valid(resp.KDFParams) {
		kdfCanonical = string(resp.KDFParams)
	}
	nowStr := c.nowRFC3339()
	if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET server_url = ?, user_id = ?, email = ?, device_id = ?, device_name = ?,
			    session_id = ?, wrapped_data_key = ?, kdf_params_json = ?, key_version = 1,
			    last_error = '', updated_at = ?
			WHERE profile_id = ?`,
			c.serverURL, c.userID, c.email, c.deviceID, c.deviceName,
			c.sessionID, resp.WrappedDataKey, kdfCanonical, nowStr, c.profileID,
		)
		return err
	}); err != nil {
		return AuthResult{}, err
	}

	return AuthResult{
		UserID:         c.userID,
		Email:          c.email,
		DeviceID:       c.deviceID,
		DeviceName:     c.deviceName,
		SessionID:      c.sessionID,
		TokenCustody:   c.custody.Mode(),
		E2EUnlocked:    c.keys.Unlocked(),
		WrappedDataKey: resp.WrappedDataKey,
	}, nil
}

// RefreshSession loads the refresh credential from Keychain, calls POST /v1/auth/refresh,
// and rotates both the RAM access token and Keychain refresh credential.
func (c *Client) RefreshSession(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.refreshSessionLocked(ctx)
}

func (c *Client) refreshSessionLocked(ctx context.Context) error {
	if c.serverURL == "" {
		return errors.New("syncclient: server URL is not configured")
	}
	rt, err := c.custody.LoadRefreshToken()
	if err != nil {
		return fmt.Errorf("load refresh token from keychain: %w", err)
	}
	body := map[string]string{"refresh_token": rt}
	var resp serverAuthTokenResponse
	if err := c.doJSON(ctx, http.MethodPost, "/v1/auth/refresh", "", body, &resp); err != nil {
		return err
	}
	accessExp, _ := parseTimestampFlexible(resp.AccessExpiresAt)
	if _, err := c.custody.StoreSession(resp.UserID, resp.DeviceID, resp.AccessToken, accessExp, resp.RefreshToken); err != nil {
		return err
	}
	c.userID = resp.UserID
	c.deviceID = resp.DeviceID
	c.sessionID = resp.SessionID
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET session_id = ?, updated_at = ? WHERE profile_id = ?`, c.sessionID, c.nowRFC3339(), c.profileID)
		return err
	})
}

// Logout revokes the server session (best-effort), wipes RAM keys and access token,
// and deletes the refresh entry from Keychain.
func (c *Client) Logout(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	tok, _ := c.custody.AccessToken(c.now())
	if c.serverURL != "" && tok != "" {
		var ignored map[string]any
		_ = c.doJSON(ctx, http.MethodPost, "/v1/auth/logout", tok, nil, &ignored)
	}
	c.keys.Lock()
	if err := c.custody.ClearAll(); err != nil {
		return err
	}
	c.sessionID = ""
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET session_id = '', updated_at = ? WHERE profile_id = ?`, c.nowRFC3339(), c.profileID)
		return err
	})
}

func (c *Client) ensureAccessTokenLocked(ctx context.Context) (string, error) {
	tok, expired := c.custody.AccessToken(c.now())
	if tok != "" && !expired {
		return tok, nil
	}
	if err := c.refreshSessionLocked(ctx); err != nil {
		return "", err
	}
	tok, _ = c.custody.AccessToken(c.now())
	if tok == "" {
		return "", errors.New("syncclient: no active access token after refresh")
	}
	return tok, nil
}
