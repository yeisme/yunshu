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
	"slices"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
)

func (r *completeRunner) cmdLedgerAttach(ctx context.Context, args []string) int {
	var entryID, rawURL, mode, role, provider, caption, entityType string
	var dry, yes bool
	return r.runFlags("ledger", "ledger attach", args, map[string]bool{"dry-run": true, "yes": true}, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&entryID, "entry", "", "entry")
		fs.StringVar(&entityType, "entity-type", "entry", "entity type")
		fs.StringVar(&rawURL, "url", "", "url")
		fs.StringVar(&mode, "mode", store.RemoteAttachModeArchive, "archive|link")
		fs.StringVar(&role, "role", "receipt", "role")
		fs.StringVar(&provider, "provider", "", "provider")
		fs.StringVar(&caption, "caption", "", "caption")
		fs.BoolVar(&dry, "dry-run", false, "dry")
		fs.BoolVar(&yes, "yes", false, "yes")
	}, func(*flag.FlagSet) int {
		if strings.TrimSpace(entryID) == "" || strings.TrimSpace(rawURL) == "" {
			return r.invalid("ledger attach 需要 --entry <id> 和 --url <url>")
		}
		if r.auth != nil && r.auth.Authenticated && !dry && !slices.Contains(r.auth.EffectiveScopes, "D") {
			return r.fail(app.NewError(app.CodePermissionDenied, false, "CLI 凭据缺少 D 级写权限，无法附加远程凭证"))
		}
		if dry {
			prev := map[string]any{"dry_run": true, "action": "ledger.attach", "entity_type": entityType, "entity_id": entryID, "url": rawURL, "mode": mode, "role": role, "provider": provider}
			return r.emitOrPrint(prev, "ledger.attach; dry_run=true", func() {
				fmt.Fprintf(r.stdout, "[DRY-RUN] 将以 %s 模式附加 %s 至 %s/%s。未落库。\n", mode, rawURL, entityType, entryID)
			}, entryID)
		}
		return r.withStore(func(_ *app.App, st *store.Store) int {
			var proxyCfg *netproxy.ProxyConfig
			if ps, pErr := r.openProxyStore(); pErr == nil {
				if cfg, lErr := ps.Load(); lErr == nil {
					proxyCfg = &cfg
				}
			}
			actor := store.AuditActor{ActorID: "cli-user", ActorType: "user", Entrypoint: "cli"}
			if r.auth != nil && r.auth.Authenticated && r.auth.Key != nil {
				actor.ActorType, actor.ActorID = "agent", r.auth.Key.KeyID
			}
			item, err := st.AttachRemoteURL(ctx, store.AttachRemoteURLInput{EntityType: entityType, EntityID: entryID, Role: role, URL: rawURL, Mode: mode, Provider: provider, Caption: caption, Actor: actor, ProxyConfig: proxyCfg})
			if errors.Is(err, store.ErrAttachmentInvalid) {
				err = app.NewError(app.CodeInvalidArgument, false, err.Error())
			}
			return r.reply(item, err, "ledger.attach", func() {
				fmt.Fprintf(r.stdout, "凭证 %s 已附加（mode=%s, provider=%s, url=%s）\n", item.LinkID, item.StorageMode, item.RemoteProvider, item.SourceURL)
			}, item.LinkID, item.BlobID, entryID)
		})
	})
}

func (r *completeRunner) cmdAttachments(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "attachments", args, map[string]subHandler{
		"list": func(ctx context.Context, a []string) int {
			var et, eid string
			return r.runFlags("attachments", "attachments list", a, nil, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&et, "entity-type", "", "type")
				fs.StringVar(&eid, "entity-id", "", "id")
			}, func(*flag.FlagSet) int {
				if strings.TrimSpace(et) == "" || strings.TrimSpace(eid) == "" {
					return r.invalid("attachments list 需要 --entity-type 和 --entity-id")
				}
				return r.withApp(func(ap *app.App) int {
					items, err := ap.ListAttachments(ctx, et, eid)
					return r.reply(map[string]any{"items": items, "total": len(items)}, err, "attachments.list", func() {
						for _, it := range items {
							fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%d bytes\t%s\n", it.LinkID, it.Role, it.MimeType, it.ByteSize, it.OrigFilename)
						}
						fmt.Fprintf(r.stdout, "共 %d 个附件\n", len(items))
					}, eid)
				})
			})
		},
		"add": func(ctx context.Context, a []string) int {
			var et, eid, role, filePath, caption, mimeType string
			var dry, yes bool
			return r.runFlags("attachments", "attachments add", a, map[string]bool{"dry-run": true, "yes": true}, 0, func(fs *flag.FlagSet) {
				fs.StringVar(&et, "entity-type", "", "type")
				fs.StringVar(&eid, "entity-id", "", "id")
				fs.StringVar(&role, "role", "receipt", "role")
				fs.StringVar(&filePath, "file", "", "file")
				fs.StringVar(&caption, "caption", "", "caption")
				fs.StringVar(&mimeType, "mime-type", "", "mime")
				fs.BoolVar(&dry, "dry-run", false, "dry")
				fs.BoolVar(&yes, "yes", false, "yes")
			}, func(*flag.FlagSet) int {
				if strings.TrimSpace(et) == "" || strings.TrimSpace(eid) == "" || strings.TrimSpace(filePath) == "" {
					return r.invalid("attachments add 需要 --entity-type、--entity-id 和 --file")
				}
				cleanPath := filepath.Clean(filePath)
				rawBytes, err := os.ReadFile(cleanPath)
				if err != nil {
					return r.invalid(fmt.Sprintf("读取附件文件失败: %v", err))
				}
				if dry || !yes {
					prev := map[string]any{"dry_run": true, "action": "attachment.add", "entity_type": et, "entity_id": eid, "role": role, "orig_filename": filepath.Base(cleanPath), "byte_size": len(rawBytes)}
					return r.emitOrPrint(prev, "attachments.add; dry_run=true", func() {
						fmt.Fprintf(r.stdout, "[DRY-RUN] 将附加文件 %s（%d bytes）至 %s/%s。未落库。\n", filepath.Base(cleanPath), len(rawBytes), et, eid)
					}, eid)
				}
				return r.withApp(func(ap *app.App) int {
					item, err := ap.AttachFile(ctx, app.AttachRequest{EntityType: et, EntityID: eid, Role: role, Caption: caption, OrigFilename: filepath.Base(cleanPath), MimeType: mimeType, DataBase64: base64.StdEncoding.EncodeToString(rawBytes), ActorType: "user", ActorID: "cli-user", Entrypoint: "cli"})
					return r.reply(item, err, "attachments.add", func() {
						fmt.Fprintf(r.stdout, "附件 %s 已保存（blob=%s, sha256=%s, %d bytes）\n", item.LinkID, item.BlobID, item.SHA256, item.ByteSize)
					}, item.LinkID, item.BlobID, eid)
				})
			})
		},
		"inspect": func(ctx context.Context, a []string) int {
			var thumb bool
			return r.runFlags("attachments", "attachments inspect", a, map[string]bool{"thumb": true}, 1, func(fs *flag.FlagSet) { fs.BoolVar(&thumb, "thumb", false, "thumb") }, func(fs *flag.FlagSet) int {
				return r.withApp(func(ap *app.App) int {
					res, err := ap.ReadAttachmentDataURL(ctx, fs.Arg(0), thumb)
					return r.reply(res, err, "attachments.inspect", func() {
						fmt.Fprintf(r.stdout, "%s\tblob=%s\tmime=%s\tsize=%d\tsha256=%s\texif_stripped=%t\n", res.LinkID, res.BlobID, res.MimeType, res.ByteSize, res.SHA256, res.ExifStripped)
					}, res.LinkID, res.BlobID)
				})
			})
		},
	})
}

type archiveCandidatesSummary struct {
	RemovedAttachmentLinks int `json:"removed_attachment_links"`
	VoidedEntries          int `json:"voided_entries"`
	ArchivedAssets         int `json:"archived_assets"`
	ArchivedLiabilities    int `json:"archived_liabilities"`
	EndedSubscriptions     int `json:"ended_subscriptions"`
	TerminalGoals          int `json:"terminal_goals"`
}

func (r *completeRunner) cmdArchive(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "archive", args, map[string]subHandler{
		"candidates": r.archiveCandidates, "export": r.archiveExport, "purge": r.archivePurge, "restore": r.archiveRestore,
	})
}

func (r *completeRunner) resolveDBPath() (string, error) {
	if strings.TrimSpace(r.dbPath) != "" {
		return r.dbPath, nil
	}
	return cli.DefaultDBPath()
}

func hasPathTraversal(raw string) bool {
	return strings.ContainsRune(raw, 0) || slices.Contains(strings.Split(strings.ReplaceAll(raw, "\\", "/"), "/"), "..")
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
	var dir string
	return r.runFlags("archive", "archive candidates", args, nil, 0, func(fs *flag.FlagSet) { fs.StringVar(&dir, "dir", "", "dir") }, func(*flag.FlagSet) int {
		return r.withStore(func(_ *app.App, st *store.Store) int {
			dbPath, _ := r.resolveDBPath()
			targetDir, err := resolveSafeArchiveDir(dbPath, dir)
			if err != nil {
				return r.fail(err)
			}
			bundles, err := store.ListArchiveBundles(targetDir)
			if err != nil {
				return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
			}
			var out archiveCandidatesSummary
			err = st.WithReadTx(ctx, func(tx *sql.Tx) error {
				for _, chk := range []struct {
					tbl, q string
					dst    *int
				}{
					{"attachment_link", `SELECT COUNT(*) FROM attachment_link WHERE removed_at IS NOT NULL`, &out.RemovedAttachmentLinks},
					{"ledger_entries", `SELECT COUNT(*) FROM ledger_entries WHERE status = 'voided'`, &out.VoidedEntries},
					{"assets", `SELECT COUNT(*) FROM assets WHERE archived_at IS NOT NULL`, &out.ArchivedAssets},
					{"liabilities", `SELECT COUNT(*) FROM liabilities WHERE archived_at IS NOT NULL`, &out.ArchivedLiabilities},
					{"subscriptions", `SELECT COUNT(*) FROM subscriptions WHERE lifecycle_status = 'ended'`, &out.EndedSubscriptions},
					{"goals", `SELECT COUNT(*) FROM goals WHERE status IN ('achieved','cancelled','converted')`, &out.TerminalGoals},
				} {
					var exists bool
					if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)`, chk.tbl).Scan(&exists); err != nil {
						return err
					}
					if exists {
						if err := tx.QueryRowContext(ctx, chk.q).Scan(chk.dst); err != nil {
							return err
						}
					}
				}
				return nil
			})
			return r.reply(map[string]any{"archive_dir": targetDir, "bundles": bundles, "candidates": out, "bundle_count": len(bundles)}, err, "archive.candidates", func() {
				fmt.Fprintf(r.stdout, "归档目录 %s: 已有归档包 %d 个 | 已作废账目=%d | 已结束订阅=%d | 已移除附件=%d\n", targetDir, len(bundles), out.VoidedEntries, out.EndedSubscriptions, out.RemovedAttachmentLinks)
			})
		})
	})
}

func (r *completeRunner) archiveExport(ctx context.Context, args []string) int {
	var dir string
	var dry, yes bool
	return r.runFlags("archive", "archive export", args, map[string]bool{"dry-run": true, "yes": true}, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&dir, "dir", "", "dir")
		fs.BoolVar(&dry, "dry-run", false, "dry")
		fs.BoolVar(&yes, "yes", false, "yes")
	}, func(*flag.FlagSet) int {
		dbPath, _ := r.resolveDBPath()
		targetDir, err := resolveSafeArchiveDir(dbPath, dir)
		if err != nil {
			return r.fail(err)
		}
		if dry {
			return r.emitOrPrint(map[string]any{"dry_run": true, "action": "archive.export", "archive_dir": targetDir}, "archive.export; dry_run=true", func() {
				fmt.Fprintf(r.stdout, "[DRY-RUN] 将导出完整归档包至 %s。未写入磁盘。\n", targetDir)
			})
		}
		return r.withStore(func(_ *app.App, st *store.Store) int {
			m, err := st.ExportArchiveBundle(ctx, targetDir)
			if err != nil {
				return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
			}
			sha, size, err := archiveFileDigest(m.Path)
			if err != nil {
				return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
			}
			res := map[string]any{"archive_file": filepath.Base(m.Path), "archive_path": m.Path, "created_at": m.CreatedAt.In(model.Shanghai).Format(time.RFC3339), "archive_bytes": size, "archive_sha256": sha, "db_bytes": m.Bytes, "db_sha256": m.SHA256, "schema_version": m.SchemaVersion, "attachment_count": len(m.AttachmentHashes), "row_counts": m.RowCounts, "audit_head_hash": m.AuditHeadHash}
			return r.emitOrPrint(res, "archive.export", func() {
				fmt.Fprintf(r.stdout, "ARCHIVE_EXPORTED %s (%d bytes, attachments=%d, sha256=%s)\n", m.Path, size, len(m.AttachmentHashes), sha)
			}, filepath.Base(m.Path))
		})
	})
}

func (r *completeRunner) archivePurge(_ context.Context, args []string) int {
	var dir string
	var keep int
	var dry, yes bool
	return r.runFlags("archive", "archive purge", args, map[string]bool{"dry-run": true, "yes": true}, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&dir, "dir", "", "dir")
		fs.IntVar(&keep, "keep", 5, "keep")
		fs.BoolVar(&dry, "dry-run", false, "dry")
		fs.BoolVar(&yes, "yes", false, "yes")
	}, func(*flag.FlagSet) int {
		if keep < 1 {
			return r.invalid("archive purge 参数无效（--keep >= 1）")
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
		kept, toPurge := bundles, []store.ArchiveRecord(nil)
		if len(bundles) > keep {
			kept, toPurge = bundles[:keep], bundles[keep:]
		}
		purgePaths := make([]string, 0, len(toPurge))
		for _, b := range toPurge {
			purgePaths = append(purgePaths, b.ArchivePath)
		}
		if dry || !yes {
			return r.emitOrPrint(map[string]any{"dry_run": true, "action": "archive.purge", "archive_dir": targetDir, "keep": keep, "would_purge": purgePaths, "kept_count": len(kept)}, "archive.purge; dry_run=true", func() {
				fmt.Fprintf(r.stdout, "[DRY-RUN] 将保留最新 %d 个归档包，清理 %d 个过期归档包。未删除文件。\n", len(kept), len(purgePaths))
			})
		}
		purged := make([]string, 0, len(toPurge))
		for _, b := range toPurge {
			if err := os.Remove(b.ArchivePath); err != nil && !errors.Is(err, os.ErrNotExist) {
				return r.fail(app.NewError(app.CodeStorageUnavailable, true, err.Error()))
			}
			purged = append(purged, b.ArchivePath)
		}
		return r.emitOrPrint(map[string]any{"archive_dir": targetDir, "keep": keep, "purged_files": purged, "purged_count": len(purged), "kept_count": len(kept)}, "archive.purge", func() { fmt.Fprintf(r.stdout, "ARCHIVE_PURGED removed=%d kept=%d\n", len(purged), len(kept)) })
	})
}

func (r *completeRunner) archiveRestore(ctx context.Context, args []string) int {
	var filePath string
	var yes bool
	return r.runFlags("archive", "archive restore", args, map[string]bool{"yes": true}, -1, func(fs *flag.FlagSet) {
		fs.StringVar(&filePath, "file", "", "file")
		fs.BoolVar(&yes, "yes", false, "yes")
	}, func(fs *flag.FlagSet) int {
		if !yes {
			return r.fail(app.NewError(app.CodePermissionDenied, false, "archive restore requires --yes because it replaces the database"))
		}
		if strings.TrimSpace(filePath) == "" && fs.NArg() == 1 {
			filePath = fs.Arg(0)
		} else if fs.NArg() > 0 && strings.TrimSpace(filePath) != "" {
			return r.invalid("archive restore 参数过多")
		}
		trimmed := strings.TrimSpace(filePath)
		if trimmed == "" || hasPathTraversal(trimmed) {
			return r.invalid("archive restore 需要有效的 --file <archive.ysarchive.zip>")
		}
		absPath, err := filepath.Abs(trimmed)
		if err != nil {
			return r.invalid(err.Error())
		}
		if info, err := os.Lstat(absPath); err != nil || !info.Mode().IsRegular() {
			return r.invalid("归档文件不存在或不是常规文件")
		}
		return r.withStore(func(_ *app.App, st *store.Store) int {
			rep, err := st.RestoreArchiveBundle(ctx, absPath)
			if err != nil {
				return r.invalid(err.Error())
			}
			return r.emitOrPrint(rep, "archive.restore", func() {
				fmt.Fprintf(r.stdout, "ARCHIVE_RESTORED %s target=%s pre_restore_dir=%s attachments=%d\n", rep.ArchiveFile, rep.RestoredPath, rep.PreRestoreDir, rep.AttachmentCount)
			}, rep.ArchiveFile)
		})
	})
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
