package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// --- attachments: list|add|inspect ---

func (r *completeRunner) cmdAttachments(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("attachments")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.attachmentsList(ctx, args[1:])
	case "add":
		return r.attachmentsAdd(ctx, args[1:])
	case "inspect":
		return r.attachmentsInspect(ctx, args[1:])
	default:
		r.usage("attachments")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 attachments 子命令"))
	}
}

func (r *completeRunner) attachmentsList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("attachments list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var entityType, entityID string
	fs.StringVar(&entityType, "entity-type", "", "entity type")
	fs.StringVar(&entityID, "entity-id", "", "entity ID")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("attachments") }); handled {
		return code
	}
	if fs.NArg() != 0 || strings.TrimSpace(entityType) == "" || strings.TrimSpace(entityID) == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "attachments list 需要 --entity-type 和 --entity-id"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	items, err := a.ListAttachments(ctx, entityType, entityID)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(map[string]any{"items": items, "total": len(items)}, "attachments.list", entityID)
	}
	for _, it := range items {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%d bytes\t%s\n", it.LinkID, it.Role, it.MimeType, it.ByteSize, it.OrigFilename)
	}
	fmt.Fprintf(r.stdout, "共 %d 个附件\n", len(items))
	return cli.ExitOK
}

func (r *completeRunner) attachmentsAdd(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("attachments add", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var entityType, entityID, role, filePath, caption, mimeType string
	var dry, yes bool
	fs.StringVar(&entityType, "entity-type", "", "entity type")
	fs.StringVar(&entityID, "entity-id", "", "entity ID")
	fs.StringVar(&role, "role", "receipt", "attachment role")
	fs.StringVar(&filePath, "file", "", "path to file")
	fs.StringVar(&caption, "caption", "", "caption")
	fs.StringVar(&mimeType, "mime-type", "", "mime type override")
	fs.BoolVar(&dry, "dry-run", false, "preview only")
	fs.BoolVar(&yes, "yes", false, "write")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("attachments") }); handled {
		return code
	}
	if fs.NArg() != 0 || strings.TrimSpace(entityType) == "" || strings.TrimSpace(entityID) == "" || strings.TrimSpace(filePath) == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "attachments add 需要 --entity-type、--entity-id 和 --file"))
	}
	cleanPath := filepath.Clean(filePath)
	rawBytes, err := os.ReadFile(cleanPath)
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("读取附件文件失败: %v", err)))
	}
	if dry || !yes {
		preview := map[string]any{
			"dry_run":       true,
			"action":        "attachment.add",
			"entity_type":   entityType,
			"entity_id":     entityID,
			"role":          role,
			"orig_filename": filepath.Base(cleanPath),
			"byte_size":     len(rawBytes),
		}
		if r.json {
			return r.emit(preview, "attachments.add; dry_run=true", entityID)
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将附加文件 %s（%d bytes）至 %s/%s。未落库。\n", filepath.Base(cleanPath), len(rawBytes), entityType, entityID)
		return cli.ExitOK
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	item, err := a.AttachFile(ctx, app.AttachRequest{
		EntityType:   entityType,
		EntityID:     entityID,
		Role:         role,
		Caption:      caption,
		OrigFilename: filepath.Base(cleanPath),
		MimeType:     mimeType,
		DataBase64:   base64.StdEncoding.EncodeToString(rawBytes),
		ActorType:    "user",
		ActorID:      "cli-user",
		Entrypoint:   "cli",
	})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(item, "attachments.add", item.LinkID, item.BlobID, entityID)
	}
	fmt.Fprintf(r.stdout, "附件 %s 已保存（blob=%s, sha256=%s, %d bytes）\n", item.LinkID, item.BlobID, item.SHA256, item.ByteSize)
	return cli.ExitOK
}

func (r *completeRunner) attachmentsInspect(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("attachments inspect", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var thumb bool
	fs.BoolVar(&thumb, "thumb", false, "inspect thumbnail")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"thumb": true}, func() { r.usage("attachments") }); handled {
		return code
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "attachments inspect 需要 <link-id>"))
	}
	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	res, err := a.ReadAttachmentDataURL(ctx, fs.Arg(0), thumb)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(res, "attachments.inspect", res.LinkID, res.BlobID)
	}
	fmt.Fprintf(r.stdout, "%s\tblob=%s\tmime=%s\tsize=%d\tsha256=%s\texif_stripped=%t\n",
		res.LinkID, res.BlobID, res.MimeType, res.ByteSize, res.SHA256, res.ExifStripped)
	return cli.ExitOK
}

// --- archive: candidates|export|purge|restore (CLI-only restore requiring --yes) ---

type archiveCandidatesSummary struct {
	RemovedAttachmentLinks int `json:"removed_attachment_links"`
	VoidedEntries          int `json:"voided_entries"`
	ArchivedAssets         int `json:"archived_assets"`
	ArchivedLiabilities    int `json:"archived_liabilities"`
	EndedSubscriptions     int `json:"ended_subscriptions"`
	SettledReimbursements  int `json:"settled_reimbursements"`
	TerminalGoals          int `json:"terminal_goals"`
}

func (r *completeRunner) cmdArchive(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args[:1]) {
		r.usage("archive")
		return cli.ExitOK
	}
	switch args[0] {
	case "candidates":
		return r.archiveCandidates(ctx, args[1:])
	case "export":
		return r.archiveExport(ctx, args[1:])
	case "purge":
		return r.archivePurge(ctx, args[1:])
	case "restore":
		return r.archiveRestore(ctx, args[1:])
	default:
		r.usage("archive")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 archive 子命令"))
	}
}

func (r *completeRunner) resolveDBPath() (string, error) {
	if strings.TrimSpace(r.dbPath) != "" {
		return r.dbPath, nil
	}
	return cli.DefaultDBPath()
}

func hasPathTraversal(raw string) bool {
	if strings.ContainsRune(raw, 0) {
		return true
	}
	for _, seg := range strings.Split(strings.ReplaceAll(raw, "\\", "/"), "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

func resolveSafeArchiveDir(dbPath, dir string) (string, error) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return store.DefaultArchiveDir(dbPath), nil
	}
	if hasPathTraversal(trimmed) {
		return "", app.NewError(app.CodeInvalidArgument, false, "归档目录不允许包含路径穿越片段")
	}
	absDir, err := filepath.Abs(trimmed)
	if err != nil {
		return "", app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	if info, err := os.Lstat(absDir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return "", app.NewError(app.CodeInvalidArgument, false, "归档目录必须是非符号链接的目录")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	return absDir, nil
}

func (r *completeRunner) archiveCandidates(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("archive candidates", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var dir string
	fs.StringVar(&dir, "dir", "", "archive directory")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("archive") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "archive candidates 不接受位置参数"))
	}
	_, st, closeFn, err := r.openWithStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	dbPath, _ := r.resolveDBPath()
	targetDir, err := resolveSafeArchiveDir(dbPath, dir)
	if err != nil {
		return r.fail(err)
	}
	bundles, err := store.ListArchiveBundles(targetDir)
	if err != nil {
		return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	summary, err := queryArchiveCandidates(ctx, st)
	if err != nil {
		return r.fail(err)
	}
	payload := map[string]any{
		"archive_dir":  targetDir,
		"bundles":      bundles,
		"candidates":   summary,
		"bundle_count": len(bundles),
	}
	if r.json {
		return r.emit(payload, "archive.candidates")
	}
	fmt.Fprintf(r.stdout, "归档目录 %s: 已有归档包 %d 个 | 已作废账目=%d | 已结清报销=%d | 已结束订阅=%d | 已移除附件=%d\n",
		targetDir, len(bundles), summary.VoidedEntries, summary.SettledReimbursements, summary.EndedSubscriptions, summary.RemovedAttachmentLinks)
	return cli.ExitOK
}

func queryArchiveCandidates(ctx context.Context, st *store.Store) (archiveCandidatesSummary, error) {
	var out archiveCandidatesSummary
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		countIfExists := func(table, query string, dst *int) error {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)`, table).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return nil
			}
			return tx.QueryRowContext(ctx, query).Scan(dst)
		}
		if err := countIfExists("attachment_link", `SELECT COUNT(*) FROM attachment_link WHERE removed_at IS NOT NULL`, &out.RemovedAttachmentLinks); err != nil {
			return err
		}
		if err := countIfExists("ledger_entries", `SELECT COUNT(*) FROM ledger_entries WHERE status = 'voided'`, &out.VoidedEntries); err != nil {
			return err
		}
		if err := countIfExists("assets", `SELECT COUNT(*) FROM assets WHERE archived_at IS NOT NULL`, &out.ArchivedAssets); err != nil {
			return err
		}
		if err := countIfExists("liabilities", `SELECT COUNT(*) FROM liabilities WHERE archived_at IS NOT NULL`, &out.ArchivedLiabilities); err != nil {
			return err
		}
		if err := countIfExists("subscriptions", `SELECT COUNT(*) FROM subscriptions WHERE lifecycle_status = 'ended'`, &out.EndedSubscriptions); err != nil {
			return err
		}
		if err := countIfExists("reimbursement_claim", `SELECT COUNT(*) FROM reimbursement_claim WHERE status IN ('settled','rejected','written_off')`, &out.SettledReimbursements); err != nil {
			return err
		}
		return countIfExists("goals", `SELECT COUNT(*) FROM goals WHERE status IN ('achieved','cancelled','converted')`, &out.TerminalGoals)
	})
	if err != nil {
		return archiveCandidatesSummary{}, app.MapError(err)
	}
	return out, nil
}

func (r *completeRunner) archiveExport(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("archive export", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var dir string
	var dry, yes bool
	fs.StringVar(&dir, "dir", "", "destination archive directory")
	fs.BoolVar(&dry, "dry-run", false, "preview only")
	fs.BoolVar(&yes, "yes", false, "confirm export")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("archive") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "archive export 不接受位置参数"))
	}
	dbPath, _ := r.resolveDBPath()
	targetDir, err := resolveSafeArchiveDir(dbPath, dir)
	if err != nil {
		return r.fail(err)
	}
	if dry {
		preview := map[string]any{
			"dry_run":     true,
			"action":      "archive.export",
			"archive_dir": targetDir,
		}
		if r.json {
			return r.emit(preview, "archive.export; dry_run=true")
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将导出完整归档包至 %s。未写入磁盘。\n", targetDir)
		return cli.ExitOK
	}
	_, st, closeFn, err := r.openWithStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	m, err := st.ExportArchiveBundle(ctx, targetDir)
	if err != nil {
		return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	archiveSHA, archiveBytes, err := archiveFileDigest(m.Path)
	if err != nil {
		return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	res := map[string]any{
		"archive_file":     filepath.Base(m.Path),
		"archive_path":     m.Path,
		"created_at":       m.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
		"archive_bytes":    archiveBytes,
		"archive_sha256":   archiveSHA,
		"db_bytes":         m.Bytes,
		"db_sha256":        m.SHA256,
		"schema_version":   m.SchemaVersion,
		"attachment_count": len(m.AttachmentHashes),
		"row_counts":       m.RowCounts,
		"audit_head_hash":  m.AuditHeadHash,
	}
	if r.json {
		return r.emit(res, "archive.export", filepath.Base(m.Path))
	}
	fmt.Fprintf(r.stdout, "ARCHIVE_EXPORTED %s (%d bytes, attachments=%d, sha256=%s)\n",
		m.Path, archiveBytes, len(m.AttachmentHashes), archiveSHA)
	return cli.ExitOK
}

func (r *completeRunner) archivePurge(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("archive purge", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var dir string
	var keep int
	var dry, yes bool
	fs.StringVar(&dir, "dir", "", "archive directory")
	fs.IntVar(&keep, "keep", 5, "number of newest archive bundles to keep")
	fs.BoolVar(&dry, "dry-run", false, "preview only")
	fs.BoolVar(&yes, "yes", false, "execute purge")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"dry-run": true, "yes": true}, func() { r.usage("archive") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "archive purge 不接受位置参数"))
	}
	if keep < 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--keep 必须 >= 1"))
	}
	dbPath, _ := r.resolveDBPath()
	targetDir, err := resolveSafeArchiveDir(dbPath, dir)
	if err != nil {
		return r.fail(err)
	}
	bundles, err := store.ListArchiveBundles(targetDir)
	if err != nil {
		return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	var toPurge, kept []store.ArchiveRecord
	if len(bundles) > keep {
		kept = bundles[:keep]
		toPurge = bundles[keep:]
	} else {
		kept = bundles
	}
	purgePaths := make([]string, 0, len(toPurge))
	for _, b := range toPurge {
		purgePaths = append(purgePaths, b.ArchivePath)
	}
	if dry || !yes {
		preview := map[string]any{
			"dry_run":     true,
			"action":      "archive.purge",
			"archive_dir": targetDir,
			"keep":        keep,
			"would_purge": purgePaths,
			"kept_count":  len(kept),
		}
		if r.json {
			return r.emit(preview, "archive.purge; dry_run=true")
		}
		fmt.Fprintf(r.stdout, "[DRY-RUN] 将保留最新 %d 个归档包，清理 %d 个过期归档包。未删除文件。\n", len(kept), len(purgePaths))
		return cli.ExitOK
	}
	purged := make([]string, 0, len(toPurge))
	for _, b := range toPurge {
		if err := os.Remove(b.ArchivePath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
		}
		purged = append(purged, b.ArchivePath)
	}
	res := map[string]any{
		"archive_dir":  targetDir,
		"keep":         keep,
		"purged_files": purged,
		"purged_count": len(purged),
		"kept_count":   len(kept),
	}
	if r.json {
		return r.emit(res, "archive.purge")
	}
	fmt.Fprintf(r.stdout, "ARCHIVE_PURGED removed=%d kept=%d\n", len(purged), len(kept))
	return cli.ExitOK
}

func (r *completeRunner) archiveRestore(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("archive restore", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var filePath string
	var yes bool
	fs.StringVar(&filePath, "file", "", "path to .ysarchive.zip bundle")
	fs.BoolVar(&yes, "yes", false, "confirm destructive database replace")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"yes": true}, func() { r.usage("archive") }); handled {
		return code
	}
	if !yes {
		return r.fail(app.NewError(app.CodePermissionDenied, false, "archive restore requires --yes because it replaces the database"))
	}
	if strings.TrimSpace(filePath) == "" && fs.NArg() == 1 {
		filePath = fs.Arg(0)
	} else if fs.NArg() > 0 && strings.TrimSpace(filePath) != "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "archive restore 参数过多"))
	}
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" || hasPathTraversal(trimmed) {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "archive restore 需要有效的 --file <archive.ysarchive.zip>"))
	}
	absPath, err := filepath.Abs(trimmed)
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	info, err := os.Lstat(absPath)
	if err != nil || !info.Mode().IsRegular() {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "归档文件不存在或不是常规文件"))
	}
	_, st, closeFn, err := r.openWithStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	rep, err := st.RestoreArchiveBundle(ctx, absPath)
	if err != nil {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
	}
	if r.json {
		return r.emit(rep, "archive.restore", rep.ArchiveFile)
	}
	fmt.Fprintf(r.stdout, "ARCHIVE_RESTORED %s target=%s pre_restore_dir=%s attachments=%d\n",
		rep.ArchiveFile, rep.RestoredPath, rep.PreRestoreDir, rep.AttachmentCount)
	return cli.ExitOK
}

func archiveFileDigest(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}
