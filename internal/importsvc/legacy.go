package importsvc

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

type ImportMapping = store.ImportMapping
type ImportFailure = store.ImportFailure
type ImportDraft = store.ImportDraft
type ImportPreview = store.ImportPreview
type ImportResult = store.ImportResult

// Importer keeps previews server-side: commit cannot promote or alter a submitted draft.
type Importer struct {
	store   *store.Store
	service *store.Importer
	mu      sync.Mutex
	audits  []AuditEvent
	keys    map[string]string
}

func NewImporter(s *store.Store) *Importer {
	return &Importer{store: s, service: store.NewImporter(s), keys: map[string]string{}}
}
func (i *Importer) ConfigureMapping(mapping ImportMapping) { i.service.ConfigureMapping(mapping) }

// ConfigureSource identifies an upstream source across exports in this importer session.
func (i *Importer) ConfigureSource(sourceID string) { i.service.ConfigureSource(sourceID) }
func (i *Importer) PreviewCSV(pathOrContent string) (ImportPreview, error) {
	return i.PreviewCSVAs(pathOrContent, "user")
}

// PreviewCSVAs records whether a human or scheduler initiated the capture.
// Both paths still produce a frozen preview before any commit can occur.
func (i *Importer) PreviewCSVAs(pathOrContent, actorType string) (ImportPreview, error) {
	if actorType != "user" && actorType != "scheduler" {
		return ImportPreview{}, NewServiceError(ErrorInvalidArgument, false, "导入发起者无效")
	}
	log := obs.Default().Logger("import")
	p, err := i.service.PreviewCSV(pathOrContent)
	if err != nil {
		log.Warn("import_preview_failed", slog.String("event", "import_preview_failed"), slog.String("actor_type", actorType), slog.String("error_code", ErrorImportRetryable))
		return ImportPreview{}, ServiceErrorFor(err, ErrorImportRetryable)
	}
	log.Info("import_preview_ready",
		slog.String("event", "import_preview_ready"),
		slog.String("preview_id", p.PreviewID),
		slog.String("batch_id", p.BatchID),
		slog.Int("draft_count", len(p.Drafts)),
		slog.Int("duplicate_count", p.DuplicateCount),
		slog.Int("failure_count", len(p.Failures)),
	)
	i.recordAudit(AuditEvent{Action: "import.preview", ActorType: actorType, Entrypoint: "import", ResourceIDs: []string{p.PreviewID, p.BatchID}, AfterHash: p.FileHash})
	return p, nil
}
func (i *Importer) CommitImport(batch ImportPreview) (ImportResult, error) {
	return i.CommitImportWithActor(batch, "import:"+batch.PreviewID, "user")
}

// CommitImportWithIdempotency separates request replay protection from the
// content-level dedupe_key computed by the storage importer.
func (i *Importer) CommitImportWithIdempotency(batch ImportPreview, idempotencyKey string) (ImportResult, error) {
	return i.CommitImportWithActor(batch, idempotencyKey, "user")
}

func (i *Importer) CommitImportWithActor(batch ImportPreview, idempotencyKey, actorType string) (ImportResult, error) {
	if actorType != "user" && actorType != "scheduler" {
		return ImportResult{}, NewServiceError(ErrorInvalidArgument, false, "导入发起者无效")
	}
	if idempotencyKey == "" {
		return ImportResult{}, NewServiceError(ErrorInvalidArgument, false, "导入请求缺少幂等键")
	}
	i.mu.Lock()
	if previous, ok := i.keys[idempotencyKey]; ok && previous != batch.FileHash {
		i.mu.Unlock()
		return ImportResult{}, NewServiceError(ErrorIdempotencyConflict, false, "请求编号用于另一输入")
	}
	i.keys[idempotencyKey] = batch.FileHash
	i.mu.Unlock()
	var result ImportResult
	var err error
	// The legacy binding has a stable preview-derived key and must preserve
	// the content-level replay contract: a second commit reports 0 imported
	// and the rows as duplicates. Custom request keys retain the durable job
	// receipt semantics used by CommitImportWithIdempotency.
	if idempotencyKey == "import:"+batch.PreviewID {
		result, err = i.service.CommitImport(batch)
	} else {
		result, err = i.service.Commit(batch.PreviewID, idempotencyKey)
	}
	afterHash := ""
	if err == nil {
		b, _ := json.Marshal(result)
		sum := sha256.Sum256(b)
		afterHash = hex.EncodeToString(sum[:])
	}
	i.recordAudit(AuditEvent{Action: "import.commit", ActorType: actorType, Entrypoint: "import", ResourceIDs: append([]string{batch.PreviewID, batch.BatchID}, result.EntryIDs...), IdempotencyKey: idempotencyKey, BeforeHash: batch.FileHash, AfterHash: afterHash})
	if err != nil {
		obs.Default().Logger("import").Warn("import_commit_failed",
			slog.String("event", "import_commit_failed"),
			slog.String("preview_id", batch.PreviewID),
			slog.String("batch_id", batch.BatchID),
			slog.String("error_code", ErrorImportRetryable),
		)
		return ImportResult{}, ServiceErrorFor(err, ErrorImportRetryable)
	}
	obs.Default().Logger("import").Info("import_committed",
		slog.String("event", "import_committed"),
		slog.String("preview_id", batch.PreviewID),
		slog.String("batch_id", batch.BatchID),
		slog.Int("imported_count", result.Imported),
		slog.Int("duplicate_count", result.Duplicates),
		slog.Int("failure_count", len(result.FailureReport)),
	)
	return result, nil
}

func (i *Importer) recordAudit(event AuditEvent) {
	event.AuditID = "aud_" + randomToken(12)
	event.TraceID = "trace_" + randomToken(12)
	event.OccurredAt = time.Now().UTC().Format(time.RFC3339Nano)
	event.EventHash = hashAuditEvent(event)
	i.mu.Lock()
	i.audits = append(i.audits, event)
	i.mu.Unlock()
}

// AuditEvents returns local audit metadata. Raw CSV, OCR and audio bodies are absent.
func (i *Importer) AuditEvents() []AuditEvent {
	i.mu.Lock()
	defer i.mu.Unlock()
	return append([]AuditEvent(nil), i.audits...)
}

func hashAuditEvent(event AuditEvent) string {
	b, _ := json.Marshal(event)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

const (
	ErrorInvalidArgument      = model.CodeInvalidArgument
	ErrorNotFound             = model.CodeNotFound
	ErrorRevisionConflict     = model.CodeRevisionConflict
	ErrorIdempotencyConflict  = model.CodeIdempotencyConflict
	ErrorDuplicate            = model.CodeDuplicate
	ErrorStorageBusy          = model.CodeStorageBusy
	ErrorStorageUnavailable   = model.CodeStorageUnavailable
	ErrorImportRetryable      = model.CodeImportRetryable
	ErrorConfirmationRequired = model.CodeConfirmationRequired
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
	return &ServiceError{Code: code, Category: "service", Message: message, Retryable: retryable, RequestID: model.NewRequestID()}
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

func randomToken(bytes int) string {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("fallback-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}
