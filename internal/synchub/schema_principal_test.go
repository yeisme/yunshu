package synchub

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestHubStoreMigrationsIdempotentAndLegacyUpgrade(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "hub.db")

	// Seed a legacy v2 hub.db with the old sessions table (no auth_method/network_zone/client_ip/user_agent).
	rawDB, err := sql.Open("sqlite", sqliteFileURI(dbPath, "_pragma=foreign_keys(1)"))
	if err != nil {
		t.Fatalf("open legacy db: %v", err)
	}
	legacyDDL := `
CREATE TABLE devices (
	device_id TEXT PRIMARY KEY,
	client_device_id TEXT NOT NULL DEFAULT '',
	device_name TEXT NOT NULL,
	platform TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
	created_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL,
	last_ip TEXT NOT NULL DEFAULT '',
	revoked_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE sessions (
	session_id TEXT PRIMARY KEY,
	device_id TEXT NOT NULL REFERENCES devices(device_id),
	access_token_hash TEXT NOT NULL UNIQUE,
	access_expires_at TEXT NOT NULL,
	refresh_token_hash TEXT NOT NULL UNIQUE,
	refresh_expires_at TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
	created_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL,
	revoked_at TEXT NOT NULL DEFAULT ''
);`
	if _, err := rawDB.ExecContext(ctx, legacyDDL); err != nil {
		t.Fatalf("seed legacy ddl: %v", err)
	}
	if err := rawDB.Close(); err != nil {
		t.Fatalf("close legacy db: %v", err)
	}

	clk := newFakeClock()
	st, err := OpenHubStore(dir, clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore upgrade: %v", err)
	}
	// Run migrate() a second time to assert strict idempotency.
	if err := st.migrate(ctx); err != nil {
		t.Fatalf("second migrate failed: %v", err)
	}
	defer st.Close()

	requiredTables := []string{
		"vault_meta",
		"devices",
		"sessions",
		"automation_tokens",
		"login_challenges",
		"device_login_requests",
		"webauthn_credentials",
		"webauthn_challenges",
		"remote_approval_requests",
		"agent_nodes",
		"agent_routines",
		"agent_routine_runs",
		"guest_passes",
		"security_policies",
		"security_events",
		"sync_envelopes",
		"sync_blobs",
	}
	for _, tbl := range requiredTables {
		var name string
		if err := st.db.QueryRowContext(ctx, `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&name); err != nil {
			t.Errorf("missing expected table %q: %v", tbl, err)
		}
	}

	rows, err := st.db.QueryContext(ctx, `PRAGMA table_info(sessions)`)
	if err != nil {
		t.Fatalf("PRAGMA table_info(sessions): %v", err)
	}
	cols := map[string]bool{}
	for rows.Next() {
		var cid, notNull, pk int
		var name, colType string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			t.Fatalf("scan pragma: %v", err)
		}
		cols[name] = true
	}
	rows.Close()
	for _, col := range []string{"auth_method", "network_zone", "client_ip", "user_agent"} {
		if !cols[col] {
			t.Errorf("sessions missing migrated column %q", col)
		}
	}
}

func TestUnifiedPrincipalPopulatedForDeviceSession(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()

	meta, err := st.InitVault(ctx, "Principal Hub", "strong-pass-v3!", false, true, false)
	if err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	pair, err := st.RegisterDeviceAndSession(ctx, "MacBook Pro", "darwin", "mbp-1", "100.101.102.103", "", "")
	if err != nil {
		t.Fatalf("RegisterDeviceAndSession: %v", err)
	}

	p, err := st.AuthenticateAccessToken(ctx, pair.AccessToken, "192.168.1.25")
	if err != nil {
		t.Fatalf("AuthenticateAccessToken: %v", err)
	}
	if p.Kind != PrincipalDeviceSession {
		t.Fatalf("Kind = %q, want %q", p.Kind, PrincipalDeviceSession)
	}
	if p.HubID != meta.HubID || p.SubjectID != pair.DeviceID || p.DeviceID != pair.DeviceID {
		t.Fatalf("identity mismatch: %+v", p)
	}
	if p.SessionID != pair.SessionID || p.ActorLabel != "MacBook Pro" {
		t.Fatalf("session/actor mismatch: %+v", p)
	}
	if p.ClientIP != "192.168.1.25" || p.NetworkZone != NetworkZoneLAN {
		t.Fatalf("network metadata = (%q, %q), want (192.168.1.25, lan)", p.ClientIP, p.NetworkZone)
	}
	if p.PasskeyUsed {
		t.Fatal("expected PasskeyUsed=false for proof session")
	}

	// Mark session auth_method='passkey' and verify PasskeyUsed reflects it.
	if _, err := st.db.ExecContext(ctx, `UPDATE sessions SET auth_method='passkey' WHERE session_id=?`, pair.SessionID); err != nil {
		t.Fatalf("update auth_method: %v", err)
	}
	p2, err := st.AuthenticateAccessToken(ctx, pair.AccessToken, "100.101.102.103")
	if err != nil {
		t.Fatalf("AuthenticateAccessToken passkey: %v", err)
	}
	if !p2.PasskeyUsed || p2.NetworkZone != NetworkZoneTailscale {
		t.Fatalf("expected PasskeyUsed=true & tailscale zone, got %+v", p2)
	}
}

func TestV3ErrorSentinelsAndEventConstants(t *testing.T) {
	cases := []struct {
		err      error
		wantHTTP int
		wantCode string
	}{
		{ErrApprovalPending, http.StatusAccepted, CodeApprovalPending},
		{ErrApprovalRejected, http.StatusForbidden, CodeApprovalRejected},
		{ErrQuotaExceeded, http.StatusTooManyRequests, CodeQuotaExceeded},
		{ErrNetworkPolicyDenied, http.StatusForbidden, CodeNetworkPolicyDenied},
		{ErrPasskeyRequired, http.StatusForbidden, CodePasskeyRequired},
		{ErrGuestExpired, http.StatusUnauthorized, CodeGuestExpired},
		{ErrHostLedgerRequired, http.StatusServiceUnavailable, CodeHostLedgerRequired},
		{ErrScopeDenied, http.StatusForbidden, CodeScopeDenied},
		{ErrRateLimited, http.StatusTooManyRequests, CodeRateLimited},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		writeMappedError(rec, tc.err)
		if rec.Code != tc.wantHTTP {
			t.Errorf("writeMappedError(%v) status = %d, want %d", tc.err, rec.Code, tc.wantHTTP)
		}
		if got := (httpResult{body: rec.Body.Bytes()}).errCode(t); got != tc.wantCode {
			t.Errorf("writeMappedError(%v) code = %q, want %q", tc.err, got, tc.wantCode)
		}
	}

	// Verify all M0 SSE event constants are distinct and match canonical names.
	events := map[string]string{
		EventDeviceLoginRequested: "device_login_requested",
		EventApprovalRequested:    "approval_requested",
		EventApprovalDecided:      "approval_decided",
		EventAgentHeartbeat:       "agent_heartbeat",
		EventRoutineRunUpdated:    "routine_run_updated",
		EventSecurityAlert:        "security_alert",
	}
	for got, want := range events {
		if got != want {
			t.Errorf("event constant = %q, want %q", got, want)
		}
	}
}
