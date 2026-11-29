package syncclient

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

// Client orchestrates E2E-encrypted push/pull sync, Keychain token custody,
// offline outbox durability, and field-level LWW conflict resolution for a local SQLite store.
type Client struct {
	store      *store.Store
	httpClient *http.Client
	custody    *TokenCustody
	keys       *KeyRing
	clock      func() time.Time

	mu             sync.Mutex
	serverURL      string
	deviceName     string
	devicePlatform string
	userID         string
	email          string
	deviceID       string
	sessionID      string
	kdfMemKiB      uint32
	kdfTime        uint32
	kdfParallel    uint8
}

// New constructs a Client bound to st and ensures the local sync metadata tables exist.
func New(st *store.Store, cfg Config) (*Client, error) {
	if st == nil {
		return nil, errors.New("syncclient: store is required")
	}
	clock := cfg.Clock
	if clock == nil {
		clock = time.Now
	}
	httpCli := cfg.HTTPClient
	if httpCli == nil {
		httpCli = &http.Client{Timeout: 15 * time.Second}
	}
	devName := strings.TrimSpace(cfg.DeviceName)
	if devName == "" {
		devName = defaultDeviceName()
	}
	devPlat := strings.ToLower(strings.TrimSpace(cfg.DevicePlatform))
	if devPlat == "" {
		devPlat = defaultDevicePlatform()
	}
	kdfMem := cfg.KDFMemoryKiB
	if kdfMem == 0 {
		kdfMem = DefaultArgon2MemoryKiB
	}
	kdfTime := cfg.KDFTime
	if kdfTime == 0 {
		kdfTime = DefaultArgon2Time
	}
	kdfPar := cfg.KDFParallelism
	if kdfPar == 0 {
		kdfPar = DefaultArgon2Parallelism
	}

	c := &Client{
		store:          st,
		httpClient:     httpCli,
		custody:        NewTokenCustody(cfg.Keychain, cfg.KeychainSvc),
		keys:           NewKeyRing(),
		clock:          clock,
		serverURL:      sanitizeServerURL(cfg.ServerURL),
		deviceName:     devName,
		devicePlatform: devPlat,
		kdfMemKiB:      kdfMem,
		kdfTime:        kdfTime,
		kdfParallel:    kdfPar,
	}

	nowStr := c.nowRFC3339()
	if err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		return ensureSyncSchemaTx(context.Background(), tx, nowStr)
	}); err != nil {
		return nil, fmt.Errorf("syncclient init schema: %w", err)
	}

	if err := c.hydrateState(context.Background()); err != nil {
		return nil, fmt.Errorf("syncclient hydrate state: %w", err)
	}
	return c, nil
}

func (c *Client) hydrateState(ctx context.Context) error {
	return c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var srvURL, uid, email, devID, devName, sessID string
		var keyVer int
		err := tx.QueryRowContext(ctx, `
			SELECT server_url, user_id, email, device_id, device_name, session_id, key_version
			FROM sync_state WHERE profile_id = 'default'`).Scan(&srvURL, &uid, &email, &devID, &devName, &sessID, &keyVer)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if c.serverURL == "" && srvURL != "" {
			c.serverURL = sanitizeServerURL(srvURL)
		}
		c.userID = uid
		c.email = email
		c.deviceID = devID
		// The saved name belongs to the saved device_id, so it replaces a
		// placeholder; a configured custom name is kept.
		if devName != "" && isPlaceholderDeviceName(c.deviceName) {
			c.deviceName = devName
		}
		c.sessionID = sessID
		if uid != "" && devID != "" {
			c.custody.BindAccount(uid, devID)
		}
		return nil
	})
}

// isPlaceholderDeviceName reports whether name is empty or the
// defaultDeviceName() of any platform (custody_darwin.go, custody_windows.go,
// custody_other.go) rather than a name the user chose. Listing every platform
// makes the rule the same on each OS; defaultDeviceName() is checked too so
// this build's own default always counts.
func isPlaceholderDeviceName(name string) bool {
	switch strings.TrimSpace(name) {
	case "", defaultDeviceName(), "MacBook · 云枢", "Windows · 云枢", "Other · 云枢":
		return true
	}
	return false
}

func sanitizeServerURL(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), "/")
}

func (c *Client) now() time.Time {
	return c.clock().UTC()
}

func (c *Client) nowRFC3339() string {
	return c.now().Format(time.RFC3339Nano)
}

// SetServerURL updates the sync server endpoint (e.g. http://127.0.0.1:8787).
func (c *Client) SetServerURL(ctx context.Context, rawURL string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	clean := sanitizeServerURL(rawURL)
	c.serverURL = clean
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET server_url = ?, updated_at = ? WHERE profile_id = 'default'`, clean, c.nowRFC3339())
		return err
	})
}

// Custody exposes read-only token custody inspection (never returns raw secrets).
func (c *Client) Custody() *TokenCustody { return c.custody }

// KeyRing exposes the in-memory E2E key ring.
func (c *Client) KeyRing() *KeyRing { return c.keys }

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
			WHERE profile_id = 'default'`,
			c.serverURL, c.userID, c.email, c.deviceID, c.deviceName,
			c.sessionID, resp.WrappedDataKey, kdfCanonical, nowStr,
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
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET session_id = ?, updated_at = ? WHERE profile_id = 'default'`, c.sessionID, c.nowRFC3339())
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
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET session_id = '', updated_at = ? WHERE profile_id = 'default'`, c.nowRFC3339())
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

// doAuthedJSON executes an authenticated request and automatically retries once via
// Keychain refresh rotation on HTTP 401.
func (c *Client) doAuthedJSON(ctx context.Context, method, path string, reqBody, respOut any) error {
	tok, err := c.ensureAccessTokenLocked(ctx)
	if err != nil {
		return err
	}
	err = c.doJSON(ctx, method, path, tok, reqBody, respOut)
	if err == nil {
		return nil
	}
	var apiErr *ServerAPIError
	if errors.As(err, &apiErr) && apiErr.HTTPStatus == http.StatusUnauthorized {
		if rErr := c.refreshSessionLocked(ctx); rErr == nil {
			tok2, _ := c.custody.AccessToken(c.now())
			if tok2 != "" {
				return c.doJSON(ctx, method, path, tok2, reqBody, respOut)
			}
		}
	}
	return err
}

func (c *Client) doJSON(ctx context.Context, method, path, bearer string, reqBody, respOut any) error {
	if c.serverURL == "" {
		return errors.New("syncclient: server URL is not configured")
	}
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return fmt.Errorf("marshal request: %w", err)
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.serverURL+path, bodyReader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("sync http %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("read sync response: %w", err)
	}

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if respOut != nil && len(bytes.TrimSpace(respBytes)) > 0 {
			if err := json.Unmarshal(respBytes, respOut); err != nil {
				return fmt.Errorf("decode response %s %s: %w", method, path, err)
			}
		}
		return nil
	}

	var errEnv serverErrorEnvelope
	_ = json.Unmarshal(respBytes, &errEnv)
	if resp.StatusCode == http.StatusConflict && errEnv.Error.Code == "YUNSHU_REVISION_CONFLICT" {
		var srvRev int64
		if errEnv.ServerRevision != nil {
			srvRev = *errEnv.ServerRevision
		}
		return &RevisionConflictError{
			Code:           errEnv.Error.Code,
			Message:        errEnv.Error.Message,
			ServerSeq:      errEnv.ServerSeq,
			ServerRevision: srvRev,
			Conflicts:      errEnv.Conflicts,
		}
	}
	code := errEnv.Error.Code
	if code == "" {
		code = fmt.Sprintf("HTTP_%d", resp.StatusCode)
	}
	msg := errEnv.Error.Message
	if msg == "" {
		msg = strings.TrimSpace(string(respBytes))
	}
	return &ServerAPIError{
		HTTPStatus: resp.StatusCode,
		Code:       code,
		Message:    msg,
		Retryable:  errEnv.Error.Retryable || resp.StatusCode >= 500,
	}
}

// ---- Outbox & Push ----

type outboxEntityMeta struct {
	EntityType   string          `json:"entity_type"`
	EntityID     string          `json:"entity_id"`
	MaxLocalSeq  int64           `json:"max_local_seq"`
	SnapshotJSON json.RawMessage `json:"snapshot_json"`
	UpdatedAt    string          `json:"updated_at"`
}

type outboxRow struct {
	BatchID        int64
	IdempotencyKey string
	MaxLocalSeq    int64
	Request        serverPushRequest
	Meta           []outboxEntityMeta
}

// Push packs unpushed local changelog mutations into E2E-encrypted batch(es) with
// idempotency_key and base_revision, sending them to POST /v1/sync/push.
// If offline or transport fails, data remains intact in local changelog and sync_outbox
// for automatic catch-up once connectivity returns.
func (c *Client) Push(ctx context.Context) (PushResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pushLocked(ctx, "")
}

// PushWithIdempotencyKey behaves like Push but uses an explicit caller-provided idempotency_key
// for the first newly packed batch (useful for deterministic retries and idempotency verification).
func (c *Client) PushWithIdempotencyKey(ctx context.Context, idempotencyKey string) (PushResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pushLocked(ctx, strings.TrimSpace(idempotencyKey))
}

// ReplayPushRequest re-sends an identical push request with the same idempotency_key (for testing
// exact-once idempotency replay against the server).
func (c *Client) ReplayPushRequest(ctx context.Context, idempotencyKey string, changes []serverPushChange) (PushResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	req := serverPushRequest{IdempotencyKey: idempotencyKey, Changes: changes}
	var resp serverPushResponse
	if err := c.doAuthedJSON(ctx, http.MethodPost, "/v1/sync/push", req, &resp); err != nil {
		return PushResult{}, err
	}
	return PushResult{
		PushedCount:    len(resp.Applied),
		BatchesSent:    1,
		Replayed:       resp.Replayed,
		ServerSeq:      resp.ServerSeq,
		IdempotencyKey: resp.IdempotencyKey,
	}, nil
}

func (c *Client) pushLocked(ctx context.Context, overrideKey string) (PushResult, error) {
	if !c.keys.Unlocked() {
		return PushResult{}, ErrKeyLocked
	}
	var total PushResult

	// 1. Flush any previously built un-ACKed encrypted outbox batches first (preserves exact
	//    idempotency_key + ciphertext across offline retries and lost ACKs).
	if err := c.flushOutboxLocked(ctx, &total); err != nil {
		c.recordLastError(ctx, err.Error())
		return total, err
	}

	// 2. Pack new unpushed local changelog rows into encrypted outbox batch(es) and flush.
	if err := c.enqueueLocalChangelogLocked(ctx, overrideKey); err != nil {
		c.recordLastError(ctx, err.Error())
		return total, err
	}
	if err := c.flushOutboxLocked(ctx, &total); err != nil {
		c.recordLastError(ctx, err.Error())
		return total, err
	}

	c.recordLastError(ctx, "")
	return total, nil
}

func (c *Client) enqueueLocalChangelogLocked(ctx context.Context, overrideKey string) error {
	var rows []localChangelogRow
	var serverRevs map[string]int64

	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var lastPushed int64
		if err := tx.QueryRowContext(ctx, `SELECT last_pushed_local_seq FROM sync_state WHERE profile_id = 'default'`).Scan(&lastPushed); err != nil {
			return err
		}
		qRows, err := tx.QueryContext(ctx, `
			SELECT seq, change_id, entity_type, entity_id, op, revision, payload_json,
			       audit_id, idempotency_key, actor_id, entrypoint, occurred_at
			FROM changelog
			WHERE seq > ?
			  AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)
			ORDER BY seq ASC`, lastPushed)
		if err != nil {
			return err
		}
		defer qRows.Close()
		for qRows.Next() {
			var r localChangelogRow
			if err := qRows.Scan(
				&r.Seq, &r.ChangeID, &r.EntityType, &r.EntityID, &r.Op, &r.Revision, &r.PayloadJSON,
				&r.AuditID, &r.IdempotencyKey, &r.ActorID, &r.Entrypoint, &r.OccurredAt,
			); err != nil {
				return err
			}
			rows = append(rows, r)
		}
		if err := qRows.Err(); err != nil {
			return err
		}

		serverRevs = make(map[string]int64, len(rows))
		for _, r := range rows {
			k := entityKey(r.EntityType, r.EntityID)
			if _, ok := serverRevs[k]; ok {
				continue
			}
			var rev int64
			err := tx.QueryRowContext(ctx, `
				SELECT server_revision FROM sync_entity_state
				WHERE entity_type = ? AND entity_id = ?`, r.EntityType, r.EntityID).Scan(&rev)
			if errors.Is(err, sql.ErrNoRows) {
				rev = 0
			} else if err != nil {
				return err
			}
			serverRevs[k] = rev
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	// Build ordered batches where each batch contains at most one mutation per (entity_type, entity_id).
	// If an entity has multiple unpushed changes, coalesce them unless a never-pushed entity (base_rev=0)
	// transitions to void (which server requires as create@0 then void@1).
	type pendingItem struct {
		entityType      string
		entityID        string
		baseRev         int64
		serverOp        string
		localOp         string
		snapshot        json.RawMessage
		extra           json.RawMessage
		clientUpdatedAt string
		maxLocalSeq     int64
	}

	var batches [][]pendingItem
	currentBatch := make([]pendingItem, 0)
	currentIndex := make(map[string]int)

	flushBatch := func() {
		if len(currentBatch) > 0 {
			batches = append(batches, currentBatch)
			currentBatch = make([]pendingItem, 0)
			currentIndex = make(map[string]int)
		}
	}

	for _, r := range rows {
		snap, extra, err := extractSnapshotFromChangelog(r)
		if err != nil {
			return err
		}
		k := entityKey(r.EntityType, r.EntityID)
		baseRev := serverRevs[k]

		if idx, exists := currentIndex[k]; exists {
			existing := &currentBatch[idx]
			if existing.baseRev == 0 && r.Op == "void" {
				// Server forbids op="void" with base_revision=0: commit the create first, then void@1.
				flushBatch()
				serverRevs[k] = 1
				currentIndex[k] = len(currentBatch)
				currentBatch = append(currentBatch, pendingItem{
					entityType:      r.EntityType,
					entityID:        r.EntityID,
					baseRev:         1,
					serverOp:        "void",
					localOp:         r.Op,
					snapshot:        snap,
					extra:           extra,
					clientUpdatedAt: r.OccurredAt,
					maxLocalSeq:     r.Seq,
				})
				continue
			}
			// Coalesce onto the existing pending item in this batch.
			existing.snapshot = snap
			if len(extra) > 0 {
				existing.extra = extra
			}
			existing.localOp = r.Op
			existing.clientUpdatedAt = r.OccurredAt
			existing.maxLocalSeq = r.Seq
			if r.Op == "void" && existing.baseRev >= 1 {
				existing.serverOp = "void"
			}
			continue
		}

		if len(currentBatch) >= defaultPushBatchLimit {
			flushBatch()
		}

		srvOp := mapToServerOp(baseRev, r.Op)
		currentIndex[k] = len(currentBatch)
		currentBatch = append(currentBatch, pendingItem{
			entityType:      r.EntityType,
			entityID:        r.EntityID,
			baseRev:         baseRev,
			serverOp:        srvOp,
			localOp:         r.Op,
			snapshot:        snap,
			extra:           extra,
			clientUpdatedAt: r.OccurredAt,
			maxLocalSeq:     r.Seq,
		})
	}
	flushBatch()

	nowStr := c.nowRFC3339()
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		for bIdx, items := range batches {
			pushChanges := make([]serverPushChange, 0, len(items))
			metaList := make([]outboxEntityMeta, 0, len(items))
			var maxSeq int64
			for _, it := range items {
				env := encryptedEntityEnvelope{
					SchemaVersion:   1,
					EntityType:      it.entityType,
					EntityID:        it.entityID,
					Op:              it.serverOp,
					LocalOp:         it.localOp,
					ClientUpdatedAt: it.clientUpdatedAt,
					DeviceID:        c.deviceID,
					Snapshot:        it.snapshot,
					Extra:           it.extra,
				}
				plainBytes, err := json.Marshal(env)
				if err != nil {
					return err
				}
				ct, nonce, keyVer, err := c.keys.Encrypt(it.entityType, it.entityID, plainBytes)
				if err != nil {
					return err
				}
				pushChanges = append(pushChanges, serverPushChange{
					EntityType:      it.entityType,
					EntityID:        it.entityID,
					Op:              it.serverOp,
					BaseRevision:    it.baseRev,
					Ciphertext:      ct,
					Nonce:           nonce,
					KeyVersion:      keyVer,
					ClientUpdatedAt: normalizeRFC3339(it.clientUpdatedAt, nowStr),
				})
				metaList = append(metaList, outboxEntityMeta{
					EntityType:   it.entityType,
					EntityID:     it.entityID,
					MaxLocalSeq:  it.maxLocalSeq,
					SnapshotJSON: it.snapshot,
					UpdatedAt:    it.clientUpdatedAt,
				})
				if it.maxLocalSeq > maxSeq {
					maxSeq = it.maxLocalSeq
				}
			}

			idemKey := "push_" + model.NewRequestID()
			if bIdx == 0 && overrideKey != "" {
				idemKey = overrideKey
			}
			reqPayload := serverPushRequest{
				IdempotencyKey: idemKey,
				Changes:        pushChanges,
			}
			reqJSON, err := json.Marshal(reqPayload)
			if err != nil {
				return err
			}
			metaJSON, err := json.Marshal(metaList)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO sync_outbox(idempotency_key, max_local_seq, request_json, entity_meta_json, created_at)
				VALUES(?, ?, ?, ?, ?)`,
				idemKey, maxSeq, string(reqJSON), string(metaJSON), nowStr,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

func (c *Client) flushOutboxLocked(ctx context.Context, total *PushResult) error {
	for {
		var rows []outboxRow
		err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
			q, err := tx.QueryContext(ctx, `
				SELECT batch_id, idempotency_key, max_local_seq, request_json, entity_meta_json
				FROM sync_outbox ORDER BY batch_id ASC`)
			if err != nil {
				return err
			}
			defer q.Close()
			for q.Next() {
				var r outboxRow
				var reqRaw, metaRaw string
				if err := q.Scan(&r.BatchID, &r.IdempotencyKey, &r.MaxLocalSeq, &reqRaw, &metaRaw); err != nil {
					return err
				}
				if err := json.Unmarshal([]byte(reqRaw), &r.Request); err != nil {
					return err
				}
				if err := json.Unmarshal([]byte(metaRaw), &r.Meta); err != nil {
					return err
				}
				rows = append(rows, r)
			}
			return q.Err()
		})
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}

		for _, batch := range rows {
			var resp serverPushResponse
			if err := c.doAuthedJSON(ctx, http.MethodPost, "/v1/sync/push", batch.Request, &resp); err != nil {
				return err
			}

			appliedByKey := make(map[string]serverAppliedChange, len(resp.Applied))
			for _, a := range resp.Applied {
				appliedByKey[entityKey(a.EntityType, a.EntityID)] = a
			}

			nowStr := c.nowRFC3339()
			if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
				for _, m := range batch.Meta {
					a, ok := appliedByKey[entityKey(m.EntityType, m.EntityID)]
					if !ok {
						continue
					}
					if m.EntityType != EntityTypeSyncConflict {
						if _, err := tx.ExecContext(ctx, `
							INSERT INTO sync_entity_state(
								entity_type, entity_id, server_revision, last_server_seq,
								last_synced_local_seq, base_snapshot_json, last_updated_at
							) VALUES (?, ?, ?, ?, ?, ?, ?)
							ON CONFLICT(entity_type, entity_id) DO UPDATE SET
								server_revision = excluded.server_revision,
								last_server_seq = excluded.last_server_seq,
								last_synced_local_seq = MAX(sync_entity_state.last_synced_local_seq, excluded.last_synced_local_seq),
								base_snapshot_json = excluded.base_snapshot_json,
								last_updated_at = excluded.last_updated_at`,
							m.EntityType, m.EntityID, a.Revision, a.Seq,
							m.MaxLocalSeq, normalizeRawJSON(m.SnapshotJSON), nowStr,
						); err != nil {
							return err
						}
					}
				}
				if _, err := tx.ExecContext(ctx, `DELETE FROM sync_outbox WHERE batch_id = ?`, batch.BatchID); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, `
					UPDATE sync_state
					SET last_pushed_local_seq = MAX(last_pushed_local_seq, ?),
					    last_server_seq = MAX(last_server_seq, ?),
					    last_synced_at = ?,
					    last_error = '',
					    updated_at = ?
					WHERE profile_id = 'default'`,
					batch.MaxLocalSeq, resp.ServerSeq, nowStr, nowStr,
				); err != nil {
					return err
				}
				return nil
			}); err != nil {
				return err
			}

			total.PushedCount += len(resp.Applied)
			total.BatchesSent++
			if resp.Replayed {
				total.Replayed = true
			}
			if resp.ServerSeq > total.ServerSeq {
				total.ServerSeq = resp.ServerSeq
			}
			total.IdempotencyKey = resp.IdempotencyKey
		}
		return nil
	}
}

func (c *Client) clearStaleOutboxLocked(ctx context.Context) error {
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM sync_outbox`)
		return err
	})
}

// ---- Pull & Field-Level LWW Conflict Resolution ----

// Pull incrementally fetches encrypted changes using GET /v1/sync/pull?after=<cursor>,
// decrypts payloads with the in-memory data_key, applies them to the local SQLite database
// (resolving concurrent same-field edits via field-level LWW + audit permission_used="sync.lww"),
// and advances the local cursor.
func (c *Client) Pull(ctx context.Context) (PullResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pullLocked(ctx)
}

func (c *Client) pullLocked(ctx context.Context) (PullResult, error) {
	if !c.keys.Unlocked() {
		return PullResult{}, ErrKeyLocked
	}
	res := PullResult{Conflicts: []ConflictRecord{}}

	var cursor int64
	if err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT last_pulled_seq FROM sync_state WHERE profile_id = 'default'`).Scan(&cursor)
	}); err != nil {
		return PullResult{}, err
	}

	var allChanges []serverChangeRecord
	for {
		path := fmt.Sprintf("/v1/sync/pull?after=%s&limit=%d", url.QueryEscape(strconv.FormatInt(cursor, 10)), defaultPullBatchLimit)
		var page serverPullResponse
		if err := c.doAuthedJSON(ctx, http.MethodGet, path, nil, &page); err != nil {
			c.recordLastError(ctx, err.Error())
			return res, err
		}
		if page.ServerSeq > res.ServerSeq {
			res.ServerSeq = page.ServerSeq
		}
		allChanges = append(allChanges, page.Changes...)
		if page.NextSeq > cursor {
			cursor = page.NextSeq
		}
		if !page.HasMore {
			break
		}
	}

	// For non-venture entities with multiple remote revisions in the same pull window,
	// coalesce to the latest revision per (entity_type, entity_id) so a burst of remote
	// edits resolves cleanly against local unpushed edits in a single LWW merge.
	latestSeqByEntity := make(map[string]int64, len(allChanges))
	for _, ch := range allChanges {
		if ch.EntityType == EntityTypeSyncConflict || ch.EntityType == "venture" {
			continue
		}
		k := entityKey(ch.EntityType, ch.EntityID)
		if ch.Seq > latestSeqByEntity[k] {
			latestSeqByEntity[k] = ch.Seq
		}
	}

	for _, ch := range allChanges {
		if ch.EntityType != EntityTypeSyncConflict && ch.EntityType != "venture" {
			if latestSeqByEntity[entityKey(ch.EntityType, ch.EntityID)] > ch.Seq {
				if err := c.advanceCursorOnly(ctx, ch.Seq); err != nil {
					return res, err
				}
				continue
			}
		}
		applied, skippedSelf, conflictRec, err := c.applyRemoteChangeLocked(ctx, ch)
		if err != nil {
			c.recordLastError(ctx, err.Error())
			return res, err
		}
		if skippedSelf {
			res.SkippedSelf++
		} else if applied {
			res.PulledCount++
		}
		if conflictRec != nil {
			res.ConflictCount++
			res.Conflicts = append(res.Conflicts, *conflictRec)
		}
		if ch.Seq > cursor {
			cursor = ch.Seq
		}
	}

	// Persist cursor and server_seq even if pull returned 0 changes.
	nowStr := c.nowRFC3339()
	if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_pulled_seq = MAX(last_pulled_seq, ?),
			    last_server_seq = MAX(last_server_seq, ?),
			    last_error = '',
			    updated_at = ?
			WHERE profile_id = 'default'`,
			cursor, res.ServerSeq, nowStr,
		)
		return err
	}); err != nil {
		return res, err
	}
	res.CursorSeq = cursor

	return res, nil
}

func (c *Client) applyRemoteChangeLocked(ctx context.Context, ch serverChangeRecord) (applied bool, skippedSelf bool, conflictOut *ConflictRecord, err error) {
	// Check if this change is already applied (e.g. our own previously pushed mutation).
	var existingSrvRev, existingSrvSeq int64
	var baseSnapJSON string
	var hasState bool
	var unpushedSeqs []int64
	var latestLocalTS string
	var latestLocalChangeID string
	var latestLocalOp string

	err = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var lastPushed int64
		if err := tx.QueryRowContext(ctx, `SELECT last_pushed_local_seq FROM sync_state WHERE profile_id = 'default'`).Scan(&lastPushed); err != nil {
			return err
		}

		err := tx.QueryRowContext(ctx, `
			SELECT server_revision, last_server_seq, base_snapshot_json
			FROM sync_entity_state
			WHERE entity_type = ? AND entity_id = ?`, ch.EntityType, ch.EntityID,
		).Scan(&existingSrvRev, &existingSrvSeq, &baseSnapJSON)
		if err == nil {
			hasState = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		if ch.EntityType != EntityTypeSyncConflict {
			rows, err := tx.QueryContext(ctx, `
				SELECT seq, change_id, op, occurred_at
				FROM changelog
				WHERE seq > ?
				  AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)
				  AND entity_type = ? AND entity_id = ?
				ORDER BY seq ASC`, lastPushed, ch.EntityType, ch.EntityID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var seq int64
				var chID, op, occ string
				if err := rows.Scan(&seq, &chID, &op, &occ); err != nil {
					return err
				}
				unpushedSeqs = append(unpushedSeqs, seq)
				latestLocalChangeID = chID
				latestLocalOp = op
				latestLocalTS = occ
			}
			return rows.Err()
		}
		return nil
	})
	if err != nil {
		return false, false, nil, err
	}

	// Self-originated change already reflected locally -> advance cursor only.
	if ch.DeviceID == c.deviceID && ((hasState && existingSrvRev >= ch.Revision) || ch.EntityType == EntityTypeSyncConflict) {
		if ch.EntityType == EntityTypeSyncConflict {
			var confExists bool
			_ = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sync_conflicts WHERE conflict_id = ?)`, ch.EntityID).Scan(&confExists)
			})
			if confExists {
				return false, true, nil, c.advanceCursorOnly(ctx, ch.Seq)
			}
		} else {
			return false, true, nil, c.advanceCursorOnly(ctx, ch.Seq)
		}
	}

	// Decrypt E2E payload using RAM data_key + entity AAD.
	plainBytes, err := c.keys.Decrypt(ch.EntityType, ch.EntityID, ch.KeyVersion, ch.Ciphertext, ch.Nonce)
	if err != nil {
		return false, false, nil, fmt.Errorf("decrypt seq=%d (%s/%s): %w", ch.Seq, ch.EntityType, ch.EntityID, err)
	}
	var env encryptedEntityEnvelope
	if err := json.Unmarshal(plainBytes, &env); err != nil {
		return false, false, nil, fmt.Errorf("decode decrypted envelope seq=%d: %w", ch.Seq, err)
	}

	remoteTS := env.ClientUpdatedAt
	if remoteTS == "" && ch.ClientUpdatedAt != nil {
		remoteTS = *ch.ClientUpdatedAt
	}
	if remoteTS == "" {
		remoteTS = ch.CreatedAt
	}

	nowStr := c.nowRFC3339()

	// Fast path: no unpushed local edits on this entity -> apply remote state directly.
	if len(unpushedSeqs) == 0 {
		err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
			auditIdemKey := fmt.Sprintf("sync_pull:%s:%d", ch.ChangeID, ch.Seq)
			if _, err := applyEntitySnapshotTx(
				ctx, tx,
				ch.EntityType, ch.EntityID,
				env.LocalOp, ch.Revision,
				env.Snapshot, env.Extra,
				ActionSyncPullApply, PermissionSyncPull,
				[]string{ch.EntityID}, []string{ch.ChangeID},
				auditIdemKey, c.deviceID, nowStr,
				ch.EntityType != EntityTypeSyncConflict,
			); err != nil {
				return err
			}
			if ch.EntityType != EntityTypeSyncConflict {
				if _, err := tx.ExecContext(ctx, `
					INSERT INTO sync_entity_state(
						entity_type, entity_id, server_revision, last_server_seq,
						last_synced_local_seq, base_snapshot_json, last_updated_at
					) VALUES (?, ?, ?, ?, 0, ?, ?)
					ON CONFLICT(entity_type, entity_id) DO UPDATE SET
						server_revision = excluded.server_revision,
						last_server_seq = excluded.last_server_seq,
						base_snapshot_json = excluded.base_snapshot_json,
						last_updated_at = excluded.last_updated_at`,
					ch.EntityType, ch.EntityID, ch.Revision, ch.Seq,
					normalizeRawJSON(env.Snapshot), nowStr,
				); err != nil {
					return err
				}
			}
			_, err := tx.ExecContext(ctx, `
				UPDATE sync_state
				SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
				WHERE profile_id = 'default'`, ch.Seq, nowStr)
			return err
		})
		if err != nil {
			return false, false, nil, err
		}
		return true, false, nil, nil
	}

	// Conflict path: remote change collided with unpushed local mutation(s) on the same entity.
	// Perform field-level LWW merge, record audit with permission_used="sync.lww", persist a
	// sync_conflict record, and queue the rebased entity + conflict record into sync_outbox
	// so both sides converge AND both sides can pull the conflict record.
	var localSnapJSON []byte
	err = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		raw, ok, lErr := loadCurrentEntitySnapshotTx(ctx, tx, ch.EntityType, ch.EntityID)
		if lErr != nil {
			return lErr
		}
		if ok {
			localSnapJSON = raw
		}
		return nil
	})
	if err != nil {
		return false, false, nil, err
	}

	resolvedRev := ch.Revision + 1
	outcome, err := mergeSnapshotsLWW(
		ch.EntityType,
		[]byte(baseSnapJSON), localSnapJSON, env.Snapshot,
		latestLocalTS, remoteTS,
		c.deviceID, ch.DeviceID,
		resolvedRev, nowStr,
	)
	if err != nil {
		return false, false, nil, fmt.Errorf("lww merge %s/%s: %w", ch.EntityType, ch.EntityID, err)
	}
	if outcome.MergedEqualsRemote {
		resolvedRev = ch.Revision
	}

	conflictID := "conf_" + model.NewRequestID()
	var createdConflict *ConflictRecord

	err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		auditIdemKey := fmt.Sprintf("sync_lww:%s:%s:%d", conflictID, ch.ChangeID, ch.Seq)
		refs := []string{ch.EntityID}
		if len(outcome.ConflictingFields) > 0 {
			refs = append(refs, conflictID)
		}
		evRefs := []string{ch.ChangeID}
		if latestLocalChangeID != "" {
			evRefs = append(evRefs, latestLocalChangeID)
		}

		// 1. Apply merged state locally + immutable hash-chained audit with permission_used="sync.lww".
		auditEntry, err := applyEntitySnapshotTx(
			ctx, tx,
			ch.EntityType, ch.EntityID,
			latestLocalOp, resolvedRev,
			outcome.MergedJSON, env.Extra,
			ActionSyncConflictResolve, PermissionSyncLWW,
			refs, evRefs,
			auditIdemKey, c.deviceID, nowStr,
			true,
		)
		if err != nil {
			return err
		}

		// 2. Mark old unpushed local changelog seqs for this entity as superseded so they
		//    will not be re-pushed with the stale base_revision.
		for _, seq := range unpushedSeqs {
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO sync_applied_changelog_seqs(local_seq) VALUES(?)`, seq); err != nil {
				return err
			}
		}

		// 3. Update entity sync baseline to server head (ch.Revision).
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO sync_entity_state(
				entity_type, entity_id, server_revision, last_server_seq,
				last_synced_local_seq, base_snapshot_json, last_updated_at
			) VALUES (?, ?, ?, ?, 0, ?, ?)
			ON CONFLICT(entity_type, entity_id) DO UPDATE SET
				server_revision = excluded.server_revision,
				last_server_seq = excluded.last_server_seq,
				base_snapshot_json = excluded.base_snapshot_json,
				last_updated_at = excluded.last_updated_at`,
			ch.EntityType, ch.EntityID, ch.Revision, ch.Seq,
			normalizeRawJSON(env.Snapshot), nowStr,
		); err != nil {
			return err
		}

		// 4. Persist durable conflict record locally if any same-field collision occurred.
		var outboxChanges []serverPushChange
		var outboxMeta []outboxEntityMeta

		if !outcome.MergedEqualsRemote {
			srvOp := mapToServerOp(ch.Revision, latestLocalOp)
			mergedEnv := encryptedEntityEnvelope{
				SchemaVersion:   1,
				EntityType:      ch.EntityType,
				EntityID:        ch.EntityID,
				Op:              srvOp,
				LocalOp:         latestLocalOp,
				ClientUpdatedAt: nowStr,
				DeviceID:        c.deviceID,
				Snapshot:        json.RawMessage(outcome.MergedJSON),
				Extra:           env.Extra,
			}
			plainMerged, err := json.Marshal(mergedEnv)
			if err != nil {
				return err
			}
			ct, nonce, keyVer, err := c.keys.Encrypt(ch.EntityType, ch.EntityID, plainMerged)
			if err != nil {
				return err
			}
			outboxChanges = append(outboxChanges, serverPushChange{
				EntityType:      ch.EntityType,
				EntityID:        ch.EntityID,
				Op:              srvOp,
				BaseRevision:    ch.Revision,
				Ciphertext:      ct,
				Nonce:           nonce,
				KeyVersion:      keyVer,
				ClientUpdatedAt: nowStr,
			})
			outboxMeta = append(outboxMeta, outboxEntityMeta{
				EntityType:   ch.EntityType,
				EntityID:     ch.EntityID,
				MaxLocalSeq:  0,
				SnapshotJSON: json.RawMessage(outcome.MergedJSON),
				UpdatedAt:    nowStr,
			})
		}

		if len(outcome.ConflictingFields) > 0 {
			conf := ConflictRecord{
				ConflictID:        conflictID,
				EntityType:        ch.EntityType,
				EntityID:          ch.EntityID,
				BaseRevision:      existingSrvRev,
				ServerRevision:    ch.Revision,
				ResolvedRevision:  resolvedRev,
				LocalDeviceID:     c.deviceID,
				RemoteDeviceID:    ch.DeviceID,
				WinnerDeviceID:    outcome.WinnerDeviceID,
				ConflictingFields: outcome.ConflictingFields,
				LocalSnapshot:     json.RawMessage(normalizeRawJSON(localSnapJSON)),
				RemoteSnapshot:    json.RawMessage(normalizeRawJSON(env.Snapshot)),
				MergedSnapshot:    json.RawMessage(normalizeRawJSON(outcome.MergedJSON)),
				AuditID:           auditEntry.AuditID,
				Resolution:        "lww",
				Status:            "recorded",
				CreatedAt:         nowStr,
			}
			if err := upsertConflictTx(ctx, tx, conf); err != nil {
				return err
			}
			confCopy := conf
			createdConflict = &confCopy

			confSnap, err := json.Marshal(conf)
			if err != nil {
				return err
			}
			confEnv := encryptedEntityEnvelope{
				SchemaVersion:   1,
				EntityType:      EntityTypeSyncConflict,
				EntityID:        conf.ConflictID,
				Op:              "create",
				LocalOp:         "create",
				ClientUpdatedAt: nowStr,
				DeviceID:        c.deviceID,
				Snapshot:        confSnap,
			}
			plainConf, err := json.Marshal(confEnv)
			if err != nil {
				return err
			}
			ct, nonce, keyVer, err := c.keys.Encrypt(EntityTypeSyncConflict, conf.ConflictID, plainConf)
			if err != nil {
				return err
			}
			outboxChanges = append(outboxChanges, serverPushChange{
				EntityType:      EntityTypeSyncConflict,
				EntityID:        conf.ConflictID,
				Op:              "create",
				BaseRevision:    0,
				Ciphertext:      ct,
				Nonce:           nonce,
				KeyVersion:      keyVer,
				ClientUpdatedAt: nowStr,
			})
			outboxMeta = append(outboxMeta, outboxEntityMeta{
				EntityType:   EntityTypeSyncConflict,
				EntityID:     conf.ConflictID,
				MaxLocalSeq:  0,
				SnapshotJSON: confSnap,
				UpdatedAt:    nowStr,
			})
		}

		// 5. Enqueue rebased merged state + encrypted conflict record into sync_outbox so both
		//    devices converge and both devices pull the conflict record.
		if len(outboxChanges) > 0 {
			idemKey := "rebase_" + model.NewRequestID()
			reqPayload := serverPushRequest{
				IdempotencyKey: idemKey,
				Changes:        outboxChanges,
			}
			reqJSON, err := json.Marshal(reqPayload)
			if err != nil {
				return err
			}
			metaJSON, err := json.Marshal(outboxMeta)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO sync_outbox(idempotency_key, max_local_seq, request_json, entity_meta_json, created_at)
				VALUES(?, 0, ?, ?, ?)`,
				idemKey, string(reqJSON), string(metaJSON), nowStr,
			); err != nil {
				return err
			}
		}

		_, err = tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
			WHERE profile_id = 'default'`, ch.Seq, nowStr)
		return err
	})
	if err != nil {
		return false, false, nil, err
	}
	return true, false, createdConflict, nil
}

func (c *Client) advanceCursorOnly(ctx context.Context, seq int64) error {
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
			WHERE profile_id = 'default'`, seq, c.nowRFC3339())
		return err
	})
}

// ---- Complete Round-Trip PushPull ----

// PushPull executes a complete bidirectional sync round-trip:
//  1. Pushes local pending changelog / outbox changes (handling 409 revision conflicts by
//     pulling remote changes, running field-level LWW merge + sync.lww audit + conflict record,
//     and rebasing onto the latest server revision).
//  2. Pulls any remaining remote changes incrementally from after=<cursor>.
//  3. Pushes any rebase/conflict records generated during Pull and advances the cursor.
//
// Returns pushed count, pulled count, and conflict count.
func (c *Client) PushPull(ctx context.Context) (PushPullResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if !c.keys.Unlocked() {
		return PushPullResult{}, ErrKeyLocked
	}

	out := PushPullResult{Conflicts: []ConflictRecord{}}

	const maxConflictRounds = 5
	for round := 0; round < maxConflictRounds; round++ {
		pRes, err := c.pushLocked(ctx, "")
		out.PushedCount += pRes.PushedCount
		if pRes.ServerSeq > out.ServerSeq {
			out.ServerSeq = pRes.ServerSeq
		}
		if err == nil {
			break
		}
		var revConflict *RevisionConflictError
		if !errors.As(err, &revConflict) {
			return out, err
		}

		// Server rejected with 409 YUNSHU_REVISION_CONFLICT: discard stale outbox payload
		// (keeping local changelog untouched), pull latest remote state to run field-level LWW
		// merge + sync.lww audit + conflict record, then retry push on the next loop round.
		if err := c.clearStaleOutboxLocked(ctx); err != nil {
			return out, err
		}
		pullRes, pullErr := c.pullLocked(ctx)
		out.PulledCount += pullRes.PulledCount
		out.ConflictCount += pullRes.ConflictCount
		out.Conflicts = append(out.Conflicts, pullRes.Conflicts...)
		out.CursorSeq = pullRes.CursorSeq
		if pullRes.ServerSeq > out.ServerSeq {
			out.ServerSeq = pullRes.ServerSeq
		}
		if pullErr != nil {
			return out, pullErr
		}
		if round == maxConflictRounds-1 {
			return out, fmt.Errorf("syncclient: exceeded max conflict resolution rounds (%d)", maxConflictRounds)
		}
	}

	// Pull any changes produced by other devices (and advance cursor past our own push).
	pullRes, err := c.pullLocked(ctx)
	out.PulledCount += pullRes.PulledCount
	out.ConflictCount += pullRes.ConflictCount
	out.Conflicts = append(out.Conflicts, pullRes.Conflicts...)
	out.CursorSeq = pullRes.CursorSeq
	if pullRes.ServerSeq > out.ServerSeq {
		out.ServerSeq = pullRes.ServerSeq
	}
	if err != nil {
		return out, err
	}

	// If Pull detected any conflict and enqueued rebase/conflict items into outbox, push them now.
	hasOutbox, _ := c.hasOutboxLocked(ctx)
	if hasOutbox {
		pRes, err := c.pushLocked(ctx, "")
		out.PushedCount += pRes.PushedCount
		if pRes.ServerSeq > out.ServerSeq {
			out.ServerSeq = pRes.ServerSeq
		}
		if err != nil {
			return out, err
		}
		// Advance cursor past our just-pushed rebase/conflict records.
		tailPull, err := c.pullLocked(ctx)
		if err == nil {
			out.PulledCount += tailPull.PulledCount
			out.CursorSeq = tailPull.CursorSeq
			if tailPull.ServerSeq > out.ServerSeq {
				out.ServerSeq = tailPull.ServerSeq
			}
		}
	}

	nowStr := c.nowRFC3339()
	out.SyncedAt = nowStr
	_ = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_synced_at = ?, last_server_seq = MAX(last_server_seq, ?), last_error = '', updated_at = ?
			WHERE profile_id = 'default'`, nowStr, out.ServerSeq, nowStr)
		return err
	})
	obs.Default().Logger("sync").Info("sync_push_pull_completed",
		slog.String("event", "sync_push_pull_completed"),
		slog.Int("pushed_count", out.PushedCount),
		slog.Int("pulled_count", out.PulledCount),
		slog.Int("conflict_count", out.ConflictCount),
		slog.Int64("server_seq", out.ServerSeq),
	)
	return out, nil
}

func (c *Client) hasOutboxLocked(ctx context.Context) (bool, error) {
	var n int
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_outbox`).Scan(&n)
	})
	return n > 0, err
}

// ---- Read-only Status & Conflicts Queries ----

// Status returns the current local sync status, pending changelog count, conflict count,
// and (best-effort) remote server_seq when authenticated.
func (c *Client) Status(ctx context.Context) (Status, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	var st Status
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var lastSynced sql.NullString
		var lastPushed int64
		if err := tx.QueryRowContext(ctx, `
			SELECT server_url, user_id, email, device_id, device_name,
			       last_pulled_seq, last_pushed_local_seq, last_server_seq, last_synced_at, last_error
			FROM sync_state WHERE profile_id = 'default'`).Scan(
			&st.ServerURL, &st.UserID, &st.Email, &st.DeviceID, &st.DeviceName,
			&st.CursorSeq, &lastPushed, &st.ServerSeq, &lastSynced, &st.LastError,
		); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if lastSynced.Valid && strings.TrimSpace(lastSynced.String) != "" {
			v := lastSynced.String
			st.LastSyncedAt = &v
		}
		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM changelog
			WHERE seq > ? AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)`, lastPushed).Scan(&st.PendingChanges); err != nil {
			return err
		}
		var outboxCount int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_outbox`).Scan(&outboxCount); err != nil {
			return err
		}
		if st.PendingChanges == 0 && outboxCount > 0 {
			st.PendingChanges = outboxCount
		}
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_conflicts`).Scan(&st.ConflictCount)
	})
	if err != nil {
		return Status{}, err
	}

	if st.ServerURL == "" {
		st.ServerURL = c.serverURL
	}
	st.Configured = st.ServerURL != ""
	st.Authenticated = c.custody.HasAccessToken()
	st.E2EUnlocked = c.keys.Unlocked()
	st.TokenCustody = c.custody.Mode()

	// Best-effort refresh of server_seq via GET /v1/sync/state when online & authenticated.
	if st.Configured && st.Authenticated {
		var remoteState serverStateResponse
		if err := c.doAuthedJSON(ctx, http.MethodGet, "/v1/sync/state", nil, &remoteState); err == nil {
			if remoteState.ServerSeq > st.ServerSeq {
				st.ServerSeq = remoteState.ServerSeq
			}
		}
	}
	return st, nil
}

// Conflicts returns recorded sync conflicts from local SQLite ordered newest-first.
// limit <= 0 returns all recorded conflicts.
func (c *Client) Conflicts(ctx context.Context, limit int) ([]ConflictRecord, error) {
	out := []ConflictRecord{}
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		query := `
			SELECT conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
			       local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
			       local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
			       audit_id, resolution, status, created_at
			FROM sync_conflicts
			ORDER BY created_at DESC, conflict_id DESC`
		var rows *sql.Rows
		var err error
		if limit > 0 {
			rows, err = tx.QueryContext(ctx, query+` LIMIT ?`, limit)
		} else {
			rows, err = tx.QueryContext(ctx, query)
		}
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var rec ConflictRecord
			var fieldsRaw, localRaw, remoteRaw, mergedRaw string
			if err := rows.Scan(
				&rec.ConflictID, &rec.EntityType, &rec.EntityID, &rec.BaseRevision, &rec.ServerRevision, &rec.ResolvedRevision,
				&rec.LocalDeviceID, &rec.RemoteDeviceID, &rec.WinnerDeviceID, &fieldsRaw,
				&localRaw, &remoteRaw, &mergedRaw,
				&rec.AuditID, &rec.Resolution, &rec.Status, &rec.CreatedAt,
			); err != nil {
				return err
			}
			_ = json.Unmarshal([]byte(fieldsRaw), &rec.ConflictingFields)
			if rec.ConflictingFields == nil {
				rec.ConflictingFields = []FieldConflict{}
			}
			rec.LocalSnapshot = json.RawMessage(localRaw)
			rec.RemoteSnapshot = json.RawMessage(remoteRaw)
			rec.MergedSnapshot = json.RawMessage(mergedRaw)
			out = append(out, rec)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// PendingOutboxRequests returns the currently queued encrypted push requests (read-only helper
// for testing and diagnostics). Contains only ciphertext, never keys or tokens.
func (c *Client) PendingOutboxCount(ctx context.Context) (int, error) {
	var n int
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_outbox`).Scan(&n)
	})
	return n, err
}

func (c *Client) recordLastError(ctx context.Context, msg string) {
	_ = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET last_error = ?, updated_at = ? WHERE profile_id = 'default'`, msg, c.nowRFC3339())
		return err
	})
}

func entityKey(entityType, entityID string) string {
	return entityType + "\x00" + entityID
}

func mapToServerOp(baseRev int64, localOp string) string {
	if strings.ToLower(strings.TrimSpace(localOp)) == "void" && baseRev >= 1 {
		return "void"
	}
	if baseRev == 0 {
		return "create"
	}
	return "update"
}

func normalizeRFC3339(ts, fallback string) string {
	if t, err := parseTimestampFlexible(ts); err == nil {
		return t.UTC().Format(time.RFC3339Nano)
	}
	return fallback
}
