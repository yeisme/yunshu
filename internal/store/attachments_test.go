package store

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func makeTestJPEGWithEXIF(t *testing.T, w, h int, fakeEXIF string) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8((x * 7) % 256), G: uint8((y * 11) % 256), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	raw := buf.Bytes()
	// Inject APP1 (0xFF 0xE1) right after SOI (0xFF 0xD8).
	exifPayload := append([]byte("Exif\x00\x00"), []byte(fakeEXIF)...)
	app1Len := len(exifPayload) + 2
	var out bytes.Buffer
	out.Write(raw[:2])
	out.Write([]byte{0xFF, 0xE1, byte(app1Len >> 8), byte(app1Len & 0xFF)})
	out.Write(exifPayload)
	out.Write(raw[2:])
	return out.Bytes()
}

func makeTestPNGWithText(t *testing.T, w, h int, secret string) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 30, G: 120, B: 200, A: 180})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	raw := buf.Bytes()
	// Insert a tEXt chunk before IEND (last 12 bytes).
	textData := append([]byte("Comment\x00"), []byte(secret)...)
	var chunk bytes.Buffer
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(textData)))
	chunk.Write(lenBuf[:])
	chunk.WriteString("tEXt")
	chunk.Write(textData)
	// CRC32 isn't checked here? Actually Go png.Decode DOES check chunk CRC, so only inject valid CRC or skip CRC?
	// Wait: let's compute real IEEE CRC32 so png.Decode accepts the tEXt chunk!
	return injectPNGChunk(raw, "tEXt", textData)
}

func injectPNGChunk(raw []byte, chunkType string, data []byte) []byte {
	// Place before trailing 12-byte IEND chunk.
	iendPos := len(raw) - 12
	var chunk bytes.Buffer
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(data)))
	chunk.Write(lenBuf[:])
	chunk.WriteString(chunkType)
	chunk.Write(data)
	crc := crc32IEEE(append([]byte(chunkType), data...))
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc)
	chunk.Write(crcBuf[:])

	var out bytes.Buffer
	out.Write(raw[:iendPos])
	out.Write(chunk.Bytes())
	out.Write(raw[iendPos:])
	return out.Bytes()
}

func crc32IEEE(p []byte) uint32 {
	var crc uint32 = 0xffffffff
	for _, b := range p {
		crc ^= uint32(b)
		for range 8 {
			if crc&1 != 0 {
				crc = (crc >> 1) ^ 0xedb88320
			} else {
				crc >>= 1
			}
		}
	}
	return ^crc
}

func makeTestWebPWithEXIF(w, h int, exifSecret, xmpSecret string) []byte {
	var chunks bytes.Buffer
	// VP8X chunk: flags with EXIF (0x08) and XMP (0x04) set, plus width-1 & height-1.
	vp8x := make([]byte, 10)
	vp8x[0] = 0x0C
	wm1 := w - 1
	hm1 := h - 1
	vp8x[4], vp8x[5], vp8x[6] = byte(wm1), byte(wm1>>8), byte(wm1>>16)
	vp8x[7], vp8x[8], vp8x[9] = byte(hm1), byte(hm1>>8), byte(hm1>>16)
	writeRIFFChunk(&chunks, "VP8X", vp8x)
	// Minimal VP8L header chunk.
	vp8l := []byte{0x2f, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00}
	writeRIFFChunk(&chunks, "VP8L", vp8l)
	writeRIFFChunk(&chunks, "EXIF", []byte(exifSecret))
	writeRIFFChunk(&chunks, "XMP ", []byte(xmpSecret))

	var out bytes.Buffer
	out.WriteString("RIFF")
	var sz [4]byte
	binary.LittleEndian.PutUint32(sz[:], uint32(4+chunks.Len()))
	out.Write(sz[:])
	out.WriteString("WEBP")
	out.Write(chunks.Bytes())
	return out.Bytes()
}

func writeRIFFChunk(dst *bytes.Buffer, fourCC string, payload []byte) {
	dst.WriteString(fourCC)
	var sz [4]byte
	binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
	dst.Write(sz[:])
	dst.Write(payload)
	if len(payload)&1 == 1 {
		dst.WriteByte(0)
	}
}

func assertAuditEvidence(t *testing.T, s *Store, action string, wantRefs ...string) {
	t.Helper()
	var evRaw, resRaw, prevHash, eventHash string
	err := s.db.QueryRow(`
		SELECT resource_refs, evidence_refs, coalesce(prev_event_hash, ''), event_hash
		FROM audit_events
		WHERE action = ?
		ORDER BY rowid DESC LIMIT 1`, action,
	).Scan(&resRaw, &evRaw, &prevHash, &eventHash)
	if err != nil {
		t.Fatalf("audit row for %s: %v", action, err)
	}
	if eventHash == "" {
		t.Fatalf("missing event_hash for %s", action)
	}
	var ev []string
	if err := json.Unmarshal([]byte(evRaw), &ev); err != nil {
		t.Fatal(err)
	}
	for _, want := range wantRefs {
		found := false
		for _, got := range ev {
			if got == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("audit %s evidence_refs=%v missing %q", action, ev, want)
		}
	}
}

func TestAttachmentsVaultSanitizeDedupeAndAudit(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// 1. JPEG with GPS/EXIF: stripped, re-encoded, thumbnail <= 480px, 0700/0600 perms.
	const gpsMarker = "GPS_LAT_31.2304_SECRET"
	jpgRaw := makeTestJPEGWithEXIF(t, 960, 640, gpsMarker)
	item1, err := s.AttachFile(ctx, AttachFileInput{
		EntityType:   "entry",
		EntityID:     "led_test_1",
		Role:         "receipt",
		Caption:      "Coffee receipt",
		OrigFilename: "../../evil/path\\receipt.JPG",
		Data:         jpgRaw,
	})
	if err != nil {
		t.Fatalf("AttachFile JPEG: %v", err)
	}
	if !strings.HasPrefix(item1.LinkID, "att_") || !strings.HasPrefix(item1.BlobID, "blb_") {
		t.Fatalf("unexpected IDs: %+v", item1)
	}
	if !item1.ExifStripped || !item1.HasThumb || item1.MimeType != "image/jpeg" || item1.Ext != "jpg" {
		t.Fatalf("unexpected JPEG metadata: %+v", item1)
	}
	if item1.Width == nil || *item1.Width != 960 || item1.Height == nil || *item1.Height != 640 {
		t.Fatalf("unexpected JPEG dimensions: %+v", item1)
	}
	if item1.OrigFilename != "receipt.JPG" {
		t.Fatalf("orig_filename not sanitized: %q", item1.OrigFilename)
	}
	assertAuditEvidence(t, s, "attachment.attach", item1.LinkID, "sha256:"+item1.SHA256)

	// Check stored blob & thumb permissions and that EXIF bytes were completely stripped.
	blobAbs := filepath.Join(filepath.Dir(s.path), "attachments", filepath.FromSlash(item1.RelPath))
	thumbAbs := filepath.Join(filepath.Dir(s.path), "attachments", filepath.FromSlash(item1.ThumbRelPath))
	blobBytes, err := os.ReadFile(blobAbs)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(blobBytes, []byte(gpsMarker)) {
		t.Fatal("GPS EXIF marker leaked into sanitized JPEG")
	}
	if runtime.GOOS != "windows" {
		if info, err := os.Stat(blobAbs); err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("blob perm = %v err=%v", info.Mode().Perm(), err)
		}
		if info, err := os.Stat(filepath.Dir(blobAbs)); err != nil || info.Mode().Perm() != 0700 {
			t.Fatalf("blob dir perm = %v err=%v", info.Mode().Perm(), err)
		}
		if info, err := os.Stat(thumbAbs); err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("thumb perm = %v err=%v", info.Mode().Perm(), err)
		}
	}

	// Verify thumbnail dimensions (max edge == 480, aspect preserved 960x640 -> 480x320).
	thumbData, err := s.GetAttachmentData(ctx, item1.LinkID, true)
	if err != nil {
		t.Fatalf("GetAttachmentData thumb: %v", err)
	}
	if thumbData.MimeType != "image/jpeg" || !thumbData.IsThumb || !thumbData.ExifStripped {
		t.Fatalf("unexpected thumb data: %+v", thumbData)
	}
	tCfg, err := jpeg.DecodeConfig(bytes.NewReader(thumbData.Bytes))
	if err != nil || tCfg.Width != 480 || tCfg.Height != 320 {
		t.Fatalf("thumb dims = %dx%d err=%v, want 480x320", tCfg.Width, tCfg.Height, err)
	}

	// 2. Deduplication: attaching identical image creates a second link reusing blob_id.
	item2, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "goal",
		EntityID:   "goal_test_1",
		Role:       "vision_cover",
		Data:       jpgRaw,
	})
	if err != nil {
		t.Fatalf("AttachFile dedupe: %v", err)
	}
	if item2.BlobID != item1.BlobID || item2.LinkID == item1.LinkID {
		t.Fatalf("expected deduplicated blob_id (%s == %s) and new link_id", item2.BlobID, item1.BlobID)
	}

	// 3. PNG with tEXt secret & alpha -> stripped + JPEG thumbnail.
	pngRaw := makeTestPNGWithText(t, 200, 600, "PNG_SECRET_COMMENT")
	pngItem, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry",
		EntityID:   "led_test_1",
		Role:       "invoice",
		SortOrder:  2,
		Data:       pngRaw,
	})
	if err != nil {
		t.Fatalf("AttachFile PNG: %v", err)
	}
	if !pngItem.ExifStripped || !pngItem.HasThumb || pngItem.MimeType != "image/png" {
		t.Fatalf("unexpected PNG metadata: %+v", pngItem)
	}
	pngData, err := s.GetAttachmentData(ctx, pngItem.LinkID, false)
	if err != nil || bytes.Contains(pngData.Bytes, []byte("PNG_SECRET_COMMENT")) {
		t.Fatalf("PNG secret leaked or read failed: err=%v", err)
	}
	pngThumb, err := s.GetAttachmentData(ctx, pngItem.LinkID, true)
	if err != nil {
		t.Fatalf("PNG thumb failed: %v", err)
	}
	ptCfg, err := jpeg.DecodeConfig(bytes.NewReader(pngThumb.Bytes))
	if err != nil || ptCfg.Width != 160 || ptCfg.Height != 480 {
		t.Fatalf("PNG thumb dims = %dx%d err=%v, want 160x480", ptCfg.Width, ptCfg.Height, err)
	}

	// 4. WebP with EXIF/XMP chunks -> chunks stripped, VP8X flags cleared, dims parsed (>256).
	webpRaw := makeTestWebPWithEXIF(300, 400, "WEBP_EXIF_SECRET", "WEBP_XMP_SECRET")
	webpItem, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "asset",
		EntityID:   "ast_1",
		Role:       "other",
		Data:       webpRaw,
	})
	if err != nil {
		t.Fatalf("AttachFile WebP: %v", err)
	}
	if !webpItem.ExifStripped || webpItem.HasThumb || webpItem.MimeType != "image/webp" {
		t.Fatalf("unexpected WebP item: %+v", webpItem)
	}
	if webpItem.Width == nil || *webpItem.Width != 300 || webpItem.Height == nil || *webpItem.Height != 400 {
		t.Fatalf("unexpected WebP dimensions: %+v", webpItem)
	}
	webpRead, err := s.GetAttachmentData(ctx, webpItem.LinkID, false)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(webpRead.Bytes, []byte("WEBP_EXIF_SECRET")) || bytes.Contains(webpRead.Bytes, []byte("WEBP_XMP_SECRET")) {
		t.Fatal("WebP EXIF/XMP metadata was not stripped")
	}
	if bytes.Contains(webpRead.Bytes, []byte("EXIF")) || bytes.Contains(webpRead.Bytes, []byte("XMP ")) {
		t.Fatal("WebP EXIF/XMP chunk tags remained")
	}
	// Check VP8X flags cleared (byte 20 is payload[0] after RIFF(12)+VP8X(4)+size(4)).
	if webpRead.Bytes[20]&0x0C != 0 {
		t.Fatalf("VP8X EXIF/XMP flags not cleared: 0x%02x", webpRead.Bytes[20])
	}

	// 5. PDF -> magic verified, exif_stripped=false, no thumbnail.
	pdfRaw := []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
	pdfItem, err := s.AttachFile(ctx, AttachFileInput{
		EntityType:   "reimbursement",
		EntityID:     "rc_1",
		Role:         "payment_proof",
		OrigFilename: "reimburse.pdf",
		Data:         pdfRaw,
	})
	if err != nil {
		t.Fatalf("AttachFile PDF: %v", err)
	}
	if pdfItem.ExifStripped || pdfItem.HasThumb || pdfItem.MimeType != "application/pdf" {
		t.Fatalf("unexpected PDF item: %+v", pdfItem)
	}
	if _, err := s.GetAttachmentData(ctx, pdfItem.LinkID, true); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("expected ErrAttachmentNotFound for PDF thumb, got %v", err)
	}

	// 6. ListAttachments ordering & soft remove.
	list, err := s.ListAttachments(ctx, "entry", "led_test_1")
	if err != nil || len(list) != 2 || list[0].LinkID != item1.LinkID || list[1].LinkID != pngItem.LinkID {
		t.Fatalf("ListAttachments = %+v err=%v", list, err)
	}
	removed, err := s.RemoveAttachmentLink(ctx, item1.LinkID)
	if err != nil || removed.RemovedAt == nil {
		t.Fatalf("RemoveAttachmentLink: %+v err=%v", removed, err)
	}
	assertAuditEvidence(t, s, "attachment.remove", item1.LinkID, "sha256:"+item1.SHA256)

	listAfter, err := s.ListAttachments(ctx, "entry", "led_test_1")
	if err != nil || len(listAfter) != 1 || listAfter[0].LinkID != pngItem.LinkID {
		t.Fatalf("ListAttachments after remove = %+v err=%v", listAfter, err)
	}
	if _, err := s.GetAttachmentData(ctx, item1.LinkID, false); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("expected removed link GetAttachmentData error, got %v", err)
	}
	if _, err := s.RemoveAttachmentLink(ctx, item1.LinkID); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("expected double remove error, got %v", err)
	}
}

func TestAttachmentsVaultNegativeAndSecurityGuards(t *testing.T) {
	ctx := context.Background()

	// :memory: store rejected cleanly.
	mem, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer mem.Close()
	if _, err := mem.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_1", Role: "receipt",
		Data: []byte("%PDF-1.4\n%%EOF\n"),
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf(":memory: AttachFile err = %v", err)
	}
	if _, err := mem.GetAttachmentData(ctx, "att_1", false); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf(":memory: GetAttachmentData err = %v", err)
	}

	s := testStore(t)
	// Invalid magic bytes / spoofed MIME / >20MiB / bad role/entity.
	if _, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_1", Role: "receipt",
		MimeType: "image/jpeg", Data: []byte("<svg onload=alert(1)>"),
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected SVG rejection, got %v", err)
	}
	if _, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_1", Role: "receipt",
		MimeType: "image/png", Data: makeTestJPEGWithEXIF(t, 16, 16, "x"),
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected MIME mismatch rejection, got %v", err)
	}
	tooBig := bytes.Repeat([]byte("A"), MaxAttachmentBytes+1)
	copy(tooBig, []byte("%PDF-1.7\n"))
	if _, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_1", Role: "receipt", Data: tooBig,
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected >20MiB rejection, got %v", err)
	}

	// Path traversal & symlink guards.
	root, err := s.attachmentsRoot()
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "../secret", "sha256/../../etc/passwd", "/etc/passwd", `sha256\ab\c.jpg`, "sha256/\x00/a.jpg"} {
		if _, err := resolveAttachmentPath(root, bad); !errors.Is(err, ErrAttachmentInvalid) {
			t.Fatalf("resolveAttachmentPath(%q) expected error, got %v", bad, err)
		}
	}
	if runtime.GOOS != "windows" {
		if err := os.MkdirAll(filepath.Join(root, "sha256"), 0700); err != nil {
			t.Fatal(err)
		}
		outside := filepath.Join(t.TempDir(), "escape.jpg")
		if err := os.WriteFile(outside, []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(root, "sha256", "escape.jpg")); err != nil {
			t.Fatal(err)
		}
		if _, err := resolveAttachmentPath(root, "sha256/escape.jpg"); !errors.Is(err, ErrAttachmentInvalid) {
			t.Fatalf("expected symlink rejection, got %v", err)
		}
	}
}

func TestEntityMemoUpsertGetSearchAndAudit(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Absent memo returns (nil, nil).
	got, err := s.GetEntityMemo(ctx, "entry", "led_none")
	if err != nil || got != nil {
		t.Fatalf("absent GetEntityMemo = %+v, err=%v", got, err)
	}

	warranty := "2028-11-30"
	created, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType:    "entry",
		EntityID:      "led_mac_1",
		Tags:          []string{"工作", "设备", "工作", "  "},
		OrderNo:       "JD-20261121-9988",
		WarrantyUntil: &warranty,
		Companion:     "Alice",
		Location:      "Shanghai",
		ExternalURL:   "https://example.com/order/9988",
		VisionStory:   "主力开发机",
		MemoMarkdown:  "- AppleCare+ 已激活\n- 含发票",
	})
	if err != nil {
		t.Fatalf("UpsertEntityMemo create: %v", err)
	}
	if !strings.HasPrefix(created.MemoID, "mem_") || len(created.Tags) != 2 {
		t.Fatalf("unexpected memo: %+v", created)
	}
	assertAuditEvidence(t, s, "entity_memo.upsert", created.MemoID)

	// Update keeps memo_id and updates fields.
	updated, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType:   "entry",
		EntityID:     "led_mac_1",
		Tags:         []string{"工作", "报销"},
		OrderNo:      "JD-20261121-9988",
		Companion:    "Bob",
		Location:     "Hangzhou",
		MemoMarkdown: "已归档凭证",
	})
	if err != nil {
		t.Fatalf("UpsertEntityMemo update: %v", err)
	}
	if updated.MemoID != created.MemoID || updated.Companion != "Bob" || updated.WarrantyUntil != nil {
		t.Fatalf("unexpected updated memo: %+v", updated)
	}

	// Goal memo + SearchEntityMemos.
	if _, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType:  "goal",
		EntityID:    "goal_kyoto",
		Tags:        []string{"旅行", "日本"},
		VisionStory: "京都红叶之旅",
	}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		q    string
		want int
	}{
		{"jd-20261121", 1},
		{"京都", 1},
		{"报销", 1},
		{"", 2},
		{"not_matched_xyz", 0},
	} {
		res, err := s.SearchEntityMemos(ctx, tc.q)
		if err != nil || len(res) != tc.want {
			t.Fatalf("SearchEntityMemos(%q) = %d items (%+v), err=%v, want %d", tc.q, len(res), res, err, tc.want)
		}
	}

	// Negative validations: invalid warranty date, javascript: URL, invalid entity type.
	badDate := "2028/11/30"
	if _, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType: "entry", EntityID: "led_1", WarrantyUntil: &badDate,
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected bad warranty_until error, got %v", err)
	}
	if _, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType: "entry", EntityID: "led_1", ExternalURL: "javascript:alert(1)",
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected javascript URL rejection, got %v", err)
	}
	if _, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType: "valuation", EntityID: "val_1",
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected valuation memo entity_type rejection, got %v", err)
	}
}

func TestListEntityAttachmentSummaries(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Invalid entityType rejected.
	if _, err := s.ListEntityAttachmentSummaries(ctx, "invalid_type"); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for invalid entityType, got %v", err)
	}

	// Empty store returns empty map.
	empty, err := s.ListEntityAttachmentSummaries(ctx, "entry")
	if err != nil || len(empty) != 0 {
		t.Fatalf("expected empty summary map, got %+v err=%v", empty, err)
	}

	pdfRaw := []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
	jpgRaw := makeTestJPEGWithEXIF(t, 320, 240, "SUMMARY_TEST")
	pngRaw := makeTestPNGWithText(t, 200, 200, "SUMMARY_PNG")
	webpRaw := makeTestWebPWithEXIF(120, 120, "E", "X")

	// Entry 1: PDF (sort 0) + JPEG (sort 1) + removed PNG.
	e1PDF, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_sum_1", Role: "invoice", SortOrder: 0, Data: pdfRaw,
	})
	if err != nil {
		t.Fatal(err)
	}
	e1JPG, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_sum_1", Role: "receipt", SortOrder: 1, Data: jpgRaw,
	})
	if err != nil {
		t.Fatal(err)
	}
	e1Removed, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_sum_1", Role: "other", SortOrder: 2, Data: pngRaw,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveAttachmentLink(ctx, e1Removed.LinkID); err != nil {
		t.Fatal(err)
	}

	// Entry 2: PDF-only -> HasImage == false, FirstThumbLinkID == "".
	e2PDF, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_sum_2", Role: "invoice", Data: pdfRaw,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Entry 3: WebP-only (no thumb_rel_path, image/* mime) -> HasImage == true, FirstThumbLinkID == e3WebP.LinkID.
	e3WebP, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_sum_3", Role: "other", Data: webpRaw,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Entry 4: single attachment removed -> excluded from summaries.
	e4Removed, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry", EntityID: "led_sum_4", Role: "receipt", Data: jpgRaw,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveAttachmentLink(ctx, e4Removed.LinkID); err != nil {
		t.Fatal(err)
	}

	entrySummaries, err := s.ListEntityAttachmentSummaries(ctx, "entry")
	if err != nil {
		t.Fatalf("ListEntityAttachmentSummaries(entry): %v", err)
	}
	if len(entrySummaries) != 3 {
		t.Fatalf("expected 3 active entry summaries, got %d: %+v", len(entrySummaries), entrySummaries)
	}
	if got := entrySummaries["led_sum_1"]; got.EntityID != "led_sum_1" || got.Count != 2 || got.FirstLinkID != e1PDF.LinkID || got.FirstThumbLinkID != e1JPG.LinkID || !got.HasImage {
		t.Fatalf("unexpected led_sum_1 summary: %+v", got)
	}
	if got := entrySummaries["led_sum_2"]; got.EntityID != "led_sum_2" || got.Count != 1 || got.FirstLinkID != e2PDF.LinkID || got.FirstThumbLinkID != "" || got.HasImage {
		t.Fatalf("unexpected led_sum_2 summary: %+v", got)
	}
	if got := entrySummaries["led_sum_3"]; got.EntityID != "led_sum_3" || got.Count != 1 || got.FirstLinkID != e3WebP.LinkID || got.FirstThumbLinkID != e3WebP.LinkID || !got.HasImage {
		t.Fatalf("unexpected led_sum_3 summary: %+v", got)
	}
	if _, ok := entrySummaries["led_sum_4"]; ok {
		t.Fatalf("expected fully removed led_sum_4 to be absent")
	}

	// Goal: vision_cover beats vision_gallery even with higher sort_order.
	_, err = s.AttachFile(ctx, AttachFileInput{
		EntityType: "goal", EntityID: "goal_sum_1", Role: "vision_gallery", SortOrder: 0, Data: pngRaw,
	})
	if err != nil {
		t.Fatal(err)
	}
	cover, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "goal", EntityID: "goal_sum_1", Role: "vision_cover", SortOrder: 99, Data: jpgRaw,
	})
	if err != nil {
		t.Fatal(err)
	}
	goalSummaries, err := s.ListEntityAttachmentSummaries(ctx, "goal")
	if err != nil {
		t.Fatalf("ListEntityAttachmentSummaries(goal): %v", err)
	}
	if got := goalSummaries["goal_sum_1"]; got.Count != 2 || got.FirstLinkID != cover.LinkID || got.FirstThumbLinkID != cover.LinkID || !got.HasImage {
		t.Fatalf("expected goal vision_cover preference, got %+v (cover=%s)", got, cover.LinkID)
	}
}

func TestUpsertEntityMemoEmitsChangelogWithoutBlobBytes(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	created, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType:   "entry",
		EntityID:     "led_memo_chg_1",
		Tags:         []string{"出差", "餐饮"},
		Location:     "Beijing",
		MemoMarkdown: "Initial note",
	})
	if err != nil {
		t.Fatalf("create memo: %v", err)
	}
	updated, err := s.UpsertEntityMemo(ctx, EntityMemoInput{
		EntityType:   "entry",
		EntityID:     "led_memo_chg_1",
		Tags:         []string{"出差", "餐饮", "报销"},
		Location:     "Shanghai",
		MemoMarkdown: "Updated note",
	})
	if err != nil {
		t.Fatalf("update memo: %v", err)
	}

	rows, err := s.db.Query(`
		SELECT op, revision, audit_id, payload_json
		FROM changelog
		WHERE entity_type = 'entity_memo' AND entity_id = ?
		ORDER BY seq ASC`, created.MemoID)
	if err != nil {
		t.Fatalf("query memo changelog: %v", err)
	}
	defer rows.Close()

	type row struct {
		op, auditID, payload string
		rev                  int
	}
	var got []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.op, &r.rev, &r.auditID, &r.payload); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(r.payload, "attachment_blob") {
			t.Fatalf("entity_memo changelog must not contain blob data: %s", r.payload)
		}
		got = append(got, r)
	}
	if len(got) != 2 || got[0].op != "create" || got[0].rev != 1 || got[0].auditID != created.AuditID ||
		got[1].op != "update" || got[1].rev != 2 || got[1].auditID != updated.AuditID {
		t.Fatalf("unexpected memo changelog rows: %+v", got)
	}
}
