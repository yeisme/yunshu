import { Fragment, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Download,
  CircleCheck,
  CircleX,
  RotateCcw,
  ShieldCheck,
  AlertTriangle,
  History,
} from "@/lib/ink-icons";
import { FileArchive, HardDriveDownload } from "lucide-react";
import {
  Store,
  type StoreArchiveListItem,
  type StoreArchiveResult,
  type StoreArchiveVerifyResult,
  type StoreBackupRecord,
  type StoreVerifyResult,
} from "@/mygo";
import { useGo, type GoState } from "@/lib/go";
import {
  BACKUP_STALE_DAYS,
  backupAgeLabel,
  backupKindLabel,
  backupProtection,
  formatBackupSize,
  formatBackupTime,
  formatRowCount,
  isCheckOk,
  newestBackup,
  shortSha256,
  summarizeRowCounts,
  verifyCheckRows,
  type RowCountSummary,
} from "@/lib/backup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";

/**
 * Which snapshot an action targets. Keyed by `path`, not `file`: Go lists the managed backup folder
 * and `.pre-restore/` with the same naming scheme, so two snapshots taken in the same second can
 * share a file name (testids still use `file`, as before).
 */
type Busy =
  | { action: "backup" }
  | { action: "archive_export" }
  | { action: "archive_verify"; path?: string }
  | { action: "archive_restore"; path: string }
  | { action: "verify" | "restore"; path: string };

interface Notice {
  tone: "positive" | "negative";
  text: string;
  /** Secondary line, e.g. the absolute `.pre-restore` directory */
  detail?: string;
}

export interface BackupSectionProps {
  dataset?: string;
  /** 按需读取的账本导出选项，和档案包共享同一组操作。 */
  children?: ReactNode;
  backups: GoState<StoreBackupRecord[]>;
  /** Called after a successful restore so every page re-reads the replaced database. */
  onRestored?: () => void;
}

export function displayBackupTime(createdAt: string, now: Date) {
  const age = backupAgeLabel(createdAt, now);
  const time = formatBackupTime(createdAt);
  return age === "今天" || age === "昨天" ? age + " " + time.slice(-5) : time;
}

/**
 * 本地 SQLite 快照备份与恢复（docs/backup-restore-2026-11-22.md），直接调用类型化的 `Store.*` 绑定：
 * - 真实账本（dataset === "real"）：一键 `Store.backup("")`、`Store.verify(path)` 实时 PRAGMA 校验、
 *   `Store.restore(path)` 恢复（Go 侧先留存 `.pre-restore` 再原子替换），成功后通知页面整体刷新
 * - 列表与恢复确认框都展示各关键表的记录数，覆盖前可以逐项核对
 */
export function BackupSection({ dataset, backups, onRestored, children }: BackupSectionProps) {
  const records = [...(backups.data ?? [])].sort((a, b) =>
    (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0),
  );
  const latest = newestBackup(records);
  const now = new Date();
  const protection = backupProtection(records, now);

  const archives = useGo(() => Store.listArchiveBundles(), [dataset]);
  const archiveItems = archives.data ?? [];

  const [busy, setBusy] = useState<Busy | null>(null);
  const [verified, setVerified] = useState<Record<string, StoreVerifyResult>>({});
  const [shownVerify, setShownVerify] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<StoreBackupRecord | null>(null);
  const [ackOverwrite, setAckOverwrite] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [archiveExported, setArchiveExported] = useState<StoreArchiveResult | null>(null);
  const [archiveVerifyPath, setArchiveVerifyPath] = useState("");
  const [archiveVerified, setArchiveVerified] = useState<StoreArchiveVerifyResult | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveRestoreTarget, setArchiveRestoreTarget] = useState<StoreArchiveListItem | null>(null);
  const [ackArchiveOverwrite, setAckArchiveOverwrite] = useState(false);
  const [archiveRestoreError, setArchiveRestoreError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const restoreOpener = useRef<HTMLButtonElement | null>(null);

  const isBusy = (action: Busy["action"], path?: string) =>
    busy?.action === action && (path == null || ("path" in busy && busy.path === path));

  const handleBackupNow = async () => {
    if (busy) return;
    setBusy({ action: "backup" });
    setNotice(null);
    try {
      const created = await Store.backup("");
      const text = `备份已保存 · ${formatBackupSize(created.bytes)}`;
      setNotice({ tone: "positive", text });
      setAnnouncement(text);
    } catch (error) {
      setNotice({ tone: "negative", text: formatUserError(error, "创建本地快照").inlineText });
    } finally {
      setBusy(null);
      // 失败时也重读：Go 可能已写出快照、只是在轮换旧快照时出错，列表不能假装它不存在。
      backups.reload();
    }
  };

  const handleVerify = async (target: StoreBackupRecord) => {
    if (busy) return;
    setBusy({ action: "verify", path: target.path });
    setShownVerify(null);
    setNotice(null);
    try {
      const result = await Store.verify(target.path);
      setVerified((prev) => ({ ...prev, [target.path]: result }));
      setShownVerify(target.path);
      const checks = verifyCheckRows(result, target).map((row) => `${row.label} ${row.value}`).join("，");
      setAnnouncement(`${target.file} 校验${result.ok ? "通过" : "未通过"}：${checks}`);
    } catch (error) {
      // 校验失败时清掉旧结果，避免继续显示「已校验」。
      setVerified((prev) => {
        const next = { ...prev };
        delete next[target.path];
        return next;
      });
      setNotice({ tone: "negative", text: formatUserError(error, `校验快照 ${target.file} `).inlineText });
    } finally {
      setBusy(null);
    }
  };

  // 一个确认框对应多行恢复操作，关闭时将焦点还给发起操作的那一行。
  const returnToRestoreOpener = (event: Event) => {
    const opener = restoreOpener.current;
    restoreOpener.current = null;
    if (!opener?.isConnected || opener.disabled) return;
    event.preventDefault();
    opener.focus({ preventScroll: true });
  };

  const openRestore = (target: StoreBackupRecord, opener: HTMLButtonElement) => {
    restoreOpener.current = opener;
    setAckOverwrite(false);
    setRestoreError(null);
    setRestoreTarget(target);
  };

  const closeRestore = () => {
    setRestoreTarget(null);
    setAckOverwrite(false);
    setRestoreError(null);
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget || !ackOverwrite || busy) return;
    const target = restoreTarget;
    setBusy({ action: "restore", path: target.path });
    setRestoreError(null);
    try {
      const result = await Store.restore(target.path);
      const text = `已恢复到 ${result.restored_file}，恢复前的当前库已自动留存`;
      closeRestore();
      setNotice({ tone: "positive", text, detail: result.pre_restore_dir });
      setAnnouncement(`${text}至 ${result.pre_restore_dir}`);
      if (onRestored) onRestored();
      else backups.reload();
    } catch (error) {
      // 弹窗保持打开：错误必须出现在用户正看着的地方。
      setRestoreError(formatUserError(error, "从快照恢复数据库").inlineText);
      // Go 在替换前就写出了 .pre-restore 检查点，替换失败时它仍在磁盘上，列表要如实反映。
      backups.reload();
    } finally {
      setBusy(null);
    }
  };

  const handleExportArchive = async () => {
    if (busy) return;
    setBusy({ action: "archive_export" });
    setArchiveError(null);
    setNotice(null);
    try {
      const exported = await Store.exportArchiveBundle("");
      setArchiveVerified(null);
      setArchiveExported(exported);
      setArchiveVerifyPath(exported.archive_path);
      setAnnouncement(
        `已导出完整档案包 ${exported.archive_file}，含 ${exported.attachment_count} 份凭证附件`,
      );
      archives.reload();
    } catch (error) {
      setArchiveError(formatUserError(error, "导出完整档案包").inlineText);
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyArchive = async (targetPath?: string) => {
    if (busy) return;
    const raw = (targetPath ?? archiveVerifyPath).trim();
    if (!raw) {
      setArchiveError("请输入 .ysarchive.zip 档案包路径后再校验");
      return;
    }
    if (targetPath) setArchiveVerifyPath(targetPath);
    setBusy({ action: "archive_verify", path: raw });
    setArchiveError(null);
    try {
      const result = await Store.verifyArchiveBundle(raw);
      setArchiveVerified(result);
      setAnnouncement(
        `档案包 ${result.archive_file} 校验${result.ok ? "通过" : "未通过"}，已核验 ${result.attachment_count} 份附件`,
      );
    } catch (error) {
      setArchiveVerified(null);
      setArchiveError(formatUserError(error, "校验档案包").inlineText);
    } finally {
      setBusy(null);
    }
  };

  const openArchiveRestore = (item: StoreArchiveListItem, opener: HTMLButtonElement) => {
    restoreOpener.current = opener;
    setAckArchiveOverwrite(false);
    setArchiveRestoreError(null);
    setArchiveRestoreTarget(item);
  };

  const closeArchiveRestore = () => {
    setArchiveRestoreTarget(null);
    setAckArchiveOverwrite(false);
    setArchiveRestoreError(null);
  };

  const handleConfirmArchiveRestore = async () => {
    if (!archiveRestoreTarget || !ackArchiveOverwrite || busy) return;
    const target = archiveRestoreTarget;
    setBusy({ action: "archive_restore", path: target.archive_path });
    setArchiveRestoreError(null);
    try {
      const result = await Store.restoreArchiveBundle(target.archive_path);
      const text = `已从档案包 ${result.archive_file} 恢复（schema v${result.schema_version}，${result.attachment_count} 份附件），恢复前的当前库已自动留存`;
      closeArchiveRestore();
      setNotice({ tone: "positive", text, detail: result.pre_restore_dir });
      setAnnouncement(`${text}至 ${result.pre_restore_dir}`);
      archives.reload();
      if (onRestored) onRestored();
      else backups.reload();
    } catch (error) {
      setArchiveRestoreError(formatUserError(error, "从完整档案包恢复").inlineText);
      backups.reload();
    } finally {
      setBusy(null);
    }
  };

  const latestTime = latest ? displayBackupTime(latest.created_at, now) : "";
  const shown = showAll ? records : records.slice(0, 3);

  return (
    <>
      <section id="settings-backup" data-testid="settings-data-backup">
        <div className="settings-backup-summary">
          <span className="ys-sketch ys-sketch-book" aria-hidden />
          <div
            data-testid="backup-backend-status"
            data-mode={dataset}
            data-tone={backups.error ? "error" : protection.tone}
          >
            <h3>本地备份</h3>
            <p className="num" role="status">
              {backups.error ? "无法读取备份记录" : backups.loading && !backups.data ? "正在读取备份记录…"
                : latest ? `上次备份 ${latestTime} · 共 ${records.length} 份` : "还没有备份，先为当前账本留一份副本。"}
            </p>
            {latest && protection.tone === "warning" && (
              <p className="text-warning">已超过 {BACKUP_STALE_DAYS} 天未备份</p>
            )}
          </div>
          <Button
            type="button"
            disabled={busy != null}
            onClick={() => void handleBackupNow()}
            aria-busy={isBusy("backup")}
            data-testid="backup-now-btn"
          >
            <HardDriveDownload className="size-4" aria-hidden />
            {isBusy("backup") ? "正在备份…" : "立即备份"}
          </Button>
        </div>

        {backups.error && (
          <EmptyState
            variant="sync_failed"
            layout="banner"
            title={formatUserError(backups.error, "读取备份记录").title}
            description="暂时无法列出备份，请重试。"
            onAction={backups.reload}
          />
        )}
        {notice && (
          <div
            role={notice.tone === "negative" ? "alert" : undefined}
            className={cn("my-3 flex items-start gap-2 break-all text-sm",
              notice.tone === "positive" ? "text-positive" : "text-negative")}
          >
            {notice.tone === "positive" ? <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              : <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden />}
            <div>
              <p>{notice.text}</p>
              {notice.detail && <p className="font-mono text-xs text-muted-foreground">{notice.detail}</p>}
            </div>
          </div>
        )}

        {!backups.error && records.length > 0 && (
          <>
            <div className="settings-backup-caption">
              <h3>备份记录</h3>
              <span>自动保留最近 10 份</span>
            </div>
            <ul data-testid="backup-list">
              {shown.map((b) => {
                const result = verified[b.path];
                return (
                  <li key={b.path} className="settings-backup-record">
                    <details>
                      <summary className="settings-snapshot-summary" aria-label={`查看备份详情 ${b.file}`}>
                        <ChevronDown size={15} aria-hidden />
                        <span className="num">{displayBackupTime(b.created_at, now)}</span>
                        <span className="settings-backup-meta">
                          {b.kind === "manual" ? "手动备份" : backupKindLabel(b.kind)} · {formatBackupSize(b.bytes)}
                        </span>
                        {result && (
                          <span className={cn("text-xs", result.ok ? "text-positive" : "text-negative")}>
                            {result.ok ? "已校验" : "校验未通过"}
                          </span>
                        )}
                      </summary>
                      <div className="settings-file-details">
                        <p className="break-all font-mono" title={b.path}>{b.file}</p>
                        <p className="break-all font-mono">schema v{b.schema_version} · SHA-256 {b.sha256 || "—"}</p>
                        <RowCountChips summary={summarizeRowCounts(result?.row_counts ?? b.row_counts, result?.domain_counts ?? b.domain_counts)} />
                      </div>
                    </details>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy != null}
                        onClick={() => void handleVerify(b)}
                        aria-label={`校验备份 ${b.file}`}
                        data-testid={b.path === latest?.path ? "backup-integrity-btn" : `verify-backup-${b.file}`}
                      >
                        {isBusy("verify", b.path) ? "校验中…" : "校验"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy != null}
                        onClick={(event) => openRestore(b, event.currentTarget)}
                        aria-label={`恢复 ${b.file}`}
                        data-testid={`restore-backup-${b.file}`}
                      >
                        恢复
                      </Button>
                    </div>
                    {shownVerify === b.path && result && (
                      <VerifyResultPanel result={result} record={b} />
                    )}
                  </li>
                );
              })}
            </ul>
            {records.length > 3 && (
              <button type="button" className="settings-history-toggle" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
                {showAll ? "收起较早的备份" : `查看全部 ${records.length} 份备份`}
                <ChevronDown size={15} aria-hidden />
              </button>
            )}
          </>
        )}
      </section>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>

      <section data-testid="archive-bundle-panel" className="settings-exports">
        <h3>导出与恢复</h3>
        {children}
        <button
          type="button"
          className="settings-action"
          disabled={busy != null}
          onClick={() => void handleExportArchive()}
          data-testid="archive-export-btn"
        >
          <FileArchive size={19} aria-hidden />
          <span>{isBusy("archive_export") ? "正在打包…" : "导出完整档案包"}</span>
          <span className="settings-action-hint">含账本与凭证附件</span>
          <Download size={17} aria-hidden />
        </button>
        {archiveExported && (
          <div
            data-testid="archive-export-result"
            className="settings-check-result"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-positive">
                <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="shrink-0">已生成档案包</span>
                <span className="num min-w-0 break-all font-mono text-foreground">{archiveExported.archive_file}</span>
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy != null}
                onClick={() => void handleVerifyArchive(archiveExported.archive_path)}
              >
                立即校验
              </Button>
            </div>
            <p className="num flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
              <span>包大小 {formatBackupSize(archiveExported.archive_bytes)}</span>
              <span aria-hidden="true">·</span>
              <span>SQLite {formatBackupSize(archiveExported.db_bytes)} (v{archiveExported.schema_version})</span>
              <span aria-hidden="true">·</span>
              <span>凭证附件 {archiveExported.attachment_count} 份</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">SHA-256 {shortSha256(archiveExported.archive_sha256)}</span>
            </p>
            <p className="num font-mono text-2xs break-all text-muted-foreground">
              {archiveExported.archive_path}
            </p>
            <RowCountChips summary={summarizeRowCounts(archiveExported.row_counts)} />
          </div>
        )}
        <button
          type="button"
          className="settings-action"
          aria-expanded={archiveOpen}
          aria-controls="settings-archive-recovery"
          onClick={() => setArchiveOpen(!archiveOpen)}
          data-testid="archive-restore-toggle"
        >
          <RotateCcw size={19} aria-hidden />
          <span>从档案包恢复</span>
          <span className="settings-action-hint">校验或恢复 .ysarchive.zip</span>
          <ChevronDown size={17} aria-hidden />
        </button>
        {archiveOpen && (
          <div id="settings-archive-recovery" className="flex flex-col gap-4 py-3">
            <p className="text-sm text-muted-foreground">选择下方档案包，或输入文件路径。恢复前会先备份当前账本。</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="text"
                value={archiveVerifyPath}
                onChange={(e) => { setArchiveVerifyPath(e.target.value); setArchiveVerified(null); setArchiveError(null); }}
                placeholder="档案包完整路径"
                aria-label="档案包文件路径"
                disabled={busy != null}
                data-testid="archive-verify-path-input"
                className="h-8 min-w-[200px] flex-1 bg-background font-mono text-base sm:text-xs max-md:h-9"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy != null || !archiveVerifyPath.trim()}
                onClick={() => void handleVerifyArchive()}
                data-testid="archive-verify-btn"
                className="h-8 shrink-0 text-xs max-md:h-9"
              >
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                {isBusy("archive_verify") ? "核验中…" : "校验档案包"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy != null || !archiveVerifyPath.trim()}
                onClick={(event) => {
                  const raw = archiveVerifyPath.trim();
                  if (!raw) return;
                  openArchiveRestore({
                    archive_file: raw.split(/[/\\]/).pop() || "archive.ysarchive.zip",
                    archive_path: raw,
                    bytes: -1,
                    mod_time: "",
                  }, event.currentTarget);
                }}
                data-testid="archive-restore-path-btn"
                className="h-8 shrink-0 text-xs max-md:h-9"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                恢复档案包
              </Button>
            </div>

            <div className="flex flex-col gap-2 border-t border-border/70 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <History className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  已保存档案包
                  <span className="num font-normal text-muted-foreground">
                    {archives.error ? "—" : archiveItems.length}
                  </span>
                </h4>
                <span className="text-xs text-muted-foreground">
                  最近修改的排在前面
                </span>
              </div>

              {archives.error ? (
                <EmptyState
                  variant="sync_failed"
                  layout="compact"
                  title="读取已保存档案包失败"
                  description={formatUserError(archives.error, "读取档案包列表").inlineText}
                  onAction={archives.reload}
                />
              ) : archives.loading && !archives.data ? (
                <Skeleton className="h-12 w-full" />
              ) : archiveItems.length === 0 ? (
                <p className="text-xs text-muted-foreground" data-testid="archive-bundle-empty">
                  此设备还没有保存过档案包。
                </p>
              ) : (
                <ul className="flex flex-col divide-y divide-border" data-testid="archive-bundle-list">
                  {archiveItems.map((item) => {
                    const modAge = backupAgeLabel(item.mod_time, now);
                    return (
                      <li
                        key={item.archive_path}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-1 last:pb-0"
                        data-testid={`archive-bundle-item-${item.archive_file}`}
                      >
                        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                          <span
                            className="num truncate font-mono text-xs font-medium text-foreground"
                            title={item.archive_path}
                          >
                            {item.archive_file}
                          </span>
                          <p className="num flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                            <span>
                              {formatBackupTime(item.mod_time)}
                              {modAge ? ` · ${modAge}` : ""}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatBackupSize(item.bytes)}</span>
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy != null}
                            onClick={() => void handleVerifyArchive(item.archive_path)}
                            aria-label={`校验档案包 ${item.archive_file}`}
                            data-testid={`archive-verify-item-${item.archive_file}`}
                            className="max-md:min-h-9"
                          >
                            {isBusy("archive_verify", item.archive_path) ? "核验中…" : "校验"}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy != null}
                            onClick={(event) => openArchiveRestore(item, event.currentTarget)}
                            aria-label={
                              `从档案包 ${item.archive_file} 恢复`
                            }
                            data-testid={`archive-restore-item-${item.archive_file}`}
                            className="max-md:min-h-9"
                          >
                            <RotateCcw className="size-3" aria-hidden="true" />
                            恢复
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
        {archiveError && (
          <p
            role="alert"
            data-testid="archive-bundle-error"
            className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
          >
            {archiveError}
          </p>
        )}

        {archiveVerified && (
          <ArchiveVerifyResultPanel result={archiveVerified} />
        )}
      </section>

      <Dialog
        open={restoreTarget != null}
        onOpenChange={(open) => {
          if (!open && !isBusy("restore")) closeRestore();
        }}
      >
        <DialogContent
          size="sm"
          className="settings-restore-dialog"
          preventOutsideClose
          onCloseAutoFocus={returnToRestoreOpener}
          data-testid="restore-confirm-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <AlertTriangle className="size-4 shrink-0 text-negative" aria-hidden="true" />
              从备份恢复账本
            </DialogTitle>
            <DialogDescription>
              请核对备份时间、文件和记录数。
            </DialogDescription>
          </DialogHeader>

          {restoreTarget && (
            <RestoreReview
              target={restoreTarget}
              verifiedResult={verified[restoreTarget.path]}
              now={now}
              ackOverwrite={ackOverwrite}
              onAckChange={setAckOverwrite}
              error={restoreError}
            />
          )}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={isBusy("restore")} onClick={closeRestore}>
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!ackOverwrite || busy != null}
              onClick={() => void handleConfirmRestore()}
              data-testid="restore-confirm-submit"
            >
              {isBusy("restore") ? "正在恢复…" : "确认恢复并覆盖"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={archiveRestoreTarget != null}
        onOpenChange={(open) => {
          if (!open && !isBusy("archive_restore")) closeArchiveRestore();
        }}
      >
        <DialogContent
          size="sm"
          className="settings-restore-dialog"
          preventOutsideClose
          onCloseAutoFocus={returnToRestoreOpener}
          data-testid="archive-restore-confirm-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <AlertTriangle className="size-4 shrink-0 text-negative" aria-hidden="true" />
              从完整档案包恢复
            </DialogTitle>
            <DialogDescription>
              请核对档案包名称和文件路径。
            </DialogDescription>
          </DialogHeader>

          {archiveRestoreTarget && (
            <div className="flex flex-col gap-3 text-xs">
              <div className="rounded-xl bg-negative-bg px-3 py-2.5 leading-5 text-negative">
                <p className="font-semibold">恢复会覆盖当前账本与全部凭证附件</p>
                <p>云枢会先校验数据库、审计链和附件 SHA-256，并将当前账本备份到 .pre-restore/。</p>
              </div>

              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg border border-border px-3 py-2.5">
                <dt className="text-muted-foreground">档案包文件</dt>
                <dd className="num min-w-0 text-right font-mono font-medium break-all">
                  {archiveRestoreTarget.archive_file}
                </dd>
                <dt className="text-muted-foreground">档案路径</dt>
                <dd className="num min-w-0 text-right font-mono break-all text-muted-foreground">
                  {archiveRestoreTarget.archive_path}
                </dd>
                {archiveRestoreTarget.bytes >= 0 && (
                  <>
                    <dt className="text-muted-foreground">包大小</dt>
                    <dd className="num text-right">{formatBackupSize(archiveRestoreTarget.bytes)}</dd>
                  </>
                )}
                {archiveRestoreTarget.mod_time && (
                  <>
                    <dt className="text-muted-foreground">修改时间</dt>
                    <dd className="num text-right">{formatBackupTime(archiveRestoreTarget.mod_time)}</dd>
                  </>
                )}
              </dl>

              <label
                className={cn(
                  "flex items-start gap-2.5 rounded-md border border-border px-3 py-2.5",
                  "cursor-pointer",
                )}
              >
                <input
                  type="checkbox"
                  checked={ackArchiveOverwrite}
                  onChange={(e) => setAckArchiveOverwrite(e.target.checked)}
                  data-testid="archive-restore-ack-checkbox"
                  className="mt-0.5 size-4 shrink-0 rounded border-input accent-[var(--ledger-action)]"
                />
                <span className="leading-5 text-foreground">
                  我已核对档案包，同意在校验和备份后<strong className="font-semibold">覆盖当前账本与附件</strong>。
                </span>
              </label>

              {archiveRestoreError && (
                <p
                  role="alert"
                  data-testid="archive-restore-error"
                  className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-negative"
                >
                  {archiveRestoreError}
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isBusy("archive_restore")}
              onClick={closeArchiveRestore}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!ackArchiveOverwrite || busy != null}
              onClick={() => void handleConfirmArchiveRestore()}
              data-testid="archive-restore-confirm-submit"
            >
              {isBusy("archive_restore")
                ? "正在恢复档案包…"
                : "确认恢复并覆盖"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 关键表记录数小标签：账目 / 订阅 / 目标 / 账户 / 规则，其余表合并成「+N 张表」。 */
function RowCountChips({ summary }: { summary: RowCountSummary }) {
  if (summary.tableCount === 0) return null;
  const label = `快照内记录数：${summary.text || "无关键表"}${summary.otherTableCount > 0 ? `，另有 ${summary.otherTableCount} 张表` : ""}`;
  return (
    <ul className="flex flex-wrap items-center gap-1" aria-label={label}>
      {summary.chips.map((chip) => (
        <li
          key={chip.key}
          className="num inline-flex h-5 items-center gap-1 rounded-md bg-muted/60 px-1.5 text-2xs text-muted-foreground"
        >
          {chip.label}
          <span className="font-medium text-foreground">{chip.countText}</span>
        </li>
      ))}
      {summary.otherTableCount > 0 && (
        <li className="num px-0.5 text-2xs text-muted-foreground">+{summary.otherTableCount} 张表</li>
      )}
    </ul>
  );
}

function VerifyResultPanel({ result, record }: { result: StoreVerifyResult; record: StoreBackupRecord }) {
  const rows = verifyCheckRows(result, record);
  return (
    <details
      open
      data-testid="backup-integrity-result"
      data-ok={result.ok}
      className="settings-check-result"
    >
      <summary className="flex flex-wrap items-center gap-2 font-medium" aria-label={`校验结果 ${record.file}`}>
        <span className={result.ok ? "text-positive" : "text-negative"}>{result.ok ? "校验通过" : "校验未通过"}</span>
        <span className="num text-xs font-normal text-muted-foreground">
          {result.simulated ? "预览运行时模拟 · " : ""}
          {formatBackupTime(result.checked_at)}
        </span>
        <ChevronDown className="ml-auto" size={15} aria-hidden />
      </summary>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1">
        {rows.map((row) => (
          <Fragment key={row.key}>
            <dt className="flex items-center gap-2 font-mono text-muted-foreground">
              {row.ok ? (
                <CircleCheck className="size-3.5 shrink-0 text-positive" aria-hidden="true" />
              ) : (
                <CircleX className="size-3.5 shrink-0 text-negative" aria-hidden="true" />
              )}
              {row.label}
              <span className="sr-only">{row.ok ? "通过" : "未通过"}</span>
            </dt>
            <dd className={cn("num min-w-0 truncate font-mono", row.ok ? "text-foreground" : "text-negative")} title={row.value}>
              {row.value}
            </dd>
          </Fragment>
        ))}
      </dl>
    </details>
  );
}

/** 完整档案包校验结果面板：展示 SQLite PRAGMA、审计链与附件凭证 SHA-256 核验计数。 */
function ArchiveVerifyResultPanel({ result }: { result: StoreArchiveVerifyResult }) {
  const summary = summarizeRowCounts(result.row_counts);
  const integrityOk = isCheckOk(result.integrity_check);
  const fkOk = isCheckOk(result.foreign_key_check);
  return (
    <div
      data-testid="archive-verify-result"
      data-ok={result.ok}
      className="settings-check-result"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={cn("flex min-w-0 flex-wrap items-center gap-1.5 font-medium", result.ok ? "text-positive" : "text-negative")}>
          {result.ok ? (
            <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <CircleX className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{result.ok ? "档案包校验通过" : "档案包校验未通过"}</span>
          <span className="num min-w-0 break-all font-mono font-normal text-foreground">{result.archive_file}</span>
        </span>
        <span className="num text-muted-foreground">{formatBackupTime(result.checked_at)} 核验</span>
      </div>

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">SQLite 完整性</dt>
        <dd className={cn("num font-mono", integrityOk ? "text-foreground" : "text-negative")}>
          integrity_check: {result.integrity_check} · foreign_key_check: {result.foreign_key_check}
        </dd>
        <dt className="text-muted-foreground">数据库摘要</dt>
        <dd className="num font-mono text-foreground">
          SHA-256 {shortSha256(result.db_sha256)} · {formatBackupSize(result.db_bytes)} · schema v{result.schema_version}
        </dd>
        <dt className="text-muted-foreground">审计哈希链</dt>
        <dd className={cn("num", result.audit_chain_valid ? "text-foreground" : "text-negative")}>
          {result.audit_chain_valid ? "完整有效" : "存在断裂"}（共 {result.audit_event_count} 条事件）
        </dd>
        <dt className="text-muted-foreground">凭证附件核验</dt>
        <dd className={cn("num font-medium", fkOk && result.ok ? "text-foreground" : "text-negative")}>
          已逐一校验 {result.attachment_count} 份附件 SHA-256
        </dd>
      </dl>

      <RowCountChips summary={summary} />
    </div>
  );
}

/** 恢复确认框正文：先说后果，再给可核对的事实（快照元数据与各表记录数），最后才是确认勾选。 */
function RestoreReview({
  target,
  verifiedResult,
  now,
  ackOverwrite,
  onAckChange,
  error,
}: {
  target: StoreBackupRecord;
  verifiedResult?: StoreVerifyResult;
  now: Date;
  ackOverwrite: boolean;
  onAckChange: (next: boolean) => void;
  error: string | null;
}) {
  const summary = summarizeRowCounts(target.row_counts, target.domain_counts);
  const age = backupAgeLabel(target.created_at, now);
  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="rounded-xl bg-negative-bg px-3 py-2.5 leading-5 text-negative">
        <p className="font-semibold">恢复会覆盖当前账本</p>
        <p>请先停止导入，并暂停其他设备写入。</p>
      </div>

      <div className="divide-y divide-border rounded-lg border border-border">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 px-3 py-2.5">
          <dt className="text-muted-foreground">快照文件</dt>
          <dd className="num min-w-0 text-right font-mono font-medium break-all">{target.file}</dd>
          <dt className="text-muted-foreground">类型</dt>
          <dd className="num text-right">
            {backupKindLabel(target.kind)} · schema v{target.schema_version}
          </dd>
          <dt className="text-muted-foreground">创建时间</dt>
          <dd className="num text-right">
            {formatBackupTime(target.created_at)}
            {age ? `（${age}）` : ""}
          </dd>
          <dt className="text-muted-foreground">文件大小</dt>
          <dd className="num text-right">{formatBackupSize(target.bytes)}</dd>
          <dt className="text-muted-foreground">SHA-256（前 8 位）</dt>
          <dd className="num text-right font-mono">{shortSha256(target.sha256)}</dd>
          {verifiedResult && (
            <>
              <dt className="text-muted-foreground">本次会话校验</dt>
              <dd className={cn("num text-right font-medium", verifiedResult.ok ? "text-positive" : "text-negative")}>
                {verifiedResult.ok ? "通过" : "未通过"} · {formatBackupTime(verifiedResult.checked_at)}
              </dd>
            </>
          )}
        </dl>
        <div className="flex flex-col gap-1.5 px-3 py-2.5">
          <p className="flex items-baseline justify-between gap-3 font-medium text-foreground">
            快照内记录数
            <span className="num font-normal text-muted-foreground">
              {summary.tableCount} 张表 · {formatRowCount(summary.totalRows)} 行
            </span>
          </p>
          {summary.tableCount === 0 ? (
            <p className="text-muted-foreground">该快照的清单未记录各表行数。</p>
          ) : (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1" data-testid="restore-row-counts">
              {summary.chips.map((chip) => (
                <Fragment key={chip.key}>
                  <dt className="text-muted-foreground">{chip.label}</dt>
                  <dd className="num text-right font-medium">{chip.countText}</dd>
                </Fragment>
              ))}
              {summary.otherTableCount > 0 && (
                <>
                  <dt className="text-muted-foreground">其余 {summary.otherTableCount} 张表</dt>
                  <dd className="num text-right text-muted-foreground">{formatRowCount(summary.otherRows)} 行</dd>
                </>
              )}
            </dl>
          )}
        </div>
      </div>

      <p className="flex items-start gap-2 leading-5 text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-positive" aria-hidden="true" />
        <span>
          当前账本会先备份到 <span className="font-mono">.pre-restore/</span>，不参与自动轮换。
          备份、SHA-256、完整性或外键校验失败时，当前账本保持不变。
        </span>
      </p>

      <label
        className={cn(
          "flex items-start gap-2.5 rounded-md border border-border px-3 py-2.5",
          "cursor-pointer",
        )}
      >
        <input
          type="checkbox"
          checked={ackOverwrite}
          onChange={(e) => onAckChange(e.target.checked)}
          data-testid="restore-ack-checkbox"
          className="mt-0.5 size-4 shrink-0 rounded border-input accent-[var(--ledger-action)]"
        />
        <span className="leading-5 text-foreground">
          我已核对备份，同意在自动备份后<strong className="font-semibold">覆盖当前账本</strong>。
        </span>
      </label>

      {error && (
        <p role="alert" className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-negative">
          {error}
        </p>
      )}
    </div>
  );
}
