package main

import (
	"fmt"

	"github.com/egoist/mygo"
	"yunshu/internal/planning"
)

func init() {
	mygo.Bind(Ventures{})
}

// Ventures exposes Venture P&L CRUD, subject linking, and P&L calculations to the frontend.
type Ventures struct{}

func ventureService() (*planning.VentureService, error) {
	mu.RLock()
	s := appStore
	mu.RUnlock()
	if s == nil {
		return nil, fmt.Errorf("SQLite store is not ready")
	}
	return planning.NewVentureService(s), nil
}

// ListVentures returns all ventures.
func (Ventures) ListVentures() ([]planning.Venture, error) {
	svc, err := ventureService()
	if err != nil {
		return nil, err
	}
	return svc.ListVentures()
}

// CreateVenture creates a new venture with a vn_ ID.
func (Ventures) CreateVenture(input planning.CreateVentureInput) (planning.Venture, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.Venture{}, err
	}
	return svc.CreateVenture(input)
}

// UpdateVenture updates an existing venture.
func (Ventures) UpdateVenture(input planning.UpdateVentureInput) (planning.Venture, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.Venture{}, err
	}
	return svc.UpdateVenture(input)
}

// ArchiveVenture marks a venture as ended and sets ended_on if unset.
func (Ventures) ArchiveVenture(ventureID string) (planning.Venture, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.Venture{}, err
	}
	return svc.ArchiveVenture(ventureID)
}

// LinkSubject links an entry, subscription, or asset to a venture with explicit share_bp (0..10000).
func (Ventures) LinkSubject(ventureID, subjectKind, subjectID, role string, shareBp int) (planning.VentureLink, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VentureLink{}, err
	}
	return svc.LinkSubject(ventureID, subjectKind, subjectID, role, shareBp)
}

// LinkSubjectDetail links a subject to a venture with explicit attribution and note.
func (Ventures) LinkSubjectDetail(input planning.LinkSubjectInput) (planning.VentureLink, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VentureLink{}, err
	}
	return svc.LinkSubjectDetail(input)
}

// UnlinkSubject removes a subject link from a venture.
func (Ventures) UnlinkSubject(ventureID, subjectKind, subjectID string) error {
	svc, err := ventureService()
	if err != nil {
		return err
	}
	return svc.UnlinkSubject(ventureID, subjectKind, subjectID)
}

// ListVentureLinks lists all subject links for a venture.
func (Ventures) ListVentureLinks(ventureID string) ([]planning.VentureLink, error) {
	svc, err := ventureService()
	if err != nil {
		return nil, err
	}
	return svc.ListVentureLinks(ventureID)
}

// VenturePnLOf computes P&L for one venture across inclusive dates [from, to].
func (Ventures) VenturePnLOf(ventureID, from, to string) (planning.VenturePnL, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VenturePnL{}, err
	}
	return svc.VenturePnLOf(ventureID, from, to)
}

// VenturePnLOfWithOutput computes P&L for one venture with a manually recorded output count.
func (Ventures) VenturePnLOfWithOutput(ventureID, from, to string, outputCount int) (planning.VenturePnL, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VenturePnL{}, err
	}
	return svc.VenturePnLOfWithOutput(ventureID, from, to, outputCount)
}

// VenturePnLAll computes P&L across all ventures for inclusive dates [from, to].
func (Ventures) VenturePnLAll(from, to string) (planning.VenturePnLSummary, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VenturePnLSummary{}, err
	}
	return svc.VenturePnLAll(from, to)
}

// VentureMonthlyPnL returns a trailing monthly P&L + cumulative net + persisted output series.
func (Ventures) VentureMonthlyPnL(ventureID string, months int, anchorMonth string) ([]planning.VentureMonthlyPoint, error) {
	svc, err := ventureService()
	if err != nil {
		return nil, err
	}
	return svc.VentureMonthlyPnL(ventureID, months, anchorMonth)
}

// SetMonthlyOutput persists monthly output counts for one venture and calendar month.
func (Ventures) SetMonthlyOutput(ventureID, month string, outputCount int, unitLabel, note string) (planning.VentureMonthlyOutput, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VentureMonthlyOutput{}, err
	}
	return svc.SetMonthlyOutput(ventureID, month, outputCount, unitLabel, note)
}

// ListMonthlyOutputs returns persisted monthly output records for one venture.
func (Ventures) ListMonthlyOutputs(ventureID string) ([]planning.VentureMonthlyOutput, error) {
	svc, err := ventureService()
	if err != nil {
		return nil, err
	}
	return svc.ListMonthlyOutputs(ventureID)
}

// VenturePortfolioAnalytics returns portfolio-wide multi-month and lifetime analytics across all ventures.
func (Ventures) VenturePortfolioAnalytics(months int, anchorMonth string) (planning.VenturePortfolioAnalytics, error) {
	svc, err := ventureService()
	if err != nil {
		return planning.VenturePortfolioAnalytics{}, err
	}
	return svc.VenturePortfolioAnalytics(months, anchorMonth)
}
