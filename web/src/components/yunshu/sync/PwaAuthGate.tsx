import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { CheckCircle2, Clock, KeyRound, RefreshCw, ShieldCheck, Smartphone, RotateCw } from "@/lib/ink-icons";
import { Camera, Fingerprint, Link2, QrCode, WifiOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice, SubNav, type SubNavOption } from "@/components/yunshu/kit";
import { FlipCard, ObjectSurface, Stamp } from "@/components/yunshu/objects";
import {
  EVENT_PWA_AUTH_READY,
  EVENT_PWA_AUTH_REQUIRED,
  getRpcBaseUrl,
  isHttpRpcRuntime,
  setRpcAccessToken,
  setRpcBaseUrl,
  setRpcCandidateUrls,
} from "@/lib/go-rpc";
import { useWorkspace } from "@/lib/go";
import { readMotionMode } from "@/lib/motion/use-motion";
import { decodePairingURI, validateHubUrl } from "@/lib/pairing-uri";
import {
  beginPasskeyLogin,
  detectCurrentDevice,
  fetchHubHealthz,
  finishPasskeyLogin,
  formatNetworkZoneLabel,
  formatUserCode,
  getPasskeyAssertion,
  isPasskeySupported,
  isRemoteAuthError,
  loginWithPasswordZeroPlaintext,
  startDeviceLogin,
  waitForDeviceLoginApproval,
  type DeviceLoginStartResponse,
  type HubHealthzResponse,
  type NetworkZone,
  type PairResponse,
  type RemoteClientOptions,
} from "@/lib/remote-auth";
import { cn } from "@/lib/utils";

export type PwaAuthMode = "device" | "passkey" | "password";

export interface PwaAuthSuccessDetail {
  pair: PairResponse;
  baseUrl: string;
  candidateUrls?: readonly string[];
  method: PwaAuthMode;
}

export interface PwaAuthPassCardProps {
  initialServerUrl?: string;
  initialMode?: PwaAuthMode;
  initialFlipped?: boolean;
  initialHealth?: HubHealthzResponse | null;
  initialCertFp?: string;
  initialDeviceChallenge?: DeviceLoginStartResponse | null;
  initialUnlocked?: boolean;
  /** Disable auto-starting device login on mount (useful for deterministic unit tests). */
  autoStartDeviceFlow?: boolean;
  /** Injectable Passkey availability override for tests. */
  passkeySupportedOverride?: boolean;
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
  /** Reference clock for deterministic countdown rendering in tests. */
  now?: Date;
  onUnlocked: (detail: PwaAuthSuccessDetail) => void;
  className?: string;
}

const DEFAULT_DEVICE_TTL_SEC = 120;
const STAMP_HOLD_MS = 520;

export function classifyHubUrlZone(rawUrl: string): NetworkZone {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    if (typeof window !== "undefined" && window.location?.hostname) {
      return classifyHostnameZone(window.location.hostname);
    }
    return "loopback";
  }
  try {
    const parsed = new URL(trimmed);
    return classifyHostnameZone(parsed.hostname);
  } catch {
    return "public";
  }
}

function classifyHostnameZone(rawHost: string): NetworkZone {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host === "::1" || host.startsWith("127.")) {
    return "loopback";
  }
  if (host.endsWith(".ts.net") || host.startsWith("fd7a:115c:a1e0:")) {
    return "tailscale";
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 127) return "loopback";
    if (a === 100 && b >= 64 && b <= 127) return "tailscale";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "lan";
    return "public";
  }
  if (host.endsWith(".local") || host.endsWith(".lan")) {
    return "lan";
  }
  return "public";
}

function networkZoneBadgeClass(zone: NetworkZone): string {
  switch (zone) {
    case "loopback":
    case "lan":
      return "border-positive/35 bg-positive-bg text-positive";
    case "tailscale":
      return "border-info/35 bg-info-bg text-info-text";
    case "public":
      return "border-warning/40 bg-warning-bg text-warning";
  }
}

function formatStampArcDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

function formatCountdown(seconds: number): string {
  if (seconds <= 0) return "已过期";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs} 秒`;
  return `${mins} 分 ${String(secs).padStart(2, "0")} 秒`;
}

function defaultDeviceLabel(): { deviceName: string; platform: string } {
  const detected = detectCurrentDevice();
  if (detected.deviceName) return detected;
  return { deviceName: "浏览器 · 云枢 Web", platform: "web" };
}

/**
 * Generates a compact, deterministic 21x21 monochrome finder + payload visual QR matrix
 * rendered via pure React SVG (`currentColor`, zero hardcoded colors, zero external deps).
 */
export function buildMinimalQrMatrix(payload: string, size = 21): boolean[][] {
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const placeFinder = (row0: number, col0: number) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = row0 + r;
        const cc = col0 + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        reserved[rr]![cc] = true;
        const inBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        grid[rr]![cc] = inside && (inBorder || inCore);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    reserved[6]![i] = true;
    reserved[i]![6] = true;
    grid[6]![i] = i % 2 === 0;
    grid[i]![6] = i % 2 === 0;
  }

  let hash = 2166136261 >>> 0;
  const input = payload || "yunshu-approve://v3";
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }

  let state = hash || 0x9e3779b9;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (reserved[r]![c]) continue;
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const charByte = input.charCodeAt((r * size + c) % input.length);
      grid[r]![c] = ((state ^ (charByte << 3)) & 1) === 1;
    }
  }
  return grid;
}

/**
 * End-to-end Passkey / WebAuthn login ceremony:
 * `POST /v1/auth/passkey/login/begin` -> `navigator.credentials.get` -> `POST /v1/auth/passkey/login/finish`.
 */
export async function loginWithPasskey(
  options: RemoteClientOptions,
  params: {
    deviceName?: string;
    platform?: string;
    setCookie?: boolean;
    credentialsContainer?: Pick<CredentialsContainer, "get">;
  } = {},
): Promise<PairResponse> {
  const detected = defaultDeviceLabel();
  const begin = await beginPasskeyLogin(options, { purpose: "login" });
  const credential = await getPasskeyAssertion(begin.publicKey, {
    signal: options.signal,
    credentialsContainer: params.credentialsContainer,
  });
  return finishPasskeyLogin(options, {
    challenge_id: begin.challenge_id,
    credential,
    device_name: params.deviceName?.trim() || detected.deviceName,
    platform: params.platform?.trim() || detected.platform,
    set_cookie: params.setCookie ?? true,
  });
}

function MinimalQrSvg({ uri }: { uri: string }) {
  const matrix = useMemo(() => buildMinimalQrMatrix(uri, 21), [uri]);
  return (
    <div className="ys-qr-frame shrink-0" data-testid="pwa-auth-device-qr">
      <svg
        viewBox="0 0 21 21"
        className="size-20"
        role="img"
        aria-label="已信任设备扫码核验码"
        shapeRendering="crispEdges"
      >
        {matrix.map((row, r) =>
          row.map((on, c) =>
            on ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="currentColor" /> : null,
          ),
        )}
      </svg>
    </div>
  );
}

const MODE_OPTIONS: readonly SubNavOption<PwaAuthMode>[] = [
  { value: "device", label: "设备批准", icon: Smartphone, testId: "pwa-auth-mode-device" },
  { value: "passkey", label: "Passkey", icon: Fingerprint, testId: "pwa-auth-mode-passkey" },
  { value: "password", label: "零明文口令", icon: KeyRound, testId: "pwa-auth-mode-password" },
] as const;

/**
 * UI-SYSTEM-V3 标杆器物：「准入通行牌」。
 * - 正面：`ObjectSurface material="paper"` + 顶部物理齿孔 + 中枢状态与网络徽标 + 三态 `SubNav`（设备批准 / Passkey / 零明文口令）。
 * - 背面：`FlipCard` 3D 翻面至瓷面，展示 `hub_id`、TLS SHA-256 指纹、协议版本与零明文保证说明。
 * - 授权通过瞬间压下朱砂 `Stamp`「已授信」（`reduced` 档跳过延迟立即进入账本）。
 */
export function PwaAuthPassCard({
  initialServerUrl,
  initialMode = "device",
  initialFlipped = false,
  initialHealth = null,
  initialCertFp = "",
  initialDeviceChallenge = null,
  initialUnlocked = false,
  autoStartDeviceFlow = true,
  passkeySupportedOverride,
  fetchImpl,
  now,
  onUnlocked,
  className,
}: PwaAuthPassCardProps) {
  const defaultOrigin =
    initialServerUrl ??
    getRpcBaseUrl() ??
    (typeof window !== "undefined" ? window.location.origin : "");
  const initialDevice = useMemo(() => defaultDeviceLabel(), []);

  const [mode, setMode] = useState<PwaAuthMode>(initialMode);
  const [flipped, setFlipped] = useState(initialFlipped);
  const [serverUrl, setServerUrl] = useState(defaultOrigin);
  const [candidateUrls, setCandidateUrls] = useState<string[]>([]);
  const [deviceName, setDeviceName] = useState(initialDevice.deviceName);
  const [password, setPassword] = useState("");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingInput, setPairingInput] = useState("");
  const [health, setHealth] = useState<HubHealthzResponse | null>(initialHealth);
  const [probing, setProbing] = useState(false);
  const [certFp, setCertFp] = useState(initialCertFp || initialHealth?.cert_fp || "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [derivingProof, setDerivingProof] = useState(false);
  const [unlocked, setUnlocked] = useState(initialUnlocked);
  const [justStamped, setJustStamped] = useState(false);

  // Device Approval flow state
  const [deviceChallenge, setDeviceChallenge] = useState<DeviceLoginStartResponse | null>(
    initialDeviceChallenge,
  );
  const [deviceStatus, setDeviceStatus] = useState<
    "idle" | "starting" | "pending" | "rejected" | "expired" | "approved"
  >(initialDeviceChallenge ? "pending" : "idle");
  const [tickNow, setTickNow] = useState<Date>(() => now ?? new Date());

  // Camera pairing scanner
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const unlockTimerRef = useRef<number | null>(null);

  const stopCamera = useCallback(() => {
    setScanning(false);
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  }, []);

  const abortDevicePoll = useCallback(() => {
    if (pollAbortRef.current) {
      pollAbortRef.current.abort();
      pollAbortRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
      abortDevicePoll();
      if (unlockTimerRef.current != null && typeof window !== "undefined") {
        window.clearTimeout(unlockTimerRef.current);
      }
    };
  }, [stopCamera, abortDevicePoll]);

  const resolveCleanBaseUrl = useCallback((raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    return validateHubUrl(trimmed);
  }, []);

  const probeServer = useCallback(
    async (urlToCheck: string) => {
      setProbing(true);
      try {
        const clean = resolveCleanBaseUrl(urlToCheck);
        const data = await fetchHubHealthz({ baseUrl: clean, fetchImpl });
        setHealth(data);
        if (data.cert_fp) setCertFp(data.cert_fp);
      } catch {
        setHealth(null);
      } finally {
        setProbing(false);
      }
    },
    [resolveCleanBaseUrl, fetchImpl],
  );

  useEffect(() => {
    if (initialHealth || !autoStartDeviceFlow) return;
    void probeServer(serverUrl);
    // Probe initial hub once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const completeUnlock = useCallback(
    (pair: PairResponse, cleanBaseUrl: string, method: PwaAuthMode) => {
      abortDevicePoll();
      stopCamera();
      setPassword("");
      setError(null);
      setUnlocked(true);
      setJustStamped(true);
      const detail: PwaAuthSuccessDetail = {
        pair,
        baseUrl: cleanBaseUrl,
        candidateUrls: candidateUrls.length > 0 ? candidateUrls : undefined,
        method,
      };
      const reduced = readMotionMode() === "reduced";
      if (reduced || typeof window === "undefined") {
        onUnlocked(detail);
        return;
      }
      unlockTimerRef.current = window.setTimeout(() => {
        onUnlocked(detail);
      }, STAMP_HOLD_MS);
    },
    [abortDevicePoll, stopCamera, candidateUrls, onUnlocked],
  );

  const beginDeviceApprovalFlow = useCallback(
    async (urlOverride?: string) => {
      abortDevicePoll();
      setError(null);
      let cleanUrl = "";
      try {
        cleanUrl = resolveCleanBaseUrl(urlOverride ?? serverUrl);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setDeviceStatus("idle");
        return;
      }

      const controller = new AbortController();
      pollAbortRef.current = controller;
      setDeviceStatus("starting");
      setDeviceChallenge(null);

      try {
        const started = await startDeviceLogin(
          { baseUrl: cleanUrl, fetchImpl, signal: controller.signal },
          {
            device_name: deviceName.trim() || initialDevice.deviceName,
            platform: initialDevice.platform,
            requested_scope: "full",
            set_cookie: true,
          },
        );
        if (controller.signal.aborted) return;
        setDeviceChallenge(started);
        setDeviceStatus("pending");

        const result = await waitForDeviceLoginApproval(
          { baseUrl: cleanUrl, fetchImpl, signal: controller.signal },
          {
            requestId: started.request_id,
            pollSecret: started.poll_secret,
            expiresAt: started.expires_at,
            waitSeconds: 20,
            setCookie: true,
          },
        );
        if (controller.signal.aborted) return;
        if (result.state === "approved") {
          setDeviceStatus("approved");
          completeUnlock(result.session, cleanUrl, "device");
        } else if (result.state === "rejected") {
          setDeviceStatus("rejected");
          setError("已信任设备拒绝了本次登录请求，可核对后重新发起。");
        } else if (result.state === "expired") {
          setDeviceStatus("expired");
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setDeviceStatus("idle");
        setError(
          isRemoteAuthError(err) || err instanceof Error ? err.message : "发起设备审批失败",
        );
      }
    },
    [
      abortDevicePoll,
      resolveCleanBaseUrl,
      serverUrl,
      fetchImpl,
      deviceName,
      initialDevice.deviceName,
      initialDevice.platform,
      completeUnlock,
    ],
  );

  // Auto-start device approval when in "device" mode (unless suppressed for tests)
  useEffect(() => {
    if (!autoStartDeviceFlow || mode !== "device" || unlocked || deviceChallenge) return;
    void beginDeviceApprovalFlow();
    return () => abortDevicePoll();
  }, [autoStartDeviceFlow, mode, unlocked, deviceChallenge, beginDeviceApprovalFlow, abortDevicePoll]);

  // Live countdown ticker for device login challenge
  useEffect(() => {
    if (now || !deviceChallenge || deviceStatus !== "pending" || unlocked) return;
    const timer = window.setInterval(() => setTickNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [now, deviceChallenge, deviceStatus, unlocked]);

  const effectiveNow = now ?? tickNow;
  const remainingSeconds = useMemo(() => {
    if (!deviceChallenge?.expires_at) return 0;
    const end = Date.parse(deviceChallenge.expires_at);
    if (!Number.isFinite(end)) return 0;
    return Math.max(0, Math.ceil((end - effectiveNow.getTime()) / 1000));
  }, [deviceChallenge?.expires_at, effectiveNow]);

  const totalTtlSeconds = Math.max(1, deviceChallenge?.expires_in || DEFAULT_DEVICE_TTL_SEC);
  const countdownRatio = Math.max(0, Math.min(1, remainingSeconds / totalTtlSeconds));
  const deviceExpired =
    deviceStatus === "expired" || (deviceChallenge != null && deviceStatus === "pending" && remainingSeconds <= 0);

  const passkeyAvailable = useMemo(() => {
    if (passkeySupportedOverride !== undefined) return passkeySupportedOverride;
    const secureOk = typeof window === "undefined" ? true : Boolean(window.isSecureContext);
    return secureOk && isPasskeySupported();
  }, [passkeySupportedOverride]);

  const handlePasskeyLogin = useCallback(async () => {
    if (busy || unlocked) return;
    setError(null);
    let cleanUrl = "";
    try {
      cleanUrl = resolveCleanBaseUrl(serverUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    setBusy(true);
    try {
      const pair = await loginWithPasskey(
        { baseUrl: cleanUrl, fetchImpl },
        {
          deviceName: deviceName.trim() || initialDevice.deviceName,
          platform: initialDevice.platform,
          setCookie: true,
        },
      );
      completeUnlock(pair, cleanUrl, "passkey");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    unlocked,
    resolveCleanBaseUrl,
    serverUrl,
    fetchImpl,
    deviceName,
    initialDevice.deviceName,
    initialDevice.platform,
    completeUnlock,
  ]);

  const handlePasswordZeroPlaintextLogin = useCallback(async () => {
    if (busy || unlocked) return;
    setError(null);
    if (!password.trim()) {
      setError("请输入中枢连接口令");
      return;
    }
    let cleanUrl = "";
    try {
      cleanUrl = resolveCleanBaseUrl(serverUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    setBusy(true);
    setDerivingProof(true);
    try {
      const { pair, challenge } = await loginWithPasswordZeroPlaintext(
        { baseUrl: cleanUrl, fetchImpl },
        {
          password: password.trim(),
          deviceName: deviceName.trim() || initialDevice.deviceName,
          platform: initialDevice.platform,
          setCookie: true,
        },
      );
      if (challenge.cert_fp) setCertFp(challenge.cert_fp);
      completeUnlock(pair, cleanUrl, "password");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDerivingProof(false);
      setBusy(false);
    }
  }, [
    busy,
    unlocked,
    password,
    resolveCleanBaseUrl,
    serverUrl,
    fetchImpl,
    deviceName,
    initialDevice.deviceName,
    initialDevice.platform,
    completeUnlock,
  ]);

  const applyPairingUri = useCallback(
    async (raw: string) => {
      try {
        const parsed = decodePairingURI(raw);
        const primary = parsed.urls[0] ?? "";
        setServerUrl(primary);
        setCandidateUrls(parsed.urls);
        setCertFp(parsed.cert_fp ?? "");
        setPairingInput("");
        setPairingOpen(false);
        setError(null);
        stopCamera();
        await probeServer(primary);
        if (mode === "device" && autoStartDeviceFlow) {
          void beginDeviceApprovalFlow(primary);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [probeServer, stopCamera, mode, autoStartDeviceFlow, beginDeviceApprovalFlow],
  );

  const startCameraScan = useCallback(async () => {
    setError(null);
    const Detector = (
      globalThis as {
        BarcodeDetector?: new (opts: { formats: string[] }) => {
          detect: (src: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setError("当前浏览器不支持摄像头实时扫码，请直接粘贴 yunshu-sync://v2 配对链接。");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setScanning(true);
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
            await applyPairingUri(hit.rawValue);
            return;
          }
        } catch {
          // wait for next frame
        }
        if (streamRef.current) {
          window.setTimeout(() => void tick(), 250);
        }
      };
      window.setTimeout(() => void tick(), 350);
    } catch (err) {
      stopCamera();
      setError(err instanceof Error ? err.message : "无法打开摄像头，请改用粘贴配对链接");
    }
  }, [applyPairingUri, stopCamera]);

  const networkZone = useMemo(() => classifyHubUrlZone(serverUrl), [serverUrl]);
  const zoneLabel = formatNetworkZoneLabel(networkZone);
  const stampArc = formatStampArcDate(effectiveNow);
  const formattedCode = deviceChallenge ? formatUserCode(deviceChallenge.user_code) : "";
  const qrPayload =
    deviceChallenge?.qr_uri ||
    (deviceChallenge
      ? `yunshu-approve://v3?request_id=${encodeURIComponent(deviceChallenge.request_id)}&code=${encodeURIComponent(formattedCode)}`
      : "");

  const handleModeChange = (next: PwaAuthMode) => {
    if (next !== "device") abortDevicePoll();
    setMode(next);
    setError(null);
    if (next === "device" && !deviceChallenge && autoStartDeviceFlow && !unlocked) {
      void beginDeviceApprovalFlow();
    }
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-3", className)} data-testid="pwa-auth-pass-card">
      <FlipCard
        flipped={flipped}
        testId="pwa-auth-flip-card"
        front={
          <ObjectSurface
            material="paper"
            data-testid="pwa-auth-front"
            className="ys-voucher-paper flex flex-col"
          >
            {/* 顶部物理齿孔边线 */}
            <div className="ys-voucher-perf relative z-1" aria-hidden="true" />

            <div className="relative z-1 flex flex-col gap-4 p-5">
              {/* 顶栏：中枢连通状态 + 网络区域徽标 + 翻面核验指纹 */}
              <div className="ys-voucher-rule flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div className="flex min-w-0 items-center gap-2">
                  {health?.ok ? (
                    <CheckCircle2
                      className="size-4 shrink-0 text-positive"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <WifiOff
                      className="size-4 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 truncate text-sm font-semibold text-foreground" data-testid="pwa-auth-hub-name">
                    <bdi>{health?.hub_name || "云枢同步中枢"}</bdi>
                  </span>
                  <Badge
                    variant="outline"
                    className={cn("shrink-0 text-2xs", networkZoneBadgeClass(networkZone))}
                    data-testid="pwa-auth-zone-badge"
                  >
                    {zoneLabel}
                  </Badge>
                </div>

                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-pressed={flipped}
                  data-testid="pwa-auth-flip-btn"
                  onClick={() => setFlipped(true)}
                >
                  <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  核验指纹
                </Button>
              </div>

              {/* 三态准入方式切换：设备批准（默认）/ Passkey / 零明文口令 */}
              <SubNav
                ariaLabel="远程登录方式"
                size="sm"
                stretch
                testId="pwa-auth-mode-tabs"
                value={mode}
                onChange={handleModeChange}
                options={MODE_OPTIONS}
              />

              {/* 模式 A：已信任设备批准（默认首选） */}
              {mode === "device" && (
                <div className="flex flex-col gap-3" data-testid="pwa-auth-panel-device">
                  {deviceStatus === "starting" ? (
                    <div className="ys-verify-code-well flex flex-col gap-2.5 p-4" role="status">
                      <span className="text-xs font-medium text-foreground">正在向中枢申请 6 位核验印码…</span>
                      <div className="ys-pass-shimmer" aria-hidden="true" />
                    </div>
                  ) : deviceChallenge ? (
                    <div className="ys-verify-code-well flex flex-col gap-3 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="ys-voucher-muted text-2xs font-medium">
                            请在已信任的电脑或手机端核对此 6 位印码
                          </span>
                          <p
                            data-testid="pwa-auth-user-code"
                            className="ys-verify-code-display text-3xl font-semibold tracking-widest text-foreground"
                          >
                            {formattedCode}
                          </p>
                          <span className="ys-voucher-muted num inline-flex items-center gap-1 text-2xs" data-testid="pwa-auth-countdown">
                            <Clock className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            {unlocked
                              ? "已授信放行"
                              : deviceExpired
                                ? "印码已过期"
                                : `有效期剩余 ${formatCountdown(remainingSeconds)}`}
                          </span>
                        </div>
                        <MinimalQrSvg uri={qrPayload} />
                      </div>

                      <div className="ys-voucher-countdown-track" aria-hidden="true">
                        <div
                          className="ys-voucher-countdown-fill"
                          data-urgent={remainingSeconds > 0 && remainingSeconds <= 30 ? "true" : undefined}
                          data-expired={deviceExpired ? "true" : undefined}
                          style={{ "--countdown-ratio": countdownRatio.toFixed(3) } as CSSProperties}
                        />
                      </div>

                      {(deviceExpired || deviceStatus === "rejected") && !unlocked && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="pwa-auth-device-retry-btn"
                          onClick={() => void beginDeviceApprovalFlow()}
                        >
                          <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                          重新生成印码
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="ys-verify-code-well flex flex-col items-start gap-2.5 p-4">
                      <p className="text-xs text-muted-foreground">
                        免输主密码：向已登录的电脑端或手机端发出一次性授权笺。
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        data-testid="pwa-auth-device-start-btn"
                        disabled={unlocked}
                        onClick={() => void beginDeviceApprovalFlow()}
                      >
                        <Smartphone className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        生成 6 位核验印码
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* 模式 B：Passkey / WebAuthn 复登 */}
              {mode === "passkey" && (
                <div className="flex flex-col gap-3" data-testid="pwa-auth-panel-passkey">
                  {!passkeyAvailable ? (
                    <Notice
                      tone="warning"
                      title="当前浏览器或访问地址暂不支持 Passkey"
                      points={["需 HTTPS 或 localhost 安全上下文", "可切换「设备批准」免密登录"]}
                      testId="pwa-auth-passkey-unsupported"
                    />
                  ) : (
                    <div className="ys-verify-code-well flex flex-col gap-3 p-4">
                      <p className="text-xs text-muted-foreground">
                        使用本机已绑定的 Face ID、Touch ID 或安全密钥一步解锁账本，全程零密码传输。
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || unlocked}
                        aria-busy={busy || undefined}
                        data-testid="pwa-auth-passkey-btn"
                        onClick={() => void handlePasskeyLogin()}
                        className="w-full"
                      >
                        <Fingerprint className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        {busy ? "等待生物识别验证…" : "使用 Passkey 解锁"}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* 模式 C：零明文挑战-响应口令 */}
              {mode === "password" && (
                <div className="flex flex-col gap-3" data-testid="pwa-auth-panel-password">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="pwa-hub-password" className="text-xs font-medium text-foreground">
                      中枢连接口令
                    </label>
                    <Input
                      id="pwa-hub-password"
                      data-testid="pwa-auth-password-input"
                      type="password"
                      autoComplete="current-password"
                      disabled={busy || unlocked}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handlePasswordZeroPlaintextLogin();
                        }
                      }}
                      placeholder="仅在浏览器本地 Argon2id 派生，绝不上传明文"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="pwa-device-name" className="text-xs font-medium text-muted-foreground">
                      本设备名称
                    </label>
                    <Input
                      id="pwa-device-name"
                      data-testid="pwa-auth-device-name-input"
                      disabled={busy || unlocked}
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                    />
                  </div>

                  {derivingProof && (
                    <div
                      className="ys-verify-code-well flex flex-col gap-2 p-3"
                      role="status"
                      data-testid="pwa-auth-argon2-progress"
                    >
                      <span className="text-xs font-medium text-foreground">
                        正在本地 Argon2id Worker 派生零明文挑战证明…
                      </span>
                      <div className="ys-pass-shimmer" aria-hidden="true" />
                    </div>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    disabled={busy || unlocked}
                    aria-busy={busy || undefined}
                    data-testid="pwa-auth-password-submit-btn"
                    onClick={() => void handlePasswordZeroPlaintextLogin()}
                    className="w-full"
                  >
                    <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    {busy ? "本地派生并校验中…" : "零明文验证并解锁"}
                  </Button>
                </div>
              )}

              {error && (
                <Notice tone="negative" role="alert" title={error} testId="pwa-auth-error" />
              )}

              {/* 底部辅助：切换中枢地址或粘贴/扫描 yunshu-sync://v2 配对码 */}
              <div className="ys-voucher-rule flex flex-col gap-2.5 border-t pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="ys-voucher-muted min-w-0 truncate font-mono text-2xs">
                    <bdi>{serverUrl || "当前同源中枢"}</bdi>
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-testid="pwa-auth-pairing-toggle-btn"
                    aria-expanded={pairingOpen}
                    onClick={() => {
                      if (pairingOpen) stopCamera();
                      setPairingOpen((prev) => !prev);
                    }}
                  >
                    <QrCode className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {pairingOpen ? "收起配对" : "配对码 / 地址"}
                  </Button>
                </div>

                {pairingOpen && (
                  <div className="flex flex-col gap-2.5" data-testid="pwa-auth-pairing-helper">
                    <div className="flex items-center gap-1.5">
                      <Input
                        id="pwa-hub-url"
                        data-testid="pwa-auth-server-url-input"
                        type="url"
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                        onBlur={() => void probeServer(serverUrl)}
                        placeholder="https://192.168.1.10:8787"
                        className="h-8 text-xs"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={probing}
                        onClick={() => void probeServer(serverUrl)}
                      >
                        探测
                      </Button>
                    </div>

                    {scanning ? (
                      <div className="relative overflow-hidden rounded-md border border-border bg-muted">
                        <video ref={videoRef} playsInline muted className="aspect-video w-full object-cover" />
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          onClick={stopCamera}
                          className="absolute right-2 bottom-2"
                        >
                          停止扫码
                        </Button>
                      </div>
                    ) : null}

                    <div className="flex items-center gap-1.5">
                      <Input
                        id="pwa-pairing-uri"
                        data-testid="pwa-auth-pairing-uri-input"
                        value={pairingInput}
                        onChange={(e) => setPairingInput(e.target.value)}
                        placeholder="粘贴 yunshu-sync://v2?data=..."
                        className="h-8 text-xs"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={!pairingInput.trim()}
                        data-testid="pwa-auth-pairing-apply-btn"
                        onClick={() => void applyPairingUri(pairingInput)}
                      >
                        <Link2 className="size-3" strokeWidth={1.75} aria-hidden="true" />
                        填入
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        aria-label="摄像头扫码"
                        onClick={() => void startCameraScan()}
                      >
                        <Camera className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 授权通过瞬间落下朱砂印：「已授信」 */}
            {unlocked && (
              <span className="ys-voucher-stamp-slot" data-testid="pwa-auth-stamp">
                <Stamp label="已授信" arc={stampArc} size={64} animate={justStamped} />
              </span>
            )}
          </ObjectSurface>
        }
        back={
          <ObjectSurface
            material="porcelain"
            data-testid="pwa-auth-back"
            className="flex flex-col gap-3.5 p-5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <ShieldCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                中枢身份与加密核验
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="pwa-auth-flip-front-btn"
                onClick={() => setFlipped(false)}
              >
                <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                返回正面
              </Button>
            </div>

            <dl className="grid gap-2.5 text-xs">
              <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                <dt className="shrink-0 text-muted-foreground">中枢标识 (hub_id)</dt>
                <dd className="min-w-0 truncate font-mono font-medium text-foreground" data-testid="pwa-auth-back-hub-id">
                  <bdi>{health?.hub_id || "未探测"}</bdi>
                </dd>
              </div>
              <div className="flex flex-col gap-1 border-b border-border/60 pb-2">
                <dt className="text-muted-foreground">TLS SHA-256 证书指纹</dt>
                <dd
                  className="break-all font-mono text-2xs text-foreground"
                  data-testid="pwa-auth-back-cert-fp"
                >
                  <bdi>{certFp || health?.cert_fp || "由系统受信任证书链或本机回环校验"}</bdi>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                <dt className="shrink-0 text-muted-foreground">协议与版本</dt>
                <dd className="num font-mono text-foreground" data-testid="pwa-auth-back-protocol">
                  Remote Auth v3 · {health?.version || "3.0"}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                <dt className="shrink-0 text-muted-foreground">当前来源网段</dt>
                <dd className="font-medium text-foreground">{zoneLabel}</dd>
              </div>
            </dl>

            <Notice
              tone="positive"
              title="零明文口令保证"
              points={["Argon2id 本地派生", "单次 Nonce 防重放", "会话令牌仅驻留内存"]}
              testId="pwa-auth-zero-plaintext-note"
            />
          </ObjectSurface>
        }
      />
    </div>
  );
}

/**
 * 鉴权 Web/PWA 连接与「准入通行牌」解锁弹窗：
 * 仅在非原生 HTTP RPC 模式下收到服务端 401 时出现，支持设备批准（默认）、Passkey 与零明文口令三态准入。
 */
export function PwaAuthGate() {
  const { refresh } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [sessionOrigin, setSessionOrigin] = useState(() =>
    getRpcBaseUrl() || (typeof window !== "undefined" ? window.location.origin : ""),
  );

  useEffect(() => {
    if (!isHttpRpcRuntime()) return;
    const onAuthRequired = () => {
      setSessionOrigin(getRpcBaseUrl() || window.location.origin);
      setOpen(true);
    };
    window.addEventListener(EVENT_PWA_AUTH_REQUIRED, onAuthRequired);
    return () => window.removeEventListener(EVENT_PWA_AUTH_REQUIRED, onAuthRequired);
  }, []);

  const handleUnlocked = useCallback(
    (detail: PwaAuthSuccessDetail) => {
      if (detail.candidateUrls && detail.candidateUrls.length > 0) {
        setRpcCandidateUrls(detail.candidateUrls);
      }
      if (
        detail.baseUrl &&
        typeof window !== "undefined" &&
        detail.baseUrl !== window.location.origin
      ) {
        setRpcBaseUrl(detail.baseUrl);
      }
      if (detail.pair.access_token) {
        setRpcAccessToken(detail.pair.access_token);
      }
      setOpen(false);
      window.dispatchEvent(new CustomEvent(EVENT_PWA_AUTH_READY));
      refresh();
    },
    [refresh],
  );

  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent data-testid="pwa-auth-gate" size="md">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">准入通行牌 · 连接云枢</DialogTitle>
          <DialogDescription className="text-xs">
            用已信任设备核对 6 位印码放行，或以 Passkey、本地口令解锁账本。
          </DialogDescription>
        </DialogHeader>
        <PwaAuthPassCard
          initialServerUrl={sessionOrigin}
          onUnlocked={handleUnlocked}
        />
      </DialogContent>
    </Dialog>
  );
}
