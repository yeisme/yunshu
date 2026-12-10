import { useState } from "react";
import { CalendarClock, Check, Copy, Eye, EyeOff, Lock, Plus, Smartphone, Sparkles, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SpatialCard } from "@/components/yunshu/spatial";
import { cn } from "@/lib/utils";

/** 与 CONTRACT.md §3 及 internal/widgets.WidgetSnapshotV1 逐字段对齐 */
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
    remaining_text: string;
    top_categories: Array<{
      category_id: string;
      name: string;
      used_percent: number;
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
  return {
    ...snap,
    privacy_masked: true,
    today: {
      ...snap.today,
      month_expense_minor: null,
      month_expense_text: "¥••••",
      today_expense_minor: null,
      today_expense_text: "¥••••",
      safe_to_spend_minor: null,
      safe_to_spend_text: "¥••••",
    },
    budget: {
      ...snap.budget,
      limit_minor: null,
      spent_minor: null,
      remaining_text: "剩余 ¥••••",
      top_categories: snap.budget.top_categories.map((c) => ({
        ...c,
        spent_text: "¥••••",
      })),
    },
    upcoming_bills: snap.upcoming_bills.map((b) => ({
      ...b,
      amount_minor: null,
      amount_text: "¥••••",
    })),
    recent_entries: snap.recent_entries.map((e) => ({
      ...e,
      amount_minor: null,
      amount_text: "¥••••",
    })),
  };
}

/**
 * 手机桌面与锁屏小组件实时画廊（支持 iOS WidgetKit / Android Glance / iOS 快捷指令配置预览）。
 */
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
  onQuickAddDeepLink?: (deepLink: string) => void;
  shortcutsEndpointUrl?: string;
}) {
  const [copiedShortcut, setCopiedShortcut] = useState(false);
  const view = applyWidgetPrivacyMask(snapshot, privacyMasked);
  const pct = Math.max(0, Math.min(100, Math.round(view.budget.used_percent || 0)));

  const handleCopyShortcut = async () => {
    const endpoint = shortcutsEndpointUrl || "https://<你的服务地址>/v1/shortcuts/quick-capture";
    const snippet = [
      `URL: ${endpoint}`,
      "Method: POST",
      "Headers: Authorization: Bearer <设备令牌>, Content-Type: application/json",
      'Body: {"text": "<快捷指令听写或输入内容>", "idempotency_key": "sc_<当前时间戳>"}',
    ].join("\n");
    try {
      await navigator.clipboard.writeText(snippet);
      setCopiedShortcut(true);
      window.setTimeout(() => setCopiedShortcut(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="widget-gallery-preview">
      {/* 顶部控制条：组件隐私遮罩 */}
      <div className="ys-spatial-well flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
            {privacyMasked ? (
              <EyeOff className="size-4" aria-hidden="true" />
            ) : (
              <Eye className="size-4" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground">桌面组件隐私遮罩</div>
            <p className="text-xs text-muted-foreground">
              开启后共享快照{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                widget_snapshot.json
              </code>{" "}
              仅写入脱敏文本与进度环，不暴露具体余额。
            </p>
          </div>
        </div>
        {onTogglePrivacyMask && (
          <Switch
            aria-label="开启桌面组件隐私遮罩"
            data-testid="widget-privacy-switch"
            checked={privacyMasked}
            onCheckedChange={onTogglePrivacyMask}
          />
        )}
      </div>

      {/* 4 套小组件真机形态预览 */}
      <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
        {/* 1. 今日速记与月度概览（4×2 Medium） */}
        <SpatialCard variant="hero" padding="default" className="flex min-w-0 flex-col justify-between gap-3.5">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Wallet className="size-3.5 text-primary" aria-hidden="true" />
              今日速记与月度概览
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]">2×2 / 4×2</span>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border-hairline bg-card/80 p-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted-foreground">本月已支</span>
                <span data-testid="widget-preview-month-spend" className="num truncate text-xl font-semibold text-foreground">
                  {view.today.state === "empty" ? "待记账" : view.today.month_expense_text}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="truncate">可支配 {view.today.safe_to_spend_text}</span>
                {view.today.pending_count > 0 && (
                  <span className="num shrink-0 rounded-full bg-warning-bg px-1.5 py-0.5 font-medium text-warning">
                    {view.today.pending_count} 待核
                  </span>
                )}
              </div>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">快捷场景（点击直达快记）</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(view.quick_presets.length > 0
                  ? view.quick_presets.slice(0, 4)
                  : [
                      { id: "p_food", label: "餐饮", direction: "expense", category_id: "cat_food", deep_link: "yunshu://quick-add?category=cat_food" },
                      { id: "p_tr", label: "交通", direction: "expense", category_id: "cat_transport", deep_link: "yunshu://quick-add?category=cat_transport" },
                      { id: "p_sh", label: "购物", direction: "expense", category_id: "cat_shopping", deep_link: "yunshu://quick-add?category=cat_shopping" },
                      { id: "p_in", label: "记收入", direction: "income", category_id: "", deep_link: "yunshu://quick-add?direction=income" },
                    ]
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onQuickAddDeepLink?.(preset.deep_link)}
                    className="flex min-h-9 items-center justify-center gap-1 rounded-lg border border-border bg-background px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                  >
                    <Plus className="size-3 shrink-0 text-primary" aria-hidden="true" />
                    <span className="truncate">{preset.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </SpatialCard>

        {/* 2. 预算与现金流跑道（4×2 / 4×4） */}
        <SpatialCard variant="default" padding="default" className="flex min-w-0 flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
              预算与现金流跑道
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]">4×2 / 4×4</span>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="num font-semibold text-foreground">
                {view.budget.state === "empty" ? "未设预算" : `已用 ${pct}%`}
              </span>
              <span className="num truncate text-muted-foreground">{view.budget.remaining_text}</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div
                className={cn(
                  "h-full rounded-full transition-all",
                  pct >= 100 ? "bg-negative" : pct >= 80 ? "bg-warning" : "bg-primary",
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
            <ul className="mt-1 flex flex-col gap-1.5 text-xs">
              {view.budget.top_categories.slice(0, 3).map((cat) => (
                <li key={cat.category_id} className="flex items-center justify-between gap-2">
                  <span className="truncate text-foreground">{cat.name}</span>
                  <span className="num shrink-0 text-muted-foreground">
                    {cat.spent_text} · {Math.round(cat.used_percent)}%
                  </span>
                </li>
              ))}
              {view.budget.top_categories.length === 0 && (
                <li className="text-muted-foreground">在「设置 → 预算」配置分类预算后自动展示 Top 3 进度。</li>
              )}
            </ul>
          </div>
        </SpatialCard>

        {/* 3. 近期订阅与账单倒计时（2×2 / 4×2） */}
        <SpatialCard variant="default" padding="default" className="flex min-w-0 flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <CalendarClock className="size-3.5 text-primary" aria-hidden="true" />
              近期订阅与账单倒计时
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]">未来 14 天</span>
          </div>

          <ul className="divide-y divide-border-hairline text-xs">
            {view.upcoming_bills.slice(0, 3).map((bill) => (
              <li key={bill.id} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{bill.title}</div>
                  <div className="num text-[11px] text-muted-foreground">
                    {bill.due_date} · {bill.days_left === 0 ? "今日到期" : `${bill.days_left} 天后`}
                  </div>
                </div>
                <span className="num shrink-0 font-semibold text-foreground">{bill.amount_text}</span>
              </li>
            ))}
            {view.upcoming_bills.length === 0 && (
              <li className="py-3 text-muted-foreground">未来 14 天暂无即将扣款的订阅或分期账单。</li>
            )}
          </ul>
        </SpatialCard>

        {/* 4. 锁屏组件、控制中心与 iOS 快捷指令 */}
        <SpatialCard variant="default" padding="default" className="flex min-w-0 flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Lock className="size-3.5 text-primary" aria-hidden="true" />
              锁屏组件 · 控制中心 · 快捷指令
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px]">iOS / Android</span>
          </div>

          <div className="flex flex-col gap-2.5 text-xs">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-border-hairline bg-muted/30 px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <Smartphone className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate font-medium text-foreground">
                  可支配 {view.today.safe_to_spend_text} · 预算 {pct}%
                </span>
              </span>
              <span className="num shrink-0 text-[11px] text-muted-foreground">锁屏预览</span>
            </div>
            <p className="leading-relaxed text-muted-foreground">
              原生包内置 iOS WidgetKit / Android Glance 小组件与下拉磁贴；未装 Xcode 时也可通过 iOS「快捷指令」直连确定性快记接口，实现背面轻点或 Siri 一句话记账。
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="copy-ios-shortcut-btn"
              onClick={() => void handleCopyShortcut()}
              className="min-h-9 w-full justify-center"
            >
              {copiedShortcut ? (
                <>
                  <Check className="size-3.5 text-positive" aria-hidden="true" />
                  已复制 iOS 快捷指令接口参数
                </>
              ) : (
                <>
                  <Copy className="size-3.5" aria-hidden="true" />
                  复制 iOS 快捷指令快记配置
                </>
              )}
            </Button>
          </div>
        </SpatialCard>
      </div>
    </div>
  );
}
