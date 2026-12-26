import "@/styles/remote-v3.css";
import { useEffect, useMemo, useState } from "react";
import { Check, EyeOff, ShieldCheck, Ticket, Ban, Copy } from "@/lib/ink-icons";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Notice, SubNav, formatList, type SubNavOption } from "@/components/yunshu/kit";
import { ObjectSurface } from "@/components/yunshu/objects";
import { cn } from "@/lib/utils";

export type GuestPassTtlPreset = "24h" | "7d" | "30d";

export interface GuestPassAccountOption {
  account_id: string;
  name: string;
  status?: string;
}

export interface GuestPassRedactionPolicy {
  redact_merchants: boolean;
  redact_notes: boolean;
  redact_card_digits: boolean;
}

export interface GuestPassFormDraft {
  label: string;
  ttlPreset: GuestPassTtlPreset;
  maxUsesMode: "5" | "20" | "unlimited" | "custom";
  customMaxUses: string;
  accountIds: string[];
  redaction: GuestPassRedactionPolicy;
}

export interface CreateGuestPassInput {
  label: string;
  ttl_preset: GuestPassTtlPreset;
  expires_at: string;
  max_uses: number | null;
  account_ids: string[];
  redaction: GuestPassRedactionPolicy;
}

export interface IssuedGuestPassResult {
  pass_id: string;
  label: string;
  token: string;
  share_url?: string;
  expires_at: string;
  max_uses: number | null;
  account_ids: readonly string[];
  redaction: GuestPassRedactionPolicy;
}

export interface GuestPassDialogBodyProps {
  accounts: readonly GuestPassAccountOption[];
  hubBaseUrl?: string;
  initialIssued?: IssuedGuestPassResult | null;
  onIssue: (input: CreateGuestPassInput) => Promise<IssuedGuestPassResult>;
  onRevoke?: (passId: string) => Promise<void>;
  onClose: () => void;
  now?: Date;
}

export interface GuestPassDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: readonly GuestPassAccountOption[];
  hubBaseUrl?: string;
  initialIssued?: IssuedGuestPassResult | null;
  onIssue: (input: CreateGuestPassInput) => Promise<IssuedGuestPassResult>;
  onRevoke?: (passId: string) => Promise<void>;
  now?: Date;
  testId?: string;
}

const GUEST_PASS_HUE = 38;

export const GUEST_PASS_TTL_OPTIONS: readonly (SubNavOption<GuestPassTtlPreset> & {
  hours: number;
})[] = [
  { value: "24h", label: "24 小时", hours: 24 },
  { value: "7d", label: "7 天", hours: 24 * 7 },
  { value: "30d", label: "30 天", hours: 24 * 30 },
] as const;

export const DEFAULT_GUEST_PASS_DRAFT: GuestPassFormDraft = {
  label: "",
  ttlPreset: "7d",
  maxUsesMode: "20",
  customMaxUses: "10",
  accountIds: [],
  redaction: {
    redact_merchants: true,
    redact_notes: true,
    redact_card_digits: true,
  },
};

export function sanitizeGuestText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

export function computeGuestPassExpiresAt(
  preset: GuestPassTtlPreset,
  now: Date = new Date(),
): string {
  const opt = GUEST_PASS_TTL_OPTIONS.find((item) => item.value === preset) ?? GUEST_PASS_TTL_OPTIONS[1]!;
  return new Date(now.getTime() + opt.hours * 3_600_000).toISOString();
}

export function resolveGuestMaxUses(draft: GuestPassFormDraft): {
  value: number | null;
  error: string | null;
} {
  if (draft.maxUsesMode === "unlimited") return { value: null, error: null };
  if (draft.maxUsesMode === "5") return { value: 5, error: null };
  if (draft.maxUsesMode === "20") return { value: 20, error: null };
  const trimmed = draft.customMaxUses.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, error: "最大访问次数请填写 1–999 之间的正整数。" };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 999) {
    return { value: null, error: "最大访问次数请填写 1–999 之间的正整数。" };
  }
  return { value: parsed, error: null };
}

export function validateGuestPassDraft(
  draft: GuestPassFormDraft,
  now: Date = new Date(),
): { input: CreateGuestPassInput | null; error: string | null } {
  const cleanLabel = sanitizeGuestText(draft.label).trim();
  if (!cleanLabel) {
    return { input: null, error: "请填写访客通行证名称，便于识别与审计。" };
  }
  const maxUses = resolveGuestMaxUses(draft);
  if (maxUses.error) {
    return { input: null, error: maxUses.error };
  }
  return {
    input: {
      label: cleanLabel,
      ttl_preset: draft.ttlPreset,
      expires_at: computeGuestPassExpiresAt(draft.ttlPreset, now),
      max_uses: maxUses.value,
      account_ids: [...draft.accountIds],
      redaction: { ...draft.redaction },
    },
    error: null,
  };
}

export function buildGuestPassShareUrl(
  issued: Pick<IssuedGuestPassResult, "token" | "share_url">,
  hubBaseUrl?: string,
): string {
  if (issued.share_url && issued.share_url.trim()) {
    return issued.share_url.trim();
  }
  const base = (hubBaseUrl || "").trim().replace(/\/+$/, "");
  const query = `?guest_pass=${encodeURIComponent(issued.token)}`;
  return base ? `${base}/guest${query}` : `/guest${query}`;
}

export function formatRedactionSummary(policy: GuestPassRedactionPolicy): string {
  const enabled: string[] = [];
  if (policy.redact_merchants) enabled.push("商户名脱敏");
  if (policy.redact_notes) enabled.push("隐藏备注");
  if (policy.redact_card_digits) enabled.push("隐藏卡号尾号");
  if (enabled.length === 0) return "未启用字段脱敏";
  return formatList(enabled, { max: 3 });
}

function formatExpiryShort(iso: string): string {
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return "到期未知";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

async function copyClipboardText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback false
  }
  return false;
}

/**
 * 访客通行证弹窗内部主体（表单态 + 一次明文揭示态）。
 * 严格遵循 UI-SYSTEM-V3 台面发丝线分组，无嵌套卡片；揭示卡使用暖赭色珐琅器物（hue 38）。
 */
export function GuestPassDialogBody({
  accounts,
  hubBaseUrl,
  initialIssued = null,
  onIssue,
  onRevoke,
  onClose,
  now,
}: GuestPassDialogBodyProps) {
  const [draft, setDraft] = useState<GuestPassFormDraft>(DEFAULT_GUEST_PASS_DRAFT);
  const [issued, setIssued] = useState<IssuedGuestPassResult | null>(initialIssued);
  const [submitting, setSubmitting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSlot, setCopiedSlot] = useState<"link" | "token" | null>(null);

  useEffect(() => {
    setIssued(initialIssued);
    setRevoked(false);
    setError(null);
    setCopiedSlot(null);
    if (!initialIssued) {
      setDraft(DEFAULT_GUEST_PASS_DRAFT);
    }
  }, [initialIssued]);

  const activeAccounts = useMemo(
    () => accounts.filter((acc) => acc.status !== "archived"),
    [accounts],
  );

  const selectedAccountSummary = useMemo(() => {
    if (draft.accountIds.length === 0) return "全部账户";
    const names = activeAccounts
      .filter((acc) => draft.accountIds.includes(acc.account_id))
      .map((acc) => acc.name);
    return formatList(names, { max: 3, unit: "个账户" });
  }, [activeAccounts, draft.accountIds]);

  const toggleAccount = (accountId: string) => {
    setDraft((prev) => {
      const exists = prev.accountIds.includes(accountId);
      return {
        ...prev,
        accountIds: exists
          ? prev.accountIds.filter((id) => id !== accountId)
          : [...prev.accountIds, accountId],
      };
    });
  };

  const handleIssue = async () => {
    if (submitting) return;
    const { input, error: validationError } = validateGuestPassDraft(draft, now);
    if (!input || validationError) {
      setError(validationError ?? "请检查访客通行证参数。");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await onIssue(input);
      setIssued(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (slot: "link" | "token", text: string) => {
    const ok = await copyClipboardText(text);
    if (ok) {
      setCopiedSlot(slot);
      window.setTimeout(() => {
        setCopiedSlot((prev) => (prev === slot ? null : prev));
      }, 2000);
    }
  };

  const handleRevoke = async () => {
    if (!issued || !onRevoke || revoking || revoked) return;
    setRevoking(true);
    setError(null);
    try {
      await onRevoke(issued.pass_id);
      setRevoked(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRevoking(false);
    }
  };

  if (issued) {
    const shareUrl = buildGuestPassShareUrl(issued, hubBaseUrl);
    const redactionSummary = formatRedactionSummary(issued.redaction);
    const cleanLabel = sanitizeGuestText(issued.label || "限时访客通行证");

    return (
      <>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <ShieldCheck className="size-4 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
            访客通行证已签发
          </DialogTitle>
          <DialogDescription className="text-xs">
            请立即复制分享链接；仅开放只读视图，服务端强制执行脱敏。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4" data-testid="guest-pass-reveal-panel">
          <Notice
            tone={revoked ? "negative" : "warning"}
            title={
              revoked
                ? "该访客通行证已吊销，原分享链接立即失效"
                : "明文链接仅显示一次，关闭后无法再次查看"
            }
            points={
              revoked
                ? undefined
                : ["可在钥匙卡组随时吊销", "到期或超次后自动失效"]
            }
            testId="guest-pass-revoke-notice"
          />

          {/* 暖赭珐琅一次揭示通行卡 */}
          <ObjectSurface
            material="enamel"
            hue={GUEST_PASS_HUE}
            data-testid="guest-pass-reveal-card"
            className="flex flex-col gap-3 p-4 text-left"
          >
            <div className="relative z-1 flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2">
                <Ticket className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span className="truncate text-sm font-semibold">
                  <bdi>{cleanLabel}</bdi>
                </span>
              </span>
              <span className="ys-key-chip shrink-0">只读访客</span>
            </div>

            <div className="ys-key-card-muted relative z-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
              <span className="num">到期：{formatExpiryShort(issued.expires_at)}</span>
              <span className="num">
                次数上限：{issued.max_uses == null ? "不限" : `${issued.max_uses} 次`}
              </span>
              <span>脱敏：{redactionSummary}</span>
            </div>

            <div className="ys-guest-reveal-well relative z-1 flex flex-col gap-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-2xs font-medium">
                  <Link2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  一次性只读分享链接
                </span>
                <span className="num font-mono text-2xs">{sanitizeGuestText(issued.pass_id)}</span>
              </div>
              <code
                className="break-all font-mono text-xs leading-5"
                data-testid="guest-pass-share-url"
              >
                {shareUrl}
              </code>
            </div>
          </ObjectSurface>

          {/* 复制与即时吊销操作行 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={revoked}
                data-testid="guest-pass-copy-link-btn"
                onClick={() => void handleCopy("link", shareUrl)}
              >
                {copiedSlot === "link" ? (
                  <>
                    <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    已复制链接
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    复制链接
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={revoked}
                data-testid="guest-pass-copy-token-btn"
                onClick={() => void handleCopy("token", issued.token)}
              >
                {copiedSlot === "token" ? (
                  <>
                    <Check className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden="true" />
                    已复制通行码
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    复制通行码
                  </>
                )}
              </Button>
            </div>

            {onRevoke && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={revoking || revoked}
                aria-busy={revoking || undefined}
                data-testid="guest-pass-reveal-revoke-btn"
                onClick={() => void handleRevoke()}
              >
                <Ban className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {revoked ? "已吊销" : "立即吊销"}
              </Button>
            )}
          </div>

          {error && <Notice tone="negative" role="alert" title={error} testId="guest-pass-error" />}
        </div>

        <DialogFooter>
          <Button type="button" size="sm" data-testid="guest-pass-done-btn" onClick={onClose}>
            我已保存，完成
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 text-base font-semibold">
          <Ticket className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
          签发限时访客通行证
        </DialogTitle>
        <DialogDescription className="text-xs">
          开放只读投影视图，限定有效期、访问次数、账户范围与敏感字段脱敏策略。
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-4" data-testid="guest-pass-form">
        {/* 1. 名称 */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="ys-guest-pass-label" className="text-xs font-medium text-foreground">
            通行证名称
          </label>
          <Input
            id="ys-guest-pass-label"
            data-testid="guest-pass-label-input"
            value={draft.label}
            onChange={(e) => {
              setDraft((prev) => ({ ...prev, label: e.target.value }));
              if (error) setError(null);
            }}
            placeholder="例如：税务顾问月度审阅 / 家人共享账单"
          />
        </div>

        {/* 2. 有效期（V3 SubNav） */}
        <div className="flex flex-col gap-1.5 border-t border-border pt-3.5">
          <span className="text-xs font-medium text-foreground">有效期</span>
          <SubNav
            ariaLabel="访客通行证有效期"
            size="sm"
            stretch
            testId="guest-pass-ttl-nav"
            value={draft.ttlPreset}
            onChange={(ttlPreset) => setDraft((prev) => ({ ...prev, ttlPreset }))}
            options={GUEST_PASS_TTL_OPTIONS}
          />
        </div>

        {/* 3. 最大访问次数 */}
        <div className="flex flex-col gap-2 border-t border-border pt-3.5">
          <span className="text-xs font-medium text-foreground">最大访问次数</span>
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                { id: "5", label: "5 次" },
                { id: "20", label: "20 次" },
                { id: "unlimited", label: "不限" },
                { id: "custom", label: "自定义" },
              ] as const
            ).map((opt) => (
              <Button
                key={opt.id}
                type="button"
                size="xs"
                variant={draft.maxUsesMode === opt.id ? "default" : "outline"}
                data-testid={`guest-pass-uses-${opt.id}`}
                onClick={() => setDraft((prev) => ({ ...prev, maxUsesMode: opt.id }))}
              >
                {opt.label}
              </Button>
            ))}
          </div>
          {draft.maxUsesMode === "custom" && (
            <Input
              data-testid="guest-pass-custom-uses-input"
              inputMode="numeric"
              value={draft.customMaxUses}
              onChange={(e) => setDraft((prev) => ({ ...prev, customMaxUses: e.target.value }))}
              placeholder="输入 1–999 次"
              className="h-8 text-xs num"
            />
          )}
        </div>

        {/* 4. 可见账户范围 */}
        {activeAccounts.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-border pt-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">可见账户范围</span>
              <span className="text-2xs text-muted-foreground" data-testid="guest-pass-accounts-summary">
                {selectedAccountSummary}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {activeAccounts.map((acc) => {
                const selected = draft.accountIds.includes(acc.account_id);
                return (
                  <Button
                    key={acc.account_id}
                    type="button"
                    size="xs"
                    variant={selected ? "default" : "outline"}
                    data-testid={`guest-pass-account-${acc.account_id}`}
                    aria-pressed={selected}
                    onClick={() => toggleAccount(acc.account_id)}
                  >
                    <bdi>{sanitizeGuestText(acc.name)}</bdi>
                  </Button>
                );
              })}
            </div>
          </div>
        )}

        {/* 5. 隐私脱敏开关（发丝线分组，不套卡片） */}
        <div className="flex flex-col gap-2.5 border-t border-border pt-3.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
            <EyeOff className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            敏感字段自动脱敏
          </span>

          <div className="divide-y divide-border/70">
            {(
              [
                {
                  key: "redact_merchants",
                  title: "脱敏商户名称",
                  desc: "隐藏具体消费商户，仅保留分类与金额",
                  testId: "guest-pass-redact-merchants",
                },
                {
                  key: "redact_notes",
                  title: "隐藏流水备注",
                  desc: "不向访客返回手工备注与附言内容",
                  testId: "guest-pass-redact-notes",
                },
                {
                  key: "redact_card_digits",
                  title: "隐藏卡号尾号",
                  desc: "屏蔽银行卡与账户尾号标识",
                  testId: "guest-pass-redact-card-digits",
                },
              ] as const
            ).map((row) => (
              <label
                key={row.key}
                className={cn(
                  "flex cursor-pointer items-center justify-between gap-3 py-2 first:pt-0 last:pb-0",
                )}
              >
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">{row.title}</span>
                  <span className="block text-2xs text-muted-foreground">{row.desc}</span>
                </span>
                <Switch
                  data-testid={row.testId}
                  checked={draft.redaction[row.key]}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({
                      ...prev,
                      redaction: { ...prev.redaction, [row.key]: checked },
                    }))
                  }
                />
              </label>
            ))}
          </div>
        </div>

        <Notice
          tone="info"
          title="访客通行证仅开放只读视图，禁止写入、导出与修改设置"
          testId="guest-pass-readonly-notice"
        />

        {error && <Notice tone="negative" role="alert" title={error} testId="guest-pass-error" />}
      </div>

      <DialogFooter>
        <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={onClose}>
          取消
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={submitting}
          aria-busy={submitting || undefined}
          data-testid="guest-pass-submit-btn"
          onClick={() => void handleIssue()}
        >
          签发通行证
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * UI-SYSTEM-V3 台面弹窗：签发限时访客通行证（ysg_*）与一次明文揭示。
 */
export function GuestPassDialog({
  open,
  onOpenChange,
  accounts,
  hubBaseUrl,
  initialIssued = null,
  onIssue,
  onRevoke,
  now,
  testId = "guest-pass-dialog",
}: GuestPassDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        data-testid={testId}
        className="max-h-[88svh] overflow-y-auto"
      >
        <GuestPassDialogBody
          accounts={accounts}
          hubBaseUrl={hubBaseUrl}
          initialIssued={initialIssued}
          onIssue={onIssue}
          onRevoke={onRevoke}
          onClose={() => onOpenChange(false)}
          now={now}
        />
      </DialogContent>
    </Dialog>
  );
}
