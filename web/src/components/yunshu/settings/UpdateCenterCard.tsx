import { useEffect, useState } from "react";
import { ChevronDown, Download, RefreshCw, RotateCcw } from "@/lib/ink-icons";
import { ArrowUpCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Notice } from "@/components/yunshu/kit";
import type { UpdateStatusSnapshot } from "@/mygo";
import {
  formatCheckedTime,
  formatUpdateBytes,
  useUpdatesController,
  type UpdatesApiAdapter,
} from "@/lib/updates";
import { cn } from "@/lib/utils";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export interface UpdateCenterCardProps {
  adapter?: UpdatesApiAdapter;
  initialStatus?: UpdateStatusSnapshot;
  className?: string;
}

/**
 * UI-SYSTEM-V3 应用更新与版本中心：
 * - 双轨协同展示：原生引擎增量更新（升级前自动创建 SQLite 快照）与免重装 Web UI 热更新；
 * - 支持稳定版 / 尝鲜版通道切换、中枢代理状态展示、可选镜像地址与一键回退内置界面。
 */
export function UpdateCenterCard({ adapter, initialStatus, className }: UpdateCenterCardProps) {
  const {
    status,
    isNative,
    busyAction,
    progress,
    feedback,
    checkForUpdates,
    applyWebUpdate,
    installEngineUpdate,
    rollbackWeb,
    downloadAndroidAPK,
    updatePreferences,
  } = useUpdatesController(adapter, initialStatus);

  const [mirrorOpen, setMirrorOpen] = useState(Boolean(status.mirror_url));
  const [mirrorDraft, setMirrorDraft] = useState(status.mirror_url ?? "");

  useEffect(() => {
    setMirrorDraft(status.mirror_url ?? "");
  }, [status.mirror_url]);

  const busy = busyAction !== null || status.checking || status.installing;
  const hasEngineUpdate = Boolean(status.available_engine);
  const hasCompatibleWebUpdate = Boolean(status.available_web?.compatible);
  const hasAndroidUpdate = Boolean(status.available_android);

  const progressPct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const handleChannelChange = (nextChannel: "stable" | "beta") => {
    if (nextChannel === status.channel || busy) return;
    void updatePreferences({
      channel: nextChannel,
      auto_apply_web: status.auto_apply_web,
      mirror_url: status.mirror_url ?? "",
    });
  };

  const handleAutoWebChange = (checked: boolean) => {
    if (busy) return;
    void updatePreferences({
      channel: status.channel,
      auto_apply_web: checked,
      mirror_url: status.mirror_url ?? "",
    });
  };

  const handleSaveMirror = () => {
    if (busy) return;
    void updatePreferences({
      channel: status.channel,
      auto_apply_web: status.auto_apply_web,
      mirror_url: mirrorDraft.trim(),
    });
  };

  return (
    <section id="settings-updates" data-testid="update-center-card" className={cn("settings-updates", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3>应用更新</h3>
          <p className="num mt-1 text-sm text-muted-foreground">
            <span data-testid="update-engine-version">云枢 v{status.engine_version}</span>
            {status.web_ota_active && <span> · 界面热更新 {status.web_version}</span>}
            {status.last_checked_at && <span> · 上次检查 {formatCheckedTime(status.last_checked_at)}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status.web_ota_active && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              data-testid="update-rollback-web-btn"
              onClick={() => void rollbackWeb()}
            >
              <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              回退内置界面
            </Button>
          )}
          {hasEngineUpdate ? (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              data-testid="update-install-engine-btn"
              onClick={() => void installEngineUpdate()}
            >
              <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {busyAction === "engine"
                ? "备份并升级中…"
                : `备份并升级至 v${status.available_engine?.version}`}
            </Button>
          ) : hasAndroidUpdate ? (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              data-testid="update-download-android-btn"
              onClick={() => void downloadAndroidAPK()}
            >
              <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {busyAction === "android"
                ? "校验安装包中…"
                : `校验并更新 v${status.available_android?.version}`}
            </Button>
          ) : hasCompatibleWebUpdate ? (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              data-testid="update-apply-web-btn"
              onClick={() => void applyWebUpdate()}
            >
              <ArrowUpCircle className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {busyAction === "web" ? "应用中…" : "立即应用界面热更新"}
            </Button>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            data-testid="update-check-btn"
            onClick={() => void checkForUpdates()}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {busyAction === "check" || status.checking ? "检查中…" : "检查更新"}
          </Button>
        </div>
      </div>

      {/* 可用更新 / 进度 / 反馈提示条（V3 Notice，严格反文字墙） */}
      {progress && (
        <Notice
          tone={progress.stage === "error" ? "negative" : "info"}
          testId="update-progress-notice"
          title={progress.message}
          points={
            progressPct != null
              ? [`进度 ${progressPct}%`, formatUpdateBytes(progress.downloaded) + " / " + formatUpdateBytes(progress.total)]
              : undefined
          }
        />
      )}

      {hasEngineUpdate && status.available_engine && (
        <Notice
          tone="info"
          testId="update-engine-notice"
          title={`发现新引擎版本 v${status.available_engine.version}，升级前自动备份本地账本`}
          points={[
            "Ed25519 签名验真",
            status.available_engine.mandatory ? "含接口变更，需升级引擎" : "支持增量差量包",
          ]}
          detail={
            status.available_engine.notes ? (
              <pre className="whitespace-pre-wrap font-sans text-xs leading-5 text-muted-foreground">
                {status.available_engine.notes}
              </pre>
            ) : undefined
          }
          detailLabel="更新说明"
        />
      )}

      {!hasEngineUpdate && hasCompatibleWebUpdate && status.available_web && (
        <Notice
          tone="positive"
          testId="update-web-notice"
          title={`发现兼容的界面热更新 ${status.available_web.version}，无需重启引擎`}
          points={[
            formatUpdateBytes(status.available_web.size_bytes) || "轻量包",
            "10 秒启动健康自检",
            "异常自动回退",
          ]}
          detail={
            status.available_web.notes ? (
              <p className="text-xs leading-5 text-muted-foreground">{status.available_web.notes}</p>
            ) : undefined
          }
          detailLabel="更新说明"
        />
      )}

      {!hasEngineUpdate && status.available_web && !status.available_web.compatible && (
        <Notice
          tone="warning"
          testId="update-incompatible-web-notice"
          title="最新界面依赖新版原生引擎，已自动跳过界面热更新"
          points={[`最低引擎 v${status.available_web.min_engine_version}`, "请待引擎包就绪后升级"]}
        />
      )}

      {feedback && !progress && (
        <Notice
          tone={feedback.tone}
          testId="update-feedback-notice"
          title={feedback.text}
          role={feedback.tone === "negative" ? "alert" : "status"}
          dismissible
        />
      )}

      <details className="settings-version-details">
        <summary>版本与更新设置<ChevronDown size={17} aria-hidden /></summary>
        <dl className="settings-environment">
          <div>
            <dt>本地引擎</dt>
            <dd className="num">v{status.engine_version} · {status.rpc_contract_hash.slice(0, 8)}</dd>
          </div>
          <div>
            <dt>界面版本</dt>
            <dd data-testid="update-web-mode-badge">{status.web_ota_active ? status.web_version : "内置界面"}</dd>
          </div>
          <div><dt>更新来源</dt><dd>{status.active_source}</dd></div>
        </dl>
        <div className="flex flex-col gap-4 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">更新通道</p>
              <p className="text-2xs text-muted-foreground">尝鲜版可提前体验新功能。</p>
            </div>
            <div
              role="radiogroup"
              aria-label="选择更新通道"
              className="inline-flex rounded-lg border border-border-hairline bg-muted/40 p-0.5"
            >
              {(
                [
                  { id: "stable", label: "稳定版" },
                  { id: "beta", label: "尝鲜版" },
                ] as const
              ).map((opt) => {
                const selected = status.channel === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!isNative || busy}
                    data-testid={`update-channel-${opt.id}`}
                    onClick={() => handleChannelChange(opt.id)}
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                      FOCUS_RING,
                      selected
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">优先检查兼容的界面热更新</p>
              <p className="text-2xs text-muted-foreground">
                仅更新界面，启动异常时自动恢复内置版本。
              </p>
            </div>
            <Switch
              checked={status.auto_apply_web}
              disabled={!isNative || busy}
              data-testid="update-auto-web-switch"
              aria-label="优先检查兼容的界面热更新"
              onCheckedChange={handleAutoWebChange}
            />
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              aria-expanded={mirrorOpen}
              data-testid="update-mirror-toggle"
              onClick={() => setMirrorOpen((v) => !v)}
              className={cn(
                "inline-flex w-fit cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                FOCUS_RING,
              )}
            >
              <span>自定义更新地址</span>
              <ChevronDown
                className={cn("size-3.5 transition-transform duration-150", mirrorOpen && "rotate-180")}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>

            {mirrorOpen && (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="url"
                  value={mirrorDraft}
                  disabled={!isNative || busy}
                  placeholder="https://mirror.example.com/yunshu-releases"
                  aria-label="自定义更新镜像源地址"
                  data-testid="update-mirror-input"
                  onChange={(e) => setMirrorDraft(e.target.value)}
                  className="h-8 min-w-[220px] flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!isNative || busy}
                  data-testid="update-mirror-save-btn"
                  onClick={handleSaveMirror}
                >
                  保存镜像
                </Button>
              </div>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}
