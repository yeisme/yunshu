import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  Laptop,
  Link2,
  LogOut,
  Play,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Square,
  WifiOff,
} from "lucide-react";
import { SyncHub, type HubStatus } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { mmdd, timeHM } from "@/lib/format";
import { useGo } from "@/lib/go";
import {
  DEFAULT_LOOPBACK_SERVER_URL,
  validateServerBaseUrl,
} from "@/lib/auth-client";
import { useAuth } from "@/lib/auth-context";
import { formatRefreshRefLabel } from "@/lib/auth-vault";
import { AuthDialog, type AuthDialogTab } from "./AuthDialog";
import { SyncConflictsRow } from "./SyncConflictsRow";

const DEFAULT_HUB_LISTEN_ADDR = "0.0.0.0:8787";

function HostPairingRow({ onCopy }: { onCopy: (uri: string) => void }) {
  const { data, error, reload } = useGo(SyncHub.pairingURI, []);
  const uri = data?.running ? data.uri : "";
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input readOnly aria-label="本机局域网配对串" value={uri} placeholder="局域网配对串"
          className="h-8 min-w-0 flex-1 font-mono text-xs" />
        <Button type="button" size="xs" variant="outline" disabled={!uri} onClick={() => onCopy(uri)}>复制配对串</Button>
      </div>
      {error && <div role="alert" className="flex items-center gap-2 text-xs text-negative">读取配对串失败
        <Button type="button" size="xs" variant="outline" onClick={reload}>重试</Button>
      </div>}
      <p className="text-xs text-muted-foreground">配对串仅含局域网地址，不含端到端加密口令</p>
    </div>
  );
}

function ConnectionTest({ serverUrl }: { serverUrl: string }) {
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState("");
  const test = async () => {
    const invalid = validateServerBaseUrl(serverUrl);
    if (invalid) {
      setMessage(invalid);
      return;
    }
    setTesting(true);
    setMessage("");
    try {
      const res = await SyncHub.testConnection(serverUrl);
      setMessage(res.reachable ? `连通正常 · 延迟 ${res.latency_ms}ms` : res.error || "无法连接同步主机");
    } catch {
      setMessage("连接测试失败，请检查同步服务地址后重试。");
    } finally {
      setTesting(false);
    }
  };
  return <>
    <Button type="button" size="xs" variant="outline" disabled={testing || !serverUrl} onClick={() => void test()}>
      {testing ? "正在测试…" : "测试连通性"}
    </Button>
    <span role="status" className="break-words text-xs text-muted-foreground">{message}</span>
  </>;
}

export interface SyncHubHostCardProps {
  onConnectLocal: (url: string) => void;
  onAnnounce?: (message: string) => void;
}

/**
 * 本机共享同步主机（多电脑共享）控制卡：
 * - 支持启停内嵌 E2E 加密同步主机、配置监听地址与「随应用自动启动」
 * - 运行中自动展示局域网 / Tailscale 可达地址、1 键复制与「本机连入此主机」、实时设备与推拉计数
 */
export function SyncHubHostCard({ onConnectLocal, onAnnounce }: SyncHubHostCardProps) {
  const listenInputId = useId();
  const [status, setStatus] = useState<HubStatus | null>(null);
  const [listenAddr, setListenAddr] = useState(DEFAULT_HUB_LISTEN_ADDR);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<"start" | "stop" | "autostart" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await SyncHub.status();
      setStatus(next);
      if (next.listen_addr) {
        setListenAddr(next.listen_addr);
      }
      setError(null);
    } catch (err) {
      setError(formatUserError(err, "读取共享同步主机状态").description);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleToggleRun = async () => {
    if (busyAction) return;
    const isRunning = Boolean(status?.running);
    setBusyAction(isRunning ? "stop" : "start");
    setError(null);
    try {
      if (isRunning) {
        const next = await SyncHub.stop();
        setStatus(next);
        onAnnounce?.("本机共享同步主机已停止");
      } else {
        const targetAddr = listenAddr.trim() || DEFAULT_HUB_LISTEN_ADDR;
        const next = await SyncHub.start(targetAddr);
        setStatus(next);
        if (next.listen_addr) setListenAddr(next.listen_addr);
        onAnnounce?.(`本机共享同步主机已启动（${next.bound_addr || targetAddr}）`);
      }
    } catch (err) {
      setError(formatUserError(err, isRunning ? "停止共享主机" : "启动共享主机").description);
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleAutoStart = async (enabled: boolean) => {
    if (busyAction) return;
    setBusyAction("autostart");
    setError(null);
    try {
      const targetAddr = listenAddr.trim() || status?.listen_addr || DEFAULT_HUB_LISTEN_ADDR;
      const next = await SyncHub.setAutoStart(enabled, targetAddr);
      setStatus(next);
      onAnnounce?.(enabled ? "已开启共享同步主机随应用自动启动" : "已关闭共享同步主机自动启动");
    } catch (err) {
      setError(formatUserError(err, "更新自动启动设置").description);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyUrl = async (url: string, pairing = false) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onAnnounce?.(pairing ? "已复制配对串" : `已复制同步主机地址 ${url}`);
      window.setTimeout(() => {
        setCopiedUrl((prev) => (prev === url ? null : prev));
      }, 1800);
    } catch {
      onAnnounce?.(pairing ? "复制失败，请手动选中配对串复制" : "复制失败，请手动选中地址复制");
    }
  };

  const running = Boolean(status?.running);
  const autoStart = Boolean(status?.auto_start);
  const reachableUrls = status?.reachable_urls ?? [];

  return (
    <div
      data-testid="synchub-host-card"
      className="mt-4 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Radio className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            本机共享同步主机（多电脑共享）
          </h3>
          <p className="text-xs text-muted-foreground">
            在本机开启局域网 / Tailscale 加密同步中继，多台电脑无需外网云服务即可双向同步
          </p>
        </div>

        <span
          role="status"
          data-testid="synchub-status-badge"
          className={
            running
              ? "inline-flex h-6 items-center gap-1.5 rounded-full border border-positive/35 bg-positive-bg px-2.5 text-xs font-medium text-positive"
              : "inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 text-xs font-medium text-muted-foreground"
          }
        >
          <span
            className={
              running
                ? "inline-block size-2 shrink-0 rounded-full bg-positive"
                : "inline-block size-2 shrink-0 rounded-full bg-muted-foreground/50"
            }
            aria-hidden="true"
          />
          {running ? "运行中" : "未启动"}
        </span>
      </div>

      {/* 监听地址与启停控制行 */}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={listenInputId} className="text-xs font-medium text-muted-foreground">
          监听地址
        </label>
        <Input
          id={listenInputId}
          type="text"
          value={listenAddr}
          disabled={running || busyAction !== null || loading}
          placeholder={DEFAULT_HUB_LISTEN_ADDR}
          data-testid="synchub-listen-addr-input"
          onChange={(e) => setListenAddr(e.target.value)}
          className="h-8 w-44 font-mono text-xs"
        />
        <Button
          type="button"
          size="sm"
          variant={running ? "outline" : "default"}
          disabled={busyAction !== null || loading}
          data-testid="synchub-toggle-run-btn"
          onClick={() => void handleToggleRun()}
        >
          {running ? (
            <>
              <Square className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {busyAction === "stop" ? "正在停止…" : "停止主机"}
            </>
          ) : (
            <>
              <Play className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {busyAction === "start" ? "正在启动…" : "启动共享主机"}
            </>
          )}
        </Button>

        <div className="ml-auto flex items-center gap-2">
          <label
            htmlFor="synchub-autostart-switch"
            className="text-xs text-muted-foreground"
          >
            随应用自动启动
          </label>
          <Switch
            id="synchub-autostart-switch"
            size="sm"
            checked={autoStart}
            className="min-h-6"
            disabled={busyAction !== null || loading}
            data-testid="synchub-autostart-switch"
            aria-label="随应用自动启动共享同步主机"
            onCheckedChange={(checked) => void handleToggleAutoStart(checked)}
          />
        </div>
      </div>

      {(error || status?.last_error) && (
        <div
          role="alert"
          data-testid="synchub-error"
          className="mt-3 rounded-lg border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
        >
          {error ?? status?.last_error}
        </div>
      )}

      {/* 运行中：局域网 / Tailscale 可达地址 + 实时计数 */}
      {running && (
        <div
          data-testid="synchub-running-panel"
          className="mt-3 flex flex-col gap-2.5 rounded-lg border border-border bg-muted/30 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">局域网 / Tailscale 可达地址</span>
            <div
              data-testid="synchub-counters"
              className="num flex flex-wrap items-center gap-3 text-xs text-muted-foreground"
            >
              <span>已连设备 {status?.device_count ?? 0}</span>
              <span>推送 {status?.push_count ?? 0}</span>
              <span>拉取 {status?.pull_count ?? 0}</span>
            </div>
          </div>

          {reachableUrls.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              主机已监听 {status?.bound_addr || listenAddr}，暂未检测到局域网可达地址。
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5" data-testid="synchub-reachable-urls">
              {reachableUrls.map((url, idx) => {
                const isCopied = copiedUrl === url;
                return (
                  <li
                    key={url}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5"
                  >
                    <span className="num min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                      {url}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid={`synchub-copy-url-${idx}`}
                        onClick={() => void handleCopyUrl(url)}
                      >
                        {isCopied ? (
                          <>
                            <Check className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            复制
                          </>
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        data-testid={`synchub-connect-local-${idx}`}
                        onClick={() => onConnectLocal(url)}
                      >
                        <Link2 className="size-3" strokeWidth={1.75} aria-hidden="true" />
                        本机连入此主机
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <HostPairingRow onCopy={(uri) => void handleCopyUrl(uri, true)} />
        </div>
      )}

      {/* 紧凑 3 步连接指南 */}
      <p
        data-testid="synchub-guide"
        className="mt-3 rounded-lg bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground"
      >
        其他电脑如何连接：① 在对方云枢「设置 → 云同步」填入上方地址 → ② 登录同一同步账号 → ③ 输入相同加密口令即可自动双向加密同步（全程端到端加密，主机仅存密文）。
      </p>
    </div>
  );
}

export interface SyncSectionProps {
  asOf: string;
  onAnnounce?: (message: string) => void;
}

const PLATFORM_LABELS: Record<string, string> = {
  macos: "macOS",
  ios: "iOS",
  android: "Android",
  windows: "Windows",
  linux: "Linux",
  cli: "CLI",
  other: "其他设备",
};

function formatSyncTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return `${mmdd(iso)} ${timeHM(iso)}`;
  }
  const month = String(dt.getMonth() + 1).padStart(2, "0");
  const day = String(dt.getDate()).padStart(2, "0");
  const hours = String(dt.getHours()).padStart(2, "0");
  const minutes = String(dt.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hours}:${minutes}`;
}

/**
 * 设置页「同步」区：
 * - 未登录：单入口按钮直接显示「未登录」，点按打开登录 / 注册 / 忘记密码三表单弹窗
 * - 已登录：发丝线键值对展示邮箱、设备名、最后同步时间、令牌托管方式与登出 / 检查状态操作
 * - 断网降级：切换为本地只读同步提示并引导重新登录，绝不阻塞本机 SQLite 记账
 */
export function SyncSection({ asOf, onAnnounce }: SyncSectionProps) {
  const {
    session,
    serverBaseUrl,
    setServerBaseUrl,
    checkSyncState,
    logout,
    clearDegradedState,
  } = useAuth();
  const endpointInputId = useId();
  const endpointErrId = useId();
  const pairingInputId = useId();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTab, setDialogTab] = useState<AuthDialogTab>("login");
  const [dialogPrefillEmail, setDialogPrefillEmail] = useState("");

  const [checkingSync, setCheckingSync] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [inlineFeedback, setInlineFeedback] = useState<{
    tone: "positive" | "warning" | "neutral";
    text: string;
  } | null>(null);

  const [endpointEditing, setEndpointEditing] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState(serverBaseUrl);
  const [endpointError, setEndpointError] = useState<string | null>(null);
  const [pairingDraft, setPairingDraft] = useState("");
  const [parsing, setParsing] = useState(false);
  const [pairingMessage, setPairingMessage] = useState("");
  const serverUrl = (endpointEditing ? endpointDraft : serverBaseUrl).trim();

  // 进入离线降级态时立即清除旧的“已登录”瞬态提示，避免与降级横幅矛盾
  useEffect(() => {
    if (session.status === "offline_degraded") {
      setInlineFeedback(null);
    }
  }, [session.status]);

  const announce = (msg: string) => {
    onAnnounce?.(msg);
  };

  const openAuthDialog = (tab: AuthDialogTab = "login", prefillEmail = "") => {
    setDialogTab(tab);
    setDialogPrefillEmail(prefillEmail);
    setDialogOpen(true);
  };

  const handleCheckSync = async () => {
    if (checkingSync || loggingOut) return;
    setCheckingSync(true);
    setInlineFeedback(null);
    try {
      const res = await checkSyncState();
      setInlineFeedback({
        tone: res.ok ? "positive" : "warning",
        text: res.message,
      });
      announce(res.message);
    } finally {
      setCheckingSync(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut || checkingSync) return;
    setLoggingOut(true);
    setInlineFeedback(null);
    try {
      const res = await logout();
      const msg = res.serverRevoked
        ? "已登出云端同步账号，内存令牌与刷新引用已清除"
        : "已退出登录并清除本地会话凭据（服务端离线未确认撤销）";
      setInlineFeedback({ tone: "neutral", text: msg });
      announce(msg);
    } finally {
      setLoggingOut(false);
    }
  };

  const handleClearDegraded = async () => {
    await clearDegradedState();
    const msg = "已退出离线降级状态，当前仅使用本地 SQLite 账本";
    setInlineFeedback({ tone: "neutral", text: msg });
    announce(msg);
  };

  const handleSaveEndpoint = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const err = validateServerBaseUrl(endpointDraft);
    if (err) {
      setEndpointError(err);
      return;
    }
    setEndpointError(null);
    setServerBaseUrl(endpointDraft);
    setEndpointEditing(false);
    const label = endpointDraft.trim() || "同源代理（/v1/auth/*）";
    setInlineFeedback({ tone: "neutral", text: `同步服务地址已更新为 ${label}` });
    announce(`同步服务地址已更新为 ${label}`);
  };

  const handleParsePairingURI = async () => {
    setParsing(true);
    setPairingMessage("");
    try {
      const { hub_url } = await SyncHub.parsePairingURI(pairingDraft.trim());
      setEndpointDraft(hub_url);
      setEndpointEditing(true);
      setEndpointError(null);
      setPairingMessage("已填入同步服务地址，保存后生效。");
    } catch {
      setPairingMessage("无法识别配对串，请从主机重新复制完整配对串。");
    } finally {
      setParsing(false);
    }
  };

  const platformLabel = session.devicePlatform
    ? (PLATFORM_LABELS[session.devicePlatform] ?? session.devicePlatform)
    : "—";

  const shortDeviceId = session.deviceId
    ? session.deviceId.length > 14
      ? `${session.deviceId.slice(0, 12)}…`
      : session.deviceId
    : null;

  const endpointDisplay = serverBaseUrl || "同源代理（/v1/auth/*）";

  return (
    <section id="settings-sync" className="pb-6" data-testid="settings-sync-section">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Cloud className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            同步
          </h2>
          <p className="text-xs text-muted-foreground">
            端到端加密多设备同步；本机 SQLite 始终优先，断网不阻塞记账
          </p>
        </div>

        {/* 右侧紧凑语义状态角标（仅已登录 / 离线降级显示，单块严格 ≤ 120×32px） */}
        {session.status === "authenticated" && (
          <span
            role="status"
            data-testid="sync-status-badge"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-positive/35 bg-positive-bg px-2.5 text-xs font-medium text-positive"
          >
            <CheckCircle2 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            已登录
          </span>
        )}
        {session.status === "offline_degraded" && (
          <span
            role="status"
            data-testid="sync-status-badge"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-warning/40 bg-warning-bg px-2.5 text-xs font-medium text-warning"
          >
            <WifiOff className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            本地只读
          </span>
        )}
      </div>

      {/* 断网 / 会话失效降级横幅：明确提示本地只读并引导重新登录，不阻塞记账 */}
      {session.status === "offline_degraded" && (
        <div
          role="status"
          aria-live="polite"
          data-testid="sync-offline-banner"
          className="mb-3 flex flex-col gap-2.5 rounded-lg border border-warning/40 bg-warning-bg px-3.5 py-3 text-xs"
        >
          <div className="flex items-start gap-2 text-warning">
            <WifiOff className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-semibold">
                {session.isOnline
                  ? "云端会话已暂停 · 已降级为本地只读同步"
                  : "已断网 · 降级为本地只读同步"}
              </span>
              <span className="leading-5 text-foreground">
                {session.degradedReason ??
                  "无法连接同步服务，已降级为本地只读；本机 SQLite 账本与记账功能不受阻塞，请恢复网络后重新登录。"}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-6">
            <Button
              type="button"
              size="sm"
              data-testid="sync-relogin-btn"
              onClick={() => openAuthDialog("login", session.email ?? "")}
            >
              重新登录
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="sync-continue-ledger-btn"
              onClick={() => {
                location.hash = "/ledger";
              }}
            >
              前往账本继续记账
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="sync-clear-degraded-btn"
              onClick={() => void handleClearDegraded()}
            >
              退出云端状态
            </Button>
          </div>
        </div>
      )}

      {/* 行内异步操作反馈条（无弹窗打断） */}
      {inlineFeedback && (
        <div
          role="status"
          aria-live="polite"
          data-testid="sync-inline-feedback"
          className={
            inlineFeedback.tone === "positive"
              ? "mb-3 rounded-lg border border-positive/35 bg-positive-bg px-3 py-2 text-xs text-positive"
              : inlineFeedback.tone === "warning"
                ? "mb-3 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning"
                : "mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          }
        >
          {inlineFeedback.text}
        </div>
      )}

      {/* 发丝线键值对主体 */}
      <div className="divide-y divide-border border-t border-border">
        {session.status === "logged_out" ? (
          <>
            {/* 未登录单入口按钮行 */}
            <div className="grid grid-cols-1 gap-2 py-3.5 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">云端账号</span>
                <span className="text-xs text-muted-foreground">
                  登录后可跨设备端到端加密同步账本
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CloudOff className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  当前仅使用本机 SQLite 账本
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="sync-auth-trigger"
                  aria-label="同步账号：未登录，点击打开登录、注册或忘记密码弹窗"
                  onClick={() => openAuthDialog("login")}
                >
                  <span
                    className="inline-block size-2 shrink-0 rounded-full bg-neutral"
                    aria-hidden="true"
                  />
                  未登录
                  <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            </div>

            {/* 本地优先说明行 */}
            <div className="grid grid-cols-1 gap-2 py-3.5 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
              <span className="text-sm font-medium text-foreground">离线记账保障</span>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-foreground">本地 SQLite 优先 · 断网不阻塞记账</span>
                <span className="num text-xs text-muted-foreground">
                  本机数据截至 {mmdd(asOf)} {timeHM(asOf)}
                </span>
              </div>
            </div>
          </>
        ) : (
          <>
            {/* 已登录 / 降级态：邮箱 */}
            <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
              <span className="text-sm font-medium text-foreground">账号邮箱</span>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  data-testid="sync-account-email"
                  className="truncate text-sm font-medium text-foreground"
                >
                  {session.email ?? "—"}
                </span>
                <span className="num font-mono text-xs text-muted-foreground">
                  {session.userId ?? "—"}
                </span>
              </div>
            </div>

            {/* 设备名 */}
            <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
              <span className="text-sm font-medium text-foreground">当前设备</span>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  data-testid="sync-device-name"
                  className="flex min-w-0 items-center gap-1.5 text-sm text-foreground"
                >
                  <Laptop className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{session.deviceName ?? "—"}</span>
                  <span className="text-xs text-muted-foreground">· {platformLabel}</span>
                </span>
                {shortDeviceId && (
                  <span className="num font-mono text-xs text-muted-foreground">
                    {shortDeviceId}
                    {session.deviceCount != null ? ` · 共 ${session.deviceCount} 台设备` : ""}
                  </span>
                )}
              </div>
            </div>

            {/* 最后同步时间 */}
            <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
              <span className="text-sm font-medium text-foreground">最后同步时间</span>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span data-testid="sync-last-sync-time" className="num text-sm text-foreground">
                  {session.lastSyncedAt
                    ? formatSyncTimestamp(session.lastSyncedAt)
                    : "—（尚未推送同步）"}
                </span>
                <span className="num text-xs text-muted-foreground">
                  {session.serverSeq != null
                    ? `云端序列 #${session.serverSeq} · ${session.activeEntities ?? 0} 条记录`
                    : "本机数据截至 " + mmdd(asOf) + " " + timeHM(asOf)}
                </span>
              </div>
            </div>

            {/* 令牌托管安全披露 */}
            <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
              <span className="text-sm font-medium text-foreground">令牌托管</span>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  data-testid="sync-token-custody"
                  className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                >
                  <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">
                    {session.status === "offline_degraded"
                      ? `access 已清空 · ${formatRefreshRefLabel(session.refreshRef, session.refreshCustody)}（需重新登录）`
                      : `access 驻内存 · ${formatRefreshRefLabel(session.refreshRef, session.refreshCustody)}`}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">不落 localStorage</span>
              </div>
            </div>

            {/* 会话操作行（已登录时展示检查同步与登出） */}
            {session.status === "authenticated" && (
              <div className="grid grid-cols-1 gap-2 py-3.5 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
                <span className="text-sm font-medium text-foreground">同步操作</span>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={checkingSync || loggingOut}
                    aria-busy={checkingSync}
                    data-testid="sync-check-btn"
                    onClick={() => void handleCheckSync()}
                  >
                    <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {checkingSync ? "正在检查…" : "检查同步状态"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loggingOut || checkingSync}
                    aria-busy={loggingOut}
                    data-testid="sync-logout-btn"
                    onClick={() => void handleLogout()}
                  >
                    <LogOut className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {loggingOut ? "正在登出…" : "登出"}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {/* 同步冲突：本机 SQLite 里的字段级 LWW 合并记录（与 web 端是否登录无关，两种登录态都显示） */}
        <SyncConflictsRow />

        {/* 同步服务地址配置行（支持回环地址 127.0.0.1:8787 与同源代理切换） */}
        <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-start sm:gap-6">
          <div className="flex flex-col gap-0.5 sm:pt-1">
            <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Server className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              同步服务地址
            </span>
            <span className="text-xs text-muted-foreground">
              默认同源 /v1/auth/*，可指向本机 yunshud
            </span>
          </div>

          {!endpointEditing ? (
            <div className="flex flex-wrap items-center justify-between gap-2 sm:pt-0.5">
              <span
                data-testid="sync-endpoint-display"
                className="num truncate font-mono text-xs text-muted-foreground"
              >
                {endpointDisplay}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="sync-endpoint-edit-btn"
                onClick={() => {
                  setEndpointDraft(serverBaseUrl);
                  setEndpointError(null);
                  setEndpointEditing(true);
                }}
              >
                配置地址
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSaveEndpoint} noValidate className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor={endpointInputId} className="sr-only">
                  同步服务地址
                </label>
                <Input
                  id={endpointInputId}
                  type="url"
                  placeholder={`${DEFAULT_LOOPBACK_SERVER_URL}（留空走同源代理）`}
                  value={endpointDraft}
                  aria-invalid={Boolean(endpointError)}
                  aria-describedby={endpointError ? endpointErrId : undefined}
                  data-testid="sync-endpoint-input"
                  onChange={(e) => {
                    setEndpointDraft(e.target.value);
                    if (endpointError) setEndpointError(null);
                  }}
                  className="min-w-0 flex-1 font-mono text-xs"
                />
                <Button type="submit" size="sm" data-testid="sync-endpoint-save-btn">
                  保存
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEndpointEditing(false);
                    setEndpointError(null);
                  }}
                >
                  取消
                </Button>
              </div>
              {endpointError && (
                <p id={endpointErrId} role="alert" className="text-xs text-negative">
                  {endpointError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => setEndpointDraft(DEFAULT_LOOPBACK_SERVER_URL)}
                  className="min-h-6 rounded-sm text-info-text hover:underline max-md:min-h-9 max-md:px-1.5"
                >
                  填入 {DEFAULT_LOOPBACK_SERVER_URL}
                </button>
                <button
                  type="button"
                  onClick={() => setEndpointDraft("")}
                  className="min-h-6 rounded-sm text-info-text hover:underline max-md:min-h-9 max-md:px-1.5"
                >
                  恢复同源代理
                </button>
              </div>
            </form>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-6">
          <label htmlFor={pairingInputId} className="text-sm font-medium">局域网配对串快速接入</label>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Input id={pairingInputId} value={pairingDraft} readOnly={parsing} placeholder="yunshu-sync://v1?data=…"
              onChange={e => { setPairingDraft(e.target.value); setPairingMessage(""); }}
              className="h-8 min-w-0 flex-auto basis-44 font-mono text-xs" />
            <Button type="button" size="xs" variant="outline" disabled={parsing || !pairingDraft.trim()} onClick={() => void handleParsePairingURI()}>
              识别并填入
            </Button>
            <ConnectionTest key={serverUrl} serverUrl={serverUrl} />
            {pairingMessage && <p role="status" className="basis-full text-xs text-muted-foreground">{pairingMessage}</p>}
          </div>
        </div>
      </div>

      <SyncHubHostCard
        onConnectLocal={(url) => {
          const err = validateServerBaseUrl(url);
          if (err) {
            setEndpointError(err);
            return;
          }
          setEndpointError(null);
          setEndpointDraft(url);
          setServerBaseUrl(url);
          setEndpointEditing(false);
          const msg = `同步服务地址已连入本机主机 ${url}`;
          setInlineFeedback({ tone: "positive", text: msg });
          announce(msg);
        }}
        onAnnounce={announce}
      />

      <AuthDialog
        open={dialogOpen}
        initialTab={dialogTab}
        initialEmail={dialogPrefillEmail}
        onClose={() => setDialogOpen(false)}
        onAuthenticated={(message) => {
          setInlineFeedback({ tone: "positive", text: message });
          announce(message);
        }}
      />
    </section>
  );
}
