package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEntityAppearanceCRUDAndValidation(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Empty initially.
	got, err := s.GetEntityAppearance(ctx, "account", "acct_1")
	if err != nil || got != nil {
		t.Fatalf("initial get = (%+v, %v), want (nil, nil)", got, err)
	}
	list, err := s.ListEntityAppearances(ctx, "")
	if err != nil || len(list) != 0 {
		t.Fatalf("initial list = (%+v, %v), want empty", list, err)
	}

	// Preset upsert + update preserves appearance_id and writes audit events.
	created, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "account",
		EntityID:   "acct_1",
		IconMode:   "preset",
		IconValue:  "bank:cmb-gold",
		CardStyle:  "obsidian",
	})
	if err != nil {
		t.Fatalf("upsert preset: %v", err)
	}
	if !strings.HasPrefix(created.AppearanceID, "apr_") || created.IconMode != "preset" || created.IconValue != "bank:cmb-gold" || created.CardStyle != "obsidian" || created.AuditID == "" {
		t.Fatalf("unexpected created appearance: %+v", created)
	}

	// Update to auto clears icon_value and preserves appearance_id.
	updated, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "account",
		EntityID:   "acct_1",
		IconMode:   "auto",
		IconValue:  "should-be-cleared",
		CardStyle:  "classic",
	})
	if err != nil {
		t.Fatalf("upsert auto: %v", err)
	}
	if updated.AppearanceID != created.AppearanceID || updated.IconMode != "auto" || updated.IconValue != "" || updated.CardStyle != "classic" {
		t.Fatalf("unexpected updated appearance: %+v", updated)
	}

	// Verify before_hash / after_hash on audit events.
	var auditCount int
	if err := s.db.QueryRow(`SELECT count(*) FROM audit_events WHERE action = 'appearance.upsert'`).Scan(&auditCount); err != nil || auditCount != 2 {
		t.Fatalf("appearance.upsert audit count = %d, err = %v", auditCount, err)
	}
	var secondBefore, secondAfter string
	if err := s.db.QueryRow(`SELECT coalesce(before_hash,''), coalesce(after_hash,'') FROM audit_events WHERE audit_id = ?`, updated.AuditID).Scan(&secondBefore, &secondAfter); err != nil {
		t.Fatal(err)
	}
	if secondBefore == "" || secondAfter == "" || secondBefore == secondAfter {
		t.Fatalf("expected distinct non-empty before/after hashes, got before=%q after=%q", secondBefore, secondAfter)
	}

	// Attachment mode requires an existing blb_ or att_ ID.
	if _, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "goal",
		EntityID:   "goal_1",
		IconMode:   "attachment",
		IconValue:  "blb_missing",
	}); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("expected ErrAttachmentNotFound for missing blob, got %v", err)
	}
	if _, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "goal",
		EntityID:   "goal_1",
		IconMode:   "attachment",
		IconValue:  "bad_prefix",
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for bad prefix, got %v", err)
	}

	att, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "goal",
		EntityID:   "goal_1",
		Role:       "other",
		Data:       makeTestPNGWithText(t, 32, 32, "icon"),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, ref := range []string{att.BlobID, att.LinkID} {
		saved, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
			EntityType: "goal",
			EntityID:   "goal_1",
			IconMode:   "attachment",
			IconValue:  ref,
		})
		if err != nil || saved.IconValue != ref {
			t.Fatalf("upsert attachment ref %q: (%+v, %v)", ref, saved, err)
		}
	}

	// List all vs filtered.
	all, err := s.ListEntityAppearances(ctx, "")
	if err != nil || len(all) != 2 {
		t.Fatalf("list all = (%+v, %v), want 2", all, err)
	}
	onlyGoals, err := s.ListEntityAppearances(ctx, "goal")
	if err != nil || len(onlyGoals) != 1 || onlyGoals[0].EntityID != "goal_1" {
		t.Fatalf("list goal = (%+v, %v), want 1", onlyGoals, err)
	}

	// URL validation: allow public https://, reject unsafe schemes and private/loopback hosts.
	if _, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "subscription",
		EntityID:   "sub_1",
		IconMode:   "url",
		IconValue:  "https://cdn.example.com/icons/spotify.png",
	}); err != nil {
		t.Fatalf("valid https url rejected: %v", err)
	}

	badURLs := []string{
		"http://cdn.example.com/icon.png",
		"javascript:alert(1)",
		"file:///etc/passwd",
		"data:image/png;base64,iVBORw0KGgo=",
		"https://localhost/icon.png",
		"https://foo.localhost/icon.png",
		"https://127.0.0.1/icon.png",
		"https://[::1]/icon.png",
		"https://169.254.169.254/latest/meta-data/",
		"https://10.0.0.1/icon.png",
		"https://192.168.1.10/icon.png",
		"https://172.16.0.5/icon.png",
		"https://user:pass@cdn.example.com/icon.png",
	}
	for _, bad := range badURLs {
		if _, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
			EntityType: "subscription",
			EntityID:   "sub_bad",
			IconMode:   "url",
			IconValue:  bad,
		}); !errors.Is(err, ErrAttachmentInvalid) {
			t.Fatalf("expected ErrAttachmentInvalid for url %q, got %v", bad, err)
		}
	}

	// Venture entity_type support (Schema v17).
	vnApp, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "venture",
		EntityID:   "vn_demo_1",
		IconMode:   "preset",
		IconValue:  "rocket",
		CardStyle:  "emerald",
	})
	if err != nil {
		t.Fatalf("upsert venture appearance: %v", err)
	}
	if vnApp.EntityType != "venture" || vnApp.EntityID != "vn_demo_1" || vnApp.IconValue != "rocket" {
		t.Fatalf("unexpected venture appearance: %+v", vnApp)
	}
	gotVn, err := s.GetEntityAppearance(ctx, "venture", "vn_demo_1")
	if err != nil || gotVn == nil || gotVn.AppearanceID != vnApp.AppearanceID {
		t.Fatalf("get venture appearance = (%+v, %v)", gotVn, err)
	}
	onlyVentures, err := s.ListEntityAppearances(ctx, "venture")
	if err != nil || len(onlyVentures) != 1 || onlyVentures[0].EntityID != "vn_demo_1" {
		t.Fatalf("list venture appearances = (%+v, %v)", onlyVentures, err)
	}

	// Preset key validation.
	for _, badPreset := range []string{"", "../etc", "UPPER_CASE", strings.Repeat("a", 65), "bad key"} {
		if _, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
			EntityType: "category",
			EntityID:   "cat_1",
			IconMode:   "preset",
			IconValue:  badPreset,
		}); !errors.Is(err, ErrAttachmentInvalid) {
			t.Fatalf("expected ErrAttachmentInvalid for preset %q, got %v", badPreset, err)
		}
	}
}

func TestCacheIconURLToVaultSSRFAndSanitize(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Production path rejects private/loopback/non-https URLs immediately.
	for _, blocked := range []string{
		"http://example.com/icon.png",
		"javascript:alert(1)",
		"https://127.0.0.1/icon.png",
		"https://localhost/icon.png",
		"https://[::1]/icon.png",
		"https://169.254.169.254/icon.png",
		"https://10.1.2.3/icon.png",
		"https://192.168.0.1/icon.png",
		"https://172.20.0.1/icon.png",
	} {
		if _, err := s.CacheIconURLToVault(ctx, CacheIconURLRequest{URL: blocked}); !errors.Is(err, ErrAttachmentInvalid) {
			t.Fatalf("expected SSRF/scheme rejection for %q, got %v", blocked, err)
		}
	}

	// Local TLS test server to verify download -> magic/size check -> EXIF stripping -> vault pipeline.
	jpegWithExif := makeTestJPEGWithEXIF(t, 128, 128, "SECRET_ICON_EXIF")
	oversized := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, bytes.Repeat([]byte{'A'}, maxIconURLBytes+64)...)

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/icon.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(jpegWithExif)
		case "/bad.html":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>not an image</html>"))
		case "/huge.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(oversized)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	res, err := s.cacheIconURLWithClient(ctx, CacheIconURLRequest{
		URL:        srv.URL + "/icon.jpg",
		EntityType: "subscription",
		EntityID:   "sub_netflix",
	}, srv.Client(), false)
	if err != nil {
		t.Fatalf("cacheIconURLWithClient valid jpeg: %v", err)
	}
	if !strings.HasPrefix(res.BlobID, "blb_") || !strings.HasPrefix(res.LinkID, "att_") || res.MimeType != "image/jpeg" || !strings.HasPrefix(res.DataURL, "data:image/jpeg;base64,") {
		t.Fatalf("unexpected cache result: %+v", res)
	}
	// Verify EXIF was stripped in the stored vault blob.
	stored, err := s.GetAttachmentData(ctx, res.LinkID, false)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(stored.Bytes, []byte("SECRET_ICON_EXIF")) || !stored.ExifStripped {
		t.Fatalf("expected EXIF stripped from cached icon blob")
	}

	// Reject non-image response.
	if _, err := s.cacheIconURLWithClient(ctx, CacheIconURLRequest{
		URL: srv.URL + "/bad.html",
	}, srv.Client(), false); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for html payload, got %v", err)
	}

	// Reject oversized (>2 MiB) payload.
	if _, err := s.cacheIconURLWithClient(ctx, CacheIconURLRequest{
		URL: srv.URL + "/huge.png",
	}, srv.Client(), false); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for oversized payload, got %v", err)
	}

	// Reject 404.
	if _, err := s.cacheIconURLWithClient(ctx, CacheIconURLRequest{
		URL: srv.URL + "/missing.png",
	}, srv.Client(), false); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for 404, got %v", err)
	}
}

func TestArchiveIncludesEntityAppearanceAndCanonicalAuditPrefixes(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	if _, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "account",
		EntityID:   "acct_arch_1",
		IconMode:   "preset",
		IconValue:  "bank:icbc",
		CardStyle:  "crimson",
	}); err != nil {
		t.Fatal(err)
	}

	// Also append an agent_auth.* canonical audit event to verify archive verification covers both prefixes.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := appendVaultAuditTx(ctx, tx, AuditActor{
			ActorID:    "agent-1",
			ActorType:  "agent",
			Entrypoint: "mcp",
		}, "agent_auth.grant", []string{"agt_1"}, []string{"agt_1"}, "", "sha256:abcd", "2026-11-29T10:00:00+08:00")
		return err
	}); err != nil {
		t.Fatal(err)
	}

	m, err := s.ExportArchiveBundle(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	if m.RowCounts["entity_appearance"] != 1 {
		t.Fatalf("expected entity_appearance row count 1 in archive manifest, got %d", m.RowCounts["entity_appearance"])
	}
	rep, err := VerifyArchiveBundle(ctx, m.Path)
	if err != nil {
		t.Fatalf("VerifyArchiveBundle: %v", err)
	}
	if !rep.OK || !rep.AuditChainValid || rep.RowCounts["entity_appearance"] != 1 {
		t.Fatalf("unexpected verify report: %+v", rep)
	}
	if !isCanonicalHashedAuditAction("appearance.upsert") || !isCanonicalHashedAuditAction("agent_auth.grant") {
		t.Fatal("expected appearance. and agent_auth. to be canonical hashed audit actions")
	}
}

func TestUpsertEntityAppearanceEmitsChangelog(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	created, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "account",
		EntityID:   "acct_chg_1",
		IconMode:   "preset",
		IconValue:  "bank:cmb",
		CardStyle:  "slate",
	})
	if err != nil {
		t.Fatalf("create appearance: %v", err)
	}
	updated, err := s.UpsertEntityAppearance(ctx, EntityAppearanceInput{
		EntityType: "account",
		EntityID:   "acct_chg_1",
		IconMode:   "preset",
		IconValue:  "bank:icbc",
		CardStyle:  "crimson",
	})
	if err != nil {
		t.Fatalf("update appearance: %v", err)
	}

	rows, err := s.db.Query(`
		SELECT op, revision, audit_id
		FROM changelog
		WHERE entity_type = 'entity_appearance' AND entity_id = ?
		ORDER BY seq ASC`, created.AppearanceID)
	if err != nil {
		t.Fatalf("query changelog: %v", err)
	}
	defer rows.Close()

	type row struct {
		op      string
		rev     int
		auditID string
	}
	var got []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.op, &r.rev, &r.auditID); err != nil {
			t.Fatal(err)
		}
		got = append(got, r)
	}
	if len(got) != 2 || got[0].op != "create" || got[0].rev != 1 || got[0].auditID != created.AuditID ||
		got[1].op != "update" || got[1].rev != 2 || got[1].auditID != updated.AuditID {
		t.Fatalf("unexpected appearance changelog rows: %+v", got)
	}
}
