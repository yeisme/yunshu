package syncclient

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"sync"
	"time"

	"yunshu/internal/kdf"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
)

// Options configures a sync Client instance.
type Options struct {
	ProfileID      string
	Custody        TokenCustody
	Clock          func() time.Time
	ProxyConfig    netproxy.ProxyConfig
	ProxyProvider  func() netproxy.ProxyConfig
	PushBatchSize  int
	PullLimit      int
	CompressPush   bool
	AttachmentsDir string
	HTTPTimeout    time.Duration
}

type localSyncState struct {
	ProfileID              string
	HubID                  string
	HubURL                 string
	HubName                string
	CertFP                 string
	DeviceID               string
	SessionID              string
	SeparateE2EE           bool
	KDFSalt                string
	KDFParams              KDFParams
	WrappedDataKey         string
	WrappedKeyNonce        string
	LastPushedChangelogSeq int64
	LastPulledSeq          int64
	LastSyncedAt           string
	Status                 string
	LastError              string
}

// Client orchestrates E2EE vault pairing, encrypted outbox push, pull/decrypt/3-way-merge apply,
// deferred FK/entity replay, conflict management, and device management for one Yunshu profile.
type Client struct {
	store     *store.Store
	profileID string
	custody   TokenCustody
	clock     func() time.Time
	opts      Options

	mu          sync.Mutex
	accessToken string
	accessExp   time.Time
	cachedKEK   []byte
	cachedDK    []byte
}

// New constructs a sync Client for st using dependency-injected options (including Clock).
func New(st *store.Store, opts Options) (*Client, error) {
	if st == nil {
		return nil, errors.New("syncclient: store is required")
	}
	if opts.Clock == nil {
		return nil, errors.New("syncclient: clock is required (pass Options.Clock)")
	}
	profileID := strings.TrimSpace(opts.ProfileID)
	if profileID == "" {
		profileID = DefaultProfileID
	}
	custody := opts.Custody
	if custody == nil {
		custody = DefaultCustody()
	}
	if opts.HTTPTimeout <= 0 {
		opts.HTTPTimeout = defaultHTTPTimeout
	}
	return &Client{
		store:     st,
		profileID: profileID,
		custody:   custody,
		clock:     opts.Clock,
		opts:      opts,
	}, nil
}

func (c *Client) nowShanghai() time.Time {
	return c.clock().In(model.Shanghai)
}

func (c *Client) currentProxyConfig() netproxy.ProxyConfig {
	if c.opts.ProxyProvider != nil {
		return c.opts.ProxyProvider()
	}
	return c.opts.ProxyConfig
}

func (c *Client) httpClientForState(state localSyncState, timeout time.Duration) (*http.Client, error) {
	return NewHTTPClient(c.currentProxyConfig(), state.CertFP, timeout)
}

// ParsePairingURI validates and decodes a yunshu-sync://v2 URI.
func (c *Client) ParsePairingURI(uri string) (PairingPayload, error) {
	return ParsePairingURI(uri)
}

// ProbeHub checks reachability and health metadata for a single hub URL.
func (c *Client) ProbeHub(ctx context.Context, rawURL, certFP string) (ProbeResult, error) {
	return ProbeHub(ctx, rawURL, certFP, c.currentProxyConfig(), c.clock)
}

// Pair discovers the best reachable hub URL, derives domain-separated AuthKey + KEK,
// authenticates via POST /v1/vault/pair, generates or unwraps the E2EE DataKey,
// stores secrets strictly in TokenCustody, and persists local sync_state.
func (c *Client) Pair(ctx context.Context, cfg PairConfig) (SyncStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(cfg.Password) == "" {
		return SyncStatus{}, errors.New("syncclient: password is required for pairing")
	}
	candidates := make([]string, 0, len(cfg.CandidateURLs)+1)
	if strings.TrimSpace(cfg.HubURL) != "" {
		candidates = append(candidates, cfg.HubURL)
	}
	candidates = append(candidates, cfg.CandidateURLs...)
	if len(candidates) == 0 {
		return SyncStatus{}, errors.New("syncclient: hub_url or candidate_urls is required")
	}

	probe, err := ProbeBestURL(ctx, candidates, cfg.CertFP, c.currentProxyConfig(), c.clock)
	if err != nil {
		return SyncStatus{}, fmt.Errorf("probe hub: %w", err)
	}
	if probe.Health == nil {
		return SyncStatus{}, errors.New("syncclient: hub healthz response missing")
	}
	health := probe.Health
	if health.HubID == "" {
		return SyncStatus{}, errors.New("syncclient: hub healthz missing hub_id")
	}
	if health.KDFSalt == "" {
		return SyncStatus{}, errors.New("syncclient: hub healthz missing kdf_salt")
	}
	saltBytes, err := base64.RawURLEncoding.DecodeString(health.KDFSalt)
	if err != nil {
		return SyncStatus{}, fmt.Errorf("syncclient: invalid hub kdf_salt: %w", err)
	}
	kdfParams := health.KDFParams
	if kdfParams.KeyLen == 0 {
		kdfParams = DefaultKDFParams()
	}

	separateE2EE := cfg.SeparateE2EE || health.SeparateE2EE
	var authKey, kek []byte
	if separateE2EE {
		var e2eeSalt []byte
		if health.E2EEKDFSalt != "" {
			e2eeSalt, err = base64.RawURLEncoding.DecodeString(health.E2EEKDFSalt)
			if err != nil {
				return SyncStatus{}, fmt.Errorf("syncclient: invalid e2ee_kdf_salt: %w", err)
			}
		}
		authKey, kek, err = DeriveSeparateE2EE(cfg.Password, cfg.E2EEPassphrase, saltBytes, e2eeSalt, kdfParams)
	} else {
		authKey, kek, err = DeriveFromPassword(cfg.Password, saltBytes, kdfParams)
	}
	if err != nil {
		return SyncStatus{}, err
	}
	defer kdf.ZeroBytes(authKey)

	var generatedDK []byte
	var wrappedDK, wrappedNonce string
	if !health.HasWrappedDataKey {
		generatedDK, err = GenerateDataKey()
		if err != nil {
			kdf.ZeroBytes(kek)
			return SyncStatus{}, err
		}
		wrappedDK, wrappedNonce, err = WrapDataKey(kek, generatedDK, health.HubID)
		if err != nil {
			kdf.ZeroBytes(kek)
			kdf.ZeroBytes(generatedDK)
			return SyncStatus{}, err
		}
	}

	deviceName := strings.TrimSpace(cfg.DeviceName)
	if deviceName == "" {
		deviceName = "Yunshu Device"
	}
	platform := strings.TrimSpace(cfg.Platform)
	if platform == "" {
		platform = runtime.GOOS
	}

	pairReq := PairRequest{
		AuthProof:       base64.RawURLEncoding.EncodeToString(authKey),
		DeviceName:      deviceName,
		Platform:        platform,
		ClientDeviceID:  strings.TrimSpace(cfg.ClientDeviceID),
		PairCode:        strings.TrimSpace(cfg.PairCode),
		WrappedDataKey:  wrappedDK,
		WrappedKeyNonce: wrappedNonce,
	}

	certFP := strings.TrimSpace(cfg.CertFP)
	if certFP == "" {
		certFP = strings.TrimSpace(health.CertFP)
	}
	httpClient, err := NewHTTPClient(c.currentProxyConfig(), certFP, c.opts.HTTPTimeout)
	if err != nil {
		kdf.ZeroBytes(kek)
		kdf.ZeroBytes(generatedDK)
		return SyncStatus{}, err
	}

	var pairResp PairResponse
	if err := doJSONRequest(ctx, httpClient, http.MethodPost, probe.URL+"/v1/vault/pair", "", pairReq, false, &pairResp); err != nil {
		kdf.ZeroBytes(kek)
		kdf.ZeroBytes(generatedDK)
		return SyncStatus{}, err
	}

	// Determine authoritative DataKey: unwrap hub's wrapped key if returned, else upload our generated key.
	var dataKey []byte
	finalWrapped := pairResp.WrappedDataKey
	finalNonce := pairResp.WrappedKeyNonce
	if finalWrapped != "" && finalNonce != "" {
		dataKey, err = UnwrapDataKey(kek, health.HubID, finalWrapped, finalNonce)
		if err != nil {
			kdf.ZeroBytes(kek)
			kdf.ZeroBytes(generatedDK)
			return SyncStatus{}, fmt.Errorf("unwrap hub data key: %w", err)
		}
		kdf.ZeroBytes(generatedDK)
	} else {
		if len(generatedDK) == 0 {
			generatedDK, err = GenerateDataKey()
			if err != nil {
				kdf.ZeroBytes(kek)
				return SyncStatus{}, err
			}
			wrappedDK, wrappedNonce, err = WrapDataKey(kek, generatedDK, health.HubID)
			if err != nil {
				kdf.ZeroBytes(kek)
				kdf.ZeroBytes(generatedDK)
				return SyncStatus{}, err
			}
		}
		var keyResp SyncKeyResponse
		if err := doJSONRequest(ctx, httpClient, http.MethodPost, probe.URL+"/v1/sync/key", pairResp.AccessToken, SyncKeyRequest{
			WrappedDataKey:  wrappedDK,
			WrappedKeyNonce: wrappedNonce,
		}, false, &keyResp); err != nil {
			kdf.ZeroBytes(kek)
			kdf.ZeroBytes(generatedDK)
			return SyncStatus{}, fmt.Errorf("upload initial wrapped data key: %w", err)
		}
		if keyResp.WrappedDataKey != "" && keyResp.WrappedKeyNonce != "" {
			finalWrapped = keyResp.WrappedDataKey
			finalNonce = keyResp.WrappedKeyNonce
			dataKey, err = UnwrapDataKey(kek, health.HubID, finalWrapped, finalNonce)
			if err != nil {
				kdf.ZeroBytes(kek)
				kdf.ZeroBytes(generatedDK)
				return SyncStatus{}, err
			}
			kdf.ZeroBytes(generatedDK)
		} else {
			finalWrapped = wrappedDK
			finalNonce = wrappedNonce
			dataKey = generatedDK
		}
	}

	bundle := CustodyBundle{
		RefreshToken:  pairResp.RefreshToken,
		KEKBase64:     base64.RawURLEncoding.EncodeToString(kek),
		DataKeyBase64: base64.RawURLEncoding.EncodeToString(dataKey),
	}
	if err := c.custody.Save(c.profileID, health.HubID, bundle); err != nil {
		kdf.ZeroBytes(kek)
		kdf.ZeroBytes(dataKey)
		return SyncStatus{}, fmt.Errorf("save sync secrets to custody: %w", err)
	}

	kdfParamsRaw, _ := json.Marshal(kdfParams)
	sepInt := 0
	if separateE2EE {
		sepInt = 1
	}

	err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sync_state(
				profile_id, hub_id, hub_url, hub_name, cert_fp, device_id, session_id,
				separate_e2ee, kdf_salt, kdf_params_json, wrapped_data_key, wrapped_key_nonce,
				last_pushed_changelog_seq, last_pulled_seq, last_synced_at, status, last_error
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '', 'idle', '')
			ON CONFLICT(profile_id) DO UPDATE SET
				hub_id = excluded.hub_id,
				hub_url = excluded.hub_url,
				hub_name = excluded.hub_name,
				cert_fp = excluded.cert_fp,
				device_id = excluded.device_id,
				session_id = excluded.session_id,
				separate_e2ee = excluded.separate_e2ee,
				kdf_salt = excluded.kdf_salt,
				kdf_params_json = excluded.kdf_params_json,
				wrapped_data_key = excluded.wrapped_data_key,
				wrapped_key_nonce = excluded.wrapped_key_nonce,
				status = 'idle',
				last_error = ''`,
			c.profileID, health.HubID, probe.URL, health.HubName, certFP, pairResp.DeviceID, pairResp.SessionID,
			sepInt, health.KDFSalt, string(kdfParamsRaw), finalWrapped, finalNonce,
		)
		return err
	})
	if err != nil {
		kdf.ZeroBytes(kek)
		kdf.ZeroBytes(dataKey)
		return SyncStatus{}, err
	}

	c.mu.Lock()
	c.accessToken = pairResp.AccessToken
	if exp, perr := time.Parse(time.RFC3339, pairResp.AccessExpiresAt); perr == nil {
		c.accessExp = exp
	}
	c.cachedKEK = kek
	c.cachedDK = dataKey
	c.mu.Unlock()

	return c.Status(ctx)
}

// PushPull runs a complete bidirectional sync cycle:
// 1. Replays any previously deferred envelopes
// 2. Enqueues local changelog rows and pushes encrypted batches (+ blobs)
// 3. Pulls all new remote envelopes (paginated), decrypts + applies in topological order + downloads blobs
// 4. Replays deferred queue again in case pulled parents unblocked waiting children.
func (c *Client) PushPull(ctx context.Context) (SyncResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	state, err := c.loadSyncState(ctx)
	if err != nil {
		return SyncResult{}, err
	}
	if state.HubID == "" || state.HubURL == "" || state.Status == "disconnected" {
		return SyncResult{}, ErrNotPaired
	}
	if state.Status == "revoked" {
		return SyncResult{}, ErrDeviceRevoked
	}

	_ = c.updateSyncStatus(ctx, "syncing", "")
	res := SyncResult{}

	dataKey, err := c.requireDataKey(ctx, state)
	if err != nil {
		_ = c.updateSyncStatus(ctx, "error", err.Error())
		return res, err
	}

	// Step 1: Replay any deferred items on startup/cycle start.
	if n, rerr := c.ReplayDeferredQueue(ctx); rerr == nil {
		res.ReplayedCount += n
	}

	// Step 2: Enqueue local changelog + flush encrypted outbox & blobs.
	if _, err := c.EnqueueLocalChangelog(ctx); err != nil {
		_ = c.updateSyncStatus(ctx, "error", err.Error())
		return res, err
	}
	pushed, pushHead, blobsUp, err := c.flushOutbox(ctx, state, dataKey)
	if err != nil {
		c.handleSyncError(ctx, state, err)
		return res, err
	}
	res.PushedCount = pushed
	res.BlobsUploaded = blobsUp
	if pushHead > res.HeadSeq {
		res.HeadSeq = pushHead
	}

	// Step 3: Pull remote envelopes until has_more == false.
	pullLimit := c.opts.PullLimit
	if pullLimit <= 0 || pullLimit > DefaultPullLimit {
		pullLimit = DefaultPullLimit
	}
	sinceSeq := state.LastPulledSeq
	var allNeededBlobs []blobRef
	for {
		path := fmt.Sprintf("/v1/sync/pull?profile_id=%s&since_seq=%d&limit=%d",
			url.QueryEscape(c.profileID), sinceSeq, pullLimit)
		var pullResp PullResponse
		if err := c.doAuthJSON(ctx, state, http.MethodGet, path, nil, false, &pullResp); err != nil {
			c.handleSyncError(ctx, state, err)
			return res, err
		}
		if pullResp.HeadSeq > res.HeadSeq {
			res.HeadSeq = pullResp.HeadSeq
		}
		if len(pullResp.Envelopes) > 0 || pullResp.NextSeq > sinceSeq {
			res.PulledCount += len(pullResp.Envelopes)
			applyRes, err := c.ApplyRemoteEnvelopes(ctx, pullResp.Envelopes, pullResp.NextSeq)
			if err != nil {
				_ = c.updateSyncStatus(ctx, "error", err.Error())
				return res, err
			}
			res.AppliedCount += applyRes.AppliedCount
			res.DeferredCount += applyRes.DeferredCount
			res.ConflictCount += applyRes.ConflictCount
			allNeededBlobs = append(allNeededBlobs, applyRes.BlobsNeeded...)
		}
		if pullResp.NextSeq > sinceSeq {
			sinceSeq = pullResp.NextSeq
		}
		if !pullResp.HasMore || len(pullResp.Envelopes) == 0 {
			break
		}
	}

	// Step 4: Download referenced attachment blobs and replay any newly unblocked deferred rows.
	if len(allNeededBlobs) > 0 {
		dl, derr := c.downloadMissingBlobs(ctx, state, dataKey, allNeededBlobs)
		if derr != nil {
			_ = c.updateSyncStatus(ctx, "error", derr.Error())
			return res, derr
		}
		res.BlobsDownloaded = dl
	}
	if n, rerr := c.ReplayDeferredQueue(ctx); rerr == nil {
		res.ReplayedCount += n
	}

	nowStr := c.nowShanghai().Format(time.RFC3339)
	res.SyncedAt = nowStr
	if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, uerr := tx.ExecContext(ctx,
			`UPDATE sync_state SET status = 'idle', last_error = '', last_synced_at = ? WHERE profile_id = ?`,
			nowStr, c.profileID)
		return uerr
	}); err != nil {
		return res, err
	}
	return res, nil
}

// Disconnect detaches the local profile from its sync hub, wipes custody credentials,
// and optionally logs out / revokes the session on the remote hub.
func (c *Client) Disconnect(ctx context.Context, clearRemote bool) error {
	if ctx == nil {
		ctx = context.Background()
	}
	state, err := c.loadSyncState(ctx)
	if err != nil && !errors.Is(err, ErrNotPaired) {
		return err
	}
	if clearRemote && state.HubURL != "" && state.HubID != "" {
		_ = c.doAuthJSON(ctx, state, http.MethodPost, "/v1/vault/logout", map[string]any{}, false, nil)
	}
	if state.HubID != "" {
		_ = c.custody.Delete(c.profileID, state.HubID)
	}
	c.clearMemorySecrets()

	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET hub_id = '', hub_url = '', hub_name = '', cert_fp = '',
			    device_id = '', session_id = '', wrapped_data_key = '', wrapped_key_nonce = '',
			    status = 'disconnected', last_error = ''
			WHERE profile_id = ?`, c.profileID)
		return err
	})
}

// Status returns the current local sync status, pending outbox count, deferred count, and open conflict count.
func (c *Client) Status(ctx context.Context) (SyncStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	st := SyncStatus{
		Mode:        "local_only",
		ProfileID:   c.profileID,
		Status:      "idle",
		CustodyMode: c.custody.Mode(),
	}
	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		var sepInt int
		err := tx.QueryRowContext(ctx, `
			SELECT hub_id, hub_url, hub_name, cert_fp, device_id, session_id, separate_e2ee,
			       last_pushed_changelog_seq, last_pulled_seq, last_synced_at, status, last_error
			FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(
			&st.HubID, &st.HubURL, &st.HubName, &st.CertFP, &st.DeviceID, &st.SessionID, &sepInt,
			&st.LastPushedChangelogSeq, &st.LastPulledSeq, &st.LastSyncedAt, &st.Status, &st.LastError,
		)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		st.SeparateE2EE = sepInt == 1
		if st.HubID != "" && st.HubURL != "" && st.Status != "disconnected" {
			st.Mode = "paired"
		}
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sync_outbox WHERE profile_id = ? AND pushed_at IS NULL`,
			c.profileID).Scan(&st.PendingPushCount); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sync_deferred_queue WHERE profile_id = ? AND replayed_at IS NULL`,
			c.profileID).Scan(&st.DeferredCount); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sync_conflicts WHERE profile_id = ? AND status = 'open'`,
			c.profileID).Scan(&st.OpenConflictsCount); err != nil {
			return err
		}
		return nil
	})
	return st, err
}

// ListDevices queries GET /v1/devices on the paired sync hub.
func (c *Client) ListDevices(ctx context.Context) ([]RemoteDevice, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	state, err := c.loadSyncState(ctx)
	if err != nil {
		return nil, err
	}
	if state.HubURL == "" || state.HubID == "" {
		return nil, ErrNotPaired
	}
	var resp DeviceListResponse
	if err := c.doAuthJSON(ctx, state, http.MethodGet, "/v1/devices", nil, false, &resp); err != nil {
		return nil, err
	}
	if resp.Devices == nil {
		return []RemoteDevice{}, nil
	}
	return resp.Devices, nil
}

// RevokeDevice calls POST /v1/devices/{device_id}/revoke on the paired sync hub.
func (c *Client) RevokeDevice(ctx context.Context, deviceID string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	id := strings.TrimSpace(deviceID)
	if id == "" {
		return errors.New("syncclient: device_id is required")
	}
	state, err := c.loadSyncState(ctx)
	if err != nil {
		return err
	}
	if state.HubURL == "" || state.HubID == "" {
		return ErrNotPaired
	}
	return c.doAuthJSON(ctx, state, http.MethodPost, "/v1/devices/"+url.PathEscape(id)+"/revoke", map[string]any{}, false, nil)
}

func (c *Client) loadSyncState(ctx context.Context) (localSyncState, error) {
	var st localSyncState
	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		var sepInt int
		var kdfJSON string
		err := tx.QueryRowContext(ctx, `
			SELECT profile_id, hub_id, hub_url, hub_name, cert_fp, device_id, session_id,
			       separate_e2ee, kdf_salt, kdf_params_json, wrapped_data_key, wrapped_key_nonce,
			       last_pushed_changelog_seq, last_pulled_seq, last_synced_at, status, last_error
			FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(
			&st.ProfileID, &st.HubID, &st.HubURL, &st.HubName, &st.CertFP, &st.DeviceID, &st.SessionID,
			&sepInt, &st.KDFSalt, &kdfJSON, &st.WrappedDataKey, &st.WrappedKeyNonce,
			&st.LastPushedChangelogSeq, &st.LastPulledSeq, &st.LastSyncedAt, &st.Status, &st.LastError,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotPaired
		}
		if err != nil {
			return err
		}
		st.SeparateE2EE = sepInt == 1
		if kdfJSON != "" {
			_ = json.Unmarshal([]byte(kdfJSON), &st.KDFParams)
		}
		return nil
	})
	return st, err
}

func (c *Client) updateSyncStatus(ctx context.Context, status, lastErr string) error {
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx,
			`UPDATE sync_state SET status = ?, last_error = ? WHERE profile_id = ?`,
			status, lastErr, c.profileID)
		return err
	})
}

func (c *Client) handleSyncError(ctx context.Context, state localSyncState, err error) {
	if errors.Is(err, ErrDeviceRevoked) {
		c.markRevoked(ctx, state)
		return
	}
	_ = c.updateSyncStatus(ctx, "error", err.Error())
}

func (c *Client) markRevoked(ctx context.Context, state localSyncState) {
	if state.HubID != "" {
		_ = c.custody.Delete(c.profileID, state.HubID)
	}
	c.clearMemorySecrets()
	_ = c.updateSyncStatus(ctx, "revoked", ErrDeviceRevoked.Error())
}

func (c *Client) clearMemorySecrets() {
	c.mu.Lock()
	c.accessToken = ""
	c.accessExp = time.Time{}
	kdf.ZeroBytes(c.cachedKEK)
	kdf.ZeroBytes(c.cachedDK)
	c.cachedKEK = nil
	c.cachedDK = nil
	c.mu.Unlock()
}

func (c *Client) requireDataKey(ctx context.Context, state localSyncState) ([]byte, error) {
	c.mu.Lock()
	if len(c.cachedDK) == aes256KeySize {
		dk := append([]byte(nil), c.cachedDK...)
		c.mu.Unlock()
		return dk, nil
	}
	c.mu.Unlock()

	bundle, err := c.custody.Load(c.profileID, state.HubID)
	if err != nil {
		return nil, fmt.Errorf("load custody secrets: %w", err)
	}
	dk, err := bundle.DataKeyBytes()
	if err != nil {
		return nil, err
	}
	kek, err := bundle.KEKBytes()
	if err != nil {
		return nil, err
	}
	if len(dk) != aes256KeySize && len(kek) == aes256KeySize && state.WrappedDataKey != "" && state.WrappedKeyNonce != "" {
		dk, err = UnwrapDataKey(kek, state.HubID, state.WrappedDataKey, state.WrappedKeyNonce)
		if err != nil {
			return nil, err
		}
	}
	if len(dk) != aes256KeySize {
		return nil, errors.New("syncclient: data key unavailable in custody")
	}
	c.mu.Lock()
	c.cachedKEK = kek
	c.cachedDK = append([]byte(nil), dk...)
	c.mu.Unlock()
	return dk, nil
}

func (c *Client) currentAccessToken(ctx context.Context, state localSyncState) (string, error) {
	c.mu.Lock()
	tok := c.accessToken
	exp := c.accessExp
	c.mu.Unlock()
	if tok != "" && (exp.IsZero() || c.clock().Before(exp.Add(-15*time.Second))) {
		return tok, nil
	}
	return c.refreshAccessToken(ctx, state)
}

func (c *Client) refreshAccessToken(ctx context.Context, state localSyncState) (string, error) {
	bundle, err := c.custody.Load(c.profileID, state.HubID)
	if err != nil {
		return "", fmt.Errorf("load refresh token: %w", err)
	}
	if strings.TrimSpace(bundle.RefreshToken) == "" {
		return "", ErrAuthInvalid
	}
	httpClient, err := c.httpClientForState(state, c.opts.HTTPTimeout)
	if err != nil {
		return "", err
	}
	var resp RefreshResponse
	if err := doJSONRequest(ctx, httpClient, http.MethodPost, state.HubURL+"/v1/vault/refresh", "", RefreshRequest{
		RefreshToken: bundle.RefreshToken,
	}, false, &resp); err != nil {
		if errors.Is(err, ErrDeviceRevoked) {
			c.markRevoked(ctx, state)
		}
		return "", err
	}
	if resp.RefreshToken != "" {
		bundle.RefreshToken = resp.RefreshToken
		if err := c.custody.Save(c.profileID, state.HubID, bundle); err != nil {
			return "", err
		}
	}
	c.mu.Lock()
	c.accessToken = resp.AccessToken
	if exp, perr := time.Parse(time.RFC3339, resp.AccessExpiresAt); perr == nil {
		c.accessExp = exp
	} else {
		c.accessExp = time.Time{}
	}
	c.mu.Unlock()
	return resp.AccessToken, nil
}

func (c *Client) doWithAuthRetry(ctx context.Context, state localSyncState, fn func(token string) error) error {
	tok, err := c.currentAccessToken(ctx, state)
	if err != nil {
		return err
	}
	err = fn(tok)
	if err == nil {
		return nil
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusUnauthorized {
		if apiErr.Code == "YUNSHU_DEVICE_REVOKED" {
			c.markRevoked(ctx, state)
			return err
		}
		newTok, rerr := c.refreshAccessToken(ctx, state)
		if rerr != nil {
			return rerr
		}
		return fn(newTok)
	}
	return err
}

func (c *Client) doAuthJSON(ctx context.Context, state localSyncState, method, path string, reqBody any, compress bool, respDst any) error {
	httpClient, err := c.httpClientForState(state, c.opts.HTTPTimeout)
	if err != nil {
		return err
	}
	fullURL := state.HubURL + path
	return c.doWithAuthRetry(ctx, state, func(token string) error {
		return doJSONRequest(ctx, httpClient, method, fullURL, token, reqBody, compress, respDst)
	})
}

// UpdateProxyCredentials returns the paired Sync Hub URL, a fresh device bearer access token,
// and the configured HTTP client (preserving cert pinning and proxy settings) for authenticated
// update cache proxy calls (/v1/updates/*).
func (c *Client) UpdateProxyCredentials(ctx context.Context) (hubURL, accessToken string, httpClient *http.Client, ok bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	state, err := c.loadSyncState(ctx)
	if err != nil || state.HubURL == "" || state.HubID == "" || state.Status == "disconnected" || state.Status == "revoked" {
		return "", "", nil, false
	}
	token, err := c.currentAccessToken(ctx, state)
	if err != nil || strings.TrimSpace(token) == "" {
		return "", "", nil, false
	}
	hc, err := c.httpClientForState(state, 60*time.Second)
	if err != nil {
		hc = nil
	}
	return state.HubURL, token, hc, true
}
