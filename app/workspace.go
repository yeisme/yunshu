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

func (Workspace) Info() (WorkspaceInfo, error) {
	d, err := active()
	if err != nil {
		return WorkspaceInfo{}, err
	}
	mu.RLock()
	s := appStore
	mu.RUnlock()
	n := 0
	if s != nil {
		n, err = s.CountEntries()
		if err != nil {
			return WorkspaceInfo{}, err
		}
	}
	return WorkspaceInfo{Dataset: d.Key(), Datasets: []DatasetInfo{{Key: "real", Label: "真实数据", Description: "SQLite 本地账本", EntryCount: n}, demo.Info()}, AsOf: d.AsOf().Format(time.RFC3339), Timezone: "Asia/Shanghai", GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH}, nil
}
func (w Workspace) SetDataset(key string) (WorkspaceInfo, error) {
	if key != "real" && key != "demo" {
		return WorkspaceInfo{}, fmt.Errorf("unknown dataset %q", key)
	}
	mu.RLock()
	local := nativeLocal
	mu.RUnlock()
	if local == nil {
		return WorkspaceInfo{}, fmt.Errorf("native workspace is not ready")
	}
	if err := local.switchDataset(key); err != nil {
		return WorkspaceInfo{}, err
	}
	return w.Info()
}
