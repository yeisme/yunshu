package obs

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestRedactionMasksSecretsInAllSinks(t *testing.T) {
	var stderr bytes.Buffer
	dir := t.TempDir()
	mgr, err := NewManager(Config{
		Level:    slog.LevelDebug,
		LogDir:   dir,
		Stderr:   &stderr,
		RingSize: 32,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	defer mgr.Close()

	l := mgr.Logger("auth")
	l.Info("auth_attempt",
		slog.String("password", "super-secret-pw"),
		slog.String("passphrase", "my-pass"),
		slog.String("mnemonic", "word1 word2 word3"),
		slog.String("recovery_key", "rec-123"),
		slog.String("access_token", "tok-abc"),
		slog.String("api_key", "key-xyz"),
		slog.String("dek", "raw-dek"),
		slog.String("kek", "raw-kek"),
		slog.String("cookie", "sid=secret"),
		slog.String("authorization", "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc"),
		slog.String("note_text", "Bearer my-live-jwt-value"),
		slog.String("idempotency_key", "idem_safe_123"),
	)

	// 1. Ring buffer checks
	items, total := mgr.QueryLogs(LogFilter{Limit: 10})
	if total != 1 || len(items) != 1 {
		t.Fatalf("expected 1 ring item, got total=%d len=%d", total, len(items))
	}
	got := items[0]
	for _, secretKey := range []string{
		"password", "passphrase", "mnemonic", "recovery_key",
		"access_token", "api_key", "dek", "kek", "cookie", "authorization",
	} {
		if got.Attrs[secretKey] != RedactedValue {
			t.Fatalf("ring key %q = %v, want %q", secretKey, got.Attrs[secretKey], RedactedValue)
		}
	}
	if got.Attrs["note_text"] != "Bearer "+RedactedValue {
		t.Fatalf("Bearer text not redacted: %v", got.Attrs["note_text"])
	}
	if got.Attrs["idempotency_key"] != "idem_safe_123" {
		t.Fatalf("safe idempotency_key was unexpectedly redacted: %v", got.Attrs["idempotency_key"])
	}

	// 2. Stderr & disk checks: zero secret substrings allowed
	diskBytes, err := os.ReadFile(mgr.LogFilePath())
	if err != nil {
		t.Fatalf("read disk log: %v", err)
	}
	for _, leak := range []string{"super-secret-pw", "word1 word2", "rec-123", "tok-abc", "raw-dek", "my-live-jwt-value"} {
		if strings.Contains(stderr.String(), leak) {
			t.Fatalf("stderr leaked %q", leak)
		}
		if strings.Contains(string(diskBytes), leak) {
			t.Fatalf("disk log leaked %q", leak)
		}
	}
}

func TestRotatingFileWriterRespectsLimitAndBackups(t *testing.T) {
	dir := t.TempDir()
	mgr, err := NewManager(Config{
		Level:      slog.LevelInfo,
		LogDir:     dir,
		Filename:   "test.jsonl",
		MaxBytes:   400,
		MaxBackups: 3,
		RingSize:   100,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	defer mgr.Close()

	l := mgr.Logger("import")
	for i := 0; i < 30; i++ {
		l.Info("batch_step", slog.Int("step", i), slog.String("payload", strings.Repeat("a", 60)))
	}

	matches, err := filepath.Glob(filepath.Join(dir, "test.jsonl*"))
	if err != nil {
		t.Fatalf("glob: %v", err)
	}
	// Active file + at most 3 rotated backups = 4 files max
	if len(matches) > 4 {
		t.Fatalf("expected <= 4 log files after rotation, got %d (%v)", len(matches), matches)
	}
	if _, err := os.Stat(filepath.Join(dir, "test.jsonl.4")); !os.IsNotExist(err) {
		t.Fatalf("unexpected backup file beyond maxBackups=3")
	}
	raw, err := os.ReadFile(mgr.LogFilePath())
	if err != nil {
		t.Fatalf("read active log: %v", err)
	}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if line == "" {
			continue
		}
		var obj map[string]any
		if err := json.Unmarshal([]byte(line), &obj); err != nil {
			t.Fatalf("invalid json line %q: %v", line, err)
		}
	}
}

func TestRingBufferConcurrencyAndFiltering(t *testing.T) {
	mgr, err := NewManager(Config{
		Level:    slog.LevelInfo,
		RingSize: 20,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := mgr.SetLevel("DEBUG"); err != nil {
		t.Fatalf("SetLevel DEBUG: %v", err)
	}
	if mgr.Level() != "DEBUG" {
		t.Fatalf("Level() = %q, want DEBUG", mgr.Level())
	}

	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			l := mgr.Logger("sync")
			for i := 0; i < 15; i++ {
				l.Warn("sync_retry", slog.Int("worker", id), slog.Int("iter", i), slog.String("trace_id", "tr_test"))
			}
		}(g)
	}
	wg.Wait()

	if mgr.RingCount() != 20 {
		t.Fatalf("RingCount() = %d, want capped 20", mgr.RingCount())
	}
	warnItems, warnTotal := mgr.QueryLogs(LogFilter{Level: "WARN", Component: "sync", Keyword: "tr_test", Limit: 5})
	if warnTotal != 20 || len(warnItems) != 5 {
		t.Fatalf("QueryLogs got len=%d total=%d, want len=5 total=20", len(warnItems), warnTotal)
	}
}

func TestRecordExternalKeepsCallerTimestamp(t *testing.T) {
	var stderr bytes.Buffer
	mgr, err := NewManager(Config{Level: slog.LevelDebug, LogDir: t.TempDir(), Stderr: &stderr, RingSize: 8})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	defer mgr.Close()

	// desktop.LogClientEvent sends its injected clock in exactly this form.
	past := time.Date(2026, 11, 1, 9, 30, 15, 123456789, model.Shanghai)
	ts := past.Format(time.RFC3339Nano)
	mgr.RecordExternal(LogEntry{Timestamp: ts, Level: "WARN", Component: "ui", Event: "render_failed", Message: "boom"})

	items, total := mgr.QueryLogs(LogFilter{Component: "ui"})
	if total != 1 || items[0].Timestamp != ts {
		t.Fatalf("ring entries = %+v, want one with Timestamp %q", items, ts)
	}
	// The stderr and disk JSON records carry the same instant.
	disk, err := os.ReadFile(mgr.LogFilePath())
	if err != nil {
		t.Fatalf("read disk log: %v", err)
	}
	for sink, raw := range map[string][]byte{"stderr": stderr.Bytes(), "disk": disk} {
		var rec struct {
			Time time.Time `json:"time"`
		}
		if err := json.Unmarshal(bytes.TrimSpace(raw), &rec); err != nil || !rec.Time.Equal(past) {
			t.Fatalf("%s record time = %v (err %v), want %v: %s", sink, rec.Time, err, past, raw)
		}
	}

	// Another offset keeps the instant and is shown in Asia/Shanghai.
	mgr.RecordExternal(LogEntry{Timestamp: "2026-11-01T01:30:15.5Z", Component: "utc"})
	if items, _ := mgr.QueryLogs(LogFilter{Component: "utc"}); len(items) != 1 || items[0].Timestamp != "2026-11-01T09:30:15.5+08:00" {
		t.Fatalf("UTC entries = %+v, want Timestamp 2026-11-01T09:30:15.5+08:00", items)
	}

	// Without a usable Timestamp the entry is kept at the time it is recorded.
	// A formatted zero time.Time counts as missing: slog drops zero record times.
	for _, raw := range []string{"", "yesterday", time.Time{}.Format(time.RFC3339Nano)} {
		before := time.Now()
		mgr.RecordExternal(LogEntry{Timestamp: raw, Component: "fallback"})
		after := time.Now()
		items, _ := mgr.QueryLogs(LogFilter{Component: "fallback", Limit: 1})
		got, err := time.Parse(time.RFC3339Nano, items[0].Timestamp)
		if err != nil || got.Before(before) || got.After(after) {
			t.Fatalf("Timestamp %q recorded as %q, want a time within [%v, %v]", raw, items[0].Timestamp, before, after)
		}
	}
}
