import { useEffect, useState } from "react";
import { AlertTriangle, Archive, CheckCircle2, HardDriveDownload, History, RotateCcw, ShieldCheck } from "lucide-react";
import { mmdd, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Section } from "@/components/yunshu/Section";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";

export interface BackupRecord {
  file: string;
  path: string;
  created_at: string;
  bytes: number;
  schema_version: number;
  sha256: string;
  app_version?: string;
  kind?: "manual" | "pre_restore" | "migration";
  is_demo?: boolean;
}

interface VerifyResult {
  file: string;
  ok: boolean;
  integrity_check: string;
  foreign_key_check: string;
  sha256_prefix: string;
  checked_at: string;
  simulated?: boolean;
}

interface MyGoRuntimeShape {
  preview?: boolean;
  call?: (method: string, ...args: unknown[]) => Promise<unknown>;
}

const DEMO_BACKUPS: BackupRecord[] = [
  {
    file: "yunshu-v4-20261130T000000.db",
    path: "~/Library/Application Support/Yunshu/backups/yunshu-v4-20261130T000000.db",
    created_at: "2026-11-30T08:00:00+08:00",
    bytes: 253952,
    schema_version: 4,
    sha256: "8f3a91c24e7b09d1c3487a11f2b098cd4a56e780112233445566778899aabbcc",
    app_version: "0.1.0",
    kind: "manual",
    is_demo: true,
  },
  {
    file: "yunshu-v4-20261125T141000.db",
    path: "~/Library/Application Support/Yunshu/backups/yunshu-v4-20261125T141000.db",
    created_at: "2026-11-25T22:10:00+08:00",
    bytes: 242176,
    schema_version: 4,
    sha256: "4c71e0b95f18ab23d9081c2e778901ab234567890abcdef1234567890abcdef1",
    app_version: "0.1.0",
    kind: "manual",
    is_demo: true,
  },
  {
    file: "yunshu-v4-20261120T093000.db",
    path: "~/Library/Application Support/Yunshu/backups/yunshu-v4-20261120T093000.db",
    created_at: "2026-11-20T17:30:00+08:00",
    bytes: 229376,
    schema_version: 4,
    sha256: "d29e60a17b84c312e59f00112233445566778899aabbccddeeff001122334455",
    app_version: "0.1.0",
    kind: "pre_restore",
    is_demo: true,
  },
];

function formatSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getRuntime(): MyGoRuntimeShape | undefined {
  return (globalThis as { mygo?: MyGoRuntimeShape }).mygo;
}

/**
 * 本地 SQLite 备份与恢复（对齐 docs/backup-restore-2026-11-22.md）：
 * - 若桌面端尚未暴露 `Store.Backup` 绑定，显式标注「后端未接入」并禁用写入按钮
 * - 展示备份时间、大小、schema 版本、SHA-256 前 8 位
 * - 支持完整性校验（PRAGMA integrity_check）展示与恢复前二次确认 + 自动 `.pre-restore` 备份提示
 */
export function BackupSection({ dataset, asOf }: { dataset?: string; asOf: string }) {
  const isDemo = dataset !== "real";
  const [storeBound, setStoreBound] = useState(false);
  const [backups, setBackups] = useState<BackupRecord[]>(isDemo ? DEMO_BACKUPS : []);
  const [busyAction, setBusyAction] = useState<"backup" | "verify" | "restore" | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [ackOverwrite, setAckOverwrite] = useState(false);
  const [liveNotice, setLiveNotice] = useState<string>("");
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const rt = getRuntime();
    if (!rt?.call || rt.preview) {
      setStoreBound(false);
      setBackups(isDemo ? DEMO_BACKUPS : []);
      return;
    }
    rt.call("Store.ListBackups")
      .then((res) => {
        if (!alive) return;
        setStoreBound(true);
        setBackups(Array.isArray(res) ? (res as BackupRecord[]) : []);
      })
      .catch(() => {
        if (!alive) return;
        setStoreBound(false);
        setBackups(isDemo ? DEMO_BACKUPS : []);
      });
    return () => {
      alive = false;
    };
  }, [isDemo]);

  const handleBackupNow = async () => {
    const rt = getRuntime();
    if (!storeBound || !rt?.call) {
      setLiveNotice("后端 Store.Backup 未接入，当前无法执行备份写入");
      return;
    }
    setBusyAction("backup");
    setActionError(null);
    try {
      const created = (await rt.call("Store.Backup", "")) as BackupRecord;
      setBackups((prev) => [created, ...prev]);
      setLiveNotice(`已完成快照备份 ${created.file}（schema v${created.schema_version}，SHA-256 ${created.sha256.slice(0, 8)}）`);
    } catch (e) {
      setActionError(formatUserError(e, "创建本地快照备份").inlineText);
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerify = async (target: BackupRecord) => {
    setBusyAction("verify");
    setActionError(null);
    const rt = getRuntime();
    if (storeBound && rt?.call) {
      try {
        const res = (await rt.call("Store.Verify", target.path)) as Partial<VerifyResult> | undefined;
        const result: VerifyResult = {
          file: target.file,
          ok: res?.ok !== false,
          integrity_check: res?.integrity_check ?? "ok",
          foreign_key_check: res?.foreign_key_check ?? "ok",
          sha256_prefix: target.sha256.slice(0, 8),
          checked_at: new Date().toISOString(),
        };
        setVerifyResult(result);
        setLiveNotice(`完整性校验完成：${target.file} · integrity_check=${result.integrity_check}`);
      } catch (e) {
        const friendly = formatUserError(e, "校验快照完整性");
        setVerifyResult({
          file: target.file,
          ok: false,
          integrity_check: "校验未通过",
          foreign_key_check: "—",
          sha256_prefix: target.sha256.slice(0, 8),
          checked_at: new Date().toISOString(),
        });
        setActionError(friendly.inlineText);
      } finally {
        setBusyAction(null);
      }
      return;
    }

    // 未接入后端时：在演示预览下展示规范校验结构（显式标注演练模式）
    const result: VerifyResult = {
      file: target.file,
      ok: true,
      integrity_check: "ok",
      foreign_key_check: "ok",
      sha256_prefix: target.sha256.slice(0, 8),
      checked_at: asOf,
      simulated: true,
    };
    setVerifyResult(result);
    setLiveNotice(`演练校验 ${target.file}：integrity_check ok，SHA-256 ${result.sha256_prefix} 一致（后端 Store.Verify 未接入）`);
    setBusyAction(null);
  };

  const openRestoreDialog = (target: BackupRecord) => {
    setAckOverwrite(false);
    setActionError(null);
    setRestoreTarget(target);
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget || !ackOverwrite || !storeBound) return;
    const rt = getRuntime();
    if (!rt?.call) return;
    setBusyAction("restore");
    setActionError(null);
    try {
      await rt.call("Store.Restore", restoreTarget.path);
      setLiveNotice(`已先自动备份当前库至 .pre-restore/ 并恢复到 ${restoreTarget.file}`);
      setRestoreTarget(null);
      setAckOverwrite(false);
    } catch (e) {
      setActionError(formatUserError(e, "创建本地快照备份").inlineText);
    } finally {
      setBusyAction(null);
    }
  };

  const latestBackup = backups[0] ?? null;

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
            disabled={!latestBackup || busyAction != null || (!storeBound && !isDemo)}
            onClick={() => latestBackup && void handleVerify(latestBackup)}
            data-testid="backup-integrity-btn"
          >
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            完整性校验
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!storeBound || busyAction != null}
            onClick={() => void handleBackupNow()}
            data-testid="backup-now-btn"
            aria-label={storeBound ? "立即备份当前数据库" : "立即备份（后端未接入，不可用）"}
          >
            <HardDriveDownload className="size-3.5" aria-hidden="true" />
            {storeBound ? (busyAction === "backup" ? "正在备份…" : "立即备份") : "立即备份（后端未接入）"}
          </Button>
        </div>
      }
      contentClassName="flex flex-col gap-3"
    >
      {!storeBound && (
        <div
          role="status"
          data-testid="backup-backend-status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-[var(--state-warning-bg)] px-3 py-2 text-xs"
        >
          <span className="font-medium text-warning">
            后端未接入：`Store.Backup / Verify / Restore` 尚未注册到 MyGo 运行时
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            CLI: yunshu-backup backup / verify / restore
          </span>
        </div>
      )}

      {verifyResult && (
        <div
          role="status"
          data-testid="backup-integrity-result"
          className={cn(
            "flex flex-col gap-1 rounded-lg border px-3 py-2 text-xs",
            verifyResult.ok ? "border-positive/35 bg-positive-bg text-positive" : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              integrity_check：{verifyResult.integrity_check}
            </span>
            <span className="num font-mono text-xs">
              sha256 {verifyResult.sha256_prefix} · foreign_key_check：{verifyResult.foreign_key_check}
            </span>
          </div>
          <span className="num text-xs text-muted-foreground">
            对象：{verifyResult.file}
            {verifyResult.simulated ? " · 演练校验结果（真实盘库校验需接入 Store.Verify）" : ""}
          </span>
        </div>
      )}

      {actionError && (
        <p role="alert" className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
          {actionError}
        </p>
      )}

      <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <History className="size-3.5 text-muted-foreground" aria-hidden="true" />
          已有备份（{backups.length}）
        </h3>
        <span className="text-xs text-muted-foreground">
          {storeBound ? "按创建时间倒序 · 保留最近 10 份" : isDemo ? "演示快照（非真实本地 .db）" : "未连接后端备份目录"}
        </span>
      </div>

      {backups.length === 0 ? (
        <EmptyState
          variant="no_data"
          layout="compact"
          title="还没有本地快照 · 执行一次备份建立保护点"
          description="接入 Store.Backup 或通过 yunshu-backup 生成快照后，这里将列示时间、大小、schema 版本与 SHA-256 校验位。"
        />
      ) : (
        <ul className="flex flex-col divide-y" data-testid="backup-list">
          {backups.map((b) => {
            const shaPrefix = b.sha256 ? b.sha256.slice(0, 8) : "—";
            return (
              <li key={b.file} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="num truncate font-mono text-xs font-medium text-foreground">{b.file}</span>
                    <span className="num rounded border px-1.5 py-0.5 text-xs text-muted-foreground">
                      schema v{b.schema_version ?? "—"}
                    </span>
                    {b.kind === "pre_restore" && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">.pre-restore</span>
                    )}
                  </div>
                  <div className="num flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    <span>时间 {mmdd(b.created_at)} {timeHM(b.created_at)}</span>
                    <span>大小 {formatSize(b.bytes)}</span>
                    <span className="font-mono">SHA-256 {shaPrefix}</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busyAction != null || (!storeBound && !isDemo)}
                    onClick={() => void handleVerify(b)}
                    aria-label={`校验备份 ${b.file}`}
                    data-testid={`verify-backup-${b.file}`}
                  >
                    校验
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openRestoreDialog(b)}
                    aria-label={`恢复备份 ${b.file}`}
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
        {liveNotice}
      </div>

      <Dialog
        open={restoreTarget != null}
        onOpenChange={(open) => {
          if (!open) {
            setRestoreTarget(null);
            setAckOverwrite(false);
          }
        }}
      >
        <DialogContent size="sm" preventOutsideClose data-testid="restore-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <AlertTriangle className="size-4 shrink-0 text-negative" aria-hidden="true" />
              确认从快照恢复数据库
            </DialogTitle>
            <DialogDescription>
              请核对目标快照与保护步骤后再执行覆盖操作。
            </DialogDescription>
          </DialogHeader>

          {restoreTarget && (
            <div className="flex flex-col gap-3">
              <div
                role="alert"
                className="rounded-lg border border-negative/40 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
              >
                <p className="font-semibold">警告：恢复会覆盖当前数据</p>
                <p className="mt-1 leading-5">
                  当前数据库内容将被所选快照替换；请先确认已停止其他导入任务或客户端写入。
                </p>
              </div>

              <div className="rounded-lg border bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground">
                <p className="font-medium text-foreground">恢复前自动备份当前库</p>
                <p className="mt-1 leading-5">
                  正式替换前会先自动执行一次完整快照并保存至 <span className="font-mono">.pre-restore/</span> 目录（不参与自动轮换），同时校验 SHA-256、PRAGMA integrity_check 与外键约束；若任一步失败，当前库不会被修改。
                </p>
              </div>

              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border p-3 text-xs">
                <dt className="text-muted-foreground">快照文件</dt>
                <dd className="num truncate text-right font-mono font-medium">{restoreTarget.file}</dd>
                <dt className="text-muted-foreground">创建时间</dt>
                <dd className="num text-right">{mmdd(restoreTarget.created_at)} {timeHM(restoreTarget.created_at)}</dd>
                <dt className="text-muted-foreground">文件大小</dt>
                <dd className="num text-right">{formatSize(restoreTarget.bytes)}</dd>
                <dt className="text-muted-foreground">Schema 版本</dt>
                <dd className="num text-right">v{restoreTarget.schema_version}</dd>
                <dt className="text-muted-foreground">SHA-256（前 8 位）</dt>
                <dd className="num text-right font-mono">{restoreTarget.sha256.slice(0, 8)}</dd>
              </dl>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={ackOverwrite}
                  onChange={(e) => setAckOverwrite(e.target.checked)}
                  data-testid="restore-ack-checkbox"
                  className="mt-0.5 size-4 rounded border-input accent-[var(--series-accent)]"
                />
                <span className="leading-5 text-foreground">
                  我已知晓<strong className="font-semibold">恢复会覆盖当前数据</strong>，并要求系统在恢复前自动备份当前库
                </span>
              </label>

              {!storeBound && (
                <p className="text-xs text-warning">
                  当前 `Store.Restore` 后端未接入，不可直接写回磁盘；真实库请停写后执行 <span className="font-mono">yunshu-backup restore -db &quot;$DB&quot; -backup &quot;{restoreTarget.file}&quot;</span>。
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setRestoreTarget(null);
                setAckOverwrite(false);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!ackOverwrite || !storeBound || busyAction === "restore"}
              onClick={() => void handleConfirmRestore()}
              data-testid="restore-confirm-submit"
            >
              {storeBound
                ? busyAction === "restore"
                  ? "正在恢复…"
                  : "确认恢复并覆盖"
                : "确认恢复（后端未接入）"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
