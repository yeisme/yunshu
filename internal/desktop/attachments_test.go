package desktop

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func makeDesktopTestPNGDataURL(t *testing.T) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 10, 10))
	img.SetRGBA(0, 0, color.RGBA{R: 255, G: 0, B: 0, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestDesktopAttachmentsAndArchiveBundle(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)

	// Demo mode blocks writes and returns empty reads.
	rt.setDataset(DatasetDemo)
	if _, err := svc.AttachAttachment(app.AttachRequest{
		EntityType: "entry", EntityID: "led_1", Role: "receipt", DataBase64: makeDesktopTestPNGDataURL(t),
	}); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo AttachAttachment err = %v", err)
	}
	if _, err := svc.ExportArchiveBundle(""); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo ExportArchiveBundle err = %v", err)
	}
	if list, err := svc.ListAttachments("entry", "led_1"); err != nil || len(list) != 0 {
		t.Fatalf("demo ListAttachments = %+v err=%v", list, err)
	}

	// Real mode full lifecycle.
	rt.setDataset(DatasetReal)
	att, err := svc.AttachAttachment(app.AttachRequest{
		EntityType:   "entry",
		EntityID:     "led_d_1",
		Role:         "receipt",
		OrigFilename: "test.png",
		DataBase64:   makeDesktopTestPNGDataURL(t),
	})
	if err != nil {
		t.Fatalf("AttachAttachment: %v", err)
	}
	du, err := svc.ReadAttachmentDataURL(att.LinkID, true)
	if err != nil || !strings.HasPrefix(du.DataURL, "data:image/jpeg;base64,") {
		t.Fatalf("ReadAttachmentDataURL: %+v err=%v", du, err)
	}
	if _, err := svc.UpsertEntityMemo(app.EntityMemoUpsertRequest{
		EntityType: "entry", EntityID: "led_d_1", Tags: []string{"desktop"},
	}); err != nil {
		t.Fatalf("UpsertEntityMemo: %v", err)
	}
	memos, err := svc.SearchEntityMemos("desktop")
	if err != nil || len(memos) != 1 {
		t.Fatalf("SearchEntityMemos = %+v err=%v", memos, err)
	}

	// Export archive bundle & verify.
	exp, err := svc.ExportArchiveBundle("")
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	if exp.AttachmentCount != 2 || !strings.HasSuffix(exp.ArchiveFile, ".ysarchive.zip") {
		t.Fatalf("unexpected ExportArchiveBundle result: %+v", exp)
	}
	ver, err := svc.VerifyArchiveBundle(exp.ArchivePath)
	if err != nil {
		t.Fatalf("VerifyArchiveBundle: %v", err)
	}
	if !ver.OK || !ver.AuditChainValid || ver.AttachmentCount != 2 {
		t.Fatalf("unexpected VerifyArchiveBundle result: %+v", ver)
	}

	// Path traversal rejected on ExportArchiveBundle / VerifyArchiveBundle / RestoreArchiveBundle.
	if _, err := svc.ExportArchiveBundle(filepath.Join("..", "outside")); app.ErrorCode(err) != model.CodeInvalidArgument {
		t.Fatalf("expected traversal rejection on ExportArchiveBundle, got %v", err)
	}
	if _, err := svc.VerifyArchiveBundle(filepath.Join("..", "outside.ysarchive.zip")); app.ErrorCode(err) != model.CodeInvalidArgument {
		t.Fatalf("expected traversal rejection on VerifyArchiveBundle, got %v", err)
	}
	if _, err := svc.RestoreArchiveBundle(filepath.Join("..", "outside.ysarchive.zip")); app.ErrorCode(err) != model.CodeInvalidArgument {
		t.Fatalf("expected traversal rejection on RestoreArchiveBundle, got %v", err)
	}

	// ListArchiveBundles returns exported archives in real mode and empty in demo mode.
	archList, err := svc.ListArchiveBundles()
	if err != nil || len(archList) != 1 || archList[0].ArchivePath != exp.ArchivePath || archList[0].Bytes <= 0 {
		t.Fatalf("ListArchiveBundles = %+v err=%v", archList, err)
	}
	rt.setDataset(DatasetDemo)
	if demoList, err := svc.ListArchiveBundles(); err != nil || len(demoList) != 0 {
		t.Fatalf("demo ListArchiveBundles = %+v err=%v", demoList, err)
	}
	if _, err := svc.RestoreArchiveBundle(exp.ArchivePath); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo RestoreArchiveBundle err = %v", err)
	}
	rt.setDataset(DatasetReal)

	// Symlink archive rejected on RestoreArchiveBundle.
	symArchive := filepath.Join(t.TempDir(), "sym.ysarchive.zip")
	if err := os.Symlink(exp.ArchivePath, symArchive); err == nil {
		if _, err := svc.RestoreArchiveBundle(symArchive); app.ErrorCode(err) != model.CodeInvalidArgument {
			t.Fatalf("expected symlink rejection on RestoreArchiveBundle, got %v", err)
		}
	}

	// Mutate DB + delete attachments dir, then restore via desktop RestoreArchiveBundle.
	recordEntry(t, svc, "after-export-1", 4200)
	if n, err := st.CountEntries(); err != nil || n != 1 {
		t.Fatalf("expected 1 entry before restore, got %d (%v)", n, err)
	}
	if err := os.RemoveAll(filepath.Join(filepath.Dir(st.Path()), "attachments")); err != nil {
		t.Fatal(err)
	}
	restored, err := svc.RestoreArchiveBundle(exp.ArchivePath)
	if err != nil {
		t.Fatalf("RestoreArchiveBundle: %v", err)
	}
	if restored.ArchiveFile != exp.ArchiveFile || restored.AttachmentCount != 2 {
		t.Fatalf("unexpected RestoreArchiveBundle result: %+v", restored)
	}
	if n, err := st.CountEntries(); err != nil || n != 0 {
		t.Fatalf("expected 0 entries after restore, got %d (%v)", n, err)
	}
	if duAfter, err := svc.ReadAttachmentDataURL(att.LinkID, false); err != nil || !strings.HasPrefix(duAfter.DataURL, "data:image/png;base64,") {
		t.Fatalf("attachment not restored: %+v err=%v", duAfter, err)
	}
}

func TestDesktopListEntityAttachmentSummaries(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)

	// Demo mode returns empty map.
	rt.setDataset(DatasetDemo)
	demoRes, err := svc.ListEntityAttachmentSummaries("goal")
	if err != nil || demoRes == nil || len(demoRes) != 0 {
		t.Fatalf("demo ListEntityAttachmentSummaries = %+v err=%v", demoRes, err)
	}

	rt.setDataset(DatasetReal)
	if _, err := svc.ListEntityAttachmentSummaries("bad_entity"); app.ErrorCode(err) != model.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for invalid entityType, got %v", err)
	}

	pngDataURL := makeDesktopTestPNGDataURL(t)
	pdfDataURL := "data:application/pdf;base64," + base64.StdEncoding.EncodeToString([]byte("%PDF-1.7\n%%EOF\n"))

	if _, err := svc.AttachAttachment(app.AttachRequest{
		EntityType: "goal", EntityID: "goal_d_1", Role: "vision_gallery", SortOrder: 0, DataBase64: pngDataURL,
	}); err != nil {
		t.Fatal(err)
	}
	cover, err := svc.AttachAttachment(app.AttachRequest{
		EntityType: "goal", EntityID: "goal_d_1", Role: "vision_cover", SortOrder: 5, DataBase64: pngDataURL,
	})
	if err != nil {
		t.Fatal(err)
	}
	pdfOnly, err := svc.AttachAttachment(app.AttachRequest{
		EntityType: "entry", EntityID: "led_d_pdf", Role: "invoice", DataBase64: pdfDataURL,
	})
	if err != nil {
		t.Fatal(err)
	}

	goalSummaries, err := svc.ListEntityAttachmentSummaries("goal")
	if err != nil {
		t.Fatalf("ListEntityAttachmentSummaries(goal): %v", err)
	}
	if got := goalSummaries["goal_d_1"]; got.Count != 2 || got.FirstLinkID != cover.LinkID || got.FirstThumbLinkID != cover.LinkID || !got.HasImage {
		t.Fatalf("unexpected goal summary: %+v (cover=%s)", got, cover.LinkID)
	}

	entrySummaries, err := svc.ListEntityAttachmentSummaries("entry")
	if err != nil {
		t.Fatalf("ListEntityAttachmentSummaries(entry): %v", err)
	}
	if got := entrySummaries["led_d_pdf"]; got.Count != 1 || got.FirstLinkID != pdfOnly.LinkID || got.FirstThumbLinkID != "" || got.HasImage {
		t.Fatalf("unexpected PDF-only entry summary: %+v", got)
	}
}
