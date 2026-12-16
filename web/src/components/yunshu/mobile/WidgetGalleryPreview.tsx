import { useState, type ReactNode } from "react";
import { Copy, Eye, EyeOff, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  buildHttpShortcutsConfig,
  buildIosShortcutsGuide,
  buildScriptableWidgetScript,
} from "@/lib/automation-templates";
import {
  maskCurrencyText,
  resolveAmountTier,
} from "@/lib/widget-display-state";

export interface WidgetSnapshotPreviewData {
  schema_version: number;
  generated_at: string;
  as_of_date: string;
  stale_after_sec: number;
  currency: string;
  privacy_masked: boolean;
  today: {
    state: string;
    month_expense_minor?: number | null;
    month_expense_text: string;
    today_expense_minor?: number | null;
    today_expense_text: string;
    safe_to_spend_minor?: number | null;
    safe_to_spend_text: string;
    pending_count: number;
  };
  budget: {
    state: string;
    limit_minor?: number | null;
    spent_minor?: number | null;
    used_percent: number;
    used_bp?: number;
    month_elapsed_pct?: number;
    month_elapsed_bp?: number;
    pace?: string;
    days_left?: number;
    daily_safe_text?: string;
    excluded_count?: number;
    remaining_text: string;
    top_categories: Array<{
      category_id: string;
      name: string;
      used_percent: number;
      used_bp?: number;
      month_elapsed_pct?: number;
      month_elapsed_bp?: number;
      pace?: string;
      days_left?: number;
      daily_safe_text?: string;
      excluded_count?: number;
      spent_text: string;
      status: string;
    }>;
  };
  upcoming_bills: Array<{
    id: string;
    kind: string;
    title: string;
    due_date: string;
    days_left: number;
    amount_minor?: number | null;
    amount_text: string;
    currency: string;
  }>;
  recent_entries: Array<{
    entry_id: string;
    merchant: string;
    category_name: string;
    direction: string;
    amount_minor?: number | null;
    amount_text: string;
    status: string;
    business_date: string;
  }>;
  quick_presets: Array<{
    id: string;
    label: string;
    direction: string;
    category_id: string;
    deep_link: string;
  }>;
  sync_summary: {
    mode: string;
    status: string;
    last_synced_at: string;
    pending_push_count: number;
    open_conflicts_count: number;
  };
}
export function applyWidgetPrivacyMask(
  snap: WidgetSnapshotPreviewData,
  masked: boolean,
): WidgetSnapshotPreviewData {
  if (!masked || snap.privacy_masked) return snap;
  const c = snap.currency;
  return {
    ...snap,
    privacy_masked: true,
    today: {
      ...snap.today,
      month_expense_minor: null,
      month_expense_text: maskCurrencyText(snap.today.month_expense_text, c),
      today_expense_minor: null,
      today_expense_text: maskCurrencyText(snap.today.today_expense_text, c),
      safe_to_spend_minor: null,
      safe_to_spend_text: maskCurrencyText(snap.today.safe_to_spend_text, c),
    },
    budget: {
      ...snap.budget,
      limit_minor: null,
      spent_minor: null,
      remaining_text: maskCurrencyText(snap.budget.remaining_text, c),
      top_categories: snap.budget.top_categories.map((x) => ({
        ...x,
        spent_text: maskCurrencyText(x.spent_text, c),
      })),
    },
    upcoming_bills: snap.upcoming_bills.map((x) => ({
      ...x,
      amount_minor: null,
      amount_text: maskCurrencyText(x.amount_text, x.currency || c),
    })),
    recent_entries: snap.recent_entries.map((x) => ({
      ...x,
      amount_minor: null,
      amount_text: maskCurrencyText(x.amount_text, c),
    })),
  };
}
function Amount({ text, masked }: { text: string; masked?: boolean }) {
  const tier = resolveAmountTier(text);
  return (
    <strong className="num" style={{ fontSize: `${tier.webPx}px` }}>
      {masked && <Lock aria-hidden="true" className="mr-1 inline size-3" />}
      {text}
    </strong>
  );
}
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ys-w-frame flex min-h-32 flex-col gap-3 p-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}
export function WidgetGalleryPreview({
  snapshot,
  privacyMasked,
  onTogglePrivacyMask,
  onQuickAddDeepLink,
  shortcutsEndpointUrl,
}: {
  snapshot: WidgetSnapshotPreviewData;
  privacyMasked: boolean;
  onTogglePrivacyMask?: (next: boolean) => void;
  onQuickAddDeepLink?: (link: string) => void;
  shortcutsEndpointUrl?: string;
}) {
  const [state, setState] = useState("normal");
  const [copied, setCopied] = useState("");
  const view = applyWidgetPrivacyMask(snapshot, privacyMasked);
  const masked = privacyMasked || state === "masked";
  const empty = state === "empty";
  const stale = state === "stale";
  const over = state === "over";
  const conflict = state === "conflict";
  const c = view.currency;
  const endpoint = shortcutsEndpointUrl || "https://<mac>.<tailnet>.ts.net";
  const syncStatusLabel = (raw: string, hasConflict: boolean): string => {
    if (hasConflict) return "冲突";
    switch (raw) {
      case "idle":
        return "正常";
      case "syncing":
        return "同步中";
      case "error":
        return "异常";
      case "revoked":
        return "已撤销";
      default:
        return "仅本机";
    }
  };
  const effectiveUsedPct = empty ? 0 : over ? 105 : view.budget.used_percent;
  const clampedFillPct = empty ? 0 : Math.min(100, Math.max(effectiveUsedPct > 0 ? 4 : 0, effectiveUsedPct));
  const rawElapsedPct = view.budget.month_elapsed_pct ?? Math.round((view.budget.month_elapsed_bp ?? 0) / 100);
  const clampedCursorPct = Math.min(98, Math.max(2, over ? 52 : rawElapsedPct));
  const ringRatio = Math.min(100, Math.max(0, effectiveUsedPct));
  const hasBudget = !empty && (over || view.budget.state === "complete" || view.budget.used_percent > 0);
  const copy = async (name: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(name);
      window.setTimeout(() => setCopied(""), 1600);
    } catch {
      setCopied("");
    }
  };
  return (
    <div
      className="flex min-w-0 flex-col gap-4"
      data-testid="widget-gallery-preview"
    >
      <div className="ys-w-well flex flex-wrap items-center justify-between gap-3 p-3">
        <span className="flex items-center gap-2 text-sm font-semibold">
          {privacyMasked ? (
            <EyeOff className="size-4" aria-hidden="true" />
          ) : (
            <Eye className="size-4" aria-hidden="true" />
          )}
          桌面组件隐私遮罩
        </span>
        {stale && (
          <span className="text-xs text-[var(--w-ink2)]">
            ○ 数据截至 {view.as_of_date || "—"}
          </span>
        )}
        {conflict && (
          <span className="text-xs text-[var(--w-negative)]">
            ▲ 冲突 {view.sync_summary.open_conflicts_count || 2}
          </span>
        )}
        {onTogglePrivacyMask && (
          <Switch
            checked={privacyMasked}
            onCheckedChange={onTogglePrivacyMask}
            aria-label="开启桌面组件隐私遮罩"
          />
        )}
      </div>
      <div
        className="flex flex-wrap gap-2"
        role="tablist"
        aria-label="状态预览"
      >
        {[
          ["normal", "正常"],
          ["empty", "空态"],
          ["masked", "隐私遮罩"],
          ["stale", "陈旧"],
          ["over", "超支"],
          ["conflict", "同步冲突"],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={state === key}
            className={
              state === key
                ? "rounded-lg bg-[var(--w-accent)] px-3 py-2 text-xs font-medium text-[var(--w-surface)] focus-visible:ring-2 focus-visible:ring-ring"
                : "ys-w-well rounded-lg px-3 py-2 text-xs text-[var(--w-ink2)] hover:text-[var(--w-ink)] focus-visible:ring-2 focus-visible:ring-ring"
            }
            onClick={() => setState(key as string)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Frame title="极速记账胶囊">
          <div className="flex items-center justify-between">
            <Amount
              text={
                empty
                  ? "待记账"
                  : masked
                    ? maskCurrencyText(view.today.today_expense_text, c)
                    : view.today.today_expense_text
              }
              masked={masked}
            />
            <button
              type="button"
              className="ys-w-well rounded-lg px-3 py-2 text-xs"
              onClick={() =>
                onQuickAddDeepLink?.("yunshu://quick-add?source=widget")
              }
            >
              记一笔
            </button>
          </div>
        </Frame>
        <Frame title="今日与月度脉搏">
          <div className="flex justify-between gap-3">
            <span>
              今日{" "}
              <Amount
                text={
                  empty
                    ? "待记账"
                    : masked
                      ? maskCurrencyText(view.today.today_expense_text, c)
                      : view.today.today_expense_text
                }
                masked={masked}
              />
            </span>
            <span>
              本月{" "}
              <Amount
                text={
                  empty
                    ? "待记账"
                    : masked
                      ? maskCurrencyText(view.today.month_expense_text, c)
                      : view.today.month_expense_text
                }
                masked={masked}
              />
            </span>
          </div>
        </Frame>
        <Frame title="预算跑道与时间游标">
          <div className="ys-w-runway">
            {clampedFillPct > 0 && (
              <div
                className="ys-w-runway-fill"
                style={{
                  width: `${clampedFillPct}%`,
                  background: over ? "var(--w-negative)" : undefined,
                }}
              />
            )}
            <i
              className="ys-w-cursor"
              style={{
                left: `${clampedCursorPct}%`,
              }}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-[var(--w-ink2)]">
            <span className={over ? "font-medium text-[var(--w-negative)]" : undefined}>
              {empty ? "还没有流水" : over ? "已超预算 105%" : view.budget.remaining_text}
            </span>
            <span className="num">时间 {Math.round(over ? 52 : rawElapsedPct)}%</span>
          </div>
        </Frame>
        <Frame title="即将扣款倒计时">
          <div className="flex items-center justify-between">
            <span>{empty ? "暂无扣款" : view.upcoming_bills[0]?.title || "暂无扣款"}</span>
            <span className="num text-sm">
              {empty ? "— 天" : `${view.upcoming_bills[0]?.days_left ?? "—"} 天`}
            </span>
          </div>
        </Frame>
        <Frame title="账本全景卡">
          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <span>待核 {empty ? 0 : view.today.pending_count}</span>
            <span className={conflict ? "font-medium text-[var(--w-negative)]" : undefined}>
              同步 {syncStatusLabel(view.sync_summary.status, conflict)}
            </span>
            <span>分类 {empty ? 0 : view.budget.top_categories.length}</span>
          </div>
        </Frame>
        <Frame title="锁屏微件">
          <div className="flex items-center justify-between">
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">
                {hasBudget ? `预算 ${ringRatio}% · 时间 ${Math.round(over ? 52 : rawElapsedPct)}%` : "未设预算 · 记一笔"}
              </span>
              <p className="text-xs text-[var(--w-ink2)]">锁屏不显示金额</p>
            </div>
            <div className="relative grid size-12 shrink-0 place-items-center">
              <svg aria-hidden="true" viewBox="0 0 40 40" className="size-12">
                <circle
                  cx="20"
                  cy="20"
                  r="16"
                  fill="none"
                  stroke="var(--w-track)"
                  strokeWidth="4"
                />
                <circle
                  cx="20"
                  cy="20"
                  r="16"
                  fill="none"
                  stroke={over ? "var(--w-negative)" : "var(--w-accent)"}
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray="100"
                  strokeDashoffset={`${100 - ringRatio}`}
                  transform="rotate(-90 20 20)"
                />
              </svg>
              <span className="num absolute text-[11px] font-semibold text-[var(--w-ink)]">
                {hasBudget ? `${ringRatio}%` : "—"}
              </span>
            </div>
          </div>
        </Frame>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void copy("scriptable", buildScriptableWidgetScript(endpoint))
          }
        >
          <Copy className="size-4" aria-hidden="true" />
          复制 Scriptable 脚本
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void copy("http", buildHttpShortcutsConfig(endpoint))}
        >
          <Copy className="size-4" aria-hidden="true" />
          复制 HTTP Shortcuts 配置
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void copy("ios", buildIosShortcutsGuide(endpoint))}
        >
          <Copy className="size-4" aria-hidden="true" />
          复制快捷指令步骤
        </Button>
        {copied && (
          <span role="status" className="text-xs text-[var(--w-positive)]">
            已复制
          </span>
        )}
      </div>
    </div>
  );
}
