package desktop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
)

// AttachRemoteURLRequest describes a remote URL evidence request from the desktop UI.
type AttachRemoteURLRequest struct {
	EntityType   string `json:"entity_type"`
	EntityID     string `json:"entity_id"`
	Role         string `json:"role"`
	URL          string `json:"url"`
	Mode         string `json:"mode,omitempty"` // "archive" (default) | "link"
	Provider     string `json:"provider,omitempty"`
	Caption      string `json:"caption,omitempty"`
	SortOrder    int    `json:"sort_order,omitempty"`
	OrigFilename string `json:"orig_filename,omitempty"`
}

// StoreArchiveResult summarizes a completed .ysarchive.zip export bundle.
type StoreArchiveResult struct {
	ArchiveFile     string           `json:"archive_file"`
	ArchivePath     string           `json:"archive_path"`
	CreatedAt       string           `json:"created_at"`
	ArchiveBytes    int64            `json:"archive_bytes"`
	ArchiveSHA256   string           `json:"archive_sha256"`
	DBBytes         int64            `json:"db_bytes"`
	DBSHA256        string           `json:"db_sha256"`
	SchemaVersion   int              `json:"schema_version"`
	AttachmentCount int              `json:"attachment_count"`
	RowCounts       map[string]int64 `json:"row_counts"`
	AuditHeadHash   string           `json:"audit_head_hash,omitempty"`
}

// StoreArchiveVerifyResult summarizes verification of a .ysarchive.zip bundle.
type StoreArchiveVerifyResult struct {
	ArchiveFile     string           `json:"archive_file"`
	ArchivePath     string           `json:"archive_path"`
	OK              bool             `json:"ok"`
	IntegrityCheck  string           `json:"integrity_check"`
	ForeignKeyCheck string           `json:"foreign_key_check"`
	AuditChainValid bool             `json:"audit_chain_valid"`
	AuditEventCount int              `json:"audit_event_count"`
	AuditHeadHash   string           `json:"audit_head_hash,omitempty"`
	DBSHA256        string           `json:"db_sha256"`
	DBBytes         int64            `json:"db_bytes"`
	SchemaVersion   int              `json:"schema_version"`
	AttachmentCount int              `json:"attachment_count"`
	RowCounts       map[string]int64 `json:"row_counts"`
	CheckedAt       string           `json:"checked_at"`
}

// StoreArchiveListItem describes one .ysarchive.zip bundle in the managed archive directory.
type StoreArchiveListItem struct {
	ArchiveFile string `json:"archive_file"`
	ArchivePath string `json:"archive_path"`
	Bytes       int64  `json:"bytes"`
	ModTime     string `json:"mod_time"`
}

// StoreArchiveRestoreResult reports the outcome of a verified .ysarchive.zip restore.
type StoreArchiveRestoreResult struct {
	ArchiveFile     string           `json:"archive_file"`
	ArchivePath     string           `json:"archive_path"`
	PreRestoreDir   string           `json:"pre_restore_dir"`
	SchemaVersion   int              `json:"schema_version"`
	AttachmentCount int              `json:"attachment_count"`
	AuditEventCount int              `json:"audit_event_count"`
	RowCounts       map[string]int64 `json:"row_counts"`
	RestoredAt      string           `json:"restored_at"`
}

// AttachAttachment sanitizes, stores, and links an attachment in the real dataset.
func (s *Service) AttachAttachment(req app.AttachRequest) (app.AttachmentItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.AttachmentItem{}, errDemoReadOnly("上传附件")
	}
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).AttachFile, req)
}

// ListAttachments returns active attachments for (entityType, entityID).
func (s *Service) ListAttachments(entityType, entityID string) ([]app.AttachmentItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []app.AttachmentItem{}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return nil, err
	}
	return a.ListAttachments(context.Background(), entityType, entityID)
}

// ListEntityAttachmentSummaries returns grouped active attachment summaries keyed by entity_id
// for entityType, or an empty map in demo mode.
func (s *Service) ListEntityAttachmentSummaries(entityType string) (map[string]store.EntityAttachmentSummary, error) {
	if s.rt.Dataset() == DatasetDemo {
		return map[string]store.EntityAttachmentSummary{}, nil
	}
	st, err := s.rt.Store()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, errStoreNotReady()
	}
	summaries, err := st.ListEntityAttachmentSummaries(context.Background(), entityType)
	if err != nil {
		if errors.Is(err, store.ErrAttachmentInvalid) {
			return nil, app.NewError(model.CodeInvalidArgument, false, err.Error())
		}
		return nil, app.MapError(err)
	}
	if summaries == nil {
		return map[string]store.EntityAttachmentSummary{}, nil
	}
	return summaries, nil
}

// ReadAttachmentDataURL returns a data URL for an active attachment link (or its thumbnail).
func (s *Service) ReadAttachmentDataURL(linkID string, thumb bool) (app.AttachmentDataURL, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.AttachmentDataURL{}, app.NewError(app.CodeNotFound, false, "演示数据模式不包含本地附件文件")
	}
	a, err := s.ReadApp()
	if err != nil {
		return app.AttachmentDataURL{}, err
	}
	return a.ReadAttachmentDataURL(context.Background(), linkID, thumb)
}

// RemoveAttachment soft-removes an active attachment link in the real dataset.
func (s *Service) RemoveAttachment(linkID string) (app.AttachmentItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.AttachmentItem{}, errDemoReadOnly("移除附件")
	}
	a, err := s.WriteApp()
	if err != nil {
		return app.AttachmentItem{}, err
	}
	return a.RemoveAttachment(context.Background(), linkID, "user", "desktop-user", "desktop", "")
}

func mapStoreAttachmentError(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, store.ErrAttachmentInvalid):
		return app.NewError(model.CodeInvalidArgument, false, err.Error())
	case errors.Is(err, store.ErrAttachmentNotFound):
		return app.NewError(model.CodeNotFound, false, err.Error())
	default:
		return app.MapError(err)
	}
}

func (s *Service) optionalRemoteProxyConfig() *netproxy.ProxyConfig {
	cfg, err := s.loadSyncProxyConfig()
	if err != nil {
		return nil
	}
	return &cfg
}

// AttachRemoteURL attaches remote URL evidence in either "archive" (SSRF-safe download
// into local content-addressed vault) or "link" (lightweight remote reference) mode.
func (s *Service) AttachRemoteURL(req AttachRemoteURLRequest) (store.AttachmentItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return store.AttachmentItem{}, errDemoReadOnly("附加远程凭证")
	}
	st, err := s.rt.Store()
	if err != nil {
		return store.AttachmentItem{}, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return store.AttachmentItem{}, errStoreNotReady()
	}
	item, err := st.AttachRemoteURL(context.Background(), store.AttachRemoteURLInput{
		EntityType:   req.EntityType,
		EntityID:     req.EntityID,
		Role:         req.Role,
		URL:          req.URL,
		Mode:         req.Mode,
		Provider:     req.Provider,
		Caption:      req.Caption,
		SortOrder:    req.SortOrder,
		OrigFilename: req.OrigFilename,
		Actor: store.AuditActor{
			ActorID:    "desktop-user",
			ActorType:  "user",
			Entrypoint: "webview",
		},
		ProxyConfig: s.optionalRemoteProxyConfig(),
	})
	if err != nil {
		return store.AttachmentItem{}, mapStoreAttachmentError(err)
	}
	return item, nil
}

// PromoteRemoteAttachment downloads and archives an existing remote_link attachment into the local vault.
func (s *Service) PromoteRemoteAttachment(linkID string) (store.AttachmentItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return store.AttachmentItem{}, errDemoReadOnly("转存远程凭证")
	}
	st, err := s.rt.Store()
	if err != nil {
		return store.AttachmentItem{}, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return store.AttachmentItem{}, errStoreNotReady()
	}
	item, err := st.PromoteRemoteAttachmentWithProxy(context.Background(), linkID, store.AuditActor{
		ActorID:    "desktop-user",
		ActorType:  "user",
		Entrypoint: "webview",
	}, s.optionalRemoteProxyConfig())
	if err != nil {
		return store.AttachmentItem{}, mapStoreAttachmentError(err)
	}
	return item, nil
}

// GetEntityMemo fetches the structured memo for (entityType, entityID), or nil if absent.
func (s *Service) GetEntityMemo(entityType, entityID string) (*app.EntityMemo, error) {
	if s.rt.Dataset() == DatasetDemo {
		return nil, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return nil, err
	}
	return a.GetEntityMemo(context.Background(), entityType, entityID)
}

// UpsertEntityMemo creates or updates structured metadata and markdown notes in the real dataset.
func (s *Service) UpsertEntityMemo(req app.EntityMemoUpsertRequest) (app.EntityMemo, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.EntityMemo{}, errDemoReadOnly("保存备注")
	}
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).UpsertEntityMemo, req)
}

// SearchEntityMemos searches persisted memos matching query.
func (s *Service) SearchEntityMemos(query string) ([]app.EntityMemo, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []app.EntityMemo{}, nil
	}
	return Query(s, (*app.App).SearchEntityMemos, query)
}

func hasPathTraversalSegment(raw string) bool {
	if strings.ContainsRune(raw, 0) {
		return true
	}
	normalized := strings.ReplaceAll(raw, "\\", "/")
	for _, seg := range strings.Split(normalized, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

func resolveArchiveDestDir(dbPath, destDir string) (string, error) {
	trimmed := strings.TrimSpace(destDir)
	if trimmed == "" {
		return store.DefaultArchiveDir(dbPath), nil
	}
	if hasPathTraversalSegment(trimmed) {
		return "", app.NewError(model.CodeInvalidArgument, false, "归档导出目录不允许包含路径穿越片段")
	}
	absDir, err := filepath.Abs(trimmed)
	if err != nil {
		return "", app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	if info, err := os.Lstat(absDir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return "", app.NewError(model.CodeInvalidArgument, false, "归档导出目录不能是符号链接")
		}
		if !info.IsDir() {
			return "", app.NewError(model.CodeInvalidArgument, false, "归档导出路径必须是目录")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	return absDir, nil
}

func resolveArchiveFilePath(archivePath string) (string, error) {
	trimmed := strings.TrimSpace(archivePath)
	if trimmed == "" {
		return "", app.NewError(model.CodeInvalidArgument, false, "归档文件路径不能为空")
	}
	if hasPathTraversalSegment(trimmed) {
		return "", app.NewError(model.CodeInvalidArgument, false, "归档文件路径不允许包含路径穿越片段")
	}
	absPath, err := filepath.Abs(trimmed)
	if err != nil {
		return "", app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	info, err := os.Lstat(absPath)
	if err != nil {
		return "", app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	if !info.Mode().IsRegular() {
		return "", app.NewError(model.CodeInvalidArgument, false, "归档路径必须是常规文件")
	}
	return absPath, nil
}

func hashRegularFile(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}

// ExportArchiveBundle exports a complete .ysarchive.zip archive containing yunshu.db,
// manifest.json, and all active attachments.
func (s *Service) ExportArchiveBundle(destDir string) (StoreArchiveResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return StoreArchiveResult{}, errDemoReadOnly("导出完整归档")
	}
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return StoreArchiveResult{}, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
		return StoreArchiveResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持完整归档导出")
	}
	targetDir, err := resolveArchiveDestDir(dbPath, destDir)
	if err != nil {
		return StoreArchiveResult{}, err
	}
	log := s.logs().Logger("store")
	m, err := st.ExportArchiveBundle(context.Background(), targetDir)
	if err != nil {
		log.Warn("store_archive_export_failed",
			slog.String("event", "store_archive_export_failed"),
			slog.String("error", err.Error()),
		)
		return StoreArchiveResult{}, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	archiveSHA, archiveBytes, err := hashRegularFile(m.Path)
	if err != nil {
		return StoreArchiveResult{}, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	rowCounts := maps.Clone(m.RowCounts)
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	attCount := len(m.AttachmentHashes)
	log.Info("store_archive_exported",
		slog.String("event", "store_archive_exported"),
		slog.String("file", filepath.Base(m.Path)),
		slog.Int64("archive_bytes", archiveBytes),
		slog.Int("attachment_count", attCount),
		slog.Int("schema_version", m.SchemaVersion),
	)
	return StoreArchiveResult{
		ArchiveFile:     filepath.Base(m.Path),
		ArchivePath:     m.Path,
		CreatedAt:       m.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
		ArchiveBytes:    archiveBytes,
		ArchiveSHA256:   archiveSHA,
		DBBytes:         m.Bytes,
		DBSHA256:        m.SHA256,
		SchemaVersion:   m.SchemaVersion,
		AttachmentCount: attCount,
		RowCounts:       rowCounts,
		AuditHeadHash:   m.AuditHeadHash,
	}, nil
}

// VerifyArchiveBundle validates zip-slip, manifest, DB SHA-256, integrity_check,
// foreign_key_check, audit hash chain, and every attachment entry's SHA-256.
func (s *Service) VerifyArchiveBundle(archivePath string) (StoreArchiveVerifyResult, error) {
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return StoreArchiveVerifyResult{}, errStoreNotReady()
	}
	if isMemoryPath(st.Path()) {
		return StoreArchiveVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持归档校验")
	}
	absPath, err := resolveArchiveFilePath(archivePath)
	if err != nil {
		return StoreArchiveVerifyResult{}, err
	}
	log := s.logs().Logger("store")
	rep, err := store.VerifyArchiveBundle(context.Background(), absPath)
	if err != nil {
		log.Warn("store_archive_verify_failed",
			slog.String("event", "store_archive_verify_failed"),
			slog.String("file", filepath.Base(absPath)),
			slog.String("error", err.Error()),
		)
		return StoreArchiveVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	rowCounts := maps.Clone(rep.RowCounts)
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	log.Info("store_archive_verified",
		slog.String("event", "store_archive_verified"),
		slog.String("file", rep.ArchiveFile),
		slog.Int("attachment_count", rep.AttachmentCount),
		slog.Int("audit_event_count", rep.AuditEventCount),
	)
	return StoreArchiveVerifyResult{
		ArchiveFile:     rep.ArchiveFile,
		ArchivePath:     rep.ArchivePath,
		OK:              rep.OK,
		IntegrityCheck:  rep.IntegrityCheck,
		ForeignKeyCheck: rep.ForeignKeyCheck,
		AuditChainValid: rep.AuditChainValid,
		AuditEventCount: rep.AuditEventCount,
		AuditHeadHash:   rep.AuditHeadHash,
		DBSHA256:        rep.DBSHA256,
		DBBytes:         rep.DBBytes,
		SchemaVersion:   rep.SchemaVersion,
		AttachmentCount: rep.AttachmentCount,
		RowCounts:       rowCounts,
		CheckedAt:       s.now().In(model.Shanghai).Format(time.RFC3339),
	}, nil
}

// ListArchiveBundles lists regular .ysarchive.zip bundles in the managed
// archives directory, newest first. Demo mode and in-memory stores return empty.
func (s *Service) ListArchiveBundles() ([]StoreArchiveListItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []StoreArchiveListItem{}, nil
	}
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return nil, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
		return []StoreArchiveListItem{}, nil
	}
	records, err := store.ListArchiveBundles(store.DefaultArchiveDir(dbPath))
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	out := make([]StoreArchiveListItem, 0, len(records))
	for _, rec := range records {
		out = append(out, StoreArchiveListItem{
			ArchiveFile: rec.ArchiveFile,
			ArchivePath: rec.ArchivePath,
			Bytes:       rec.Bytes,
			ModTime:     rec.ModTime.In(model.Shanghai).Format(time.RFC3339),
		})
	}
	return out, nil
}

// RestoreArchiveBundle verifies a .ysarchive.zip bundle end-to-end, writes a
// pre-restore SQLite checkpoint, installs verified attachments, and atomically
// replaces the live database.
func (s *Service) RestoreArchiveBundle(archivePath string) (StoreArchiveRestoreResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return StoreArchiveRestoreResult{}, errDemoReadOnly("恢复完整归档")
	}
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return StoreArchiveRestoreResult{}, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
		return StoreArchiveRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持归档恢复")
	}
	absPath, err := resolveArchiveFilePath(archivePath)
	if err != nil {
		return StoreArchiveRestoreResult{}, err
	}
	log := s.logs().Logger("store")
	rep, err := st.RestoreArchiveBundle(context.Background(), absPath)
	if err != nil {
		log.Warn("store_archive_restore_failed",
			slog.String("event", "store_archive_restore_failed"),
			slog.String("file", filepath.Base(absPath)),
			slog.String("error", err.Error()),
		)
		if errors.Is(err, store.ErrCheckpointBusy) {
			return StoreArchiveRestoreResult{}, app.NewError(model.CodeStorageBusy, true, err.Error())
		}
		return StoreArchiveRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	rowCounts := maps.Clone(rep.RowCounts)
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	log.Info("store_archive_restored",
		slog.String("event", "store_archive_restored"),
		slog.String("file", rep.ArchiveFile),
		slog.Int("attachment_count", rep.AttachmentCount),
		slog.String("pre_restore_dir", rep.PreRestoreDir),
	)
	return StoreArchiveRestoreResult{
		ArchiveFile:     rep.ArchiveFile,
		ArchivePath:     rep.ArchivePath,
		PreRestoreDir:   rep.PreRestoreDir,
		SchemaVersion:   rep.SchemaVersion,
		AttachmentCount: rep.AttachmentCount,
		AuditEventCount: rep.AuditEventCount,
		RowCounts:       rowCounts,
		RestoredAt:      s.now().In(model.Shanghai).Format(time.RFC3339),
	}, nil
}
