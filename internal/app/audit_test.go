package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// Test-only exports for the external app_test package (the export_test.go
// pattern; this is the package's internal test file).
var (
	ListCategoriesSQLForTest   = listCategoriesSQL
	CategorySnapshotSQLForTest = categorySnapshotSQL
)

// legacyListAuditEventsFiltered is ListAuditEventsFiltered before SQL
// pushdown, verbatim except that the caller passes ListAuditEvents(ctx, 0);
// it is the oracle for the rewrite.
func legacyListAuditEventsFiltered(all []AuditEntry, q AuditListQuery) AuditListPayload {
	ep := strings.ToLower(strings.TrimSpace(q.Entrypoint))
	ap := strings.ToLower(strings.TrimSpace(q.ActionPrefix))
	kw := strings.ToLower(strings.TrimSpace(q.Keyword))
	limit := q.Limit
	if limit <= 0 {
		limit = 50
	}

	items := make([]AuditEntry, 0, min(limit, len(all)))
	total := 0
	for i := len(all) - 1; i >= 0; i-- {
		ev := all[i]
		if ep != "" && ep != "all" && strings.ToLower(ev.Entrypoint) != ep {
			continue
		}
		if ap != "" && ap != "all" && !strings.HasPrefix(strings.ToLower(ev.Action), ap) {
			continue
		}
		if kw != "" {
			matched := strings.Contains(strings.ToLower(ev.AuditID), kw) ||
				strings.Contains(strings.ToLower(ev.TraceID), kw) ||
				strings.Contains(strings.ToLower(ev.Action), kw) ||
				strings.Contains(strings.ToLower(ev.ActorID), kw) ||
				strings.Contains(strings.ToLower(ev.Entrypoint), kw)
			if !matched {
				for _, ref := range ev.ResourceRefs {
					if strings.Contains(strings.ToLower(ref), kw) {
						matched = true
						break
					}
				}
			}
			if !matched {
				continue
			}
		}
		total++
		if len(items) < limit {
			items = append(items, ev)
		}
	}
	return AuditListPayload{Items: items, Total: total}
}

func openAuditTestApp(t *testing.T) (*App, *store.Store) {
	t.Helper()
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "audit.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return New(st, WithClock(func() time.Time { return time.Date(2026, 11, 29, 9, 0, 0, 0, model.Shanghai) })), st
}

// seedAudit appends records through the production writer. Timestamps mix the
// app layer's +08:00 form with the store layer's UTC form, out of order.
func seedAudit(t *testing.T, st *store.Store, recs []AuditRecord) {
	t.Helper()
	err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		for i, rec := range recs {
			if rec.OccurredAt == "" {
				at := time.Date(2026, 11, 29, 8, 0, 0, 0, time.UTC).Add(time.Duration(i*37%11) * time.Minute)
				rec.OccurredAt = at.In(model.Shanghai).Format(time.RFC3339Nano)
				if i%3 == 0 {
					rec.OccurredAt = at.UTC().Format(time.RFC3339Nano)
				}
			}
			if _, err := (SQLAuditWriter{}).Append(context.Background(), tx, rec); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// auditFixture covers every entrypoint, prefix boundaries, ASCII and Unicode
// case variants, LIKE/GLOB metacharacters and JSON-escaped resource refs.
func auditFixture() []AuditRecord {
	entrypoints := []string{"native", "webview", "cli", "mcp", "import", "scheduler", "ui"}
	actions := []string{"entry.create", "entry.update", "entry_x.weird", "entryz", "category.update", "import.committed",
		"review.approve", "subscription.change", "confirmation.token_issued", "sync.pull.apply"}
	actors := []string{"local-user", "JOSÉ", "İSMAİL", "\u212aELVIN", "ǅemal", "agent_100%", `back\slash`, "glob*?[x]",
		"中文用户", "\u212bSA", "STRASSE", "straẞe", "Ωmega", "θeta", "max"}
	refs := [][]string{{}, {"led_001"}, {"cat_food", "LED_Upper"}, {"a<b&c", `quo"te`}, {"%_\\", "*?["}, {"José-ref", "ǆ"}}
	var out []AuditRecord
	for i := range 64 {
		trace := fmt.Sprintf("trace_%03d", i)
		if i%5 == 0 {
			trace = fmt.Sprintf("TRACE-Upper-%d", i)
		}
		out = append(out, AuditRecord{
			AuditID:        fmt.Sprintf("aud_%03d", i),
			TraceID:        trace,
			ActorID:        actors[i%len(actors)],
			ActorType:      "user",
			Entrypoint:     entrypoints[i%len(entrypoints)],
			Action:         actions[i%len(actions)],
			PermissionUsed: "C",
			ResourceRefs:   refs[i%len(refs)],
		})
	}
	return out
}

func TestListAuditEventsFilteredMatchesLegacyFilter(t *testing.T) {
	ctx := context.Background()
	a, st := openAuditTestApp(t)
	seedAudit(t, st, auditFixture())

	all, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	check := func(q AuditListQuery) {
		t.Helper()
		got, err := a.ListAuditEventsFiltered(ctx, q)
		if err != nil {
			t.Fatalf("%+v: %v", q, err)
		}
		if want := legacyListAuditEventsFiltered(all, q); !reflect.DeepEqual(got, want) {
			t.Fatalf("%+v:\n got total=%d ids=%v\nwant total=%d ids=%v", q, got.Total, auditIDs(got.Items), want.Total, auditIDs(want.Items))
		}
		n++
	}
	keywords := []string{"", "jos", "josé", "JOSÉ", "ismail", "İsmail", "kelvin", "k", "i", "中文", "100%", "%", "_",
		`\`, "*", "?", "[", "]", "aud_00", "led_", "<", "&", `"`, "ß", "strasse", "straße", "ǆ", "ω", "θ", "åsa",
		"trace-upper", "x\x00y", "\x00", strings.Repeat("a", maxSQLKeywordRunes+1),
		strings.Repeat("a", 60000)} // NUL and >50000-byte patterns break SQLite LIKE/GLOB
	// Keyword matching is independent of the other filters: every keyword at
	// every limit, alone and under an entrypoint + action_prefix pair.
	for _, kw := range keywords {
		for _, limit := range []int{0, -3, 1, 3, math.MaxInt} {
			check(AuditListQuery{Keyword: kw, Limit: limit})
			check(AuditListQuery{Entrypoint: " MCP ", ActionPrefix: "ENTRY.", Keyword: kw, Limit: limit})
		}
	}
	for _, ep := range []string{"", "ALL", " mcp ", "webview", "nope"} {
		for _, ap := range []string{"", "all", "entry", "ENTRY.", "sync.", "zzz"} {
			for _, kw := range []string{"", "jos", "%", "x\x00y"} {
				for _, limit := range []int{0, 2} {
					check(AuditListQuery{Entrypoint: ep, ActionPrefix: ap, Keyword: kw, Limit: limit})
				}
			}
		}
	}
	t.Logf("AUDIT_PUSHDOWN_EQUIVALENT queries=%d events=64", n)
}

func auditIDs(items []AuditEntry) []string {
	ids := make([]string, len(items))
	for i, e := range items {
		ids[i] = e.AuditID
	}
	return ids
}

func TestListAuditEventsFilteredEdgeCases(t *testing.T) {
	ctx := context.Background()
	if _, err := New(nil).ListAuditEventsFiltered(ctx, AuditListQuery{}); ErrorCode(err) != CodeStorageUnavailable || !MapError(err).Retryable {
		t.Fatalf("nil store err=%v", err)
	}

	a, st := openAuditTestApp(t)
	empty, err := a.ListAuditEventsFiltered(ctx, AuditListQuery{Keyword: "x"})
	if raw, _ := json.Marshal(empty); err != nil || string(raw) != `{"items":[],"total":0}` {
		t.Fatalf("empty = %s, %v", raw, err)
	}

	// 60 events: the default limit caps at 50, and only a full page needs COUNT(*).
	var recs []AuditRecord
	for i := range 60 {
		recs = append(recs, AuditRecord{AuditID: fmt.Sprintf("aud_e%02d", i), ActorID: "u", ActorType: "user", Entrypoint: "cli", Action: "entry.create"})
	}
	seedAudit(t, st, recs)
	for _, tc := range []struct{ limit, items, total int }{{0, 50, 60}, {-1, 50, 60}, {59, 59, 60}, {60, 60, 60}, {61, 60, 60}, {math.MaxInt, 60, 60}} {
		got, err := a.ListAuditEventsFiltered(ctx, AuditListQuery{Limit: tc.limit})
		if err != nil || len(got.Items) != tc.items || got.Total != tc.total {
			t.Fatalf("limit=%d: items=%d total=%d err=%v", tc.limit, len(got.Items), got.Total, err)
		}
	}

	// Newest first is chain order even when occurred_at text order disagrees:
	// 04:30Z is 12:30 in Shanghai, the later event, yet sorts below 12:00+08:00.
	seedAudit(t, st, []AuditRecord{
		{AuditID: "aud_late_cst", ActorID: "u", ActorType: "user", Entrypoint: "ui", Action: "entry.update", OccurredAt: "2026-11-29T12:00:00+08:00"},
		{AuditID: "aud_later_utc", ActorID: "u", ActorType: "user", Entrypoint: "import", Action: "import.committed", OccurredAt: "2026-11-29T04:30:00Z"},
	})
	got, err := a.ListAuditEventsFiltered(ctx, AuditListQuery{Limit: 2})
	if err != nil || !reflect.DeepEqual(auditIDs(got.Items), []string{"aud_later_utc", "aud_late_cst"}) {
		t.Fatalf("newest first = %v, %v", auditIDs(got.Items), err)
	}
	var byText []string
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.Query(`SELECT audit_id FROM audit_events WHERE audit_id IN ('aud_late_cst','aud_later_utc') ORDER BY occurred_at DESC, rowid DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			byText = append(byText, id)
		}
		return rows.Err()
	}); err != nil || slices.Equal(byText, auditIDs(got.Items)) {
		t.Fatalf("occurred_at text order %v should differ from chain order: %v", byText, err)
	}
	t.Logf("AUDIT_EDGES_OK default_limit=50 count_only_when_full=true chain_order=%v text_order=%v", auditIDs(got.Items), byText)
}

// TestKeywordPatternsMatchGoContains checks the SQL keyword patterns against
// strings.Contains(strings.ToLower(s), kw) on random strings over runes whose
// case mapping SQLite's LIKE does not reproduce.
func TestKeywordPatternsMatchGoContains(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	match := func(s, kw string) bool {
		like, glob := keywordPatterns(kw)
		var ok bool
		if err := db.QueryRow(`SELECT (?1 LIKE ?2 ESCAPE '\') AND (?3 = '' OR ?1 GLOB ?3)`, s, like, glob).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}
	// Plain LIKE misses each of these; the patterns must not.
	for _, c := range []struct{ s, kw string }{{"JOSÉ", "josé"}, {"İSMAİL", "ismail"}, {"\u212aELVIN", "kelvin"}, {"ǄEMAL", "ǆemal"}, {"\u212bSA", "åsa"}, {"Ωmega", "ωmega"}} {
		var plain bool
		if err := db.QueryRow(`SELECT ? LIKE ?`, c.s, "%"+c.kw+"%").Scan(&plain); err != nil || plain {
			t.Fatalf("%q LIKE %q = %v (%v); case no longer distinguishes LIKE", c.s, c.kw, plain, err)
		}
		if !match(c.s, c.kw) {
			t.Fatalf("patterns miss %q in %q", c.kw, c.s)
		}
	}
	alphabet := []rune("aAkK\u212aiI\u0130\u0131éÉßẞſsS%_\\*?[]中ǄǅǆΩω\u2126θϑΘϴåÅ\u212b x-^")
	rng := rand.New(rand.NewPCG(7, 29))
	randomString := func(maxLen int) string {
		r := make([]rune, rng.IntN(maxLen+1))
		for i := range r {
			r[i] = alphabet[rng.IntN(len(alphabet))]
		}
		return string(r)
	}
	checked := 0
	for range 6000 {
		s := randomString(8)
		kw := randomString(3)
		if rs := []rune(s); len(rs) > 0 && rng.IntN(2) == 0 {
			i := rng.IntN(len(rs))
			kw = string(rs[i:min(len(rs), i+1+rng.IntN(3))])
		}
		kw = strings.ToLower(kw)
		if kw == "" {
			continue
		}
		if got, want := match(s, kw), strings.Contains(strings.ToLower(s), kw); got != want {
			like, glob := keywordPatterns(kw)
			t.Fatalf("s=%q kw=%q like=%q glob=%q: got %v want %v", s, kw, like, glob, got, want)
		}
		checked++
	}
	t.Logf("KEYWORD_PATTERNS_EXACT random_cases=%d", checked)
}

// TestLowerPreimagesCoverEveryRune pins lowerPreimages to the Unicode tables
// of the Go toolchain: complete, sound, and safe inside a GLOB class.
func TestLowerPreimagesCoverEveryRune(t *testing.T) {
	for r := rune(0); r <= unicode.MaxRune; r++ {
		if r >= 0xd800 && r <= 0xdfff {
			continue // surrogates cannot occur in valid UTF-8
		}
		l := unicode.ToLower(r)
		if unicode.ToLower(l) != l {
			t.Fatalf("ToLower is not idempotent at U+%04X", r)
		}
		if l != r && !slices.Contains(lowerPreimages(l), r) {
			t.Fatalf("lowerPreimages(U+%04X) misses U+%04X", l, r)
		}
		if unicode.SimpleFold(r) == r && r != 'i' {
			continue // set is {r}: trivially sound
		}
		if l != r {
			continue
		}
		set := lowerPreimages(r)
		for _, p := range set {
			if unicode.ToLower(p) != r {
				t.Fatalf("lowerPreimages(U+%04X) has U+%04X, which lowers to U+%04X", r, p, unicode.ToLower(p))
			}
			if len(set) > 1 && strings.ContainsRune("]^-", p) {
				t.Fatalf("GLOB class for U+%04X contains metacharacter %q", r, p)
			}
		}
	}
	t.Logf("LOWER_PREIMAGES_COMPLETE unicode=%s", unicode.Version)
}

func TestAuditFilteredQueryPlans(t *testing.T) {
	_, st := openAuditTestApp(t)
	plan := func(q string, args ...any) []string {
		var out []string
		err := st.WithReadTx(context.Background(), func(tx *sql.Tx) error {
			rows, err := tx.Query("EXPLAIN QUERY PLAN "+q, args...)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var id, parent, unused int
				var detail string
				if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
					return err
				}
				out = append(out, detail)
			}
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	for _, tc := range []struct {
		name  string
		q     AuditListQuery
		count bool
		want  string
		sort  bool
	}{
		{"page unfiltered", AuditListQuery{}, false, "SCAN audit_events", false},
		{"page entrypoint", AuditListQuery{Entrypoint: "mcp"}, false, "SCAN audit_events", false},
		{"page keyword", AuditListQuery{Keyword: "jos"}, false, "SCAN audit_events", false},
		{"count action prefix", AuditListQuery{ActionPrefix: "entry."}, true, "SEARCH audit_events USING COVERING INDEX audit_events_action (action>? AND action<?)", false},
		{"page action prefix", AuditListQuery{ActionPrefix: "entry."}, false, "SEARCH audit_events USING INDEX audit_events_action (action>? AND action<?)", true},
	} {
		f := newAuditListFilter(tc.q)
		q, args := auditEventSelectSQL+f.where+auditListOrder+` LIMIT ?`, append(slices.Clip(f.args), 51)
		if tc.count {
			q, args = `SELECT count(*) FROM audit_events`+f.where, f.args
		}
		got := plan(q, args...)
		hasSort := slices.ContainsFunc(got, func(l string) bool { return strings.Contains(l, "TEMP B-TREE") })
		if !slices.ContainsFunc(got, func(l string) bool { return strings.Contains(l, tc.want) }) || hasSort != tc.sort {
			t.Fatalf("%s plan = %q, want %q (temp b-tree %v)", tc.name, got, tc.want, tc.sort)
		}
		t.Logf("PLAN %s: %s", tc.name, strings.Join(got, " | "))
	}
}

func TestIsAppAuditActionCoversAllCanonicalPrefixes(t *testing.T) {
	prefixes := []string{
		"entry.", "category.", "rule.", "subscription.", "goal.", "venture.", "account.",
		"anomaly.", "amortization.", "investment.", "confirmation.",
		"attachment.", "entity_memo.", "balance.", "fx.", "reimbursement.",
	}
	for _, p := range prefixes {
		if !isAppAuditAction(p + "sample") {
			t.Fatalf("isAppAuditAction(%q) = false, want true", p+"sample")
		}
	}
	for _, other := range []string{"", "unknown.op", "sync.pull", "cashflow.anchor"} {
		if isAppAuditAction(other) {
			t.Fatalf("isAppAuditAction(%q) = true, want false", other)
		}
	}
}

func TestAuditChainDetectsTamperingOnBalanceVaultFXAndReimbursement(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "audit-tamper.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	a := New(st, WithClock(func() time.Time { return time.Date(2026, 11, 29, 9, 0, 0, 0, model.Shanghai) }))

	// 1. balance.asset.create
	if _, err := a.CreateAsset(ctx, AssetCreateRequest{
		IdempotencyKey:   "aud-bal-1",
		Name:             "现金测试",
		AssetClass:       "cash",
		MarketValueMinor: 10000,
	}); err != nil {
		t.Fatalf("CreateAsset: %v", err)
	}

	// 2. attachment.attach (written by store.appendVaultAuditTx)
	pdfB64 := base64.StdEncoding.EncodeToString([]byte("%PDF-1.7\n%%EOF\n"))
	if _, err := a.AttachFile(ctx, AttachRequest{
		EntityType:   "entry",
		EntityID:     "led_aud_1",
		Role:         "invoice",
		OrigFilename: "inv.pdf",
		DataBase64:   pdfB64,
	}); err != nil {
		t.Fatalf("AttachFile: %v", err)
	}

	// 3. entity_memo.upsert (written by store.appendVaultAuditTx)
	if _, err := a.UpsertEntityMemo(ctx, EntityMemoUpsertRequest{
		EntityType:   "entry",
		EntityID:     "led_aud_1",
		Tags:         []string{"报销"},
		MemoMarkdown: "审计测试备注",
	}); err != nil {
		t.Fatalf("UpsertEntityMemo: %v", err)
	}

	// 4. fx.snapshot_record
	if _, err := a.RecordFXSnapshot(ctx, FXSnapshotWriteRequest{
		IdempotencyKey:    "aud-fx-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "manual:test",
		RateTimestamp:     "2026-11-29T08:00:00+08:00",
		StaleAfterSeconds: 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}

	// 5. reimbursement.claim_create
	if _, err := a.CreateReimbursementClaim(ctx, ReimbursementClaimCreateRequest{
		IdempotencyKey: "aud-reimb-1",
		Title:          "出差报销",
		Currency:       "CNY",
		EvidenceRefs:   []string{"ev_doc_1"},
	}); err != nil {
		t.Fatalf("CreateReimbursementClaim: %v", err)
	}

	// Intact chain passes both App.VerifyAuditChain and store.VerifyArchiveBundle.
	rep, err := a.VerifyAuditChain(ctx)
	if err != nil || !rep.Valid {
		t.Fatalf("intact VerifyAuditChain: %+v err=%v", rep, err)
	}
	archDir := t.TempDir()
	bundle, err := st.ExportArchiveBundle(ctx, archDir)
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	archRep, err := store.VerifyArchiveBundle(ctx, bundle.Path)
	if err != nil || !archRep.OK || !archRep.AuditChainValid {
		t.Fatalf("intact VerifyArchiveBundle: %+v err=%v", archRep, err)
	}

	actions := []string{
		"balance.asset.create",
		"attachment.attach",
		"entity_memo.upsert",
		"fx.snapshot_record",
		"reimbursement.claim_create",
	}
	tamperCases := []struct {
		name string
		sql  string
	}{
		{name: "after_hash", sql: `UPDATE audit_events SET after_hash = 'sha256:tampered' WHERE action = ?`},
		{name: "resource_refs", sql: `UPDATE audit_events SET resource_refs = '["tampered_ref"]' WHERE action = ?`},
		{name: "evidence_refs", sql: `UPDATE audit_events SET evidence_refs = '["sha256:tampered_evidence"]' WHERE action = ?`},
	}

	for _, action := range actions {
		for _, tc := range tamperCases {
			t.Run(action+"/"+tc.name, func(t *testing.T) {
				tmpDir := t.TempDir()
				tamperedZip := filepath.Join(tmpDir, "tampered.ysarchive.zip")
				dbTmp := filepath.Join(tmpDir, "yunshu.db")

				zr, err := zip.OpenReader(bundle.Path)
				if err != nil {
					t.Fatal(err)
				}
				var mf store.Manifest
				entries := map[string][]byte{}
				for _, f := range zr.File {
					rc, err := f.Open()
					if err != nil {
						t.Fatal(err)
					}
					raw, err := io.ReadAll(rc)
					_ = rc.Close()
					if err != nil {
						t.Fatal(err)
					}
					entries[f.Name] = raw
					if f.Name == "manifest.json" {
						if err := json.Unmarshal(raw, &mf); err != nil {
							t.Fatal(err)
						}
					}
				}
				_ = zr.Close()

				if err := os.WriteFile(dbTmp, entries["yunshu.db"], 0o600); err != nil {
					t.Fatal(err)
				}
				rawDB, err := sql.Open("sqlite", dbTmp)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := rawDB.Exec(`DROP TRIGGER IF EXISTS audit_events_no_update`); err != nil {
					t.Fatal(err)
				}
				res, err := rawDB.Exec(tc.sql, action)
				if err != nil {
					t.Fatal(err)
				}
				if n, _ := res.RowsAffected(); n != 1 {
					t.Fatalf("expected 1 row affected for %s, got %d", action, n)
				}
				_ = rawDB.Close()

				// 1. Caught by App.VerifyAuditChain.
				tamperedSt, err := store.OpenStore(dbTmp)
				if err != nil {
					t.Fatal(err)
				}
				tamperedApp := New(tamperedSt)
				chainRep, chainErr := tamperedApp.VerifyAuditChain(ctx)
				_ = tamperedSt.Close()
				if ErrorCode(chainErr) != CodeAuditChainBroken || chainRep.Valid {
					t.Fatalf("App.VerifyAuditChain missed %s/%s tamper: rep=%+v err=%v", action, tc.name, chainRep, chainErr)
				}

				// 2. Caught by store.VerifyArchiveBundle (even with manifest updated to match tampered DB digest).
				tamperedBytes, err := os.ReadFile(dbTmp)
				if err != nil {
					t.Fatal(err)
				}
				sum := sha256.Sum256(tamperedBytes)
				mf.SHA256 = hex.EncodeToString(sum[:])
				mf.Bytes = int64(len(tamperedBytes))
				mfRaw, _ := json.MarshalIndent(mf, "", "  ")
				entries["yunshu.db"] = tamperedBytes
				entries["manifest.json"] = bytes.Join([][]byte{mfRaw, []byte("\n")}, nil)

				outFile, err := os.OpenFile(tamperedZip, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
				if err != nil {
					t.Fatal(err)
				}
				zw := zip.NewWriter(outFile)
				for name, raw := range entries {
					w, err := zw.Create(name)
					if err != nil {
						t.Fatal(err)
					}
					if _, err := w.Write(raw); err != nil {
						t.Fatal(err)
					}
				}
				if err := zw.Close(); err != nil {
					t.Fatal(err)
				}
				if err := outFile.Close(); err != nil {
					t.Fatal(err)
				}

				if _, err := store.VerifyArchiveBundle(ctx, tamperedZip); err == nil || !strings.Contains(err.Error(), "audit_chain_broken") {
					t.Fatalf("store.VerifyArchiveBundle missed %s/%s tamper: got %v", action, tc.name, err)
				}
			})
		}
	}
}
