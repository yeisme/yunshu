import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PulseWaveBeacon } from "@/components/yunshu/motion/FeedbackMotion";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Copy,
  Fingerprint,
  GitMerge,
  Globe,
  KeyRound,
  Laptop,
  LayoutGrid,
  Lock,
  LogOut,
  Plus,
  Power,
  QrCode,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Unlink,
  Wifi,
} from "lucide-react";
import {
  Sync,
  SyncHost,
  Widgets,
  type DeviceRecord,
  type HostStatus,
  type HubHealth,
  type PairingInfo,
  type RemoteDevice,
  type SyncConflict,
  type SyncStatus,
  type WidgetPrefs,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Notice, Panel } from "@/components/yunshu/kit";
import { SpatialCard } from "@/components/yunshu/spatial";
import {
  WidgetGalleryPreview,
  type WidgetSnapshotPreviewData,
} from "@/components/yunshu/mobile/WidgetGalleryPreview";
import { ConflictReviewDrawer } from "@/components/yunshu/sync/ConflictReviewDrawer";
import { dispatchSyncStateChanged, isSyncPaired } from "@/components/yunshu/sync/SyncStatusPill";
import { useWorkspace } from "@/lib/go";
import { getRpcAccessToken, getRpcBaseUrl } from "@/lib/go-rpc";
import { decodePairingURI, validateHubUrl } from "@/lib/pairing-uri";
import {
  beginPasskeyRegister,
  createPasskeyCredential,
  deletePasskey,
  finishPasskeyRegister,
  formatNetworkZoneLabel,
  isPasskeySupported,
  listPasskeys,
  listSessions,
  revokeOtherSessions,
  revokeSession,
  type PasskeyRecord,
  type RemoteClientOptions,
  type SessionRecord,
} from "@/lib/remote-auth";
import { cn } from "@/lib/utils";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export type SyncCenterTab = "client" | "host" | "widgets";

const EMPTY_WIDGET_SNAPSHOT: WidgetSnapshotPreviewData = {
  schema_version: 1,
  generated_at: "",
  as_of_date: "",
  stale_after_sec: 1800,
  currency: "CNY",
  privacy_masked: false,
  today: {
    state: "empty",
    month_expense_text: "¥0.00",
    today_expense_text: "¥0.00",
    safe_to_spend_text: "—",
    pending_count: 0,
  },
  budget: {
    state: "empty",
    used_percent: 0,
    remaining_text: "未设预算",
    top_categories: [],
  },
  upcoming_bills: [],
  recent_entries: [],
  quick_presets: [],
  sync_summary: {
    mode: "standalone",
    status: "idle",
    last_synced_at: "",
    pending_push_count: 0,
    open_conflicts_count: 0,
  },
};

const HEADLESS_DEPLOY_SNIPPET = [
  "# 1. 初始化个人加密同步库（交互设置密码并打印终端二维码）",
  "yunshud init --data-dir /var/lib/yunshud --hub-name \"家庭云枢账本\"",
  "",
  "# 2. 启动常驻无头服务（纯 E2EE 盲中继可省略 --enable-web 与 --ledger-db）",
  "yunshud serve --data-dir /var/lib/yunshud --listen :8787 --enable-web --ledger-db /var/lib/yunshud/ledger.db --web-dist ./web/dist",
  "",
  "# 3. 或直接通过 Docker Compose 一键部署（仓库内 deploy/docker-compose.yml）",
  "docker compose -f deploy/docker-compose.yml up -d",
].join("\n");

export function svgToDataUri(svg: string): string {
  const trimmed = svg.trim();
  if (!trimmed.startsWith("<svg")) return "";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
}

export function detectClientDeviceDefaults(platformHint?: string): { name: string; platform: string } {
  const raw = (platformHint ?? "").toLowerCase();
  if (raw.includes("ios")) return { name: "iPhone · 云枢", platform: "ios" };
  if (raw.includes("android")) return { name: "Android · 云枢", platform: "android" };
  if (raw.includes("darwin") || raw.includes("mac")) return { name: "Mac · 云枢桌面端", platform: "darwin" };
  if (raw.includes("win")) return { name: "Windows · 云枢桌面端", platform: "windows" };
  if (raw.includes("linux")) return { name: "Linux · 云枢桌面端", platform: "linux" };
  if (typeof navigator !== "undefined") {
    const ua = navigator.userAgent;
    if (/iPhone/i.test(ua)) return { name: "iPhone · 云枢", platform: "ios-pwa" };
    if (/iPad/i.test(ua)) return { name: "iPad · 云枢", platform: "ios-pwa" };
    if (/Android/i.test(ua)) return { name: "Android · 云枢", platform: "android-pwa" };
  }
  return { name: "云枢客户端", platform: "web" };
}

/** 根据当前连接态与设备类型智能选择同步中心默认分段 */
export function resolveInitialSyncTab(
  syncStatus: SyncStatus | null,
  hostStatus: HostStatus | null,
  platform?: string,
): SyncCenterTab {
  if (isSyncPaired(syncStatus)) return "client";
  if (hostStatus?.running) return "host";
  const p = (platform ?? "").toLowerCase();
  if (p === "darwin" || p === "windows" || p === "linux") return "host";
  return "client";
}

export function custodyLabel(mode?: string): string {
  switch (mode) {
    case "macos_keychain":
    case "darwin-keychain":
    case "keychain":
      return "macOS 系统钥匙串托管";
    case "mobile_keystore":
      return "系统安全区托管";
    case "ios-keychain":
      return "iOS Keychain 托管";
    case "android-keystore":
      return "Android Keystore 托管";
    case "windows_dpapi":
    case "windows-dpapi":
      return "Windows DPAPI 托管";
    case "linux-secret-service":
      return "Linux Secret Service 托管";
    case "memory":
      return "会话内存托管";
    case "unavailable":
      return "需解锁后托管";
    case "sealed-file":
      return "本机受保护密钥文件";
    default:
      return mode ? `密钥托管：${mode}` : "零明文落地托管";
  }
}

export function platformBadgeLabel(platform: string): string {
  switch (platform.toLowerCase()) {
    case "ios":
      return "iOS 原生";
    case "ios-pwa":
      return "iOS PWA";
    case "android":
      return "Android 原生";
    case "android-pwa":
      return "Android PWA";
    case "darwin":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    case "cli":
      return "CLI";
    default:
      return platform || "设备";
  }
}

export function parseQuickAddDeepLink(deepLink: string): {
  direction?: "expense" | "income" | "refund" | "transfer";
  categoryId?: string;
  amountStr?: string;
  text?: string;
} {
  try {
    const qIdx = deepLink.indexOf("?");
    if (qIdx < 0) return {};
    const params = new URLSearchParams(deepLink.slice(qIdx + 1));
    const dir = params.get("direction");
    return {
      direction:
        dir === "income" || dir === "refund" || dir === "transfer" || dir === "expense"
          ? dir
          : undefined,
      categoryId: params.get("category") || undefined,
      amountStr: params.get("amount") || undefined,
      text: params.get("text") || undefined,
    };
  } catch {
    return {};
  }
}

export function coerceWidgetSnapshot(raw: unknown): WidgetSnapshotPreviewData {
  if (!raw || typeof raw !== "object") return EMPTY_WIDGET_SNAPSHOT;
  const obj = raw as Partial<WidgetSnapshotPreviewData>;
  return {
    ...EMPTY_WIDGET_SNAPSHOT,
    ...obj,
    today: { ...EMPTY_WIDGET_SNAPSHOT.today, ...(obj.today ?? {}) },
    budget: {
      ...EMPTY_WIDGET_SNAPSHOT.budget,
      ...(obj.budget ?? {}),
      top_categories: Array.isArray(obj.budget?.top_categories) ? obj.budget.top_categories : [],
    },
    upcoming_bills: Array.isArray(obj.upcoming_bills) ? obj.upcoming_bills : [],
    recent_entries: Array.isArray(obj.recent_entries) ? obj.recent_entries : [],
    quick_presets: Array.isArray(obj.quick_presets) ? obj.quick_presets : [],
    sync_summary: { ...EMPTY_WIDGET_SNAPSHOT.sync_summary, ...(obj.sync_summary ?? {}) },
  };
}

function formatShortTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatAuthMethodLabel(method: string): string {
  switch (method.trim().toLowerCase()) {
    case "device_approve":
      return "设备批准";
    case "passkey":
      return "Passkey";
    case "proof":
      return "零明文口令";
    default:
      return method || "会话";
  }
}

export async function registerPasskey(
  options: RemoteClientOptions,
  label?: string,
  credentialsContainer?: Pick<CredentialsContainer, "create">,
): Promise<PasskeyRecord> {
  const begin = await beginPasskeyRegister(options, label?.trim() ? { label: label.trim() } : undefined);
  const credential = await createPasskeyCredential(begin.publicKey, {
    signal: options.signal,
    credentialsContainer,
  });
  return finishPasskeyRegister(options, {
    challenge_id: begin.challenge_id,
    credential,
    label: label?.trim() || undefined,
  });
}

export interface ActiveSessionsPasskeysPanelProps {
  hubBaseUrl?: string;
  initialSessions?: readonly SessionRecord[];
  initialPasskeys?: readonly PasskeyRecord[];
  passkeySupportedOverride?: boolean;
  disableAutoLoad?: boolean;
  onAnnounce?: (msg: string) => void;
}

/**
 * UI-SYSTEM-V3 安静台面：「活跃会话与 Passkey 钥匙」分区。
 * 管理远程会话列表、单会话踢出、一键踢出其他会话以及 WebAuthn Passkey 绑定与移除。
 */
export function ActiveSessionsPasskeysPanel({
  hubBaseUrl,
  initialSessions,
  initialPasskeys,
  passkeySupportedOverride,
  disableAutoLoad = false,
  onAnnounce,
}: ActiveSessionsPasskeysPanelProps) {
  const [sessions, setSessions] = useState<SessionRecord[]>(() => [...(initialSessions ?? [])]);
  const [passkeys, setPasskeys] = useState<PasskeyRecord[]>(() => [...(initialPasskeys ?? [])]);
  const [loading, setLoading] = useState(!disableAutoLoad && initialSessions === undefined);
  const [unavailableHint, setUnavailableHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [passkeyLabel, setPasskeyLabel] = useState("");

  const passkeyAvailable = useMemo(() => {
    if (passkeySupportedOverride !== undefined) return passkeySupportedOverride;
    const secureOk = typeof window === "undefined" ? true : Boolean(window.isSecureContext);
    return secureOk && isPasskeySupported();
  }, [passkeySupportedOverride]);

  const clientOpts = useCallback(
    (): RemoteClientOptions => ({
      baseUrl: hubBaseUrl || getRpcBaseUrl(),
      accessToken: getRpcAccessToken(),
    }),
    [hubBaseUrl],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnavailableHint(null);
    const opts = clientOpts();
    try {
      const [sessRes, pkRes] = await Promise.allSettled([
        listSessions(opts),
        listPasskeys(opts),
      ]);
      if (sessRes.status === "rejected" && pkRes.status === "rejected") {
        setUnavailableHint("当前未登录远程中枢会话，通过远程 Web 或宿主机登录后可管理活跃会话与 Passkey。");
        return;
      }
      if (sessRes.status === "fulfilled") setSessions(sessRes.value.sessions ?? []);
      if (pkRes.status === "fulfilled") setPasskeys(pkRes.value.passkeys ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [clientOpts]);

  useEffect(() => {
    if (disableAutoLoad) return;
    void loadAll();
  }, [disableAutoLoad, loadAll]);

  const otherSessionsCount = useMemo(
    () => sessions.filter((s) => !s.current && s.status !== "revoked").length,
    [sessions],
  );

  const handleRevokeSession = async (session: SessionRecord) => {
    if (busyKey || session.current) return;
    setBusyKey(`sess:${session.session_id}`);
    setError(null);
    try {
      await revokeSession(clientOpts(), session.session_id);
      setSessions((prev) => prev.filter((s) => s.session_id !== session.session_id));
      onAnnounce?.(`已踢出会话「${session.device_name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeOthers = async () => {
    if (busyKey || otherSessionsCount === 0) return;
    setBusyKey("revoke-others");
    setError(null);
    try {
      const res = await revokeOtherSessions(clientOpts());
      setSessions((prev) => prev.filter((s) => s.current));
      onAnnounce?.(`已踢出 ${res.revoked_count} 个其他活跃会话`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRegisterPasskey = async () => {
    if (busyKey || !passkeyAvailable) return;
    setBusyKey("reg-passkey");
    setError(null);
    try {
      const created = await registerPasskey(clientOpts(), passkeyLabel.trim() || undefined);
      setPasskeys((prev) => [created, ...prev]);
      setPasskeyLabel("");
      onAnnounce?.(`已绑定 Passkey「${created.label || "本机密钥"}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeletePasskey = async (pk: PasskeyRecord) => {
    if (busyKey) return;
    setBusyKey(`pk:${pk.credential_id}`);
    setError(null);
    try {
      await deletePasskey(clientOpts(), pk.credential_id);
      setPasskeys((prev) => prev.filter((item) => item.credential_id !== pk.credential_id));
      onAnnounce?.(`已移除 Passkey「${pk.label || pk.credential_id}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Panel
      padding="default"
      id="sync-sessions-passkeys"
      data-testid="sync-sessions-passkeys-panel"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
            <Fingerprint className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">活跃会话与 Passkey</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              查看已授信登录会话并随时踢出异地设备，或绑定 Face ID / Touch ID 实现免密复登与 C 级步进确认。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {otherSessionsCount > 0 && (
            <Button
              type="button"
              size="xs"
              variant="destructive"
              disabled={busyKey !== null}
              aria-busy={busyKey === "revoke-others" || undefined}
              data-testid="sync-revoke-other-sessions-btn"
              onClick={() => void handleRevokeOthers()}
            >
              <LogOut className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              踢出其他全部 ({otherSessionsCount})
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loading}
            aria-busy={loading || undefined}
            onClick={() => void loadAll()}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            刷新
          </Button>
        </div>
      </div>

      {unavailableHint && (
        <Notice tone="neutral" title={unavailableHint} testId="sync-sessions-unavailable" />
      )}
      {error && <Notice tone="negative" role="alert" title={error} testId="sync-sessions-error" />}

      {/* 活跃会话列表 */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">活跃设备会话</span>
          <span className="num text-2xs text-muted-foreground">{sessions.length} 个会话</span>
        </div>

        {loading && sessions.length === 0 ? (
          <Skeleton className="h-14 w-full rounded-md" />
        ) : sessions.length === 0 ? (
          <p className="py-1 text-xs text-muted-foreground" data-testid="sync-sessions-empty">
            暂无可展示的远端活跃会话。
          </p>
        ) : (
          <ul className="divide-y divide-border-hairline" data-testid="sync-sessions-list">
            {sessions.map((sess) => (
              <li
                key={sess.session_id}
                data-testid={`sync-session-row-${sess.session_id}`}
                className="ys-desk-row flex flex-wrap items-center justify-between gap-2 rounded-sm px-2 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">
                      <bdi>{sess.device_name || "未命名设备"}</bdi>
                    </span>
                    <Badge variant="outline" className="text-2xs">
                      {platformBadgeLabel(sess.platform)}
                    </Badge>
                    <Badge variant="secondary" className="text-2xs">
                      {formatAuthMethodLabel(sess.auth_method)}
                    </Badge>
                    {sess.current && (
                      <Badge
                        variant="outline"
                        className="border-positive/35 bg-positive-bg text-2xs text-positive"
                      >
                        当前会话
                      </Badge>
                    )}
                  </div>
                  <p className="num mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <Globe className="size-3" strokeWidth={1.75} aria-hidden="true" />
                      {formatNetworkZoneLabel(sess.network_zone)}
                    </span>
                    {sess.client_ip && <span className="font-mono">{sess.client_ip}</span>}
                    <span>最近活跃 {formatShortTime(sess.last_used_at || sess.last_seen_at || sess.created_at)}</span>
                  </p>
                </div>

                {!sess.current && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busyKey !== null}
                    aria-busy={busyKey === `sess:${sess.session_id}` || undefined}
                    data-testid={`sync-revoke-session-${sess.session_id}`}
                    onClick={() => void handleRevokeSession(sess)}
                  >
                    <LogOut className="size-3" strokeWidth={1.75} aria-hidden="true" />
                    踢出
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Passkey 钥匙列表与注册 */}
      <div className="flex flex-col gap-2.5 border-t border-border-hairline pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">已绑定 Passkey 钥匙</span>
          <span className="num text-2xs text-muted-foreground">{passkeys.length} 把</span>
        </div>

        {!passkeyAvailable ? (
          <Notice
            tone="warning"
            title="当前浏览器或非 HTTPS 来源暂不支持注册 Passkey"
            points={["请在 HTTPS 域名或 localhost 下绑定生物识别钥匙"]}
            testId="sync-passkey-unsupported"
          />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
            <Input
              aria-label="Passkey 名称（可选）"
              data-testid="sync-passkey-label-input"
              value={passkeyLabel}
              disabled={busyKey !== null}
              onChange={(e) => setPasskeyLabel(e.target.value)}
              placeholder="例如：MacBook Touch ID / iPhone Face ID"
              className="h-8 text-xs"
            />
            <Button
              type="button"
              size="xs"
              disabled={busyKey !== null}
              aria-busy={busyKey === "reg-passkey" || undefined}
              data-testid="sync-register-passkey-btn"
              onClick={() => void handleRegisterPasskey()}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              绑定 Passkey
            </Button>
          </div>
        )}

        {passkeys.length === 0 ? (
          <p className="py-1 text-xs text-muted-foreground" data-testid="sync-passkeys-empty">
            尚未绑定 Passkey；绑定后可一键刷脸/指纹复登及确认远程 C 级审批。
          </p>
        ) : (
          <ul className="divide-y divide-border-hairline" data-testid="sync-passkeys-list">
            {passkeys.map((pk) => (
              <li
                key={pk.credential_id}
                data-testid={`sync-passkey-row-${pk.credential_id}`}
                className="ys-desk-row flex flex-wrap items-center justify-between gap-2 rounded-sm px-2 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Fingerprint className="size-3.5 text-primary" strokeWidth={1.75} aria-hidden="true" />
                    <span className="font-medium text-foreground">
                      <bdi>{pk.label || "Passkey 钥匙"}</bdi>
                    </span>
                    {pk.transports && pk.transports.length > 0 && (
                      <Badge variant="outline" className="font-mono text-2xs">
                        {pk.transports[0]}
                      </Badge>
                    )}
                  </div>
                  <p className="num mt-0.5 text-2xs text-muted-foreground">
                    创建 {formatShortTime(pk.created_at)}
                    {pk.last_used_at ? ` · 最近使用 ${formatShortTime(pk.last_used_at)}` : ""}
                  </p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={`移除 ${pk.label || pk.credential_id}`}
                  disabled={busyKey !== null}
                  aria-busy={busyKey === `pk:${pk.credential_id}` || undefined}
                  data-testid={`sync-delete-passkey-${pk.credential_id}`}
                  onClick={() => void handleDeletePasskey(pk)}
                >
                  <Trash2 className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

export function SyncCenterSection({
  onAnnounce,
}: {
  onAnnounce?: (msg: string) => void;
}) {
  const { info, refresh: refreshWorkspace } = useWorkspace();
  const defaults = useMemo(() => detectClientDeviceDefaults(info?.platform), [info?.platform]);

  const effectivePlatform =
    typeof window !== "undefined" && window.innerWidth < 768 ? "mobile" : defaults.platform;
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<SyncCenterTab>(() =>
    resolveInitialSyncTab(null, null, effectivePlatform),
  );
  const initialTabResolvedRef = useRef(false);

  const [hostStatus, setHostStatus] = useState<HostStatus | null>(null);
  const [pairingInfo, setPairingInfo] = useState<PairingInfo | null>(null);
  const [hostDevices, setHostDevices] = useState<DeviceRecord[]>([]);

  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [remoteDevices, setRemoteDevices] = useState<RemoteDevice[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [conflictDrawerOpen, setConflictDrawerOpen] = useState(false);

  const [widgetSnap, setWidgetSnap] = useState<WidgetSnapshotPreviewData>(EMPTY_WIDGET_SNAPSHOT);
  const [widgetPrefs, setWidgetPrefs] = useState<WidgetPrefs>({
    privacy_masked: false,
    quick_presets: [],
  });
  const [widgetBusy, setWidgetBusy] = useState(false);

  // Host form state
  const [hostHubName, setHostHubName] = useState("我的云枢账本");
  const [hostListenAddr, setHostListenAddr] = useState(":8787");
  const [hostPublicUrl, setHostPublicUrl] = useState("");
  const [hostPassword, setHostPassword] = useState("");
  const [hostWebEnabled, setHostWebEnabled] = useState(false);
  const [hostSeparateE2EE, setHostSeparateE2EE] = useState(false);
  const [hostRequireApproval, setHostRequireApproval] = useState(false);
  const [hostAdvancedOpen, setHostAdvancedOpen] = useState(false);
  const [hostBusy, setHostBusy] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [hostFeedback, setHostFeedback] = useState<string | null>(null);
  const [rotatePwdOpen, setRotatePwdOpen] = useState(false);
  const [rotatePassword, setRotatePassword] = useState("");
  const [headlessGuideOpen, setHeadlessGuideOpen] = useState(false);
  const [confirmKickHostId, setConfirmKickHostId] = useState<string | null>(null);

  // Client pair form state
  const [pairTab, setPairTab] = useState<"scan" | "manual">("scan");
  const [pairUriInput, setPairUriInput] = useState("");
  const [hubUrl, setHubUrl] = useState("");
  const [candidateUrls, setCandidateUrls] = useState<string[]>([]);
  const [certFp, setCertFp] = useState("");
  const [clientPassword, setClientPassword] = useState("");
  const [clientSeparateE2EE, setClientSeparateE2EE] = useState(false);
  const [clientE2eePassphrase, setClientE2eePassphrase] = useState("");
  const [clientPairCode, setClientPairCode] = useState("");
  const [clientDeviceName, setClientDeviceName] = useState(defaults.name);
  const [advancedPairOpen, setAdvancedPairOpen] = useState(false);
  const [probeResult, setProbeResult] = useState<{ health: HubHealth; latencyMs: number } | null>(null);
  const [clientBusy, setClientBusy] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [clientFeedback, setClientFeedback] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmKickRemoteId, setConfirmKickRemoteId] = useState<string | null>(null);

  // Camera fallback for QR scanning in browser
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setClientDeviceName((prev) => (prev ? prev : defaults.name));
  }, [defaults.name]);

  const stopCamera = useCallback(() => {
    setCameraActive(false);
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  }, []);

  useEffect(() => stopCamera, [stopCamera]);

  const copyText = useCallback(
    async (key: string, value: string, label: string) => {
      try {
        await navigator.clipboard.writeText(value);
        setCopiedKey(key);
        onAnnounce?.(`已复制${label}`);
        window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
      } catch {
        onAnnounce?.(`无法访问剪贴板，请手动复制${label}`);
      }
    },
    [onAnnounce],
  );

  const loadAll = useCallback(async () => {
    try {
      const [hStatus, sStatus, conflictList, wSnap, wPrefs] = await Promise.all([
        SyncHost.status().catch(() => null),
        Sync.status().catch(() => null),
        Sync.listConflicts().catch(() => [] as SyncConflict[]),
        Widgets.getSnapshot().catch(() => null),
        Widgets.getPrefs().catch(() => null),
      ]);

      setHostStatus(hStatus);
      if (hStatus) {
        if (hStatus.hub_name) setHostHubName(hStatus.hub_name);
        if (hStatus.listen_addr) setHostListenAddr(hStatus.listen_addr);
        setHostWebEnabled(hStatus.web_enabled);
        setHostSeparateE2EE(hStatus.separate_e2ee);
        setHostRequireApproval(hStatus.pairing_required);
        if (hStatus.running) {
          const [pInfo, devices] = await Promise.all([
            SyncHost.pairingInfo().catch(() => null),
            SyncHost.listDevices().catch(() => [] as DeviceRecord[]),
          ]);
          setPairingInfo(pInfo);
          setHostDevices(devices);
        } else {
          setPairingInfo(null);
          setHostDevices([]);
        }
      }

      setSyncStatus(sStatus);
      setConflicts(conflictList);
      if (isSyncPaired(sStatus)) {
        const rDevices = await Sync.listDevices().catch(() => [] as RemoteDevice[]);
        setRemoteDevices(rDevices);
      } else {
        setRemoteDevices([]);
      }

      if (!initialTabResolvedRef.current) {
        initialTabResolvedRef.current = true;
        setActiveTab(resolveInitialSyncTab(sStatus, hStatus, effectivePlatform));
      }

      if (wSnap) setWidgetSnap(coerceWidgetSnapshot(wSnap));
      if (wPrefs) setWidgetPrefs(wPrefs);
    } finally {
      setLoading(false);
    }
  }, [effectivePlatform]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const probeCandidateHub = useCallback(async (urlToProbe: string, fp: string) => {
    const clean = validateHubUrl(urlToProbe);
    const started = performance.now();
    const health = await Sync.probeHub(clean, fp.trim());
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    setProbeResult({ health, latencyMs });
    if (health.cert_fp && !fp.trim()) {
      setCertFp(health.cert_fp);
    }
    if (health.separate_e2ee) {
      setClientSeparateE2EE(true);
      setAdvancedPairOpen(true);
    }
    return health;
  }, []);

  const applyScannedPairingURI = useCallback(
    async (rawUri: string) => {
      setClientError(null);
      setClientFeedback(null);
      setActiveTab("client");
      try {
        let urls: string[] = [];
        let parsedFp = "";
        let parsedName = "";
        try {
          const remoteParsed = await Sync.parsePairingURI(rawUri);
          urls = remoteParsed.urls ?? [];
          parsedFp = remoteParsed.cert_fp ?? "";
          parsedName = remoteParsed.hub_name ?? "";
        } catch {
          const localParsed = decodePairingURI(rawUri);
          urls = localParsed.urls;
          parsedFp = localParsed.cert_fp ?? "";
          parsedName = localParsed.hub_name ?? "";
        }
        const primary = urls[0] ?? "";
        if (!primary) throw new Error("配对码未包含有效的服务地址");
        setHubUrl(primary);
        setCandidateUrls(urls);
        setCertFp(parsedFp);
        setPairUriInput(rawUri.trim());
        setPairTab("manual");
        stopCamera();
        setClientFeedback(`已识别「${parsedName || primary}」，输入连接密码即可完成配对。`);
        onAnnounce?.("已解析同步配对二维码，请输入密码");
        try {
          await probeCandidateHub(primary, parsedFp);
        } catch {
          // probe is best-effort
        }
        window.requestAnimationFrame(() => passwordInputRef.current?.focus());
      } catch (err) {
        setClientError(err instanceof Error ? err.message : String(err));
      }
    },
    [onAnnounce, probeCandidateHub, stopCamera],
  );

  // Consume deep-link pairing URI (`yunshu://pair?uri=...`)
  useEffect(() => {
    const consumeStoredPair = () => {
      try {
        const raw = sessionStorage.getItem("yunshu.pendingSyncPair");
        if (!raw) return;
        sessionStorage.removeItem("yunshu.pendingSyncPair");
        const parsed = JSON.parse(raw) as { uri?: string };
        if (parsed?.uri) {
          void applyScannedPairingURI(parsed.uri);
        }
      } catch {
        // ignore malformed payload
      }
    };
    const onOpenSyncPair = (ev: Event) => {
      const detail = (ev as CustomEvent<{ uri?: string } | undefined>).detail;
      if (detail?.uri) {
        try {
          sessionStorage.removeItem("yunshu.pendingSyncPair");
        } catch {
          // ignore
        }
        void applyScannedPairingURI(detail.uri);
      }
    };
    consumeStoredPair();
    window.addEventListener("yunshu:open-sync-pair", onOpenSyncPair);
    return () => window.removeEventListener("yunshu:open-sync-pair", onOpenSyncPair);
  }, [applyScannedPairingURI]);

  const handleStartHost = async () => {
    setHostError(null);
    setHostFeedback(null);
    if (!hostStatus?.initialized && hostPassword.trim().length < 6) {
      setHostError("首次启动宿主机时，请设置至少 6 位连接密码。");
      return;
    }
    setHostBusy(true);
    try {
      const next = await SyncHost.start({
        hub_name: hostHubName.trim() || "我的云枢账本",
        listen_addr: hostListenAddr.trim() || ":8787",
        public_url: hostPublicUrl.trim() || undefined,
        password: hostPassword.trim() || undefined,
        web_enabled: hostWebEnabled,
        separate_e2ee: hostSeparateE2EE,
        require_pair_approval: hostRequireApproval,
        tls_self_signed: true,
      });
      setHostStatus(next);
      setHostPassword("");
      setHostFeedback("宿主机已启动，用手机扫码即可接入同步。");
      onAnnounce?.("本机同步宿主机已启动");
      await loadAll();
      dispatchSyncStateChanged();
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleStopHost = async () => {
    setHostError(null);
    setHostFeedback(null);
    setHostBusy(true);
    try {
      const next = await SyncHost.stop();
      setHostStatus(next);
      setPairingInfo(null);
      setHostFeedback("已停止本机同步宿主机。");
      onAnnounce?.("已停止本机同步宿主机");
      dispatchSyncStateChanged();
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleToggleHostWeb = async (enabled: boolean) => {
    setHostError(null);
    setHostWebEnabled(enabled);
    if (!hostStatus?.running) return;
    setHostBusy(true);
    try {
      const next = await SyncHost.setWebEnabled(enabled);
      setHostStatus(next);
      const pInfo = await SyncHost.pairingInfo().catch(() => null);
      if (pInfo) setPairingInfo(pInfo);
      setHostFeedback(enabled ? "已开启局域网手机浏览器 / PWA 访问。" : "已关闭浏览器访问，仅保留原生加密同步。");
      dispatchSyncStateChanged();
    } catch (err) {
      setHostWebEnabled(!enabled);
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleRotateHostPassword = async () => {
    setHostError(null);
    if (rotatePassword.trim().length < 6) {
      setHostError("新密码长度不能少于 6 位。");
      return;
    }
    setHostBusy(true);
    try {
      const next = await SyncHost.setPassword({
        password: rotatePassword.trim(),
        hub_name: hostHubName.trim() || undefined,
        separate_e2ee: hostSeparateE2EE,
        web_enabled: hostWebEnabled,
      });
      setHostStatus(next);
      setRotatePassword("");
      setRotatePwdOpen(false);
      setHostFeedback("连接密码已更新。");
      onAnnounce?.("宿主机连接密码已更新");
      dispatchSyncStateChanged();
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleRevokeHostDevice = async (deviceID: string) => {
    setHostError(null);
    setHostBusy(true);
    try {
      await SyncHost.revokeDevice(deviceID);
      setConfirmKickHostId(null);
      setHostFeedback("已移除该设备并吊销其会话。");
      await loadAll();
      dispatchSyncStateChanged();
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const startBrowserCameraScan = async () => {
    const Detector = (
      globalThis as {
        BarcodeDetector?: new (opts: { formats: string[] }) => {
          detect: (src: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setClientError("当前浏览器不支持摄像头扫码，请粘贴配对链接或切换到「手动连接」。");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setCameraActive(true);
      const detector = new Detector({ formats: ["qr_code"] });
      window.requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      });
      const tick = async () => {
        if (!streamRef.current || !videoRef.current) return;
        try {
          const codes = await detector.detect(videoRef.current);
          const hit = codes.find((c) => c.rawValue?.startsWith("yunshu-sync://"));
          if (hit?.rawValue) {
            await applyScannedPairingURI(hit.rawValue);
            return;
          }
        } catch {
          // frame not ready
        }
        if (streamRef.current) {
          window.setTimeout(() => void tick(), 250);
        }
      };
      window.setTimeout(() => void tick(), 350);
    } catch (err) {
      stopCamera();
      setClientError(err instanceof Error ? err.message : "无法打开摄像头，请检查权限或粘贴配对链接。");
    }
  };

  const handleScanQR = async () => {
    setClientError(null);
    setClientFeedback(null);
    try {
      const scanned = await Widgets.scanQRCode();
      if (scanned && scanned.trim()) {
        await applyScannedPairingURI(scanned.trim());
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("YUNSHU_UNSUPPORTED") && !msg.toLowerCase().includes("unsupported")) {
        setClientError(msg);
        return;
      }
    }
    await startBrowserCameraScan();
  };

  const handleProbeHub = async () => {
    setClientError(null);
    setClientFeedback(null);
    if (!hubUrl.trim()) {
      setClientError("请先填写同步服务地址（例如 https://192.168.1.10:8787）。");
      return;
    }
    setClientBusy(true);
    try {
      const health = await probeCandidateHub(hubUrl, certFp);
      setClientFeedback(`已连通「${health.hub_name || "云枢同步服务"}」`);
      onAnnounce?.("同步服务连通测试成功");
    } catch (err) {
      setProbeResult(null);
      setClientError(err instanceof Error ? err.message : String(err));
    } finally {
      setClientBusy(false);
    }
  };

  const handlePairClient = async () => {
    setClientError(null);
    setClientFeedback(null);
    if (!hubUrl.trim()) {
      setClientError("请输入同步服务地址。");
      return;
    }
    if (!clientPassword.trim()) {
      setClientError("请输入同步连接密码。");
      return;
    }
    if (clientSeparateE2EE && !clientE2eePassphrase.trim()) {
      setClientError("已启用独立端到端加密口令，请填写加密口令。");
      return;
    }
    setClientBusy(true);
    try {
      const cleanUrl = validateHubUrl(hubUrl);
      await Sync.pair({
        hub_url: cleanUrl,
        candidate_urls: candidateUrls.length > 0 ? candidateUrls : [cleanUrl],
        cert_fp: certFp.trim() || undefined,
        password: clientPassword.trim(),
        separate_e2ee: clientSeparateE2EE,
        e2ee_passphrase: clientSeparateE2EE ? clientE2eePassphrase.trim() : undefined,
        device_name: clientDeviceName.trim() || defaults.name,
        platform: defaults.platform,
        pair_code: clientPairCode.trim() || undefined,
      });
      setClientPassword("");
      setClientE2eePassphrase("");
      setClientPairCode("");
      const syncRes = await Sync.pushPull().catch(() => null);
      await refreshWorkspace();
      await loadAll();
      dispatchSyncStateChanged();
      if (syncRes) {
        setClientFeedback(
          `配对成功并完成首轮同步：推送 ${syncRes.pushed_count} 条，拉取 ${syncRes.pulled_count} 条，应用 ${syncRes.applied_count} 条。`,
        );
      } else {
        setClientFeedback("设备配对成功，已托管密钥至系统安全区。");
      }
      onAnnounce?.("设备配对成功");
    } catch (err) {
      setClientError(err instanceof Error ? err.message : String(err));
    } finally {
      setClientBusy(false);
    }
  };

  const handlePushPull = async () => {
    setClientError(null);
    setClientFeedback(null);
    setClientBusy(true);
    try {
      const res = await Sync.pushPull();
      await refreshWorkspace();
      await loadAll();
      dispatchSyncStateChanged();
      setClientFeedback(
        `同步完成：推送 ${res.pushed_count} 条，拉取 ${res.pulled_count} 条，应用 ${res.applied_count} 条${res.conflict_count > 0 ? `，新增 ${res.conflict_count} 条冲突` : ""}。`,
      );
      onAnnounce?.("多端加密同步已完成");
    } catch (err) {
      setClientError(err instanceof Error ? err.message : String(err));
    } finally {
      setClientBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setClientError(null);
    setClientBusy(true);
    try {
      await Sync.disconnect(false);
      setConfirmDisconnect(false);
      setProbeResult(null);
      setClientFeedback("已断开连接并清理本机托管密钥。");
      await loadAll();
      dispatchSyncStateChanged();
    } catch (err) {
      setClientError(err instanceof Error ? err.message : String(err));
    } finally {
      setClientBusy(false);
    }
  };

  const handleRevokeRemoteDevice = async (deviceID: string) => {
    setClientError(null);
    setClientBusy(true);
    try {
      await Sync.revokeDevice(deviceID);
      setConfirmKickRemoteId(null);
      setClientFeedback("已在服务端移除该设备。");
      await loadAll();
      dispatchSyncStateChanged();
    } catch (err) {
      setClientError(err instanceof Error ? err.message : String(err));
    } finally {
      setClientBusy(false);
    }
  };

  const handleToggleWidgetPrivacy = async (nextMasked: boolean) => {
    setWidgetBusy(true);
    const updated: WidgetPrefs = { ...widgetPrefs, privacy_masked: nextMasked };
    setWidgetPrefs(updated);
    try {
      const saved = await Widgets.updatePrefs(updated);
      setWidgetPrefs(saved);
      const snap = await Widgets.getSnapshot();
      setWidgetSnap(coerceWidgetSnapshot(snap));
      onAnnounce?.(nextMasked ? "已开启桌面组件隐私遮罩" : "已关闭桌面组件隐私遮罩");
    } catch {
      setWidgetPrefs(widgetPrefs);
    } finally {
      setWidgetBusy(false);
    }
  };

  const handleRefreshWidgetSnapshot = async () => {
    setWidgetBusy(true);
    try {
      const snap = await Widgets.refreshSnapshot();
      setWidgetSnap(coerceWidgetSnapshot(snap));
      onAnnounce?.("已刷新手机桌面组件共享快照");
    } finally {
      setWidgetBusy(false);
    }
  };

  const handleQuickAddDeepLink = (deepLink: string) => {
    const prefill = parseQuickAddDeepLink(deepLink);
    window.dispatchEvent(
      new CustomEvent("yunshu:open-mobile-quick-entry", {
        detail: {
          direction: prefill.direction,
          categoryId: prefill.categoryId,
          amountStr: prefill.amountStr,
        },
      }),
    );
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-20 w-full rounded-2xl" />
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  const isPaired = isSyncPaired(syncStatus);
  const openConflicts = conflicts.filter((c) => c.status === "open");
  const qrDataUri = pairingInfo?.qr_svg ? svgToDataUri(pairingInfo.qr_svg) : "";
  const shortcutOrigin = hostStatus?.urls?.[0] || syncStatus?.hub_url || "";
  const shortcutsEndpointUrl = shortcutOrigin
    ? `${shortcutOrigin.replace(/\/+$/, "")}/v1/shortcuts/quick-capture`
    : undefined;

  const sectionTabs: ReadonlyArray<{
    id: SyncCenterTab;
    label: string;
    icon: typeof Smartphone;
    badge?: string;
  }> = [
    {
      id: "client",
      label: "连接同步",
      icon: Smartphone,
      badge: openConflicts.length > 0 ? `${openConflicts.length}` : isPaired ? "已连" : undefined,
    },
    {
      id: "host",
      label: "本机宿主机",
      icon: Laptop,
      badge: hostStatus?.running ? "运行中" : undefined,
    },
    {
      id: "widgets",
      label: "桌面组件",
      icon: LayoutGrid,
    },
  ];

  return (
    <div id="sync" data-testid="sync-center-section" className="flex min-w-0 flex-col gap-4">
      {/* 1. 顶部精简状态卡 */}
      <SpatialCard padding="default" data-testid="sync-overview-card" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <span
              data-testid="sync-client-badge"
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium",
                isPaired
                  ? openConflicts.length > 0
                    ? "bg-warning-bg text-warning"
                    : "bg-positive-bg text-positive"
                  : "bg-muted text-muted-foreground",
              )}
            >
              <Cloud className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {isPaired
                  ? `已连 · ${syncStatus?.hub_name || "同步服务端"}`
                  : "客户端：未连接"}
              </span>
            </span>
            <span
              data-testid="sync-host-badge"
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium",
                hostStatus?.running
                  ? "bg-positive-bg text-positive"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {hostStatus?.running ? (
                <PulseWaveBeacon active size={16} tone="positive" />
              ) : (
                <Radio className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {hostStatus?.running
                  ? `宿主机运行中 · ${hostStatus.device_count} 台设备`
                  : "宿主机：未开启"}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {openConflicts.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="sync-open-conflicts-btn"
                onClick={() => setConflictDrawerOpen(true)}
                className="min-h-9 border-warning/40 text-warning"
              >
                <GitMerge className="size-3.5" aria-hidden="true" />
                冲突（{openConflicts.length}）
              </Button>
            )}
            {isPaired && (
              <Button
                type="button"
                size="sm"
                disabled={clientBusy}
                data-testid="sync-now-top-btn"
                onClick={() => void handlePushPull()}
                className="min-h-9"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {clientBusy ? "同步中…" : "立即同步"}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="sync-refresh-status-btn"
              onClick={() => void loadAll()}
              className="min-h-9"
            >
              刷新
            </Button>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          零注册端到端加密同步：一台设备作为宿主机（或 NAS 部署），其余手机与电脑扫码即可安全互通。
        </p>
      </SpatialCard>

      {/* 2. 三段清晰分流导航：连接同步 | 本机宿主机 | 桌面组件 */}
      <div
        role="tablist"
        aria-label="同步管理功能切换"
        data-testid="sync-section-tabs"
        className="grid grid-cols-3 gap-1 rounded-xl border border-border-hairline bg-muted/60 p-1"
      >
        {sectionTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`sync-tab-${tab.id}`}
              onClick={() => {
                if (tab.id !== "client") stopCamera();
                setActiveTab(tab.id);
              }}
              className={cn(
                "flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors",
                FOCUS_RING,
                active
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
              {tab.badge && (
                <span
                  className={cn(
                    "num hidden rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium sm:inline-flex",
                    tab.id === "client" && openConflicts.length > 0
                      ? "bg-warning-bg text-warning"
                      : "bg-positive-bg text-positive",
                  )}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 3A. 客户端配对与同步面板 */}
      {activeTab === "client" && (
        <SpatialCard padding="default" data-testid="sync-client-card" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                <Smartphone className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">连接同步服务</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  扫码或填写地址与密码，将本机账本加密接入电脑宿主机或 NAS。
                </p>
              </div>
            </div>
            {isPaired && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-2xs font-medium text-primary">
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                {custodyLabel(syncStatus?.custody_mode)}
              </span>
            )}
          </div>

          {isPaired && syncStatus ? (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="ys-spatial-well flex min-w-0 flex-col gap-0.5 rounded-xl p-3">
                  <span className="text-2xs text-muted-foreground">同步目标</span>
                  <span className="truncate text-sm font-semibold text-foreground">
                    {syncStatus.hub_name || "云枢同步服务端"}
                  </span>
                  <span className="num truncate font-mono text-2xs text-muted-foreground">
                    {syncStatus.hub_url || "—"}
                  </span>
                </div>
                <div className="ys-spatial-well flex min-w-0 flex-col gap-0.5 rounded-xl p-3">
                  <span className="text-2xs text-muted-foreground">上次同步</span>
                  <span className="num text-sm font-semibold text-foreground">
                    {formatShortTime(syncStatus.last_synced_at)}
                  </span>
                  <span className="num text-2xs text-muted-foreground">
                    待推送 {syncStatus.pending_push_count} · 远端版本 #{syncStatus.last_pulled_seq}
                  </span>
                </div>
                <div className="ys-spatial-well flex min-w-0 flex-col gap-0.5 rounded-xl p-3">
                  <span className="text-2xs text-muted-foreground">数据状态</span>
                  <span
                    className={cn(
                      "num text-sm font-semibold",
                      openConflicts.length > 0 ? "text-warning" : "text-positive",
                    )}
                  >
                    {openConflicts.length > 0 ? `${openConflicts.length} 条冲突` : "一致 · 无冲突"}
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    {syncStatus.separate_e2ee ? "双密码分离加密" : "端到端加密"}
                  </span>
                </div>
              </div>

              {syncStatus.last_error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-all">上次同步异常：{syncStatus.last_error}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={clientBusy}
                  data-testid="sync-push-pull-btn"
                  onClick={() => void handlePushPull()}
                  className="min-h-9"
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  {clientBusy ? "同步中…" : "立即同步"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="sync-review-conflicts-btn"
                  onClick={() => setConflictDrawerOpen(true)}
                  className="min-h-9"
                >
                  <GitMerge className="size-3.5" aria-hidden="true" />
                  冲突审阅（{openConflicts.length}）
                </Button>
                {!confirmDisconnect ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="sync-disconnect-trigger"
                    onClick={() => setConfirmDisconnect(true)}
                    className="min-h-9 text-muted-foreground hover:text-negative"
                  >
                    <Unlink className="size-3.5" aria-hidden="true" />
                    断开连接
                  </Button>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-negative/30 bg-negative-bg px-2.5 py-1 text-xs">
                    <span className="text-negative">确认断开并清除本机密钥？</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={clientBusy}
                      onClick={() => void handleDisconnect()}
                      className="h-7 px-2 text-xs"
                    >
                      确认断开
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmDisconnect(false)}
                      className="h-7 px-2 text-xs"
                    >
                      取消
                    </Button>
                  </div>
                )}
              </div>

              {remoteDevices.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-border-hairline pt-3">
                  <h4 className="text-xs font-semibold text-foreground">
                    同账本已配对设备（{remoteDevices.length}）
                  </h4>
                  <ul className="divide-y divide-border-hairline rounded-xl border border-border-hairline">
                    {remoteDevices.map((dev) => {
                      const confirming = confirmKickRemoteId === dev.device_id;
                      return (
                        <li
                          key={dev.device_id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">{dev.device_name}</span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                                {platformBadgeLabel(dev.platform)}
                              </span>
                              {dev.current && (
                                <span className="rounded bg-primary/12 px-1.5 py-0.5 text-2xs font-medium text-primary">
                                  本机
                                </span>
                              )}
                              {dev.status !== "active" && (
                                <span className="rounded bg-negative-bg px-1.5 py-0.5 text-2xs text-negative">
                                  已吊销
                                </span>
                              )}
                            </div>
                            <div className="num mt-0.5 truncate text-2xs text-muted-foreground">
                              最近活跃 {formatShortTime(dev.last_seen_at)} · IP {dev.last_ip || "—"}
                            </div>
                          </div>
                          {!dev.current && dev.status === "active" && (
                            confirming ? (
                              <div className="flex items-center gap-1 rounded-lg border border-negative/30 bg-negative-bg px-2 py-1">
                                <span className="text-2xs text-negative">确认移除？</span>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  disabled={clientBusy}
                                  onClick={() => void handleRevokeRemoteDevice(dev.device_id)}
                                >
                                  移除
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => setConfirmKickRemoteId(null)}
                                >
                                  取消
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={clientBusy}
                                onClick={() => setConfirmKickRemoteId(dev.device_id)}
                                className="min-h-8 shrink-0 text-negative hover:text-negative"
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                移除
                              </Button>
                            )
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              <div
                className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
                role="tablist"
                aria-label="客户端配对方式"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairTab === "scan"}
                  data-testid="sync-pair-tab-scan"
                  onClick={() => setPairTab("scan")}
                  className={cn(
                    "flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors",
                    FOCUS_RING,
                    pairTab === "scan" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground",
                  )}
                >
                  <QrCode className="size-3.5" aria-hidden="true" />
                  扫码配对
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pairTab === "manual"}
                  data-testid="sync-pair-tab-manual"
                  onClick={() => {
                    stopCamera();
                    setPairTab("manual");
                  }}
                  className={cn(
                    "flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors",
                    FOCUS_RING,
                    pairTab === "manual" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground",
                  )}
                >
                  <KeyRound className="size-3.5" aria-hidden="true" />
                  手动连接
                </button>
              </div>

              {pairTab === "scan" ? (
                <div className="flex flex-col gap-3">
                  {cameraActive ? (
                    <div className="relative overflow-hidden rounded-xl border border-border bg-muted">
                      <video ref={videoRef} playsInline muted className="aspect-square max-h-72 w-full object-cover" />
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={stopCamera}
                        className="absolute right-3 bottom-3 min-h-9"
                      >
                        停止扫描
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="sync-scan-qr-btn"
                      onClick={() => void handleScanQR()}
                      className="min-h-11 w-full"
                    >
                      <Camera className="size-4" aria-hidden="true" />
                      扫码配对
                    </Button>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="sync-pair-uri" className="text-xs font-medium text-muted-foreground">
                      或粘贴配对链接
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id="sync-pair-uri"
                        data-testid="sync-pair-uri-input"
                        value={pairUriInput}
                        onChange={(e) => setPairUriInput(e.target.value)}
                        placeholder="yunshu-sync://v2?data=..."
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!pairUriInput.trim()}
                        data-testid="sync-parse-uri-btn"
                        onClick={() => void applyScannedPairingURI(pairUriInput)}
                        className="min-h-10 shrink-0"
                      >
                        解析
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="sync-hub-url" className="text-xs font-medium text-muted-foreground">
                      同步服务地址
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id="sync-hub-url"
                        type="url"
                        data-testid="sync-hub-url-input"
                        value={hubUrl}
                        onChange={(e) => setHubUrl(e.target.value)}
                        placeholder="https://192.168.1.10:8787"
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={clientBusy || !hubUrl.trim()}
                        data-testid="sync-probe-btn"
                        onClick={() => void handleProbeHub()}
                        className="min-h-10 shrink-0"
                      >
                        <Wifi className="size-3.5" aria-hidden="true" />
                        测速
                      </Button>
                    </div>
                  </div>

                  {probeResult && (
                    <div
                      data-testid="sync-probe-result"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate font-medium">
                          {probeResult.health.hub_name || "云枢同步服务端"}
                        </span>
                      </span>
                      <span className="num shrink-0 font-mono text-2xs">
                        延迟 {probeResult.latencyMs}ms
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="sync-client-password" className="text-xs font-medium text-muted-foreground">
                        连接密码
                      </label>
                      <Input
                        ref={passwordInputRef}
                        id="sync-client-password"
                        type="password"
                        autoComplete="current-password"
                        data-testid="sync-client-password-input"
                        value={clientPassword}
                        onChange={(e) => setClientPassword(e.target.value)}
                        placeholder="输入宿主机访问密码"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="sync-device-name" className="text-xs font-medium text-muted-foreground">
                        本设备名称
                      </label>
                      <Input
                        id="sync-device-name"
                        data-testid="sync-device-name-input"
                        value={clientDeviceName}
                        onChange={(e) => setClientDeviceName(e.target.value)}
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    aria-expanded={advancedPairOpen}
                    onClick={() => setAdvancedPairOpen((v) => !v)}
                    className={cn(
                      "inline-flex min-h-9 w-fit cursor-pointer items-center gap-1.5 rounded-lg px-1 text-xs font-medium text-muted-foreground hover:text-foreground",
                      FOCUS_RING,
                    )}
                  >
                    <span>高级安全项（证书指纹 / 独立口令 / 确认码）</span>
                    <ChevronDown
                      className={cn("size-3.5 transition-transform duration-150", advancedPairOpen && "rotate-180")}
                      aria-hidden="true"
                    />
                  </button>

                  {advancedPairOpen && (
                    <div className="ys-spatial-well flex flex-col gap-3 rounded-xl p-3.5">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                          <label htmlFor="sync-cert-fp" className="text-xs font-medium text-muted-foreground">
                            TLS 证书指纹（扫码自动填入）
                          </label>
                          <Input
                            id="sync-cert-fp"
                            value={certFp}
                            onChange={(e) => setCertFp(e.target.value)}
                            placeholder="sha256:..."
                          />
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <label htmlFor="sync-pair-code" className="text-xs font-medium text-muted-foreground">
                            6 位确认码（可选）
                          </label>
                          <Input
                            id="sync-pair-code"
                            inputMode="numeric"
                            maxLength={6}
                            value={clientPairCode}
                            onChange={(e) => setClientPairCode(e.target.value)}
                            placeholder="留空或填 6 位数字"
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <label htmlFor="sync-client-separate-e2ee" className="text-xs font-medium text-foreground">
                          使用独立端到端加密口令
                        </label>
                        <Switch
                          id="sync-client-separate-e2ee"
                          checked={clientSeparateE2EE}
                          onCheckedChange={setClientSeparateE2EE}
                        />
                      </div>

                      {clientSeparateE2EE && (
                        <div className="flex flex-col gap-1.5">
                          <label htmlFor="sync-e2ee-pass" className="text-xs font-medium text-muted-foreground">
                            独立端到端加密口令
                          </label>
                          <Input
                            id="sync-e2ee-pass"
                            type="password"
                            value={clientE2eePassphrase}
                            onChange={(e) => setClientE2eePassphrase(e.target.value)}
                            placeholder="仅用于本机加解密的独立口令"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  <Button
                    type="button"
                    disabled={clientBusy}
                    data-testid="sync-pair-submit-btn"
                    onClick={() => void handlePairClient()}
                    className="min-h-11 w-full sm:w-fit"
                  >
                    <Lock className="size-4" aria-hidden="true" />
                    {clientBusy ? "配对中…" : "配对并同步"}
                  </Button>
                </div>
              )}
            </div>
          )}

          {clientFeedback && (
            <p
              role="status"
              className="flex items-center gap-1.5 rounded-xl border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
            >
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{clientFeedback}</span>
            </p>
          )}
          {clientError && (
            <p
              role="alert"
              className="flex items-center gap-1.5 rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-all">{clientError}</span>
            </p>
          )}
        </SpatialCard>
      )}

      {/* 3B. 本机宿主机面板 */}
      {activeTab === "host" && (
        <SpatialCard padding="default" data-testid="sync-host-card" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-positive/12 text-positive">
                <Laptop className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">本机同步宿主机</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  将当前电脑设为同步中心，自动发现局域网 / Tailscale 地址并生成配对二维码。
                </p>
              </div>
            </div>

            {hostStatus?.running && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={hostBusy}
                data-testid="sync-host-stop-btn"
                onClick={() => void handleStopHost()}
                className="min-h-9 shrink-0 text-negative hover:text-negative"
              >
                <Power className="size-3.5" aria-hidden="true" />
                停止服务
              </Button>
            )}
          </div>

          {hostStatus?.running ? (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-[auto_1fr]">
                {/* 离线生成二维码（仅含公开地址与证书指纹，零密码） */}
                <div className="flex flex-col items-center gap-2 rounded-2xl border border-border-hairline bg-muted/25 p-4">
                  {qrDataUri ? (
                    <img
                      src={qrDataUri}
                      alt="云枢同步配对二维码"
                      data-testid="sync-host-qr-img"
                      className="size-44 rounded-xl border border-border-hairline bg-background p-2"
                    />
                  ) : (
                    <div className="flex size-44 items-center justify-center rounded-xl border border-border-hairline bg-card text-xs text-muted-foreground">
                      正在生成二维码…
                    </div>
                  )}
                  <span className="max-w-44 text-center text-2xs leading-snug text-muted-foreground">
                    仅含地址与 TLS 指纹，不含密码
                  </span>
                  {pairingInfo?.pair_code && (
                    <div className="flex flex-col items-center rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5">
                      <span className="text-2xs text-muted-foreground">6 位配对确认码</span>
                      <span className="num font-mono text-base font-semibold tracking-widest text-primary">
                        {pairingInfo.pair_code}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex min-w-0 flex-col justify-between gap-3">
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-foreground">可用连接地址</span>
                      <span className="num text-2xs text-muted-foreground">
                        已存密文 {hostStatus.envelope_count} · 附件 {hostStatus.blob_count}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-1.5">
                      {(hostStatus.urls ?? []).map((u) => (
                        <li
                          key={u}
                          className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-border-hairline bg-muted/25 px-3 py-2 text-xs"
                        >
                          <span className="num min-w-0 flex-1 truncate font-mono text-foreground">{u}</span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void copyText(`url-${u}`, u, "连接地址")}
                            className="h-7 shrink-0 px-2 text-xs"
                          >
                            {copiedKey === `url-${u}` ? (
                              <>
                                <Check className="size-3.5 text-positive" aria-hidden="true" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="size-3.5" aria-hidden="true" />
                                复制
                              </>
                            )}
                          </Button>
                        </li>
                      ))}
                    </ul>
                    {hostStatus.cert_fp && (
                      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                        <ShieldCheck className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="num min-w-0 truncate font-mono">TLS 指纹：{hostStatus.cert_fp}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {pairingInfo?.uri && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="sync-copy-pair-uri-btn"
                        onClick={() => void copyText("pair-uri", pairingInfo.uri, "配对链接")}
                        className="min-h-9"
                      >
                        {copiedKey === "pair-uri" ? (
                          <>
                            <Check className="size-3.5 text-positive" aria-hidden="true" />
                            已复制链接
                          </>
                        ) : (
                          <>
                            <Copy className="size-3.5" aria-hidden="true" />
                            复制配对码
                          </>
                        )}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setRotatePwdOpen((v) => !v)}
                      className="min-h-9"
                    >
                      <KeyRound className="size-3.5" aria-hidden="true" />
                      修改密码
                    </Button>
                  </div>

                  <div className="ys-spatial-well flex flex-wrap items-center justify-between gap-3 rounded-xl p-3">
                    <div className="min-w-0 flex-1">
                      <label htmlFor="sync-host-web-live" className="text-xs font-semibold text-foreground">
                        允许手机浏览器 / PWA 访问
                      </label>
                      <p className="mt-0.5 text-2xs text-muted-foreground">
                        开启后手机可直接打开上述地址使用网页版或安装桌面应用。
                      </p>
                    </div>
                    <Switch
                      id="sync-host-web-live"
                      disabled={hostBusy}
                      checked={hostWebEnabled}
                      onCheckedChange={(v) => void handleToggleHostWeb(v)}
                    />
                  </div>
                </div>
              </div>

              {rotatePwdOpen && (
                <div className="ys-spatial-well flex flex-col gap-2.5 rounded-xl p-3.5">
                  <label htmlFor="sync-rotate-pwd" className="text-xs font-medium text-foreground">
                    设置新连接密码（至少 6 位）
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="sync-rotate-pwd"
                      type="password"
                      value={rotatePassword}
                      onChange={(e) => setRotatePassword(e.target.value)}
                      placeholder="输入新密码"
                      className="flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={hostBusy}
                      onClick={() => void handleRotateHostPassword()}
                      className="min-h-10 shrink-0"
                    >
                      更新密码
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-2 border-t border-border-hairline pt-3">
                <h4 className="text-xs font-semibold text-foreground">已接入设备（{hostDevices.length}）</h4>
                {hostDevices.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无外部设备配对，用手机扫描上方二维码即可加入。</p>
                ) : (
                  <ul className="divide-y divide-border-hairline rounded-xl border border-border-hairline">
                    {hostDevices.map((dev) => {
                      const confirming = confirmKickHostId === dev.device_id;
                      return (
                        <li
                          key={dev.device_id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">{dev.device_name}</span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                                {platformBadgeLabel(dev.platform)}
                              </span>
                              {dev.status !== "active" && (
                                <span className="rounded bg-negative-bg px-1.5 py-0.5 text-2xs text-negative">
                                  已吊销
                                </span>
                              )}
                            </div>
                            <div className="num mt-0.5 truncate text-2xs text-muted-foreground">
                              最近同步 {formatShortTime(dev.last_seen_at)} · IP {dev.last_ip || "—"}
                            </div>
                          </div>
                          {dev.status === "active" && (
                            confirming ? (
                              <div className="flex items-center gap-1 rounded-lg border border-negative/30 bg-negative-bg px-2 py-1">
                                <span className="text-2xs text-negative">确认移除？</span>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  disabled={hostBusy}
                                  onClick={() => void handleRevokeHostDevice(dev.device_id)}
                                >
                                  移除
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => setConfirmKickHostId(null)}
                                >
                                  取消
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={hostBusy}
                                onClick={() => setConfirmKickHostId(dev.device_id)}
                                className="min-h-8 shrink-0 text-negative hover:text-negative"
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                移除
                              </Button>
                            )
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {/* 极简启动表单：默认仅需名称与密码，其余归入高级选项 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="host-hub-name" className="text-xs font-medium text-muted-foreground">
                    宿主机名称
                  </label>
                  <Input
                    id="host-hub-name"
                    data-testid="sync-host-name-input"
                    value={hostHubName}
                    onChange={(e) => setHostHubName(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="host-password" className="text-xs font-medium text-muted-foreground">
                    {hostStatus?.initialized ? "连接密码（留空沿用已有密码）" : "连接密码（至少 6 位）"}
                  </label>
                  <Input
                    id="host-password"
                    type="password"
                    autoComplete="new-password"
                    data-testid="sync-host-password-input"
                    value={hostPassword}
                    onChange={(e) => setHostPassword(e.target.value)}
                    placeholder="设置手机配对访问密码"
                  />
                </div>
              </div>

              <button
                type="button"
                aria-expanded={hostAdvancedOpen}
                onClick={() => setHostAdvancedOpen((v) => !v)}
                className={cn(
                  "inline-flex min-h-9 w-fit cursor-pointer items-center gap-1.5 rounded-lg px-1 text-xs font-medium text-muted-foreground hover:text-foreground",
                  FOCUS_RING,
                )}
              >
                <span>网络与安全选项（端口 / 公网域名 / PWA / 6 位确认码）</span>
                <ChevronDown
                  className={cn("size-3.5 transition-transform duration-150", hostAdvancedOpen && "rotate-180")}
                  aria-hidden="true"
                />
              </button>

              {hostAdvancedOpen && (
                <div className="ys-spatial-well flex flex-col gap-3 rounded-xl p-3.5 text-xs">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="host-listen-addr" className="text-xs font-medium text-muted-foreground">
                        监听地址与端口
                      </label>
                      <Input
                        id="host-listen-addr"
                        data-testid="sync-host-listen-input"
                        value={hostListenAddr}
                        onChange={(e) => setHostListenAddr(e.target.value)}
                        placeholder=":8787"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="host-public-url" className="text-xs font-medium text-muted-foreground">
                        自定义公网 / Tailscale 地址（可选）
                      </label>
                      <Input
                        id="host-public-url"
                        type="url"
                        value={hostPublicUrl}
                        onChange={(e) => setHostPublicUrl(e.target.value)}
                        placeholder="https://mac.tailnet.ts.net:8787"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-border-hairline pt-2.5">
                    <div className="min-w-0">
                      <label htmlFor="host-web-toggle" className="font-medium text-foreground">
                        启用手机浏览器 / PWA 访问
                      </label>
                      <p className="text-2xs text-muted-foreground">
                        开启后可用手机浏览器直接打开并添加到桌面。
                      </p>
                    </div>
                    <Switch id="host-web-toggle" checked={hostWebEnabled} onCheckedChange={setHostWebEnabled} />
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-border-hairline pt-2.5">
                    <div className="min-w-0">
                      <label htmlFor="host-approval-toggle" className="font-medium text-foreground">
                        新设备配对需 6 位确认码
                      </label>
                      <p className="text-2xs text-muted-foreground">
                        除密码外，新设备还需输入本机屏幕显示的 6 位短码。
                      </p>
                    </div>
                    <Switch
                      id="host-approval-toggle"
                      checked={hostRequireApproval}
                      onCheckedChange={setHostRequireApproval}
                    />
                  </div>
                </div>
              )}

              <Button
                type="button"
                disabled={hostBusy}
                data-testid="sync-host-start-btn"
                onClick={() => void handleStartHost()}
                className="min-h-11 w-full sm:w-fit"
              >
                <Server className="size-4" aria-hidden="true" />
                {hostBusy ? "启动中…" : "启动宿主机"}
              </Button>
            </div>
          )}

          {hostFeedback && (
            <p
              role="status"
              className="flex items-center gap-1.5 rounded-xl border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
            >
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{hostFeedback}</span>
            </p>
          )}
          {hostError && (
            <p
              role="alert"
              className="flex items-center gap-1.5 rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-all">{hostError}</span>
            </p>
          )}

          {/* 无头服务端部署速查（NAS / Linux / Docker） */}
          <div className="border-t border-border-hairline pt-3">
            <button
              type="button"
              aria-expanded={headlessGuideOpen}
              data-testid="sync-headless-guide-toggle"
              onClick={() => setHeadlessGuideOpen((v) => !v)}
              className={cn(
                "flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg text-left text-xs font-medium text-muted-foreground hover:text-foreground",
                FOCUS_RING,
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Terminal className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate">NAS / Linux / Docker 自托管命令</span>
              </span>
              <ChevronDown
                className={cn("size-3.5 shrink-0 transition-transform duration-150", headlessGuideOpen && "rotate-180")}
                aria-hidden="true"
              />
            </button>

            {headlessGuideOpen && (
              <div className="mt-2.5 flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/30 p-3">
                <pre className="overflow-x-auto font-mono text-2xs leading-relaxed whitespace-pre-wrap break-all text-foreground">
                  {HEADLESS_DEPLOY_SNIPPET}
                </pre>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyText("headless-cmd", HEADLESS_DEPLOY_SNIPPET, "部署命令")}
                  className="min-h-8 w-fit"
                >
                  {copiedKey === "headless-cmd" ? (
                    <>
                      <Check className="size-3.5 text-positive" aria-hidden="true" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" aria-hidden="true" />
                      复制命令
                    </>
                  )}
                </Button>
              </div>
            )}
          </div>
        </SpatialCard>
      )}

      {/* 3C. 手机桌面组件与快捷指令面板 */}
      {activeTab === "widgets" && (
        <section aria-labelledby="sync-widgets-heading" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="min-w-0">
              <h3 id="sync-widgets-heading" className="text-sm font-semibold text-foreground">
                桌面组件与快捷指令
              </h3>
              <p className="text-xs text-muted-foreground">
                iOS WidgetKit / Android Glance 与快捷指令共用脱敏快照，不暴露敏感明文。
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={widgetBusy}
              data-testid="widgets-refresh-snapshot-btn"
              onClick={() => void handleRefreshWidgetSnapshot()}
              className="min-h-9 shrink-0"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {widgetBusy ? "刷新中…" : "刷新快照"}
            </Button>
          </div>

          <WidgetGalleryPreview
            snapshot={widgetSnap}
            privacyMasked={widgetPrefs.privacy_masked}
            onTogglePrivacyMask={(next) => void handleToggleWidgetPrivacy(next)}
            onQuickAddDeepLink={handleQuickAddDeepLink}
            shortcutsEndpointUrl={shortcutsEndpointUrl}
          />
        </section>
      )}

      {/* 3D. 安静台面：活跃会话与 Passkey 钥匙管理 */}
      <ActiveSessionsPasskeysPanel
        hubBaseUrl={shortcutOrigin || undefined}
        onAnnounce={onAnnounce}
      />

      <ConflictReviewDrawer
        open={conflictDrawerOpen}
        onOpenChange={setConflictDrawerOpen}
        conflicts={conflicts}
        onResolved={async () => {
          await refreshWorkspace();
          await loadAll();
          dispatchSyncStateChanged();
          onAnnounce?.("已解决同步冲突");
        }}
      />
    </div>
  );
}
