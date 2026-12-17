import "@/styles/remote-v3.css";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  Check,
  Clock,
  Fingerprint,
  Globe,
  Laptop,
  RotateCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Notice } from "@/components/yunshu/kit";
import type { StampLabel } from "@/components/yunshu/motion/MotionPrimitives";
import { FlipCard, ObjectSurface, Stamp } from "@/components/yunshu/objects";
import { cn } from "@/lib/utils";

export type DeviceLoginNetworkZone = "loopback" | "lan" | "tailscale" | "public";

export type DeviceLoginDecision = "approve" | "reject";

export type DeviceApprovalStampText = "已放行" | "已拒绝";

export interface DeviceLoginRequestItem {
  requestId: string;
  deviceName: string;
  platform: string;
  networkZone: DeviceLoginNetworkZone;
  requestedScope: string;
  /** 新设备展示的 6 位核验印码（例如 "482-917" 或 "482917"） */
  userCode: string;
  clientIp: string;
  userAgent: string;
  createdAt?: string;
  expiresAt: string;
  /** 服务端策略要求 Passkey 步进验证时为 true */
  requirePasskey?: boolean;
}

export interface DeviceLoginApprovePayload {
  requestId: string;
  decision: DeviceLoginDecision;
  confirmedCode?: string;
  passkeyAssertion?: unknown;
}

export interface TrustedDeviceApproveVoucherProps {
  request: DeviceLoginRequestItem;
  requirePasskey?: boolean;
  onRequestPasskeyStepUp?: (request: DeviceLoginRequestItem) => Promise<unknown>;
  onDecide: (payload: DeviceLoginApprovePayload) => Promise<void>;
  /** 可选初始完成态（用于测试或状态恢复） */
  initialOutcome?: DeviceLoginDecision | null;
  /** 可选初始翻面状态（默认 false） */
  initialFlipped?: boolean;
  /** 参考当前时间（用于确定性倒计时单测） */
  now?: Date;
  onClose?: () => void;
  className?: string;
}

export interface TrustedDeviceApproveSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  request: DeviceLoginRequestItem | null;
  requirePasskey?: boolean;
  onRequestPasskeyStepUp?: (request: DeviceLoginRequestItem) => Promise<unknown>;
  onDecide: (payload: DeviceLoginApprovePayload) => Promise<void>;
  initialOutcome?: DeviceLoginDecision | null;
  now?: Date;
  testId?: string;
}

const DEFAULT_TTL_SECONDS = 120;

export function sanitizeUntrustedText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

export function normalizeUserCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 6);
}

export function formatUserCode(raw: string): string {
  const digits = normalizeUserCode(raw);
  if (digits.length <= 3) return digits;
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

export function isUserCodeMatch(input: string, expected: string): boolean {
  const left = normalizeUserCode(input);
  const right = normalizeUserCode(expected);
  return left.length === 6 && right.length === 6 && left === right;
}

export function devicePlatformMeta(platform: string): { label: string; icon: LucideIcon } {
  const key = platform.trim().toLowerCase();
  if (key === "ios" || key === "ios-pwa") return { label: key === "ios" ? "iOS" : "iOS PWA", icon: Smartphone };
  if (key === "android" || key === "android-pwa") {
    return { label: key === "android" ? "Android" : "Android PWA", icon: Smartphone };
  }
  if (key === "cli" || key === "terminal") return { label: "CLI 终端", icon: Terminal };
  if (key === "darwin" || key === "macos") return { label: "macOS", icon: Laptop };
  if (key === "windows") return { label: "Windows", icon: Laptop };
  if (key === "linux") return { label: "Linux", icon: Terminal };
  if (key === "web" || key === "browser" || key === "pwa") return { label: "Web 浏览器", icon: Globe };
  return { label: sanitizeUntrustedText(platform) || "未知终端", icon: Laptop };
}

export function networkZoneDisplay(zone: DeviceLoginNetworkZone): {
  label: string;
  className: string;
} {
  switch (zone) {
    case "loopback":
      return { label: "本机", className: "border-positive/35 bg-positive-bg text-positive" };
    case "lan":
      return { label: "局域网", className: "border-positive/35 bg-positive-bg text-positive" };
    case "tailscale":
      return { label: "Tailscale", className: "border-info/35 bg-info-bg text-info-text" };
    case "public":
      return { label: "公网", className: "border-warning/40 bg-warning-bg text-warning" };
  }
}

export function computeRemainingSeconds(expiresAt: string, now: Date = new Date()): number {
  const target = new Date(expiresAt);
  if (!Number.isFinite(target.getTime())) return 0;
  return Math.max(0, Math.ceil((target.getTime() - now.getTime()) / 1000));
}

export function formatRemainingCountdown(seconds: number): string {
  if (seconds <= 0) return "已过期";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs} 秒`;
  return `${mins} 分 ${String(secs).padStart(2, "0")} 秒`;
}

function formatStampArcDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

export function approvalStampLabel(outcome: DeviceLoginDecision | null): DeviceApprovalStampText | null {
  if (outcome === "approve") return "已放行";
  if (outcome === "reject") return "已拒绝";
  return null;
}

/**
 * 纸质设备授权笺本体（UI-SYSTEM-V3 §4）：
 * - ObjectSurface material="paper" + 顶部物理齿孔边线 + FlipCard 翻面核验来源 + 朱砂 Stamp「已放行 / 已拒绝」。
 * - 正面要求输入新设备屏幕上的 6 位印码进行反钓鱼核验后方可落印放行；拒绝无需输码。
 */
export function TrustedDeviceApproveVoucher({
  request,
  requirePasskey = false,
  onRequestPasskeyStepUp,
  onDecide,
  initialOutcome = null,
  initialFlipped = false,
  now,
  onClose,
  className,
}: TrustedDeviceApproveVoucherProps) {
  const [flipped, setFlipped] = useState(initialFlipped);
  const [codeInput, setCodeInput] = useState("");
  const [busyAction, setBusyAction] = useState<DeviceLoginDecision | null>(null);
  const [outcome, setOutcome] = useState<DeviceLoginDecision | null>(initialOutcome);
  const [justDecided, setJustDecided] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tickNow, setTickNow] = useState<Date>(() => now ?? new Date());

  useEffect(() => {
    setFlipped(initialFlipped);
    setCodeInput("");
    setBusyAction(null);
    setOutcome(initialOutcome);
    setJustDecided(false);
    setError(null);
    setTickNow(now ?? new Date());
  }, [request.requestId, initialOutcome, initialFlipped, now]);

  useEffect(() => {
    if (now || outcome !== null) return;
    const timer = window.setInterval(() => {
      setTickNow(new Date());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [now, outcome]);

  const effectiveNow = now ?? tickNow;
  const remainingSeconds = useMemo(
    () => computeRemainingSeconds(request.expiresAt, effectiveNow),
    [request.expiresAt, effectiveNow],
  );
  const totalSeconds = useMemo(() => {
    if (!request.createdAt) return DEFAULT_TTL_SECONDS;
    const start = new Date(request.createdAt).getTime();
    const end = new Date(request.expiresAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return DEFAULT_TTL_SECONDS;
    return Math.max(1, Math.round((end - start) / 1000));
  }, [request.createdAt, request.expiresAt]);

  const countdownRatio = Math.max(0, Math.min(1, remainingSeconds / totalSeconds));
  const expired = remainingSeconds <= 0 && outcome === null;
  const normalizedInput = normalizeUserCode(codeInput);
  const codeMatched = isUserCodeMatch(codeInput, request.userCode);
  const codeMismatch = normalizedInput.length === 6 && !codeMatched;
  const needsPasskey = Boolean(requirePasskey || request.requirePasskey);
  const stampText = approvalStampLabel(outcome);
  const stampArc = formatStampArcDate(effectiveNow);

  const platformMeta = devicePlatformMeta(request.platform);
  const PlatformIcon = platformMeta.icon;
  const zoneMeta = networkZoneDisplay(request.networkZone);
  const cleanDeviceName = sanitizeUntrustedText(request.deviceName || "未命名设备");
  const cleanScope = sanitizeUntrustedText(request.requestedScope || "标准账本会话");
  const cleanIp = sanitizeUntrustedText(request.clientIp || "未知");
  const cleanUa = sanitizeUntrustedText(request.userAgent || "未知");
  const cleanReqId = sanitizeUntrustedText(request.requestId);

  const canApprove = outcome === null && !expired && codeMatched && busyAction === null;
  const canReject = outcome === null && busyAction === null;

  const submitDecision = async (decision: DeviceLoginDecision) => {
    if (outcome !== null || busyAction !== null) return;
    if (decision === "approve") {
      if (expired) {
        setError("本次授权请求已过期，请在新设备重新发起。");
        return;
      }
      if (!codeMatched) {
        setError("6 位核验印码不匹配，请核对新设备屏幕后再放行。");
        return;
      }
    }

    setBusyAction(decision);
    setError(null);
    try {
      let passkeyAssertion: unknown;
      if (decision === "approve" && needsPasskey) {
        if (!onRequestPasskeyStepUp) {
          throw new Error("当前设备尚未就绪 Passkey 步进验证。");
        }
        passkeyAssertion = await onRequestPasskeyStepUp(request);
      }
      await onDecide({
        requestId: request.requestId,
        decision,
        confirmedCode: decision === "approve" ? formatUserCode(codeInput) : undefined,
        passkeyAssertion,
      });
      setOutcome(decision);
      setJustDecided(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-3", className)} data-testid="device-approve-voucher">
      {request.networkZone === "public" && outcome === null && (
        <Notice
          tone="warning"
          title="来自公网的登录请求，请当面核对 6 位印码"
          testId="device-approve-public-notice"
        />
      )}

      {expired && (
        <Notice
          tone="warning"
          title="授权请求已过期，请在新设备重新生成印码"
          testId="device-approve-expired-notice"
        />
      )}

      <FlipCard
        flipped={flipped}
        testId="device-approve-flip-card"
        front={
          <ObjectSurface
            material="paper"
            data-testid="device-approve-front"
            className="ys-voucher-paper flex flex-col"
          >
            {/* 顶部物理齿孔边线 */}
            <div className="ys-voucher-perf relative z-1" aria-hidden="true" />

            <div className="relative z-1 flex flex-col gap-4 p-5">
              {/* 抬头：凭证类型 + 翻面开关 */}
              <div className="flex items-center justify-between gap-2">
                <span className="ys-voucher-muted text-2xs font-medium tracking-widest">
                  设备登录授权笺
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-pressed={flipped}
                  data-testid="device-approve-flip-btn"
                  onClick={() => setFlipped(true)}
                >
                  <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  核验来源
                </Button>
              </div>

              {/* 申请设备信息 */}
              <div className="ys-voucher-rule flex flex-col gap-2 border-b pb-3.5">
                <div className="flex min-w-0 items-center gap-2">
                  <PlatformIcon className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                  <p className="min-w-0 truncate text-base font-semibold tracking-tight text-foreground">
                    <bdi>{cleanDeviceName}</bdi>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="text-2xs" data-testid="device-approve-platform-badge">
                    <bdi>{platformMeta.label}</bdi>
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn("text-2xs", zoneMeta.className)}
                    data-testid="device-approve-zone-badge"
                  >
                    {zoneMeta.label}
                  </Badge>
                  <Badge variant="secondary" className="text-2xs" data-testid="device-approve-scope-badge">
                    <bdi>{cleanScope}</bdi>
                  </Badge>
                </div>
              </div>

              {/* 反钓鱼 6 位核验印码输入区 */}
              <div className="ys-verify-code-well flex flex-col gap-2 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="ys-device-approve-code"
                    className="text-xs font-medium text-foreground"
                  >
                    输入新设备屏幕上的 6 位印码
                  </label>
                  <span className="ys-voucher-muted num inline-flex items-center gap-1 text-2xs">
                    <Clock className="size-3" strokeWidth={1.75} aria-hidden="true" />
                    {outcome ? "已处理" : formatRemainingCountdown(remainingSeconds)}
                  </span>
                </div>

                <Input
                  id="ys-device-approve-code"
                  data-testid="device-approve-code-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  placeholder="000-000"
                  aria-invalid={codeMismatch || undefined}
                  disabled={outcome !== null || expired || busyAction !== null}
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(formatUserCode(e.target.value));
                    if (error) setError(null);
                  }}
                  className="ys-verify-code-input h-11 text-xl font-semibold"
                />

                <div className="flex min-h-4 items-center justify-between gap-2 text-2xs">
                  {codeMatched ? (
                    <span
                      className="inline-flex items-center gap-1 font-medium text-positive"
                      data-testid="device-approve-code-matched"
                    >
                      <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      印码一致，可落印放行
                    </span>
                  ) : codeMismatch ? (
                    <span
                      role="alert"
                      className="font-medium text-negative"
                      data-testid="device-approve-code-mismatch"
                    >
                      印码不匹配，请重新核对
                    </span>
                  ) : (
                    <span className="ys-voucher-muted">
                      防钓鱼核验 · 未核对印码前禁止放行
                    </span>
                  )}
                </div>

                <div className="ys-voucher-countdown-track" aria-hidden="true">
                  <div
                    className="ys-voucher-countdown-fill"
                    data-urgent={remainingSeconds > 0 && remainingSeconds <= 30 ? "true" : undefined}
                    data-expired={expired ? "true" : undefined}
                    style={{ "--countdown-ratio": countdownRatio.toFixed(3) } as CSSProperties}
                  />
                </div>
              </div>

              {error && (
                <Notice tone="negative" role="alert" title={error} testId="device-approve-error" />
              )}

              {/* 底部决策动作：拒绝 / 落印放行 */}
              {outcome === null ? (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={!canReject}
                    aria-busy={busyAction === "reject" || undefined}
                    data-testid="device-approve-reject-btn"
                    onClick={() => void submitDecision("reject")}
                  >
                    <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    拒绝
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canApprove}
                    aria-busy={busyAction === "approve" || undefined}
                    data-testid="device-approve-confirm-btn"
                    onClick={() => void submitDecision("approve")}
                  >
                    {needsPasskey ? (
                      <Fingerprint className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    )}
                    {needsPasskey ? "验证并放行" : "落印放行"}
                  </Button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-xs font-medium text-muted-foreground" role="status">
                    {outcome === "approve" ? "已签发新设备会话" : "已拒绝本次登录请求"}
                  </span>
                  {onClose && (
                    <Button type="button" size="sm" variant="outline" onClick={onClose}>
                      关闭
                    </Button>
                  )}
                </div>
              )}
            </div>

            {/* 完成后落下朱砂印：「已放行」或「已拒绝」 */}
            {stampText && (
              <span className="ys-voucher-stamp-slot" data-testid="device-approve-stamp">
                <Stamp
                  label={stampText as unknown as StampLabel}
                  arc={stampArc}
                  size={64}
                  animate={justDecided}
                />
              </span>
            )}
          </ObjectSurface>
        }
        back={
          <ObjectSurface
            material="porcelain"
            data-testid="device-approve-back"
            className="flex flex-col gap-3.5 p-5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <ShieldCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                来源与安全核验
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="device-approve-flip-front-btn"
                onClick={() => setFlipped(false)}
              >
                <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                返回正面
              </Button>
            </div>

            <dl className="grid gap-2.5 text-xs">
              <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                <dt className="shrink-0 text-muted-foreground">来源 IP</dt>
                <dd className="num min-w-0 truncate font-mono font-medium text-foreground">
                  <bdi>{cleanIp}</bdi>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                <dt className="shrink-0 text-muted-foreground">网络区域</dt>
                <dd className="font-medium text-foreground">{zoneMeta.label}</dd>
              </div>
              <div className="flex flex-col gap-1 border-b border-border/60 pb-2">
                <dt className="text-muted-foreground">客户端标识（User-Agent）</dt>
                <dd className="break-all font-mono text-2xs text-foreground">
                  <bdi>{cleanUa}</bdi>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
                <dt className="shrink-0 text-muted-foreground">请求编号</dt>
                <dd className="min-w-0 truncate font-mono text-2xs text-foreground">
                  <bdi>{cleanReqId}</bdi>
                </dd>
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-muted-foreground">剩余有效期</dt>
                  <dd
                    className={cn(
                      "num font-medium",
                      expired ? "text-negative" : "text-foreground",
                    )}
                    data-testid="device-approve-back-countdown"
                  >
                    {outcome ? "已处理" : formatRemainingCountdown(remainingSeconds)}
                  </dd>
                </div>
                <div className="ys-voucher-countdown-track" aria-hidden="true">
                  <div
                    className="ys-voucher-countdown-fill"
                    data-urgent={remainingSeconds > 0 && remainingSeconds <= 30 ? "true" : undefined}
                    data-expired={expired ? "true" : undefined}
                    style={{ "--countdown-ratio": countdownRatio.toFixed(3) } as CSSProperties}
                  />
                </div>
              </div>
            </dl>
          </ObjectSurface>
        }
      />
    </div>
  );
}

/**
 * 已信任设备端弹出的「纸质授权笺」侧边浮层（响应 SSE `device_login_requested`）。
 */
export function TrustedDeviceApproveSheet({
  open,
  onOpenChange,
  request,
  requirePasskey = false,
  onRequestPasskeyStepUp,
  onDecide,
  initialOutcome = null,
  now,
  testId = "trusted-device-approve-sheet",
}: TrustedDeviceApproveSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        size="md"
        data-testid={testId}
        className="overflow-y-auto"
      >
        <SheetHeader className="pr-10">
          <SheetTitle className="text-base font-semibold">新设备登录审批</SheetTitle>
          <SheetDescription className="text-xs">
            请核对新设备屏幕的 6 位印码与来源网络后再决定放行。
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          {request ? (
            <TrustedDeviceApproveVoucher
              request={request}
              requirePasskey={requirePasskey}
              onRequestPasskeyStepUp={onRequestPasskeyStepUp}
              onDecide={onDecide}
              initialOutcome={initialOutcome}
              now={now}
              onClose={() => onOpenChange(false)}
            />
          ) : (
            <Notice tone="neutral" title="当前没有待审批的新设备登录请求" />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
