import { Fragment, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CircleCheck,
  CircleX,
  Eye,
  FileArchive,
  HardDriveDownload,
  History,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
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
  backupAgeLabel,
  backupKindLabel,
  backupModeOf,
  backupProtection,
  DEMO_READ_ONLY_NOTICE,
  formatBackupSize,
  formatBackupTime,
  formatRowCount,
  isCheckOk,
  newestBackup,
  shortSha256,
  summarizeRowCounts,
  verifyCheckRows,
  type BackupProtection,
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
import { Section } from "@/components/yunshu/Section";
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
  /** Workspace dataset key. Anything other than "real" is read-only demo mode. */
  dataset?: string;
  /** Snapshot list. The page owns the fetch so its「上次备份」overview reads the same state. */
  backups: GoState<StoreBackupRecord[]>;
  /** Called after a successful restore so every page re-reads the replaced database. */
  onRestored?: () => void;
}

const PROTECTION_TONE: Record<BackupProtection["tone"], { box: string; icon: string; Icon: typeof ShieldCheck }> = {
  positive: { box: "border-border bg-muted/30", icon: "text-positive", Icon: ShieldCheck },
  warning: { box: "border-warning/35 bg-warning-bg", icon: "text-warning", Icon: ShieldAlert },
  info: { box: "border-info/30 bg-info-bg", icon: "text-info-text", Icon: Eye },
};

/**
 * 本地 SQLite 快照备份与恢复（docs/backup-restore-2026-11-22.md），直接调用类型化的 `Store.*` 绑定：
 * - 真实账本（dataset === "real"）：一键 `Store.backup("")`、`Store.verify(path)` 实时 PRAGMA 校验、
 *   `Store.restore(path)` 恢复（Go 侧先留存 `.pre-restore` 再原子替换），成功后通知页面整体刷新
 * - 演示数据（其余数据集）：只读。保留演示快照的校验，备份与恢复写入停用并说明原因
 * - 列表与恢复确认框都展示各关键表的记录数，覆盖前可以逐项核对
 */
export function BackupSection({ dataset, backups, onRestored }: BackupSectionProps) {
  const mode = backupModeOf(dataset);
  const readOnly = mode === "demo";
  const records = backups.data ?? [];
  const latest = newestBackup(records);
  const now = new Date();
  const protection = backupProtection(records, mode, now);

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
  const [archiveVerifyPath, setArchiveVerifyPath] = useState(
    readOnly ? "/preview/demo/archives/yunshu-archive-20261130-080000.ysarchive.zip" : "",
  );
  const [archiveVerified, setArchiveVerified] = useState<StoreArchiveVerifyResult | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveRestoreTarget, setArchiveRestoreTarget] = useState<StoreArchiveListItem | null>(null);
  const [ackArchiveOverwrite, setAckArchiveOverwrite] = useState(false);
  const [archiveRestoreError, setArchiveRestoreError] = useState<string | null>(null);

  const isBusy = (action: Busy["action"], path?: string) =>
    busy?.action === action && (path == null || ("path" in busy && busy.path === path));

  const handleBackupNow = async () => {
    if (readOnly || busy) return;
    setBusy({ action: "backup" });
    setNotice(null);
    try {
      const created = await Store.backup("");
      const text = `已创建快照 ${created.file}`;
      const detail = `${formatBackupSize(created.bytes)} · schema v${created.schema_version} · SHA-256 ${shortSha256(created.sha256)}`;
      setNotice({ tone: "positive", text, detail });
      setAnnouncement(`${text}，${detail}`);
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
    setNotice(null);
    try {
      const result = await Store.verify(target.path);
      setVerified((prev) => ({ ...prev, [target.path]: result }));
      setShownVerify(target.path);
      const checks = verifyCheckRows(result, target).map((row) => `${row.label} ${row.value}`).join("，");
      setAnnouncement(`${target.file} 校验${result.ok ? "通过" : "未通过"}：${checks}`);
    } catch (error) {
      // 不留下旧的「通过」结果冒充这一次：清掉该快照的结果，并让结果面板指向它（于是隐藏）。
      setVerified((prev) => {
        const next = { ...prev };
        delete next[target.path];
        return next;
      });
      setShownVerify(target.path);
      setNotice({ tone: "negative", text: formatUserError(error, `校验快照 ${target.file} `).inlineText });
    } finally {
      setBusy(null);
    }
  };

  const openRestore = (target: StoreBackupRecord) => {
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
    if (!restoreTarget || !ackOverwrite || readOnly || busy) return;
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
    if (readOnly || busy) return;
    setBusy({ action: "archive_export" });
    setArchiveError(null);
    setNotice(null);
    try {
      const exported = await Store.exportArchiveBundle("");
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

  const openArchiveRestore = (item: StoreArchiveListItem) => {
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
    if (!archiveRestoreTarget || !ackArchiveOverwrite || readOnly || busy) return;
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

  // 只展示仍在列表里的快照的校验结果（轮换掉或读取失败后不再显示）。
  const shownRecord = shownVerify ? records.find((b) => b.path === shownVerify) : undefined;
  const shownResult = shownRecord ? verified[shownRecord.path] : undefined;
  const tone = PROTECTION_TONE[protection.tone];

  return (
    <Section
      title="备份与恢复"
      icon={Archive}
      description="VACUUM INTO 一致性快照 + manifest 校验；保留最近 10 份，恢复前自动留存 .pre-restore"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!latest || busy != null}
            onClick={() => latest && void handleVerify(latest)}
            aria-label={
              latest
                ? `${isBusy("verify", latest.path) ? "正在校验" : "完整性校验"}最新快照 ${latest.file}`
                : "完整性校验（暂无快照）"
            }
            data-testid="backup-integrity-btn"
          >
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            {latest && isBusy("verify", latest.path) ? "校验中…" : "完整性校验"}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={readOnly || busy != null}
            onClick={() => void handleBackupNow()}
            aria-label={
              readOnly ? "立即备份（演示数据只读，不可用）" : isBusy("backup") ? "正在备份当前数据库" : "立即备份当前数据库"
            }
            data-testid="backup-now-btn"
          >
            <HardDriveDownload className="size-3.5" aria-hidden="true" />
            {isBusy("backup") ? "正在备份…" : "立即备份"}
          </Button>
        </div>
      }
      contentClassName="flex flex-col gap-3"
    >
      {backups.error ? (
        <div data-testid="backup-backend-status" data-mode={mode} data-tone="error">
          <EmptyState
            variant="sync_failed"
            layout="banner"
            title={formatUserError(backups.error, "读取本地快照列表").title}
            description="无法列出备份目录；为避免误导，不显示上一次的列表。请重试。"
            onAction={backups.reload}
          />
        </div>
      ) : (
        <div
          data-testid="backup-backend-status"
          data-mode={mode}
          data-tone={protection.tone}
          className={cn("flex items-start gap-2.5 rounded-lg border px-3 py-2.5", tone.box)}
        >
          <tone.Icon className={cn("mt-0.5 size-4 shrink-0", tone.icon)} strokeWidth={1.75} aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-sm font-medium text-foreground">{backups.loading && !backups.data ? "正在读取本地快照…" : protection.title}</p>
            {!(backups.loading && !backups.data) && (
              <p className="num text-xs leading-5 text-muted-foreground">{protection.detail}</p>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div
          role={notice.tone === "negative" ? "alert" : undefined}
          className={cn(
            "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
            notice.tone === "positive" ? "border-positive/30 bg-positive-bg" : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          {notice.tone === "positive" ? (
            <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-positive" aria-hidden="true" />
          ) : (
            <CircleX className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className={cn("font-medium", notice.tone === "positive" && "text-foreground")}>{notice.text}</span>
            {notice.detail && <span className="num font-mono break-all text-muted-foreground">{notice.detail}</span>}
          </div>
        </div>
      )}

      {shownResult && shownRecord && (
        <VerifyResultPanel file={shownRecord.file} result={shownResult} record={shownRecord} />
      )}

      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <History className="size-3.5 text-muted-foreground" aria-hidden="true" />
          已有快照
          <span className="num font-normal text-muted-foreground">{backups.error ? "—" : records.length}</span>
        </h3>
        <span className="text-xs text-muted-foreground">
          {readOnly ? "演示快照 · 只读" : "按时间倒序 · 自动保留最近 10 份"}
        </span>
      </div>

      {backups.error ? null : backups.loading && !backups.data ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : records.length === 0 ? (
        <EmptyState
          variant="no_data"
          layout="compact"
          icon={Archive}
          title={readOnly ? "演示数据集不包含本地快照" : "还没有本地快照 · 执行一次备份建立保护点"}
          description={
            readOnly
              ? "切换至真实账本后，可在这里创建、校验与恢复 SQLite 快照。"
              : "立即备份会生成一致性快照，并记录时间、大小、schema 版本、SHA-256 与各表记录数。"
          }
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid="backup-list">
          {records.map((b) => {
            const result = verified[b.path];
            const age = backupAgeLabel(b.created_at, now);
            return (
              <li key={b.path} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-1 last:pb-0">
                <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="num min-w-0 truncate font-mono text-xs font-medium text-foreground" title={b.path}>
                      {b.file}
                    </span>
                    <span className="inline-flex h-5 items-center rounded-md border border-border px-1.5 text-[11px] text-muted-foreground">
                      {backupKindLabel(b.kind)}
                    </span>
                    {result && (
                      <span
                        className={cn(
                          "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium",
                          result.ok ? "bg-positive-bg text-positive" : "bg-negative-bg text-negative",
                        )}
                      >
                        {result.ok ? <CircleCheck className="size-3" aria-hidden="true" /> : <CircleX className="size-3" aria-hidden="true" />}
                        {result.ok ? "已校验" : "校验未通过"}
                      </span>
                    )}
                  </div>
                  <p className="num flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                    <span>{formatBackupTime(b.created_at)}{age ? ` · ${age}` : ""}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBackupSize(b.bytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span>schema v{b.schema_version}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">SHA-256 {shortSha256(b.sha256)}</span>
                  </p>
                  <RowCountChips summary={summarizeRowCounts(b.row_counts, b.domain_counts)} />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy != null}
                    onClick={() => void handleVerify(b)}
                    aria-label={`${isBusy("verify", b.path) ? "正在校验" : "校验"}快照 ${b.file}`}
                    data-testid={`verify-backup-${b.file}`}
                  >
                    {isBusy("verify", b.path) ? "校验中…" : "校验"}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy != null}
                    onClick={() => openRestore(b)}
                    aria-label={readOnly ? `恢复 ${b.file}（演示只读，仅可查看恢复步骤）` : `恢复 ${b.file}`}
                    data-testid={`restore-backup-${b.file}`}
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

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {/* 完整档案包 (.ysarchive.zip)：SQLite + manifest.json + 全部凭证附件 */}
      <div
        data-testid="archive-bundle-panel"
        className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3.5"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <FileArchive className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              完整档案包（.ysarchive.zip）
            </h3>
            <p className="text-xs leading-5 text-muted-foreground">
              打包导出数据库快照、清单与全部有效凭证附件（EXIF 脱敏原图/PDF），支持逐项核验数据库、审计链与附件 SHA-256。
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={readOnly || busy != null}
            onClick={() => void handleExportArchive()}
            aria-label={
              readOnly
                ? "导出完整档案包（演示数据只读，不可用）"
                : isBusy("archive_export")
                  ? "正在导出完整档案包"
                  : "导出完整档案包 (.ysarchive.zip)"
            }
            data-testid="archive-export-btn"
            className="shrink-0 max-md:h-9"
          >
            <FileArchive className="size-3.5" aria-hidden="true" />
            {isBusy("archive_export") ? "正在打包…" : "导出完整档案包 (.ysarchive.zip)"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="text"
            value={archiveVerifyPath}
            onChange={(e) => setArchiveVerifyPath(e.target.value)}
            placeholder="输入或粘贴 .ysarchive.zip 完整路径进行核验或恢复"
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
            onClick={() => {
              const raw = archiveVerifyPath.trim();
              if (!raw) return;
              openArchiveRestore({
                archive_file: raw.split(/[/\\]/).pop() || "archive.ysarchive.zip",
                archive_path: raw,
                bytes: -1,
                mod_time: "",
              });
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
              {readOnly ? "演示档案 · 只读" : "按修改时间倒序 · 支持校验与整包恢复"}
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
              暂无已保存的 .ysarchive.zip 档案包；导出后将自动列在此处。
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
                        onClick={() => openArchiveRestore(item)}
                        aria-label={
                          readOnly
                            ? `恢复档案包 ${item.archive_file}（演示只读，仅可查看恢复步骤）`
                            : `从档案包 ${item.archive_file} 恢复`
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

        {archiveError && (
          <p
            role="alert"
            data-testid="archive-bundle-error"
            className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
          >
            {archiveError}
          </p>
        )}

        {archiveExported && (
          <div
            data-testid="archive-export-result"
            className="flex flex-col gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2.5 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium text-positive">
                <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
                <span>已生成完整档案包</span>
                <span className="num font-mono text-foreground">{archiveExported.archive_file}</span>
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
              <span className="font-mono">Archive SHA-256 {shortSha256(archiveExported.archive_sha256)}</span>
            </p>
            <p className="num font-mono text-[11px] break-all text-muted-foreground">
              {archiveExported.archive_path}
            </p>
            <RowCountChips summary={summarizeRowCounts(archiveExported.row_counts)} />
          </div>
        )}

        {archiveVerified && (
          <ArchiveVerifyResultPanel result={archiveVerified} />
        )}
      </div>

      <Dialog
        open={restoreTarget != null}
        onOpenChange={(open) => {
          if (!open && !isBusy("restore")) closeRestore();
        }}
      >
        <DialogContent size="sm" preventOutsideClose data-testid="restore-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              {readOnly ? (
                <Eye className="size-4 shrink-0 text-info-text" aria-hidden="true" />
              ) : (
                <AlertTriangle className="size-4 shrink-0 text-negative" aria-hidden="true" />
              )}
              {readOnly ? "恢复步骤预览（演示只读）" : "确认从快照恢复数据库"}
            </DialogTitle>
            <DialogDescription>
              {readOnly ? "可以核对快照与其中的记录数；演示数据不会被覆盖。" : "核对快照与其中的记录数；确认之后才会覆盖当前账本。"}
            </DialogDescription>
          </DialogHeader>

          {restoreTarget && (
            <RestoreReview
              target={restoreTarget}
              verifiedResult={verified[restoreTarget.path]}
              readOnly={readOnly}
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
              disabled={readOnly || !ackOverwrite || busy != null}
              onClick={() => void handleConfirmRestore()}
              data-testid="restore-confirm-submit"
            >
              {readOnly ? "演示数据不可恢复" : isBusy("restore") ? "正在恢复…" : "确认恢复并覆盖"}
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
        <DialogContent size="sm" preventOutsideClose data-testid="archive-restore-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              {readOnly ? (
                <Eye className="size-4 shrink-0 text-info-text" aria-hidden="true" />
              ) : (
                <AlertTriangle className="size-4 shrink-0 text-negative" aria-hidden="true" />
              )}
              {readOnly ? "档案包恢复步骤预览（演示只读）" : "确认从完整档案包恢复"}
            </DialogTitle>
            <DialogDescription>
              {readOnly
                ? "可查看档案包信息与恢复校验说明；演示数据不会被覆盖。"
                : "核对档案包文件信息；恢复将替换当前数据库与全部凭证附件。"}
            </DialogDescription>
          </DialogHeader>

          {archiveRestoreTarget && (
            <div className="flex flex-col gap-3 text-xs">
              {readOnly ? (
                <p className="flex items-start gap-2 rounded-lg border border-info/30 bg-info-bg px-3 py-2.5 leading-5 text-info-text">
                  <Eye className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>{DEMO_READ_ONLY_NOTICE}</span>
                </p>
              ) : (
                <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2.5 text-negative">
                  <p className="font-semibold">恢复会覆盖当前数据库与凭证附件</p>
                  <p className="mt-1 leading-5">
                    系统会先对 .ysarchive.zip 执行全量完整性、审计哈希链与附件 SHA-256 校验，再自动留存当前库至 .pre-restore/ 并原子替换。
                  </p>
                </div>
              )}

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
                  readOnly ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                )}
              >
                <input
                  type="checkbox"
                  checked={ackArchiveOverwrite}
                  disabled={readOnly}
                  onChange={(e) => setAckArchiveOverwrite(e.target.checked)}
                  data-testid="archive-restore-ack-checkbox"
                  className="mt-0.5 size-4 shrink-0 rounded border-input accent-[var(--series-accent)]"
                />
                <span className="leading-5 text-foreground">
                  我已知晓<strong className="font-semibold">从档案包恢复会覆盖当前数据与附件</strong>，并要求在替换前执行完整校验与当前库留存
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
              disabled={readOnly || !ackArchiveOverwrite || busy != null}
              onClick={() => void handleConfirmArchiveRestore()}
              data-testid="archive-restore-confirm-submit"
            >
              {readOnly
                ? "演示数据不可恢复"
                : isBusy("archive_restore")
                  ? "正在恢复档案包…"
                  : "确认从档案包恢复"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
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
          className="num inline-flex h-5 items-center gap-1 rounded-md bg-muted/60 px-1.5 text-[11px] text-muted-foreground"
        >
          {chip.label}
          <span className="font-medium text-foreground">{chip.countText}</span>
        </li>
      ))}
      {summary.otherTableCount > 0 && (
        <li className="num px-0.5 text-[11px] text-muted-foreground">+{summary.otherTableCount} 张表</li>
      )}
    </ul>
  );
}

/** 校验结果：三项检查对齐成一张小表（检查名 / 结果 / 判定），再附快照内记录数。 */
function VerifyResultPanel({
  file,
  result,
  record,
}: {
  file: string;
  result: StoreVerifyResult;
  record?: StoreBackupRecord;
}) {
  const rows = verifyCheckRows(result, record);
  const summary = summarizeRowCounts(result.row_counts, result.domain_counts ?? record?.domain_counts);
  return (
    <div
      data-testid="backup-integrity-result"
      data-ok={result.ok}
      className={cn(
        "flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-xs",
        result.ok ? "border-positive/30 bg-positive-bg" : "border-negative/40 bg-negative-bg",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className={cn("flex min-w-0 items-center gap-1.5 font-medium", result.ok ? "text-positive" : "text-negative")}>
          {result.ok ? (
            <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <CircleX className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="shrink-0">{result.ok ? "校验通过" : "校验未通过"}</span>
          <span className="num min-w-0 truncate font-mono font-normal text-foreground">{file}</span>
        </span>
        <span className="num text-muted-foreground">
          {result.simulated ? "预览运行时模拟 · " : ""}
          {formatBackupTime(result.checked_at)} 校验
        </span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1">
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
      <RowCountChips summary={summary} />
    </div>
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
      className={cn(
        "flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-xs",
        result.ok ? "border-positive/30 bg-positive-bg" : "border-negative/40 bg-negative-bg",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={cn("flex items-center gap-1.5 font-medium", result.ok ? "text-positive" : "text-negative")}>
          {result.ok ? (
            <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <CircleX className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{result.ok ? "档案包校验通过" : "档案包校验未通过"}</span>
          <span className="num font-mono font-normal text-foreground">{result.archive_file}</span>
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
  readOnly,
  now,
  ackOverwrite,
  onAckChange,
  error,
}: {
  target: StoreBackupRecord;
  verifiedResult?: StoreVerifyResult;
  readOnly: boolean;
  now: Date;
  ackOverwrite: boolean;
  onAckChange: (next: boolean) => void;
  error: string | null;
}) {
  const summary = summarizeRowCounts(target.row_counts, target.domain_counts);
  const age = backupAgeLabel(target.created_at, now);
  return (
    <div className="flex flex-col gap-3 text-xs">
      {readOnly ? (
        <p className="flex items-start gap-2 rounded-lg border border-info/30 bg-info-bg px-3 py-2.5 leading-5 text-info-text">
          <Eye className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{DEMO_READ_ONLY_NOTICE}</span>
        </p>
      ) : (
        <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2.5 text-negative">
          <p className="font-semibold">恢复会覆盖当前数据</p>
          <p className="mt-1 leading-5">当前数据库内容将被所选快照替换；请先确认已停止其他导入任务或客户端写入。</p>
        </div>
      )}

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
          替换前会先完整备份当前库至 <span className="font-mono">.pre-restore/</span>（不参与自动轮换），并校验 SHA-256、integrity_check
          与外键约束；任一步失败，当前库都不会被修改。
        </span>
      </p>

      <label
        className={cn(
          "flex items-start gap-2.5 rounded-md border border-border px-3 py-2.5",
          readOnly ? "cursor-not-allowed opacity-60" : "cursor-pointer",
        )}
      >
        <input
          type="checkbox"
          checked={ackOverwrite}
          disabled={readOnly}
          onChange={(e) => onAckChange(e.target.checked)}
          data-testid="restore-ack-checkbox"
          className="mt-0.5 size-4 shrink-0 rounded border-input accent-[var(--series-accent)]"
        />
        <span className="leading-5 text-foreground">
          我已知晓<strong className="font-semibold">恢复会覆盖当前数据</strong>，并要求系统在恢复前自动备份当前库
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
