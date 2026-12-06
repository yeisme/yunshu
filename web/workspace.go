package main

import (
	"crypto/rand"
	cryptoSha256 "crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"runtime"
	"strings"
	"time"

	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/obs"
)

type ConfirmationTicket struct {
	TicketID         string    `json:"ticket_id"`
	DraftID          string    `json:"draft_id"`
	TokenHash        string    `json:"token_hash"`
	SummaryHash      string    `json:"summary_hash"`
	ExpectedRevision int       `json:"expected_revision"`
	ActorID          string    `json:"actor_id"`
	Entrypoint       string    `json:"entrypoint"`
	ExpiresAt        time.Time `json:"expires_at"`
	Status           string    `json:"status"`
}

func ValidateConfirmationTicket(ticket ConfirmationTicket, confirmationToken string, expectedRevision int, now time.Time) error {
	if ticket.Status != "issued" || ticket.ExpiresAt.IsZero() || !now.Before(ticket.ExpiresAt) {
		return importsvc.NewServiceError(model.CodeConfirmationRequired, false, "确认票据已过期或已使用")
	}
	if expectedRevision <= 0 || expectedRevision != ticket.ExpectedRevision {
		return importsvc.NewServiceError(model.CodeRevisionConflict, false, "数据已变化，请重新打开")
	}
	sum := cryptoSha256.Sum256([]byte(strings.TrimSpace(confirmationToken)))
	if ticket.TokenHash == "" || hex.EncodeToString(sum[:]) != ticket.TokenHash {
		return importsvc.NewServiceError(model.CodeConfirmationRequired, false, "确认票据无效")
	}
	return nil
}
func randomToken(bytes int) string {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("fallback-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func logCall(method string) {
	mu.RLock()
	key := current
	mu.RUnlock()
	obs.Default().Logger("runtime").Debug("bound_call",
		slog.String("event", "bound_call"),
		slog.String("method", method),
		slog.String("dataset", key),
	)
}

type envelopeWorkspace struct{}

func (envelopeWorkspace) Info() model.Envelope[WorkspaceInfo] {
	const formula = "workspace-v1"
	info, err := (Workspace{}).Info()
	if err != nil {
		return ledger.ReadError[WorkspaceInfo](ledgerClock(), "workspace", formula, err)
	}
	return model.Envelope[WorkspaceInfo]{RequestID: model.NewRequestID(), State: model.StateComplete,
		Data: &info, AsOf: info.AsOf, Timezone: info.Timezone, DataScope: "workspace; dataset=" + info.Dataset,
		Coverage: model.EmptyCoverage(), Formula: formula,
		Refs: []string{}, Warnings: []string{}}
}

// Workspace switches between persisted real data and the isolated, generated demo.
type Workspace struct{}

// PersonalBrief composes existing read-only domain services for the personal
// workspace home. It deliberately does not recalculate any ledger formula.
func (Workspace) PersonalBrief() (PersonalBrief, error) {
	mu.RLock()
	key, store, now := current, appStore, realClock
	mu.RUnlock()
	d := demo
	if key == "real" {
		if store == nil {
			return PersonalBrief{}, fmt.Errorf("SQLite store is not ready")
		}
		var err error
		d, err = store.Dataset(now())
		if err != nil {
			return PersonalBrief{}, err
		}
	}
	info, err := workspaceInfo(key, d.AsOf(), store)
	if err != nil {
		return PersonalBrief{}, err
	}
	today := d.Today()
	attention := make([]string, 0, 2)
	if today.Data.Pending.Count > 0 {
		attention = append(attention, "有待确认账目")
	}
	if len(today.Meta.Warnings) > 0 {
		attention = append(attention, today.Meta.Warnings[0])
	}
	return PersonalBrief{
		Workspace:      info,
		Today:          today,
		ConfirmedSpend: today.Data.Mtd,
		PendingCount:   today.Data.Pending.Count,
		TopAttention:   attention,
		Warnings:       append([]string(nil), today.Meta.Warnings...),
		Refs:           append([]string(nil), today.Meta.SourceRefs...),
		Formula:        today.Meta.FormulaID + "/" + today.Meta.FormulaVersion,
		DataScope:      today.Meta.DataScope,
	}, nil
}

func (Workspace) Info() (WorkspaceInfo, error) {
	mu.RLock()
	key, s, now := current, appStore, realClock
	mu.RUnlock()
	if key == "demo" {
		return workspaceInfo(key, demo.AsOf(), s)
	}
	return workspaceInfo(key, now().In(model.Shanghai), s)
}

func workspaceInfo(key string, asOf time.Time, s *Store) (WorkspaceInfo, error) {
	if s == nil && key == "real" {
		return WorkspaceInfo{}, fmt.Errorf("SQLite store is not ready")
	}
	n := 0
	if s != nil {
		var err error
		n, err = s.CountEntries()
		if err != nil {
			return WorkspaceInfo{}, err
		}
	}
	return WorkspaceInfo{Dataset: key, Datasets: []DatasetInfo{{Key: "real", Label: "真实数据", Description: "SQLite 本地账本", EntryCount: n}, demo.Info()}, AsOf: asOf.Format(time.RFC3339), Timezone: "Asia/Shanghai", GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH}, nil
}
func (w Workspace) SetDataset(key string) (WorkspaceInfo, error) {
	if key != "real" && key != "demo" {
		return WorkspaceInfo{}, fmt.Errorf("unknown dataset %q", key)
	}
	mu.RLock()
	s, now := appStore, realClock
	mu.RUnlock()
	if key == "real" {
		if s == nil {
			return WorkspaceInfo{}, fmt.Errorf("SQLite store is not ready")
		}
		if _, err := s.Dataset(now()); err != nil {
			return WorkspaceInfo{}, err
		}
	}
	mu.Lock()
	current = key
	mu.Unlock()
	if s != nil {
		// Persisting is best effort: a read-only data directory must not stop
		// the in-memory switch the user just asked for.
		if err := desktop.SaveDatasetPreference(s.Path(), key); err != nil {
			slog.Warn("save dataset preference", slog.String("dataset", key), slog.Any("error", err))
		}
	}
	return w.Info()
}
