package syncclient

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// mockSyncHub implements the CONTRACT.md §2 HTTP wire protocol for end-to-end client tests.
type mockSyncHub struct {
	mu              sync.Mutex
	hubID           string
	hubName         string
	kdfSalt         []byte
	kdfParams       KDFParams
	expectedAuthKey []byte
	wrappedDataKey  string
	wrappedKeyNonce string

	nextDeviceNum int
	nextSeq       int64
	devices       map[string]*RemoteDevice
	accessToDev   map[string]string
	refreshToDev  map[string]string
	envelopes     []PullEnvelope
	changeToSeq   map[string]int64
	blobs         map[string][]byte

	sseSubs map[chan string]struct{}
	srv     *httptest.Server
}

func newMockSyncHub(t *testing.T, password string) *mockSyncHub {
	t.Helper()
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	params := fastTestKDFParams()
	authKey, _, err := DeriveFromPassword(password, salt, params)
	if err != nil {
		t.Fatalf("derive mock hub authKey: %v", err)
	}
	h := &mockSyncHub{
		hubID:           "hub_test_01",
		hubName:         "Mock Yunshu Hub",
		kdfSalt:         salt,
		kdfParams:       params,
		expectedAuthKey: authKey,
		devices:         make(map[string]*RemoteDevice),
		accessToDev:     make(map[string]string),
		refreshToDev:    make(map[string]string),
		changeToSeq:     make(map[string]int64),
		blobs:           make(map[string][]byte),
		sseSubs:         make(map[chan string]struct{}),
	}
	h.srv = httptest.NewServer(http.HandlerFunc(h.serveHTTP))
	t.Cleanup(func() { h.srv.Close() })
	return h
}

func (h *mockSyncHub) broadcastSSE(eventName string, payload any) {
	raw, _ := json.Marshal(payload)
	msg := fmt.Sprintf("event: %s\ndata: %s\n\n", eventName, string(raw))
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.sseSubs {
		select {
		case ch <- msg:
		default:
		}
	}
}

func (h *mockSyncHub) writeError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg, "code": code})
}

func (h *mockSyncHub) authenticate(r *http.Request) (string, string, int) {
	auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if auth == "" {
		return "", "YUNSHU_AUTH_INVALID", http.StatusUnauthorized
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	devID, ok := h.accessToDev[auth]
	if !ok {
		return "", "YUNSHU_AUTH_INVALID", http.StatusUnauthorized
	}
	dev := h.devices[devID]
	if dev == nil || dev.Status == "revoked" {
		return "", "YUNSHU_DEVICE_REVOKED", http.StatusUnauthorized
	}
	return devID, "", http.StatusOK
}

func (h *mockSyncHub) serveHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/v1/healthz":
		h.mu.Lock()
		hasKey := h.wrappedDataKey != ""
		h.mu.Unlock()
		_ = json.NewEncoder(w).Encode(HubHealth{
			OK:                true,
			Service:           "yunshu-hub",
			Version:           "2.0.0",
			HubID:             h.hubID,
			HubName:           h.hubName,
			Initialized:       true,
			WebEnabled:        false,
			SeparateE2EE:      false,
			KDFSalt:           base64.RawURLEncoding.EncodeToString(h.kdfSalt),
			KDFParams:         h.kdfParams,
			HasWrappedDataKey: hasKey,
			Capabilities:      []string{"sync.v2", "blobs.v1", "sse.v1"},
		})

	case r.Method == http.MethodPost && r.URL.Path == "/v1/vault/pair":
		var req PairRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			h.writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error())
			return
		}
		proof, err := base64.RawURLEncoding.DecodeString(req.AuthProof)
		if err != nil || subtle.ConstantTimeCompare(proof, h.expectedAuthKey) != 1 {
			h.writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID", "invalid auth proof")
			return
		}
		h.mu.Lock()
		h.nextDeviceNum++
		devID := fmt.Sprintf("dev_%d", h.nextDeviceNum)
		sesID := fmt.Sprintf("ses_%d", h.nextDeviceNum)
		accTok := fmt.Sprintf("acc_%d_%s", h.nextDeviceNum, model.NewRequestID())
		refTok := fmt.Sprintf("ref_%d_%s", h.nextDeviceNum, model.NewRequestID())
		h.devices[devID] = &RemoteDevice{
			DeviceID:   devID,
			DeviceName: req.DeviceName,
			Platform:   req.Platform,
			Status:     "active",
			CreatedAt:  "2026-12-10T09:00:00+08:00",
			LastSeenAt: "2026-12-10T09:00:00+08:00",
			LastIP:     "127.0.0.1",
		}
		h.accessToDev[accTok] = devID
		h.refreshToDev[refTok] = devID
		if h.wrappedDataKey == "" && req.WrappedDataKey != "" && req.WrappedKeyNonce != "" {
			h.wrappedDataKey = req.WrappedDataKey
			h.wrappedKeyNonce = req.WrappedKeyNonce
		}
		resp := PairResponse{
			HubID:            h.hubID,
			DeviceID:         devID,
			SessionID:        sesID,
			AccessToken:      accTok,
			AccessExpiresAt:  "2099-01-01T00:00:00Z",
			RefreshToken:     refTok,
			RefreshExpiresAt: "2099-01-01T00:00:00Z",
			WrappedDataKey:   h.wrappedDataKey,
			WrappedKeyNonce:  h.wrappedKeyNonce,
			HeadSeq:          h.nextSeq,
		}
		h.mu.Unlock()
		_ = json.NewEncoder(w).Encode(resp)

	case r.Method == http.MethodPost && r.URL.Path == "/v1/vault/refresh":
		var req RefreshRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		h.mu.Lock()
		devID, ok := h.refreshToDev[req.RefreshToken]
		if !ok {
			h.mu.Unlock()
			h.writeError(w, http.StatusUnauthorized, "YUNSHU_AUTH_INVALID", "invalid refresh")
			return
		}
		if h.devices[devID].Status == "revoked" {
			h.mu.Unlock()
			h.writeError(w, http.StatusUnauthorized, "YUNSHU_DEVICE_REVOKED", "device revoked")
			return
		}
		newAcc := "acc_rot_" + model.NewRequestID()
		newRef := "ref_rot_" + model.NewRequestID()
		delete(h.refreshToDev, req.RefreshToken)
		h.accessToDev[newAcc] = devID
		h.refreshToDev[newRef] = devID
		h.mu.Unlock()
		_ = json.NewEncoder(w).Encode(RefreshResponse{
			HubID:            h.hubID,
			DeviceID:         devID,
			AccessToken:      newAcc,
			AccessExpiresAt:  "2099-01-01T00:00:00Z",
			RefreshToken:     newRef,
			RefreshExpiresAt: "2099-01-01T00:00:00Z",
		})

	case r.Method == http.MethodPost && r.URL.Path == "/v1/vault/logout":
		_, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))

	case r.Method == http.MethodGet && r.URL.Path == "/v1/devices":
		devID, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		h.mu.Lock()
		out := make([]RemoteDevice, 0, len(h.devices))
		for _, d := range h.devices {
			cp := *d
			cp.Current = cp.DeviceID == devID
			out = append(out, cp)
		}
		h.mu.Unlock()
		_ = json.NewEncoder(w).Encode(DeviceListResponse{Devices: out})

	case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/devices/") && strings.HasSuffix(r.URL.Path, "/revoke"):
		_, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		target := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/devices/"), "/revoke")
		h.mu.Lock()
		if d, ok := h.devices[target]; ok {
			d.Status = "revoked"
			d.RevokedAt = "2026-12-10T10:00:00+08:00"
		}
		h.mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{}`))

	case r.Method == http.MethodPost && r.URL.Path == "/v1/sync/push":
		devID, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		var reader io.Reader = r.Body
		if r.Header.Get("Content-Encoding") == "gzip" {
			gz, err := gzip.NewReader(r.Body)
			if err != nil {
				h.writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error())
				return
			}
			defer gz.Close()
			reader = gz
		}
		var req PushRequest
		if err := json.NewDecoder(reader).Decode(&req); err != nil {
			h.writeError(w, http.StatusBadRequest, "YUNSHU_INVALID_ARGUMENT", err.Error())
			return
		}
		h.mu.Lock()
		resp := PushResponse{Accepted: []PushAccepted{}, DuplicateIDs: []string{}}
		for _, env := range req.Envelopes {
			if _, dup := h.changeToSeq[env.ChangeID]; dup {
				resp.DuplicateIDs = append(resp.DuplicateIDs, env.ChangeID)
				continue
			}
			h.nextSeq++
			h.changeToSeq[env.ChangeID] = h.nextSeq
			h.envelopes = append(h.envelopes, PullEnvelope{
				Seq:         h.nextSeq,
				ChangeID:    env.ChangeID,
				DeviceID:    devID,
				ProfileID:   req.ProfileID,
				EntityType:  env.EntityType,
				EntityID:    env.EntityID,
				Op:          env.Op,
				ClientRev:   env.ClientRev,
				EnvelopeVer: env.EnvelopeVer,
				Nonce:       env.Nonce,
				Ciphertext:  env.Ciphertext,
				OccurredAt:  env.OccurredAt,
			})
			resp.Accepted = append(resp.Accepted, PushAccepted{ChangeID: env.ChangeID, Seq: h.nextSeq})
		}
		resp.HeadSeq = h.nextSeq
		h.mu.Unlock()
		_ = json.NewEncoder(w).Encode(resp)
		h.broadcastSSE("sync_head", map[string]any{
			"profile_id": req.ProfileID,
			"head_seq":   resp.HeadSeq,
			"device_id":  devID,
		})

	case r.Method == http.MethodGet && r.URL.Path == "/v1/sync/pull":
		_, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		profileID := r.URL.Query().Get("profile_id")
		sinceSeq, _ := strconv.ParseInt(r.URL.Query().Get("since_seq"), 10, 64)
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		if limit <= 0 {
			limit = 500
		}
		h.mu.Lock()
		out := []PullEnvelope{}
		nextSeq := sinceSeq
		hasMore := false
		for _, env := range h.envelopes {
			if env.ProfileID != profileID || env.Seq <= sinceSeq {
				continue
			}
			if len(out) >= limit {
				hasMore = true
				break
			}
			out = append(out, env)
			nextSeq = env.Seq
		}
		head := h.nextSeq
		h.mu.Unlock()
		_ = json.NewEncoder(w).Encode(PullResponse{
			Envelopes: out,
			NextSeq:   nextSeq,
			HeadSeq:   head,
			HasMore:   hasMore,
		})

	case strings.HasPrefix(r.URL.Path, "/v1/sync/blobs/"):
		_, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		shaHex := strings.TrimPrefix(r.URL.Path, "/v1/sync/blobs/")
		switch r.Method {
		case http.MethodPut:
			raw, _ := io.ReadAll(r.Body)
			h.mu.Lock()
			_, existed := h.blobs[shaHex]
			h.blobs[shaHex] = raw
			h.mu.Unlock()
			_ = json.NewEncoder(w).Encode(BlobUploadResponse{
				SHA256:    shaHex,
				SizeBytes: int64(len(raw)),
				Created:   !existed,
			})
		case http.MethodGet:
			h.mu.Lock()
			data, ok := h.blobs[shaHex]
			h.mu.Unlock()
			if !ok {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(data)
		case http.MethodHead:
			h.mu.Lock()
			_, ok := h.blobs[shaHex]
			h.mu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
		}

	case r.Method == http.MethodGet && r.URL.Path == "/v1/sync/events":
		_, code, status := h.authenticate(r)
		if code != "" {
			h.writeError(w, status, code, "unauthorized")
			return
		}
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "no flusher", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, ": keepalive\n\n")
		flusher.Flush()

		ch := make(chan string, 16)
		h.mu.Lock()
		h.sseSubs[ch] = struct{}{}
		h.mu.Unlock()
		defer func() {
			h.mu.Lock()
			delete(h.sseSubs, ch)
			h.mu.Unlock()
		}()
		for {
			select {
			case <-r.Context().Done():
				return
			case msg := <-ch:
				_, _ = io.WriteString(w, msg)
				flusher.Flush()
			}
		}

	default:
		http.NotFound(w, r)
	}
}

func openTempStore(t *testing.T) *store.Store {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "yunshu.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func appendSyntheticChangeTx(t *testing.T, tx *sql.Tx, entityType, entityID, op string, rev int, payload any, nowStr string) {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	writer := &app.SQLAuditWriter{}
	aud, err := writer.Append(context.Background(), tx, app.AuditRecord{
		TraceID:        "tr_" + model.NewRequestID(),
		ActorID:        "test-user",
		ActorType:      "user",
		Entrypoint:     "native",
		Action:         "test." + entityType + "." + op,
		PermissionUsed: "C",
		ResourceRefs:   []string{entityType + ":" + entityID},
		EvidenceRefs:   []string{},
		IdempotencyKey: "idem_" + model.NewRequestID(),
		OccurredAt:     nowStr,
	})
	if err != nil {
		t.Fatalf("append audit %s/%s: %v", entityType, entityID, err)
	}
	_, err = tx.Exec(`
		INSERT INTO changelog(change_id, entity_type, entity_id, op, revision, payload_json, audit_id, idempotency_key, actor_id, entrypoint, occurred_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'test-user', 'native', ?)`,
		"chg_"+model.NewRequestID(), entityType, entityID, op, rev, string(raw), aud.AuditID, "idem_"+model.NewRequestID(), nowStr,
	)
	if err != nil {
		t.Fatalf("append changelog %s/%s: %v", entityType, entityID, err)
	}
}

func TestTwoDeviceFullSchemaV23Sync(t *testing.T) {
	ctx := context.Background()
	fixedNow := time.Date(2026, 12, 10, 10, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return fixedNow }
	nowStr := fixedNow.Format(time.RFC3339)

	hub := newMockSyncHub(t, "master-vault-password")
	stA := openTempStore(t)
	stB := openTempStore(t)

	clientA, err := New(stA, Options{Custody: NewMemoryCustody(), Clock: clock, CompressPush: true})
	if err != nil {
		t.Fatal(err)
	}
	clientB, err := New(stB, Options{Custody: NewMemoryCustody(), Clock: clock})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := clientA.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "master-vault-password", DeviceName: "MacBook A", Platform: "darwin"}); err != nil {
		t.Fatalf("Pair A: %v", err)
	}
	if _, err := clientB.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "master-vault-password", DeviceName: "iPhone B", Platform: "ios"}); err != nil {
		t.Fatalf("Pair B: %v", err)
	}

	// Prepare an actual encrypted receipt attachment on Device A.
	receiptBytes := []byte("receipt-image-payload-for-two-device-e2ee-sync")
	receiptSum := sha256.Sum256(receiptBytes)
	receiptSHA := hex.EncodeToString(receiptSum[:])
	receiptRel := "blobs/" + receiptSHA[:2] + "/" + receiptSHA + ".png"
	receiptDiskPath := filepath.Join(filepath.Dir(stA.Path()), "attachments", filepath.FromSlash(receiptRel))
	if err := os.MkdirAll(filepath.Dir(receiptDiskPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(receiptDiskPath, receiptBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	// Seed core + Schema v8..v23 entities on Device A along with their changelog records.
	err = stA.WithTx(ctx, func(tx *sql.Tx) error {
		// source
		if _, err := tx.Exec(`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_manual', '手动记账', 'manual', 'active', '{}')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_manual', '手动记账', 'manual', 'active')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "source", "src_manual", "create", 1, map[string]any{"source_id": "src_manual"}, nowStr)

		// account
		if _, err := tx.Exec(`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_cmb', '招商储蓄卡', 'bank', 'CNY', 'active', 'src_manual')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_cmb', '招商储蓄卡', 'bank', 'CNY', 'active', 'src_manual')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "account", "acct_cmb", "create", 1, map[string]any{"account_id": "acct_cmb"}, nowStr)

		// category
		if _, err := tx.Exec(`INSERT OR IGNORE INTO category(category_id, name, kind, is_system, sort_order, status) VALUES('cat_coffee', '精品咖啡', 'expense', 0, 20, 'active')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO ledger_categories(category_id) VALUES('cat_coffee')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "category", "cat_coffee", "create", 1, map[string]any{"category_id": "cat_coffee"}, nowStr)

		// tag (v23)
		if _, err := tx.Exec(`INSERT INTO tags(tag_id, name, color_token, created_at) VALUES('tag_work', '办公', 'blue', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "tag", "tag_work", "create", 1, map[string]any{"tag_id": "tag_work"}, nowStr)

		// classification_rule
		if _, err := tx.Exec(`INSERT INTO classification_rule(rule_id, matcher_type, matcher_value, category_id, priority, enabled, created_by, revision, created_at, updated_at) VALUES('rule_luckin', 'merchant_contains', '瑞幸', 'cat_coffee', 10, 1, 'user', 1, ?, ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "classification_rule", "rule_luckin", "create", 1, map[string]any{"rule_id": "rule_luckin"}, nowStr)

		// fx_rate_snapshot (v8)
		writer := &app.SQLAuditWriter{}
		fxAud, err := writer.Append(ctx, tx, app.AuditRecord{
			TraceID: "tr_fx", ActorID: "test-user", ActorType: "user", Entrypoint: "native",
			Action: "fx.snapshot", PermissionUsed: "C", ResourceRefs: []string{"fx_usd_1"}, EvidenceRefs: []string{},
			IdempotencyKey: "fx_1", OccurredAt: nowStr,
		})
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO fx_rate_snapshot(snapshot_id, base_currency, quote_currency, rate_num, rate_den, rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds, rounding_mode, confirmed_by, audit_id, created_at) VALUES('fx_usd_1', 'USD', 'CNY', 725, 100, 'manual', ?, ?, 86400, 'half_away_from_zero', 'user', ?, ?)`, nowStr, fixedNow.UnixMilli(), fxAud.AuditID, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "fx_rate_snapshot", "fx_usd_1", "create", 1, map[string]any{"snapshot_id": "fx_usd_1"}, nowStr)

		// ledger_entry #1 (confirmed) + split + tag
		if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row, immutable) VALUES('lin_1', 'src_manual', 'hash1', 'loc1', '瑞幸咖啡', ?, '{}', 1)`, nowStr); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, note, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_coffee_1', ?, '2026-12-10', 1850, 'CNY', 'expense', 'acct_cmb', 'cat_coffee', '瑞幸咖啡', '生椰拿铁', 'confirmed', ?, 'dk_1', 'lin_1', 'src_manual', 'fp_1', ?)`, nowStr, nowStr, fixedNow.UnixMilli()); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, updated_at) VALUES('led_coffee_1', 1, '["src_manual"]', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "ledger_entry", "led_coffee_1", "confirm", 1, map[string]any{"entry_id": "led_coffee_1"}, nowStr)

		if _, err := tx.Exec(`INSERT INTO ledger_entry_splits(split_id, entry_id, category_id, amount_minor, note) VALUES('spl_1', 'led_coffee_1', 'cat_coffee', 1850, '单杯')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "ledger_entry_split", "spl_1", "create", 1, map[string]any{"split_id": "spl_1"}, nowStr)

		if _, err := tx.Exec(`INSERT INTO ledger_entry_tags(entry_id, tag_id) VALUES('led_coffee_1', 'tag_work')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "ledger_entry_tag", "led_coffee_1:tag_work", "create", 1, map[string]any{"entry_id": "led_coffee_1", "tag_id": "tag_work"}, nowStr)

		// ledger_entry #2 (voided — tests remote void never executes DELETE!)
		if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row, immutable) VALUES('lin_2', 'src_manual', 'hash2', 'loc2', '重复扣款', ?, '{}', 1)`, nowStr); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_void_1', ?, '2026-12-10', 9900, 'CNY', 'expense', 'acct_cmb', 'cat_coffee', '重复扣款', 'voided', 'dk_2', 'lin_2', 'src_manual', 'fp_2', ?)`, nowStr, fixedNow.UnixMilli()); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, voided_at, void_reason, updated_at) VALUES('led_void_1', 2, '["src_manual"]', ?, '误记作废', ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "ledger_entry", "led_void_1", "void", 2, map[string]any{"entry_id": "led_void_1"}, nowStr)

		// subscription
		if _, err := tx.Exec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, plan_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision) VALUES('sub_icloud', 'acct_cmb', 'src_manual', 'iCloud+', '200GB', 2100, 'CNY', 'monthly', '2026-12-13', 'active', 1)`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "subscription", "sub_icloud", "create", 1, map[string]any{"subscription_id": "sub_icloud"}, nowStr)

		// goal
		if _, err := tx.Exec(`INSERT INTO goals(goal_id, name, currency, target_date, funds_needed_by, target_amount_minor, priority_rank, status, source_id) VALUES('goal_trip', '北海道旅行', 'CNY', '2027-06-01', '2027-05-01', 1500000, 1, 'active', 'src_manual')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "goal", "goal_trip", "create", 1, map[string]any{"goal_id": "goal_trip"}, nowStr)

		// budget (v20)
		if _, err := tx.Exec(`INSERT INTO category_budgets(budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at, currency, rollover_mode) VALUES('bdg_overall', 'overall', '', '2026-12', 800000, 80, 1, ?, 'CNY', 'none')`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "budget", "bdg_overall", "create", 1, map[string]any{"budget_id": "bdg_overall"}, nowStr)

		// planning_task & planning_subtask (v19)
		if _, err := tx.Exec(`INSERT INTO planning_tasks(task_id, subject_kind, subject_id, title, priority, status, created_at, updated_at) VALUES('tsk_1', 'goal', 'goal_trip', '预订机票', 'high', 'active', ?, ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "planning_task", "tsk_1", "create", 1, map[string]any{"task_id": "tsk_1"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO planning_subtasks(subtask_id, task_id, title, done, status, created_at, updated_at) VALUES('subt_1', 'tsk_1', '比价', 1, 'active', ?, ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "planning_subtask", "subt_1", "create", 1, map[string]any{"subtask_id": "subt_1"}, nowStr)

		// asset & liability (v13)
		if _, err := tx.Exec(`INSERT INTO assets(asset_id, asset_type, account_id, asset_class, market_value_minor, currency, valuation_status, name) VALUES('ast_cash_1', 'cash', 'acct_cmb', 'cash', 5000000, 'CNY', 'observed', '活期存款')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "asset", "ast_cash_1", "create", 1, map[string]any{"asset_id": "ast_cash_1"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO liabilities(liability_id, account_id, liability_type, principal_minor, unbilled_known, currency, link_status, name) VALUES('lia_card_1', 'acct_cmb', 'credit_card', 200000, 0, 'CNY', 'manual', '招行信用卡')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "liability", "lia_card_1", "create", 1, map[string]any{"liability_id": "lia_card_1"}, nowStr)

		// entity_appearance (v17) & entity_memo (v12)
		if _, err := tx.Exec(`INSERT INTO entity_appearance(appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at) VALUES('apr_1', 'account', 'acct_cmb', 'preset', 'bank_cmb', 'crimson', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "entity_appearance", "apr_1", "create", 1, map[string]any{"appearance_id": "apr_1"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO entity_memo(memo_id, entity_type, entity_id, tags_json, memo_markdown, updated_at) VALUES('mem_1', 'entry', 'led_coffee_1', '["morning"]', '好喝', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "entity_memo", "mem_1", "create", 1, map[string]any{"memo_id": "mem_1"}, nowStr)

		// attachment_blob & attachment_link (v12)
		if _, err := tx.Exec(`INSERT INTO attachment_blob(blob_id, sha256, mime_type, ext, byte_size, orig_filename, exif_stripped, rel_path, created_at) VALUES('blb_1', ?, 'image/png', '.png', ?, 'receipt.png', 1, ?, ?)`, receiptSHA, len(receiptBytes), receiptRel, nowStr); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO attachment_link(link_id, blob_id, entity_type, entity_id, role, caption, sort_order, created_at) VALUES('att_1', 'blb_1', 'entry', 'led_coffee_1', 'receipt', '小票', 0, ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "attachment_link", "att_1", "create", 1, map[string]any{"link_id": "att_1"}, nowStr)

		return nil
	})
	if err != nil {
		t.Fatalf("seed device A: %v", err)
	}

	// Push from Device A.
	resA, err := clientA.PushPull(ctx)
	if err != nil {
		t.Fatalf("PushPull A: %v", err)
	}
	if resA.PushedCount < 18 || resA.BlobsUploaded != 1 {
		t.Fatalf("unexpected push A result: %+v", resA)
	}

	// Pull into Device B.
	resB, err := clientB.PushPull(ctx)
	if err != nil {
		t.Fatalf("PushPull B: %v", err)
	}
	if resB.AppliedCount < 18 || resB.DeferredCount != 0 || resB.BlobsDownloaded != 1 {
		t.Fatalf("unexpected pull B result: %+v", resB)
	}

	// Verify all synced tables on Device B + decrypted attachment bytes!
	err = stB.WithReadTx(ctx, func(tx *sql.Tx) error {
		checks := []struct {
			table string
			where string
		}{
			{"source", "source_id='src_manual'"},
			{"account", "account_id='acct_cmb'"},
			{"category", "category_id='cat_coffee'"},
			{"tags", "tag_id='tag_work'"},
			{"classification_rule", "rule_id='rule_luckin'"},
			{"fx_rate_snapshot", "snapshot_id='fx_usd_1'"},
			{"ledger_entries", "entry_id='led_coffee_1' AND status='confirmed' AND amount_minor=1850"},
			{"ledger_entries", "entry_id='led_void_1' AND status='voided'"},
			{"ledger_entry_metadata", "entry_id='led_void_1' AND voided_at IS NOT NULL"},
			{"ledger_entry_splits", "split_id='spl_1' AND amount_minor=1850"},
			{"ledger_entry_tags", "entry_id='led_coffee_1' AND tag_id='tag_work'"},
			{"subscriptions", "subscription_id='sub_icloud' AND price_minor=2100"},
			{"goals", "goal_id='goal_trip' AND target_amount_minor=1500000"},
			{"category_budgets", "budget_id='bdg_overall' AND limit_minor=800000"},
			{"planning_tasks", "task_id='tsk_1'"},
			{"planning_subtasks", "subtask_id='subt_1' AND done=1"},
			{"assets", "asset_id='ast_cash_1' AND market_value_minor=5000000"},
			{"liabilities", "liability_id='lia_card_1' AND principal_minor=200000"},
			{"entity_appearance", "appearance_id='apr_1' AND icon_value='bank_cmb'"},
			{"entity_memo", "memo_id='mem_1' AND memo_markdown='好喝'"},
			{"attachment_link", "link_id='att_1' AND blob_id='blb_1'"},
		}
		for _, ck := range checks {
			var n int
			if err := tx.QueryRow("SELECT COUNT(*) FROM " + ck.table + " WHERE " + ck.where).Scan(&n); err != nil {
				return fmt.Errorf("check %s: %w", ck.table, err)
			}
			if n != 1 {
				return fmt.Errorf("expected 1 row in %s matching %s, got %d", ck.table, ck.where, n)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("verify Device B synced entities: %v", err)
	}

	// Verify decrypted attachment file exists and matches exact original bytes on Device B.
	bReceiptPath := filepath.Join(filepath.Dir(stB.Path()), "attachments", filepath.FromSlash(receiptRel))
	gotBytes, err := os.ReadFile(bReceiptPath)
	if err != nil {
		t.Fatalf("read synced attachment on Device B: %v", err)
	}
	if string(gotBytes) != string(receiptBytes) {
		t.Fatalf("synced attachment content mismatch: got %q", string(gotBytes))
	}

	// Verify Device B audit hash chain integrity.
	appB := app.New(stB, app.WithClock(clock))
	report, err := appB.VerifyAuditChain(ctx)
	if err != nil || !report.Valid {
		t.Fatalf("Device B audit chain invalid: report=%+v err=%v", report, err)
	}
}

func TestThreeWayMergeAndConflictResolution(t *testing.T) {
	// 1. Unit test deterministic 3-way merge.
	base := map[string]any{"merchant_name": "Starbucks", "note": "orig", "amount_minor": int64(3200)}
	local := map[string]any{"merchant_name": "星巴克", "note": "orig", "amount_minor": int64(3200)}
	remote := map[string]any{"merchant_name": "Starbucks", "note": "加冰", "amount_minor": int64(3200)}

	merged, conflicts := MergeThreeWay(base, local, remote)
	if len(conflicts) != 0 {
		t.Fatalf("non-overlapping edits should not conflict, got %v", conflicts)
	}
	if merged["merchant_name"] != "星巴克" || merged["note"] != "加冰" {
		t.Fatalf("expected clean 3-way merge, got %+v", merged)
	}

	// Concurrent edit on same field records conflict with remote LWW winner.
	localConflict := map[string]any{"merchant_name": "星巴克", "note": "本地备注", "amount_minor": int64(3200)}
	remoteConflict := map[string]any{"merchant_name": "星巴克", "note": "远端备注", "amount_minor": int64(3200)}
	merged2, conflicts2 := MergeThreeWay(base, localConflict, remoteConflict)
	if !reflect.DeepEqual(conflicts2, []string{"note"}) {
		t.Fatalf("expected conflict on [note], got %v", conflicts2)
	}
	if merged2["note"] != "远端备注" {
		t.Fatalf("expected remote LWW default winner, got %v", merged2["note"])
	}

	// 2. Full 2-device conflict persistence + AcceptConflict & OverrideConflict propagation.
	ctx := context.Background()
	fixedNow := time.Date(2026, 12, 10, 11, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return fixedNow }
	nowStr := fixedNow.Format(time.RFC3339)

	hub := newMockSyncHub(t, "conflict-pass")
	stA := openTempStore(t)
	stB := openTempStore(t)
	clientA, _ := New(stA, Options{Custody: NewMemoryCustody(), Clock: clock})
	clientB, _ := New(stB, Options{Custody: NewMemoryCustody(), Clock: clock})
	if _, err := clientA.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "conflict-pass", DeviceName: "A", Platform: "darwin"}); err != nil {
		t.Fatal(err)
	}
	if _, err := clientB.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "conflict-pass", DeviceName: "B", Platform: "ios"}); err != nil {
		t.Fatal(err)
	}

	// Seed baseline goal on A, sync to B.
	err := stA.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO goals(goal_id, name, currency, target_date, funds_needed_by, target_amount_minor, priority_rank, status) VALUES('goal_c1', '初始目标', 'CNY', '2027-01-01', '2026-12-31', 100000, 1, 'active')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "goal", "goal_c1", "create", 1, map[string]any{"goal_id": "goal_c1"}, nowStr)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := clientA.PushPull(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := clientB.PushPull(ctx); err != nil {
		t.Fatal(err)
	}

	// Concurrent divergent edits on `name`: A -> "A端修改", B -> "B端修改" (without syncing yet).
	_ = stA.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE goals SET name = 'A端修改' WHERE goal_id = 'goal_c1'`)
		appendSyntheticChangeTx(t, tx, "goal", "goal_c1", "update", 2, map[string]any{"goal_id": "goal_c1"}, nowStr)
		return err
	})
	if _, err := clientA.PushPull(ctx); err != nil {
		t.Fatal(err)
	}
	// Device B edits locally BEFORE pulling Device A's update.
	_ = stB.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE goals SET name = 'B端修改' WHERE goal_id = 'goal_c1'`)
		return err
	})

	resB, err := clientB.PushPull(ctx)
	if err != nil {
		t.Fatalf("PushPull B conflict: %v", err)
	}
	if resB.ConflictCount != 1 {
		t.Fatalf("expected 1 conflict recorded on B, got %+v", resB)
	}

	conflictsList, err := clientB.ListConflicts(ctx)
	if err != nil || len(conflictsList) != 1 {
		t.Fatalf("expected 1 persisted sync_conflict, got %+v err=%v", conflictsList, err)
	}
	cnf := conflictsList[0]
	if cnf.Status != "open" || !reflect.DeepEqual(cnf.ConflictFields, []string{"name"}) {
		t.Fatalf("unexpected conflict record: %+v", cnf)
	}

	// Override conflict keeping local value -> must write SQLite, emit audit + changelog, and sync back to Device A!
	overridden, err := clientB.OverrideConflict(ctx, OverrideConflictRequest{
		ConflictID: cnf.ConflictID,
		Strategy:   "keep_local",
	})
	if err != nil || overridden.Status != "overridden" {
		t.Fatalf("OverrideConflict failed: %+v err=%v", overridden, err)
	}
	// Push override from B -> Pull into A.
	if _, err := clientB.PushPull(ctx); err != nil {
		t.Fatalf("PushPull B after override: %v", err)
	}
	if _, err := clientA.PushPull(ctx); err != nil {
		t.Fatalf("PushPull A to receive override: %v", err)
	}

	var nameOnA string
	_ = stA.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT name FROM goals WHERE goal_id = 'goal_c1'`).Scan(&nameOnA)
	})
	if nameOnA != "B端修改" {
		t.Fatalf("expected Device A to receive B's conflict override 'B端修改', got %q", nameOnA)
	}

	// Also test AcceptConflict on a second conflict.
	_ = stA.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE goals SET name = 'A再次修改' WHERE goal_id = 'goal_c1'`)
		appendSyntheticChangeTx(t, tx, "goal", "goal_c1", "update", 4, map[string]any{"goal_id": "goal_c1"}, nowStr)
		return err
	})
	_, _ = clientA.PushPull(ctx)
	_ = stB.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE goals SET name = 'B再次修改' WHERE goal_id = 'goal_c1'`)
		return err
	})
	_, _ = clientB.PushPull(ctx)
	allCnf, _ := clientB.ListConflicts(ctx)
	var openID string
	for _, item := range allCnf {
		if item.Status == "open" {
			openID = item.ConflictID
		}
	}
	if openID == "" {
		t.Fatalf("expected second open conflict")
	}
	accepted, err := clientB.AcceptConflict(ctx, openID)
	if err != nil || accepted.Status != "accepted" {
		t.Fatalf("AcceptConflict failed: %+v err=%v", accepted, err)
	}
}

func TestDeferredQueueOutOfOrderAndUnknownEntity(t *testing.T) {
	ctx := context.Background()
	fixedNow := time.Date(2026, 12, 10, 12, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return fixedNow }
	nowStr := fixedNow.Format(time.RFC3339)

	hub := newMockSyncHub(t, "defer-pass")
	stB := openTempStore(t)
	clientB, _ := New(stB, Options{Custody: NewMemoryCustody(), Clock: clock})
	if _, err := clientB.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "defer-pass", DeviceName: "B", Platform: "ios"}); err != nil {
		t.Fatal(err)
	}

	state, err := clientB.loadSyncState(ctx)
	if err != nil {
		t.Fatal(err)
	}
	dk, err := clientB.requireDataKey(ctx, state)
	if err != nil {
		t.Fatal(err)
	}

	makePullEnv := func(seq int64, chgID, etype, eid string, payload map[string]any) PullEnvelope {
		raw, _ := json.Marshal(payload)
		nonce, ct, err := EncryptEnvelope(dk, state.HubID, DefaultProfileID, etype, eid, chgID, raw)
		if err != nil {
			t.Fatal(err)
		}
		return PullEnvelope{
			Seq:         seq,
			ChangeID:    chgID,
			DeviceID:    "dev_remote",
			ProfileID:   DefaultProfileID,
			EntityType:  etype,
			EntityID:    eid,
			Op:          "create",
			ClientRev:   1,
			EnvelopeVer: CurrentEnvelopeVersion,
			Nonce:       nonce,
			Ciphertext:  ct,
			OccurredAt:  nowStr,
		}
	}

	// Pull 1: child ledger_entry arrives BEFORE parent account + unknown future entity_type!
	childEnv := makePullEnv(1, "chg_child_1", "ledger_entry", "led_deferred_1", map[string]any{
		"entry_id":             "led_deferred_1",
		"occurred_at":          nowStr,
		"business_date":        "2026-12-10",
		"amount_minor":         int64(4200),
		"currency":             "CNY",
		"direction":            "expense",
		"account_id":           "acct_late_1",
		"merchant_name":        "迟到父账户的流水",
		"status":               "confirmed",
		"confirmed_at":         nowStr,
		"dedupe_key":           "dk_late_1",
		"lineage_id":           "lin_late_1",
		"source_id":            "src_manual",
		"occurred_at_epoch_ms": fixedNow.UnixMilli(),
	})
	futureEnv := makePullEnv(2, "chg_future_1", "future_v99_capsule", "cap_1", map[string]any{
		"capsule_id": "cap_1",
		"note":       "from newer schema client",
	})

	apply1, err := clientB.ApplyRemoteEnvelopes(ctx, []PullEnvelope{childEnv, futureEnv}, 2)
	if err != nil {
		t.Fatalf("ApplyRemoteEnvelopes (deferred): %v", err)
	}
	if apply1.DeferredCount != 2 || apply1.AppliedCount != 0 {
		t.Fatalf("expected 2 deferred and 0 applied, got %+v", apply1)
	}

	stStatus, _ := clientB.Status(ctx)
	if stStatus.DeferredCount != 2 {
		t.Fatalf("expected Status.DeferredCount=2, got %d", stStatus.DeferredCount)
	}

	// Pull 2: parent account finally arrives!
	parentEnv := makePullEnv(3, "chg_parent_1", "account", "acct_late_1", map[string]any{
		"account_id":   "acct_late_1",
		"name":         "补齐账户",
		"account_type": "bank",
		"currency":     "CNY",
		"status":       "active",
	})
	apply2, err := clientB.ApplyRemoteEnvelopes(ctx, []PullEnvelope{parentEnv}, 3)
	if err != nil {
		t.Fatalf("ApplyRemoteEnvelopes (parent): %v", err)
	}
	if apply2.AppliedCount != 1 {
		t.Fatalf("expected parent applied, got %+v", apply2)
	}

	replayed, err := clientB.ReplayDeferredQueue(ctx)
	if err != nil {
		t.Fatalf("ReplayDeferredQueue: %v", err)
	}
	if replayed != 1 {
		t.Fatalf("expected 1 deferred ledger_entry replayed, got %d", replayed)
	}

	// Verify ledger_entry is now hydrated in ledger_entries while unknown future entity remains deferred.
	var count int
	_ = stB.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT COUNT(*) FROM ledger_entries WHERE entry_id = 'led_deferred_1'`).Scan(&count)
	})
	if count != 1 {
		t.Fatalf("expected deferred ledger_entry to be materialized after parent arrival")
	}
	stAfter, _ := clientB.Status(ctx)
	if stAfter.DeferredCount != 1 {
		t.Fatalf("expected only unknown future entity remaining in deferred queue (1), got %d", stAfter.DeferredCount)
	}
}

func TestRemoteVoidNeverDeletesLedgerEntry(t *testing.T) {
	ctx := context.Background()
	fixedNow := time.Date(2026, 12, 10, 13, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return fixedNow }
	nowStr := fixedNow.Format(time.RFC3339)

	hub := newMockSyncHub(t, "void-pass")
	stA := openTempStore(t)
	stB := openTempStore(t)
	clientA, _ := New(stA, Options{Custody: NewMemoryCustody(), Clock: clock})
	clientB, _ := New(stB, Options{Custody: NewMemoryCustody(), Clock: clock})
	_, _ = clientA.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "void-pass", DeviceName: "A", Platform: "darwin"})
	_, _ = clientB.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "void-pass", DeviceName: "B", Platform: "ios"})

	// Create confirmed entry on A -> sync to B.
	err := stA.WithTx(ctx, func(tx *sql.Tx) error {
		_, _ = tx.Exec(`INSERT INTO account(account_id, name, account_type, currency, status) VALUES('acct_v', '现金', 'cash', 'CNY', 'active')`)
		_, _ = tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status) VALUES('acct_v', '现金', 'cash', 'CNY', 'active')`)
		appendSyntheticChangeTx(t, tx, "account", "acct_v", "create", 1, map[string]any{"account_id": "acct_v"}, nowStr)

		_, _ = tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_v1', 'src_manual', 'hv1', 'lv1', ?, '{}', 1)`, nowStr)
		_, _ = tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_v1', ?, '2026-12-10', 5000, 'CNY', 'expense', 'acct_v', '书店', 'confirmed', ?, 'dk_v1', 'lin_v1', 'src_manual', 'fp_v1', ?)`, nowStr, nowStr, fixedNow.UnixMilli())
		_, _ = tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, updated_at) VALUES('led_v1', 1, '["src_manual"]', ?)`, nowStr)
		appendSyntheticChangeTx(t, tx, "ledger_entry", "led_v1", "create", 1, map[string]any{"entry_id": "led_v1"}, nowStr)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	_, _ = clientA.PushPull(ctx)
	_, _ = clientB.PushPull(ctx)

	// Now void entry on A -> push -> pull on B!
	err = stA.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE ledger_entry_metadata SET revision=2, voided_at=?, void_reason='已退款作废', updated_at=? WHERE entry_id='led_v1'`, nowStr, nowStr); err != nil {
			return err
		}
		if _, err := tx.Exec(`UPDATE ledger_entries SET status='voided', pending_reason=NULL WHERE entry_id='led_v1'`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "ledger_entry", "led_v1", "void", 2, map[string]any{"entry_id": "led_v1"}, nowStr)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := clientA.PushPull(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := clientB.PushPull(ctx); err != nil {
		t.Fatalf("Device B remote void apply failed: %v", err)
	}

	var status string
	var voidedAt sql.NullString
	err = stB.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT e.status, m.voided_at FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id) WHERE e.entry_id='led_v1'`).Scan(&status, &voidedAt)
	})
	if err != nil {
		t.Fatalf("ledger_entry must still exist after remote void (no physical DELETE): %v", err)
	}
	if status != "voided" || !voidedAt.Valid || voidedAt.String == "" {
		t.Fatalf("expected status=voided with voided_at set, got status=%q voided_at=%v", status, voidedAt)
	}
}

func TestRealtimeWatcherAndDeviceManagement(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	fixedNow := time.Date(2026, 12, 10, 14, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return fixedNow }

	hub := newMockSyncHub(t, "rt-pass")
	stA := openTempStore(t)
	stB := openTempStore(t)
	clientA, _ := New(stA, Options{Custody: NewMemoryCustody(), Clock: clock})
	clientB, _ := New(stB, Options{Custody: NewMemoryCustody(), Clock: clock})

	stAStatus, err := clientA.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "rt-pass", DeviceName: "Mac A", Platform: "darwin"})
	if err != nil {
		t.Fatal(err)
	}
	stBStatus, err := clientB.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "rt-pass", DeviceName: "iPhone B", Platform: "ios"})
	if err != nil {
		t.Fatal(err)
	}

	// ListDevices returns both devices.
	devs, err := clientA.ListDevices(ctx)
	if err != nil || len(devs) != 2 {
		t.Fatalf("expected 2 devices, got %+v err=%v", devs, err)
	}

	// Start SSE watcher on Device B and verify connected + sync_head + device_revoked events.
	connectedCh := make(chan struct{}, 1)
	syncedCh := make(chan SyncResult, 4)
	revokedCh := make(chan RealtimeEvent, 1)

	watcher := NewRealtimeWatcher(clientB, WatcherOptions{
		Debounce:       20 * time.Millisecond,
		InitialBackoff: 20 * time.Millisecond,
		MaxBackoff:     100 * time.Millisecond,
		OnEvent: func(ev RealtimeEvent) {
			switch ev.Type {
			case "connected":
				select {
				case connectedCh <- struct{}{}:
				default:
				}
			case "device_revoked":
				select {
				case revokedCh <- ev:
				default:
				}
			}
		},
		OnSynced: func(res SyncResult, err error) {
			if err == nil {
				select {
				case syncedCh <- res:
				default:
				}
			}
		},
	})
	if err := watcher.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer watcher.Stop()

	select {
	case <-connectedCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for SSE connected event")
	}

	// Broadcast sync_head from Device A -> Device B watcher triggers debounced PushPull.
	hub.broadcastSSE("sync_head", map[string]any{
		"profile_id": DefaultProfileID,
		"head_seq":   1,
		"device_id":  stAStatus.DeviceID,
	})
	select {
	case <-syncedCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for debounced PushPull after sync_head SSE")
	}

	// Revoke Device B from Device A + broadcast device_revoked SSE.
	if err := clientA.RevokeDevice(ctx, stBStatus.DeviceID); err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	hub.broadcastSSE("device_revoked", map[string]any{"device_id": stBStatus.DeviceID})
	select {
	case <-revokedCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for device_revoked SSE event")
	}

	statusAfterRevoke, err := clientB.Status(ctx)
	if err != nil || statusAfterRevoke.Status != "revoked" {
		t.Fatalf("expected Device B status=revoked, got %+v err=%v", statusAfterRevoke, err)
	}
	if _, err := clientB.PushPull(ctx); !errors.Is(err, ErrDeviceRevoked) {
		t.Fatalf("expected ErrDeviceRevoked after revocation, got %v", err)
	}

	// Disconnect Device A cleanly.
	if err := clientA.Disconnect(ctx, true); err != nil {
		t.Fatalf("Disconnect A: %v", err)
	}
	statusDisc, err := clientA.Status(ctx)
	if err != nil || statusDisc.Mode != "local_only" {
		t.Fatalf("expected local_only after Disconnect, got %+v err=%v", statusDisc, err)
	}
}

func TestAllRemainingSchemaV23EntitiesAndCustomOverride(t *testing.T) {
	ctx := context.Background()
	fixedNow := time.Date(2026, 12, 10, 15, 30, 0, 0, model.Shanghai)
	clock := func() time.Time { return fixedNow }
	nowStr := fixedNow.Format(time.RFC3339)

	hub := newMockSyncHub(t, "v23-complete-pass")
	stA := openTempStore(t)
	stB := openTempStore(t)
	clientA, _ := New(stA, Options{Custody: NewFallbackCustody(NewMemoryCustody()), Clock: clock})
	clientB, _ := New(stB, Options{Custody: NewFallbackCustody(NewMemoryCustody()), Clock: clock})
	if _, err := clientA.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "v23-complete-pass", DeviceName: "A", Platform: "darwin"}); err != nil {
		t.Fatal(err)
	}
	if _, err := clientB.Pair(ctx, PairConfig{HubURL: hub.srv.URL, Password: "v23-complete-pass", DeviceName: "B", Platform: "android"}); err != nil {
		t.Fatal(err)
	}

	err := stA.WithTx(ctx, func(tx *sql.Tx) error {
		writer := &app.SQLAuditWriter{}
		aud, err := writer.Append(ctx, tx, app.AuditRecord{
			TraceID: "tr_v23", ActorID: "u1", ActorType: "user", Entrypoint: "native",
			Action: "test.seed", PermissionUsed: "C", ResourceRefs: []string{"seed"}, EvidenceRefs: []string{},
			IdempotencyKey: "seed_v23_" + model.NewRequestID(), OccurredAt: nowStr,
		})
		if err != nil {
			return err
		}

		// source + account + entry + subscription + asset
		_, _ = tx.Exec(`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_v23', 'V23', 'manual', 'active', '{}')`)
		_, _ = tx.Exec(`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_v23', 'V23', 'manual', 'active')`)
		appendSyntheticChangeTx(t, tx, "source", "src_v23", "create", 1, map[string]any{"source_id": "src_v23"}, nowStr)

		_, _ = tx.Exec(`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_v23', '券商账户', 'investment', 'CNY', 'active', 'src_v23')`)
		_, _ = tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_v23', '券商账户', 'investment', 'CNY', 'active', 'src_v23')`)
		appendSyntheticChangeTx(t, tx, "account", "acct_v23", "create", 1, map[string]any{"account_id": "acct_v23"}, nowStr)

		_, _ = tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_v23', 'src_v23', 'hv23', 'lv23', ?, '{}', 1)`, nowStr)
		_, _ = tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_v23', ?, '2026-12-10', 10000, 'USD', 'expense', 'acct_v23', '差旅机票', 'confirmed', ?, 'dk_v23', 'lin_v23', 'src_v23', 'fp_v23', ?)`, nowStr, nowStr, fixedNow.UnixMilli())
		_, _ = tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_v23', 1, '["src_v23"]')`)
		appendSyntheticChangeTx(t, tx, "ledger_entry", "led_v23", "create", 1, map[string]any{"entry_id": "led_v23"}, nowStr)

		_, _ = tx.Exec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision) VALUES('sub_v23', 'acct_v23', 'src_v23', 'Figma', 1500, 'USD', 'monthly', '2026-12-20', 'active', 1)`)
		appendSyntheticChangeTx(t, tx, "subscription", "sub_v23", "create", 1, map[string]any{"subscription_id": "sub_v23"}, nowStr)

		// subscription_charge_link (v21)
		if _, err := tx.Exec(`INSERT INTO subscription_charge_links(link_id, subscription_id, billing_cycle_key, entry_id, booked_amount_minor, currency, booked_at) VALUES('scl_v23', 'sub_v23', '2026-12', 'led_v23', 1500, 'USD', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "subscription_charge_link", "scl_v23", "create", 1, map[string]any{"link_id": "scl_v23"}, nowStr)

		// fx_default_rate (v16) & fx_rate_snapshot (v8)
		if _, err := tx.Exec(`INSERT OR REPLACE INTO fx_default_rates(base_currency, quote_currency, rate_num, rate_den, enabled, updated_at) VALUES('USD', 'CNY', 730, 100, 1, ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "fx_default_rate", "USD", "update", 1, map[string]any{"base_currency": "USD"}, nowStr)

		if _, err := tx.Exec(`INSERT INTO fx_rate_snapshot(snapshot_id, base_currency, quote_currency, rate_num, rate_den, rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds, rounding_mode, confirmed_by, audit_id, created_at) VALUES('fx_v23', 'USD', 'CNY', 730, 100, 'boc', ?, ?, 86400, 'half_away_from_zero', 'u1', ?, ?)`, nowStr, fixedNow.UnixMilli(), aud.AuditID, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "fx_rate_snapshot", "fx_v23", "create", 1, map[string]any{"snapshot_id": "fx_v23"}, nowStr)

		// entry_settlement (v11)
		if _, err := tx.Exec(`INSERT INTO entry_settlement(settlement_id, entry_id, settlement_currency, settlement_amount_minor, settlement_mode, settlement_date, fx_snapshot_id, effective_rate_num, effective_rate_den, audit_id, created_at) VALUES('stl_v23', 'led_v23', 'CNY', 73000, 'fx_snapshot', '2026-12-10', 'fx_v23', 730, 100, ?, ?)`, aud.AuditID, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "entry_settlement", "stl_v23", "create", 1, map[string]any{"settlement_id": "stl_v23"}, nowStr)

		// venture & venture_link (v6)
		if _, err := tx.Exec(`INSERT INTO venture(venture_id, name, kind, started_on, status, created_at) VALUES('vn_v23', '独立开发', 'product', '2026-01-01', 'active', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "venture", "vn_v23", "create", 1, map[string]any{"venture_id": "vn_v23"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO venture_link(link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution) VALUES('vln_v23', 'vn_v23', 'entry', 'led_v23', 'cost', 10000, 'direct')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "venture_link", "vln_v23", "create", 1, map[string]any{"link_id": "vln_v23"}, nowStr)

		// planning_baseline (v14)
		if _, err := tx.Exec(`INSERT INTO planning_baseline(baseline_id, monthly_income_minor, monthly_expense_minor, monthly_debt_service_minor, currency, note, updated_at) VALUES('default', 3000000, 1000000, 200000, 'CNY', '基准', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "planning_baseline", "default", "create", 1, map[string]any{"baseline_id": "default"}, nowStr)

		// account_balance_snapshot (v9) & recurring_cashflow (v9)
		if _, err := tx.Exec(`INSERT INTO account_balance_snapshot(snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor, currency, source_ref, stale_after_seconds, audit_id, created_at) VALUES('abs_v23', 'acct_v23', ?, ?, 2500000, 'CNY', 'manual', 86400, ?, ?)`, nowStr, fixedNow.UnixMilli(), aud.AuditID, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "account_balance_snapshot", "abs_v23", "create", 1, map[string]any{"snapshot_id": "abs_v23"}, nowStr)

		if _, err := tx.Exec(`INSERT INTO recurring_cashflow(recurring_id, kind, label, amount_minor, currency, cadence, anchor_date, status, revision, created_at, updated_at) VALUES('rcf_v23', 'expense', '房租', 450000, 'CNY', 'monthly', '2026-12-15', 'active', 1, ?, ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "recurring_cashflow", "rcf_v23", "create", 1, map[string]any{"recurring_id": "rcf_v23"}, nowStr)

		// asset & asset_valuation_history (v13)
		if _, err := tx.Exec(`INSERT INTO assets(asset_id, asset_type, account_id, asset_class, market_value_minor, currency, valuation_status, name) VALUES('ast_v23', 'security', 'acct_v23', 'equity', 8000000, 'CNY', 'observed', '沪深300ETF')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "asset", "ast_v23", "create", 1, map[string]any{"asset_id": "ast_v23"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO asset_valuation_history(valuation_id, asset_id, market_value_minor, currency, valuation_at, valuation_source, recorded_at) VALUES('val_v23', 'ast_v23', 8000000, 'CNY', ?, 'statement', ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "asset_valuation_history", "val_v23", "create", 1, map[string]any{"valuation_id": "val_v23"}, nowStr)

		// investment_instrument, investment_trade, investment_quote_snapshot (v22)
		if _, err := tx.Exec(`INSERT INTO investment_instrument(instrument_id, symbol, market, name, asset_class, currency, account_id, linked_asset_id, status) VALUES('ins_v23', '510300', 'CN_FUND', '沪深300ETF', 'equity', 'CNY', 'acct_v23', 'ast_v23', 'active')`); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "investment_instrument", "ins_v23", "create", 1, map[string]any{"instrument_id": "ins_v23"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO investment_trade(trade_id, instrument_id, trade_type, trade_date, quantity_decimal, unit_price_minor, amount_minor, fee_minor, currency, linked_entry_id, note, created_at) VALUES('trd_v23', 'ins_v23', 'buy', '2026-12-10', '100', 400, 40000, 50, 'CNY', 'led_v23', '定投', ?)`, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "investment_trade", "trd_v23", "create", 1, map[string]any{"trade_id": "trd_v23"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO investment_quote_snapshot(quote_id, instrument_id, price_minor, currency, as_of, source, recorded_at) VALUES('quo_v23', 'ins_v23', 405, 'CNY', ?, 'manual', ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "investment_quote_snapshot", "quo_v23", "create", 1, map[string]any{"quote_id": "quo_v23"}, nowStr)

		// reimbursement_claim, reimbursement_claim_item, reimbursement_settlement (v10)
		if _, err := tx.Exec(`INSERT INTO reimbursement_claim(claim_id, title, counterparty, currency, status, revision, created_at, updated_at) VALUES('rc_v23', '出差报销', '公司财务', 'CNY', 'submitted', 1, ?, ?)`, nowStr, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "reimbursement_claim", "rc_v23", "create", 1, map[string]any{"claim_id": "rc_v23"}, nowStr)
		if _, err := tx.Exec(`INSERT INTO reimbursement_claim_item(claim_id, entry_id, claimed_minor, fx_snapshot_id, added_at, audit_id) VALUES('rc_v23', 'led_v23', 73000, 'fx_v23', ?, ?)`, nowStr, aud.AuditID); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "reimbursement_claim_item", "rc_v23|led_v23|"+nowStr, "create", 1, map[string]any{"claim_id": "rc_v23", "entry_id": "led_v23", "added_at": nowStr}, nowStr)
		if _, err := tx.Exec(`INSERT INTO reimbursement_settlement(settlement_id, claim_id, entry_id, settled_minor, fx_snapshot_id, settled_on, audit_id, created_at) VALUES('rs_v23', 'rc_v23', 'led_v23', 73000, 'fx_v23', '2026-12-10', ?, ?)`, aud.AuditID, nowStr); err != nil {
			return err
		}
		appendSyntheticChangeTx(t, tx, "reimbursement_settlement", "rs_v23", "create", 1, map[string]any{"settlement_id": "rs_v23"}, nowStr)
		return nil
	})
	if err != nil {
		t.Fatalf("seed remaining v23 entities: %v", err)
	}

	if _, err := clientA.PushPull(ctx); err != nil {
		t.Fatalf("PushPull A: %v", err)
	}
	resB, err := clientB.PushPull(ctx)
	if err != nil {
		t.Fatalf("PushPull B: %v", err)
	}
	if resB.DeferredCount != 0 || resB.AppliedCount < 18 {
		t.Fatalf("expected all remaining v23 entities applied cleanly, got %+v", resB)
	}

	// Verify BuildOverrideSnapshot custom strategy cleanly merges chosen fields.
	custom, err := BuildOverrideSnapshot(
		map[string]any{"a": "base", "b": "base"},
		map[string]any{"a": "local", "b": "base"},
		map[string]any{"a": "remote", "b": "remote"},
		map[string]any{"a": "remote", "b": "remote"},
		"custom",
		map[string]any{"a": "custom_pick"},
	)
	if err != nil || custom["a"] != "custom_pick" || custom["b"] != "remote" {
		t.Fatalf("unexpected custom override snapshot: %+v err=%v", custom, err)
	}
}
