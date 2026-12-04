package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"yunshu/internal/netproxy"
	"yunshu/internal/store"
)

// Client's methods are split by concern:
//
//	session.go       account registration, login, session refresh and logout
//	transport.go     JSON HTTP requests, with one refresh-and-retry on 401
//	outbox.go        Push: packing the local changelog into encrypted batches
//	pull.go          Pull: incremental fetch and cursor advance
//	remote_apply.go  applying one pulled change: fast path or field-level LWW
//	status.go        the PushPull round trip and the Status/Conflicts queries
//
// This file holds Client, New and the helpers the others share. The outbox
// flush (flushOutboxLocked, clearStaleOutboxLocked) also stays here because
// tools/gate/contracts/ledger-delete.mjs allowlists its DELETE FROM
// sync_outbox statements by this file path.

// Client orchestrates E2E-encrypted push/pull sync, Keychain token custody,
// offline outbox durability, and field-level LWW conflict resolution for a local SQLite store.
type Client struct {
	store      *store.Store
	profileID  string
	httpMu     sync.RWMutex
	httpClient *http.Client
	custody    *TokenCustody
	keys       *KeyRing
	clock      func() time.Time
	realtime   *RealtimeWatcher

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
	profileID := normalizeProfileID(cfg.ProfileID)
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
		profileID:      profileID,
		httpClient:     httpCli,
		custody:        NewTokenCustodyForProfile(cfg.Keychain, cfg.KeychainSvc, profileID),
		keys:           NewKeyRing(),
		clock:          clock,
		serverURL:      sanitizeServerURL(cfg.ServerURL),
		deviceName:     devName,
		devicePlatform: devPlat,
		kdfMemKiB:      kdfMem,
		kdfTime:        kdfTime,
		kdfParallel:    kdfPar,
	}

	c.realtime = NewRealtimeWatcher(c)
	nowStr := c.nowRFC3339()
	if err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		return ensureSyncSchemaTx(context.Background(), tx, profileID, nowStr)
	}); err != nil {
		return nil, fmt.Errorf("syncclient init schema: %w", err)
	}

	if err := c.hydrateState(context.Background()); err != nil {
		return nil, fmt.Errorf("syncclient hydrate state: %w", err)
	}
	if _, err := c.rehydrateDeferredLocked(context.Background()); err != nil {
		return nil, fmt.Errorf("syncclient rehydrate deferred: %w", err)
	}
	return c, nil
}

func (c *Client) hydrateState(ctx context.Context) error {
	return c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var srvURL, uid, email, devID, devName, sessID string
		var keyVer int
		err := tx.QueryRowContext(ctx, `
			SELECT server_url, user_id, email, device_id, device_name, session_id, key_version
			FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(&srvURL, &uid, &email, &devID, &devName, &sessID, &keyVer)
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
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET server_url = ?, updated_at = ? WHERE profile_id = ?`, clean, c.nowRFC3339(), c.profileID)
		return err
	})
}

func (c *Client) currentHTTPClient() *http.Client {
	c.httpMu.RLock()
	cli := c.httpClient
	c.httpMu.RUnlock()
	if cli == nil {
		return &http.Client{Timeout: 15 * time.Second}
	}
	return cli
}

// SetHTTPClient replaces the underlying *http.Client used for sync requests.
// Passing nil restores the default 15s direct client.
func (c *Client) SetHTTPClient(cli *http.Client) {
	if cli == nil {
		cli = &http.Client{Timeout: 15 * time.Second}
	}
	c.httpMu.Lock()
	c.httpClient = cli
	c.httpMu.Unlock()
}

// ApplyProxyConfig configures the Client's HTTP transport from cfg in-place
// while preserving the *Client pointer identity.
func (c *Client) ApplyProxyConfig(cfg netproxy.ProxyConfig) error {
	tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{IsLANHub: false})
	if err != nil {
		return err
	}
	c.httpMu.Lock()
	timeout := 15 * time.Second
	if c.httpClient != nil && c.httpClient.Timeout > 0 {
		timeout = c.httpClient.Timeout
	}
	c.httpClient = &http.Client{
		Timeout:   timeout,
		Transport: tr,
	}
	c.httpMu.Unlock()
	return nil
}

// Custody exposes read-only token custody inspection (never returns raw secrets).
func (c *Client) Custody() *TokenCustody { return c.custody }

// KeyRing exposes the in-memory E2E key ring.
func (c *Client) KeyRing() *KeyRing { return c.keys }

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
								last_synced_local_seq, base_snapshot_json, hydrated_at, last_updated_at
							) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
							ON CONFLICT(entity_type, entity_id) DO UPDATE SET
								server_revision = excluded.server_revision,
								last_server_seq = excluded.last_server_seq,
								last_synced_local_seq = MAX(sync_entity_state.last_synced_local_seq, excluded.last_synced_local_seq),
								base_snapshot_json = excluded.base_snapshot_json,
								hydrated_at = COALESCE(sync_entity_state.hydrated_at, excluded.hydrated_at),
								last_updated_at = excluded.last_updated_at`,
							m.EntityType, m.EntityID, a.Revision, a.Seq,
							m.MaxLocalSeq, normalizeRawJSON(m.SnapshotJSON), nowStr, nowStr,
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
					WHERE profile_id = ?`,
					batch.MaxLocalSeq, resp.ServerSeq, nowStr, nowStr, c.profileID,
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

func (c *Client) recordLastError(ctx context.Context, msg string) {
	_ = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE sync_state SET last_error = ?, updated_at = ? WHERE profile_id = ?`, msg, c.nowRFC3339(), c.profileID)
		return err
	})
}

// StartRealtime subscribes to cursor hints and watches committed local changes until stopped.
func (c *Client) StartRealtime(ctx context.Context) error { return c.realtime.Start(ctx) }

// StopRealtime cancels the stream and waits for pending realtime work to exit.
func (c *Client) StopRealtime() { c.realtime.Stop() }

// NotifyLocalWrite wakes the watcher after a local commit.
func (c *Client) NotifyLocalWrite() { c.realtime.NotifyLocalWrite() }

// RealtimeStatus returns a snapshot without contacting the Hub.
func (c *Client) RealtimeStatus() RealtimeStatus { return c.realtime.Status() }

// ProfileID returns the normalized profile identifier associated with this Client.
func (c *Client) ProfileID() string {
	return normalizeProfileID(c.profileID)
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
