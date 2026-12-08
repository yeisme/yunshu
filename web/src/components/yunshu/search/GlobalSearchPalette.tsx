import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, Bot, CalendarSync, Compass, CreditCard, Database, Eye, FileUp, History, ImagePlus, KeyRound,
  Keyboard, Landmark, LayoutGrid, List, Palette, Paperclip, Plus, ReceiptText, Repeat, Scale,
  Settings, SlidersHorizontal, Tag, Target, Terminal, TrendingUp, Wallet, type LucideIcon,
} from "lucide-react";
import {
  Attachments, BalanceSheet, Goals, Ledger, Planner,
  type AssetValuation, type EntityAttachmentSummary, type EntityMemo,
  type EntryRow, type Goal, type GoalSnapshot, type Liability,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { accountTypeLabel, useAccounts } from "@/components/yunshu/account";
import { ASSET_CLASS_LABEL, LIABILITY_TYPE_LABEL, LINK_STATUS_LABEL, VALUATION_SOURCE_LABEL } from "@/components/yunshu/balance/balance-service";
import { EntryDetailDrawer } from "@/components/yunshu/entry";
import { listEntityEvidence, readEntityEvidenceDataURL, searchEntityMemos } from "@/components/yunshu/evidence";
import { goalStatusLabel } from "@/components/yunshu/goal";
import { listSubscriptions } from "@/components/yunshu/subscription/subscription-service";
import { resolveBrandCardTheme } from "@/lib/brand-cards";
import { useCategories } from "@/lib/categories";
import { deriveSubscriptions, DEMO_PROFILES } from "@/lib/derive/subscriptions";
import { money } from "@/lib/format";
import { useWorkspace } from "@/lib/go";
import { loadGoalVision, readCachedRealGoalVision, rehydrateRealGoalVision, resolveGoalCover, subscribeGoalVision, type GoalVision } from "@/lib/goal-vision-presets";
import { isImeComposing } from "@/lib/ime";
import { EMPTY_LEDGER_ROWS, useLedgerRead } from "@/lib/ledger-page";
import {
  buildAccountSearchItems, buildAssetSearchItems, buildCategorySearchItems, buildCommandSearchItems,
  buildEntrySearchItems, buildGoalSearchItems, buildLiabilitySearchItems, buildPageSearchItems,
  buildSavedSubscriptionSearchItems, buildSubscriptionSearchItems, clearRecentVisits, ledgerFastSearchPlan,
  parseSearchPredicates, readRecentVisits, readSearchViewStyle, recordRecentVisit,
  SEARCH_CATEGORY_LABEL, SEARCH_COMMANDS, SEARCH_SCOPES, SEARCH_SUGGESTIONS, searchGroupedItems,
  writeSearchViewStyle, type PageNavIcon, type RecentVisitItem, type SearchCategory, type SearchItem, type SearchScope, type SearchViewStyle,
} from "@/lib/search";
import {
  EVENT_OPEN_ACCOUNT_SWITCHER, EVENT_OPEN_IMPORT, EVENT_OPEN_QUICK_ENTRY, EVENT_OPEN_SHORTCUTS,
  EVENT_TOGGLE_PRIVACY, readClipboardImageFile, triggerPasteQuickEntry,
} from "@/lib/shortcuts";
import { useTheme } from "@/lib/theme";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const DEBOUNCE_MS = 150;

const TONE_CLS: Record<NonNullable<SearchItem["statusTone"]>, string> = {
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  neutral: "text-muted-foreground",
  info: "text-info-text",
};

const TONE_PILL_CLS: Record<NonNullable<SearchItem["statusTone"]>, string> = {
  positive: "border-positive/30 bg-positive/10 text-positive",
  negative: "border-negative/30 bg-negative-bg text-negative",
  warning: "border-warning/35 bg-warning-bg text-warning",
  neutral: "border-border-hairline bg-muted/60 text-muted-foreground",
  info: "border-primary/25 bg-primary/10 text-primary",
};

const CATEGORY_SQUIRCLE: Record<SearchCategory, { icon: LucideIcon; cls: string }> = {
  command: { icon: Terminal, cls: "bg-primary/14 text-primary" },
  account: { icon: Landmark, cls: "bg-positive/14 text-positive" },
  category: { icon: Tag, cls: "bg-warning-bg text-warning" },
  asset: { icon: Scale, cls: "bg-[color-mix(in_oklab,var(--chart-2)_14%,transparent)] text-[var(--chart-2)]" },
  liability: { icon: CreditCard, cls: "bg-negative-bg text-negative" },
  entry: { icon: History, cls: "bg-muted text-foreground" },
  subscription: { icon: Repeat, cls: "bg-primary/14 text-primary" },
  goal: { icon: Target, cls: "bg-positive/14 text-positive" },
  page: { icon: Compass, cls: "bg-[color-mix(in_oklab,var(--chart-3)_15%,transparent)] text-[var(--chart-3)]" },
};

const PAGE_ICON_SQUIRCLE: Record<PageNavIcon, { icon: LucideIcon; cls: string }> = {
  LayoutGrid: { icon: LayoutGrid, cls: "bg-primary/14 text-primary ring-1 ring-inset ring-primary/15" },
  ReceiptText: { icon: ReceiptText, cls: "bg-[color-mix(in_oklab,var(--chart-2)_14%,transparent)] text-[var(--chart-2)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--chart-2)_22%,transparent)]" },
  Wallet: { icon: Wallet, cls: "bg-positive/14 text-positive ring-1 ring-inset ring-positive/20" },
  TrendingUp: { icon: TrendingUp, cls: "bg-[color-mix(in_oklab,var(--chart-4)_15%,transparent)] text-[var(--chart-4)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--chart-4)_22%,transparent)]" },
  CalendarSync: { icon: CalendarSync, cls: "bg-warning-bg text-warning ring-1 ring-inset ring-warning/20" },
  Compass: { icon: Compass, cls: "bg-[color-mix(in_oklab,var(--chart-5)_14%,transparent)] text-[var(--chart-5)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--chart-5)_22%,transparent)]" },
  Bot: { icon: Bot, cls: "bg-info-bg text-info-text ring-1 ring-inset ring-info/20" },
  Settings: { icon: Settings, cls: "bg-muted text-foreground ring-1 ring-inset ring-border" },
};

const PAGE_ROUTE_ICON_KEY: Record<string, PageNavIcon> = {
  "/overview": "LayoutGrid",
  "/today": "LayoutGrid",
  "/ledger": "ReceiptText",
  "/accounts": "Wallet",
  "/balance": "Wallet",
  "/investments": "TrendingUp",
  "/recurring": "CalendarSync",
  "/subs": "CalendarSync",
  "/goals": "CalendarSync",
  "/planning": "Compass",
  "/categories": "Compass",
  "/agents": "Bot",
  "/settings": "Settings",
};

function resolvePageSquircle(route: string, pageIcon?: PageNavIcon): { icon: LucideIcon; cls: string } {
  const key = pageIcon ?? PAGE_ROUTE_ICON_KEY[route];
  return key ? PAGE_ICON_SQUIRCLE[key] : CATEGORY_SQUIRCLE.page;
}

const ACTION_SQUIRCLE: Record<string, { icon: LucideIcon; cls: string }> = {
  "cmd:open-agents": { icon: Bot, cls: "bg-primary/14 text-primary" },
  "cmd:create-agent-key": { icon: KeyRound, cls: "bg-positive/14 text-positive" },
  "action:quick-entry": { icon: Plus, cls: "bg-primary/14 text-primary" },
  "action:paste-quick-entry": { icon: ImagePlus, cls: "bg-positive/14 text-positive" },
  "action:import-csv": { icon: FileUp, cls: "bg-warning-bg text-warning" },
  "action:privacy-mask": { icon: Eye, cls: "bg-muted text-foreground" },
  "action:shortcuts": { icon: Keyboard, cls: "bg-[color-mix(in_oklab,var(--chart-2)_14%,transparent)] text-[var(--chart-2)]" },
  "cmd:toggle-dataset": { icon: Database, cls: "bg-warning-bg text-warning" },
  "cmd:open-accounts": { icon: Landmark, cls: "bg-positive/14 text-positive" },
  "cmd:cycle-theme": { icon: Palette, cls: "bg-[color-mix(in_oklab,var(--chart-3)_15%,transparent)] text-[var(--chart-3)]" },
  "cmd:open-fx": { icon: SlidersHorizontal, cls: "bg-primary/14 text-primary" },
  "cmd:open-account-switcher": { icon: Compass, cls: "bg-muted text-foreground" },
};

const CORE_QUICK_ACTION_IDS = new Set([
  "action:quick-entry", "action:paste-quick-entry", "action:import-csv",
  "action:privacy-mask", "action:shortcuts", "action:diagnostics",
]);
const CORE_QUICK_ACTIONS = SEARCH_COMMANDS.filter((c) => CORE_QUICK_ACTION_IDS.has(c.id));
const WORKSPACE_QUICK_COMMANDS = SEARCH_COMMANDS.filter((c) => !CORE_QUICK_ACTION_IDS.has(c.id));

function SquircleBadge({ icon: Icon, cls }: { icon: LucideIcon; cls: string }) {
  return (
    <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg", cls)} aria-hidden="true">
      <Icon className="size-3.5" strokeWidth={1.8} />
    </span>
  );
}

function QuickActionGlyph({ id }: { id: string }) {
  const spec = ACTION_SQUIRCLE[id] ?? { icon: Terminal, cls: "bg-muted text-foreground" };
  return <SquircleBadge icon={spec.icon} cls={spec.cls} />;
}

function ItemGlyph({ item }: { item: SearchItem }) {
  if (
    item.kind === "entry" ||
    item.kind === "subscription" ||
    item.kind === "account" ||
    ((item.kind === "asset" || item.kind === "liability") && item.merchantName)
  ) {
    return <BrandIcon merchant={item.merchantName} categoryId={item.categoryId} size="sm" decorative />;
  }
  if (item.kind === "page") {
    const pageSpec = resolvePageSquircle(item.route, item.pageIcon);
    return <SquircleBadge icon={pageSpec.icon} cls={pageSpec.cls} />;
  }
  if (item.kind === "command" && item.commandId) return <QuickActionGlyph id={item.commandId} />;
  const spec = CATEGORY_SQUIRCLE[item.kind];
  return <SquircleBadge icon={spec.icon} cls={spec.cls} />;
}

function InlineAttachmentPill({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <span
      data-testid="search-item-attachment-badge"
      title={`含 ${count} 份凭证`}
      className="num inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border-hairline bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
    >
      <Paperclip className="size-3" strokeWidth={1.75} aria-hidden="true" />
      {count}
    </span>
  );
}

function memoEntityRoute(memo: EntityMemo): { route: string; label: string; kind: SearchCategory; settingsAnchor?: string } {
  switch (memo.entity_type) {
    case "goal": return { route: "/goals", label: "目标", kind: "goal" };
    case "asset": return { route: "/balance", label: "资产负债", kind: "asset" };
    case "liability": return { route: "/balance", label: "资产负债", kind: "liability" };
    case "valuation": return { route: "/balance", label: "资产负债", kind: "asset" };
    case "account": return { route: "/settings", label: "账户", kind: "account", settingsAnchor: "settings-accounts" };
    case "subscription": return { route: "/subs", label: "订阅", kind: "subscription" };
    default: return { route: "/ledger", label: "账目", kind: "entry" };
  }
}

function buildRealGoalSearchItems(
  snapshots: readonly GoalSnapshot[],
  summaries?: Record<string, EntityAttachmentSummary>,
): SearchItem[] {
  return snapshots.map((g) => {
    const cur = g.currency || "CNY";
    const label = goalStatusLabel(g.status);
    const amountText = g.target_amount_minor != null ? money(g.target_amount_minor, cur, { whole: true }) : undefined;
    const summary = summaries?.[g.goal_id];
    const tone: SearchItem["statusTone"] =
      g.status === "active" || g.status === "achieved" || g.status === "converted"
        ? "positive"
        : g.status === "paused" || g.status === "draft"
          ? "warning"
          : "negative";
    return {
      id: `goal:${g.goal_id}`,
      kind: "goal",
      title: g.name,
      subtitle: [g.funds_needed_reason || `优先级 #${g.priority_rank}`, g.funds_needed_by ? `到位 ${g.funds_needed_by}` : null, label].filter(Boolean).join(" · "),
      keywords: [g.name, g.funds_needed_reason, g.status, label, cur, amountText].filter(Boolean).join(" "),
      route: "/goals",
      currency: cur,
      amountText,
      amountMinor: g.target_amount_minor,
      statusLabel: label,
      statusTone: tone,
      attachmentCount: summary?.count ?? 0,
      firstThumbLinkId: summary?.first_thumb_link_id || null,
    };
  });
}

function goalIdFromSearchItem(item: SearchItem | null): string {
  if (!item || item.kind !== "goal") return "";
  if (item.goal?.goal_id) return item.goal.goal_id;
  if (item.id.startsWith("goal:")) return item.id.slice(5);
  return item.id.startsWith("memo:goal:") ? item.id.slice(10) : "";
}

function buildPreviewRows(item: SearchItem, memo?: EntityMemo | null): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];
  if (memo) {
    rows.push({ label: "关联对象", value: memoEntityRoute(memo).label });
    if (memo.tags.length > 0) rows.push({ label: "标签", value: memo.tags.map((t) => `#${t}`).join(" ") });
    if (memo.order_no) rows.push({ label: "订单号", value: memo.order_no });
    if (memo.location) rows.push({ label: "地点", value: memo.location });
  } else if (item.kind === "entry" && item.entry) {
    rows.push(
      { label: "日期", value: item.entry.business_date },
      { label: "分类", value: item.entry.category_name || "未归类" },
      { label: "账户", value: item.entry.account_name || "—" },
      { label: "币种", value: item.entry.currency || "CNY" },
    );
  } else if (item.kind === "asset" && item.asset) {
    rows.push(
      { label: "资产大类", value: ASSET_CLASS_LABEL[item.asset.asset_class] ?? item.asset.asset_class },
      { label: "估值来源", value: VALUATION_SOURCE_LABEL[item.asset.valuation_source] ?? item.asset.valuation_source },
      { label: "币种", value: item.asset.currency || "CNY" },
    );
  } else if (item.kind === "liability" && item.liability) {
    rows.push(
      { label: "负债类型", value: LIABILITY_TYPE_LABEL[item.liability.type] ?? item.liability.type },
      { label: "接入状态", value: LINK_STATUS_LABEL[item.liability.link_status] ?? item.liability.link_status },
    );
    if (item.liability.due_on) rows.push({ label: "还款日", value: item.liability.due_on });
  } else if (item.kind === "goal") {
    if (item.goal?.funds_needed_by) rows.push({ label: "到位日", value: item.goal.funds_needed_by });
    if (item.amountText) rows.push({ label: "目标总额", value: item.amountText });
    rows.push({ label: "状态", value: item.statusLabel ?? "进行中" });
  } else if (item.kind === "account" && item.account) {
    rows.push(
      { label: "机构", value: item.account.institution || "未填写" },
      { label: "类型", value: accountTypeLabel(item.account.account_type) },
      { label: "币种", value: item.account.currency },
    );
    if (item.account.last4) rows.push({ label: "尾号", value: `···· ${item.account.last4}` });
  } else if (item.kind === "category" && item.managedCategory) {
    const k = item.managedCategory.kind;
    rows.push(
      { label: "方向", value: k === "income" ? "收入" : k === "transfer" ? "转账" : "支出" },
      { label: "标识", value: item.managedCategory.category_id },
    );
  } else if (item.kind === "command") {
    if (item.shortcut) rows.push({ label: "快捷键", value: item.shortcut });
    rows.push({ label: "动作", value: item.settingsAnchor ? "前往设置分区" : "立即执行" });
  } else {
    rows.push({ label: "目标视图", value: item.route });
  }
  return rows;
}

function SearchPreviewPanel({
  item, memo, dataset, thumbCache,
}: {
  item: SearchItem | null;
  memo?: EntityMemo | null;
  dataset: string;
  thumbCache: Map<string, string>;
}) {
  const entryId = item?.entry?.entry_id;
  const evidence = useLedgerRead(
    entryId && item?.attachmentCount ? JSON.stringify([dataset, entryId]) : null,
    () => listEntityEvidence("entry", entryId!, dataset),
  );
  const thumbLinkId =
    item?.firstThumbLinkId ??
    evidence.data?.find((f) => f.has_thumb)?.link_id ??
    evidence.data?.find((f) => f.mime_type.startsWith("image/"))?.link_id ??
    null;
  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    thumbLinkId ? thumbCache.get(`${dataset}:${thumbLinkId}`) ?? null : null,
  );
  const goalId = goalIdFromSearchItem(item);
  const isReal = dataset === "real";
  const [goalVision, setGoalVision] = useState<GoalVision>(() =>
    goalId ? (isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId)) : {},
  );

  useEffect(() => {
    if (!thumbLinkId) return setThumbUrl(null);
    const cacheKey = `${dataset}:${thumbLinkId}`;
    const cached = thumbCache.get(cacheKey);
    if (cached) return setThumbUrl(cached);
    let cancelled = false;
    setThumbUrl(null);
    readEntityEvidenceDataURL(thumbLinkId, true, dataset)
      .then((res) => {
        if (cancelled || !res?.data_url) return;
        thumbCache.set(cacheKey, res.data_url);
        setThumbUrl(res.data_url);
      })
      .catch(() => {
        if (!cancelled) setThumbUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [thumbLinkId, dataset, thumbCache]);

  useEffect(() => {
    if (!goalId) return setGoalVision({});
    const readVision = () => (isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId));
    setGoalVision(readVision());
    const unsub = subscribeGoalVision((ds, id) => {
      if (ds === (dataset || "default") && id === goalId) setGoalVision(readVision());
    });
    if (isReal) void rehydrateRealGoalVision(goalId);
    return unsub;
  }, [goalId, dataset, isReal]);

  if (!item) {
    return (
      <div data-testid="search-preview-panel" className="hidden w-60 shrink-0 flex-col justify-between border-l border-border/80 bg-muted/20 p-3.5 md:flex">
        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">实时预览</span>
          <p className="text-xs leading-relaxed text-muted-foreground">
            使用方向键或悬停选择账目、账户、资产、目标或命令，可在此预览详细字段与凭证缩略图。
          </p>
        </div>
        <div className="flex flex-col gap-1 border-t border-border/70 pt-2.5 text-[11px] text-muted-foreground">
          <span>前缀语法：</span>
          <span>@ 账户 · # 分类 · $ 外币 · ! 凭证 · &gt; 命令</span>
        </div>
      </div>
    );
  }

  const attachmentCount = item.attachmentCount ?? 0;
  const goalCover =
    item.kind === "goal" && !thumbLinkId
      ? resolveGoalCover(goalVision, { name: item.goal?.name ?? item.title, category: item.goal?.category, goalId })
      : null;
  const visionStory = item.kind === "goal" ? (goalVision.motto || (memo?.entity_type === "goal" ? memo.vision_story : "") || "").trim() : "";
  const rows = buildPreviewRows(item, memo);

  return (
    <div data-testid="search-preview-panel" className="hidden max-h-[min(54vh,23rem)] w-60 shrink-0 flex-col justify-between gap-2 overflow-y-auto border-l border-border/80 bg-muted/20 p-3.5 md:flex">
      <div className="flex flex-col gap-2.5">
        <div className="flex items-start justify-between gap-2">
          <ItemGlyph item={item} />
          <div className="flex flex-wrap items-center justify-end gap-1">
            {attachmentCount > 0 && (
              <Badge variant="secondary" data-testid="search-preview-attachment-badge" className="h-5 gap-1 px-1.5 text-[11px] font-normal">
                <Paperclip className="size-3" strokeWidth={1.75} aria-hidden="true" />
                含 {attachmentCount} 份凭证
              </Badge>
            )}
            <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{SEARCH_CATEGORY_LABEL[item.kind]}</Badge>
          </div>
        </div>

        {thumbLinkId ? (
          <div className="aspect-[16/10] w-full overflow-hidden rounded-lg border border-border/70 bg-muted">
            {thumbUrl ? <img src={thumbUrl} alt={`${item.title} 凭证缩略图`} className="size-full object-cover" data-testid="search-preview-thumb" /> : <Skeleton className="size-full" />}
          </div>
        ) : goalCover ? (
          <div className="aspect-[16/10] w-full overflow-hidden rounded-lg border border-border/70 bg-muted">
            <img src={goalCover.src} alt={goalCover.alt} className="size-full object-cover" data-testid="search-preview-goal-cover" />
          </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <h3 className="line-clamp-2 text-sm font-semibold text-foreground">{item.title}</h3>
          <p className="line-clamp-3 text-xs text-muted-foreground">{item.subtitle}</p>
          {visionStory && (
            <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground italic" data-testid="search-preview-vision-story">
              「{visionStory}」
            </p>
          )}
        </div>

        {(item.amountText || item.statusLabel) && (
          <div className="flex items-baseline justify-between gap-2 border-y border-border/70 py-2">
            <span className="num text-base font-semibold text-foreground">{item.amountText ?? "—"}</span>
            {item.statusLabel && (
              <span className={cn("text-[11px] font-medium", item.statusTone ? TONE_CLS[item.statusTone] : "text-muted-foreground")}>
                {item.statusLabel}
              </span>
            )}
          </div>
        )}

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className="num truncate text-right font-medium text-foreground">{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex items-center justify-between border-t border-border/70 pt-2.5 text-[11px] text-muted-foreground">
        <span>Enter {item.kind === "command" ? "执行" : "打开"}</span>
        <ArrowRight className="size-3" strokeWidth={1.75} aria-hidden="true" />
      </div>
    </div>
  );
}

function SearchCardItem({ item, onSelect }: { item: SearchItem; onSelect: (item: SearchItem) => void }) {
  const brand = item.merchantName ? resolveBrandCardTheme(item.merchantName) : null;
  const surfaceStyle = brand
    ? {
        backgroundColor: `color-mix(in oklab, ${brand.surfaceColor} 10%, var(--card))`,
        borderColor: `color-mix(in oklab, ${brand.surfaceColor} 24%, var(--border))`,
      }
    : undefined;

  return (
    <CommandItem
      value={item.id}
      onSelect={() => onSelect(item)}
      data-testid={`search-item-${item.id}`}
      style={surfaceStyle}
      className="flex h-auto min-h-24 flex-col items-stretch justify-between gap-2 rounded-xl border border-border-hairline bg-card p-3 transition-colors data-[selected=true]:ring-2 data-[selected=true]:ring-ring"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ItemGlyph item={item} />
          <span className="truncate text-sm font-semibold text-foreground">{item.title}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <InlineAttachmentPill count={item.attachmentCount} />
          {item.statusLabel && (
            <span className={cn("rounded-full border px-1.5 py-0.5 text-[11px] font-medium", TONE_PILL_CLS[item.statusTone ?? "neutral"])}>
              {item.statusLabel}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-end justify-between gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 text-xs text-muted-foreground">{item.subtitle}</span>
        {item.amountText && (
          <span className="num shrink-0 rounded-md border border-border-hairline bg-background/85 px-2 py-0.5 text-xs font-semibold text-foreground">
            {item.amountText}
          </span>
        )}
      </div>
    </CommandItem>
  );
}

function SearchListItem({ item, onSelect, showJump }: { item: SearchItem; onSelect: (item: SearchItem) => void; showJump?: boolean }) {
  return (
    <CommandItem
      value={item.id}
      onSelect={() => onSelect(item)}
      className={cn(showJump ? "min-h-10" : "min-h-11", "gap-2.5")}
      data-testid={`search-item-${item.id}`}
    >
      <ItemGlyph item={item} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{item.title}</span>
          <InlineAttachmentPill count={item.attachmentCount} />
        </div>
        <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
      </div>
      {showJump ? (
        <CommandShortcut className="inline-flex items-center gap-1 tracking-normal">
          <span>跳转</span>
          <ArrowRight className="size-3" strokeWidth={1.75} aria-hidden="true" />
        </CommandShortcut>
      ) : (
        <div className="flex shrink-0 flex-col items-end">
          {item.amountText && <span className="num text-sm font-medium text-foreground">{item.amountText}</span>}
          {item.statusLabel && (
            <span className={cn("text-[11px]", item.statusTone ? TONE_CLS[item.statusTone] : "text-muted-foreground")}>
              {item.statusLabel}
            </span>
          )}
        </div>
      )}
    </CommandItem>
  );
}

export interface GlobalSearchPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate?: (routePath: string) => void;
}

/** 多视图富图标全局搜索命令面板（⌘K / Ctrl+K）：支持「列表 | 卡片」双视图、品牌色卡片与 /agents 索引。 */
export function GlobalSearchPalette({ open, onOpenChange, onNavigate }: GlobalSearchPaletteProps) {
  const { info, profileId, scopeKey, version, setDataset } = useWorkspace();
  const { cycleTheme } = useTheme();
  const dataset = info?.dataset ?? "demo";
  const recentKey = profileId === "default" ? dataset : JSON.stringify([profileId ?? scopeKey, dataset]);
  const isDemo = dataset === "demo";
  const { items: accounts } = useAccounts(dataset, version);
  const { categories: managedCategories } = useCategories(dataset);
  const isMobile = useIsMobile();

  const [inputValue, setInputValue] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [viewStyle, setViewStyle] = useState<SearchViewStyle>(() => readSearchViewStyle());
  const [activeValue, setActiveValue] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [loadingData, setLoadingData] = useState(false);
  const [queryGeneration, bumpQuery] = useState(0);
  const [catalog, setCatalog] = useState<{
    rows: EntryRow[];
    subs: SearchItem[];
    recentRows: EntryRow[];
    assets: AssetValuation[];
    liabilities: Liability[];
    summaries: { goal: Record<string, EntityAttachmentSummary>; asset: Record<string, EntityAttachmentSummary>; liability: Record<string, EntityAttachmentSummary> };
    goals: Goal[];
    realGoals: GoalSnapshot[];
    asOf: string;
  }>({
    rows: [], subs: [], recentRows: [], assets: [], liabilities: [],
    summaries: { goal: {}, asset: {}, liability: {} }, goals: [], realGoals: [], asOf: "2026-11-30",
  });
  const [recentVisits, setRecentVisits] = useState<RecentVisitItem[]>(() => readRecentVisits(recentKey));
  const [selectedEntry, setSelectedEntry] = useState<EntryRow | null>(null);
  const [more, setMore] = useState<{ key: string; offset: number; matches: SearchItem[]; count: number; scanned: number } | null>(null);

  const thumbCacheRef = useRef<Map<string, string>>(new Map());
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const openingDetailRef = useRef(false);
  const loadedVersionRef = useRef<string | null>(null);

  const changeInput = (value: string) => {
    setInputValue(value);
    bumpQuery((n) => n + 1);
  };

  const ready = open && inputValue === debouncedQuery;
  const plan = useMemo(() => ledgerFastSearchPlan(debouncedQuery, scope), [debouncedQuery, scope]);
  const requestKey = JSON.stringify([scopeKey, scope, debouncedQuery, queryGeneration]);
  const previous = more?.key === requestKey ? more : null;
  const result = useLedgerRead(
    ready && plan ? JSON.stringify([requestKey, previous?.offset ?? 0]) : null,
    async () => {
      if (plan!.entryId) {
        const res = await Ledger.queryEntriesPage({ entry_ids: [plan!.entryId], page_size: 10 });
        return {
          rows: res.rows,
          total_count: res.total,
          has_more: false,
          used_fts: false,
          as_of: res.as_of,
        };
      }
      return Ledger.searchFast({
        ...plan!.request,
        offset: previous?.offset ?? 0,
      });
    },
  );
  const page = ready ? result.data : undefined;
  const entries = page?.rows ?? EMPTY_LEDGER_ROWS;

  const raw = debouncedQuery.trim();
  const memoQuery = raw.startsWith("#") ? raw.slice(1).trim() : raw;
  const memos = useLedgerRead(ready && memoQuery && !raw.startsWith(">") ? requestKey : null, async () =>
    (await searchEntityMemos(memoQuery, dataset)).slice(0, 8),
  );
  const memoEntryIds = (memos.data ?? [])
    .filter((m) => m.entity_type === "entry" || m.entity_type === "ledger_entry")
    .map((m) => m.entity_id);
  const memoRows = useLedgerRead(memoEntryIds.length ? JSON.stringify([requestKey, memoEntryIds]) : null, () =>
    Ledger.queryEntriesPage({ entry_ids: memoEntryIds, page_size: 8 }),
  );

  const handleOpenChange = useCallback((next: boolean) => {
    if (next) setSelectedEntry(null);
    onOpenChange(next);
  }, [onOpenChange]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openingDetailRef.current = false;
      setRecentVisits(readRecentVisits(recentKey));
    }
    wasOpenRef.current = open;
  }, [open, recentKey]);

  useEffect(() => {
    setRecentVisits(readRecentVisits(recentKey));
    loadedVersionRef.current = null;
  }, [dataset, version, recentKey]);

  useEffect(() => {
    if (!open || inputValue === debouncedQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(inputValue), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [inputValue, debouncedQuery, open]);

  useEffect(() => {
    if (!open) {
      changeInput("");
      setDebouncedQuery("");
      setScope("all");
      setActiveValue("");
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const cacheKey = `${dataset}:${version}`;
    if (loadedVersionRef.current === cacheKey) return;
    let alive = true;
    setLoadingData(true);

    const recentIds = readRecentVisits(recentKey).flatMap((item) => {
      const m = /^(?:entry:|memo:(?:ledger_entry|entry):)(.+)$/.exec(item.id);
      return m ? [m[1]!] : [];
    });
    const isReal = dataset === "real";
    void Promise.all([
      Ledger.queryEntriesPage({ page_size: 100 }).catch(() => null),
      recentIds.length ? Ledger.queryEntriesPage({ entry_ids: recentIds, page_size: 5 }).catch(() => null) : Promise.resolve(null),
      BalanceSheet.snapshot().catch(() => null),
      isReal ? Promise.resolve(null) : Planner.goals().catch(() => null),
      isReal ? Goals.listGoals({ status: "all", limit: 200 }).catch(() => null) : Promise.resolve(null),
      listSubscriptions(dataset).catch(() => []),
      isReal ? Attachments.listEntitySummaries("goal").catch(() => ({})) : Promise.resolve({}),
      isReal ? Attachments.listEntitySummaries("asset").catch(() => ({})) : Promise.resolve({}),
      isReal ? Attachments.listEntitySummaries("liability").catch(() => ({})) : Promise.resolve({}),
    ]).then(([entriesRes, recentPage, balanceRes, goalsRes, realGoalsRes, subscriptions, goalSummaries, assetSummaries, liabilitySummaries]) => {
      if (!alive) return;
      setCatalog({
        rows: entriesRes?.rows ?? [],
        subs: buildSavedSubscriptionSearchItems(subscriptions),
        recentRows: recentPage?.rows ?? [],
        assets: balanceRes?.assets ?? [],
        liabilities: balanceRes?.liabilities ?? [],
        summaries: { goal: goalSummaries, asset: assetSummaries, liability: liabilitySummaries },
        goals: goalsRes?.goals ?? [],
        realGoals: realGoalsRes?.items ?? [],
        asOf: (entriesRes?.as_of ?? info?.as_of ?? "2026-11-30").slice(0, 10),
      });
      loadedVersionRef.current = cacheKey;
      setLoadingData(false);
    });
    return () => {
      alive = false;
    };
  }, [open, dataset, version, info?.as_of, recentKey]);

  const allItems = useMemo<SearchItem[]>(() => {
    const derivedSubs = deriveSubscriptions(catalog.rows, {
      asOf: catalog.asOf,
      earliest: null,
      profiles: isDemo ? DEMO_PROFILES : [],
    }).subs;
    const subItems = new Map(buildSubscriptionSearchItems(derivedSubs).map((item) => [item.id, item]));
    for (const item of catalog.subs) subItems.set(item.id, item);
    return [
      ...buildCommandSearchItems(),
      ...buildAccountSearchItems(accounts),
      ...buildCategorySearchItems(managedCategories),
      ...buildAssetSearchItems(catalog.assets, catalog.summaries.asset),
      ...buildLiabilitySearchItems(catalog.liabilities, catalog.summaries.liability),
      ...buildPageSearchItems(),
      ...(isDemo ? buildGoalSearchItems(catalog.goals, catalog.summaries.goal) : buildRealGoalSearchItems(catalog.realGoals, catalog.summaries.goal)),
      ...subItems.values(),
      ...(previous?.matches ?? []),
      ...buildEntrySearchItems(entries),
    ];
  }, [accounts, managedCategories, catalog, entries, previous, isDemo]);

  const itemById = useMemo(
    () => new Map([...buildEntrySearchItems(catalog.recentRows), ...allItems].map((it) => [it.id, it])),
    [allItems, catalog.recentRows],
  );
  const pageItems = useMemo(() => allItems.filter((it) => it.kind === "page"), [allItems]);

  const isDebouncing = open && inputValue !== debouncedQuery;
  const isLoading = isDebouncing || result.loading || (Boolean(debouncedQuery) && (loadingData || memos.loading || memoRows.loading));
  const hasQuery = debouncedQuery.trim().length > 0;
  const queryPred = useMemo(() => parseSearchPredicates(debouncedQuery), [debouncedQuery]);
  const effectiveScope: SearchScope = queryPred.scopePrefix ?? scope;
  const showFilteredView = hasQuery || scope !== "all";

  const memoEntries = useMemo(() => {
    const entryMap = new Map([...(memoRows.data?.rows ?? []), ...entries].map((e) => [e.entry_id, e]));
    const accountMap = new Map(accounts.map((a) => [a.account_id, a]));
    const assetMap = new Map(catalog.assets.map((a) => [a.asset_id, a]));
    const liabilityMap = new Map(catalog.liabilities.map((l) => [l.liability_id, l]));
    const goalNameMap = new Map<string, string>(
      isDemo ? catalog.goals.map((g) => [g.goal_id, g.name]) : catalog.realGoals.map((g) => [g.goal_id, g.name]),
    );
    return (memos.data ?? [])
      .filter((m) => m.entity_type !== "venture" && m.entity_type !== "reimbursement")
      .map((memo) => {
        const linkedEntry = memo.entity_type === "entry" || memo.entity_type === "ledger_entry" ? entryMap.get(memo.entity_id) : undefined;
        const linkedAccount = memo.entity_type === "account" ? accountMap.get(memo.entity_id) : undefined;
        const linkedAsset = memo.entity_type === "asset" ? assetMap.get(memo.entity_id) : undefined;
        const linkedLiability = memo.entity_type === "liability" ? liabilityMap.get(memo.entity_id) : undefined;
        const meta = memoEntityRoute(memo);
        const summary =
          memo.entity_type === "goal"
            ? catalog.summaries.goal[memo.entity_id]
            : memo.entity_type === "asset"
              ? catalog.summaries.asset[memo.entity_id]
              : memo.entity_type === "liability"
                ? catalog.summaries.liability[memo.entity_id]
                : undefined;
        const details = [
          memo.tags.length > 0 ? memo.tags.map((t) => `#${t}`).join(" ") : null,
          memo.order_no ? `订单 ${memo.order_no}` : null,
          memo.location ? `地点 ${memo.location}` : null,
          memo.vision_story || memo.memo_markdown || null,
        ].filter(Boolean);
        const item: SearchItem = {
          id: `memo:${memo.entity_type}:${memo.entity_id}`,
          kind: linkedEntry ? "entry" : meta.kind,
          title:
            linkedEntry?.merchant_name?.trim() ||
            linkedAccount?.name ||
            linkedAsset?.name ||
            linkedLiability?.name ||
            (memo.entity_type === "goal" ? goalNameMap.get(memo.entity_id) : undefined) ||
            (memo.order_no ? `订单 ${memo.order_no}` : `${meta.label}备注`),
          subtitle: details.join(" · ") || `${meta.label} · ${memo.entity_id}`,
          keywords: "",
          route: meta.route,
          settingsAnchor: meta.settingsAnchor,
          merchantName: linkedEntry?.merchant_name ?? linkedAccount?.name,
          categoryId: linkedEntry?.category_id,
          attachmentCount: summary?.count ?? linkedEntry?.attachment_count ?? 0,
          firstThumbLinkId: summary?.first_thumb_link_id || null,
          entry: linkedEntry,
          account: linkedAccount,
          asset: linkedAsset,
          liability: linkedLiability,
          statusLabel: `${meta.label}备注`,
          statusTone: "info",
        };
        return { item, memo };
      });
  }, [memos.data, memoRows.data, entries, accounts, catalog, isDemo]);

  const memoByItemId = useMemo(() => new Map(memoEntries.map((m) => [m.item.id, m.memo])), [memoEntries]);
  const memoItemById = useMemo(() => new Map(memoEntries.map((m) => [m.item.id, m.item])), [memoEntries]);

  const groupedResults = useMemo(
    () =>
      showFilteredView && !isDebouncing
        ? searchGroupedItems(allItems, debouncedQuery, { scope }).map((group) =>
            group.kind === "entry"
              ? {
                  ...group,
                  totalMatches:
                    plan?.exactTotal && page
                      ? page.total_count
                      : group.totalMatches + (previous ? previous.count - previous.matches.length : 0),
                }
              : group,
          )
        : [],
    [allItems, debouncedQuery, scope, showFilteredView, isDebouncing, plan, page, previous],
  );

  const totalFound = useMemo(
    () => groupedResults.reduce((sum, g) => sum + g.totalMatches, 0) + memoEntries.length,
    [groupedResults, memoEntries.length],
  );

  const navigateTo = useCallback((routePath: string) => {
    if (onNavigate) onNavigate(routePath);
    else location.hash = routePath;
  }, [onNavigate]);

  const restoreOpenerFocus = useCallback(() => {
    const target = openerRef.current;
    setTimeout(() => {
      if (target?.isConnected) target.focus();
      else document.getElementById("main")?.focus();
    }, 0);
  }, []);

  const handleRunAction = useCallback((actionId: string) => {
    openingDetailRef.current = false;
    openerRef.current = null;
    onOpenChange(false);
    switch (actionId) {
      case "cmd:open-agents": return navigateTo("/agents");
      case "cmd:create-agent-key":
        navigateTo("/agents?tab=keys");
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("yunshu:open-create-agent-key")), 60);
        return;
      case "cmd:toggle-dataset": return void setDataset(dataset === "demo" ? "real" : "demo");
      case "cmd:open-accounts":
        sessionStorage.setItem("yunshu.settingsScrollTarget", "settings-accounts");
        return navigateTo("/settings");
      case "cmd:cycle-theme": return cycleTheme();
      case "cmd:open-fx":
        sessionStorage.setItem("yunshu.settingsScrollTarget", "settings-fx");
        return navigateTo("/settings");
      case "cmd:open-account-switcher": return void window.dispatchEvent(new CustomEvent(EVENT_OPEN_ACCOUNT_SWITCHER));
      case "action:quick-entry": {
        sessionStorage.setItem("yunshu.openCreate", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
        const cur = location.hash.replace(/^#/, "");
        if (cur !== "/today" && cur !== "/ledger") navigateTo("/ledger");
        return;
      }
      case "action:paste-quick-entry": {
        const isOnLedger = location.hash.replace(/^#\/?/, "") === "ledger";
        void readClipboardImageFile().then((f) => triggerPasteQuickEntry(f, isOnLedger, () => navigateTo("/ledger")));
        return;
      }
      case "action:import-csv":
        sessionStorage.setItem("yunshu.openImport", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_IMPORT));
        if (location.hash.replace(/^#/, "") !== "/ledger") navigateTo("/ledger");
        return;
      case "action:privacy-mask": return void window.dispatchEvent(new CustomEvent(EVENT_TOGGLE_PRIVACY));
      case "action:shortcuts": return void window.dispatchEvent(new CustomEvent(EVENT_OPEN_SHORTCUTS));
      case "action:diagnostics":
        sessionStorage.setItem("yunshu.settingsTab", "advanced");
        return navigateTo("/settings");
    }
  }, [onOpenChange, navigateTo, setDataset, dataset, cycleTheme]);

  const handleSelectItem = useCallback((item: SearchItem) => {
    if (item.kind === "command" && item.commandId) return handleRunAction(item.commandId);
    setRecentVisits(recordRecentVisit(item, recentKey));
    if (item.entry) {
      setCatalog((prev) => ({
        ...prev,
        recentRows: [item.entry!, ...prev.recentRows.filter((r) => r.entry_id !== item.entry!.entry_id)].slice(0, 5),
      }));
    }
    if (item.kind === "entry" && item.entry) {
      openingDetailRef.current = true;
      onOpenChange(false);
      setSelectedEntry(item.entry);
      return;
    }
    if (item.settingsAnchor) sessionStorage.setItem("yunshu.settingsScrollTarget", item.settingsAnchor);
    openingDetailRef.current = false;
    openerRef.current = null;
    onOpenChange(false);
    navigateTo(item.route);
  }, [recentKey, onOpenChange, navigateTo, handleRunAction]);

  const handleSelectRecent = useCallback((recent: RecentVisitItem) => {
    const liveItem = itemById.get(recent.id) ?? memoItemById.get(recent.id);
    if (liveItem) return handleSelectItem(liveItem);
    if (recent.id.startsWith("memo:entry:") || recent.id.startsWith("memo:ledger_entry:")) {
      const found = itemById.get(`entry:${recent.id.split(":").slice(2).join(":")}`)?.entry;
      if (found) {
        openingDetailRef.current = true;
        onOpenChange(false);
        setSelectedEntry(found);
        return;
      }
    }
    openingDetailRef.current = false;
    openerRef.current = null;
    onOpenChange(false);
    navigateTo(recent.route);
  }, [itemById, memoItemById, handleSelectItem, onOpenChange, navigateTo]);

  const previewItem = useMemo<SearchItem | null>(() => {
    if (isDebouncing) return null;
    if (activeValue) {
      const cleanId = activeValue.startsWith("recent:") ? activeValue.slice(7) : activeValue;
      const hit = itemById.get(cleanId) ?? memoItemById.get(cleanId);
      if (hit) return hit;
    }
    return showFilteredView ? groupedResults[0]?.items[0] ?? memoEntries[0]?.item ?? null : pageItems[0] ?? null;
  }, [activeValue, itemById, memoItemById, showFilteredView, groupedResults, memoEntries, pageItems, isDebouncing]);

  const previewMemo = previewItem ? memoByItemId.get(previewItem.id) ?? null : null;
  const isCardMode = viewStyle === "cards";

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          size="lg"
          className="top-[12vh] translate-y-0 overflow-hidden rounded-2xl border p-0 max-sm:top-0 max-sm:bottom-auto max-sm:rounded-t-none max-sm:rounded-b-2xl max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-0"
          showCloseButton={false}
          data-testid="global-search-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!openingDetailRef.current) restoreOpenerFocus();
          }}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>全局搜索与快速跳转</DialogTitle>
            <DialogDescription>检索账目、账户、分类、资产、命令、订阅、目标或 Agent 与连接</DialogDescription>
          </DialogHeader>

          <Command shouldFilter={false} loop value={activeValue} onValueChange={setActiveValue} className="rounded-2xl">
            <div className="flex items-center gap-2 border-b border-border/70 pr-2.5">
              <div className="min-w-0 flex-1">
                <CommandInput
                  value={inputValue}
                  onValueChange={changeInput}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) e.stopPropagation();
                  }}
                  placeholder={isMobile ? "搜商户、>500、待确认、有凭证、Agent…" : "搜商户、>500、待确认、有凭证、Agent 或 >命令…"}
                  aria-label="全局搜索输入框"
                  data-testid="global-search-input"
                />
              </div>

              <div role="group" aria-label="搜索结果展示样式" className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border-hairline bg-muted/70 p-0.5">
                {([
                  { id: "list" as const, label: "列表", icon: List, testId: "search-view-list" },
                  { id: "cards" as const, label: "卡片", icon: LayoutGrid, testId: "search-view-cards" },
                ] as const).map((mode) => {
                  const active = viewStyle === mode.id;
                  const Icon = mode.icon;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      aria-pressed={active}
                      data-active={active ? "true" : "false"}
                      data-testid={mode.testId}
                      onClick={() => setViewStyle(writeSearchViewStyle(mode.id))}
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
                        FOCUS_RING,
                        active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
                      <span className="max-sm:sr-only">{mode.label}</span>
                    </button>
                  );
                })}
              </div>

              {isMobile && (
                <button
                  type="button"
                  onClick={() => handleOpenChange(false)}
                  data-testid="global-search-cancel"
                  className={cn("h-9 shrink-0 rounded-md px-2 text-sm font-medium text-primary transition-colors active:bg-muted", FOCUS_RING)}
                >
                  取消
                </button>
              )}
            </div>

            <div data-testid="search-scope-pills" role="group" aria-label="检索作用域" className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/70 px-2.5 py-1.5">
              <div className="flex flex-wrap items-center gap-1">
                {SEARCH_SCOPES.map((s) => {
                  const active = effectiveScope === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={active}
                      data-testid={`search-scope-${s.id}`}
                      onClick={() => {
                        bumpQuery((n) => n + 1);
                        setScope(s.id);
                        if (queryPred.scopePrefix && s.id !== queryPred.scopePrefix) {
                          setInputValue("");
                          setDebouncedQuery("");
                        }
                      }}
                      className={cn(
                        "shrink-0 cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                        FOCUS_RING,
                        active
                          ? "border-primary/50 bg-primary/10 text-primary"
                          : "border-transparent bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
              <div className="hidden flex-wrap items-center gap-1 sm:flex" data-testid="search-ime-quick-chips">
                {(["大于500", "待确认", "有凭证", "外币"] as const).map((token) => (
                  <button
                    key={token}
                    type="button"
                    data-testid={`search-quick-chip-${token}`}
                    onClick={() => {
                      const next = inputValue.trim() ? `${inputValue.trim()} ${token}` : token;
                      changeInput(next);
                      setDebouncedQuery(next);
                    }}
                    className={cn("shrink-0 cursor-pointer rounded-full border border-border/70 bg-card px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/35 hover:text-foreground", FOCUS_RING)}
                  >
                    + {token}
                  </button>
                ))}
              </div>
            </div>

            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {isLoading
                ? `正在搜索「${inputValue.trim()}」…`
                : showFilteredView
                  ? totalFound > 0 ? `找到 ${totalFound} 条匹配结果` : `没有匹配「${debouncedQuery.trim()}」`
                  : "显示快速页面跳转与快捷命令"}
            </div>

            {isLoading && (
              <div className="flex flex-col gap-2 border-b border-border/70 px-3 py-2.5 text-xs text-muted-foreground" data-testid="global-search-loading" aria-busy="true">
                <span>{isDebouncing ? "正在检索…" : "正在加载账本与连接索引…"}</span>
                <div className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              </div>
            )}

            <div className="flex min-h-0">
              <CommandList className="max-h-[min(56vh,24rem)] flex-1">
                {!showFilteredView && !isDebouncing && (
                  <>
                    {recentVisits.length > 0 && (
                      <>
                        <CommandGroup heading="最近访问" data-testid="search-group-recent">
                          {recentVisits.map((r) => {
                            const spec = r.kind === "page" ? resolvePageSquircle(r.route) : CATEGORY_SQUIRCLE[r.kind];
                            return (
                              <CommandItem
                                key={`recent:${r.id}`}
                                value={`recent:${r.id}`}
                                onSelect={() => handleSelectRecent(r)}
                                className="min-h-10 gap-2.5"
                                data-testid={`search-recent-${r.id}`}
                              >
                                <SquircleBadge icon={spec.icon} cls={spec.cls} />
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <span className="truncate text-sm font-medium">{r.title}</span>
                                  <span className="truncate text-xs text-muted-foreground">{SEARCH_CATEGORY_LABEL[r.kind]} · {r.subtitle}</span>
                                </div>
                                {r.amountText && <span className="num shrink-0 text-xs font-medium text-foreground">{r.amountText}</span>}
                              </CommandItem>
                            );
                          })}
                        </CommandGroup>
                        <CommandSeparator />
                      </>
                    )}

                    <CommandGroup heading="页面跳转" data-testid="search-group-pages">
                      <div className={cn(isCardMode && "grid grid-cols-1 gap-2 p-1.5 sm:grid-cols-2")}>
                        {pageItems.map((item) =>
                          isCardMode ? (
                            <SearchCardItem key={item.id} item={item} onSelect={handleSelectItem} />
                          ) : (
                            <SearchListItem key={item.id} item={item} onSelect={handleSelectItem} showJump />
                          ),
                        )}
                      </div>
                    </CommandGroup>

                    <CommandSeparator />

                    {[
                      { heading: "快捷操作", testId: "search-group-actions", list: CORE_QUICK_ACTIONS },
                      { heading: "工作区与 Agent 命令", testId: "search-group-commands", list: WORKSPACE_QUICK_COMMANDS },
                    ].map((grp, idx) => (
                      <div key={grp.testId}>
                        {idx > 0 && <CommandSeparator />}
                        <CommandGroup heading={grp.heading} data-testid={grp.testId}>
                          {grp.list.map((action) => (
                            <CommandItem
                              key={action.id}
                              value={action.id}
                              onSelect={() => handleRunAction(action.id)}
                              className="min-h-10 gap-2.5"
                              data-testid={`search-item-${action.id}`}
                            >
                              <QuickActionGlyph id={action.id} />
                              <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-sm font-medium">{action.title}</span>
                                <span className="truncate text-xs text-muted-foreground">{action.subtitle}</span>
                              </div>
                              {action.shortcut && <CommandShortcut className="num tracking-normal">{action.shortcut}</CommandShortcut>}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </div>
                    ))}
                  </>
                )}

                {showFilteredView && !isDebouncing && (groupedResults.length > 0 || memoEntries.length > 0) && (
                  <>
                    {groupedResults.map((group, groupIdx) => (
                      <div key={group.kind}>
                        {groupIdx > 0 && <CommandSeparator />}
                        <CommandGroup
                          heading={
                            group.totalMatches > group.items.length
                              ? `${group.label}（显示前 ${group.items.length} / 共 ${group.totalMatches} 条）`
                              : `${group.label}（${group.totalMatches}）`
                          }
                          data-testid={`search-group-${group.kind}`}
                        >
                          <div
                            data-testid={isCardMode ? `search-cards-grid-${group.kind}` : undefined}
                            className={cn(isCardMode && "grid grid-cols-1 gap-2 p-1.5 sm:grid-cols-2")}
                          >
                            {group.items.map((item) =>
                              isCardMode ? (
                                <SearchCardItem key={item.id} item={item} onSelect={handleSelectItem} />
                              ) : (
                                <SearchListItem key={item.id} item={item} onSelect={handleSelectItem} />
                              ),
                            )}
                          </div>
                        </CommandGroup>
                      </div>
                    ))}

                    {memoEntries.length > 0 && (
                      <div>
                        {groupedResults.length > 0 && <CommandSeparator />}
                        <CommandGroup heading={`标签与结构化备注（${memoEntries.length}）`} data-testid="search-group-memos">
                          <div className={cn(isCardMode && "grid grid-cols-1 gap-2 p-1.5 sm:grid-cols-2")}>
                            {memoEntries.map(({ item }) =>
                              isCardMode ? (
                                <SearchCardItem key={item.id} item={item} onSelect={handleSelectItem} />
                              ) : (
                                <SearchListItem key={item.id} item={item} onSelect={handleSelectItem} />
                              ),
                            )}
                          </div>
                        </CommandGroup>
                      </div>
                    )}
                  </>
                )}

                {page?.has_more && !result.loading && (
                  <CommandItem
                    value="search:more"
                    onSelect={() => {
                      const group = groupedResults.find((g) => g.kind === "entry");
                      const scanned = (previous?.scanned ?? 0) + page.rows.length;
                      setMore({
                        key: requestKey,
                        offset: scanned,
                        matches: group?.items ?? [],
                        count: group?.totalMatches ?? 0,
                        scanned,
                      });
                    }}
                  >
                    继续检索账目（已检索 {(previous?.scanned ?? 0) + page.rows.length} / {page.total_count}）
                  </CommandItem>
                )}

                {result.error && (
                  <CommandItem value="search:retry" onSelect={result.reload}>
                    读取账目失败 · 重试
                  </CommandItem>
                )}

                {showFilteredView && !result.error && !page?.has_more && !isLoading && groupedResults.length === 0 && memoEntries.length === 0 && (
                  <div className="flex flex-col items-center gap-3 px-4 py-7 text-center" data-testid="search-empty-state">
                    <div className="flex flex-col gap-1">
                      <p className="text-sm font-medium text-foreground">
                        {debouncedQuery.trim() ? `没有匹配「${debouncedQuery.trim()}」` : "该作用域下暂无条目"}
                      </p>
                      <p className="text-xs text-muted-foreground">试试商户名、&gt;500、!pending、!凭证、@招行、#餐饮、$USD 或 &gt;agent。</p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-1.5" role="group" aria-label="推荐搜索词">
                      {SEARCH_SUGGESTIONS.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => {
                            setScope("all");
                            changeInput(s);
                            setDebouncedQuery(s);
                            document.querySelector<HTMLInputElement>('[data-testid="global-search-input"]')?.focus();
                          }}
                          className={cn("cursor-pointer rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-muted", FOCUS_RING)}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </CommandList>

              {!isCardMode && (
                <SearchPreviewPanel key={previewItem?.id} item={previewItem} memo={previewMemo} dataset={dataset} thumbCache={thumbCacheRef.current} />
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border/80 bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
              {isMobile ? (
                <span>轻点结果打开</span>
              ) : (
                <div className="flex items-center gap-3">
                  <span>↑↓ 选择</span>
                  <span>Enter 打开</span>
                  <span>Esc 关闭</span>
                </div>
              )}
              {!hasQuery && recentVisits.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRecentVisits(clearRecentVisits(recentKey))}
                  className={cn("cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:min-h-8 max-md:px-2", FOCUS_RING)}
                >
                  清空最近记录
                </button>
              ) : (
                <span className="num">{allItems.length} 条可检索项</span>
              )}
            </div>
          </Command>
        </DialogContent>
      </Dialog>

      <EntryDetailDrawer
        row={selectedEntry}
        allRows={entries}
        onClose={() => setSelectedEntry(null)}
        onClosed={() => {
          openingDetailRef.current = false;
          restoreOpenerFocus();
        }}
        onSelectEntry={(next) => setSelectedEntry(next)}
        onGoToLedger={() => {
          openerRef.current = null;
          setSelectedEntry(null);
          navigateTo("/ledger");
        }}
      />
    </>
  );
}
