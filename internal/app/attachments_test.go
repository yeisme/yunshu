package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

func makeTinyPNGDataURL(t *testing.T) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 12, 8))
	for y := 0; y < 8; y++ {
		for x := 0; x < 12; x++ {
			img.SetRGBA(x, y, color.RGBA{R: 40, G: 140, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestAppAttachmentsAndMemosEndToEnd(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	a := New(st, WithClock(func() time.Time { return time.Date(2026, 12, 1, 10, 0, 0, 0, model.Shanghai) }))

	// Attach via data URL.
	att, err := a.AttachFile(ctx, AttachRequest{
		EntityType:   "entry",
		EntityID:     "led_app_1",
		Role:         "receipt",
		Caption:      "App test receipt",
		OrigFilename: "receipt.png",
		DataBase64:   makeTinyPNGDataURL(t),
	})
	if err != nil {
		t.Fatalf("AttachFile: %v", err)
	}
	if !strings.HasPrefix(att.LinkID, "att_") || !att.HasThumb || !att.ExifStripped {
		t.Fatalf("unexpected attachment: %+v", att)
	}

	// List & ReadDataURL (both full & thumb).
	items, err := a.ListAttachments(ctx, "entry", "led_app_1")
	if err != nil || len(items) != 1 || items[0].LinkID != att.LinkID {
		t.Fatalf("ListAttachments = %+v err=%v", items, err)
	}
	fullURL, err := a.ReadAttachmentDataURL(ctx, att.LinkID, false)
	if err != nil || !strings.HasPrefix(fullURL.DataURL, "data:image/png;base64,") {
		t.Fatalf("ReadAttachmentDataURL full = %+v err=%v", fullURL, err)
	}
	thumbURL, err := a.ReadAttachmentDataURL(ctx, att.LinkID, true)
	if err != nil || !strings.HasPrefix(thumbURL.DataURL, "data:image/jpeg;base64,") || !thumbURL.IsThumb {
		t.Fatalf("ReadAttachmentDataURL thumb = %+v err=%v", thumbURL, err)
	}

	// Remove & verify soft removal.
	removed, err := a.RemoveAttachment(ctx, att.LinkID, "user", "local-user", "desktop", "")
	if err != nil || removed.RemovedAt == nil {
		t.Fatalf("RemoveAttachment = %+v err=%v", removed, err)
	}
	itemsAfter, err := a.ListAttachments(ctx, "entry", "led_app_1")
	if err != nil || len(itemsAfter) != 0 {
		t.Fatalf("ListAttachments after remove = %+v err=%v", itemsAfter, err)
	}

	// Memo upsert, get, search.
	absent, err := a.GetEntityMemo(ctx, "goal", "goal_app_1")
	if err != nil || absent != nil {
		t.Fatalf("expected nil absent memo, got %+v err=%v", absent, err)
	}
	memo, err := a.UpsertEntityMemo(ctx, EntityMemoUpsertRequest{
		EntityType:   "goal",
		EntityID:     "goal_app_1",
		Tags:         []string{"目标", "心愿"},
		VisionStory:  "Tokyo 2027",
		MemoMarkdown: "Plan notes",
	})
	if err != nil || !strings.HasPrefix(memo.MemoID, "mem_") {
		t.Fatalf("UpsertEntityMemo = %+v err=%v", memo, err)
	}
	found, err := a.SearchEntityMemos(ctx, "tokyo")
	if err != nil || len(found) != 1 || found[0].MemoID != memo.MemoID {
		t.Fatalf("SearchEntityMemos = %+v err=%v", found, err)
	}

	// Audit chain must verify cleanly across attach, remove, and memo upsert.
	rep, err := a.VerifyAuditChain(ctx)
	if err != nil || !rep.Valid || rep.Count != 3 {
		t.Fatalf("VerifyAuditChain = %+v err=%v", rep, err)
	}

	// Negative base64 errors map to CodeInvalidArgument.
	if _, err := a.AttachFile(ctx, AttachRequest{
		EntityType: "entry", EntityID: "led_app_1", Role: "receipt",
		DataBase64: "not!!valid!!base64",
	}); ErrorCode(err) != CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument, got %v", err)
	}
}
