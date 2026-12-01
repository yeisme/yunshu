package store

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	maxArchiveManifestBytes = 4 << 20
	maxArchiveDBBytes       = 512 << 20
)

// ArchiveVerifyReport summarizes integrity, foreign-key, audit-chain, and attachment
// verification results for a .ysarchive.zip bundle.
type ArchiveVerifyReport struct {
	ArchiveFile      string            `json:"archive_file"`
	ArchivePath      string            `json:"archive_path"`
	OK               bool              `json:"ok"`
	IntegrityCheck   string            `json:"integrity_check"`
	ForeignKeyCheck  string            `json:"foreign_key_check"`
	AuditChainValid  bool              `json:"audit_chain_valid"`
	AuditEventCount  int               `json:"audit_event_count"`
	AuditHeadHash    string            `json:"audit_head_hash,omitempty"`
	DBSHA256         string            `json:"db_sha256"`
	DBBytes          int64             `json:"db_bytes"`
	SchemaVersion    int               `json:"schema_version"`
	RowCounts        map[string]int64  `json:"row_counts"`
	AttachmentCount  int               `json:"attachment_count"`
	AttachmentHashes map[string]string `json:"attachment_hashes"`
}

// DefaultArchiveDir returns the default archive directory alongside dbPath.
func DefaultArchiveDir(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), "archives")
}

// ExportArchiveBundle exports a self-contained .ysarchive.zip bundle containing:
//   - yunshu.db (consistent VACUUM INTO snapshot)
//   - manifest.json (schema version, row counts, DB SHA-256, audit head, attachment hashes)
//   - attachments/... (every active/referenced blob and thumbnail)
func (s *Store) ExportArchiveBundle(ctx context.Context, destDir string) (Manifest, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(destDir) == "" {
		return Manifest{}, errors.New("archive destination directory is required")
	}
	absDest, err := filepath.Abs(destDir)
	if err != nil {
		return Manifest{}, err
	}
	if err := ensureBackupDir(absDest); err != nil {
		return Manifest{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.checkpointTruncate(ctx); err != nil {
		return Manifest{}, err
	}

	stage, err := os.MkdirTemp(absDest, ".pending-archive-")
	if err != nil {
		return Manifest{}, err
	}
	defer os.RemoveAll(stage)

	snapPath := filepath.Join(stage, "yunshu.db")
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, snapPath); err != nil {
		return Manifest{}, fmt.Errorf("archive snapshot: %w", err)
	}
	if err := syncPrivateFile(snapPath); err != nil {
		return Manifest{}, err
	}

	m, err := inspectSnapshot(ctx, snapPath)
	if err != nil {
		return Manifest{}, err
	}
	m.SHA256, m.Bytes, err = fileDigest(snapPath)
	if err != nil {
		return Manifest{}, err
	}
	m.CreatedAt = s.now().UTC()
	m.AppVersion = BackupAppVersion
	m.File = "yunshu.db"

	attachmentFiles, attachmentHashes, err := s.collectSnapshotAttachments(ctx, snapPath)
	if err != nil {
		return Manifest{}, err
	}
	if len(attachmentHashes) > 0 {
		m.AttachmentHashes = attachmentHashes
	}

	zipStagePath := filepath.Join(stage, "bundle.ysarchive.zip")
	if err := writeArchiveZip(zipStagePath, snapPath, m, attachmentFiles); err != nil {
		return Manifest{}, err
	}
	if err := syncPrivateFile(zipStagePath); err != nil {
		return Manifest{}, err
	}

	finalPath, err := publishArchiveZip(absDest, zipStagePath, m.CreatedAt)
	if err != nil {
		return Manifest{}, err
	}
	m.Path = finalPath
	return m, nil
}

type archiveEntryBytes struct {
	ArchivePath string
	Data        []byte
}

func (s *Store) collectSnapshotAttachments(ctx context.Context, snapPath string) ([]archiveEntryBytes, map[string]string, error) {
	db, err := sql.Open("sqlite", sqliteFileURI(snapPath, "mode=ro&immutable=1"))
	if err != nil {
		return nil, nil, err
	}
	defer db.Close()

	var hasAttachments bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='attachment_blob')`).Scan(&hasAttachments); err != nil {
		return nil, nil, err
	}
	if !hasAttachments {
		return nil, nil, nil
	}

	rows, err := db.QueryContext(ctx, `
		SELECT DISTINCT b.rel_path, b.thumb_rel_path
		FROM attachment_blob b
		WHERE EXISTS (
			SELECT 1 FROM attachment_link l
			WHERE l.blob_id = b.blob_id AND l.removed_at IS NULL
		)
		ORDER BY b.rel_path ASC`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	type relPair struct {
		rel   string
		thumb string
	}
	var pairs []relPair
	for rows.Next() {
		var p relPair
		if err := rows.Scan(&p.rel, &p.thumb); err != nil {
			return nil, nil, err
		}
		pairs = append(pairs, p)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	if len(pairs) == 0 {
		return nil, nil, nil
	}

	root, err := s.attachmentsRoot()
	if err != nil {
		return nil, nil, err
	}

	seen := make(map[string]struct{}, len(pairs)*2)
	entries := make([]archiveEntryBytes, 0, len(pairs)*2)
	hashes := make(map[string]string, len(pairs)*2)

	addRel := func(rel string) error {
		archivePath := "attachments/" + rel
		if _, ok := seen[archivePath]; ok {
			return nil
		}
		data, err := readPrivateVaultFile(root, rel)
		if err != nil {
			return fmt.Errorf("read attachment %s: %w", rel, err)
		}
		sum := sha256.Sum256(data)
		seen[archivePath] = struct{}{}
		hashes[archivePath] = hex.EncodeToString(sum[:])
		entries = append(entries, archiveEntryBytes{
			ArchivePath: archivePath,
			Data:        data,
		})
		return nil
	}

	for _, p := range pairs {
		if err := addRel(p.rel); err != nil {
			return nil, nil, err
		}
		if p.thumb != "" {
			if err := addRel(p.thumb); err != nil {
				return nil, nil, err
			}
		}
	}

	sort.Slice(entries, func(i, j int) bool {
		return entries[i].ArchivePath < entries[j].ArchivePath
	})
	return entries, hashes, nil
}

func writeArchiveZip(destZip, snapPath string, m Manifest, attachments []archiveEntryBytes) error {
	f, err := os.OpenFile(destZip, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	zw := zip.NewWriter(f)
	closeAll := func(err error) error {
		return errors.Join(err, zw.Close(), f.Close())
	}

	// 1. manifest.json
	manifestRaw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return closeAll(err)
	}
	manifestRaw = append(manifestRaw, '\n')
	if err := writeZipBytes(zw, "manifest.json", manifestRaw, m.CreatedAt); err != nil {
		return closeAll(err)
	}

	// 2. yunshu.db
	if err := writeZipFile(zw, "yunshu.db", snapPath, m.CreatedAt); err != nil {
		return closeAll(err)
	}

	// 3. attachments/...
	for _, att := range attachments {
		if err := writeZipBytes(zw, att.ArchivePath, att.Data, m.CreatedAt); err != nil {
			return closeAll(err)
		}
	}

	if err := zw.Close(); err != nil {
		return errors.Join(err, f.Close())
	}
	return f.Close()
}

func writeZipBytes(zw *zip.Writer, name string, data []byte, modTime time.Time) error {
	hdr := &zip.FileHeader{
		Name:     name,
		Method:   zip.Deflate,
		Modified: modTime,
	}
	hdr.SetMode(0600)
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func writeZipFile(zw *zip.Writer, name, srcPath string, modTime time.Time) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()
	hdr := &zip.FileHeader{
		Name:     name,
		Method:   zip.Deflate,
		Modified: modTime,
	}
	hdr.SetMode(0600)
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, src)
	return err
}

func publishArchiveZip(destDir, stageZip string, createdAt time.Time) (string, error) {
	base := fmt.Sprintf("yunshu-archive-%s", createdAt.Format("20060102-150405"))
	for n := 0; ; n++ {
		name := base + ".ysarchive.zip"
		if n > 0 {
			name = fmt.Sprintf("%s-%d.ysarchive.zip", base, n)
		}
		target := filepath.Join(destDir, name)
		err := os.Link(stageZip, target)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		if err := syncDir(destDir); err != nil {
			return "", err
		}
		return target, nil
	}
}

func validateZipEntryName(stageDir, rawName string) error {
	if rawName == "" || strings.ContainsRune(rawName, 0) || strings.ContainsRune(rawName, '\\') || strings.HasPrefix(rawName, "/") {
		return fmt.Errorf("invalid archive entry path: %q", rawName)
	}
	cleanSlash := strings.TrimSuffix(rawName, "/")
	if cleanSlash == "" {
		return fmt.Errorf("invalid archive entry path: %q", rawName)
	}
	for _, seg := range strings.Split(cleanSlash, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return fmt.Errorf("archive zip-slip path rejected: %q", rawName)
		}
	}
	joined := filepath.Clean(filepath.Join(stageDir, filepath.FromSlash(cleanSlash)))
	rel, err := filepath.Rel(stageDir, joined)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("archive zip-slip path escapes staging root: %q", rawName)
	}
	return nil
}

// VerifyArchiveBundle validates a .ysarchive.zip archive end-to-end:
//   - Zip-slip, symlink, and duplicate-entry guards on all zip members
//   - manifest.json schema and field validation
//   - yunshu.db SHA-256 + byte count + PRAGMA integrity_check + PRAGMA foreign_key_check
//   - Full audit_events hash chain verification
//   - Exact SHA-256 verification of every listed attachment entry
func VerifyArchiveBundle(ctx context.Context, archivePath string) (ArchiveVerifyReport, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	trimmed := strings.TrimSpace(archivePath)
	if trimmed == "" {
		return ArchiveVerifyReport{}, errors.New("archive path is required")
	}
	absPath, err := filepath.Abs(trimmed)
	if err != nil {
		return ArchiveVerifyReport{}, err
	}
	info, err := os.Lstat(absPath)
	if err != nil {
		return ArchiveVerifyReport{}, err
	}
	if !info.Mode().IsRegular() {
		return ArchiveVerifyReport{}, fmt.Errorf("archive path must be a regular file: %s", absPath)
	}

	zr, err := zip.OpenReader(absPath)
	if err != nil {
		return ArchiveVerifyReport{}, fmt.Errorf("open archive zip: %w", err)
	}
	defer zr.Close()

	stageDir, err := os.MkdirTemp("", ".yunshu-archive-verify-")
	if err != nil {
		return ArchiveVerifyReport{}, err
	}
	defer os.RemoveAll(stageDir)
	if err := os.Chmod(stageDir, 0700); err != nil {
		return ArchiveVerifyReport{}, err
	}

	entryMap := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		if err := validateZipEntryName(stageDir, f.Name); err != nil {
			return ArchiveVerifyReport{}, err
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return ArchiveVerifyReport{}, fmt.Errorf("archive symlink entry forbidden: %q", f.Name)
		}
		if _, dup := entryMap[f.Name]; dup {
			return ArchiveVerifyReport{}, fmt.Errorf("duplicate archive entry: %q", f.Name)
		}
		entryMap[f.Name] = f
	}

	manifestZF, ok := entryMap["manifest.json"]
	if !ok || manifestZF.FileInfo().IsDir() {
		return ArchiveVerifyReport{}, errors.New("archive missing manifest.json")
	}
	dbZF, ok := entryMap["yunshu.db"]
	if !ok || dbZF.FileInfo().IsDir() {
		return ArchiveVerifyReport{}, errors.New("archive missing yunshu.db")
	}

	manifestRaw, err := readZipEntryBounded(manifestZF, maxArchiveManifestBytes)
	if err != nil {
		return ArchiveVerifyReport{}, fmt.Errorf("read manifest.json: %w", err)
	}
	var m Manifest
	if err := json.Unmarshal(manifestRaw, &m); err != nil {
		return ArchiveVerifyReport{}, fmt.Errorf("parse manifest.json: %w", err)
	}
	hashBytes, err := hex.DecodeString(m.SHA256)
	if err != nil || len(hashBytes) != sha256.Size || m.SchemaVersion < 1 || m.CreatedAt.IsZero() || m.AppVersion == "" || m.Bytes <= 0 || m.RowCounts == nil || m.File != "yunshu.db" {
		return ArchiveVerifyReport{}, errors.New("invalid archive manifest")
	}
	if m.Bytes > maxArchiveDBBytes {
		return ArchiveVerifyReport{}, errors.New("archive database exceeds safety limit")
	}

	stagedDB := filepath.Join(stageDir, "yunshu.db")
	if err := extractAndVerifyZipFile(dbZF, stagedDB, m.Bytes, m.SHA256); err != nil {
		return ArchiveVerifyReport{}, fmt.Errorf("yunshu.db: %w", err)
	}

	actual, err := inspectSnapshot(ctx, stagedDB)
	if err != nil {
		return ArchiveVerifyReport{}, err
	}
	if actual.SchemaVersion != m.SchemaVersion || actual.AuditHeadHash != m.AuditHeadHash || !maps.Equal(actual.RowCounts, m.RowCounts) {
		return ArchiveVerifyReport{}, errors.New("archive database schema version, row counts, or audit head do not match manifest")
	}

	auditCount, auditHead, err := verifyStagedAuditChain(ctx, stagedDB)
	if err != nil {
		return ArchiveVerifyReport{}, err
	}

	verifiedHashes := make(map[string]string, len(m.AttachmentHashes))
	for attPath, expectedHex := range m.AttachmentHashes {
		if !strings.HasPrefix(attPath, "attachments/") {
			return ArchiveVerifyReport{}, fmt.Errorf("invalid attachment path in manifest: %q", attPath)
		}
		zf, ok := entryMap[attPath]
		if !ok || zf.FileInfo().IsDir() {
			return ArchiveVerifyReport{}, fmt.Errorf("archive missing listed attachment %q", attPath)
		}
		gotHex, err := hashZipEntryBounded(zf, MaxAttachmentBytes)
		if err != nil {
			return ArchiveVerifyReport{}, fmt.Errorf("attachment %q: %w", attPath, err)
		}
		if gotHex != expectedHex {
			return ArchiveVerifyReport{}, fmt.Errorf("attachment %q sha256 mismatch: got %s, want %s", attPath, gotHex, expectedHex)
		}
		verifiedHashes[attPath] = gotHex
	}

	for name, zf := range entryMap {
		if strings.HasPrefix(name, "attachments/") && !zf.FileInfo().IsDir() {
			if _, listed := m.AttachmentHashes[name]; !listed {
				return ArchiveVerifyReport{}, fmt.Errorf("archive contains unlisted attachment %q", name)
			}
		}
	}

	rowCounts := maps.Clone(actual.RowCounts)
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	return ArchiveVerifyReport{
		ArchiveFile:      filepath.Base(absPath),
		ArchivePath:      absPath,
		OK:               true,
		IntegrityCheck:   "ok",
		ForeignKeyCheck:  "ok",
		AuditChainValid:  true,
		AuditEventCount:  auditCount,
		AuditHeadHash:    auditHead,
		DBSHA256:         m.SHA256,
		DBBytes:          m.Bytes,
		SchemaVersion:    actual.SchemaVersion,
		RowCounts:        rowCounts,
		AttachmentCount:  len(verifiedHashes),
		AttachmentHashes: verifiedHashes,
	}, nil
}

func readZipEntryBounded(zf *zip.File, maxBytes int64) ([]byte, error) {
	rc, err := zf.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	raw, err := io.ReadAll(io.LimitReader(rc, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("entry %q exceeds %d bytes", zf.Name, maxBytes)
	}
	return raw, nil
}

func extractAndVerifyZipFile(zf *zip.File, dest string, expectedBytes int64, expectedSHA string) error {
	rc, err := zf.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, copyErr := io.Copy(io.MultiWriter(out, h), io.LimitReader(rc, expectedBytes+1))
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if n != expectedBytes {
		return fmt.Errorf("byte count mismatch: got %d, want %d", n, expectedBytes)
	}
	if gotSHA := hex.EncodeToString(h.Sum(nil)); gotSHA != expectedSHA {
		return fmt.Errorf("sha256 mismatch: got %s, want %s", gotSHA, expectedSHA)
	}
	return nil
}

func hashZipEntryBounded(zf *zip.File, maxBytes int64) (string, error) {
	rc, err := zf.Open()
	if err != nil {
		return "", err
	}
	defer rc.Close()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(rc, maxBytes+1))
	if err != nil {
		return "", err
	}
	if n > maxBytes {
		return "", fmt.Errorf("exceeds %d bytes", maxBytes)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func isCanonicalHashedAuditAction(action string) bool {
	for _, prefix := range []string{
		"entry.", "category.", "rule.", "subscription.", "goal.", "venture.", "account.",
		"anomaly.", "amortization.", "investment.", "confirmation.",
		"attachment.", "entity_memo.",
	} {
		if strings.HasPrefix(action, prefix) {
			return true
		}
	}
	return false
}

func verifyStagedAuditChain(ctx context.Context, dbPath string) (int, string, error) {
	db, err := sql.Open("sqlite", sqliteFileURI(dbPath, "mode=ro&immutable=1"))
	if err != nil {
		return 0, "", err
	}
	defer db.Close()

	rows, err := db.QueryContext(ctx, `
		SELECT audit_id, trace_id, actor_id, actor_type, entrypoint, action,
		       permission_used, resource_refs, evidence_refs,
		       coalesce(idempotency_key, ''), coalesce(expected_revision, 0),
		       coalesce(before_hash, ''), coalesce(after_hash, ''),
		       coalesce(prev_event_hash, ''), event_hash, occurred_at
		FROM audit_events
		ORDER BY rowid ASC`)
	if err != nil {
		return 0, "", fmt.Errorf("audit_events query: %w", err)
	}
	defer rows.Close()

	count := 0
	var expectedPrev string
	for rows.Next() {
		var p canonicalAuditPayload
		var refsRaw, evRaw, eventHash string
		if err := rows.Scan(
			&p.AuditID, &p.TraceID, &p.ActorID, &p.ActorType, &p.Entrypoint, &p.Action,
			&p.PermissionUsed, &refsRaw, &evRaw,
			&p.IdempotencyKey, &p.ExpectedRevision,
			&p.BeforeHash, &p.AfterHash,
			&p.PrevEventHash, &eventHash, &p.OccurredAt,
		); err != nil {
			return 0, "", err
		}
		if err := json.Unmarshal([]byte(refsRaw), &p.ResourceRefs); err != nil {
			return 0, "", fmt.Errorf("audit %s resource_refs: %w", p.AuditID, err)
		}
		if err := json.Unmarshal([]byte(evRaw), &p.EvidenceRefs); err != nil {
			return 0, "", fmt.Errorf("audit %s evidence_refs: %w", p.AuditID, err)
		}
		if p.ResourceRefs == nil {
			p.ResourceRefs = []string{}
		}
		if p.EvidenceRefs == nil {
			p.EvidenceRefs = []string{}
		}
		if count == 0 && p.PrevEventHash != "" {
			return 0, "", fmt.Errorf("audit_chain_broken: head %s has non-empty prev_event_hash", p.AuditID)
		}
		if count > 0 && p.PrevEventHash != expectedPrev {
			return 0, "", fmt.Errorf("audit_chain_broken: prev_event_hash mismatch at %s", p.AuditID)
		}
		if eventHash == "" {
			return 0, "", fmt.Errorf("audit_chain_broken: empty event_hash at %s", p.AuditID)
		}
		if isCanonicalHashedAuditAction(p.Action) {
			wantHash, err := canonicalAuditHash(p)
			if err != nil {
				return 0, "", err
			}
			if eventHash != wantHash {
				return 0, "", fmt.Errorf("audit_chain_broken: event_hash mismatch at %s", p.AuditID)
			}
		}
		expectedPrev = eventHash
		count++
	}
	if err := rows.Err(); err != nil {
		return 0, "", err
	}
	return count, expectedPrev, nil
}
