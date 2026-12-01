package desktop

import (
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// RecordEntrySettlement records or supersedes a per-entry settlement in the real dataset.
func (s *Service) RecordEntrySettlement(entryID string, req app.EntrySettlementWriteRequest) (app.EntrySettlementWriteResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.EntrySettlementWriteResult{}, app.NewError(app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再登记逐笔结算")
	}
	clock := s.rt.Clock()()
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		req.IdempotencyKey = fmt.Sprintf("desktop-stl-%s-%d", strings.TrimSpace(entryID), clock.UnixNano())
	}
	return CommandOn(s, (*app.App).RecordEntrySettlement, entryID, req)
}

// ListEntrySettlements lists active and superseded settlements for one entry.
func (s *Service) ListEntrySettlements(entryID string) ([]model.EntrySettlement, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []model.EntrySettlement{}, nil
	}
	return Query(s, (*app.App).ListEntrySettlements, entryID)
}
