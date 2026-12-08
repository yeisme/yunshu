package desktop

import (
	"context"
	"strings"

	"yunshu/internal/app"
)

// GetEntityAppearance returns the persisted appearance settings for (entityType, entityID),
// or nil if absent.
func (s *Service) GetEntityAppearance(entityType, entityID string) (*app.EntityAppearance, error) {
	a, err := s.ReadApp()
	if err != nil {
		return nil, err
	}
	return a.GetEntityAppearance(context.Background(), entityType, entityID)
}

// ListEntityAppearances returns persisted appearances for entityType (empty returns all),
// or an empty slice if none are stored.
func (s *Service) ListEntityAppearances(entityType string) ([]app.EntityAppearance, error) {
	return Query(s, (*app.App).ListEntityAppearances, entityType)
}

// UpsertEntityAppearance validates and persists appearance settings for an entity in the real dataset.
func (s *Service) UpsertEntityAppearance(req app.EntityAppearanceUpsertRequest) (app.EntityAppearance, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).UpsertEntityAppearance, req)
}

// CacheIconURL securely downloads an HTTPS icon URL and caches it into the local attachment vault.
func (s *Service) CacheIconURL(req app.CacheIconURLRequest) (app.CacheIconURLResult, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).CacheIconURLToVault, req)
}
