package widgets

import (
	"context"
	"database/sql"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

func fpClock(at time.Time) func() time.Time {
	return func() time.Time { return at }
}

func baseFingerprintOptions(clock func() time.Time) FingerprintOptions {
	return FingerprintOptions{
		Clock:         clock,
		Currency:      "CNY",
		PrivacyMasked: false,
		ProfileID:     "default",
		Prefs:         goldenPrefs(),
		Sync:          goldenSyncSummary(),
		HorizonDays:   14,
	}
}

func mustFingerprint(t *testing.T, st *store.Store, opts FingerprintOptions) Fingerprint {
	t.Helper()
	fp, err := ComputeFingerprint(context.Background(), st, opts)
	if err != nil {
		t.Fatalf("ComputeFingerprint: %v", err)
	}
	return fp
}

func insertAuditEvent(t *testing.T, st *store.Store, auditID, eventHash, occurredAt string) {
	t.Helper()
	err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO audit_events(audit_id, trace_id, actor_id, actor_type, entrypoint, action, permission_used, resource_refs, evidence_refs, event_hash, occurred_at)
			VALUES(?, 'tr_1', 'u1', 'user', 'cli', 'ledger.record', 'ledger.write', '[]', '[]', ?, ?)`,
			auditID, eventHash, occurredAt)
		return err
	})
	if err != nil {
		t.Fatalf("insert audit event %s: %v", auditID, err)
	}
}

func insertChangelogRow(t *testing.T, st *store.Store, changeID, auditID string) {
	t.Helper()
	err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO changelog(change_id, entity_type, entity_id, op, revision, payload_json, audit_id, idempotency_key, actor_id, entrypoint, occurred_at)
			VALUES(?, 'entry', 'led_1', 'create', 1, '{}', ?, ?, 'u1', 'cli', '2026-12-15T10:00:00+08:00')`,
			changeID, auditID, "idem_"+changeID)
		return err
	})
	if err != nil {
		t.Fatalf("insert changelog %s: %v", changeID, err)
	}
}

func TestFingerprintShapeAndStability(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	opts := baseFingerprintOptions(clock)

	first := mustFingerprint(t, st, opts)
	if len(first.Hex) != 64 {
		t.Fatalf("Hex must be the full 64-char digest, got %d chars (%q)", len(first.Hex), first.Hex)
	}
	if _, err := hex.DecodeString(first.Hex); err != nil {
		t.Fatalf("Hex must be lowercase hex: %v", err)
	}
	if first.ContentRev != first.Hex[:16] {
		t.Fatalf("ContentRev = %q, want Hex[:16] = %q", first.ContentRev, first.Hex[:16])
	}
	if first.Digest() != "sha256:"+first.Hex {
		t.Fatalf("Digest() = %q, want sha256:<hex>", first.Digest())
	}
	if first.Inputs.Builder != BuilderVersion || first.Inputs.Version != 1 {
		t.Fatalf("unexpected inputs: %+v", first.Inputs)
	}

	// Repeated computation (and repeated read-only access) must not move the digest.
	second := mustFingerprint(t, st, opts)
	if second.Hex != first.Hex {
		t.Fatalf("fingerprint is not stable: %s != %s", second.Hex, first.Hex)
	}
	if ds, err := st.Dataset(clock()); err != nil {
		t.Fatalf("Dataset: %v", err)
	} else if _, ok := ds.MonthSpend().TotalMinor, true; !ok {
		t.Fatal("unreachable")
	}
	_ = mustFingerprint(t, st, opts)
	third := mustFingerprint(t, st, opts)
	if third.Hex != first.Hex {
		t.Fatalf("read-only queries changed the fingerprint: %s != %s", third.Hex, first.Hex)
	}
}

func TestFingerprintIgnoresGeneratedAt(t *testing.T) {
	st := openTestStore(t)
	morning := mustFingerprint(t, st, baseFingerprintOptions(fpClock(time.Date(2026, 12, 15, 8, 0, 0, 0, model.Shanghai))))
	evening := mustFingerprint(t, st, baseFingerprintOptions(fpClock(time.Date(2026, 12, 15, 23, 59, 0, 0, model.Shanghai))))
	if morning.Hex != evening.Hex {
		t.Fatalf("generated_at must not enter the fingerprint: %s != %s", morning.Hex, evening.Hex)
	}
}

func TestFingerprintChangesOnNewAuditEvent(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	before := mustFingerprint(t, st, baseFingerprintOptions(clock))
	insertAuditEvent(t, st, "aud_1", "sha256:aaa", "2026-12-15T10:00:00+08:00")
	after := mustFingerprint(t, st, baseFingerprintOptions(clock))
	if after.Hex == before.Hex {
		t.Fatal("a new audit event must change the fingerprint")
	}
	if after.Inputs.AuditRowID == 0 || after.Inputs.AuditHead != "sha256:aaa" {
		t.Fatalf("audit head not picked up: %+v", after.Inputs)
	}
}

func TestFingerprintChangesOnChangelogHead(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	insertAuditEvent(t, st, "aud_1", "sha256:aaa", "2026-12-15T10:00:00+08:00")
	before := mustFingerprint(t, st, baseFingerprintOptions(clock))
	insertChangelogRow(t, st, "chg_1", "aud_1")
	after := mustFingerprint(t, st, baseFingerprintOptions(clock))
	if after.Hex == before.Hex {
		t.Fatal("MAX(changelog.seq) must change the fingerprint")
	}
	if after.Inputs.ChangelogSeq != 1 {
		t.Fatalf("changelog seq = %d, want 1", after.Inputs.ChangelogSeq)
	}
}

func TestFingerprintChangesAcrossMidnight(t *testing.T) {
	st := openTestStore(t)
	day1 := mustFingerprint(t, st, baseFingerprintOptions(fpClock(time.Date(2026, 12, 15, 23, 59, 0, 0, model.Shanghai))))
	day2 := mustFingerprint(t, st, baseFingerprintOptions(fpClock(time.Date(2026, 12, 16, 0, 0, 1, 0, model.Shanghai))))
	if day1.Hex == day2.Hex {
		t.Fatal("crossing midnight must invalidate the snapshot")
	}
	if day1.Inputs.AsOfDate != "2026-12-15" || day2.Inputs.AsOfDate != "2026-12-16" {
		t.Fatalf("as_of_date not tracked: %q / %q", day1.Inputs.AsOfDate, day2.Inputs.AsOfDate)
	}
}

func TestFingerprintChangesOnMaskToggle(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	plain := mustFingerprint(t, st, baseFingerprintOptions(clock))
	opts := baseFingerprintOptions(clock)
	opts.PrivacyMasked = true
	masked := mustFingerprint(t, st, opts)
	if plain.Hex == masked.Hex {
		t.Fatal("privacy mask toggle must change the fingerprint")
	}
	if plain.ContentRev == masked.ContentRev {
		t.Fatal("masked and unmasked snapshots must never share a content_rev")
	}
}

func TestFingerprintChangesOnPrefs(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	before := mustFingerprint(t, st, baseFingerprintOptions(clock))

	opts := baseFingerprintOptions(clock)
	prefs := goldenPrefs()
	prefs.LockScreenAmounts = true
	opts.Prefs = prefs
	if mustFingerprint(t, st, opts).Hex == before.Hex {
		t.Fatal("prefs change must change the fingerprint")
	}

	opts = baseFingerprintOptions(clock)
	prefs = goldenPrefs()
	prefs.QuickPresets = prefs.QuickPresets[:2]
	opts.Prefs = prefs
	if mustFingerprint(t, st, opts).Hex == before.Hex {
		t.Fatal("quick preset change must change the fingerprint")
	}

	opts = baseFingerprintOptions(clock)
	opts.HorizonDays = 7
	if mustFingerprint(t, st, opts).Hex == before.Hex {
		t.Fatal("upcoming horizon change must change the fingerprint")
	}
}

func TestFingerprintChangesOnSyncState(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	before := mustFingerprint(t, st, baseFingerprintOptions(clock))

	cases := map[string]func(*WidgetSyncSummary){
		"mode":           func(s *WidgetSyncSummary) { s.Mode = "local_only" },
		"status":         func(s *WidgetSyncSummary) { s.Status = "error" },
		"last_synced_at": func(s *WidgetSyncSummary) { s.LastSyncedAt = "2026-12-15T11:00:00+08:00" },
		"pending_push":   func(s *WidgetSyncSummary) { s.PendingPushCount = 2 },
		"open_conflicts": func(s *WidgetSyncSummary) { s.OpenConflictsCount = 1 },
	}
	for name, mutate := range cases {
		opts := baseFingerprintOptions(clock)
		sync := *goldenSyncSummary()
		mutate(&sync)
		opts.Sync = &sync
		if mustFingerprint(t, st, opts).Hex == before.Hex {
			t.Errorf("sync %s change must change the fingerprint", name)
		}
	}
}

func TestFingerprintLoadsSyncFromStore(t *testing.T) {
	st := openTestStore(t)
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	opts := baseFingerprintOptions(clock)
	opts.Sync = nil // forces the store lookup path (local_only when absent)
	fp := mustFingerprint(t, st, opts)
	if fp.Inputs.Sync.Mode != "local_only" {
		t.Fatalf("sync mode = %q, want local_only", fp.Inputs.Sync.Mode)
	}
}

func TestPrefsDigestIsCanonical(t *testing.T) {
	prefs := goldenPrefs()
	first, err := PrefsDigest(prefs)
	if err != nil {
		t.Fatalf("PrefsDigest: %v", err)
	}
	if !strings.HasPrefix(first, "sha256:") || len(first) != len("sha256:")+64 {
		t.Fatalf("unexpected digest shape %q", first)
	}
	again, err := PrefsDigest(prefs)
	if err != nil || again != first {
		t.Fatalf("prefs digest must be deterministic: %q vs %q (err=%v)", first, again, err)
	}
	// Stale deep links are normalised away, so they cannot move the digest.
	stale := goldenPrefs()
	stale.QuickPresets[0].DeepLink = "yunshu://quick-add?direction=expense&amount_minor=999999"
	normalized, err := PrefsDigest(stale)
	if err != nil {
		t.Fatalf("PrefsDigest(stale): %v", err)
	}
	if normalized != first {
		t.Fatal("prefs digest must ignore derived deep links")
	}
	changed := goldenPrefs()
	changed.Currency = "USD"
	if other, _ := PrefsDigest(changed); other == first {
		t.Fatal("currency change must move the prefs digest")
	}
}

func TestFingerprintUnavailableWithoutStore(t *testing.T) {
	if _, err := ComputeFingerprint(context.Background(), nil, baseFingerprintOptions(fpClock(time.Now()))); err == nil {
		t.Fatal("nil store must be rejected")
	}
	if _, err := ComputeFingerprint(context.Background(), nil, FingerprintOptions{}); err == nil {
		t.Fatal("nil store must be rejected before the clock check")
	}
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	defer func() { _ = st.Close() }()
	if _, err := ComputeFingerprint(context.Background(), st, FingerprintOptions{}); err == nil {
		t.Fatal("missing clock must be rejected")
	}
}
