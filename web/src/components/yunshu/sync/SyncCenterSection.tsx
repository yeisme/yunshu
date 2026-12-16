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
  GitMerge,
  KeyRound,
  Laptop,
  LayoutGrid,
  Lock,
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
  type AutomationToken,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { SpatialCard } from "@/components/yunshu/spatial";
import {
  WidgetGalleryPreview,
  type WidgetSnapshotPreviewData,
} from "@/components/yunshu/mobile/WidgetGalleryPreview";
import { ConflictReviewDrawer } from "@/components/yunshu/sync/ConflictReviewDrawer";
import {
  dispatchSyncStateChanged,
  isSyncPaired,
} from "@/components/yunshu/sync/SyncStatusPill";
import { useWorkspace } from "@/lib/go";
import {
  getRpcAccessToken,
  getRpcBaseUrl,
  isHttpRpcRuntime,
  logoutPwaSession,
} from "@/lib/go-rpc";
import { wipeAll as wipeOfflineQueue } from "@/lib/offline-queue";
import { decodePairingURI, validateHubUrl } from "@/lib/pairing-uri";
import { cn } from "@/lib/utils";
import { parseQuickAddLink } from "@/lib/quick-add-link";
import {
  candidateKindLabel,
  ignoredVirtualNetworkLabel,
  isPwaRecommendedCandidate,
} from "@/lib/hub-candidates";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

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
  'yunshud init --data-dir /var/lib/yunshud --hub-name "家庭云枢账本"',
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

export function detectClientDeviceDefaults(platformHint?: string): {
  name: string;
  platform: string;
} {
  const raw = (platformHint ?? "").toLowerCase();
  if (raw.includes("ios")) return { name: "iPhone · 云枢", platform: "ios" };
  if (raw.includes("android"))
    return { name: "Android · 云枢", platform: "android" };
  if (raw.includes("darwin") || raw.includes("mac"))
    return { name: "Mac · 云枢桌面端", platform: "darwin" };
  if (raw.includes("win"))
    return { name: "Windows · 云枢桌面端", platform: "windows" };
  if (raw.includes("linux"))
    return { name: "Linux · 云枢桌面端", platform: "linux" };
  if (typeof navigator !== "undefined") {
    const ua = navigator.userAgent;
    if (/iPhone/i.test(ua))
      return { name: "iPhone · 云枢", platform: "ios-pwa" };
    if (/iPad/i.test(ua)) return { name: "iPad · 云枢", platform: "ios-pwa" };
    if (/Android/i.test(ua))
      return { name: "Android · 云枢", platform: "android-pwa" };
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

export function formatAutomationScopeLabel(scopes: readonly string[]): string {
  const normalized = new Set(scopes.map((s) => s.trim()).filter(Boolean));
  if (normalized.has("capture:confirm")) {
    return normalized.has("widgets:read")
      ? "小组件读取 + 快捷记账直入"
      : "快捷记账直入";
  }
  if (normalized.has("capture:pending")) return "快捷记账（入待确认）";
  if (normalized.has("widgets:read")) return "只读小组件快照";
  return scopes.join(" / ") || "基础权限";
}

export function formatAutomationStatusLabel(status: string): string {
  if (status === "active") return "生效中";
  if (status === "revoked") return "已撤销";
  if (status === "expired") return "已过期";
  return status || "未知";
}

function buildRestAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Yunshu-CSRF": "1",
  };
  const token = getRpcAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function listAutomationTokensCompat(): Promise<AutomationToken[]> {
  if (!isHttpRpcRuntime()) {
    return await SyncHost.listAutomationTokens();
  }
  const res = await fetch(`${getRpcBaseUrl()}/v1/automation/tokens`, {
    method: "GET",
    credentials: "include",
    headers: buildRestAuthHeaders(),
  });
  if (!res.ok) return [];
  const data = (await res.json().catch(() => null)) as {
    tokens?: AutomationToken[];
  } | null;
  return Array.isArray(data?.tokens) ? data.tokens : [];
}

async function createAutomationTokenCompat(req: {
  label: string;
  scopes: string[];
  force_masked: boolean;
  ttl_days: number | null;
}): Promise<{ token: string }> {
  if (!isHttpRpcRuntime()) {
    return await SyncHost.createAutomationToken(req);
  }
  const res = await fetch(`${getRpcBaseUrl()}/v1/automation/tokens`, {
    method: "POST",
    credentials: "include",
    headers: buildRestAuthHeaders(),
    body: JSON.stringify(req),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    token?: string;
    error?: string;
  };
  if (!res.ok || !payload.token) {
    throw new Error(payload.error || `创建自动化令牌失败（HTTP ${res.status}）`);
  }
  return { token: payload.token };
}

async function revokeAutomationTokenCompat(tokenId: string): Promise<void> {
  if (!isHttpRpcRuntime()) {
    await SyncHost.revokeAutomationToken(tokenId);
    return;
  }
  const res = await fetch(
    `${getRpcBaseUrl()}/v1/automation/tokens/${encodeURIComponent(tokenId)}/revoke`,
    {
      method: "POST",
      credentials: "include",
      headers: buildRestAuthHeaders(),
      body: "{}",
    },
  );
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error || `撤销令牌失败（HTTP ${res.status}）`);
  }
}

function readRequestedSyncTab(): SyncCenterTab | null {
  if (typeof window === "undefined") return null;
  const qIdx = window.location.hash.indexOf("?");
  if (qIdx >= 0) {
    const params = new URLSearchParams(window.location.hash.slice(qIdx + 1));
    const tab = params.get("tab");
    const section = params.get("section");
    if (tab === "client" || tab === "host" || tab === "widgets") return tab;
    if (section === "widgets") return "widgets";
  }
  try {
    const stored = sessionStorage.getItem("yunshu.syncTab");
    if (stored === "client" || stored === "host" || stored === "widgets") {
      sessionStorage.removeItem("yunshu.syncTab");
      return stored;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function parseQuickAddDeepLink(deepLink: string): {
  direction?: "expense" | "income" | "refund" | "transfer";
  categoryId?: string;
  accountId?: string;
  amountMinor?: number;
  amountStr?: string;
  currency?: string;
  merchant?: string;
  note?: string;
  confirmOnSave?: boolean;
  date?: string;
  text?: string;
} {
  const parsed = parseQuickAddLink(deepLink);
  if (!parsed) return {};
  const query = deepLink.includes("?")
    ? new URLSearchParams(deepLink.slice(deepLink.indexOf("?") + 1))
    : null;
  const rawDirection = query?.get("direction");
  const explicitAmount = query?.get("amount");
  const computedAmountStr =
    explicitAmount ??
    (parsed.amountMinor !== undefined
      ? (parsed.amountMinor / 100).toFixed(parsed.amountMinor % 100 === 0 ? 0 : 2)
      : undefined);
  const result: {
    direction?: "expense" | "income" | "refund" | "transfer";
    categoryId?: string;
    accountId?: string;
    amountMinor?: number;
    amountStr?: string;
    currency?: string;
    merchant?: string;
    note?: string;
    confirmOnSave?: boolean;
    date?: string;
    text?: string;
  } = {
    direction:
      rawDirection &&
      !["income", "refund", "transfer", "expense"].includes(rawDirection)
        ? undefined
        : parsed.direction,
    categoryId: parsed.categoryId,
    amountStr: computedAmountStr,
    text: query?.get("text") || parsed.note || parsed.merchant,
  };
  if (parsed.accountId !== undefined) result.accountId = parsed.accountId;
  if (parsed.amountMinor !== undefined && !explicitAmount) result.amountMinor = parsed.amountMinor;
  if (parsed.currency !== undefined) result.currency = parsed.currency;
  if (parsed.merchant !== undefined) result.merchant = parsed.merchant;
  if (parsed.note !== undefined) result.note = parsed.note;
  if (parsed.confirmOnSave !== undefined) result.confirmOnSave = parsed.confirmOnSave;
  if (parsed.date !== undefined) result.date = parsed.date;
  return result;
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
      top_categories: Array.isArray(obj.budget?.top_categories)
        ? obj.budget.top_categories
        : [],
    },
    upcoming_bills: Array.isArray(obj.upcoming_bills) ? obj.upcoming_bills : [],
    recent_entries: Array.isArray(obj.recent_entries) ? obj.recent_entries : [],
    quick_presets: Array.isArray(obj.quick_presets) ? obj.quick_presets : [],
    sync_summary: {
      ...EMPTY_WIDGET_SNAPSHOT.sync_summary,
      ...(obj.sync_summary ?? {}),
    },
  };
}

function formatShortTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function SyncCenterSection({
  onAnnounce,
}: {
  onAnnounce?: (msg: string) => void;
}) {
  const { info, refresh: refreshWorkspace } = useWorkspace();
  const defaults = useMemo(
    () => detectClientDeviceDefaults(info?.platform),
    [info?.platform],
  );

  const effectivePlatform =
    typeof window !== "undefined" && window.innerWidth < 768
      ? "mobile"
      : defaults.platform;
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
  const [automationTokens, setAutomationTokens] = useState<AutomationToken[]>(
    [],
  );
  const [automationLabel, setAutomationLabel] = useState("");
  const [automationScope, setAutomationScope] = useState<
    "widgets:read" | "widgets:read,capture:confirm"
  >("widgets:read");
  const [automationMasked, setAutomationMasked] = useState(true);
  const [newAutomationToken, setNewAutomationToken] = useState<string | null>(
    null,
  );
  const [automationBusy, setAutomationBusy] = useState(false);
  const [automationError, setAutomationError] = useState<string | null>(null);
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<
    string | null
  >(null);
  const [pwaLoggingOut, setPwaLoggingOut] = useState(false);

  const [widgetSnap, setWidgetSnap] = useState<WidgetSnapshotPreviewData>(
    EMPTY_WIDGET_SNAPSHOT,
  );
  const [widgetPrefs, setWidgetPrefs] = useState<WidgetPrefs>({
    privacy_masked: false,
    quick_presets: [],
    lock_screen_amounts: false,
    upcoming_horizon_days: 14,
  });
  const [widgetBusy, setWidgetBusy] = useState(false);
  const [widgetError, setWidgetError] = useState<string | null>(null);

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
  const [confirmKickHostId, setConfirmKickHostId] = useState<string | null>(
    null,
  );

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
  const [probeResult, setProbeResult] = useState<{
    health: HubHealth;
    latencyMs: number;
  } | null>(null);
  const [clientBusy, setClientBusy] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [clientFeedback, setClientFeedback] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmKickRemoteId, setConfirmKickRemoteId] = useState<string | null>(
    null,
  );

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
        window.setTimeout(
          () => setCopiedKey((cur) => (cur === key ? null : cur)),
          1800,
        );
      } catch {
        onAnnounce?.(`无法访问剪贴板，请手动复制${label}`);
      }
    },
    [onAnnounce],
  );

  const loadAll = useCallback(async () => {
    try {
      const [hStatus, sStatus, conflictList, wSnap, wPrefs, tokenList] =
        await Promise.all([
          SyncHost.status().catch(() => null),
          Sync.status().catch(() => null),
          Sync.listConflicts().catch(() => [] as SyncConflict[]),
          Widgets.getSnapshot().catch(() => null),
          Widgets.getPrefs().catch(() => null),
          listAutomationTokensCompat().catch(() => [] as AutomationToken[]),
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
        const rDevices = await Sync.listDevices().catch(
          () => [] as RemoteDevice[],
        );
        setRemoteDevices(rDevices);
      } else {
        setRemoteDevices([]);
      }

      if (!initialTabResolvedRef.current) {
        initialTabResolvedRef.current = true;
        const requestedTab = readRequestedSyncTab();
        setActiveTab(
          requestedTab ??
            resolveInitialSyncTab(sStatus, hStatus, effectivePlatform),
        );
      }

      if (wSnap) setWidgetSnap(coerceWidgetSnapshot(wSnap));
      if (wPrefs) setWidgetPrefs(wPrefs);
      setAutomationTokens(tokenList);
    } finally {
      setLoading(false);
    }
  }, [effectivePlatform]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const openFromIntent = () => {
      setConflictDrawerOpen(true);
      try {
        sessionStorage.removeItem("yunshu.openSyncConflicts");
      } catch {
        // Storage may be unavailable in a private web view.
      }
    };
    try {
      if (sessionStorage.getItem("yunshu.openSyncConflicts") === "1")
        openFromIntent();
    } catch {
      // Ignore unavailable storage.
    }
    window.addEventListener("yunshu:open-sync-conflicts", openFromIntent);
    const onSelectSyncTab = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: SyncCenterTab } | undefined>)
        .detail?.tab;
      if (tab === "client" || tab === "host" || tab === "widgets") {
        initialTabResolvedRef.current = true;
        setActiveTab(tab);
      }
    };
    const onSyncHash = () => {
      const requested = readRequestedSyncTab();
      if (requested) {
        initialTabResolvedRef.current = true;
        setActiveTab(requested);
      }
    };
    const onOpenScan = () => {
      initialTabResolvedRef.current = true;
      setActiveTab("client");
      setPairTab("scan");
    };
    window.addEventListener("yunshu:select-sync-tab", onSelectSyncTab);
    window.addEventListener("yunshu:open-sync-scan", onOpenScan);
    window.addEventListener("hashchange", onSyncHash);
    return () => {
      window.removeEventListener("yunshu:open-sync-conflicts", openFromIntent);
      window.removeEventListener("yunshu:select-sync-tab", onSelectSyncTab);
      window.removeEventListener("yunshu:open-sync-scan", onOpenScan);
      window.removeEventListener("hashchange", onSyncHash);
    };
  }, []);

  const createAutomationToken = async () => {
    const label = automationLabel.trim();
    if (!label) {
      setAutomationError("请先填写令牌标签（例如「iPhone 小组件」或「快捷记账」）。");
      return;
    }
    setAutomationError(null);
    setAutomationBusy(true);
    try {
      const created = await createAutomationTokenCompat({
        label,
        scopes: automationScope.split(","),
        force_masked: automationMasked,
        ttl_days: null,
      });
      setNewAutomationToken(created.token);
      setAutomationLabel("");
      setAutomationTokens(await listAutomationTokensCompat());
      onAnnounce?.("已创建自动化令牌，请及时保存");
    } catch (err) {
      setAutomationError(
        err instanceof Error ? err.message : "创建自动化令牌失败，请稍后重试",
      );
    } finally {
      setAutomationBusy(false);
    }
  };

  const revokeAutomationToken = async (tokenId: string) => {
    setAutomationError(null);
    setAutomationBusy(true);
    try {
      await revokeAutomationTokenCompat(tokenId);
      setConfirmRevokeTokenId(null);
      setAutomationTokens(await listAutomationTokensCompat());
      onAnnounce?.("已撤销该自动化令牌");
    } catch (err) {
      setAutomationError(
        err instanceof Error ? err.message : "撤销自动化令牌失败，请稍后重试",
      );
    } finally {
      setAutomationBusy(false);
    }
  };

  const probeCandidateHub = useCallback(
    async (urlToProbe: string, fp: string) => {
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
    },
    [],
  );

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
        setClientFeedback(
          `已识别「${parsedName || primary}」，输入连接密码即可完成配对。`,
        );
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
    return () =>
      window.removeEventListener("yunshu:open-sync-pair", onOpenSyncPair);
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
      setHostFeedback(
        enabled
          ? "已开启局域网手机浏览器 / PWA 访问。"
          : "已关闭浏览器访问，仅保留原生加密同步。",
      );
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
          detect: (
            src: CanvasImageSource,
          ) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setClientError(
        "当前浏览器不支持摄像头扫码，请粘贴配对链接或切换到「手动连接」。",
      );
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
          const hit = codes.find((c) =>
            c.rawValue?.startsWith("yunshu-sync://"),
          );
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
      setClientError(
        err instanceof Error
          ? err.message
          : "无法打开摄像头，请检查权限或粘贴配对链接。",
      );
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
      if (
        !msg.includes("YUNSHU_UNSUPPORTED") &&
        !msg.toLowerCase().includes("unsupported")
      ) {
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
      setClientError(
        "请先填写同步服务地址（例如 https://192.168.1.10:8787）。",
      );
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
        e2ee_passphrase: clientSeparateE2EE
          ? clientE2eePassphrase.trim()
          : undefined,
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
      await wipeOfflineQueue().catch(() => undefined);
      setConfirmDisconnect(false);
      setProbeResult(null);
      setClientFeedback("已断开连接并清理本机托管密钥与离线队列。");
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
      onAnnounce?.(
        nextMasked ? "已开启桌面组件隐私遮罩" : "已关闭桌面组件隐私遮罩",
      );
    } catch {
      setWidgetPrefs(widgetPrefs);
    } finally {
      setWidgetBusy(false);
    }
  };

  const handleRefreshWidgetSnapshot = async () => {
    setWidgetBusy(true);
    setWidgetError(null);
    try {
      const snap = await Widgets.refreshSnapshot();
      setWidgetSnap(coerceWidgetSnapshot(snap));
      onAnnounce?.("已刷新手机桌面组件共享快照");
    } catch (err) {
      setWidgetError(
        err instanceof Error ? err.message : "刷新组件快照失败，请稍后重试",
      );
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
          accountId: prefill.accountId,
          amountMinor: prefill.amountMinor,
          amountStr: prefill.amountStr,
          currency: prefill.currency,
          merchant: prefill.merchant,
          note: prefill.note,
          confirmOnSave: prefill.confirmOnSave,
          date: prefill.date,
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
  const shortcutOrigin =
    hostStatus?.urls?.[0] ||
    syncStatus?.hub_url ||
    (isHttpRpcRuntime() && typeof window !== "undefined"
      ? getRpcBaseUrl() || window.location.origin
      : "");
  const shortcutsEndpointUrl = shortcutOrigin
    ? shortcutOrigin.replace(/\/+$/, "")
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
      badge:
        openConflicts.length > 0
          ? `${openConflicts.length}`
          : isPaired
            ? "已连"
            : undefined,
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
    <div
      id="sync"
      data-testid="sync-center-section"
      className="flex min-w-0 flex-col gap-4"
    >
      {/* 1. 顶部精简状态卡 */}
      <SpatialCard
        padding="default"
        data-testid="sync-overview-card"
        className="flex flex-col gap-3"
      >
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
          零注册端到端加密同步：一台设备作为宿主机（或 NAS
          部署），其余手机与电脑扫码即可安全互通。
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
        <div className="flex flex-col gap-4">
          {isHttpRpcRuntime() && (
            <SpatialCard
              padding="default"
              data-testid="pwa-session-card"
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">
                  当前网页 / PWA 会话
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  退出后会立即吊销本次浏览器会话 Cookie 并加密粉碎本机未回传的离线队列。
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pwaLoggingOut}
                data-testid="pwa-logout-btn"
                onClick={() => {
                  setPwaLoggingOut(true);
                  void logoutPwaSession().finally(() => setPwaLoggingOut(false));
                }}
              >
                <Unlink className="size-3.5" aria-hidden="true" />
                {pwaLoggingOut ? "正在安全退出…" : "退出登录并锁定"}
              </Button>
            </SpatialCard>
          )}
        <SpatialCard
          padding="default"
          data-testid="sync-client-card"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                <Smartphone className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">
                  连接同步服务
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  扫码或填写地址与密码，将本机账本加密接入电脑宿主机或 NAS。
                </p>
              </div>
            </div>
            {isPaired && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary">
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                {custodyLabel(syncStatus?.custody_mode)}
              </span>
            )}
          </div>

          {isPaired && syncStatus ? (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="ys-spatial-well flex min-w-0 flex-col gap-0.5 rounded-xl p-3">
                  <span className="text-[11px] text-muted-foreground">
                    同步目标
                  </span>
                  <span className="truncate text-sm font-semibold text-foreground">
                    {syncStatus.hub_name || "云枢同步服务端"}
                  </span>
                  <span className="num truncate font-mono text-[11px] text-muted-foreground">
                    {syncStatus.hub_url || "—"}
                  </span>
                </div>
                <div className="ys-spatial-well flex min-w-0 flex-col gap-0.5 rounded-xl p-3">
                  <span className="text-[11px] text-muted-foreground">
                    上次同步
                  </span>
                  <span className="num text-sm font-semibold text-foreground">
                    {formatShortTime(syncStatus.last_synced_at)}
                  </span>
                  <span className="num text-[11px] text-muted-foreground">
                    待推送 {syncStatus.pending_push_count} · 远端版本 #
                    {syncStatus.last_pulled_seq}
                  </span>
                </div>
                <div className="ys-spatial-well flex min-w-0 flex-col gap-0.5 rounded-xl p-3">
                  <span className="text-[11px] text-muted-foreground">
                    数据状态
                  </span>
                  <span
                    className={cn(
                      "num text-sm font-semibold",
                      openConflicts.length > 0
                        ? "text-warning"
                        : "text-positive",
                    )}
                  >
                    {openConflicts.length > 0
                      ? `${openConflicts.length} 条冲突`
                      : "一致 · 无冲突"}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {syncStatus.separate_e2ee ? "双密码分离加密" : "端到端加密"}
                  </span>
                </div>
              </div>

              {syncStatus.last_error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning"
                >
                  <AlertTriangle
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-all">
                    上次同步异常：{syncStatus.last_error}
                  </span>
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
                    <span className="text-negative">
                      确认断开并清除本机密钥？
                    </span>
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
                              <span className="truncate font-medium text-foreground">
                                {dev.device_name}
                              </span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                {platformBadgeLabel(dev.platform)}
                              </span>
                              {dev.current && (
                                <span className="rounded bg-primary/12 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                                  本机
                                </span>
                              )}
                              {dev.status !== "active" && (
                                <span className="rounded bg-negative-bg px-1.5 py-0.5 text-[11px] text-negative">
                                  已吊销
                                </span>
                              )}
                            </div>
                            <div className="num mt-0.5 truncate text-[11px] text-muted-foreground">
                              最近活跃 {formatShortTime(dev.last_seen_at)} · IP{" "}
                              {dev.last_ip || "—"}
                            </div>
                          </div>
                          {!dev.current &&
                            dev.status === "active" &&
                            (confirming ? (
                              <div className="flex items-center gap-1 rounded-lg border border-negative/30 bg-negative-bg px-2 py-1">
                                <span className="text-[11px] text-negative">
                                  确认移除？
                                </span>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  disabled={clientBusy}
                                  onClick={() =>
                                    void handleRevokeRemoteDevice(dev.device_id)
                                  }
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
                                onClick={() =>
                                  setConfirmKickRemoteId(dev.device_id)
                                }
                                className="min-h-8 shrink-0 text-negative hover:text-negative"
                              >
                                <Trash2
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                                移除
                              </Button>
                            ))}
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
                    pairTab === "scan"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground",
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
                    pairTab === "manual"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground",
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
                      <video
                        ref={videoRef}
                        playsInline
                        muted
                        className="aspect-square max-h-72 w-full object-cover"
                      />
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
                    <label
                      htmlFor="sync-pair-uri"
                      className="text-xs font-medium text-muted-foreground"
                    >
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
                        onClick={() =>
                          void applyScannedPairingURI(pairUriInput)
                        }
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
                    <label
                      htmlFor="sync-hub-url"
                      className="text-xs font-medium text-muted-foreground"
                    >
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
                        <CheckCircle2
                          className="size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium">
                          {probeResult.health.hub_name || "云枢同步服务端"}
                        </span>
                      </span>
                      <span className="num shrink-0 font-mono text-[11px]">
                        延迟 {probeResult.latencyMs}ms
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="sync-client-password"
                        className="text-xs font-medium text-muted-foreground"
                      >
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
                      <label
                        htmlFor="sync-device-name"
                        className="text-xs font-medium text-muted-foreground"
                      >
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
                      className={cn(
                        "size-3.5 transition-transform duration-150",
                        advancedPairOpen && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                  </button>

                  {advancedPairOpen && (
                    <div className="ys-spatial-well flex flex-col gap-3 rounded-xl p-3.5">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="sync-cert-fp"
                            className="text-xs font-medium text-muted-foreground"
                          >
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
                          <label
                            htmlFor="sync-pair-code"
                            className="text-xs font-medium text-muted-foreground"
                          >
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
                        <label
                          htmlFor="sync-client-separate-e2ee"
                          className="text-xs font-medium text-foreground"
                        >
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
                          <label
                            htmlFor="sync-e2ee-pass"
                            className="text-xs font-medium text-muted-foreground"
                          >
                            独立端到端加密口令
                          </label>
                          <Input
                            id="sync-e2ee-pass"
                            type="password"
                            value={clientE2eePassphrase}
                            onChange={(e) =>
                              setClientE2eePassphrase(e.target.value)
                            }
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
        </div>
      )}

      {/* 3B. 本机宿主机面板 */}
      {activeTab === "host" && (
        <SpatialCard
          padding="default"
          data-testid="sync-host-card"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-positive/12 text-positive">
                <Laptop className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">
                  本机同步宿主机
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  将当前电脑设为同步中心，自动发现局域网 / Tailscale
                  地址并生成配对二维码。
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
                  <span className="max-w-44 text-center text-[11px] leading-snug text-muted-foreground">
                    仅含地址与 TLS 指纹，不含密码
                  </span>
                  {pairingInfo?.pair_code && (
                    <div className="flex flex-col items-center rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5">
                      <span className="text-[11px] text-muted-foreground">
                        6 位配对确认码
                      </span>
                      <span className="num font-mono text-base font-semibold tracking-widest text-primary">
                        {pairingInfo.pair_code}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex min-w-0 flex-col justify-between gap-3">
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-foreground">
                        可用连接地址
                      </span>
                      <span className="num text-[11px] text-muted-foreground">
                        已存密文 {hostStatus.envelope_count} · 附件{" "}
                        {hostStatus.blob_count}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-1.5">
                      {(hostStatus.url_candidates?.length
                        ? hostStatus.url_candidates
                        : (hostStatus.urls ?? []).map(
                            (url) =>
                              ({
                                url,
                                kind: "lan",
                              }) as HostStatus["url_candidates"][number],
                          )
                      ).map((candidate) => (
                        <li
                          key={candidate.url}
                          className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-border-hairline bg-muted/25 px-3 py-2 text-xs"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-[10px]">
                              {candidateKindLabel(candidate.kind)}
                            </span>
                            <span className="num truncate font-mono text-foreground">
                              {candidate.url}
                            </span>
                            {isPwaRecommendedCandidate(candidate) && (
                              <span className="ml-2 text-positive">
                                手机 PWA 用这个
                              </span>
                            )}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void copyText(
                                `url-${candidate.url}`,
                                candidate.url,
                                "连接地址",
                              )
                            }
                            className="h-7 shrink-0 px-2 text-xs"
                          >
                            {copiedKey === `url-${candidate.url}` ? (
                              <>
                                <Check
                                  className="size-3.5 text-positive"
                                  aria-hidden="true"
                                />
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
                    {ignoredVirtualNetworkLabel(hostStatus.url_candidates) && (
                      <details className="rounded-lg border border-border p-2 text-xs">
                        <summary className="cursor-pointer">
                          {ignoredVirtualNetworkLabel(
                            hostStatus.url_candidates,
                          )}
                        </summary>
                        <p className="mt-2 text-muted-foreground">
                          这些地址不会写入手机配对推荐。
                        </p>
                      </details>
                    )}
                    <div
                      className="ys-w-well grid gap-2 p-3 text-xs"
                      data-testid="pwa-readiness-checklist"
                    >
                      <strong>PWA 就绪清单</strong>
                      <span>
                        {(hostStatus.url_candidates ?? []).some(
                          (candidate) =>
                            candidate.secure_context ||
                            candidate.url.startsWith("https://"),
                        )
                          ? "✓"
                          : "○"}{" "}
                        HTTPS 规范源
                      </span>
                      {!(hostStatus.url_candidates ?? []).some(
                        (candidate) =>
                          candidate.secure_context ||
                          candidate.url.startsWith("https://"),
                      ) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void copyText(
                              "tailscale-serve",
                              "tailscale serve --bg https / http://127.0.0.1:8787",
                              "tailscale serve 命令",
                            )
                          }
                        >
                          复制 tailscale serve 命令
                        </Button>
                      )}
                      <span>
                        {hostStatus.web_enabled ? "✓" : "○"} Web 服务已开启
                      </span>
                      <span>
                        {hostStatus.initialized ? "✓" : "○"} 已挂接账本
                      </span>
                      <span>
                        ✓ 自动化令牌{" "}
                        {
                          automationTokens.filter(
                            (token) => token.status !== "revoked",
                          ).length
                        }{" "}
                        个
                      </span>
                    </div>
                    <div
                      className="ys-w-well flex flex-col gap-2 p-3 text-xs"
                      data-testid="automation-token-panel"
                    >
                      <strong>自动化令牌管理</strong>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          value={automationLabel}
                          onChange={(event) => {
                            setAutomationLabel(event.target.value);
                            if (automationError) setAutomationError(null);
                          }}
                          placeholder="令牌标签（如 iPhone 小组件）"
                          className="min-w-[160px] flex-1"
                        />
                        <select
                          aria-label="自动化令牌权限范围"
                          value={automationScope}
                          onChange={(event) =>
                            setAutomationScope(
                              event.target.value as typeof automationScope,
                            )
                          }
                          className="h-9 rounded-lg border border-border bg-background px-2 text-xs text-foreground"
                        >
                          <option value="widgets:read">
                            只读小组件快照
                          </option>
                          <option value="widgets:read,capture:confirm">
                            小组件读取 + 快捷记账直入
                          </option>
                        </select>
                        <label className="flex items-center gap-1.5 text-xs text-foreground">
                          <input
                            type="checkbox"
                            checked={automationMasked}
                            onChange={(event) =>
                              setAutomationMasked(event.target.checked)
                            }
                          />
                          强制金额遮罩
                        </label>
                        <Button
                          type="button"
                          size="sm"
                          disabled={automationBusy || !automationLabel.trim()}
                          onClick={() => void createAutomationToken()}
                        >
                          {automationBusy ? "创建中…" : "创建令牌"}
                        </Button>
                      </div>
                      {automationError && (
                        <p
                          role="alert"
                          className="rounded-lg border border-negative/30 bg-negative-bg px-2.5 py-1.5 text-xs text-negative"
                        >
                          {automationError}
                        </p>
                      )}
                      {newAutomationToken && (
                        <div className="flex flex-col gap-1.5 rounded-lg border border-warning/35 bg-warning-bg/40 p-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="break-all font-mono text-[11px]">
                              {newAutomationToken}
                            </code>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void copyText(
                                  "automation-token",
                                  newAutomationToken,
                                  "自动化令牌",
                                )
                              }
                            >
                              复制
                            </Button>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[11px] text-warning-text">
                              请立即保存，关闭后无法再次查看明文
                            </p>
                            <button
                              type="button"
                              className="text-[11px] text-muted-foreground underline"
                              onClick={() => setNewAutomationToken(null)}
                            >
                              已保存，关闭
                            </button>
                          </div>
                        </div>
                      )}
                      {automationTokens.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          尚未签发自动化令牌。签发后可用于 iOS 快捷指令、Scriptable 或 Android HTTP Shortcuts。
                        </p>
                      ) : (
                        <ul className="flex flex-col gap-1.5">
                          {automationTokens.map((token) => {
                            const isRevoked = token.status !== "active";
                            const confirmingRevoke =
                              confirmRevokeTokenId === token.token_id;
                            return (
                              <li
                                key={token.token_id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-hairline px-2.5 py-1.5"
                              >
                                <span className="min-w-0 text-xs text-foreground">
                                  <span className="font-medium">
                                    {token.label}
                                  </span>
                                  {" · "}
                                  <span className="text-muted-foreground">
                                    {formatAutomationScopeLabel(token.scopes)}
                                  </span>
                                  {" · "}
                                  <span
                                    className={
                                      isRevoked
                                        ? "text-muted-foreground"
                                        : "text-positive"
                                    }
                                  >
                                    {formatAutomationStatusLabel(token.status)}
                                  </span>
                                  {" · "}
                                  <span className="num text-muted-foreground">
                                    {formatShortTime(token.created_at)}
                                  </span>
                                </span>
                                {!isRevoked &&
                                  (confirmingRevoke ? (
                                    <span className="flex items-center gap-1.5">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 px-2 text-[11px]"
                                        onClick={() =>
                                          setConfirmRevokeTokenId(null)
                                        }
                                      >
                                        取消
                                      </Button>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="destructive"
                                        disabled={automationBusy}
                                        className="h-7 px-2 text-[11px]"
                                        onClick={() =>
                                          void revokeAutomationToken(
                                            token.token_id,
                                          )
                                        }
                                      >
                                        确认撤销
                                      </Button>
                                    </span>
                                  ) : (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      disabled={automationBusy}
                                      onClick={() =>
                                        setConfirmRevokeTokenId(token.token_id)
                                      }
                                    >
                                      撤销
                                    </Button>
                                  ))}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                    {hostStatus.cert_fp && (
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <ShieldCheck
                          className="size-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        <span className="num min-w-0 truncate font-mono">
                          TLS 指纹：{hostStatus.cert_fp}
                        </span>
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
                        onClick={() =>
                          void copyText("pair-uri", pairingInfo.uri, "配对链接")
                        }
                        className="min-h-9"
                      >
                        {copiedKey === "pair-uri" ? (
                          <>
                            <Check
                              className="size-3.5 text-positive"
                              aria-hidden="true"
                            />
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
                      <label
                        htmlFor="sync-host-web-live"
                        className="text-xs font-semibold text-foreground"
                      >
                        允许手机浏览器 / PWA 访问
                      </label>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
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
                  <label
                    htmlFor="sync-rotate-pwd"
                    className="text-xs font-medium text-foreground"
                  >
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
                <h4 className="text-xs font-semibold text-foreground">
                  已接入设备（{hostDevices.length}）
                </h4>
                {hostDevices.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    暂无外部设备配对，用手机扫描上方二维码即可加入。
                  </p>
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
                              <span className="truncate font-medium text-foreground">
                                {dev.device_name}
                              </span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                {platformBadgeLabel(dev.platform)}
                              </span>
                              {dev.status !== "active" && (
                                <span className="rounded bg-negative-bg px-1.5 py-0.5 text-[11px] text-negative">
                                  已吊销
                                </span>
                              )}
                            </div>
                            <div className="num mt-0.5 truncate text-[11px] text-muted-foreground">
                              最近同步 {formatShortTime(dev.last_seen_at)} · IP{" "}
                              {dev.last_ip || "—"}
                            </div>
                          </div>
                          {dev.status === "active" &&
                            (confirming ? (
                              <div className="flex items-center gap-1 rounded-lg border border-negative/30 bg-negative-bg px-2 py-1">
                                <span className="text-[11px] text-negative">
                                  确认移除？
                                </span>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  disabled={hostBusy}
                                  onClick={() =>
                                    void handleRevokeHostDevice(dev.device_id)
                                  }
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
                                onClick={() =>
                                  setConfirmKickHostId(dev.device_id)
                                }
                                className="min-h-8 shrink-0 text-negative hover:text-negative"
                              >
                                <Trash2
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                                移除
                              </Button>
                            ))}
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
                  <label
                    htmlFor="host-hub-name"
                    className="text-xs font-medium text-muted-foreground"
                  >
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
                  <label
                    htmlFor="host-password"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {hostStatus?.initialized
                      ? "连接密码（留空沿用已有密码）"
                      : "连接密码（至少 6 位）"}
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
                <span>
                  网络与安全选项（端口 / 公网域名 / PWA / 6 位确认码）
                </span>
                <ChevronDown
                  className={cn(
                    "size-3.5 transition-transform duration-150",
                    hostAdvancedOpen && "rotate-180",
                  )}
                  aria-hidden="true"
                />
              </button>

              {hostAdvancedOpen && (
                <div className="ys-spatial-well flex flex-col gap-3 rounded-xl p-3.5 text-xs">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="host-listen-addr"
                        className="text-xs font-medium text-muted-foreground"
                      >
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
                      <label
                        htmlFor="host-public-url"
                        className="text-xs font-medium text-muted-foreground"
                      >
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
                      <label
                        htmlFor="host-web-toggle"
                        className="font-medium text-foreground"
                      >
                        启用手机浏览器 / PWA 访问
                      </label>
                      <p className="text-[11px] text-muted-foreground">
                        开启后可用手机浏览器直接打开并添加到桌面。
                      </p>
                    </div>
                    <Switch
                      id="host-web-toggle"
                      checked={hostWebEnabled}
                      onCheckedChange={setHostWebEnabled}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-border-hairline pt-2.5">
                    <div className="min-w-0">
                      <label
                        htmlFor="host-approval-toggle"
                        className="font-medium text-foreground"
                      >
                        新设备配对需 6 位确认码
                      </label>
                      <p className="text-[11px] text-muted-foreground">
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
                <Terminal
                  className="size-3.5 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <span className="truncate">
                  NAS / Linux / Docker 自托管命令
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-3.5 shrink-0 transition-transform duration-150",
                  headlessGuideOpen && "rotate-180",
                )}
                aria-hidden="true"
              />
            </button>

            {headlessGuideOpen && (
              <div className="mt-2.5 flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/30 p-3">
                <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground">
                  {HEADLESS_DEPLOY_SNIPPET}
                </pre>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void copyText(
                      "headless-cmd",
                      HEADLESS_DEPLOY_SNIPPET,
                      "部署命令",
                    )
                  }
                  className="min-h-8 w-fit"
                >
                  {copiedKey === "headless-cmd" ? (
                    <>
                      <Check
                        className="size-3.5 text-positive"
                        aria-hidden="true"
                      />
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
        <section
          aria-labelledby="sync-widgets-heading"
          className="flex min-w-0 flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="min-w-0">
              <h3
                id="sync-widgets-heading"
                className="text-sm font-semibold text-foreground"
              >
                桌面组件与快捷指令
              </h3>
              <p className="text-xs text-muted-foreground">
                iOS WidgetKit / Android Glance
                与快捷指令共用脱敏快照，不暴露敏感明文。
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

          {widgetError && (
            <p
              role="alert"
              className="rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              {widgetError}
            </p>
          )}

          <WidgetGalleryPreview
            snapshot={widgetSnap}
            privacyMasked={widgetPrefs.privacy_masked}
            onTogglePrivacyMask={(next) => void handleToggleWidgetPrivacy(next)}
            onQuickAddDeepLink={handleQuickAddDeepLink}
            shortcutsEndpointUrl={shortcutsEndpointUrl}
          />
        </section>
      )}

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
