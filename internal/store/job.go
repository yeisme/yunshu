package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

const (
	JobCreated            = "created"
	JobParsing            = "parsing"
	JobPreviewed          = "previewed"
	JobCommitted          = "committed"
	JobPartiallyCommitted = "partially_committed"
	JobFailed             = "failed"
	JobCancelled          = "cancelled"
)

var (
	ErrJobState             = errors.New("invalid import job transition")
	ErrExtractorUnavailable = errors.New("YUNSHU_EXTRACTOR_UNAVAILABLE")
	ErrIdempotencyConflict  = errors.New("YUNSHU_IDEMPOTENCY_CONFLICT")
)

// JobCapture contains metadata only. Parse verifies the bytes against ContentHash
// (including its sha256: prefix); no original image/audio bytes are persisted.
type JobCapture struct {
	SourceID, Kind, ContentHash        string
	MIME, StorageRef, ExtractorVersion string
	Size                               int64
}

// ImportJob counts are the import snapshot, not revised by later human review.
type ImportJob struct {
	ID, SourceID, Kind, ContentHash, Status                           string
	AttemptID, Extractor, ExtractorVersion, ErrorCode                 string
	CreatedAt, StartedAt, FinishedAt                                  string
	RowCount, AcceptedCount, PendingCount, DuplicateCount, ErrorCount int
	Retryable                                                         bool
}

// MediaDraft is the extraction boundary, not a new write/confirmation path.
// Media adapters are deliberately disabled until OCR/STT and retention are wired.
type MediaDraft struct {
	ImageRef, AudioRef, TranscriptHash           string
	OCREngine, OCRVersion, STTEngine, STTVersion string
	FieldConfidence, SlotConfidence              map[string]float64
	EvidenceRefs                                 []string
	PendingReason                                string
}

type MediaExtractor interface {
	Extract(JobCapture) ([]MediaDraft, error)
}
type unavailableExtractor struct{}

func (unavailableExtractor) Extract(JobCapture) ([]MediaDraft, error) {
	return nil, ErrExtractorUnavailable
}

const jobColumns = `import_job_id,source_id,kind,content_hash,status,coalesce(attempt_id,''),coalesce(extractor,''),coalesce(extractor_version,''),coalesce(error_code,''),created_at,coalesce(started_at,''),coalesce(finished_at,''),row_count,accepted_count,pending_count,duplicate_count,error_count,retryable`

func scanJob(row *sql.Row) (ImportJob, error) {
	var j ImportJob
	err := row.Scan(&j.ID, &j.SourceID, &j.Kind, &j.ContentHash, &j.Status, &j.AttemptID, &j.Extractor, &j.ExtractorVersion, &j.ErrorCode, &j.CreatedAt, &j.StartedAt, &j.FinishedAt, &j.RowCount, &j.AcceptedCount, &j.PendingCount, &j.DuplicateCount, &j.ErrorCount, &j.Retryable)
	return j, err
}

func storedJob(q queryer, id string) (ImportJob, error) {
	return scanJob(q.QueryRow(`SELECT `+jobColumns+` FROM import_job WHERE import_job_id=?`, id))
}
func (i *Importer) Job(id string) (ImportJob, error) { return storedJob(i.store.db, id) }

func nowText(at time.Time) string { return at.UTC().Format(time.RFC3339Nano) }

func digestJSON(v any) string {
	// All callers use JSON-compatible typed records (no arbitrary user values).
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return "sha256:" + hashText(string(raw))
}

func (i *Importer) BeginJob(c JobCapture) (ImportJob, error) { return i.beginJob(c, false) }

func (i *Importer) beginJob(c JobCapture, legacy bool) (ImportJob, error) {
	if i.store == nil {
		return ImportJob{}, errors.New("store unavailable")
	}
	extractors := map[string]string{"csv": "csv_parser", "image": "ocr", "voice": "stt"}
	extractor := extractors[c.Kind]
	if extractor == "" || strings.TrimSpace(c.SourceID) == "" || c.Size < 0 || c.Size > 16<<20 || (c.Kind != "csv" && (c.StorageRef == "" || c.ExtractorVersion == "")) {
		return ImportJob{}, errors.New("YUNSHU_INVALID_ARGUMENT: invalid capture metadata")
	}
	i.store.mu.Lock()
	defer i.store.mu.Unlock()
	tx, err := i.store.db.Begin()
	if err != nil {
		return ImportJob{}, err
	}
	defer tx.Rollback()
	// Legacy CSV accepts a previously unconfigured source. A capture-only row
	// does not imply coverage, and is not projected into legacy ledger reads.
	if legacy {
		if _, err = tx.Exec(`INSERT INTO source(source_id,name,source_type,status,metadata) VALUES(?,'CSV 导入','csv','never_succeeded','{"import_capture_only":true}') ON CONFLICT(source_id) DO NOTHING`, c.SourceID); err != nil {
			return ImportJob{}, err
		}
	}
	now := nowText(i.store.now())
	res, err := tx.Exec(`INSERT INTO import_job(import_job_id,source_id,kind,content_hash,status,mime,size,captured_at,storage_ref,extractor,extractor_version,created_at)
 VALUES(?,?,?,?,'created',nullif(?,''),?,?,nullif(?,''),?,nullif(?,''),?) ON CONFLICT(source_id,content_hash) DO NOTHING`, "job_"+model.NewRequestID(), c.SourceID, c.Kind, c.ContentHash, c.MIME, c.Size, now, c.StorageRef, extractor, c.ExtractorVersion, now)
	if err != nil {
		return ImportJob{}, err
	}
	j, err := scanJob(tx.QueryRow(`SELECT `+jobColumns+` FROM import_job WHERE source_id=? AND content_hash=?`, c.SourceID, c.ContentHash))
	if err != nil {
		return j, err
	}
	if j.Kind != c.Kind {
		return ImportJob{}, ErrIdempotencyConflict
	}
	if n, err := res.RowsAffected(); err != nil {
		return ImportJob{}, err
	} else if n == 1 {
		if err = jobAudit(tx, j.ID, "created", now); err != nil {
			return ImportJob{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return ImportJob{}, err
	}
	i.store.bumpWriteEpochLocked()
	return j, nil
}

// Parse freezes a preview. The input can be resupplied after a restart; the job
// retains only its capture metadata and the parsed candidates/failure report.
func (i *Importer) Parse(id, content string, mapping ImportMapping) (ImportPreview, error) {
	return i.parse(id, content, mapping, false)
}

func (i *Importer) parse(id, content string, mapping ImportMapping, legacy bool) (ImportPreview, error) {
	i.store.mu.Lock()
	defer i.store.mu.Unlock()
	tx, err := i.store.db.Begin()
	if err != nil {
		return ImportPreview{}, err
	}
	defer tx.Rollback()
	j, err := storedJob(tx, id)
	if err != nil {
		return ImportPreview{}, err
	}
	if j.Status == JobCancelled || j.Status == JobParsing {
		return ImportPreview{}, ErrJobState
	}
	now := nowText(i.store.now())
	terminal := j.Status == JobCommitted || j.Status == JobPartiallyCommitted
	if j.Kind == "csv" && (len(content) > 16<<20 || "sha256:"+hashText(content) != j.ContentHash) {
		return ImportPreview{}, errors.New("YUNSHU_INVALID_ARGUMENT: content hash mismatch")
	}
	fingerprint := digestJSON(struct {
		Mapping ImportMapping
		Legacy  bool
	}{mapping, legacy})
	if terminal || j.Status == JobPreviewed {
		var p ImportPreview
		err = readJSON(tx.QueryRow(`SELECT payload FROM import_job_preview WHERE import_job_id=? AND attempt_id=? AND mapping_hash=?`, id, j.AttemptID, fingerprint), &p)
		if err == nil {
			return p, tx.Commit()
		}
		if err != sql.ErrNoRows {
			return p, err
		}
		if terminal {
			return p, ErrJobState
		}
	} else {
		j.AttemptID = "attempt_" + model.NewRequestID()
		if _, err = tx.Exec(`UPDATE import_job SET status='parsing',attempt_id=?,started_at=?,finished_at=NULL,error_code=NULL,retryable=0 WHERE import_job_id=?`, j.AttemptID, now, id); err != nil {
			return ImportPreview{}, err
		}
		if _, err = tx.Exec(`INSERT INTO import_attempt(attempt_id,import_job_id,extractor_version,started_at) VALUES(?,?,nullif(?,''),?)`, j.AttemptID, id, j.ExtractorVersion, now); err != nil {
			return ImportPreview{}, err
		}
		if err = jobAudit(tx, id, "parsing", now); err != nil {
			return ImportPreview{}, err
		}
	}
	if j.Kind != "csv" {
		var c JobCapture
		c.SourceID, c.Kind, c.ContentHash, c.ExtractorVersion = j.SourceID, j.Kind, j.ContentHash, j.ExtractorVersion
		if err = tx.QueryRow(`SELECT coalesce(mime,''),size,coalesce(storage_ref,'') FROM import_job WHERE import_job_id=?`, id).Scan(&c.MIME, &c.Size, &c.StorageRef); err != nil {
			return ImportPreview{}, err
		}
		var extractor MediaExtractor = unavailableExtractor{}
		_, err = extractor.Extract(c)
		return ImportPreview{}, i.finishFailedParse(tx, id, now, "YUNSHU_EXTRACTOR_UNAVAILABLE", true, err)
	}
	failures := []RowFailure{}
	p, err := parseCSV(tx, content, j.SourceID, "preview_"+model.NewRequestID(), mapping, i.store.now().In(model.Shanghai), legacy, &failures)
	if err != nil {
		// A malformed alternate mapping must not invalidate another frozen preview.
		if j.Status == JobPreviewed {
			return ImportPreview{}, err
		}
		return ImportPreview{}, i.finishFailedParse(tx, id, now, "YUNSHU_CSV_PARSE_FAILED", false, err)
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return ImportPreview{}, err
	}
	failureJSON, err := json.Marshal(failures)
	if err != nil {
		return ImportPreview{}, err
	}
	if _, err = tx.Exec(`INSERT INTO import_job_preview VALUES(?,?,?,?,?,?)`, p.PreviewID, id, j.AttemptID, fingerprint, string(raw), string(failureJSON)); err != nil {
		return ImportPreview{}, err
	}
	if err = setPreviewCounts(tx, j, p); err != nil {
		return ImportPreview{}, err
	}
	if _, err = tx.Exec(`UPDATE import_attempt SET finished_at=? WHERE attempt_id=? AND finished_at IS NULL`, nowText(i.store.now()), j.AttemptID); err != nil {
		return ImportPreview{}, err
	}
	if err = jobAudit(tx, id, "previewed", now); err != nil {
		return ImportPreview{}, err
	}
	if err = tx.Commit(); err != nil {
		return ImportPreview{}, err
	}
	i.store.bumpWriteEpochLocked()
	return p, nil
}

func setPreviewCounts(tx *sql.Tx, j ImportJob, p ImportPreview) error {
	accepted, pending := 0, 0
	for _, d := range p.Drafts {
		if d.Entry.Status == "confirmed" {
			accepted++
		} else {
			pending++
		}
	}
	// All valid drafts are still persisted in the immutable preview. Its
	// duplicate count is a hint; commit rechecks against the write snapshot.
	dup := min(p.DuplicateCount, len(p.Drafts))
	fromPending := min(pending, dup)
	pending -= fromPending
	accepted -= dup - fromPending
	_, err := tx.Exec(`UPDATE import_job SET status='previewed',row_count=?,accepted_count=?,pending_count=?,duplicate_count=?,error_count=? WHERE import_job_id=?`, len(p.Drafts)+len(p.Failures), accepted, pending, dup, len(p.Failures), j.ID)
	return err
}

func (i *Importer) finishFailedParse(tx *sql.Tx, id, now, code string, retryable bool, cause error) error {
	if _, err := tx.Exec(`UPDATE import_job SET status='failed',finished_at=?,error_code=?,retryable=? WHERE import_job_id=?`, now, code, retryable, id); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE import_attempt SET finished_at=?,error_code=?,retryable=? WHERE attempt_id=(SELECT attempt_id FROM import_job WHERE import_job_id=?)`, now, code, retryable, id); err != nil {
		return err
	}
	if err := jobAudit(tx, id, "failed", now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	i.store.bumpWriteEpochLocked()
	return cause
}

func (i *Importer) CancelJob(id string) error {
	i.store.mu.Lock()
	defer i.store.mu.Unlock()
	tx, err := i.store.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	j, err := storedJob(tx, id)
	if err != nil {
		return err
	}
	if j.Status != JobCreated && j.Status != JobPreviewed {
		return ErrJobState
	}
	now := nowText(i.store.now())
	if _, err = tx.Exec(`UPDATE import_job SET status='cancelled',finished_at=? WHERE import_job_id=?`, now, id); err != nil {
		return err
	}
	if err = jobAudit(tx, id, "cancelled", now); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	i.store.bumpWriteEpochLocked()
	return nil
}

func readJSON[T any](row *sql.Row, dst *T) error {
	var raw string
	if err := row.Scan(&raw); err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), dst)
}

func (i *Importer) PreviewFailures(previewID string) ([]RowFailure, error) {
	var report []RowFailure
	err := readJSON(i.store.db.QueryRow(`SELECT failures FROM import_job_preview WHERE preview_id=?`, previewID), &report)
	return report, err
}

func (i *Importer) Preview(id string) (ImportPreview, error) {
	var p ImportPreview
	err := readJSON(i.store.db.QueryRow(`SELECT p.payload FROM import_job_preview p JOIN import_job j USING(import_job_id) WHERE preview_id=? AND j.attempt_id=p.attempt_id AND j.status IN ('previewed','committed','partially_committed')`, id), &p)
	return p, err
}

// Commit accepts only a frozen server-side preview ID. Strict jobs publish
// pending candidates; human approval/confirmation is a separate ReviewQueue transaction.
func (i *Importer) Commit(previewID, key string) (ImportResult, error) {
	r, _, err := i.commit(previewID, key)
	return r, err
}

func (i *Importer) commit(previewID, key string) (ImportResult, bool, error) {
	if strings.TrimSpace(key) == "" {
		return ImportResult{}, false, errors.New("YUNSHU_INVALID_ARGUMENT: idempotency key required")
	}
	i.store.mu.Lock()
	defer i.store.mu.Unlock()
	tx, err := i.store.db.Begin()
	if err != nil {
		return ImportResult{}, false, err
	}
	defer tx.Rollback()
	var jobID, attempt, raw string
	if err = tx.QueryRow(`SELECT import_job_id,attempt_id,payload FROM import_job_preview WHERE preview_id=?`, previewID).Scan(&jobID, &attempt, &raw); err != nil {
		return ImportResult{}, false, err
	}
	inputHash := digestJSON(previewID)
	if err = registerCommitKey(tx, jobID, key, inputHash); err != nil {
		return ImportResult{}, false, err
	}
	job, err := storedJob(tx, jobID)
	if err != nil {
		return ImportResult{}, false, err
	}
	if job.Status == JobCommitted || job.Status == JobPartiallyCommitted {
		var out ImportResult
		err = readJSON(tx.QueryRow(`SELECT receipt FROM import_job WHERE import_job_id=? AND committed_preview_id=?`, jobID, previewID), &out)
		if errors.Is(err, sql.ErrNoRows) {
			return out, false, ErrIdempotencyConflict
		}
		if err != nil {
			return out, false, err
		}
		out.Pending = job.PendingCount
		return out, true, tx.Commit()
	}
	if job.Status != JobPreviewed || job.AttemptID != attempt {
		return ImportResult{}, false, ErrJobState
	}
	var p ImportPreview
	if err = json.Unmarshal([]byte(raw), &p); err != nil {
		return ImportResult{}, false, err
	}
	now := nowText(i.store.now())
	if len(p.Drafts) == 0 && len(p.Failures) > 0 {
		out := ImportResult{FailureReport: p.Failures, EntryIDs: []string{}}
		return out, false, i.finishFailedParse(tx, jobID, now, "YUNSHU_NO_VALID_ROWS", false, nil)
	}
	out, err := commitCSV(tx, jobID, p, now)
	if err != nil {
		return ImportResult{}, false, err
	}
	if err = finishCommit(tx, jobID, now, p, out); err != nil {
		return ImportResult{}, false, err
	}
	if err = tx.Commit(); err != nil {
		return ImportResult{}, false, err
	}
	i.store.bumpWriteEpochLocked()
	return out, false, nil
}

func registerCommitKey(tx *sql.Tx, jobID, key, input string) error {
	if _, err := tx.Exec(`INSERT INTO import_job_commit_key VALUES(?,?,?) ON CONFLICT(idempotency_key) DO NOTHING`, key, jobID, input); err != nil {
		return err
	}
	var oldJob, oldInput string
	if err := tx.QueryRow(`SELECT import_job_id,input_hash FROM import_job_commit_key WHERE idempotency_key=?`, key).Scan(&oldJob, &oldInput); err != nil {
		return err
	}
	if oldJob != jobID || oldInput != input {
		return ErrIdempotencyConflict
	}
	return nil
}

func finishCommit(tx *sql.Tx, jobID, now string, p ImportPreview, out ImportResult) error {
	status := JobCommitted
	if len(p.Failures) > 0 {
		status = JobPartiallyCommitted
	}
	receipt, err := json.Marshal(out)
	if err != nil {
		return err
	}
	if _, err = tx.Exec(`UPDATE import_job SET status=?,finished_at=?,row_count=?,accepted_count=?,pending_count=?,duplicate_count=?,error_count=?,receipt=?,committed_preview_id=? WHERE import_job_id=?`, status, now, len(p.Drafts)+len(p.Failures), out.Imported-out.Pending, out.Pending, out.Duplicates, len(p.Failures), string(receipt), p.PreviewID, jobID); err != nil {
		return err
	}
	return jobAudit(tx, jobID, status, now)
}

func (i *Importer) PreviewCSV(pathOrContent string) (ImportPreview, error) {
	content, err := readCSV(pathOrContent)
	if err != nil {
		return ImportPreview{}, err
	}
	return i.previewCSV(content)
}

// PreviewCSVFile is the explicit file-picker boundary; selected paths are
// always read as paths, even when their names contain commas or newlines.
func (i *Importer) PreviewCSVFile(path string) (ImportPreview, error) {
	content, err := readCSVFile(path)
	if err != nil {
		return ImportPreview{}, err
	}
	return i.previewCSV(content)
}

func (i *Importer) previewCSV(content string) (ImportPreview, error) {
	i.mu.Lock()
	source, mapping := i.sourceID, i.mapping
	i.mu.Unlock()
	sum := hashText(content)
	if source == "" {
		source = "src_csv_" + sum
	}
	j, err := i.beginJob(JobCapture{SourceID: source, Kind: "csv", ContentHash: "sha256:" + sum, Size: int64(len(content))}, true)
	if err != nil {
		return ImportPreview{}, err
	}
	p, err := i.parse(j.ID, content, mapping, true)
	// A concurrent commit, or a different mapping on re-import, still resolves
	// to the committed preview at the legacy adapter boundary.
	current, lookupErr := i.Job(j.ID)
	if lookupErr != nil {
		return ImportPreview{}, lookupErr
	}
	if current.Status == JobCommitted || current.Status == JobPartiallyCommitted {
		err = readJSON(i.store.db.QueryRow(`SELECT p.payload FROM import_job j JOIN import_job_preview p ON p.preview_id=j.committed_preview_id WHERE j.import_job_id=?`, j.ID), &p)
		p.DuplicateCount = len(p.Drafts)
	}
	return p, err
}

func (i *Importer) CommitImport(batch ImportPreview) (ImportResult, error) {
	out, replayed, err := i.commit(batch.PreviewID, "legacy:"+batch.PreviewID)
	if err != nil {
		return ImportResult{}, fmt.Errorf("commit CSV preview: %w", err)
	}
	if replayed {
		out.Duplicates += out.Imported
		out.Imported, out.Pending = 0, 0
		out.EntryIDs = []string{}
	}
	return out, nil
}
