package store

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
