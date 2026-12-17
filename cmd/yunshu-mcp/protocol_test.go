package main

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestNewServerNilClockDefaultsToShanghai(t *testing.T) {
	t.Setenv("TZ", "America/New_York")

	st, err := store.OpenStore(filepath.Join(t.TempDir(), "mcp_nil_clock.db"))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	a := app.New(st)
	srv, err := NewServer(a, DefaultLocalPolicy(), nil)
	if err != nil {
		t.Fatalf("NewServer with nil clock: %v", err)
	}

	got := srv.Clock()()
	if got.Location().String() != model.Shanghai.String() {
		t.Fatalf("srv.Clock() location = %q, want %q", got.Location().String(), model.Shanghai.String())
	}
	_, offset := got.Zone()
	if offset != 8*3600 {
		t.Fatalf("srv.Clock() zone offset = %d, want %d", offset, 8*3600)
	}
	if srv.Now().Location().String() != model.Shanghai.String() {
		t.Fatalf("srv.Now() location = %q, want %q", srv.Now().Location().String(), model.Shanghai.String())
	}

	// Verify an end-to-end tool call with nil clock emits Asia/Shanghai timestamps.
	resp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "yunshu.ledger.today",
			"arguments": map[string]any{},
		},
	})
	_, env := decodeToolCallEnvelope[model.TodayData](t, resp)
	if env.Timezone != "Asia/Shanghai" {
		t.Fatalf("envelope timezone = %q, want Asia/Shanghai", env.Timezone)
	}
	if !strings.HasSuffix(env.AsOf, "+08:00") {
		t.Fatalf("envelope as_of = %q, want +08:00 offset", env.AsOf)
	}
	parsed, err := time.Parse(time.RFC3339Nano, env.AsOf)
	if err != nil {
		t.Fatalf("parse envelope as_of %q: %v", env.AsOf, err)
	}
	_, envOffset := parsed.Zone()
	if envOffset != 8*3600 {
		t.Fatalf("parsed as_of offset = %d, want %d", envOffset, 8*3600)
	}
}
