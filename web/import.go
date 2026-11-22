package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sync"
	"time"

	"yunshu/internal/store"
)

type ImportMapping = store.ImportMapping
type ImportFailure = store.ImportFailure
type ImportDraft = store.ImportDraft
type ImportPreview = store.ImportPreview
type ImportResult = store.ImportResult

// Importer keeps previews server-side: commit cannot promote or alter a submitted draft.
type Importer struct {
	service *store.Importer
	mu      sync.Mutex
	audits  []AuditEvent
	keys    map[string]string
}

func newImporter(s *Store) *Importer {
	return &Importer{service: store.NewImporter(s), keys: map[string]string{}}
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
	p, err := i.service.PreviewCSV(pathOrContent)
	if err != nil {
		return ImportPreview{}, ServiceErrorFor(err, ErrorImportRetryable)
	}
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
		return ImportResult{}, ServiceErrorFor(err, ErrorImportRetryable)
	}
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

// ArtifactRetentionPolicy reserves the short-lived object-store contract. The
// database keeps only a storage_ref and hash, never source bodies.
type ArtifactRetentionPolicy struct {
	ImageTTL   time.Duration
	AudioTTL   time.Duration
	OfflineTTL time.Duration
}

func DefaultArtifactRetentionPolicy() ArtifactRetentionPolicy {
	return ArtifactRetentionPolicy{ImageTTL: 30 * 24 * time.Hour, AudioTTL: 24 * time.Hour, OfflineTTL: 7 * 24 * time.Hour}
}

type ArtifactRetention interface {
	PutStorageRef(kind, storageRef, contentHash string, expiresAt time.Time) error
	DeleteExpired(now time.Time) error
}

func hashAuditEvent(event AuditEvent) string {
	b, _ := json.Marshal(event)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
