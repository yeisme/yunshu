package main

import (
	"crypto/rand"
	cryptoSha256 "crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"runtime"
	"strings"
	"time"
)

const (
	ErrorInvalidArgument      = "YUNSHU_INVALID_ARGUMENT"
	ErrorNotFound             = "YUNSHU_NOT_FOUND"
	ErrorRevisionConflict     = "YUNSHU_REVISION_CONFLICT"
	ErrorIdempotencyConflict  = "YUNSHU_IDEMPOTENCY_CONFLICT"
	ErrorDuplicate            = "YUNSHU_DUPLICATE"
	ErrorStorageBusy          = "YUNSHU_STORAGE_BUSY"
	ErrorStorageUnavailable   = "YUNSHU_STORAGE_UNAVAILABLE"
	ErrorImportRetryable      = "YUNSHU_IMPORT_RETRYABLE"
	ErrorConfirmationRequired = "YUNSHU_CONFIRMATION_REQUIRED"
)

var errorMessages = map[string]string{
	ErrorInvalidArgument: "输入格式不正确", ErrorNotFound: "找不到记录", ErrorRevisionConflict: "数据已变化，请重新打开",
	ErrorIdempotencyConflict: "请求编号用于另一输入", ErrorDuplicate: "发现重复，等待确认", ErrorStorageBusy: "存储正在忙，请重试",
	ErrorStorageUnavailable: "暂时读不到本地数据", ErrorImportRetryable: "导入暂时失败，请重试", ErrorConfirmationRequired: "需要人工确认",
}

type ServiceError struct {
	Code      string            `json:"code"`
	Category  string            `json:"category"`
	Message   string            `json:"message"`
	Retryable bool              `json:"retryable"`
	RequestID string            `json:"request_id,omitempty"`
	Details   map[string]string `json:"details,omitempty"`
}

func (e *ServiceError) Error() string { return e.Code + ": " + e.Message }
func NewServiceError(code string, retryable bool, message string) *ServiceError {
	if message == "" {
		message = errorMessages[code]
	}
	return &ServiceError{Code: code, Category: "service", Message: message, Retryable: retryable, RequestID: newRequestID()}
}
func ServiceErrorFor(err error, fallback string) error {
	if err == nil {
		return nil
	}
	var e *ServiceError
	if errors.As(err, &e) {
		return e
	}
	message := err.Error()
	code := fallback
	for candidate := range errorMessages {
		if strings.HasPrefix(message, candidate) {
			code = candidate
			message = strings.TrimSpace(strings.TrimPrefix(message, candidate))
			message = strings.TrimPrefix(message, ":")
			break
		}
	}
	retry := code == ErrorImportRetryable || code == ErrorStorageBusy || code == ErrorStorageUnavailable
	return NewServiceError(code, retry, message)
}

type AuditEvent struct {
	AuditID          string   `json:"audit_id"`
	TraceID          string   `json:"trace_id"`
	ActorID          string   `json:"actor_id"`
	ActorType        string   `json:"actor_type"`
	Entrypoint       string   `json:"entrypoint"`
	Action           string   `json:"action"`
	PermissionUsed   string   `json:"permission_used"`
	ResourceIDs      []string `json:"resource_ids"`
	EvidenceRefs     []string `json:"evidence_refs"`
	IdempotencyKey   string   `json:"idempotency_key,omitempty"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	BeforeHash       string   `json:"before_hash,omitempty"`
	AfterHash        string   `json:"after_hash,omitempty"`
	EventHash        string   `json:"event_hash"`
	OccurredAt       string   `json:"occurred_at"`
}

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
		return NewServiceError(ErrorConfirmationRequired, false, "确认票据已过期或已使用")
	}
	if expectedRevision <= 0 || expectedRevision != ticket.ExpectedRevision {
		return NewServiceError(ErrorRevisionConflict, false, "数据已变化，请重新打开")
	}
	sum := cryptoSha256.Sum256([]byte(strings.TrimSpace(confirmationToken)))
	if ticket.TokenHash == "" || hex.EncodeToString(sum[:]) != ticket.TokenHash {
		return NewServiceError(ErrorConfirmationRequired, false, "确认票据无效")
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
	log.Printf("bound call %s (dataset=%s)", method, key)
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
	demo := datasets["demo"]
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
	return w.Info()
}
