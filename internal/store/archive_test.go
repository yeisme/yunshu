package store

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestExportAndVerifyArchiveBundleEndToEnd(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	importCSV(t, s, "date,amount,merchant\n2026-11-20,42.50,Archive Cafe\n")
	activeJPG, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_arch_1", Role: "receipt",
		OrigFilename: "coffee.jpg", Data: makeTestJPEGWithEXIF(t, 640, 480, "EXIF_TEST"),
	})
	if err != nil {
		t.Fatal(err)
	}
	activePDF, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_arch_1", Role: "invoice",
		OrigFilename: "invoice.pdf", Data: []byte("%PDF-1.7\n%%EOF\n"),
	})
	if err != nil {
		t.Fatal(err)
	}
	removedPNG, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_arch_1", Role: "other",
		Data: makeTestPNGWithText(t, 64, 64, "removed"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveAttachmentLink(ctx, removedPNG.LinkID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType: "entry", EntityID: "led_arch_1",
		Tags: []string{"咖啡", "报销"}, MemoMarkdown: "Archive test memo",
	}); err != nil {
		t.Fatal(err)
	}

	destDir := t.TempDir()
	m1, err := s.ExportArchiveBundle(ctx, destDir)
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	if !strings.HasPrefix(filepath.Base(m1.Path), "yunshu-archive-") || !strings.HasSuffix(m1.Path, ".ysarchive.zip") {
		t.Fatalf("unexpected archive path: %s", m1.Path)
	}
	// Active attachments: activeJPG blob + activeJPG thumb + activePDF blob = 3 entries.
	if len(m1.AttachmentHashes) != 3 {
		t.Fatalf("expected 3 active attachment hashes (excluded removed PNG), got %d: %+v", len(m1.AttachmentHashes), m1.AttachmentHashes)
	}
	if _, ok := m1.AttachmentHashes["attachments/"+activeJPG.RelPath]; !ok {
		t.Fatalf("missing active JPEG blob in manifest: %+v", m1.AttachmentHashes)
	}
	if _, ok := m1.AttachmentHashes["attachments/"+activeJPG.ThumbRelPath]; !ok {
		t.Fatalf("missing active JPEG thumb in manifest: %+v", m1.AttachmentHashes)
	}
	if _, ok := m1.AttachmentHashes["attachments/"+activePDF.RelPath]; !ok {
		t.Fatalf("missing active PDF blob in manifest: %+v", m1.AttachmentHashes)
	}
	if _, ok := m1.AttachmentHashes["attachments/"+removedPNG.RelPath]; ok {
		t.Fatalf("removed PNG should not be exported: %+v", m1.AttachmentHashes)
	}

	// Same-second export should create -1 archive without overwriting.
	m2, err := s.ExportArchiveBundle(ctx, destDir)
	if err != nil {
		t.Fatalf("second ExportArchiveBundle: %v", err)
	}
	if m2.Path == m1.Path {
		t.Fatalf("same-second export collided: %s", m2.Path)
	}

	rep, err := VerifyArchiveBundle(ctx, m1.Path)
	if err != nil {
		t.Fatalf("VerifyArchiveBundle: %v", err)
	}
	if !rep.OK || rep.IntegrityCheck != "ok" || rep.ForeignKeyCheck != "ok" || !rep.AuditChainValid || rep.AuditEventCount < 4 || rep.AttachmentCount != 3 || rep.SchemaVersion != schemaVersion {
		t.Fatalf("unexpected verify report: %+v", rep)
	}
}

func rewriteZipEntries(t *testing.T, srcZip, dstZip string, transform func(name string, data []byte) (string, []byte, bool)) {
	t.Helper()
	r, err := zip.OpenReader(srcZip)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	outFile, err := os.OpenFile(dstZip, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		t.Fatal(err)
	}
	w := zip.NewWriter(outFile)
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		raw, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		newName, newData, keep := transform(f.Name, raw)
		if !keep {
			continue
		}
		zw, err := w.Create(newName)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := zw.Write(newData); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := outFile.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestVerifyArchiveBundleRejectsTamperingAndZipSlip(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	att, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_tamper", Role: "receipt",
		Data: makeTestJPEGWithEXIF(t, 128, 128, "x"),
	})
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	m, err := s.ExportArchiveBundle(ctx, dest)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Zip-slip entry rejected.
	zipSlipPath := filepath.Join(t.TempDir(), "slip.ysarchive.zip")
	rewriteZipEntries(t, m.Path, zipSlipPath, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.RelPath {
			return "../evil.jpg", data, true
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, zipSlipPath); err == nil || !strings.Contains(err.Error(), "zip-slip") {
		t.Fatalf("expected zip-slip error, got %v", err)
	}

	// 2. Tampered attachment bytes rejected.
	tamperAttPath := filepath.Join(t.TempDir(), "tamper-att.ysarchive.zip")
	rewriteZipEntries(t, m.Path, tamperAttPath, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.RelPath {
			mut := append([]byte(nil), data...)
			mut[0] ^= 0xFF
			return name, mut, true
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, tamperAttPath); err == nil || !strings.Contains(err.Error(), "sha256 mismatch") {
		t.Fatalf("expected attachment sha256 mismatch, got %v", err)
	}

	// 3. Missing listed attachment rejected.
	missingAttPath := filepath.Join(t.TempDir(), "missing-att.ysarchive.zip")
	rewriteZipEntries(t, m.Path, missingAttPath, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.RelPath {
			return name, nil, false
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, missingAttPath); err == nil || !strings.Contains(err.Error(), "missing listed attachment") {
		t.Fatalf("expected missing attachment error, got %v", err)
	}

	// 4. Broken audit chain inside yunshu.db (even with updated manifest SHA256) rejected.
	tamperAuditPath := filepath.Join(t.TempDir(), "tamper-audit.ysarchive.zip")
	dbTmp := filepath.Join(t.TempDir(), "yunshu.db")
	// Extract DB, break event_hash, update manifest.
	zr, err := zip.OpenReader(m.Path)
	if err != nil {
		t.Fatal(err)
	}
	var mf Manifest
	for _, f := range zr.File {
		rc, _ := f.Open()
		raw, _ := io.ReadAll(rc)
		rc.Close()
		if f.Name == "yunshu.db" {
			if err := os.WriteFile(dbTmp, raw, 0600); err != nil {
				t.Fatal(err)
			}
		} else if f.Name == "manifest.json" {
			_ = json.Unmarshal(raw, &mf)
		}
	}
	zr.Close()

	db, err := sql.Open("sqlite", sqliteFileURI(dbTmp, "mode=rw"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DROP TRIGGER audit_events_no_update; UPDATE audit_events SET event_hash='sha256:tampered' WHERE action='attachment.attach';`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	tamperedDBBytes, err := os.ReadFile(dbTmp)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(tamperedDBBytes)
	mf.SHA256 = hex.EncodeToString(sum[:])
	mf.Bytes = int64(len(tamperedDBBytes))
	mf.AuditHeadHash = "sha256:tampered"
	mfRaw, _ := json.MarshalIndent(mf, "", "  ")

	rewriteZipEntries(t, m.Path, tamperAuditPath, func(name string, data []byte) (string, []byte, bool) {
		if name == "yunshu.db" {
			return name, tamperedDBBytes, true
		}
		if name == "manifest.json" {
			return name, bytes.Join([][]byte{mfRaw, []byte("\n")}, nil), true
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, tamperAuditPath); err == nil || !strings.Contains(err.Error(), "audit_chain_broken") {
		t.Fatalf("expected audit_chain_broken, got %v", err)
	}
}

func TestIsCanonicalHashedAuditActionCoversAllPrefixes(t *testing.T) {
	for _, p := range []string{
		"entry.", "category.", "rule.", "subscription.", "goal.", "venture.", "account.",
		"anomaly.", "amortization.", "investment.", "confirmation.",
		"attachment.", "entity_memo.", "balance.", "fx.", "reimbursement.",
	} {
		if !isCanonicalHashedAuditAction(p + "op") {
			t.Fatalf("isCanonicalHashedAuditAction(%q) = false, want true", p+"op")
		}
	}
	if isCanonicalHashedAuditAction("other.op") {
		t.Fatal("isCanonicalHashedAuditAction(other.op) = true, want false")
	}
}

func TestVerifyArchiveBundleChecksSQLiteAttachmentBlobs(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	att, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_blob_chk", Role: "receipt",
		Data: makeTestJPEGWithEXIF(t, 160, 120, "exif"),
	})
	if err != nil {
		t.Fatal(err)
	}
	m, err := s.ExportArchiveBundle(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	// 1. Removing active blob from BOTH manifest.AttachmentHashes and zip must still fail via SQLite attachment_blob check.
	stripManifestAndBlob := filepath.Join(t.TempDir(), "strip-blob.ysarchive.zip")
	mNoBlob := m
	mNoBlob.AttachmentHashes = map[string]string{}
	for k, v := range m.AttachmentHashes {
		if k != "attachments/"+att.RelPath {
			mNoBlob.AttachmentHashes[k] = v
		}
	}
	mNoBlobRaw, _ := json.MarshalIndent(mNoBlob, "", "  ")
	rewriteZipEntries(t, m.Path, stripManifestAndBlob, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.RelPath {
			return name, nil, false
		}
		if name == "manifest.json" {
			return name, append(mNoBlobRaw, '\n'), true
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, stripManifestAndBlob); err == nil || !strings.Contains(err.Error(), "missing active attachment") {
		t.Fatalf("expected missing active attachment error when stripped from manifest+zip, got %v", err)
	}

	// 2. Removing active thumbnail from BOTH manifest.AttachmentHashes and zip must fail.
	stripThumb := filepath.Join(t.TempDir(), "strip-thumb.ysarchive.zip")
	mNoThumb := m
	mNoThumb.AttachmentHashes = map[string]string{}
	for k, v := range m.AttachmentHashes {
		if k != "attachments/"+att.ThumbRelPath {
			mNoThumb.AttachmentHashes[k] = v
		}
	}
	mNoThumbRaw, _ := json.MarshalIndent(mNoThumb, "", "  ")
	rewriteZipEntries(t, m.Path, stripThumb, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.ThumbRelPath {
			return name, nil, false
		}
		if name == "manifest.json" {
			return name, append(mNoThumbRaw, '\n'), true
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, stripThumb); err == nil || !strings.Contains(err.Error(), "missing active thumbnail") {
		t.Fatalf("expected missing active thumbnail error, got %v", err)
	}

	// 3. Forging blob bytes AND updating manifest hash (leaving SQLite attachment_blob.sha256 unchanged) must fail.
	forgedZip := filepath.Join(t.TempDir(), "forged-blob.ysarchive.zip")
	forgedBytes := []byte("forged-payload")
	forgedSum := sha256.Sum256(forgedBytes)
	mForged := m
	mForged.AttachmentHashes = map[string]string{}
	for k, v := range m.AttachmentHashes {
		mForged.AttachmentHashes[k] = v
	}
	mForged.AttachmentHashes["attachments/"+att.RelPath] = hex.EncodeToString(forgedSum[:])
	mForgedRaw, _ := json.MarshalIndent(mForged, "", "  ")
	rewriteZipEntries(t, m.Path, forgedZip, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.RelPath {
			return name, forgedBytes, true
		}
		if name == "manifest.json" {
			return name, append(mForgedRaw, '\n'), true
		}
		return name, data, true
	})
	if _, err := VerifyArchiveBundle(ctx, forgedZip); err == nil || !strings.Contains(err.Error(), "attachment_blob") {
		t.Fatalf("expected attachment_blob sha256 mismatch error, got %v", err)
	}
}

func TestListArchiveBundlesAndRestoreRoundtrip(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "live.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// Missing archive dir returns empty slice cleanly.
	missingDir := filepath.Join(dir, "does-not-exist")
	if recs, err := ListArchiveBundles(missingDir); err != nil || len(recs) != 0 {
		t.Fatalf("ListArchiveBundles(missing) = %+v, err=%v", recs, err)
	}

	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,33.00,归档原始商户,confirmed\n")
	att, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_r_1", Role: "receipt",
		OrigFilename: "r1.jpg", Data: makeTestJPEGWithEXIF(t, 200, 150, "restore-exif"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType: "entry", EntityID: "led_r_1", Tags: []string{"还原"}, MemoMarkdown: "backup point",
	}); err != nil {
		t.Fatal(err)
	}

	archDir := DefaultArchiveDir(dbPath)
	m1, err := s.ExportArchiveBundle(ctx, archDir)
	if err != nil {
		t.Fatal(err)
	}
	// Ensure distinct modtimes for newest-first sort verification.
	olderTime := time.Date(2026, 11, 20, 10, 0, 0, 0, time.UTC)
	if err := os.Chtimes(m1.Path, olderTime, olderTime); err != nil {
		t.Fatal(err)
	}
	m2, err := s.ExportArchiveBundle(ctx, archDir)
	if err != nil {
		t.Fatal(err)
	}
	// Noise file and symlink file in archive dir must be ignored.
	if err := os.WriteFile(filepath.Join(archDir, "notes.txt"), []byte("ignore"), 0o600); err != nil {
		t.Fatal(err)
	}
	symArchive := filepath.Join(archDir, "symlink.ysarchive.zip")
	if err := os.Symlink(m1.Path, symArchive); err == nil {
		recs, err := ListArchiveBundles(archDir)
		if err != nil {
			t.Fatalf("ListArchiveBundles: %v", err)
		}
		if len(recs) != 2 || recs[0].ArchivePath != m2.Path || recs[1].ArchivePath != m1.Path {
			t.Fatalf("ListArchiveBundles unexpected order/count: %+v", recs)
		}
		if recs[0].Bytes <= 0 || recs[0].ModTime.IsZero() {
			t.Fatalf("ListArchiveBundles missing size/modtime: %+v", recs[0])
		}
	}
	// Symlink directory itself must be rejected.
	symDir := filepath.Join(dir, "sym-archives")
	if err := os.Symlink(archDir, symDir); err == nil {
		if _, err := ListArchiveBundles(symDir); err == nil {
			t.Fatal("expected error when archive directory is a symlink")
		}
	}

	// Mutate live DB AND corrupt/delete live attachment files after export m1.
	importCSV(t, s, "date,amount,merchant,status\n2026-11-21,99.00,后续新增商户,confirmed\n")
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("expected 2 entries before restore, got %d (%v)", n, err)
	}
	attRoot, err := s.attachmentsRoot()
	if err != nil {
		t.Fatal(err)
	}
	liveBlobPath := filepath.Join(attRoot, filepath.FromSlash(att.RelPath))
	origBlobBytes, err := os.ReadFile(liveBlobPath)
	if err != nil {
		t.Fatal(err)
	}
	// Overwrite with same-length corrupted bytes to verify restore heals content, and remove thumb.
	corrupt := bytes.Repeat([]byte{'X'}, len(origBlobBytes))
	if err := os.WriteFile(liveBlobPath, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(attRoot, filepath.FromSlash(att.ThumbRelPath))); err != nil {
		t.Fatal(err)
	}

	// Negative: tampered archive fails BEFORE touching live DB (still 2 entries) or vault (still corrupt).
	tamperedZip := filepath.Join(dir, "tampered.ysarchive.zip")
	rewriteZipEntries(t, m1.Path, tamperedZip, func(name string, data []byte) (string, []byte, bool) {
		if name == "attachments/"+att.RelPath {
			mut := append([]byte(nil), data...)
			mut[0] ^= 0xFF
			return name, mut, true
		}
		return name, data, true
	})
	if _, err := s.RestoreArchiveBundle(ctx, tamperedZip); err == nil {
		t.Fatal("expected RestoreArchiveBundle to reject tampered archive")
	}
	if n, _ := s.CountEntries(); n != 2 {
		t.Fatalf("failed restore mutated live DB: got %d entries, want 2", n)
	}

	// Positive: restore m1 atomically restores SQLite, heals attachments + thumbnails, and writes .pre-restore.
	restored, err := s.RestoreArchiveBundle(ctx, m1.Path)
	if err != nil {
		t.Fatalf("RestoreArchiveBundle: %v", err)
	}
	if restored.AttachmentCount != 2 || restored.PreRestoreDir != PreRestoreDir(dbPath) || restored.PreRestoreSnapshot == "" {
		t.Fatalf("unexpected ArchiveRestoreReport: %+v", restored)
	}
	if n, err := s.CountEntries(); err != nil || n != 1 {
		t.Fatalf("expected 1 entry after archive restore, got %d (%v)", n, err)
	}
	gotBlob, err := s.GetAttachmentData(ctx, att.LinkID, false)
	if err != nil || !bytes.Equal(gotBlob.Bytes, origBlobBytes) {
		t.Fatalf("restored blob mismatch: err=%v len=%d/%d", err, len(gotBlob.Bytes), len(origBlobBytes))
	}
	gotThumb, err := s.GetAttachmentData(ctx, att.LinkID, true)
	if err != nil || len(gotThumb.Bytes) == 0 {
		t.Fatalf("restored thumb missing: err=%v", err)
	}
	if _, err := os.Stat(restored.PreRestoreSnapshot); err != nil {
		t.Fatalf("pre-restore snapshot missing: %v", err)
	}

	// Negative: :memory: store cannot restore archive bundle.
	mem, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer mem.Close()
	if _, err := mem.RestoreArchiveBundle(ctx, m1.Path); err == nil {
		t.Fatal("expected :memory: RestoreArchiveBundle to fail")
	}

	// Negative: busy WAL blocks RestoreArchiveBundle with ErrCheckpointBusy without touching live DB.
	roDB, err := sql.Open("sqlite", sqliteFileURI(dbPath, "mode=ro&_pragma=busy_timeout(25)"))
	if err != nil {
		t.Fatal(err)
	}
	defer roDB.Close()
	roTx, err := roDB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	var cnt int
	if err := roTx.QueryRow(`SELECT count(*) FROM ledger_entries`).Scan(&cnt); err != nil {
		_ = roTx.Rollback()
		t.Fatal(err)
	}
	importCSV(t, s, "date,amount,merchant,status\n2026-11-23,55.00,WAL占用商户,confirmed\n")
	if _, err := s.RestoreArchiveBundle(ctx, m1.Path); !errors.Is(err, ErrCheckpointBusy) {
		_ = roTx.Rollback()
		t.Fatalf("expected ErrCheckpointBusy on busy WAL RestoreArchiveBundle, got %v", err)
	}
	_ = roTx.Rollback()
}
