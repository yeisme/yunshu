package desktop

import (
	"context"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

// BalanceSheetSnapshot returns the persisted
// SQLite-backed balance sheet with multi-currency FX conversion and health metrics.
func (s *Service) BalanceSheetSnapshot() (planning.BalanceSheetScreen, error) {
	a, err := s.ReadApp()
	if err != nil {
		return planning.BalanceSheetScreen{}, err
	}
	return a.BuildBalanceSheetSnapshot(context.Background())
}

// BalanceSheetSnapshotEnvelope wraps BalanceSheetSnapshot into the standard model.Envelope.
func (s *Service) BalanceSheetSnapshotEnvelope() model.Envelope[planning.BalancePayload] {
	screen, err := s.BalanceSheetSnapshot()
	if err != nil {
		return ledger.ReadError[planning.BalancePayload](s.now().In(model.Shanghai), "plan; dataset=real", "balance-v1", err)
	}
	return planning.BalanceSheetEnvelope(screen)
}

// RecordBalanceSheetValuation records the valuation, history and audit event together.
func (s *Service) RecordBalanceSheetValuation(assetID string, marketValueMinor int64, valuationAt string, source string) (planning.AssetValuation, error) {
	res, err := s.RecordValuationCheckin(app.ValuationCheckinRequest{
		AssetID:          assetID,
		MarketValueMinor: marketValueMinor,
		ValuationAt:      valuationAt,
		ValuationSource:  source,
		ActorType:        "user",
		ActorID:          "desktop-user",
		Entrypoint:       "desktop",
	})
	if err != nil {
		return planning.AssetValuation{}, err
	}
	return res.Asset, nil
}

// RecordValuationCheckin appends an immutable valuation check-in for an active asset in real mode.
func (s *Service) RecordValuationCheckin(req app.ValuationCheckinRequest) (app.ValuationCheckinResult, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).RecordValuationCheckin, req)
}

// CreateAsset creates a persisted asset (and default account if omitted) in real mode.
func (s *Service) CreateAsset(req app.AssetCreateRequest) (app.AssetWriteResult, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).CreateAsset, req)
}

// UpdateAsset updates a persisted asset in real mode.
func (s *Service) UpdateAsset(req app.AssetUpdateRequest) (app.AssetWriteResult, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).UpdateAsset, req)
}

// ArchiveAsset soft-archives an active asset in real mode.
func (s *Service) ArchiveAsset(assetID string) (app.AssetWriteResult, error) {
	a, err := s.WriteApp()
	if err != nil {
		return app.AssetWriteResult{}, err
	}
	return a.ArchiveAsset(context.Background(), assetID, store.AuditActor{
		ActorType:  "user",
		ActorID:    "desktop-user",
		Entrypoint: "desktop",
	})
}

// CreateLiability creates a persisted liability in real mode.
func (s *Service) CreateLiability(req app.LiabilityCreateRequest) (app.LiabilityWriteResult, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).CreateLiability, req)
}

// UpdateLiability updates a persisted liability in real mode.
func (s *Service) UpdateLiability(req app.LiabilityUpdateRequest) (app.LiabilityWriteResult, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).UpdateLiability, req)
}

// ArchiveLiability soft-archives an active liability in real mode.
func (s *Service) ArchiveLiability(liabilityID string) (app.LiabilityWriteResult, error) {
	a, err := s.WriteApp()
	if err != nil {
		return app.LiabilityWriteResult{}, err
	}
	return a.ArchiveLiability(context.Background(), liabilityID, store.AuditActor{
		ActorType:  "user",
		ActorID:    "desktop-user",
		Entrypoint: "desktop",
	})
}

// ListValuationHistory lists immutable valuation check-ins.
func (s *Service) ListValuationHistory(assetID string) ([]app.ValuationHistoryItem, error) {
	return Query(s, (*app.App).ListValuationHistory, assetID)
}
