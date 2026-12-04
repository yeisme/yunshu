import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  Globe,
  Info,
  Laptop,
  Link2,
  Lock,
  LogOut,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Square,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import {
  Sync,
  SyncHub,
  SyncProxy,
  type HubDevice,
  type HubSession,
  type HubStatus,
  type PairingQRCode,
  type ProxyConfigView,
  type ProxyProfileView,
  type ProxyTestResult,
  type PairingCodeSession,
  type PendingPairingRequest,
  type RealtimeStatus,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { mmdd, timeHM } from "@/lib/format";
import { useGo } from "@/lib/go";
import {
  DEFAULT_LOOPBACK_SERVER_URL,
  detectCurrentDevice,
  listHubDevicesWithSession,
  listHubSessionsWithSession,
  revokeHubDeviceWithSession,
  revokeHubSessionWithSession,
  validateServerBaseUrl,
} from "@/lib/auth-client";
import { useAuth } from "@/lib/auth-context";
import { formatRefreshRefLabel } from "@/lib/auth-vault";
import { cn } from "@/lib/utils";
import { dispatchSyncProxyChanged } from "@/components/yunshu/SyncProxyStatusIndicator";
import { AuthDialog, type AuthDialogTab } from "./AuthDialog";
import { SyncConflictsRow } from "./SyncConflictsRow";
import { SyncProxyDialog } from "./SyncProxyDialog";
import { SyncRadarDialog } from "./SyncRadarDialog";

const DEFAULT_HUB_LISTEN_ADDR = "0.0.0.0:8787";

export function PairingQRCodeGraphic({ qr }: { qr: PairingQRCode }) {
  if (!qr || qr.size <= 0 || !Array.isArray(qr.modules)) {
    return null;
  }

  return (
    <svg
      role="img"
      aria-label="局域网配对二维码"
      data-testid="synchub-pairing-qr"
      viewBox={`0 0 ${qr.size + 2} ${qr.size + 2}`}
      shapeRendering="crispEdges"
      className="size-32 shrink-0 rounded-md border border-border bg-background p-1.5 text-foreground"
    >
      {qr.modules.map((row, rIdx) =>
        row.map((dark, cIdx) =>
          dark ? (
            <rect
              key={`${rIdx}-${cIdx}`}
              x={cIdx + 1}
              y={rIdx + 1}
              width={1}
              height={1}
              fill="currentColor"
            />
          ) : null,
        ),
      )}
    </svg>
  );
}

export function PairingQRCodeSvg({ uri }: { uri: string }) {
  const [qr, setQr] = useState<PairingQRCode | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = uri.trim();
    if (!trimmed) {
      setQr(null);
      setQrError(null);
      return;
    }
    let cancelled = false;
    setQrError(null);
    SyncHub.pairingQR(trimmed)
      .then((res) => {
        if (!cancelled) {
          setQr(res);
          setQrError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setQr(null);
          setQrError(formatUserError(err, "生成离线配对二维码").description);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [uri]);

  if (qrError) {
    return (
      <p role="alert" data-testid="synchub-pairing-qr-error" className="text-xs text-negative">
        {qrError}
      </p>
    );
  }
  if (!qr) {
    return null;
  }

  return <PairingQRCodeGraphic qr={qr} />;
}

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
      {uri && (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <PairingQRCodeSvg uri={uri} />
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            离线生成二维码（不经外网服务）；其他设备扫码或复制配对串即可快速接入本机同步主机
          </p>
        </div>
      )}
      {error && <div role="alert" className="flex items-center gap-2 text-xs text-negative">读取配对串失败
        <Button type="button" size="xs" variant="outline" onClick={reload}>重试</Button>
      </div>}
      <p className="text-xs text-muted-foreground">配对串仅含局域网地址，不含端到端加密口令</p>
    </div>
  );
}

function PairingApprovalPanel({ onAnnounce }: { onAnnounce?: (message: string) => void }) {
  const queue = useGo(SyncHub.listPendingPairings, []);
  const [session, setSession] = useState<PairingCodeSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, Date.parse(session.expires_at) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [session]);
  useEffect(() => {
    if (session && !session.used && queue.data?.some(item => item.code === session.code)) {
      setSession({ ...session, used: true });
    }
  }, [queue.data, session]);
  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const next = await SyncHub.createPairingCode();
      setExpired(false);
      setCopyStatus("");
      setSession(next);
    } catch (cause) {
      setError(formatUserError(cause, "生成配对码").inlineText);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!session || session.used || Date.now() >= Date.parse(session.expires_at)) return;
    try {
      await navigator.clipboard.writeText(session.formatted);
      setCopyStatus("已复制配对码");
    } catch {
      setCopyStatus("复制失败，请手动选中配对码复制");
    }
  };
  const decide = async (request: PendingPairingRequest, allow: boolean) => {
    setBusy(true);
    setError("");
    try {
      if (allow) await SyncHub.approvePairing(request.request_id);
      else await SyncHub.rejectPairing(request.request_id);
      onAnnounce?.(allow ? "已允许设备接入" : "已拒绝接入申请");
    } catch (cause) {
      setError(formatUserError(cause, "处理接入申请").inlineText);
    } finally {
      queue.reload();
      setBusy(false);
    }
  };
  return <div className="grid min-w-0 gap-2 border-t border-border/60 pt-3" data-testid="synchub-pairing-approval">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-sm font-medium">6 位一次性配对码</h4>
      <Button type="button" size="xs" onClick={() => void create()} disabled={busy}>生成 6 位配对码</Button>
    </div>
    {session && <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      <span className="font-mono text-xl font-semibold tracking-widest tabular-nums">{session.formatted}</span>
      <span className="text-xs text-muted-foreground">{expired ? "已过期" : session.used ? "已使用" : "5 分钟有效，至 " + timeHM(session.expires_at)}</span>
      <Button type="button" size="xs" variant="outline" disabled={session.used || expired} onClick={() => void copy()}>复制配对码</Button>
      {copyStatus && <span className="text-xs text-muted-foreground">{copyStatus}</span>}
    </div>}
    <div className="flex items-center justify-between gap-2">
      <h4 className="text-sm font-medium">主机接入审批队列</h4>
      <Button type="button" size="xs" variant="ghost" disabled={busy || queue.loading} onClick={queue.reload}>刷新</Button>
    </div>
    {queue.loading ? <p role="status" className="text-xs text-muted-foreground">正在读取接入申请…</p>
      : queue.error ? <p role="alert" className="text-xs text-negative">{formatUserError(queue.error, "读取接入申请").inlineText}</p>
      : <PairingRequests requests={queue.data ?? []} busy={busy} onDecide={decide} />}
    {error && <p role="alert" className="text-xs text-negative">{error}</p>}
  </div>;
}

export function PairingRequests({ requests, busy, onDecide }: {
  requests: PendingPairingRequest[];
  busy: boolean;
  onDecide: (request: PendingPairingRequest, allow: boolean) => void;
}) {
  const pending = requests.filter(item => item.state === "pending" && Date.parse(item.expires_at) > Date.now());
  if (!pending.length) return <p className="text-xs text-muted-foreground">暂无待处理的设备请求</p>;
  return <ul className="grid min-w-0 gap-2">
    {pending.map(item => <li key={item.request_id} className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="min-w-0 flex-auto">
        <p className="break-all text-sm font-medium">{item.device_name || "未命名设备"}</p>
        <p className="break-all font-mono text-xs text-muted-foreground">IP {item.client_ip || "—"} · 指纹 {item.fingerprint || "—"}</p>
      </div>
      <Button type="button" size="xs" disabled={busy} onClick={() => onDecide(item, true)}>允许接入</Button>
      <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => onDecide(item, false)}>拒绝</Button>
    </li>)}
  </ul>;
}

function RealtimeRow() {
  const status = useGo(Sync.realtimeStatus, []);
  const { data, reload } = status;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!data?.running || busy) return;
    const timer = window.setInterval(reload, 3000);
    return () => window.clearInterval(timer);
  }, [data?.running, busy, reload]);
  const toggle = async () => {
    setBusy(true);
    setError("");
    try {
      if (data?.running) await Sync.stopRealtime();
      else await Sync.startRealtime();
    } catch (cause) {
      setError(formatUserError(cause, "切换实时同步").inlineText);
    } finally {
      reload();
      setBusy(false);
    }
  };
  return <div className="flex flex-wrap items-center justify-between gap-2 py-3" data-testid="sync-realtime-status">
    {data ? <RealtimePulse status={data} /> : <p className="text-xs text-muted-foreground" role="status">
      {status.error ? formatUserError(status.error, "读取实时同步状态").inlineText : "正在读取实时同步状态…"}
    </p>}
    <Button type="button" size="xs" variant="outline" disabled={status.loading || busy}
      onClick={data ? toggle : reload}>{data ? data.running ? "暂停实时同步" : "开启实时同步" : "刷新状态"}</Button>
    {error && <p role="alert" className="basis-full text-xs text-negative">{error}</p>}
  </div>;
}

export function RealtimePulse({ status }: { status: RealtimeStatus }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span role="status" className={cn("rounded-full border px-2 py-0.5", status.connected ? "border-positive/35 bg-positive-bg text-positive"
      : status.running ? "border-warning/35 bg-warning-bg text-warning" : "border-border bg-muted")}>
      {status.connected ? "实时同步已连接" : status.running ? "重连中" : "实时同步未开启"}
    </span>
    <span className="tabular-nums">游标 {status.last_cursor}</span>
    <span>自动推送 {status.auto_push_enabled ? "已开启" : "已关闭"}</span>
    <span>最近事件 {formatSyncTimestamp(status.last_event_at ?? null)}</span>
  </div>;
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
          <PairingApprovalPanel onAnnounce={onAnnounce} />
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

export const DEFAULT_BYPASS_HOST_PRESETS: readonly string[] = [
  "localhost",
  "*.local",
  "192.168.0.0/16",
  "100.64.0.0/10",
] as const;

export function proxyTypeBadgeLabel(type: string): string {
  const norm = type.trim().toLowerCase();
  if (norm === "socks5") return "SOCKS5";
  if (norm === "http") return "HTTP";
  if (norm === "https") return "HTTPS";
  if (norm === "direct") return "直连";
  return type.toUpperCase();
}

export function formatProxyProfileEndpoint(profile: Pick<ProxyProfileView, "type" | "host" | "port">): string {
  if (profile.type === "direct") return "直接连接（不经过代理）";
  const host = profile.host.includes(":") ? `[${profile.host}]` : profile.host;
  return `${host}:${profile.port}`;
}

export function proxyRouteDecisionMeta(decision: string, ok: boolean): {
  label: string;
  dotState: "ok" | "bypass" | "warn" | "error";
  badgeClassName: string;
} {
  if (!ok) {
    return {
      label: decision === "direct_bypass" ? "直连绕过失败" : decision === "proxy" ? "代理连接失败" : "直连失败",
      dotState: "error",
      badgeClassName: "border-negative/35 bg-negative-bg text-negative",
    };
  }
  if (decision === "direct_bypass") {
    return {
      label: "直连绕过 (内网)",
      dotState: "bypass",
      badgeClassName: "border-info/35 bg-info-bg text-info-text",
    };
  }
  if (decision === "proxy") {
    return {
      label: "经代理连接",
      dotState: "ok",
      badgeClassName: "border-positive/35 bg-positive-bg text-positive",
    };
  }
  return {
    label: "直连",
    dotState: "ok",
    badgeClassName: "border-border bg-muted text-foreground",
  };
}

export function normalizeBypassRuleInput(raw: string): string {
  return raw.trim().toLowerCase();
}

export type ProfilePingState =
  | { status: "idle" }
  | { status: "probing" }
  | { status: "done"; result: ProxyTestResult }
  | { status: "error"; message: string };

export function formatProfilePingStatus(
  profile: Pick<ProxyProfileView, "type">,
  pingState?: ProfilePingState,
): { text: string; tone: "ok" | "error" | "muted" } {
  const proto = (profile.type || "socks5").trim().toLowerCase() || "socks5";
  if (!pingState || pingState.status === "idle") {
    return { text: `${proto}: 待探测`, tone: "muted" };
  }
  if (pingState.status === "probing") {
    return { text: `${proto}: 测试中…`, tone: "muted" };
  }
  if (pingState.status === "error") {
    const shortReason = pingState.message.trim().slice(0, 36);
    return {
      text: shortReason ? `${proto}: 不可达 · ${shortReason}` : `${proto}: 不可达`,
      tone: "error",
    };
  }
  const res = pingState.result;
  if (res.ok) {
    const ms = Math.max(0, Math.round(res.latency_ms));
    if (proto === "direct") {
      return { text: `direct: 直连可用 (ping: ${ms} 毫秒)`, tone: "ok" };
    }
    return { text: `${proto}: 已连接 (ping: ${ms} 毫秒)`, tone: "ok" };
  }
  const shortReason = (res.error ?? "").trim().slice(0, 36);
  return {
    text: shortReason ? `${proto}: 不可达 · ${shortReason}` : `${proto}: 不可达`,
    tone: "error",
  };
}

export interface SyncProxyPanelProps {
  serverUrl?: string;
  openProxySignal?: number;
  onAnnounce?: (message: string) => void;
}

/**
 * 类 Telegram 原生多配置代理面板（使用 div 容器避免 cardWalls）：
 * - 支持 SOCKS5 / HTTP / HTTPS / 直连配置增删改与 1 键切换
 * - 支持自动绕过局域网与 Tailscale 等内网地址、SyncHub 局域网协同代理开关与自定义 bypass_hosts
 * - 支持真实代理连通性与延迟探测（区分「直连绕过 (内网)」「经代理连接」「直连」）
 */
export function SyncProxyPanel({
  serverUrl = "",
  openProxySignal = 0,
  onAnnounce,
}: SyncProxyPanelProps) {
  const probeUrlInputId = useId();
  const bypassInputId = useId();
  const bypassLanSwitchId = useId();
  const proxyHubSwitchId = useId();

  const [config, setConfig] = useState<ProxyConfigView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [proxyDialogOpen, setProxyDialogOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<ProxyProfileView | null>(null);

  const [probeUrlDraft, setProbeUrlDraft] = useState("");
  const [testing, setTesting] = useState(false);
  const [probeResult, setProbeResult] = useState<ProxyTestResult | null>(null);

  const [lanRulesOpen, setLanRulesOpen] = useState(false);
  const [bypassDraft, setBypassDraft] = useState("");

  const [pingMap, setPingMap] = useState<Record<string, ProfilePingState>>({});
  const pingMapRef = useRef<Record<string, ProfilePingState>>({});
  const mountedRef = useRef(true);
  const probeEpochRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const emitProxyChanged = useCallback(
    (cfg: ProxyConfigView, map: Record<string, ProfilePingState> = pingMapRef.current) => {
      const activePing = cfg.active_profile_id ? map[cfg.active_profile_id] : undefined;
      const lastProbeOk =
        activePing?.status === "done"
          ? activePing.result.ok
          : activePing?.status === "error"
            ? false
            : undefined;
      const lastLatencyMs =
        activePing?.status === "done" && activePing.result.ok
          ? activePing.result.latency_ms
          : null;
      dispatchSyncProxyChanged({
        config: cfg,
        ...(lastProbeOk !== undefined ? { lastProbeOk, lastLatencyMs } : {}),
      });
    },
    [],
  );

  const probeProfiles = useCallback(
    async (cfg: ProxyConfigView) => {
      const epoch = ++probeEpochRef.current;
      if (cfg.profiles.length === 0) {
        pingMapRef.current = {};
        if (mountedRef.current) {
          setPingMap({});
        }
        emitProxyChanged(cfg, {});
        return;
      }

      const initial: Record<string, ProfilePingState> = {};
      for (const p of cfg.profiles) {
        initial[p.id] = { status: "probing" };
      }
      pingMapRef.current = initial;
      if (mountedRef.current) {
        setPingMap(initial);
      }
      emitProxyChanged(cfg, initial);

      await Promise.allSettled(
        cfg.profiles.map(async (profile) => {
          try {
            const res = await SyncProxy.testConnection({ profile_id: profile.id });
            if (!mountedRef.current || probeEpochRef.current !== epoch) return;
            const nextMap: Record<string, ProfilePingState> = {
              ...pingMapRef.current,
              [profile.id]: { status: "done", result: res },
            };
            pingMapRef.current = nextMap;
            setPingMap(nextMap);
            if (profile.id === cfg.active_profile_id) {
              emitProxyChanged(cfg, nextMap);
            }
          } catch (err) {
            if (!mountedRef.current || probeEpochRef.current !== epoch) return;
            const message = formatUserError(err, "探测代理").description;
            const nextMap: Record<string, ProfilePingState> = {
              ...pingMapRef.current,
              [profile.id]: { status: "error", message },
            };
            pingMapRef.current = nextMap;
            setPingMap(nextMap);
            if (profile.id === cfg.active_profile_id) {
              emitProxyChanged(cfg, nextMap);
            }
          }
        }),
      );
    },
    [emitProxyChanged],
  );

  const loadConfig = useCallback(async () => {
    try {
      const next = await SyncProxy.config();
      if (!mountedRef.current) return;
      setConfig(next);
      setError(null);
      void probeProfiles(next);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(formatUserError(err, "读取网络代理配置").description);
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [probeProfiles]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const lastHandledSignalRef = useRef(0);
  useEffect(() => {
    if (openProxySignal <= 0 || loading) return;
    if (openProxySignal === lastHandledSignalRef.current) return;
    lastHandledSignalRef.current = openProxySignal;
    const active =
      config?.profiles.find((p) => p.id === config.active_profile_id) ?? null;
    setEditingProfile(active);
    setProxyDialogOpen(true);
  }, [openProxySignal, loading, config]);

  const applySettings = async (
    patch: Partial<{
      enabled: boolean;
      active_profile_id: string;
      bypass_private_lan: boolean;
      bypass_hosts: string[];
      proxy_for_lan_hub: boolean;
    }>,
    announceMsg: string,
  ) => {
    if (!config || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await SyncProxy.updateSettings({
        enabled: patch.enabled ?? config.enabled,
        active_profile_id: patch.active_profile_id ?? config.active_profile_id,
        bypass_private_lan: patch.bypass_private_lan ?? config.bypass_private_lan,
        bypass_hosts: patch.bypass_hosts ?? config.bypass_hosts,
        proxy_for_lan_hub: patch.proxy_for_lan_hub ?? config.proxy_for_lan_hub,
      });
      setConfig(next);
      emitProxyChanged(next);
      void probeProfiles(next);
      onAnnounce?.(announceMsg);
    } catch (err) {
      setError(formatUserError(err, "更新代理设置").description);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async (enabled: boolean) => {
    if (!config) return;
    if (enabled && !config.active_profile_id && config.profiles.length === 0) {
      setEditingProfile(null);
      setProxyDialogOpen(true);
      onAnnounce?.("请先添加至少一个代理配置");
      return;
    }
    const nextActiveId =
      enabled && !config.active_profile_id && config.profiles.length > 0
        ? config.profiles[0]!.id
        : config.active_profile_id;
    await applySettings(
      { enabled, active_profile_id: nextActiveId },
      enabled ? "已启用原生网络代理" : "已关闭网络代理，恢复直连",
    );
  };

  const handleSelectProfile = async (profile: ProxyProfileView) => {
    if (!config || busy) return;
    await applySettings(
      { enabled: true, active_profile_id: profile.id },
      `已启用代理「${profile.name || formatProxyProfileEndpoint(profile)}」`,
    );
  };

  const handleDeleteProfile = async (profile: ProxyProfileView) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await SyncProxy.deleteProfile(profile.id);
      setConfig(next);
      setProbeResult(null);
      emitProxyChanged(next);
      void probeProfiles(next);
      onAnnounce?.(`已删除代理配置「${profile.name}」`);
    } catch (err) {
      setError(formatUserError(err, "删除代理配置").description);
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    if (testing) return;
    const rawTarget = probeUrlDraft.trim() || serverUrl.trim();
    if (rawTarget) {
      const invalid = validateServerBaseUrl(rawTarget);
      if (invalid) {
        setError(invalid);
        return;
      }
    }
    setTesting(true);
    setError(null);
    try {
      const res = await SyncProxy.testConnection({
        ...(config?.active_profile_id ? { profile_id: config.active_profile_id } : {}),
        ...(rawTarget ? { target_url: rawTarget } : {}),
      });
      setProbeResult(res);
      if (config) {
        if (config.active_profile_id) {
          const nextMap: Record<string, ProfilePingState> = {
            ...pingMapRef.current,
            [config.active_profile_id]: { status: "done", result: res },
          };
          pingMapRef.current = nextMap;
          setPingMap(nextMap);
          emitProxyChanged(config, nextMap);
        }
        void probeProfiles(config);
      }
      const meta = proxyRouteDecisionMeta(res.route_decision, res.ok);
      onAnnounce?.(
        res.ok
          ? `代理测试成功：${meta.label} · ${res.latency_ms}ms`
          : `代理测试未通过：${res.error || meta.label}`,
      );
    } catch (err) {
      setError(formatUserError(err, "测试代理连通性").description);
    } finally {
      setTesting(false);
    }
  };

  const handleAddBypassHost = async (rawRule: string) => {
    if (!config) return;
    const norm = normalizeBypassRuleInput(rawRule);
    if (!norm) return;
    if (config.bypass_hosts.includes(norm)) {
      setBypassDraft("");
      return;
    }
    await applySettings(
      { bypass_hosts: [...config.bypass_hosts, norm] },
      `已添加内网直连规则 ${norm}`,
    );
    setBypassDraft("");
  };

  const handleRemoveBypassHost = async (rule: string) => {
    if (!config) return;
    await applySettings(
      { bypass_hosts: config.bypass_hosts.filter((item) => item !== rule) },
      `已移除内网直连规则 ${rule}`,
    );
  };

  const profiles = config?.profiles ?? [];
  const enabled = Boolean(config?.enabled);
  const activeProfile =
    profiles.find((p) => p.id === config?.active_profile_id) ?? null;
  const bypassLan = config?.bypass_private_lan ?? true;
  const proxyForLanHub = config?.proxy_for_lan_hub ?? false;
  const bypassHosts = config?.bypass_hosts ?? [];

  const activePing = activeProfile ? pingMap[activeProfile.id] : undefined;
  const activePingFailed =
    activePing?.status === "error" || (activePing?.status === "done" && !activePing.result.ok);

  const statusDotState: "ok" | "bypass" | "warn" | "error" | "idle" = !enabled
    ? "idle"
    : !activeProfile
      ? "warn"
      : activePingFailed
        ? "error"
        : activeProfile.type === "direct"
          ? "bypass"
          : "ok";

  const statusLabel = !enabled
    ? "代理关闭 · 直连"
    : !activeProfile
      ? "已启用 · 请选择节点"
      : activeProfile.type === "direct"
        ? "已启用 · 直连"
        : activePing?.status === "done" && activePing.result.ok
          ? `${activeProfile.name || formatProxyProfileEndpoint(activeProfile)} · ${activePing.result.latency_ms}ms`
          : activePingFailed
            ? `${activeProfile.name || formatProxyProfileEndpoint(activeProfile)} · 不可达`
            : `已启用 · ${activeProfile.name || formatProxyProfileEndpoint(activeProfile)}`;

  const probeMeta = probeResult
    ? proxyRouteDecisionMeta(probeResult.route_decision, probeResult.ok)
    : null;

  return (
    <div
      id="sync-proxy-panel"
      data-testid="sync-proxy-panel"
      className="mt-4 scroll-mt-24 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Globe className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            网络代理
          </h3>
          <p className="text-xs text-muted-foreground">
            类 Telegram 原生代理偏好设置：同步引擎、账号鉴权与远程内网同步共用同一代理策略
          </p>
        </div>

        <span
          role="status"
          data-testid="sync-proxy-status-badge"
          className={cn(
            "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium",
            statusDotState === "ok"
              ? "border-positive/35 bg-positive-bg text-positive"
              : statusDotState === "bypass"
                ? "border-info/35 bg-info-bg text-info-text"
                : statusDotState === "error"
                  ? "border-negative/35 bg-negative-bg text-negative"
                  : statusDotState === "warn"
                    ? "border-warning/40 bg-warning-bg text-warning"
                    : "border-border bg-muted text-muted-foreground",
          )}
        >
          <span
            className="ys-proxy-dot shrink-0"
            data-state={statusDotState}
            aria-hidden="true"
          />
          <span className="max-w-36 truncate">{statusLabel}</span>
        </span>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="sync-proxy-error"
          className="mb-3 rounded-lg border border-negative/35 bg-negative-bg px-3 py-2 text-xs text-negative"
        >
          {error}
        </div>
      )}

      {/* 顶部双开关主卡（Telegram macOS 代理偏好设置风格） */}
      <div
        data-testid="sync-proxy-master-card"
        className="divide-y divide-border rounded-lg border border-border bg-background"
      >
        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <label htmlFor="sync-proxy-enable-switch" className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
            <span className="font-medium text-foreground">代理</span>
            <span className="text-muted-foreground">
              启用后，云同步与账号鉴权优先经由下方选中的代理节点连接
            </span>
          </label>
          <Switch
            id="sync-proxy-enable-switch"
            size="sm"
            className="max-md:min-h-6"
            checked={enabled}
            disabled={loading || busy}
            data-testid="sync-proxy-enable-switch"
            aria-label="代理"
            onCheckedChange={(checked) => void handleToggleEnabled(checked)}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <label htmlFor={proxyHubSwitchId} className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
            <span className="font-medium text-foreground">对局域网 / 内网同步启用代理</span>
            <span className="text-muted-foreground">
              开启后，SyncHub 与 10.x / 192.168.x 等远程内网连接也经由当前代理路由
            </span>
          </label>
          <Switch
            id={proxyHubSwitchId}
            size="sm"
            className="max-md:min-h-6"
            checked={proxyForLanHub}
            disabled={loading || busy}
            data-testid="sync-proxy-lan-hub-switch"
            aria-label="对局域网 / 内网同步启用代理"
            onCheckedChange={(checked) =>
              void applySettings(
                { proxy_for_lan_hub: checked },
                checked ? "已开启对局域网 / 内网同步启用代理" : "已恢复局域网 / 内网同步直连",
              )
            }
          />
        </div>
      </div>

      {/* 代理节点配置列表 */}
      <div className="mt-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            代理服务器（{profiles.length}）
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || busy}
            data-testid="sync-proxy-add-btn"
            onClick={() => {
              setEditingProfile(null);
              setProxyDialogOpen(true);
            }}
          >
            <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            添加代理
          </Button>
        </div>

        {profiles.length === 0 ? (
          <p
            data-testid="sync-proxy-empty"
            className="rounded-lg border border-dashed border-border bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground"
          >
            暂未添加代理配置；默认直连。可点击「添加代理」配置 SOCKS5 / HTTP / HTTPS 节点。
          </p>
        ) : (
          <ul
            data-testid="sync-proxy-profile-list"
            className="divide-y divide-border rounded-lg border border-border bg-background"
          >
            {profiles.map((profile) => {
              const isSelected = profile.id === config?.active_profile_id;
              const isActiveSelected = enabled && isSelected;
              const endpointText =
                profile.type === "direct" ? "直接连接" : formatProxyProfileEndpoint(profile);
              const trimmedName = profile.name.trim();
              const showNameTag = Boolean(trimmedName) && trimmedName !== endpointText;
              const pingStatus = formatProfilePingStatus(profile, pingMap[profile.id]);

              return (
                <li
                  key={profile.id}
                  data-testid={`sync-proxy-profile-${profile.id}`}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                >
                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`sync-proxy-select-${profile.id}`}
                    aria-pressed={isActiveSelected}
                    onClick={() => void handleSelectProfile(profile)}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded-full border",
                        isActiveSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : isSelected
                            ? "border-primary/45 bg-muted text-primary"
                            : "border-border bg-background",
                      )}
                    >
                      {isSelected && <Check className="size-2.5" strokeWidth={2.5} aria-hidden="true" />}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-foreground">
                        <span className="num truncate font-mono">{endpointText}</span>
                        {showNameTag && (
                          <span className="max-w-36 truncate rounded border border-border bg-muted/60 px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                            {trimmedName}
                          </span>
                        )}
                        {profile.has_password && (
                          <span className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                            <Lock className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            凭据
                          </span>
                        )}
                      </span>
                      <span
                        data-testid={`sync-proxy-ping-${profile.id}`}
                        className={cn(
                          "num truncate text-xs",
                          pingStatus.tone === "ok"
                            ? "text-positive"
                            : pingStatus.tone === "error"
                              ? "text-negative"
                              : "text-muted-foreground",
                        )}
                      >
                        {pingStatus.text}
                      </span>
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="xs" className="w-6 px-0"
                      variant="ghost"
                      disabled={busy}
                      data-testid={`sync-proxy-edit-${profile.id}`}
                      aria-label={`编辑代理 ${profile.name}`}
                      onClick={() => {
                        setEditingProfile(profile);
                        setProxyDialogOpen(true);
                      }}
                    >
                      <Info className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="xs" className="w-6 px-0"
                      variant="ghost"
                      disabled={busy}
                      data-testid={`sync-proxy-delete-${profile.id}`}
                      aria-label={`删除代理 ${profile.name}`}
                      onClick={() => void handleDeleteProfile(profile)}
                    >
                      <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 连通性与延迟探测 */}
      <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={probeUrlInputId} className="sr-only">
            代理连通性测试目标地址
          </label>
          <Input
            id={probeUrlInputId}
            type="url"
            value={probeUrlDraft}
            placeholder={
              serverUrl
                ? `测试目标（默认 ${serverUrl}）`
                : "输入目标 URL（例如 http://192.168.1.10:8787 或 https://sync.example.com）"
            }
            data-testid="sync-proxy-probe-input"
            className="h-8 min-w-0 flex-1 font-mono text-xs max-md:text-base"
            onChange={(e) => setProbeUrlDraft(e.target.value)}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={testing || loading}
            aria-busy={testing}
            data-testid="sync-proxy-test-btn"
            onClick={() => void handleTestConnection()}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {testing ? "正在测试…" : "测试连通性"}
          </Button>
        </div>

        {probeResult && probeMeta && (
          <div
            role="status"
            aria-live="polite"
            data-testid="sync-proxy-test-result"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="ys-proxy-dot shrink-0"
                data-state={probeMeta.dotState}
                aria-hidden="true"
              />
              <span
                data-testid="sync-proxy-route-badge"
                className={cn(
                  "inline-flex h-6 items-center rounded-full border px-2 text-xs font-medium",
                  probeMeta.badgeClassName,
                )}
              >
                {probeMeta.label}
              </span>
              {probeResult.target_host && (
                <span className="num font-mono text-foreground">{probeResult.target_host}</span>
              )}
              {probeResult.proxy_summary && (
                <span className="num font-mono text-muted-foreground">
                  经 {probeResult.proxy_summary}
                </span>
              )}
            </div>
            <div className="num flex flex-wrap items-center gap-2 text-muted-foreground">
              <span>{probeResult.latency_ms}ms</span>
              {probeResult.status_code ? <span>HTTP {probeResult.status_code}</span> : null}
              {!probeResult.ok && probeResult.error && (
                <span className="text-negative">{probeResult.error}</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 可折叠：高级分流规则 */}
      <div className="mt-3 border-t border-border pt-3">
        <button
          type="button"
          aria-expanded={lanRulesOpen}
          data-testid="sync-proxy-lan-toggle"
          onClick={() => setLanRulesOpen((v) => !v)}
          className="flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-1 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="flex flex-wrap items-center gap-2">
            <span>高级分流规则</span>
            <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-xs font-normal text-muted-foreground">
              {bypassLan ? "自动绕过内网" : "所有地址走代理"} · {bypassHosts.length} 条自定义
            </span>
          </span>
          <ChevronDown
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150", lanRulesOpen && "rotate-180")}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>

        {lanRulesOpen && (
          <div
            data-testid="sync-proxy-lan-panel"
            className="mt-2.5 flex flex-col gap-3 rounded-lg border border-border bg-muted/25 p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <label htmlFor={bypassLanSwitchId} className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
                <span className="font-medium text-foreground">自动绕过局域网与内网地址</span>
                <span className="text-muted-foreground">
                  localhost、*.local、192.168.0.0/16、10.0.0.0/8、172.16.0.0/12 与 Tailscale (100.64.0.0/10) 直接连接
                </span>
              </label>
              <Switch
                id={bypassLanSwitchId}
                size="sm"
                className="max-md:min-h-6"
                checked={bypassLan}
                disabled={busy}
                data-testid="sync-proxy-bypass-lan-switch"
                onCheckedChange={(checked) =>
                  void applySettings(
                    { bypass_private_lan: checked },
                    checked ? "已开启局域网与内网自动直连绕过" : "已关闭局域网自动直连绕过",
                  )
                }
              />
            </div>

            <div className="flex flex-col gap-2 border-t border-border pt-2.5">
              <label htmlFor={bypassInputId} className="text-xs font-medium text-foreground">
                自定义直连域名 / CIDR 列表（bypass_hosts）
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id={bypassInputId}
                  type="text"
                  value={bypassDraft}
                  placeholder="例如 *.corp.internal 或 192.168.88.0/24"
                  data-testid="sync-proxy-bypass-input"
                  className="h-8 min-w-0 flex-1 font-mono text-xs max-md:text-base"
                  onChange={(e) => setBypassDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddBypassHost(bypassDraft);
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !bypassDraft.trim()}
                  data-testid="sync-proxy-bypass-add-btn"
                  onClick={() => void handleAddBypassHost(bypassDraft)}
                >
                  添加规则
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {DEFAULT_BYPASS_HOST_PRESETS.filter((preset) => !bypassHosts.includes(preset)).map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void handleAddBypassHost(preset)}
                    className="font-mono"
                  >
                    + {preset}
                  </Button>
                ))}
              </div>

              {bypassHosts.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" data-testid="sync-proxy-bypass-list">
                  {bypassHosts.map((rule) => (
                    <li
                      key={rule}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 font-mono text-xs text-foreground"
                    >
                      <span>{rule}</span>
                      <Button
                        type="button"
                        size="xs" className="w-6 px-0"
                        variant="ghost"
                        disabled={busy}
                        aria-label={`移除直连规则 ${rule}`}
                        data-testid={`sync-proxy-bypass-remove-${rule}`}
                        onClick={() => void handleRemoveBypassHost(rule)}
                      >
                        <X className="size-3" strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      <SyncProxyDialog
        open={proxyDialogOpen}
        editingProfile={editingProfile}
        activeProfileId={config?.active_profile_id ?? ""}
        onClose={() => {
          setProxyDialogOpen(false);
          setEditingProfile(null);
        }}
        onSaved={(nextConfig, message) => {
          setConfig(nextConfig);
          setProbeResult(null);
          emitProxyChanged(nextConfig);
          void probeProfiles(nextConfig);
          onAnnounce?.(message);
        }}
      />
    </div>
  );
}

export interface SyncSectionProps {
  asOf: string;
  openProxySignal?: number;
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

function isUnconfiguredSyncError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return /未配置|未登录|not configured|not authenticated|演示数据集|permission_denied/i.test(raw);
}

function shortSyncId(id: string): string {
  const trimmed = id.trim();
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`;
}

export interface SyncDevicesSessionsPanelProps {
  serverUrl: string;
  onAnnounce?: (message: string) => void;
}

/**
 * Hub 设备与会话治理面板（普通 div 容器，避免 cardWalls）：
 * - 已登录 AuthProvider 时经 auth-client（SyncProxy.RelayAuthRequest）请求 /v1/devices 与 /v1/auth/sessions
 * - 否则回退到原生 Sync.ListDevices / Sync.ListSessions（读取 syncclient 托管凭据）
 */
export function SyncDevicesSessionsPanel({ serverUrl, onAnnounce }: SyncDevicesSessionsPanelProps) {
  const { session, serverBaseUrl, logout } = useAuth();
  const [devices, setDevices] = useState<HubDevice[]>([]);
  const [sessions, setSessions] = useState<HubSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [unconfigured, setUnconfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const effectiveServerUrl = serverBaseUrl || serverUrl;
  const useAuthRelay = session.status === "authenticated";

  const loadGovernance = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let devList: HubDevice[];
      let sessList: HubSession[];
      if (useAuthRelay) {
        [devList, sessList] = await Promise.all([
          listHubDevicesWithSession(effectiveServerUrl, session.refreshRef),
          listHubSessionsWithSession(effectiveServerUrl, session.refreshRef),
        ]);
      } else {
        [devList, sessList] = await Promise.all([Sync.listDevices(), Sync.listSessions()]);
      }
      if (!mountedRef.current) return;
      const normalizedDevices = (Array.isArray(devList) ? devList : []).map((d) => ({
        ...d,
        current: Boolean(d.current || (session.deviceId && d.device_id === session.deviceId)),
      }));
      const normalizedSessions = (Array.isArray(sessList) ? sessList : []).map((s) => ({
        ...s,
        current: Boolean(s.current || (session.sessionId && s.session_id === session.sessionId)),
      }));
      setDevices(normalizedDevices);
      setSessions(normalizedSessions);
      setUnconfigured(false);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isUnconfiguredSyncError(err)) {
        setDevices([]);
        setSessions([]);
        setUnconfigured(true);
        setError(null);
      } else {
        setError(formatUserError(err, "读取设备与会话列表").description);
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [useAuthRelay, effectiveServerUrl, session.refreshRef, session.deviceId, session.sessionId]);

  useEffect(() => {
    void loadGovernance();
  }, [loadGovernance]);

  const handleRevokeDevice = async (device: HubDevice) => {
    if (busyKey || device.current || device.status === "revoked") return;
    setBusyKey(`dev:${device.device_id}`);
    setError(null);
    try {
      if (useAuthRelay) {
        await revokeHubDeviceWithSession(effectiveServerUrl, session.refreshRef, device.device_id);
      } else {
        await Sync.revokeDevice(device.device_id);
      }
      onAnnounce?.(`已撤销设备「${device.device_name || device.device_id}」`);
      await loadGovernance();
    } catch (err) {
      setError(formatUserError(err, "撤销设备").description);
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  const handleRevokeSession = async (sess: HubSession) => {
    if (busyKey || sess.status === "revoked") return;
    setBusyKey(`ses:${sess.session_id}`);
    setError(null);
    try {
      if (useAuthRelay) {
        await revokeHubSessionWithSession(effectiveServerUrl, session.refreshRef, sess.session_id);
        if (sess.current) {
          await logout();
        }
      } else {
        await Sync.revokeSession(sess.session_id);
      }
      onAnnounce?.(`已注销会话 ${shortSyncId(sess.session_id)}`);
      await loadGovernance();
    } catch (err) {
      setError(formatUserError(err, "注销会话").description);
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  return (
    <div
      data-testid="sync-governance-panel"
      className="mt-4 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Laptop className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            设备与会话管理
          </h3>
          <p className="text-xs text-muted-foreground">
            查看当前账号已注册的同步设备与活跃会话；撤销非本机设备或会话后，对应令牌将立即失效
          </p>
        </div>

        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={loading || busyKey !== null}
          data-testid="sync-governance-refresh-btn"
          onClick={() => void loadGovernance()}
        >
          <RefreshCw className="size-3" strokeWidth={1.75} aria-hidden="true" />
          刷新列表
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="sync-governance-error"
          className="mb-3 rounded-lg border border-negative/35 bg-negative-bg px-3 py-2 text-xs text-negative"
        >
          {error}
        </div>
      )}

      {unconfigured ? (
        <p
          data-testid="sync-governance-unconfigured"
          className="rounded-lg border border-dashed border-border bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground"
        >
          登录同步账号或配置本机同步托管后，可在此查看并撤销关联设备与活跃会话。
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {/* 设备列表 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              已注册设备（{devices.length}）
            </span>
            {devices.length === 0 ? (
              <p
                data-testid="sync-devices-empty"
                className="rounded-lg border border-dashed border-border bg-muted/25 px-3 py-2 text-xs text-muted-foreground"
              >
                {loading ? "正在读取设备列表…" : "暂无已注册同步设备"}
              </p>
            ) : (
              <ul
                data-testid="sync-devices-list"
                className="divide-y divide-border rounded-lg border border-border bg-background"
              >
                {devices.map((dev) => {
                  const revoked = dev.status === "revoked";
                  const plat = PLATFORM_LABELS[dev.platform] ?? (dev.platform || "未知平台");
                  const lastSeen = formatSyncTimestamp(dev.last_seen_at || dev.created_at || null);
                  const revoking = busyKey === `dev:${dev.device_id}`;
                  return (
                    <li
                      key={dev.device_id}
                      data-testid={`sync-device-item-${dev.device_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-foreground">
                            {dev.device_name || shortSyncId(dev.device_id)}
                          </span>
                          {dev.current && (
                            <span
                              data-testid={`sync-device-current-${dev.device_id}`}
                              className="inline-flex h-5 items-center rounded-full border border-positive/35 bg-positive-bg px-2 text-xs font-medium text-positive"
                            >
                              当前设备
                            </span>
                          )}
                          <span
                            className={cn(
                              "inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium",
                              revoked
                                ? "border-border bg-muted text-muted-foreground"
                                : "border-border bg-muted/40 text-foreground",
                            )}
                          >
                            {revoked ? "已撤销" : "正常"}
                          </span>
                        </div>
                        <span className="num truncate text-xs text-muted-foreground">
                          {plat} · 最近活跃 {lastSeen} · <span className="font-mono">{shortSyncId(dev.device_id)}</span>
                        </span>
                      </div>

                      {!dev.current && !revoked && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busyKey !== null}
                          data-testid={`sync-revoke-device-${dev.device_id}`}
                          onClick={() => void handleRevokeDevice(dev)}
                        >
                          {revoking ? "撤销中…" : "撤销设备"}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* 会话列表 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              同步会话（{sessions.length}）
            </span>
            {sessions.length === 0 ? (
              <p
                data-testid="sync-sessions-empty"
                className="rounded-lg border border-dashed border-border bg-muted/25 px-3 py-2 text-xs text-muted-foreground"
              >
                {loading ? "正在读取会话列表…" : "暂无活跃会话记录"}
              </p>
            ) : (
              <ul
                data-testid="sync-sessions-list"
                className="divide-y divide-border rounded-lg border border-border bg-background"
              >
                {sessions.map((sess) => {
                  const revoked = sess.status === "revoked";
                  const expires = formatSyncTimestamp(sess.expires_at || sess.created_at || null);
                  const revoking = busyKey === `ses:${sess.session_id}`;
                  return (
                    <li
                      key={sess.session_id}
                      data-testid={`sync-session-item-${sess.session_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-foreground">
                            {sess.device_name || shortSyncId(sess.device_id)}
                          </span>
                          {sess.current && (
                            <span
                              data-testid={`sync-session-current-${sess.session_id}`}
                              className="inline-flex h-5 items-center rounded-full border border-positive/35 bg-positive-bg px-2 text-xs font-medium text-positive"
                            >
                              当前会话
                            </span>
                          )}
                          <span
                            className={cn(
                              "inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium",
                              revoked
                                ? "border-border bg-muted text-muted-foreground"
                                : "border-border bg-muted/40 text-foreground",
                            )}
                          >
                            {revoked ? "已撤销" : "有效"}
                          </span>
                        </div>
                        <span className="num truncate text-xs text-muted-foreground">
                          <span className="font-mono">{shortSyncId(sess.session_id)}</span> · 过期时间 {expires}
                        </span>
                      </div>

                      {!revoked && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busyKey !== null}
                          data-testid={`sync-revoke-session-${sess.session_id}`}
                          onClick={() => void handleRevokeSession(sess)}
                        >
                          {revoking ? "注销中…" : "注销会话"}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 设置页「同步」区：
 * - 未登录：单入口按钮直接显示「未登录」，点按打开登录 / 注册 / 忘记密码三表单弹窗
 * - 已登录：发丝线键值对展示邮箱、设备名、最后同步时间、令牌托管方式与登出 / 检查状态操作
 * - 断网降级：切换为本地只读同步提示并引导重新登录，绝不阻塞本机 SQLite 记账
 */
export function SyncSection({ asOf, openProxySignal, onAnnounce }: SyncSectionProps) {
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
  const [pairingCode, setPairingCode] = useState("");
  const [pairingDeviceName, setPairingDeviceName] = useState(() => session.deviceName || detectCurrentDevice().deviceName);
  const [pairingCodeMessage, setPairingCodeMessage] = useState("");
  const [radarOpen, setRadarOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [pairingMessage, setPairingMessage] = useState("");
  const serverUrl = (endpointEditing ? endpointDraft : serverBaseUrl).trim();

  const normalizedCode = pairingCode.replace(/[\s-]/g, "");
  const canSubmit = /^\d{6}$/.test(normalizedCode) && pairingDeviceName.trim() !== "";
  const submitPairingCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setPairingCodeMessage("");
    try {
      const request = await SyncHub.submitPairingCode(normalizedCode, pairingDeviceName.trim(), "");
      setPairingCodeMessage(request.device_name + " 的接入申请已提交，等待主机审批。");
      setPairingCode("");
    } catch (cause) {
      setPairingCodeMessage(/invalid.*code|YUNSHU_INVALID_ARGUMENT/i.test(String(cause))
        ? "配对码无效、已使用或已过期，请向主机获取新码。" : formatUserError(cause, "提交配对码").inlineText);
    } finally {
      setSubmitting(false);
    }
  };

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
            <Button type="button" size="xs" variant="outline" onClick={() => setRadarOpen(true)}>内网雷达发现</Button>
            <ConnectionTest key={serverUrl} serverUrl={serverUrl} />
            {pairingMessage && <p role="status" className="basis-full text-xs text-muted-foreground">{pairingMessage}</p>}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-start sm:gap-6">
          <p className="text-sm font-medium">输入 6 位配对码接入</p>
          <form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={submitPairingCode}>
            <Input aria-label="6 位配对码" autoComplete="one-time-code" inputMode="numeric" value={pairingCode} disabled={submitting}
              onChange={e => { setPairingCode(e.target.value); setPairingCodeMessage(""); }} placeholder="482-917" className="h-8 w-28 font-mono text-xs" />
            <label className="flex items-center gap-1 text-xs">设备名称
              <Input value={pairingDeviceName} disabled={submitting} onChange={e => setPairingDeviceName(e.target.value)} className="h-8 w-32 text-xs" />
            </label>
            <Button type="submit" size="xs" variant="outline" disabled={!canSubmit || submitting}>{submitting ? "提交中…" : "提交接入申请"}</Button>
            {pairingCodeMessage && <p role="status" className="basis-full text-xs text-muted-foreground">{pairingCodeMessage}</p>}
          </form>
        </div>
        <RealtimeRow />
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

      <SyncDevicesSessionsPanel
        serverUrl={serverUrl}
        onAnnounce={announce}
      />

      <SyncProxyPanel
        serverUrl={serverUrl}
        openProxySignal={openProxySignal}
        onAnnounce={announce}
      />
      {radarOpen && <SyncRadarDialog open onOpenChange={setRadarOpen} onSelectHub={hub => {
        setEndpointDraft(hub.hub_url);
        setEndpointEditing(true);
        setEndpointError(null);
        setPairingMessage("已填入同步服务地址，保存后生效。");
      }} />}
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
