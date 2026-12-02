package app

import (
	"context"

	"yunshu/internal/store"
)

type appearanceStore interface {
	GetEntityAppearance(ctx context.Context, entityType, entityID string) (*store.EntityAppearance, error)
	ListEntityAppearances(ctx context.Context, entityType string) ([]store.EntityAppearance, error)
	UpsertEntityAppearance(ctx context.Context, req store.EntityAppearanceInput) (store.EntityAppearance, error)
	CacheIconURLToVault(ctx context.Context, req store.CacheIconURLRequest) (store.CacheIconURLResult, error)
}

// EntityAppearance represents the persisted visual appearance of a domain entity.
type EntityAppearance struct {
	AppearanceID string `json:"appearance_id"`
	EntityType   string `json:"entity_type"`
	EntityID     string `json:"entity_id"`
	IconMode     string `json:"icon_mode"`
	IconValue    string `json:"icon_value"`
	CardStyle    string `json:"card_style"`
	UpdatedAt    string `json:"updated_at"`
	AuditID      string `json:"audit_id,omitempty"`
}

// EntityAppearanceUpsertRequest writes or updates appearance settings for an entity.
type EntityAppearanceUpsertRequest struct {
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
	IconMode   string `json:"icon_mode"`
	IconValue  string `json:"icon_value,omitempty"`
	CardStyle  string `json:"card_style,omitempty"`
	ActorType  string `json:"actor_type,omitempty"`
	ActorID    string `json:"actor_id,omitempty"`
	Entrypoint string `json:"entrypoint,omitempty"`
	TraceID    string `json:"trace_id,omitempty"`
}

// CacheIconURLRequest downloads an HTTPS icon URL and caches it into the local attachment vault.
type CacheIconURLRequest struct {
	URL        string `json:"url"`
	EntityType string `json:"entity_type,omitempty"`
	EntityID   string `json:"entity_id,omitempty"`
	ActorType  string `json:"actor_type,omitempty"`
	ActorID    string `json:"actor_id,omitempty"`
	Entrypoint string `json:"entrypoint,omitempty"`
	TraceID    string `json:"trace_id,omitempty"`
}

// CacheIconURLResult returns the cached vault IDs and sanitized data URL.
type CacheIconURLResult struct {
	BlobID   string `json:"blob_id"`
	LinkID   string `json:"link_id"`
	DataURL  string `json:"data_url"`
	MimeType string `json:"mime_type"`
}

func (a *App) appearanceBackend() (appearanceStore, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	as, ok := a.store.(appearanceStore)
	if !ok {
		return nil, NewError(CodeStorageUnavailable, false, "当前存储后端不支持外观配置")
	}
	return as, nil
}

func toAppEntityAppearance(in store.EntityAppearance) EntityAppearance {
	return EntityAppearance{
		AppearanceID: in.AppearanceID,
		EntityType:   in.EntityType,
		EntityID:     in.EntityID,
		IconMode:     in.IconMode,
		IconValue:    in.IconValue,
		CardStyle:    in.CardStyle,
		UpdatedAt:    in.UpdatedAt,
		AuditID:      in.AuditID,
	}
}

// GetEntityAppearance returns the appearance configuration for (entityType, entityID),
// or nil when none exists.
func (a *App) GetEntityAppearance(ctx context.Context, entityType, entityID string) (*EntityAppearance, error) {
	as, err := a.appearanceBackend()
	if err != nil {
		return nil, err
	}
	item, err := as.GetEntityAppearance(ctx, entityType, entityID)
	if err != nil {
		return nil, mapVaultError(err)
	}
	if item == nil {
		return nil, nil
	}
	out := toAppEntityAppearance(*item)
	return &out, nil
}

// ListEntityAppearances returns persisted appearances for entityType (empty returns all).
func (a *App) ListEntityAppearances(ctx context.Context, entityType string) ([]EntityAppearance, error) {
	as, err := a.appearanceBackend()
	if err != nil {
		return nil, err
	}
	items, err := as.ListEntityAppearances(ctx, entityType)
	if err != nil {
		return nil, mapVaultError(err)
	}
	out := make([]EntityAppearance, len(items))
	for i, item := range items {
		out[i] = toAppEntityAppearance(item)
	}
	return out, nil
}

// UpsertEntityAppearance validates and persists an entity's appearance settings with audit logging.
func (a *App) UpsertEntityAppearance(ctx context.Context, req EntityAppearanceUpsertRequest) (EntityAppearance, error) {
	as, err := a.appearanceBackend()
	if err != nil {
		return EntityAppearance{}, err
	}
	actor, err := a.resolveSettlementActor(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return EntityAppearance{}, err
	}
	item, err := as.UpsertEntityAppearance(ctx, store.EntityAppearanceInput{
		EntityType: req.EntityType,
		EntityID:   req.EntityID,
		IconMode:   req.IconMode,
		IconValue:  req.IconValue,
		CardStyle:  req.CardStyle,
		Actor: store.AuditActor{
			ActorID:    actor.ID,
			ActorType:  actor.Type,
			Entrypoint: actor.Entrypoint,
			TraceID:    actor.TraceID,
		},
	})
	if err != nil {
		return EntityAppearance{}, mapVaultError(err)
	}
	return toAppEntityAppearance(item), nil
}

// CacheIconURLToVault securely downloads an HTTPS icon image, sanitizes it through the
// attachment vault pipeline, and returns its blob/link IDs and data URL.
func (a *App) CacheIconURLToVault(ctx context.Context, req CacheIconURLRequest) (CacheIconURLResult, error) {
	as, err := a.appearanceBackend()
	if err != nil {
		return CacheIconURLResult{}, err
	}
	actor, err := a.resolveSettlementActor(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return CacheIconURLResult{}, err
	}
	res, err := as.CacheIconURLToVault(ctx, store.CacheIconURLRequest{
		URL:        req.URL,
		EntityType: req.EntityType,
		EntityID:   req.EntityID,
		Actor: store.AuditActor{
			ActorID:    actor.ID,
			ActorType:  actor.Type,
			Entrypoint: actor.Entrypoint,
			TraceID:    actor.TraceID,
		},
	})
	if err != nil {
		return CacheIconURLResult{}, mapVaultError(err)
	}
	return CacheIconURLResult{
		BlobID:   res.BlobID,
		LinkID:   res.LinkID,
		DataURL:  res.DataURL,
		MimeType: res.MimeType,
	}, nil
}
