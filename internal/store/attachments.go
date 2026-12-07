package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"yunshu/internal/model"
)

const (
	// MaxAttachmentBytes enforces the 20 MiB cap matching schema_v12.sql.
	MaxAttachmentBytes = 20 << 20 // 20971520 bytes
	maxImagePixels     = 64_000_000
	maxThumbEdge       = 480
	maxSearchMemoRows  = 200
)

var (
	ErrAttachmentInvalid  = errors.New("YUNSHU_INVALID_ARGUMENT")
	ErrAttachmentNotFound = errors.New("YUNSHU_NOT_FOUND")
)

// AuditActor captures optional actor/entrypoint attribution for vault audit rows.
type AuditActor struct {
	ActorID    string
	ActorType  string
	Entrypoint string
	TraceID    string
}

func normalizeVaultActor(actor AuditActor) AuditActor {
	if strings.TrimSpace(actor.ActorID) == "" {
		actor.ActorID = "local-user"
	}
	switch actor.ActorType {
	case "user", "agent", "scheduler", "system", "rule":
	default:
		actor.ActorType = "user"
	}
	switch actor.Entrypoint {
	case "native", "webview", "cli", "mcp", "import", "scheduler", "ui":
	default:
		actor.Entrypoint = "webview"
	}
	if strings.TrimSpace(actor.TraceID) == "" {
		actor.TraceID = "trace_" + model.NewRequestID()
	}
	return actor
}

// AttachFileInput describes a file payload to sanitize, deduplicate, and link to an entity.
type AttachFileInput struct {
	EntityType   string     `json:"entity_type"`
	EntityID     string     `json:"entity_id"`
	Role         string     `json:"role"`
	Caption      string     `json:"caption,omitempty"`
	SortOrder    int        `json:"sort_order,omitempty"`
	OrigFilename string     `json:"orig_filename,omitempty"`
	MimeType     string     `json:"mime_type,omitempty"`
	Data         []byte     `json:"-"`
	Actor        AuditActor `json:"-"`
}

// AttachmentItem represents an active (or newly removed) attachment link joined with its blob metadata.
type AttachmentItem struct {
	LinkID         string  `json:"link_id"`
	BlobID         string  `json:"blob_id"`
	EntityType     string  `json:"entity_type"`
	EntityID       string  `json:"entity_id"`
	Role           string  `json:"role"`
	Caption        string  `json:"caption"`
	SortOrder      int     `json:"sort_order"`
	CreatedAt      string  `json:"created_at"`
	RemovedAt      *string `json:"removed_at,omitempty"`
	SourceURL      string  `json:"source_url,omitempty"`
	StorageMode    string  `json:"storage_mode"`
	RemoteProvider string  `json:"remote_provider,omitempty"`
	SHA256         string  `json:"sha256"`
	MimeType       string  `json:"mime_type"`
	Ext            string  `json:"ext"`
	ByteSize       int64   `json:"byte_size"`
	Width          *int    `json:"width"`
	Height         *int    `json:"height"`
	OrigFilename   string  `json:"orig_filename"`
	ExifStripped   bool    `json:"exif_stripped"`
	HasThumb       bool    `json:"has_thumb"`
	AuditID        string  `json:"audit_id,omitempty"`
	RelPath        string  `json:"-"`
	ThumbRelPath   string  `json:"-"`
}

// AttachmentData holds the verified raw bytes and metadata read from the content-addressed vault.
type AttachmentData struct {
	LinkID       string `json:"link_id"`
	BlobID       string `json:"blob_id"`
	MimeType     string `json:"mime_type"`
	OrigFilename string `json:"orig_filename"`
	SHA256       string `json:"sha256"`
	ByteSize     int64  `json:"byte_size"`
	ExifStripped bool   `json:"exif_stripped"`
	IsThumb      bool   `json:"is_thumb"`
	Bytes        []byte `json:"-"`
}

// EntityAttachmentSummary summarizes active attachments for one entity in a single grouped query.
type EntityAttachmentSummary struct {
	EntityID         string `json:"entity_id"`
	Count            int    `json:"count"`
	FirstLinkID      string `json:"first_link_id,omitempty"`
	FirstThumbLinkID string `json:"first_thumb_link_id,omitempty"`
	HasImage         bool   `json:"has_image"`
}

// EntityMemoInput carries fields for UpsertEntityMemo.
type EntityMemoInput struct {
	EntityType    string     `json:"entity_type"`
	EntityID      string     `json:"entity_id"`
	Tags          []string   `json:"tags"`
	OrderNo       string     `json:"order_no"`
	WarrantyUntil *string    `json:"warranty_until"`
	Companion     string     `json:"companion"`
	Location      string     `json:"location"`
	ExternalURL   string     `json:"external_url"`
	VisionStory   string     `json:"vision_story"`
	MemoMarkdown  string     `json:"memo_markdown"`
	Actor         AuditActor `json:"-"`
}

// EntityMemo represents a persisted entity_memo row.
type EntityMemo struct {
	MemoID        string   `json:"memo_id"`
	EntityType    string   `json:"entity_type"`
	EntityID      string   `json:"entity_id"`
	Tags          []string `json:"tags"`
	OrderNo       string   `json:"order_no"`
	WarrantyUntil *string  `json:"warranty_until"`
	Companion     string   `json:"companion"`
	Location      string   `json:"location"`
	ExternalURL   string   `json:"external_url"`
	VisionStory   string   `json:"vision_story"`
	MemoMarkdown  string   `json:"memo_markdown"`
	UpdatedAt     string   `json:"updated_at"`
	AuditID       string   `json:"audit_id,omitempty"`
}

func isValidAttachmentEntityType(entityType string) bool {
	switch entityType {
	case "entry", "reimbursement", "goal", "asset", "liability", "valuation", "account":
		return true
	default:
		return false
	}
}

func isValidMemoEntityType(entityType string) bool {
	switch entityType {
	case "entry", "reimbursement", "goal", "asset", "liability", "account":
		return true
	default:
		return false
	}
}

func isValidAttachmentRole(role string) bool {
	switch role {
	case "receipt", "invoice", "payment_proof", "vision_cover", "vision_gallery", "statement", "contract", "other":
		return true
	default:
		return false
	}
}

func (s *Store) attachmentsRoot() (string, error) {
	if s == nil {
		return "", fmt.Errorf("%w: store is not initialized", ErrAttachmentInvalid)
	}
	p := strings.TrimSpace(s.path)
	if p == "" || p == ":memory:" {
		return "", fmt.Errorf("%w: attachment vault requires a file-backed database (not :memory:)", ErrAttachmentInvalid)
	}
	absDB, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	return filepath.Join(filepath.Dir(absDB), "attachments"), nil
}

// resolveAttachmentPath enforces strict confinement inside attachmentsRoot and rejects symlinks.
func resolveAttachmentPath(root, relPath string) (string, error) {
	trimmed := strings.TrimSpace(relPath)
	if trimmed == "" || strings.ContainsRune(trimmed, 0) || strings.ContainsRune(trimmed, '\\') || strings.HasPrefix(trimmed, "/") {
		return "", fmt.Errorf("%w: invalid attachment relative path", ErrAttachmentInvalid)
	}
	if filepath.IsAbs(trimmed) {
		return "", fmt.Errorf("%w: attachment path must be relative", ErrAttachmentInvalid)
	}
	segments := strings.Split(trimmed, "/")
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." {
			return "", fmt.Errorf("%w: attachment path traversal rejected", ErrAttachmentInvalid)
		}
	}
	cleanRoot := filepath.Clean(root)
	joined := filepath.Clean(filepath.Join(cleanRoot, filepath.FromSlash(trimmed)))
	rel, err := filepath.Rel(cleanRoot, joined)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("%w: attachment path escapes vault root", ErrAttachmentInvalid)
	}
	// Verify no existing path component inside attachmentsRoot is a symlink.
	cur := cleanRoot
	if info, err := os.Lstat(cur); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%w: attachment vault root cannot be a symlink", ErrAttachmentInvalid)
	}
	for _, seg := range segments {
		cur = filepath.Join(cur, seg)
		if info, err := os.Lstat(cur); err == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return "", fmt.Errorf("%w: symlinks are forbidden inside attachment vault", ErrAttachmentInvalid)
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
	}
	return joined, nil
}

type sanitizedBlob struct {
	Bytes        []byte
	ThumbBytes   []byte
	SHA256       string
	MimeType     string
	Ext          string
	Width        *int
	Height       *int
	ExifStripped bool
}

func normalizeDeclaredMime(raw string) string {
	base, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(raw)), ";")
	base = strings.TrimSpace(base)
	if base == "image/jpg" {
		return "image/jpeg"
	}
	return base
}

func isHEIFBrand(brand string) bool {
	switch brand {
	case "heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis":
		return true
	default:
		return false
	}
}

func isHEIFBytes(raw []byte) bool {
	if len(raw) < 12 || string(raw[4:8]) != "ftyp" {
		return false
	}
	boxSize := binary.BigEndian.Uint32(raw[0:4])
	if boxSize < 12 {
		return false
	}
	if isHEIFBrand(string(raw[8:12])) {
		return true
	}
	limit := min(len(raw), 128)
	if uint64(boxSize) < uint64(limit) {
		limit = int(boxSize)
	}
	for off := 16; off+4 <= limit; off += 4 {
		if isHEIFBrand(string(raw[off : off+4])) {
			return true
		}
	}
	return false
}

func sanitizeJPEGBytes(raw []byte) (sanitizedBlob, error) {
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return sanitizedBlob{}, fmt.Errorf("%w: invalid JPEG image: %v", ErrAttachmentInvalid, err)
	}
	if err := validateImageDimensions(cfg.Width, cfg.Height); err != nil {
		return sanitizedBlob{}, err
	}
	img, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		return sanitizedBlob{}, fmt.Errorf("%w: decode JPEG: %v", ErrAttachmentInvalid, err)
	}
	var cleanBuf bytes.Buffer
	if err := jpeg.Encode(&cleanBuf, img, &jpeg.Options{Quality: 90}); err != nil {
		return sanitizedBlob{}, fmt.Errorf("re-encode JPEG: %w", err)
	}
	thumb, err := buildJPEGThumbnail(img, maxThumbEdge)
	if err != nil {
		return sanitizedBlob{}, fmt.Errorf("build JPEG thumbnail: %w", err)
	}
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	return sanitizedBlob{
		Bytes:        cleanBuf.Bytes(),
		ThumbBytes:   thumb,
		MimeType:     "image/jpeg",
		Ext:          "jpg",
		Width:        &w,
		Height:       &h,
		ExifStripped: true,
	}, nil
}

func sanitizeAttachmentBytes(raw []byte, declaredMime string) (sanitizedBlob, error) {
	if len(raw) == 0 {
		return sanitizedBlob{}, fmt.Errorf("%w: attachment payload is empty", ErrAttachmentInvalid)
	}
	if len(raw) > MaxAttachmentBytes {
		return sanitizedBlob{}, fmt.Errorf("%w: attachment exceeds 20 MiB limit (%d bytes)", ErrAttachmentInvalid, len(raw))
	}

	var out sanitizedBlob
	mimeChecked := false
	switch {
	case len(raw) >= 3 && raw[0] == 0xFF && raw[1] == 0xD8 && raw[2] == 0xFF:
		var err error
		out, err = sanitizeJPEGBytes(raw)
		if err != nil {
			return sanitizedBlob{}, err
		}

	case isHEIFBytes(raw):
		mime := normalizeDeclaredMime(declaredMime)
		switch mime {
		case "", "image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/jpeg":
		default:
			return sanitizedBlob{}, fmt.Errorf("%w: mime_type %q does not match detected HEIF/HEIC image", ErrAttachmentInvalid, mime)
		}
		mimeChecked = true
		jpegRaw, err := transcodeHEICToJPEG(raw)
		if err != nil {
			return sanitizedBlob{}, err
		}
		out, err = sanitizeJPEGBytes(jpegRaw)
		if err != nil {
			return sanitizedBlob{}, err
		}

	case bytes.HasPrefix(raw, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		cfg, err := png.DecodeConfig(bytes.NewReader(raw))
		if err != nil {
			return sanitizedBlob{}, fmt.Errorf("%w: invalid PNG image: %v", ErrAttachmentInvalid, err)
		}
		if err := validateImageDimensions(cfg.Width, cfg.Height); err != nil {
			return sanitizedBlob{}, err
		}
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			return sanitizedBlob{}, fmt.Errorf("%w: decode PNG: %v", ErrAttachmentInvalid, err)
		}
		var cleanBuf bytes.Buffer
		if err := png.Encode(&cleanBuf, img); err != nil {
			return sanitizedBlob{}, fmt.Errorf("re-encode PNG: %w", err)
		}
		thumb, err := buildJPEGThumbnail(img, maxThumbEdge)
		if err != nil {
			return sanitizedBlob{}, fmt.Errorf("build PNG thumbnail: %w", err)
		}
		w, h := img.Bounds().Dx(), img.Bounds().Dy()
		out = sanitizedBlob{
			Bytes:        cleanBuf.Bytes(),
			ThumbBytes:   thumb,
			MimeType:     "image/png",
			Ext:          "png",
			Width:        &w,
			Height:       &h,
			ExifStripped: true,
		}

	case len(raw) >= 12 && string(raw[0:4]) == "RIFF" && string(raw[8:12]) == "WEBP":
		clean, w, h, err := sanitizeWebP(raw)
		if err != nil {
			return sanitizedBlob{}, err
		}
		out = sanitizedBlob{
			Bytes:        clean,
			MimeType:     "image/webp",
			Ext:          "webp",
			Width:        w,
			Height:       h,
			ExifStripped: true,
		}

	case bytes.HasPrefix(raw, []byte("%PDF-")) && len(raw) >= 8:
		out = sanitizedBlob{
			Bytes:        append([]byte(nil), raw...),
			MimeType:     "application/pdf",
			Ext:          "pdf",
			ExifStripped: false,
		}

	default:
		return sanitizedBlob{}, fmt.Errorf("%w: unsupported file format (allowed: JPEG, PNG, WebP, HEIC, PDF)", ErrAttachmentInvalid)
	}

	if !mimeChecked {
		if mime := normalizeDeclaredMime(declaredMime); mime != "" && mime != out.MimeType {
			return sanitizedBlob{}, fmt.Errorf("%w: mime_type %q does not match detected %q", ErrAttachmentInvalid, mime, out.MimeType)
		}
	}
	if len(out.Bytes) == 0 || len(out.Bytes) > MaxAttachmentBytes {
		return sanitizedBlob{}, fmt.Errorf("%w: sanitized attachment exceeds 20 MiB limit (%d bytes)", ErrAttachmentInvalid, len(out.Bytes))
	}
	sum := sha256.Sum256(out.Bytes)
	out.SHA256 = hex.EncodeToString(sum[:])
	return out, nil
}

func validateImageDimensions(w, h int) error {
	if w <= 0 || h <= 0 {
		return fmt.Errorf("%w: invalid image dimensions %dx%d", ErrAttachmentInvalid, w, h)
	}
	if int64(w)*int64(h) > maxImagePixels {
		return fmt.Errorf("%w: image dimensions %dx%d exceed maximum pixel limit", ErrAttachmentInvalid, w, h)
	}
	return nil
}

// buildJPEGThumbnail scales src so its longest edge is <= maxEdge and encodes it as JPEG.
// Alpha is composited onto an opaque white background before JPEG encoding.
func buildJPEGThumbnail(src image.Image, maxEdge int) ([]byte, error) {
	b := src.Bounds()
	srcW, srcH := b.Dx(), b.Dy()
	if srcW <= 0 || srcH <= 0 {
		return nil, fmt.Errorf("%w: empty image bounds", ErrAttachmentInvalid)
	}
	dstW, dstH := srcW, srcH
	if srcW > maxEdge || srcH > maxEdge {
		if srcW >= srcH {
			dstW = maxEdge
			dstH = max(1, (srcH*maxEdge+srcW/2)/srcW)
		} else {
			dstH = maxEdge
			dstW = max(1, (srcW*maxEdge+srcH/2)/srcH)
		}
	}

	// Flatten src onto white RGBA at source bounds first so transparent PNGs
	// never get black fringes during bilinear interpolation.
	flat := image.NewRGBA(image.Rect(0, 0, srcW, srcH))
	draw.Draw(flat, flat.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), src, b.Min, draw.Over)

	var scaled *image.RGBA
	if dstW == srcW && dstH == srcH {
		scaled = flat
	} else {
		scaled = resizeBilinearRGBA(flat, dstW, dstH)
	}

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, scaled, &jpeg.Options{Quality: 82}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func resizeBilinearRGBA(src *image.RGBA, dstW, dstH int) *image.RGBA {
	srcW, srcH := src.Bounds().Dx(), src.Bounds().Dy()
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	if dstW == 1 && dstH == 1 {
		off := src.PixOffset(0, 0)
		copy(dst.Pix[:4], src.Pix[off:off+4])
		return dst
	}
	for y := 0; y < dstH; y++ {
		sy := (y * (srcH - 1))
		y0 := 0
		y1 := 0
		fyNum := 0
		fyDen := max(1, dstH-1)
		if dstH > 1 && srcH > 1 {
			y0 = sy / fyDen
			fyNum = sy % fyDen
			y1 = min(srcH-1, y0+1)
		}
		for x := 0; x < dstW; x++ {
			sx := x * (srcW - 1)
			x0 := 0
			x1 := 0
			fxNum := 0
			fxDen := max(1, dstW-1)
			if dstW > 1 && srcW > 1 {
				x0 = sx / fxDen
				fxNum = sx % fxDen
				x1 = min(srcW-1, x0+1)
			}
			o00 := src.PixOffset(x0, y0)
			o10 := src.PixOffset(x1, y0)
			o01 := src.PixOffset(x0, y1)
			o11 := src.PixOffset(x1, y1)
			doff := dst.PixOffset(x, y)
			w00 := int64(fxDen-fxNum) * int64(fyDen-fyNum)
			w10 := int64(fxNum) * int64(fyDen-fyNum)
			w01 := int64(fxDen-fxNum) * int64(fyNum)
			w11 := int64(fxNum) * int64(fyNum)
			denom := int64(fxDen) * int64(fyDen)
			for c := 0; c < 3; c++ {
				val := int64(src.Pix[o00+c])*w00 +
					int64(src.Pix[o10+c])*w10 +
					int64(src.Pix[o01+c])*w01 +
					int64(src.Pix[o11+c])*w11
				dst.Pix[doff+c] = uint8((val + denom/2) / denom)
			}
			dst.Pix[doff+3] = 255
		}
	}
	return dst
}

// sanitizeWebP validates a RIFF WEBP container, strips EXIF and XMP chunks,
// clears the corresponding VP8X metadata flags, and rebuilds the RIFF length.
func sanitizeWebP(raw []byte) ([]byte, *int, *int, error) {
	if len(raw) < 12 || string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return nil, nil, nil, fmt.Errorf("%w: invalid WebP header", ErrAttachmentInvalid)
	}
	riffSize := binary.LittleEndian.Uint32(raw[4:8])
	totalEnd := int(riffSize) + 8
	if riffSize < 4 || totalEnd > len(raw) {
		return nil, nil, nil, fmt.Errorf("%w: truncated WebP RIFF container", ErrAttachmentInvalid)
	}

	var kept bytes.Buffer
	var width, height *int
	hasImageChunk := false
	pos := 12
	for pos < totalEnd {
		if pos+8 > totalEnd {
			return nil, nil, nil, fmt.Errorf("%w: truncated WebP chunk header", ErrAttachmentInvalid)
		}
		fourCC := string(raw[pos : pos+4])
		chunkSize := int(binary.LittleEndian.Uint32(raw[pos+4 : pos+8]))
		payloadStart := pos + 8
		payloadEnd := payloadStart + chunkSize
		paddedEnd := payloadEnd + (chunkSize & 1)
		if payloadEnd > totalEnd || paddedEnd > totalEnd {
			return nil, nil, nil, fmt.Errorf("%w: WebP chunk %q out of bounds", ErrAttachmentInvalid, fourCC)
		}
		pos = paddedEnd

		if fourCC == "EXIF" || fourCC == "XMP " {
			continue
		}
		payload := raw[payloadStart:payloadEnd]
		switch fourCC {
		case "VP8X":
			if len(payload) >= 10 {
				pCopy := append([]byte(nil), payload...)
				pCopy[0] &^= 0x0C // clear EXIF (0x08) and XMP (0x04) bits
				payload = pCopy
				w := 1 + (int(pCopy[4]) | (int(pCopy[5]) << 8) | (int(pCopy[6]) << 16))
				h := 1 + (int(pCopy[7]) | (int(pCopy[8]) << 8) | (int(pCopy[9]) << 16))
				if err := validateImageDimensions(w, h); err != nil {
					return nil, nil, nil, err
				}
				width, height = &w, &h
			}
		case "VP8 ", "VP8L":
			hasImageChunk = true
			if width == nil && height == nil {
				w, h := parseWebPDimensions(fourCC, payload)
				if w > 0 && h > 0 {
					width, height = &w, &h
				}
			}
		case "ANMF":
			hasImageChunk = true
		}

		kept.WriteString(fourCC)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
		kept.Write(sz[:])
		kept.Write(payload)
		if len(payload)&1 == 1 {
			kept.WriteByte(0)
		}
	}
	if !hasImageChunk {
		return nil, nil, nil, fmt.Errorf("%w: WebP container contains no image chunk", ErrAttachmentInvalid)
	}

	var out bytes.Buffer
	out.Grow(12 + kept.Len())
	out.WriteString("RIFF")
	var newRiffSize [4]byte
	binary.LittleEndian.PutUint32(newRiffSize[:], uint32(4+kept.Len()))
	out.Write(newRiffSize[:])
	out.WriteString("WEBP")
	out.Write(kept.Bytes())
	return out.Bytes(), width, height, nil
}

func parseWebPDimensions(fourCC string, payload []byte) (int, int) {
	switch fourCC {
	case "VP8 ":
		// Key frame starts with 3-byte frame tag + 0x9D 0x01 0x2A + uint16 w + uint16 h.
		if len(payload) >= 10 && payload[3] == 0x9d && payload[4] == 0x01 && payload[5] == 0x2a {
			w := int(binary.LittleEndian.Uint16(payload[6:8]) & 0x3fff)
			h := int(binary.LittleEndian.Uint16(payload[8:10]) & 0x3fff)
			return w, h
		}
	case "VP8L":
		if len(payload) >= 5 && payload[0] == 0x2f {
			bits := binary.LittleEndian.Uint32(payload[1:5])
			w := int(bits&0x3fff) + 1
			h := int((bits>>14)&0x3fff) + 1
			return w, h
		}
	}
	return 0, 0
}

func sanitizeOrigFilename(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	// Replace Windows separators before filepath.Base so POSIX cleans Windows paths too.
	trimmed = strings.ReplaceAll(trimmed, "\\", "/")
	base := filepath.Base(trimmed)
	if base == "." || base == ".." || base == "/" {
		return ""
	}
	var b strings.Builder
	for _, r := range base {
		if r == 0 || unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
		if b.Len() >= 255 {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

func writePrivateVaultFile(root, relPath string, data []byte) error {
	target, err := resolveAttachmentPath(root, relPath)
	if err != nil {
		return err
	}
	if err := ensureBackupDir(filepath.Dir(target)); err != nil {
		return err
	}
	if info, err := os.Lstat(target); err == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%w: vault target exists and is not a regular file", ErrAttachmentInvalid)
		}
		if info.Size() == int64(len(data)) {
			// Verify content digest before trusting an existing file of the same length.
			if existing, readErr := os.ReadFile(target); readErr == nil && sha256.Sum256(existing) == sha256.Sum256(data) {
				return os.Chmod(target, 0600)
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}

	dir := filepath.Dir(target)
	tmp, err := os.CreateTemp(dir, ".tmp-blob-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return err
	}
	tmpPath = ""
	return syncDir(dir)
}

func readPrivateVaultFile(root, relPath string) ([]byte, error) {
	target, err := resolveAttachmentPath(root, relPath)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(target)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: vault file is not regular", ErrAttachmentInvalid)
	}
	f, err := os.Open(target)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxAttachmentBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxAttachmentBytes {
		return nil, fmt.Errorf("%w: vault file exceeds 20 MiB limit", ErrAttachmentInvalid)
	}
	return data, nil
}

// canonicalAuditHash mirrors app.HashSnapshot / app.ComputeEventHash so vault audit
// rows participate identically in the SHA-256 hash chain.
func canonicalAuditHash(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

type canonicalAuditPayload struct {
	AuditID          string   `json:"audit_id"`
	PrevEventHash    string   `json:"prev_event_hash"`
	TraceID          string   `json:"trace_id"`
	ActorID          string   `json:"actor_id"`
	ActorType        string   `json:"actor_type"`
	Entrypoint       string   `json:"entrypoint"`
	Action           string   `json:"action"`
	PermissionUsed   string   `json:"permission_used"`
	ResourceRefs     []string `json:"resource_refs"`
	EvidenceRefs     []string `json:"evidence_refs"`
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	BeforeHash       string   `json:"before_hash"`
	AfterHash        string   `json:"after_hash"`
	OccurredAt       string   `json:"occurred_at"`
}

func appendVaultAuditTx(
	ctx context.Context,
	tx *sql.Tx,
	actor AuditActor,
	action string,
	resourceRefs []string,
	evidenceRefs []string,
	beforeHash string,
	afterHash string,
	occurredAt string,
) (string, error) {
	actor = normalizeVaultActor(actor)
	var prevEventHash string
	if err := tx.QueryRowContext(ctx, `SELECT coalesce((SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1), '')`).Scan(&prevEventHash); err != nil {
		return "", err
	}
	auditID := "aud_" + model.NewRequestID()
	if resourceRefs == nil {
		resourceRefs = []string{}
	}
	if evidenceRefs == nil {
		evidenceRefs = []string{}
	}
	payload := canonicalAuditPayload{
		AuditID:        auditID,
		PrevEventHash:  prevEventHash,
		TraceID:        actor.TraceID,
		ActorID:        actor.ActorID,
		ActorType:      actor.ActorType,
		Entrypoint:     actor.Entrypoint,
		Action:         action,
		PermissionUsed: "C",
		ResourceRefs:   resourceRefs,
		EvidenceRefs:   evidenceRefs,
		BeforeHash:     beforeHash,
		AfterHash:      afterHash,
		OccurredAt:     occurredAt,
	}
	eventHash, err := canonicalAuditHash(payload)
	if err != nil {
		return "", err
	}
	refsJSON, err := json.Marshal(resourceRefs)
	if err != nil {
		return "", err
	}
	evidenceJSON, err := json.Marshal(evidenceRefs)
	if err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			audit_id, trace_id, actor_id, actor_type, entrypoint, action,
			permission_used, resource_refs, evidence_refs, idempotency_key,
			expected_revision, before_hash, after_hash, prev_event_hash,
			event_hash, occurred_at
		) VALUES (
			?, ?, ?, ?, ?, ?,
			'C', ?, ?, NULL,
			NULL, nullif(?, ''), nullif(?, ''), nullif(?, ''),
			?, ?
		)`,
		auditID, actor.TraceID, actor.ActorID, actor.ActorType, actor.Entrypoint, action,
		string(refsJSON), string(evidenceJSON), beforeHash, afterHash, prevEventHash,
		eventHash, occurredAt,
	); err != nil {
		return "", err
	}
	return auditID, nil
}

func tableExistsTx(ctx context.Context, tx *sql.Tx, tableName string) (bool, error) {
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)`, tableName).Scan(&exists); err != nil {
		return false, err
	}
	return exists, nil
}

// appendStoreChangelogTx appends a changelog row inside tx when both changelog and
// audit_events tables exist. op must be a valid schema op ('create','update','void','confirm','status_change').
func appendStoreChangelogTx(
	ctx context.Context,
	tx *sql.Tx,
	actor AuditActor,
	entityType string,
	entityID string,
	op string,
	minRevision int,
	payload any,
	auditID string,
	occurredAt string,
) error {
	hasChangelog, err := tableExistsTx(ctx, tx, "changelog")
	if err != nil || !hasChangelog {
		return err
	}
	hasAudit, err := tableExistsTx(ctx, tx, "audit_events")
	if err != nil || !hasAudit {
		return err
	}
	auditID = strings.TrimSpace(auditID)
	if auditID == "" {
		return fmt.Errorf("store changelog %s/%s: audit_id is required", entityType, entityID)
	}
	var auditExists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM audit_events WHERE audit_id = ?)`, auditID).Scan(&auditExists); err != nil {
		return err
	}
	if !auditExists {
		return fmt.Errorf("store changelog %s/%s: audit_id %q not found", entityType, entityID, auditID)
	}

	switch op {
	case "create", "update", "void", "confirm", "status_change":
	default:
		return fmt.Errorf("store changelog %s/%s: invalid op %q", entityType, entityID, op)
	}

	var maxRev int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(revision), 0) FROM changelog WHERE entity_type = ? AND entity_id = ?`, entityType, entityID).Scan(&maxRev); err != nil {
		return err
	}
	rev := maxRev + 1
	if minRevision > rev {
		rev = minRevision
	}
	if rev <= 0 {
		rev = 1
	}

	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	actor = normalizeVaultActor(actor)
	changeID := "chg_" + model.NewRequestID()
	idemKey := fmt.Sprintf("store:%s:%s:%d:%s", entityType, entityID, rev, changeID)
	if strings.TrimSpace(occurredAt) == "" {
		return fmt.Errorf("store changelog %s/%s: occurred_at is required", entityType, entityID)
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO changelog(
			change_id, entity_type, entity_id, op, revision, payload_json,
			audit_id, idempotency_key, actor_id, entrypoint, occurred_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		changeID, entityType, entityID, op, rev, string(rawPayload),
		auditID, idemKey, actor.ActorID, actor.Entrypoint, occurredAt,
	)
	return err
}

// AttachFile validates and sanitizes a file payload, stores content-addressed blob + thumbnail,
// links it to (entity_type, entity_id), and appends an immutable audit_events row.
func (s *Store) AttachFile(ctx context.Context, req AttachFileInput) (AttachmentItem, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	entityType := strings.TrimSpace(req.EntityType)
	if !isValidAttachmentEntityType(entityType) {
		return AttachmentItem{}, fmt.Errorf("%w: unsupported attachment entity_type %q", ErrAttachmentInvalid, req.EntityType)
	}
	entityID := strings.TrimSpace(req.EntityID)
	if entityID == "" {
		return AttachmentItem{}, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}
	role := strings.TrimSpace(req.Role)
	if !isValidAttachmentRole(role) {
		return AttachmentItem{}, fmt.Errorf("%w: unsupported attachment role %q", ErrAttachmentInvalid, req.Role)
	}
	root, err := s.attachmentsRoot()
	if err != nil {
		return AttachmentItem{}, err
	}
	if err := s.ensureRemoteEvidenceColumns(ctx); err != nil {
		return AttachmentItem{}, err
	}
	sanitized, err := sanitizeAttachmentBytes(req.Data, req.MimeType)
	if err != nil {
		return AttachmentItem{}, err
	}

	origName := sanitizeOrigFilename(req.OrigFilename)
	caption := strings.TrimSpace(req.Caption)
	relPath := fmt.Sprintf("sha256/%s/%s.%s", sanitized.SHA256[:2], sanitized.SHA256, sanitized.Ext)
	thumbRelPath := ""
	if len(sanitized.ThumbBytes) > 0 {
		thumbRelPath = fmt.Sprintf("thumbs/%s.jpg", sanitized.SHA256)
	}

	var out AttachmentItem
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		if err := writePrivateVaultFile(root, relPath, sanitized.Bytes); err != nil {
			return err
		}
		if thumbRelPath != "" {
			if err := writePrivateVaultFile(root, thumbRelPath, sanitized.ThumbBytes); err != nil {
				return err
			}
		}

		var blobID string
		var widthVal, heightVal sql.NullInt64
		var exifInt int
		var dbMime, dbExt, dbOrig, dbRel, dbThumb, dbCreated string
		var dbSize int64
		scanErr := tx.QueryRowContext(ctx, `
			SELECT blob_id, mime_type, ext, byte_size, width, height, orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at
			FROM attachment_blob
			WHERE sha256 = ?`, sanitized.SHA256,
		).Scan(&blobID, &dbMime, &dbExt, &dbSize, &widthVal, &heightVal, &dbOrig, &exifInt, &dbRel, &dbThumb, &dbCreated)
		if errors.Is(scanErr, sql.ErrNoRows) {
			blobID = "blb_" + model.NewRequestID()
			var wPtr, hPtr any
			if sanitized.Width != nil {
				wPtr = *sanitized.Width
			}
			if sanitized.Height != nil {
				hPtr = *sanitized.Height
			}
			exifFlag := 0
			if sanitized.ExifStripped {
				exifFlag = 1
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO attachment_blob(
					blob_id, sha256, mime_type, ext, byte_size, width, height,
					orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				blobID, sanitized.SHA256, sanitized.MimeType, sanitized.Ext, int64(len(sanitized.Bytes)), wPtr, hPtr,
				origName, exifFlag, relPath, thumbRelPath, nowStr,
			); err != nil {
				return err
			}
			dbMime = sanitized.MimeType
			dbExt = sanitized.Ext
			dbSize = int64(len(sanitized.Bytes))
			dbOrig = origName
			exifInt = exifFlag
			dbRel = relPath
			dbThumb = thumbRelPath
			if sanitized.Width != nil {
				widthVal = sql.NullInt64{Int64: int64(*sanitized.Width), Valid: true}
			}
			if sanitized.Height != nil {
				heightVal = sql.NullInt64{Int64: int64(*sanitized.Height), Valid: true}
			}
		} else if scanErr != nil {
			return scanErr
		}

		linkID := "att_" + model.NewRequestID()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO attachment_link(
				link_id, blob_id, entity_type, entity_id, role, caption, sort_order, created_at, removed_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
			linkID, blobID, entityType, entityID, role, caption, req.SortOrder, nowStr,
		); err != nil {
			return err
		}

		out = AttachmentItem{
			LinkID:       linkID,
			BlobID:       blobID,
			EntityType:   entityType,
			EntityID:     entityID,
			Role:         role,
			Caption:      caption,
			SortOrder:    req.SortOrder,
			CreatedAt:    nowStr,
			StorageMode:  StorageModeLocal,
			SHA256:       sanitized.SHA256,
			MimeType:     dbMime,
			Ext:          dbExt,
			ByteSize:     dbSize,
			OrigFilename: dbOrig,
			ExifStripped: exifInt == 1,
			HasThumb:     dbThumb != "",
			RelPath:      dbRel,
			ThumbRelPath: dbThumb,
		}
		if widthVal.Valid {
			w := int(widthVal.Int64)
			out.Width = &w
		}
		if heightVal.Valid {
			h := int(heightVal.Int64)
			out.Height = &h
		}
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		auditID, err := appendVaultAuditTx(
			ctx, tx, req.Actor, "attachment.attach",
			[]string{linkID, blobID, entityID},
			[]string{linkID, "sha256:" + sanitized.SHA256},
			"", afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		return nil
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	return out, nil
}

const attachmentSelectSQL = `
	SELECT l.link_id, l.blob_id, l.entity_type, l.entity_id, l.role, l.caption, l.sort_order, l.created_at, l.removed_at,
	       coalesce(l.source_url, ''), coalesce(nullif(l.storage_mode, ''), 'local'), coalesce(l.remote_provider, ''),
	       b.sha256, b.mime_type, b.ext, b.byte_size, b.width, b.height, b.orig_filename, b.exif_stripped, b.rel_path, b.thumb_rel_path
	FROM attachment_link l
	JOIN attachment_blob b ON b.blob_id = l.blob_id`

func scanAttachmentItem(row interface{ Scan(...any) error }) (AttachmentItem, error) {
	var item AttachmentItem
	var removedAt sql.NullString
	var width, height sql.NullInt64
	var exifInt int
	if err := row.Scan(
		&item.LinkID, &item.BlobID, &item.EntityType, &item.EntityID, &item.Role, &item.Caption, &item.SortOrder, &item.CreatedAt, &removedAt,
		&item.SourceURL, &item.StorageMode, &item.RemoteProvider,
		&item.SHA256, &item.MimeType, &item.Ext, &item.ByteSize, &width, &height, &item.OrigFilename, &exifInt, &item.RelPath, &item.ThumbRelPath,
	); err != nil {
		return AttachmentItem{}, err
	}
	if removedAt.Valid {
		v := removedAt.String
		item.RemovedAt = &v
	}
	if width.Valid {
		w := int(width.Int64)
		item.Width = &w
	}
	if height.Valid {
		h := int(height.Int64)
		item.Height = &h
	}
	if item.StorageMode == "" {
		item.StorageMode = StorageModeLocal
	}
	item.ExifStripped = exifInt == 1
	item.HasThumb = item.ThumbRelPath != ""
	if item.StorageMode == StorageModeRemoteLink {
		item.ByteSize = 0
		item.SHA256 = ""
		item.HasThumb = false
	}
	return item, nil
}

// ListAttachments returns active (removed_at IS NULL) attachment links for (entityType, entityID).
func (s *Store) ListAttachments(ctx context.Context, entityType, entityID string) ([]AttachmentItem, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	et := strings.TrimSpace(entityType)
	if !isValidAttachmentEntityType(et) {
		return nil, fmt.Errorf("%w: unsupported attachment entity_type %q", ErrAttachmentInvalid, entityType)
	}
	eid := strings.TrimSpace(entityID)
	if eid == "" {
		return nil, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}
	if err := s.ensureRemoteEvidenceColumns(ctx); err != nil {
		return nil, err
	}

	out := []AttachmentItem{}
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, attachmentSelectSQL+`
			WHERE l.entity_type = ? AND l.entity_id = ? AND l.removed_at IS NULL
			ORDER BY l.sort_order ASC, l.created_at ASC, l.link_id ASC`,
			et, eid,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanAttachmentItem(rows)
			if err != nil {
				return err
			}
			out = append(out, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ListEntityAttachmentSummaries aggregates active attachment counts and preview link IDs
// keyed by entity_id in a single grouped SQL query (zero N+1).
func (s *Store) ListEntityAttachmentSummaries(ctx context.Context, entityType string) (map[string]EntityAttachmentSummary, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if s == nil {
		return nil, fmt.Errorf("%w: store is not initialized", ErrAttachmentInvalid)
	}
	et := strings.TrimSpace(entityType)
	if !isValidAttachmentEntityType(et) {
		return nil, fmt.Errorf("%w: unsupported attachment entity_type %q", ErrAttachmentInvalid, entityType)
	}

	out := map[string]EntityAttachmentSummary{}
	firstImageByEntity := map[string]string{}
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT l.entity_id, l.link_id, b.mime_type, b.thumb_rel_path
			FROM attachment_link l
			JOIN attachment_blob b ON b.blob_id = l.blob_id
			WHERE l.entity_type = ? AND l.removed_at IS NULL
			ORDER BY l.entity_id ASC,
			         CASE WHEN l.entity_type = 'goal' AND l.role = 'vision_cover' THEN 0 ELSE 1 END ASC,
			         l.sort_order ASC,
			         l.created_at ASC,
			         l.link_id ASC`,
			et,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var entityID, linkID, mimeType, thumbRelPath string
			if err := rows.Scan(&entityID, &linkID, &mimeType, &thumbRelPath); err != nil {
				return err
			}
			summary := out[entityID]
			if summary.EntityID == "" {
				summary.EntityID = entityID
			}
			summary.Count++
			if summary.FirstLinkID == "" {
				summary.FirstLinkID = linkID
			}
			if strings.HasPrefix(mimeType, "image/") {
				summary.HasImage = true
				if firstImageByEntity[entityID] == "" {
					firstImageByEntity[entityID] = linkID
				}
			}
			if summary.FirstThumbLinkID == "" && thumbRelPath != "" {
				summary.FirstThumbLinkID = linkID
			}
			out[entityID] = summary
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	for entityID, summary := range out {
		if summary.FirstThumbLinkID == "" {
			if imgLinkID := firstImageByEntity[entityID]; imgLinkID != "" {
				summary.FirstThumbLinkID = imgLinkID
				out[entityID] = summary
			}
		}
	}
	return out, nil
}

// GetAttachmentData reads the verified blob (or JPEG thumbnail when thumb=true) for an active attachment link.
func (s *Store) GetAttachmentData(ctx context.Context, linkID string, thumb bool) (AttachmentData, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	lid := strings.TrimSpace(linkID)
	if lid == "" {
		return AttachmentData{}, fmt.Errorf("%w: link_id is required", ErrAttachmentInvalid)
	}
	root, err := s.attachmentsRoot()
	if err != nil {
		return AttachmentData{}, err
	}
	if err := s.ensureRemoteEvidenceColumns(ctx); err != nil {
		return AttachmentData{}, err
	}

	var item AttachmentItem
	err = s.WithReadTx(ctx, func(tx *sql.Tx) error {
		var scanErr error
		item, scanErr = scanAttachmentItem(tx.QueryRowContext(ctx, attachmentSelectSQL+`
			WHERE l.link_id = ? AND l.removed_at IS NULL`, lid))
		if errors.Is(scanErr, sql.ErrNoRows) {
			return fmt.Errorf("%w: attachment %s not found", ErrAttachmentNotFound, lid)
		}
		return scanErr
	})
	if err != nil {
		return AttachmentData{}, err
	}
	if item.StorageMode == StorageModeRemoteLink {
		return AttachmentData{}, fmt.Errorf("%w: attachment %s is a remote link; promote to local before reading bytes", ErrAttachmentNotFound, lid)
	}

	targetRel := item.RelPath
	mimeType := item.MimeType
	if thumb {
		if item.ThumbRelPath == "" {
			return AttachmentData{}, fmt.Errorf("%w: attachment %s has no thumbnail", ErrAttachmentNotFound, lid)
		}
		targetRel = item.ThumbRelPath
		mimeType = "image/jpeg"
	}
	raw, err := readPrivateVaultFile(root, targetRel)
	if err != nil {
		return AttachmentData{}, err
	}
	return AttachmentData{
		LinkID:       item.LinkID,
		BlobID:       item.BlobID,
		MimeType:     mimeType,
		OrigFilename: item.OrigFilename,
		SHA256:       item.SHA256,
		ByteSize:     int64(len(raw)),
		ExifStripped: item.ExifStripped,
		IsThumb:      thumb,
		Bytes:        raw,
	}, nil
}

// RemoveAttachmentLink soft-removes an active attachment link by setting removed_at and
// appending an immutable audit_events row. Physical deletion of rows is forbidden by trigger.
func (s *Store) RemoveAttachmentLink(ctx context.Context, linkID string, actors ...AuditActor) (AttachmentItem, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	lid := strings.TrimSpace(linkID)
	if lid == "" {
		return AttachmentItem{}, fmt.Errorf("%w: link_id is required", ErrAttachmentInvalid)
	}
	var actor AuditActor
	if len(actors) > 0 {
		actor = actors[0]
	}
	if err := s.ensureRemoteEvidenceColumns(ctx); err != nil {
		return AttachmentItem{}, err
	}

	var out AttachmentItem
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := scanAttachmentItem(tx.QueryRowContext(ctx, attachmentSelectSQL+` WHERE l.link_id = ?`, lid))
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("%w: attachment %s not found", ErrAttachmentNotFound, lid)
		}
		if err != nil {
			return err
		}
		if before.RemovedAt != nil {
			return fmt.Errorf("%w: attachment %s is already removed", ErrAttachmentNotFound, lid)
		}
		beforeHash, err := canonicalAuditHash(before)
		if err != nil {
			return err
		}

		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		if _, err := tx.ExecContext(ctx, `UPDATE attachment_link SET removed_at = ? WHERE link_id = ? AND removed_at IS NULL`, nowStr, lid); err != nil {
			return err
		}
		out = before
		out.RemovedAt = &nowStr
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		evidenceRefs := []string{lid}
		if before.SHA256 != "" {
			evidenceRefs = append(evidenceRefs, "sha256:"+before.SHA256)
		} else if before.SourceURL != "" {
			evidenceRefs = append(evidenceRefs, before.SourceURL)
		}
		auditID, err := appendVaultAuditTx(
			ctx, tx, actor, "attachment.remove",
			[]string{lid, before.BlobID, before.EntityID},
			evidenceRefs,
			beforeHash, afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		return nil
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	return out, nil
}

func normalizeMemoTags(tags []string) []string {
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		tag := strings.TrimSpace(raw)
		if tag == "" {
			continue
		}
		if _, ok := seen[tag]; ok {
			continue
		}
		seen[tag] = struct{}{}
		out = append(out, tag)
	}
	return out
}

func validateWarrantyUntil(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil, nil
	}
	parsed, err := time.ParseInLocation(time.DateOnly, trimmed, model.Shanghai)
	if err != nil || parsed.Format(time.DateOnly) != trimmed {
		return nil, fmt.Errorf("%w: warranty_until must be YYYY-MM-DD: %q", ErrAttachmentInvalid, *raw)
	}
	return &trimmed, nil
}

func validateExternalURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: invalid external_url: %v", ErrAttachmentInvalid, err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("%w: external_url must use http or https scheme", ErrAttachmentInvalid)
	}
	if u.Host == "" {
		return "", fmt.Errorf("%w: external_url must include a host", ErrAttachmentInvalid)
	}
	return trimmed, nil
}

const entityMemoSelectSQL = `
	SELECT memo_id, entity_type, entity_id, tags_json, order_no, warranty_until,
	       companion, location, external_url, vision_story, memo_markdown, updated_at
	FROM entity_memo`

func scanEntityMemo(row interface{ Scan(...any) error }) (EntityMemo, error) {
	var memo EntityMemo
	var tagsJSON string
	var warranty sql.NullString
	if err := row.Scan(
		&memo.MemoID, &memo.EntityType, &memo.EntityID, &tagsJSON,
		&memo.OrderNo, &warranty, &memo.Companion, &memo.Location,
		&memo.ExternalURL, &memo.VisionStory, &memo.MemoMarkdown, &memo.UpdatedAt,
	); err != nil {
		return EntityMemo{}, err
	}
	if warranty.Valid {
		v := warranty.String
		memo.WarrantyUntil = &v
	}
	if err := json.Unmarshal([]byte(tagsJSON), &memo.Tags); err != nil {
		return EntityMemo{}, err
	}
	if memo.Tags == nil {
		memo.Tags = []string{}
	}
	return memo, nil
}

// UpsertEntityMemo creates or updates the structured memo for (entity_type, entity_id)
// and appends an immutable audit_events row with sha256 evidence reference.
func (s *Store) UpsertEntityMemo(ctx context.Context, req EntityMemoInput) (EntityMemo, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	et := strings.TrimSpace(req.EntityType)
	if !isValidMemoEntityType(et) {
		return EntityMemo{}, fmt.Errorf("%w: unsupported memo entity_type %q", ErrAttachmentInvalid, req.EntityType)
	}
	eid := strings.TrimSpace(req.EntityID)
	if eid == "" {
		return EntityMemo{}, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}
	warranty, err := validateWarrantyUntil(req.WarrantyUntil)
	if err != nil {
		return EntityMemo{}, err
	}
	extURL, err := validateExternalURL(req.ExternalURL)
	if err != nil {
		return EntityMemo{}, err
	}
	tags := normalizeMemoTags(req.Tags)
	tagsBytes, err := json.Marshal(tags)
	if err != nil {
		return EntityMemo{}, err
	}

	orderNo := strings.TrimSpace(req.OrderNo)
	companion := strings.TrimSpace(req.Companion)
	location := strings.TrimSpace(req.Location)

	var out EntityMemo
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		var memoID string
		var beforeHash string
		isCreate := false
		existing, scanErr := scanEntityMemo(tx.QueryRowContext(ctx, entityMemoSelectSQL+` WHERE entity_type = ? AND entity_id = ?`, et, eid))
		switch {
		case scanErr == nil:
			memoID = existing.MemoID
			beforeHash, err = canonicalAuditHash(existing)
			if err != nil {
				return err
			}
		case errors.Is(scanErr, sql.ErrNoRows):
			isCreate = true
			memoID = "mem_" + model.NewRequestID()
		default:
			return scanErr
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO entity_memo(
				memo_id, entity_type, entity_id, tags_json, order_no, warranty_until,
				companion, location, external_url, vision_story, memo_markdown, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(entity_type, entity_id) DO UPDATE SET
				tags_json = excluded.tags_json,
				order_no = excluded.order_no,
				warranty_until = excluded.warranty_until,
				companion = excluded.companion,
				location = excluded.location,
				external_url = excluded.external_url,
				vision_story = excluded.vision_story,
				memo_markdown = excluded.memo_markdown,
				updated_at = excluded.updated_at`,
			memoID, et, eid, string(tagsBytes), orderNo, nullable(warranty),
			companion, location, extURL, req.VisionStory, req.MemoMarkdown, nowStr,
		); err != nil {
			return err
		}

		out = EntityMemo{
			MemoID:        memoID,
			EntityType:    et,
			EntityID:      eid,
			Tags:          tags,
			OrderNo:       orderNo,
			WarrantyUntil: warranty,
			Companion:     companion,
			Location:      location,
			ExternalURL:   extURL,
			VisionStory:   req.VisionStory,
			MemoMarkdown:  req.MemoMarkdown,
			UpdatedAt:     nowStr,
		}
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		memoDigest := strings.TrimPrefix(afterHash, "sha256:")
		auditID, err := appendVaultAuditTx(
			ctx, tx, req.Actor, "entity_memo.upsert",
			[]string{memoID, eid},
			[]string{memoID, "sha256:" + memoDigest},
			beforeHash, afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		chOp := "update"
		if isCreate {
			chOp = "create"
		}
		if err := appendStoreChangelogTx(
			ctx, tx, req.Actor, "entity_memo", memoID, chOp, 1,
			struct {
				After EntityMemo `json:"after"`
			}{After: out},
			auditID, nowStr,
		); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return EntityMemo{}, err
	}
	return out, nil
}

// GetEntityMemo returns the memo for (entityType, entityID), or (nil, nil) if none exists.
func (s *Store) GetEntityMemo(ctx context.Context, entityType, entityID string) (*EntityMemo, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	et := strings.TrimSpace(entityType)
	if !isValidMemoEntityType(et) {
		return nil, fmt.Errorf("%w: unsupported memo entity_type %q", ErrAttachmentInvalid, entityType)
	}
	eid := strings.TrimSpace(entityID)
	if eid == "" {
		return nil, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}

	var out *EntityMemo
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		memo, scanErr := scanEntityMemo(tx.QueryRowContext(ctx, entityMemoSelectSQL+` WHERE entity_type = ? AND entity_id = ?`, et, eid))
		if errors.Is(scanErr, sql.ErrNoRows) {
			return nil
		}
		if scanErr != nil {
			return scanErr
		}
		out = &memo
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// SearchEntityMemos performs a case-insensitive search across tags, order_no, companion,
// location, external_url, vision_story, memo_markdown, entity_type, and entity_id.
func (s *Store) SearchEntityMemos(ctx context.Context, query string) ([]EntityMemo, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	kw := strings.ToLower(strings.TrimSpace(query))
	out := []EntityMemo{}
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, entityMemoSelectSQL+` ORDER BY updated_at DESC, memo_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			memo, err := scanEntityMemo(rows)
			if err != nil {
				return err
			}
			if kw == "" || memoMatchesQuery(memo, kw) {
				out = append(out, memo)
				if len(out) >= maxSearchMemoRows {
					break
				}
			}
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func memoMatchesQuery(memo EntityMemo, kw string) bool {
	for _, field := range []string{
		memo.EntityType,
		memo.EntityID,
		memo.OrderNo,
		memo.Companion,
		memo.Location,
		memo.ExternalURL,
		memo.VisionStory,
		memo.MemoMarkdown,
	} {
		if strings.Contains(strings.ToLower(field), kw) {
			return true
		}
	}
	if memo.WarrantyUntil != nil && strings.Contains(strings.ToLower(*memo.WarrantyUntil), kw) {
		return true
	}
	for _, tag := range memo.Tags {
		if strings.Contains(strings.ToLower(tag), kw) {
			return true
		}
	}
	return false
}
