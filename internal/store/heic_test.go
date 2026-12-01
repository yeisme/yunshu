package store

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func makeTestFTYPBox(boxSize uint32, major string, compat ...string) []byte {
	var buf bytes.Buffer
	var sz [4]byte
	binary.BigEndian.PutUint32(sz[:], boxSize)
	buf.Write(sz[:])
	buf.WriteString("ftyp")
	buf.WriteString(major)
	buf.Write([]byte{0, 0, 0, 0}) // minor_version
	for _, c := range compat {
		buf.WriteString(c)
	}
	return buf.Bytes()
}

func makeSyntheticHEICViaSips(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: uint8((x * 5) % 256),
				G: uint8((y * 9) % 256),
				B: 160,
				A: 255,
			})
		}
	}
	dir := t.TempDir()
	pngPath := filepath.Join(dir, "source.png")
	heicPath := filepath.Join(dir, "source.heic")

	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pngPath, pngBuf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("/usr/bin/sips", "-s", "format", "heic", pngPath, "--out", heicPath)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("sips png->heic failed: %v (%s)", err, string(out))
	}
	raw, err := os.ReadFile(heicPath)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestIsHEIFBytes(t *testing.T) {
	for _, brand := range []string{"heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis"} {
		if !isHEIFBytes(makeTestFTYPBox(20, brand)) {
			t.Fatalf("expected brand %q as major brand to be detected as HEIF", brand)
		}
		if !isHEIFBytes(makeTestFTYPBox(24, "isom", "iso2", brand)) {
			t.Fatalf("expected brand %q as compatible brand to be detected as HEIF", brand)
		}
	}

	// Compatible brand beyond declared boxSize must be ignored.
	bounded := makeTestFTYPBox(20, "isom", "iso2", "heic")
	if isHEIFBytes(bounded) {
		t.Fatal("expected compatible brand past ftyp boxSize to be ignored")
	}

	// Non-HEIF and malformed inputs.
	for _, bad := range [][]byte{
		nil,
		[]byte("ftypheic"),
		makeTestFTYPBox(8, "heic"),
		makeTestFTYPBox(20, "isom", "mp42"),
		[]byte("\x00\x00\x00\x14moovheic\x00\x00\x00\x00heic"),
	} {
		if isHEIFBytes(bad) {
			t.Fatalf("expected %q not to be detected as HEIF", bad)
		}
	}
}

func TestHEICAttachmentTranscodeAndNegativeCases(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Negative 1: declaredMime mismatch rejected BEFORE transcoding.
	corruptHEIC := makeTestFTYPBox(24, "heic", "mif1", "heic")
	corruptHEIC = append(corruptHEIC, []byte("corrupted-payload-bytes")...)
	if _, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry",
		EntityID:   "led_heic_neg_1",
		Role:       "receipt",
		MimeType:   "application/pdf",
		Data:       corruptHEIC,
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for mismatched declaredMime, got %v", err)
	}

	// Negative 2: corrupted ftypheic bytes fail cleanly with ErrAttachmentInvalid.
	if _, err := s.AttachFile(ctx, AttachFileInput{
		EntityType: "entry",
		EntityID:   "led_heic_neg_2",
		Role:       "receipt",
		MimeType:   "image/heic",
		Data:       corruptHEIC,
	}); !errors.Is(err, ErrAttachmentInvalid) {
		t.Fatalf("expected ErrAttachmentInvalid for corrupted ftypheic bytes, got %v", err)
	}

	if runtime.GOOS != "darwin" {
		t.Skip("real HEIC transcoding via /usr/bin/sips is darwin-only")
	}

	heicRaw := makeSyntheticHEICViaSips(t, 960, 640)
	if !isHEIFBytes(heicRaw) {
		t.Fatalf("expected sips-generated HEIC to match isHEIFBytes")
	}

	item, err := s.AttachFile(ctx, AttachFileInput{
		EntityType:   "entry",
		EntityID:     "led_heic_1",
		Role:         "receipt",
		OrigFilename: "IMG_1234.HEIC",
		MimeType:     "image/heic",
		Data:         heicRaw,
	})
	if err != nil {
		t.Fatalf("AttachFile HEIC: %v", err)
	}
	if item.MimeType != "image/jpeg" || item.Ext != "jpg" || !item.ExifStripped || !item.HasThumb {
		t.Fatalf("unexpected HEIC->JPEG attachment metadata: %+v", item)
	}
	if item.Width == nil || *item.Width != 960 || item.Height == nil || *item.Height != 640 {
		t.Fatalf("unexpected HEIC->JPEG dimensions: %+v", item)
	}

	// Stored blob is valid EXIF-stripped JPEG.
	blobData, err := s.GetAttachmentData(ctx, item.LinkID, false)
	if err != nil {
		t.Fatalf("GetAttachmentData blob: %v", err)
	}
	if blobData.MimeType != "image/jpeg" || !blobData.ExifStripped {
		t.Fatalf("unexpected stored blob metadata: %+v", blobData)
	}
	if len(blobData.Bytes) < 3 || blobData.Bytes[0] != 0xFF || blobData.Bytes[1] != 0xD8 || blobData.Bytes[2] != 0xFF {
		t.Fatalf("stored HEIC blob is not JPEG SOI")
	}
	if bytes.Contains(blobData.Bytes, []byte("Exif\x00\x00")) {
		t.Fatalf("stored JPEG unexpectedly retained Exif header")
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(blobData.Bytes))
	if err != nil || cfg.Width != 960 || cfg.Height != 640 {
		t.Fatalf("stored JPEG DecodeConfig = %dx%d err=%v", cfg.Width, cfg.Height, err)
	}

	// ReadAttachmentThumb (GetAttachmentData thumb=true) returns 480x320 JPEG.
	thumbData, err := s.GetAttachmentData(ctx, item.LinkID, true)
	if err != nil {
		t.Fatalf("GetAttachmentData thumb: %v", err)
	}
	if !thumbData.IsThumb || thumbData.MimeType != "image/jpeg" || !thumbData.ExifStripped {
		t.Fatalf("unexpected thumb metadata: %+v", thumbData)
	}
	tCfg, err := jpeg.DecodeConfig(bytes.NewReader(thumbData.Bytes))
	if err != nil || tCfg.Width != 480 || tCfg.Height != 320 {
		t.Fatalf("thumb dims = %dx%d err=%v, want 480x320", tCfg.Width, tCfg.Height, err)
	}

	// Auto-detect with empty declaredMime and image/jpeg declaredMime also work.
	for _, mime := range []string{"", "image/jpeg"} {
		dup, err := s.AttachFile(ctx, AttachFileInput{
			EntityType: "goal",
			EntityID:   "goal_heic_1",
			Role:       "vision_cover",
			MimeType:   mime,
			Data:       heicRaw,
		})
		if err != nil {
			t.Fatalf("AttachFile HEIC with declaredMime=%q: %v", mime, err)
		}
		if dup.MimeType != "image/jpeg" || dup.Ext != "jpg" || dup.BlobID != item.BlobID {
			t.Fatalf("expected deduplicated JPEG blob for declaredMime=%q: %+v", mime, dup)
		}
	}

	// VerifyArchiveBundle passes with HEIC->JPEG blob + thumbnail.
	manifest, err := s.ExportArchiveBundle(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	rep, err := VerifyArchiveBundle(ctx, manifest.Path)
	if err != nil {
		t.Fatalf("VerifyArchiveBundle: %v", err)
	}
	if !rep.OK || !rep.AuditChainValid || rep.AttachmentCount != 2 {
		t.Fatalf("unexpected VerifyArchiveBundle report: %+v", rep)
	}
}
