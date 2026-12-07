package app

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"yunshu/internal/store"
)

type vaultStore interface {
	AttachFile(ctx context.Context, req store.AttachFileInput) (store.AttachmentItem, error)
	ListAttachments(ctx context.Context, entityType, entityID string) ([]store.AttachmentItem, error)
	GetAttachmentData(ctx context.Context, linkID string, thumb bool) (store.AttachmentData, error)
	RemoveAttachmentLink(ctx context.Context, linkID string, actors ...store.AuditActor) (store.AttachmentItem, error)
	UpsertEntityMemo(ctx context.Context, req store.EntityMemoInput) (store.EntityMemo, error)
	GetEntityMemo(ctx context.Context, entityType, entityID string) (*store.EntityMemo, error)
	SearchEntityMemos(ctx context.Context, query string) ([]store.EntityMemo, error)
}

// AttachRequest carries a base64-encoded (or data-URL) attachment payload to store in the Evidence Vault.
type AttachRequest struct {
	EntityType   string `json:"entity_type"`
	EntityID     string `json:"entity_id"`
	Role         string `json:"role"`
	Caption      string `json:"caption,omitempty"`
	SortOrder    int    `json:"sort_order,omitempty"`
	OrigFilename string `json:"orig_filename,omitempty"`
	MimeType     string `json:"mime_type,omitempty"`
	DataBase64   string `json:"data_base64"`
	ActorType    string `json:"actor_type,omitempty"`
	ActorID      string `json:"actor_id,omitempty"`
	Entrypoint   string `json:"entrypoint,omitempty"`
	TraceID      string `json:"trace_id,omitempty"`
}

// AttachmentItem represents an active (or newly removed) attachment link and its blob metadata.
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
}

// AttachmentDataURL delivers the sanitized attachment bytes (or thumbnail) encoded as a data URL.
type AttachmentDataURL struct {
	LinkID       string `json:"link_id"`
	BlobID       string `json:"blob_id"`
	MimeType     string `json:"mime_type"`
	OrigFilename string `json:"orig_filename"`
	SHA256       string `json:"sha256"`
	ByteSize     int64  `json:"byte_size"`
	ExifStripped bool   `json:"exif_stripped"`
	IsThumb      bool   `json:"is_thumb"`
	DataURL      string `json:"data_url"`
}

// EntityMemoUpsertRequest writes or updates structured tags, metadata, and markdown notes for an entity.
type EntityMemoUpsertRequest struct {
	EntityType    string   `json:"entity_type"`
	EntityID      string   `json:"entity_id"`
	Tags          []string `json:"tags,omitempty"`
	OrderNo       string   `json:"order_no,omitempty"`
	WarrantyUntil *string  `json:"warranty_until,omitempty"`
	Companion     string   `json:"companion,omitempty"`
	Location      string   `json:"location,omitempty"`
	ExternalURL   string   `json:"external_url,omitempty"`
	VisionStory   string   `json:"vision_story,omitempty"`
	MemoMarkdown  string   `json:"memo_markdown,omitempty"`
	ActorType     string   `json:"actor_type,omitempty"`
	ActorID       string   `json:"actor_id,omitempty"`
	Entrypoint    string   `json:"entrypoint,omitempty"`
	TraceID       string   `json:"trace_id,omitempty"`
}

// EntityMemo is the persisted structured memo for an entity.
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

func (a *App) vault() (vaultStore, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	vs, ok := a.store.(vaultStore)
	if !ok {
		return nil, NewError(CodeStorageUnavailable, false, "当前存储后端不支持附件仓库")
	}
	return vs, nil
}

func mapVaultError(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, store.ErrAttachmentInvalid):
		return NewError(CodeInvalidArgument, false, err.Error())
	case errors.Is(err, store.ErrAttachmentNotFound):
		return NewError(CodeNotFound, false, err.Error())
	default:
		return MapError(err)
	}
}

func toAppAttachmentItem(in store.AttachmentItem) AttachmentItem {
	return AttachmentItem{
		LinkID:         in.LinkID,
		BlobID:         in.BlobID,
		EntityType:     in.EntityType,
		EntityID:       in.EntityID,
		Role:           in.Role,
		Caption:        in.Caption,
		SortOrder:      in.SortOrder,
		CreatedAt:      in.CreatedAt,
		RemovedAt:      in.RemovedAt,
		SourceURL:      in.SourceURL,
		StorageMode:    in.StorageMode,
		RemoteProvider: in.RemoteProvider,
		SHA256:         in.SHA256,
		MimeType:       in.MimeType,
		Ext:            in.Ext,
		ByteSize:       in.ByteSize,
		Width:          in.Width,
		Height:         in.Height,
		OrigFilename:   in.OrigFilename,
		ExifStripped:   in.ExifStripped,
		HasThumb:       in.HasThumb,
		AuditID:        in.AuditID,
	}
}

func toAppEntityMemo(in store.EntityMemo) EntityMemo {
	tags := in.Tags
	if tags == nil {
		tags = []string{}
	}
	return EntityMemo{
		MemoID:        in.MemoID,
		EntityType:    in.EntityType,
		EntityID:      in.EntityID,
		Tags:          tags,
		OrderNo:       in.OrderNo,
		WarrantyUntil: in.WarrantyUntil,
		Companion:     in.Companion,
		Location:      in.Location,
		ExternalURL:   in.ExternalURL,
		VisionStory:   in.VisionStory,
		MemoMarkdown:  in.MemoMarkdown,
		UpdatedAt:     in.UpdatedAt,
		AuditID:       in.AuditID,
	}
}

func decodeAttachmentBase64(raw string) ([]byte, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, "", NewError(CodeInvalidArgument, false, "data_base64 不能为空").WithDetail("field", "data_base64")
	}
	var dataURLMime string
	if strings.HasPrefix(strings.ToLower(s), "data:") {
		idx := strings.Index(s, ",")
		if idx < 0 {
			return nil, "", NewError(CodeInvalidArgument, false, "无效的 data URL 格式").WithDetail("field", "data_base64")
		}
		meta := s[5:idx]
		if !strings.HasSuffix(strings.ToLower(meta), ";base64") {
			return nil, "", NewError(CodeInvalidArgument, false, "data URL 必须使用 base64 编码").WithDetail("field", "data_base64")
		}
		dataURLMime = strings.TrimSpace(strings.TrimSuffix(meta, ";base64"))
		s = strings.TrimSpace(s[idx+1:])
	}
	maxEncodedLen := (store.MaxAttachmentBytes/3+1)*4 + 64
	if len(s) > maxEncodedLen {
		return nil, "", NewError(CodeInvalidArgument, false, "附件大小超过 20 MiB 上限").WithDetail("field", "data_base64")
	}
	decoded, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(s)
		if err != nil {
			return nil, "", NewError(CodeInvalidArgument, false, fmt.Sprintf("无效的 base64 附件数据: %v", err)).WithDetail("field", "data_base64")
		}
	}
	return decoded, dataURLMime, nil
}

// AttachFile validates, sanitizes, deduplicates, and attaches a file to an entity.
func (a *App) AttachFile(ctx context.Context, req AttachRequest) (AttachmentItem, error) {
	vs, err := a.vault()
	if err != nil {
		return AttachmentItem{}, err
	}
	actor, err := a.resolveSettlementActor(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AttachmentItem{}, err
	}
	data, dataURLMime, err := decodeAttachmentBase64(req.DataBase64)
	if err != nil {
		return AttachmentItem{}, err
	}
	mimeType := strings.TrimSpace(req.MimeType)
	if mimeType == "" {
		mimeType = dataURLMime
	}
	item, err := vs.AttachFile(ctx, store.AttachFileInput{
		EntityType:   req.EntityType,
		EntityID:     req.EntityID,
		Role:         req.Role,
		Caption:      req.Caption,
		SortOrder:    req.SortOrder,
		OrigFilename: req.OrigFilename,
		MimeType:     mimeType,
		Data:         data,
		Actor: store.AuditActor{
			ActorID:    actor.ID,
			ActorType:  actor.Type,
			Entrypoint: actor.Entrypoint,
			TraceID:    actor.TraceID,
		},
	})
	if err != nil {
		return AttachmentItem{}, mapVaultError(err)
	}
	return toAppAttachmentItem(item), nil
}

// ListAttachments returns active (non-removed) attachments for an entity.
func (a *App) ListAttachments(ctx context.Context, entityType, entityID string) ([]AttachmentItem, error) {
	vs, err := a.vault()
	if err != nil {
		return nil, err
	}
	items, err := vs.ListAttachments(ctx, entityType, entityID)
	if err != nil {
		return nil, mapVaultError(err)
	}
	out := make([]AttachmentItem, len(items))
	for i, item := range items {
		out[i] = toAppAttachmentItem(item)
	}
	return out, nil
}

// ReadAttachmentDataURL reads an active attachment's blob (or thumbnail) and returns it as a data URL.
func (a *App) ReadAttachmentDataURL(ctx context.Context, linkID string, thumb bool) (AttachmentDataURL, error) {
	vs, err := a.vault()
	if err != nil {
		return AttachmentDataURL{}, err
	}
	data, err := vs.GetAttachmentData(ctx, linkID, thumb)
	if err != nil {
		return AttachmentDataURL{}, mapVaultError(err)
	}
	return AttachmentDataURL{
		LinkID:       data.LinkID,
		BlobID:       data.BlobID,
		MimeType:     data.MimeType,
		OrigFilename: data.OrigFilename,
		SHA256:       data.SHA256,
		ByteSize:     data.ByteSize,
		ExifStripped: data.ExifStripped,
		IsThumb:      data.IsThumb,
		DataURL:      "data:" + data.MimeType + ";base64," + base64.StdEncoding.EncodeToString(data.Bytes),
	}, nil
}

// RemoveAttachment soft-removes an active attachment link (sets removed_at and writes audit).
func (a *App) RemoveAttachment(ctx context.Context, linkID string, actorType, actorID, entrypoint, traceID string) (AttachmentItem, error) {
	vs, err := a.vault()
	if err != nil {
		return AttachmentItem{}, err
	}
	actor, err := a.resolveSettlementActor(actorType, actorID, entrypoint, traceID)
	if err != nil {
		return AttachmentItem{}, err
	}
	item, err := vs.RemoveAttachmentLink(ctx, linkID, store.AuditActor{
		ActorID:    actor.ID,
		ActorType:  actor.Type,
		Entrypoint: actor.Entrypoint,
		TraceID:    actor.TraceID,
	})
	if err != nil {
		return AttachmentItem{}, mapVaultError(err)
	}
	return toAppAttachmentItem(item), nil
}

// UpsertEntityMemo creates or updates structured metadata and markdown notes for an entity.
func (a *App) UpsertEntityMemo(ctx context.Context, req EntityMemoUpsertRequest) (EntityMemo, error) {
	vs, err := a.vault()
	if err != nil {
		return EntityMemo{}, err
	}
	actor, err := a.resolveSettlementActor(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return EntityMemo{}, err
	}
	memo, err := vs.UpsertEntityMemo(ctx, store.EntityMemoInput{
		EntityType:    req.EntityType,
		EntityID:      req.EntityID,
		Tags:          req.Tags,
		OrderNo:       req.OrderNo,
		WarrantyUntil: req.WarrantyUntil,
		Companion:     req.Companion,
		Location:      req.Location,
		ExternalURL:   req.ExternalURL,
		VisionStory:   req.VisionStory,
		MemoMarkdown:  req.MemoMarkdown,
		Actor: store.AuditActor{
			ActorID:    actor.ID,
			ActorType:  actor.Type,
			Entrypoint: actor.Entrypoint,
			TraceID:    actor.TraceID,
		},
	})
	if err != nil {
		return EntityMemo{}, mapVaultError(err)
	}
	return toAppEntityMemo(memo), nil
}

// GetEntityMemo returns the persisted memo for (entityType, entityID), or nil when none exists.
func (a *App) GetEntityMemo(ctx context.Context, entityType, entityID string) (*EntityMemo, error) {
	vs, err := a.vault()
	if err != nil {
		return nil, err
	}
	memo, err := vs.GetEntityMemo(ctx, entityType, entityID)
	if err != nil {
		return nil, mapVaultError(err)
	}
	if memo == nil {
		return nil, nil
	}
	out := toAppEntityMemo(*memo)
	return &out, nil
}

// SearchEntityMemos searches memos across tags, order number, companion, location, story, and markdown.
func (a *App) SearchEntityMemos(ctx context.Context, query string) ([]EntityMemo, error) {
	vs, err := a.vault()
	if err != nil {
		return nil, err
	}
	items, err := vs.SearchEntityMemos(ctx, query)
	if err != nil {
		return nil, mapVaultError(err)
	}
	out := make([]EntityMemo, len(items))
	for i, item := range items {
		out[i] = toAppEntityMemo(item)
	}
	return out, nil
}
