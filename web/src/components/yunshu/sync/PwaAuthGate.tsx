import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  KeyRound,
  Lock,
  QrCode,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  EVENT_PWA_AUTH_READY,
  EVENT_PWA_AUTH_REQUIRED,
  getRpcBaseUrl,
  isHttpRpcRuntime,
  setRpcAccessToken,
  setRpcBaseUrl,
} from "@/lib/go-rpc";
import { decodePairingURI, validateHubUrl } from "@/lib/pairing-uri";
import { useWorkspace } from "@/lib/go";
import { cn } from "@/lib/utils";
import type { HubCandidate } from "@/lib/hub-candidates";

interface HealthzInfo {
  ok: boolean;
  hub_id?: string;
  hub_name?: string;
  web_enabled?: boolean;
  cert_fp?: string;
  version?: string;
}

export function resolvePairingSource(
  currentOrigin: string,
  urls: string[],
): { source: string | null; candidates: string[] } {
  try {
    const current = new URL(currentOrigin).origin;
    const candidates = urls.filter((url) => new URL(url).origin !== current);
    const source = urls.find((url) => new URL(url).origin === current) ?? null;
    return { source, candidates };
  } catch {
    return { source: null, candidates: urls };
  }
}

function defaultMobileDeviceName(): string {
  if (typeof navigator === "undefined") return "移动浏览器 · 云枢";
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return "iPhone · 云枢 PWA";
  if (/iPad/i.test(ua)) return "iPad · 云枢 PWA";
  if (/Android/i.test(ua)) return "Android · 云枢 PWA";
  return "浏览器 · 云枢 Web";
}

function detectBrowserPlatform(): string {
  if (typeof navigator === "undefined") return "web";
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios-pwa";
  if (/Android/i.test(ua)) return "android-pwa";
  return "web";
}

/**
 * 鉴权 Web/PWA 连接与密码解锁弹窗：
 * 仅在非原生 HTTP RPC 模式下收到服务端 401（或用户手动触发配对）时出现，
 * 支持「输入连接密码」与「扫码 / 粘贴 yunshu-sync://v2 配对码」两种零注册接入方式。
 */
export function PwaAuthGate() {
  const { refresh } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"password" | "scan">("password");
  const [serverUrl, setServerUrl] = useState(
    () =>
      getRpcBaseUrl() ||
      (typeof window !== "undefined" ? window.location.origin : ""),
  );
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState(defaultMobileDeviceName);
  const [pairingInput, setPairingInput] = useState("");
  const [health, setHealth] = useState<HealthzInfo | null>(null);
  const [certFp, setCertFp] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [candidateUrls, setCandidateUrls] = useState<HubCandidate[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = useCallback(() => {
    setScanning(false);
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  }, []);

  const probeServer = useCallback(async (urlToCheck: string) => {
    try {
      const clean = urlToCheck.trim() ? validateHubUrl(urlToCheck) : "";
      const res = await fetch(`${clean}/v1/healthz`, { method: "GET" });
      if (!res.ok) {
        setHealth(null);
        return;
      }
      const data = (await res.json()) as HealthzInfo;
      setHealth(data);
      if (data.cert_fp) setCertFp(data.cert_fp);
    } catch {
      setHealth(null);
    }
  }, []);

  useEffect(() => {
    if (!isHttpRpcRuntime()) return;
    const onAuthRequired = () => {
      setOpen(true);
      setError(null);
      const base = getRpcBaseUrl() || window.location.origin;
      setServerUrl(base);
      void probeServer(base);
    };
    window.addEventListener(EVENT_PWA_AUTH_REQUIRED, onAuthRequired);
    return () => {
      window.removeEventListener(EVENT_PWA_AUTH_REQUIRED, onAuthRequired);
      stopCamera();
    };
  }, [probeServer, stopCamera]);

  useEffect(() => {
    if (!open) stopCamera();
  }, [open, stopCamera]);

  const applyPairingUri = useCallback(
    async (raw: string) => {
      try {
        const parsed = decodePairingURI(raw);
        const candidates = parsed.urls.map((url) => ({
          url,
          kind: url.includes("ts.net") ? "tailscale" : "lan",
        }));
        setCandidateUrls(candidates);
        const current =
          typeof window !== "undefined" ? window.location.origin : "";
        const primary = resolvePairingSource(current, parsed.urls).source ?? "";
        if (!primary) {
          setServerUrl("");
          setTab("password");
          setError(
            "配对地址与当前 PWA 来源不同。请在候选地址打开此页面。不同地址是不同的 PWA，会话和离线暂存不共享。",
          );
          stopCamera();
          return;
        }
        setServerUrl(primary);
        setCertFp(parsed.cert_fp ?? "");
        setTab("password");
        setError(null);
        stopCamera();
        await probeServer(primary);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [probeServer, stopCamera],
  );

  const startCameraScan = useCallback(async () => {
    setError(null);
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
      setError(
        "当前浏览器不支持网页实时扫码，请直接粘贴配对码或切换到「连接 + 密码」手动输入。",
      );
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
          const hit = codes.find((c) =>
            c.rawValue?.startsWith("yunshu-sync://"),
          );
          if (hit?.rawValue) {
            await applyPairingUri(hit.rawValue);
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
      setError(
        err instanceof Error
          ? err.message
          : "无法打开摄像头，请检查权限或改为粘贴配对码",
      );
    }
  }, [applyPairingUri, stopCamera]);

  const handlePair = useCallback(async () => {
    setError(null);
    if (!password.trim()) {
      setError("请输入连接密码");
      return;
    }
    let cleanUrl = "";
    try {
      cleanUrl = serverUrl.trim() ? validateHubUrl(serverUrl) : "";
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`${cleanUrl}/v1/vault/pair`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Yunshu-CSRF": "1",
        },
        body: JSON.stringify({
          password: password.trim(),
          device_name: deviceName.trim() || defaultMobileDeviceName(),
          platform: detectBrowserPlatform(),
          set_cookie: true,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error || `验证失败 (HTTP ${res.status})`);
      }
      if (
        cleanUrl &&
        typeof window !== "undefined" &&
        cleanUrl !== window.location.origin
      ) {
        setRpcBaseUrl(cleanUrl);
      }
      if (payload.access_token) {
        setRpcAccessToken(payload.access_token);
      }
      setPassword("");
      setOpen(false);
      window.dispatchEvent(new CustomEvent(EVENT_PWA_AUTH_READY));
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [password, serverUrl, deviceName, refresh]);

  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent data-testid="pwa-auth-gate" size="md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Lock className="size-4 text-primary" aria-hidden="true" />
            连接到云枢同步服务
          </DialogTitle>
          <DialogDescription className="text-xs">
            输入电脑端或自托管服务的连接密码完成解锁，令牌仅驻留内存与 HttpOnly
            安全会话。
          </DialogDescription>
        </DialogHeader>

        <div
          className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
          role="tablist"
          aria-label="配对方式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "password"}
            onClick={() => {
              stopCamera();
              setTab("password");
            }}
            className={cn(
              "flex min-h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors",
              tab === "password"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground",
            )}
          >
            <KeyRound className="size-3.5" aria-hidden="true" />
            连接 + 密码
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "scan"}
            onClick={() => setTab("scan")}
            className={cn(
              "flex min-h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors",
              tab === "scan"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground",
            )}
          >
            <QrCode className="size-3.5" aria-hidden="true" />
            扫码 / 配对码
          </button>
        </div>

        {tab === "password" ? (
          <div className="flex flex-col gap-3">
            {health?.ok && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-positive/25 bg-positive-bg px-3 py-2 text-xs text-positive">
                <span className="flex min-w-0 items-center gap-1.5">
                  <CheckCircle2
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium">
                    {health.hub_name || "云枢同步服务"}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[11px]">已连通</span>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="pwa-hub-url"
                className="text-xs font-medium text-muted-foreground"
              >
                服务连接地址
              </label>
              <Input
                id="pwa-hub-url"
                type="url"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                onBlur={() => void probeServer(serverUrl)}
                placeholder="https://192.168.1.10:8787"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="pwa-hub-password"
                className="text-xs font-medium text-muted-foreground"
              >
                连接密码
              </label>
              <Input
                id="pwa-hub-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handlePair();
                  }
                }}
                placeholder="输入电脑端或无头服务设置的口令"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="pwa-device-name"
                className="text-xs font-medium text-muted-foreground"
              >
                本设备名称（便于后续设备管理与踢出）
              </label>
              <Input
                id="pwa-device-name"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
              />
            </div>

            {certFp && (
              <p className="flex items-center gap-1.5 truncate rounded-lg bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                <ShieldCheck
                  className="size-3.5 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <span className="truncate">TLS 指纹：{certFp}</span>
              </p>
            )}

            {error && (
              <p
                role="alert"
                className="rounded-lg border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {error}
              </p>
            )}

            {candidateUrls.length > 0 && !serverUrl && (
              <div className="flex flex-col gap-1 rounded-lg border border-border p-3 text-xs">
                <strong>在此地址打开</strong>
                {candidateUrls.map((candidate) => (
                  <a
                    className="text-primary underline"
                    href={candidate.url}
                    key={candidate.url}
                  >
                    {candidate.url}
                  </a>
                ))}
                <span>不同地址是不同的 PWA，会话和离线暂存不共享。</span>
              </div>
            )}

            <Button
              type="button"
              disabled={busy}
              onClick={() => void handlePair()}
              className="min-h-11 w-full"
            >
              {busy ? "验证并连接中…" : "连接并解锁账本"}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {scanning ? (
              <div className="relative overflow-hidden rounded-xl border border-border bg-muted">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="aspect-square w-full object-cover"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={stopCamera}
                  className="absolute right-3 bottom-3"
                >
                  停止摄像头
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() => void startCameraScan()}
                className="min-h-11 w-full"
              >
                <Camera className="size-4" aria-hidden="true" />
                打开手机摄像头扫描二维码
              </Button>
            )}

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="pwa-pairing-uri"
                className="text-xs font-medium text-muted-foreground"
              >
                或直接粘贴配对链接（yunshu-sync://v2?data=...）
              </label>
              <Input
                id="pwa-pairing-uri"
                value={pairingInput}
                onChange={(e) => setPairingInput(e.target.value)}
                placeholder="yunshu-sync://v2?data=..."
              />
            </div>

            {error && (
              <p
                role="alert"
                className="rounded-lg border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {error}
              </p>
            )}

            <Button
              type="button"
              disabled={!pairingInput.trim()}
              onClick={() => void applyPairingUri(pairingInput)}
              className="min-h-11 w-full"
            >
              解析配对码并填入连接
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
