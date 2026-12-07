import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Briefcase,
  Compass,
  CreditCard,
  Database,
  Eye,
  FileUp,
  History,
  ImagePlus,
  Keyboard,
  Landmark,
  Palette,
  Paperclip,
  Plus,
  Repeat,
  Scale,
  SlidersHorizontal,
  Tag,
  Target,
  Terminal,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Attachments,
  BalanceSheet,
  Goals,
  Importer,
  Ledger,
  Planner,
  Ventures as VenturesApi,
  type AssetValuation,
  type EntityAttachmentSummary,
  type EntityMemo,
  type EntryRow,
  type Goal,
  type GoalSnapshot,
  type Liability,
} from "@/mygo";
import {
  ASSET_CLASS_LABEL,
  LIABILITY_TYPE_LABEL,
  LINK_STATUS_LABEL,
  VALUATION_SOURCE_LABEL,
} from "@/components/yunshu/balance/balance-service";
import {
  loadGoalVision,
  readCachedRealGoalVision,
  rehydrateRealGoalVision,
  resolveGoalCover,
  subscribeGoalVision,
  type GoalVision,
} from "@/lib/goal-vision-presets";
import { goalStatusLabel } from "@/components/yunshu/goal";
import { money } from "@/lib/format";
import { listEntityEvidence, readEntityEvidenceDataURL, searchEntityMemos } from "@/components/yunshu/evidence";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { listSubscriptions } from "@/components/yunshu/subscription/subscription-service";
import { accountTypeLabel, useAccounts } from "@/components/yunshu/account";
import { createEntry, EntryDetailDrawer } from "@/components/yunshu/entry";
import { useCategories } from "@/lib/categories";
import { looksLikeQuickCapture, toCreateEntryRequest } from "@/lib/quick-capture";
import { EMPTY_LEDGER_ROWS, useLedgerRead } from "@/lib/ledger-page";
import { useWorkspace } from "@/lib/go";
import { isImeComposing } from "@/lib/ime";
import { useTheme } from "@/lib/theme";
import { useIsMobile } from "@/lib/use-mobile";
import { deriveSubscriptions, DEMO_PROFILES } from "@/lib/derive/subscriptions";
import { deriveAllVenturesOverview, useVentures, type VenturePnl } from "@/lib/ventures";
import {
  EVENT_OPEN_ACCOUNT_SWITCHER,
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  EVENT_OPEN_SHORTCUTS,
  EVENT_TOGGLE_PRIVACY,
  readClipboardImageFile,
  triggerPasteQuickEntry,
} from "@/lib/shortcuts";
import {
  buildAccountSearchItems,
  buildAssetSearchItems,
  buildCategorySearchItems,
  buildCommandSearchItems,
  buildEntrySearchItems,
  buildGoalSearchItems,
  buildLiabilitySearchItems,
  buildPageSearchItems,
  buildSubscriptionSearchItems,
  buildSavedSubscriptionSearchItems,
  buildVentureSearchItems,
  clearRecentVisits,
  ledgerSearchPlan,
  parseSearchPredicates,
  readRecentVisits,
  recordRecentVisit,
  SEARCH_CATEGORY_LABEL,
  SEARCH_COMMANDS,
  SEARCH_SCOPES,
  SEARCH_SUGGESTIONS,
  searchGroupedItems,
  type RecentVisitItem,
  type SearchCategory,
  type SearchItem,
  type SearchScope,
} from "@/lib/search";
import { cn } from "@/lib/utils";

const TONE_CLS: Record<NonNullable<SearchItem["statusTone"]>, string> = {
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  neutral: "text-muted-foreground",
  info: "text-info-text",
};

function ItemGlyph({ item }: { item: SearchItem }) {
  if (
    item.kind === "entry" ||
    item.kind === "subscription" ||
    item.kind === "account" ||
    ((item.kind === "asset" || item.kind === "liability") && item.merchantName)
  ) {
    return <BrandIcon merchant={item.merchantName} categoryId={item.categoryId} size="sm" decorative />;
  }
  const Icon =
    item.kind === "venture"
      ? Briefcase
      : item.kind === "goal"
        ? Target
        : item.kind === "asset"
          ? Scale
          : item.kind === "liability"
            ? CreditCard
            : item.kind === "category"
              ? Tag
              : item.kind === "command"
                ? Terminal
                : Compass;
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

function RecentGlyph({ kind }: { kind: SearchCategory }) {
  const Icon =
    kind === "venture"
      ? Briefcase
      : kind === "subscription"
        ? Repeat
        : kind === "goal"
          ? Target
          : kind === "asset"
            ? Scale
            : kind === "liability"
              ? CreditCard
              : kind === "account"
                ? Landmark
                : kind === "category"
                  ? Tag
                  : kind === "command"
                    ? Terminal
                    : kind === "page"
                      ? Compass
                      : History;
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

export interface GlobalSearchPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate?: (routePath: string) => void;
}

interface QuickActionSpec {
  id: string;
  title: string;
  subtitle: string;
  shortcut?: string;
  keywords: string;
  icon: "entry" | "paste" | "import" | "privacy" | "shortcuts" | "diagnostics" | "dataset" | "accounts" | "theme" | "fx" | "switcher";
}

const CORE_QUICK_ACTION_IDS = new Set([
  "action:quick-entry",
  "action:paste-quick-entry",
  "action:import-csv",
  "action:privacy-mask",
  "action:shortcuts",
  "action:diagnostics",
]);

function iconForAction(id: string): QuickActionSpec["icon"] {
  if (id === "action:quick-entry") return "entry";
  if (id === "action:paste-quick-entry") return "paste";
  if (id === "action:import-csv") return "import";
  if (id === "action:privacy-mask") return "privacy";
  if (id === "action:shortcuts") return "shortcuts";
  if (id === "cmd:toggle-dataset") return "dataset";
  if (id === "cmd:open-accounts") return "accounts";
  if (id === "cmd:cycle-theme") return "theme";
  if (id === "cmd:open-fx") return "fx";
  if (id === "cmd:open-account-switcher") return "switcher";
  return "diagnostics";
}

const CORE_QUICK_ACTIONS: QuickActionSpec[] = SEARCH_COMMANDS.filter((c) => CORE_QUICK_ACTION_IDS.has(c.id)).map((c) => ({
  ...c,
  icon: iconForAction(c.id),
}));

const WORKSPACE_QUICK_COMMANDS: QuickActionSpec[] = SEARCH_COMMANDS.filter((c) => !CORE_QUICK_ACTION_IDS.has(c.id)).map((c) => ({
  ...c,
  icon: iconForAction(c.id),
}));

function QuickActionGlyph({ kind }: { kind: QuickActionSpec["icon"] }) {
  const Icon =
    kind === "entry"
      ? Plus
      : kind === "paste"
        ? ImagePlus
        : kind === "import"
          ? FileUp
          : kind === "privacy"
            ? Eye
            : kind === "shortcuts"
              ? Keyboard
              : kind === "dataset"
                ? Database
                : kind === "accounts"
                  ? Landmark
                  : kind === "theme"
                    ? Palette
                    : kind === "fx"
                      ? SlidersHorizontal
                      : kind === "switcher"
                        ? Compass
                        : Terminal;
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

function memoEntityRoute(memo: EntityMemo): { route: string; label: string; settingsAnchor?: string } {
  switch (memo.entity_type) {
    case "goal":
      return { route: "/goals", label: "目标" };
    case "asset":
    case "liability":
      return { route: "/balance", label: "资产负债" };
    case "valuation":
      return { route: "/balance", label: "估值盘点" };
    case "account":
      return { route: "/settings", label: "账户", settingsAnchor: "settings-accounts" };
    case "reimbursement":
      return { route: "/ledger", label: "报销单" };
    case "venture":
      return { route: "/ventures", label: "事业" };
    case "subscription":
      return { route: "/subs", label: "订阅" };
    default:
      return { route: "/ledger", label: "账目" };
  }
}

function buildRealGoalSearchItems(
  snapshots: readonly GoalSnapshot[],
  summaries?: Record<string, EntityAttachmentSummary>,
): SearchItem[] {
  if (snapshots.length === 0) return [];
  const adapted: Goal[] = snapshots.map((g) => {
    const tier: Goal["feasibility"]["tier"] =
      g.status === "active" || g.status === "achieved" || g.status === "converted"
        ? "feasible"
        : g.status === "paused" || g.status === "draft"
          ? "tight"
          : "infeasible";
    const label = goalStatusLabel(g.status);
    const targetText =
      g.target_amount_minor != null
        ? money(g.target_amount_minor, g.currency || "CNY", { whole: true })
        : "";
    return {
      goal_id: g.goal_id,
      name: g.name,
      short_name: g.funds_needed_reason || `优先级 #${g.priority_rank}`,
      kind: "goal",
      category: g.status,
      currency: g.currency || "CNY",
      priority_rank: g.priority_rank,
      target_date: g.target_date,
      funds_needed_by: g.funds_needed_by,
      lead_reason: [g.funds_needed_reason, targetText, label].filter(Boolean).join(" "),
      date_flexibility: "flexible",
      max_delay_months: 0,
      target_amount_minor: g.target_amount_minor,
      price_minor: null,
      down_ratio: null,
      extra_costs: [],
      loan_plan: [],
      pace: { v_minor: 0, source: "manual" },
      progress: {
        saved_minor: 0,
        paid_minor: 0,
        total_minor: g.target_amount_minor ?? 0,
        need_minor: g.target_amount_minor ?? 0,
        remain_minor: g.target_amount_minor ?? 0,
        pct: 0,
        auto_inflow_minor: 0,
      },
      required_monthly: { n: 0, pmt_minor: 0, pmt_r2_minor: 0 },
      projected_date: g.target_date || null,
      late_months: null,
      required_return: null,
      urgency: null,
      feasibility: {
        tier,
        label,
        reasons: g.funds_needed_reason ? [g.funds_needed_reason] : [],
        levers: [],
        capacity_done: null,
        buy_date: null,
        avg_ratio: null,
        required_return_capacity: null,
        bucket: g.status,
      },
      post_purchase_health: null,
    };
  });
  const byId = new Map(snapshots.map((s) => [`goal:${s.goal_id}`, s]));
  return buildGoalSearchItems(adapted, summaries).map((item) => {
    const snap = byId.get(item.id);
    if (!snap) return item;
    const cur = snap.currency || "CNY";
    return {
      ...item,
      currency: cur,
      amountText:
        snap.target_amount_minor != null
          ? money(snap.target_amount_minor, cur, { whole: true })
          : undefined,
      amountMinor: snap.target_amount_minor,
    };
  });
}

function goalIdFromSearchItem(item: SearchItem | null): string {
  if (!item || item.kind !== "goal") return "";
  if (item.goal?.goal_id) return item.goal.goal_id;
  if (item.id.startsWith("goal:")) return item.id.slice(5);
  if (item.id.startsWith("memo:goal:")) return item.id.slice(10);
  return "";
}

function SearchPreviewPanel({
  item,
  memo,
  dataset,
  thumbCache,
}: {
  item: SearchItem | null;
  memo?: EntityMemo | null;
  dataset: string;
  thumbCache: Map<string, string>;
}) {
  const entryId = item?.entry?.entry_id;
  const evidence = useLedgerRead(entryId && item?.attachmentCount ? JSON.stringify([dataset, entryId]) : null,
    () => listEntityEvidence("entry", entryId!, dataset));
  const thumbLinkId = item?.firstThumbLinkId ?? evidence.data?.find(file => file.has_thumb)?.link_id ??
    evidence.data?.find(file => file.mime_type.startsWith("image/"))?.link_id ?? null;
  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    thumbLinkId ? thumbCache.get(`${dataset}:${thumbLinkId}`) ?? null : null,
  );

  const goalId = goalIdFromSearchItem(item);
  const isReal = dataset === "real";
  const [goalVision, setGoalVision] = useState<GoalVision>(() =>
    goalId ? (isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId)) : {},
  );

  useEffect(() => {
    if (!thumbLinkId) {
      setThumbUrl(null);
      return;
    }
    const cacheKey = `${dataset}:${thumbLinkId}`;
    const cached = thumbCache.get(cacheKey);
    if (cached) {
      setThumbUrl(cached);
      return;
    }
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
    if (!goalId) {
      setGoalVision({});
      return;
    }
    const readVision = () =>
      isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId);
    setGoalVision(readVision());
    const unsub = subscribeGoalVision((ds, id) => {
      if (ds === (dataset || "default") && id === goalId) {
        setGoalVision(readVision());
      }
    });
    if (isReal) {
      void rehydrateRealGoalVision(goalId);
    }
    return unsub;
  }, [goalId, dataset, isReal]);

  if (!item) {
    return (
      <div
        data-testid="search-preview-panel"
        className="hidden w-60 shrink-0 flex-col justify-between border-l border-border/80 bg-muted/20 p-3.5 md:flex"
      >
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
      ? resolveGoalCover(goalVision, {
          name: item.goal?.name ?? item.title,
          category: item.goal?.category,
          goalId,
        })
      : null;
  const visionStory =
    item.kind === "goal"
      ? (goalVision.motto || (memo?.entity_type === "goal" ? memo.vision_story : "") || "").trim()
      : "";

  const rows: Array<{ label: string; value: string }> = [];
  if (memo) {
    const meta = memoEntityRoute(memo);
    rows.push({ label: "关联对象", value: meta.label });
    if (memo.tags.length > 0) rows.push({ label: "标签", value: memo.tags.map((t) => `#${t}`).join(" ") });
    if (memo.order_no) rows.push({ label: "订单号", value: memo.order_no });
    if (memo.warranty_until) rows.push({ label: "质保到期", value: memo.warranty_until });
    if (memo.companion) rows.push({ label: "同行人", value: memo.companion });
    if (memo.location) rows.push({ label: "地点", value: memo.location });
  } else if (item.kind === "entry" && item.entry) {
    rows.push({ label: "日期", value: item.entry.business_date });
    rows.push({ label: "分类", value: item.entry.category_name || "未归类" });
    rows.push({ label: "账户", value: item.entry.account_name || "—" });
    rows.push({ label: "币种", value: item.entry.currency || "CNY" });
  } else if (item.kind === "asset" && item.asset) {
    rows.push({ label: "资产大类", value: ASSET_CLASS_LABEL[item.asset.asset_class] ?? item.asset.asset_class });
    rows.push({ label: "流动性", value: item.asset.liquidity || "—" });
    rows.push({ label: "估值来源", value: VALUATION_SOURCE_LABEL[item.asset.valuation_source] ?? item.asset.valuation_source });
    rows.push({ label: "币种", value: item.asset.currency || "CNY" });
  } else if (item.kind === "liability" && item.liability) {
    rows.push({ label: "负债类型", value: LIABILITY_TYPE_LABEL[item.liability.type] ?? item.liability.type });
    rows.push({ label: "接入状态", value: LINK_STATUS_LABEL[item.liability.link_status] ?? item.liability.link_status });
    if (item.liability.due_on) rows.push({ label: "还款日", value: item.liability.due_on });
    rows.push({ label: "币种", value: item.liability.currency || "CNY" });
  } else if (item.kind === "goal" && item.goal) {
    rows.push({ label: "到位日", value: item.goal.funds_needed_by });
    if (item.goal.target_amount_minor != null && item.goal.target_amount_minor > 0) {
      rows.push({
        label: "目标总额",
        value: money(item.goal.target_amount_minor, item.goal.currency || "CNY", { whole: true }),
      });
    }
    rows.push({ label: "状态", value: item.statusLabel ?? "进行中" });
  } else if (item.kind === "account" && item.account) {
    rows.push({ label: "机构", value: item.account.institution || "未填写" });
    rows.push({ label: "类型", value: accountTypeLabel(item.account.account_type) });
    rows.push({ label: "币种", value: item.account.currency });
    if (item.account.last4) rows.push({ label: "尾号", value: `···· ${item.account.last4}` });
  } else if (item.kind === "category" && item.managedCategory) {
    rows.push({ label: "收支方向", value: item.managedCategory.kind === "income" ? "收入" : item.managedCategory.kind === "transfer" ? "转账" : "支出" });
    rows.push({ label: "标识", value: item.managedCategory.category_id });
    rows.push({ label: "状态", value: item.managedCategory.status === "archived" ? "已归档" : "启用中" });
  } else if (item.kind === "command") {
    if (item.shortcut) rows.push({ label: "快捷键", value: item.shortcut });
    rows.push({ label: "动作", value: item.settingsAnchor ? "前往设置分区" : "立即执行" });
  } else {
    rows.push({ label: "目标视图", value: item.route });
    if (item.currency) rows.push({ label: "币种", value: item.currency });
  }

  return (
    <div
      data-testid="search-preview-panel"
      className="hidden max-h-[min(54vh,23rem)] w-60 shrink-0 flex-col justify-between gap-2 overflow-y-auto border-l border-border/80 bg-muted/20 p-3.5 md:flex"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-start justify-between gap-2">
          <ItemGlyph item={item} />
          <div className="flex flex-wrap items-center justify-end gap-1">
            {attachmentCount > 0 && (
              <Badge
                variant="secondary"
                data-testid="search-preview-attachment-badge"
                className="h-5 gap-1 px-1.5 text-[11px] font-normal"
              >
                <Paperclip className="size-3" strokeWidth={1.75} aria-hidden="true" />
                含 {attachmentCount} 份凭证
              </Badge>
            )}
            <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
              {SEARCH_CATEGORY_LABEL[item.kind]}
            </Badge>
          </div>
        </div>

        {thumbLinkId ? (
          <div className="aspect-[16/10] w-full overflow-hidden rounded-lg border border-border/70 bg-muted">
            {thumbUrl ? (
              <img
                src={thumbUrl}
                alt={`${item.title} 凭证缩略图`}
                className="size-full object-cover"
                data-testid="search-preview-thumb"
              />
            ) : (
              <Skeleton className="size-full" />
            )}
          </div>
        ) : goalCover ? (
          <div className="aspect-[16/10] w-full overflow-hidden rounded-lg border border-border/70 bg-muted">
            <img
              src={goalCover.src}
              alt={goalCover.alt}
              className="size-full object-cover"
              data-testid="search-preview-goal-cover"
            />
          </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <h3 className="line-clamp-2 text-sm font-semibold text-foreground">{item.title}</h3>
          <p className="line-clamp-3 text-xs text-muted-foreground">{item.subtitle}</p>
          {visionStory && (
            <p
              className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground italic"
              data-testid="search-preview-vision-story"
            >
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

const DEBOUNCE_MS = 150;

/**
 * 全局命令面板（⌘K / Ctrl+K）：
 * - 索引账目、账户、分类、资产、负债、命令、事业、订阅、目标、页面跳转十类对象
 * - 支持 Scope 过滤胶囊与前缀语法（@账户 / #分类 / $外币金额 / !状态凭证 / >命令）
 * - 桌面端右侧实时微预览面板（md+）
 */
export function GlobalSearchPalette({ open, onOpenChange, onNavigate }: GlobalSearchPaletteProps) {
  const { info, profileId, scopeKey, version, setDataset } = useWorkspace();
  const { cycleTheme } = useTheme();
  const dataset = info?.dataset ?? "demo";
  const recentKey = profileId === "default" ? dataset : JSON.stringify([profileId ?? scopeKey, dataset]);
  const isDemo = dataset === "demo";
  const demoVentures = useVentures();
  const { items: accounts } = useAccounts(dataset, version);
  const { categories: managedCategories } = useCategories(dataset);

  const [inputValue, setInputValue] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [activeValue, setActiveValue] = useState("");
  const isMobile = useIsMobile();
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [loadingData, setLoadingData] = useState(false);
  const [catalogRows, setCatalogRows] = useState<EntryRow[]>([]);
  const [subscriptionItems, setSubscriptionItems] = useState<SearchItem[]>([]);
  const [queryGeneration, bumpQuery] = useState(0);
  function changeInput(value: string) {
    setInputValue(value);
    bumpQuery(n => n + 1);
  }
  const ready = open && inputValue === debouncedQuery;
  const plan = useMemo(() => ledgerSearchPlan(debouncedQuery, scope), [debouncedQuery, scope]);
  const requestKey = JSON.stringify([scopeKey, scope, debouncedQuery, queryGeneration]);
  const [more, setMore] = useState<{ key: string; cursor: string; asOf: string; matches: SearchItem[]; count: number; scanned: number } | null>(null);
  const previous = more?.key === requestKey ? more : null;
  const result = useLedgerRead(ready && plan ? JSON.stringify([requestKey, previous?.cursor]) : null, () =>
    Ledger.queryEntriesPage({ ...plan!.query, cursor: previous?.cursor, as_of: previous?.asOf }));
  const page = ready ? result.data : undefined;
  const entries = page?.rows ?? EMPTY_LEDGER_ROWS;
  const [assets, setAssets] = useState<AssetValuation[]>([]);
  const [liabilities, setLiabilities] = useState<Liability[]>([]);
  const [attachmentSummaries, setAttachmentSummaries] = useState<{
    goal: Record<string, EntityAttachmentSummary>;
    asset: Record<string, EntityAttachmentSummary>;
    liability: Record<string, EntityAttachmentSummary>;
  }>({ goal: {}, asset: {}, liability: {} });
  const [goals, setGoals] = useState<Goal[]>([]);
  const [realGoals, setRealGoals] = useState<GoalSnapshot[]>([]);
  const [realVentures, setRealVentures] = useState<VenturePnl[]>([]);
  const [asOf, setAsOf] = useState("2026-11-30");
  const [recentRows, setRecentRows] = useState<EntryRow[]>([]);
  const [recentVisits, setRecentVisits] = useState<RecentVisitItem[]>(() => readRecentVisits(recentKey));
  const [selectedEntry, setSelectedEntry] = useState<EntryRow | null>(null);
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickFeedback, setQuickFeedback] = useState<string | null>(null);
  const thumbCacheRef = useRef<Map<string, string>>(new Map());

  const raw = debouncedQuery.trim();
  const memoQuery = raw.startsWith("#") ? raw.slice(1).trim() : raw;
  const memos = useLedgerRead(ready && memoQuery && !raw.startsWith(">") ? requestKey : null,
    async () => (await searchEntityMemos(memoQuery, dataset)).slice(0, 8));
  const memoMatches = memos.data;
  const memoEntryIds = (memoMatches ?? []).filter(m => m.entity_type === "entry" || m.entity_type === "ledger_entry").map(m => m.entity_id);
  const memoRows = useLedgerRead(memoEntryIds.length ? JSON.stringify([requestKey, memoEntryIds]) : null,
    () => Ledger.queryEntriesPage({ entry_ids: memoEntryIds, page_size: 8 }));
  const draft = useLedgerRead(ready && looksLikeQuickCapture(raw) ? requestKey : null,
    () => Importer.parseQuickCapture(raw, info?.as_of ?? new Date().toISOString()));
  const quickDraft = draft.data && draft.data.amount_minor > 0 ? draft.data : null;

  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const openingDetailRef = useRef(false);
  const loadedVersionRef = useRef<string | null>(null);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setSelectedEntry(null);
      }
      onOpenChange(next);
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openingDetailRef.current = false;
      setRecentVisits(readRecentVisits(recentKey));
    }
    wasOpenRef.current = open;
  }, [open, dataset]);

  useEffect(() => {
    setRecentVisits(readRecentVisits(recentKey));
    loadedVersionRef.current = null;
  }, [dataset, version]);

  useEffect(() => {
    if (!open) return;
    if (inputValue === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(inputValue);
    }, DEBOUNCE_MS);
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

    const recentIds = readRecentVisits(recentKey).flatMap(item => {
      const match = /^(?:entry:|memo:(?:ledger_entry|entry):)(.+)$/.exec(item.id);
      return match ? [match[1]!] : [];
    });
    const loadAll = async () => {
      const [
        entriesRes,
        recentPage,
        balanceRes,
        goalsRes,
        realGoalsRes,
        realVentureRes,
        subscriptions,
        goalSummaries,
        assetSummaries,
        liabilitySummaries,
      ] = await Promise.all([
        Ledger.queryEntriesPage({ page_size: 100 }).catch(() => null),
        recentIds.length ? Ledger.queryEntriesPage({ entry_ids: recentIds, page_size: 5 }).catch(() => null) : Promise.resolve(null),
        BalanceSheet.snapshot().catch(() => null),
        dataset === "real" ? Promise.resolve(null) : Planner.goals().catch(() => null),
        dataset === "real" ? Goals.listGoals({ status: "all", limit: 200 }).catch(() => null) : Promise.resolve(null),
        dataset === "real"
          ? Promise.all([
              VenturesApi.listVentures().catch(() => []),
              VenturesApi.venturePnLAll("2000-01-01", info?.as_of.slice(0, 10) ?? "2026-11-30").catch(() => null),
            ])
          : Promise.resolve(null),
        listSubscriptions(dataset).catch(() => []),
        dataset === "real" ? Attachments.listEntitySummaries("goal").catch(() => ({})) : Promise.resolve({}),
        dataset === "real" ? Attachments.listEntitySummaries("asset").catch(() => ({})) : Promise.resolve({}),
        dataset === "real" ? Attachments.listEntitySummaries("liability").catch(() => ({})) : Promise.resolve({}),
      ]);
      if (!alive) return;

      const nextEntries = entriesRes?.rows ?? [];
      const nextAsOf = (entriesRes?.as_of ?? info?.as_of ?? "2026-11-30").slice(0, 10);
      setCatalogRows(nextEntries);
      setSubscriptionItems(buildSavedSubscriptionSearchItems(subscriptions));
      setRecentRows(recentPage?.rows ?? []);
      setAssets(balanceRes?.assets ?? []);
      setLiabilities(balanceRes?.liabilities ?? []);
      setAttachmentSummaries({
        goal: goalSummaries,
        asset: assetSummaries,
        liability: liabilitySummaries,
      });
      setAsOf(nextAsOf);
      setGoals(goalsRes?.goals ?? []);
      setRealGoals(realGoalsRes?.items ?? []);

      if (realVentureRes) {
        const [records, summary] = realVentureRes;
        const pnlMap = new Map((summary?.items ?? []).map((item) => [item.venture_id, item]));
        setRealVentures(
          records.map((r) => {
            const p = pnlMap.get(r.venture_id);
            const rev = p?.revenue_minor ?? 0;
            const cost = p?.cost_minor ?? 0;
            const paybackRatio = p?.payback_bp != null ? p.payback_bp / 10000 : cost > 0 ? rev / cost : null;
            return {
              venture: {
                venture_id: r.venture_id,
                name: r.name,
                kind: (["content", "service", "product", "other"].includes(r.kind) ? r.kind : "other") as VenturePnl["venture"]["kind"],
                started_on: r.started_on,
                ended_on: r.ended_on,
                status: (["active", "paused", "ended"].includes(r.status) ? r.status : "active") as VenturePnl["venture"]["status"],
                revenue_target_minor: r.revenue_target_minor,
                notes: r.notes,
                created_at: r.created_at,
                output_unit: null,
                monthly_outputs: {},
              },
              links: [],
              as_of_month: nextAsOf.slice(0, 7),
              total_revenue_minor: rev,
              total_cost_minor: cost,
              total_net_minor: p?.net_minor ?? rev - cost,
              month_revenue_minor: rev,
              month_cost_minor: cost,
              month_net_minor: p?.net_minor ?? rev - cost,
              payback_ratio: paybackRatio,
              paid_back: paybackRatio != null && paybackRatio >= 1,
              projected_payback_month: null,
              projected_payback_reason: "",
              monthly: [],
              cost_breakdown: [],
              revenue_sources: [],
              current_output_count: null,
              unit_cost_minor: null,
              unit_revenue_minor: null,
              cost_share_range: null,
            };
          }),
        );
      } else {
        setRealVentures([]);
      }

      loadedVersionRef.current = cacheKey;
      setLoadingData(false);
    };

    void loadAll();
    return () => {
      alive = false;
    };
  }, [open, dataset, version, info?.as_of]);

  // 构造统一搜索索引（含账户、分类、资产、负债、命令、账目、事业、订阅、目标、页面）
  const allItems = useMemo<SearchItem[]>(() => {
    const commandItems = buildCommandSearchItems();
    const accountItems = buildAccountSearchItems(accounts);
    const categoryItems = buildCategorySearchItems(managedCategories);
    const assetItems = buildAssetSearchItems(assets, attachmentSummaries.asset);
    const liabilityItems = buildLiabilitySearchItems(liabilities, attachmentSummaries.liability);
    const pageItems = buildPageSearchItems();
    const entryItems = [...(previous?.matches ?? []), ...buildEntrySearchItems(entries)];
    const ventureItems = buildVentureSearchItems(
      isDemo ? deriveAllVenturesOverview(demoVentures.ventures, demoVentures.links).items : realVentures,
    );
    const derivedSubs = deriveSubscriptions(catalogRows, { asOf, earliest: null, profiles: isDemo ? DEMO_PROFILES : [] }).subs;
    const subItems = new Map(buildSubscriptionSearchItems(derivedSubs).map(item => [item.id, item]));
    for (const item of subscriptionItems) subItems.set(item.id, item);
    const goalItems = isDemo
      ? buildGoalSearchItems(goals, attachmentSummaries.goal)
      : buildRealGoalSearchItems(realGoals, attachmentSummaries.goal);

    return [
      ...commandItems,
      ...accountItems,
      ...categoryItems,
      ...assetItems,
      ...liabilityItems,
      ...pageItems,
      ...ventureItems,
      ...goalItems,
      ...subItems.values(),
      ...entryItems,
    ];
  }, [accounts, managedCategories, assets, liabilities, attachmentSummaries, entries, previous, isDemo, demoVentures.ventures, demoVentures.links, realVentures, asOf, catalogRows, subscriptionItems, goals, realGoals]);

  const itemById = useMemo(() => new Map([...buildEntrySearchItems(recentRows), ...allItems].map(it => [it.id, it])), [allItems, recentRows]);
  const pageItems = useMemo(() => allItems.filter((it) => it.kind === "page"), [allItems]);

  const isDebouncing = open && inputValue !== debouncedQuery;
  const isLoading = isDebouncing || result.loading || (!!debouncedQuery && (loadingData || memos.loading || memoRows.loading || draft.loading));
  const hasQuery = debouncedQuery.trim().length > 0;
  const queryPred = useMemo(() => parseSearchPredicates(debouncedQuery), [debouncedQuery]);
  const effectiveScope: SearchScope = queryPred.scopePrefix ?? scope;
  const showFilteredView = hasQuery || scope !== "all";

  const memoEntries = useMemo(() => {
    const entryMap = new Map([...(memoRows.data?.rows ?? []), ...entries].map(e => [e.entry_id, e]));
    const accountMap = new Map(accounts.map((a) => [a.account_id, a]));
    const assetMap = new Map(assets.map((a) => [a.asset_id, a]));
    const liabilityMap = new Map(liabilities.map((l) => [l.liability_id, l]));
    const goalNameMap = new Map<string, string>(
      isDemo
        ? goals.map((g) => [g.goal_id, g.name])
        : realGoals.map((g) => [g.goal_id, g.name]),
    );
    return (memoMatches ?? []).map((memo) => {
      const linkedEntry =
        memo.entity_type === "entry" || memo.entity_type === "ledger_entry"
          ? entryMap.get(memo.entity_id)
          : undefined;
      const linkedAccount = memo.entity_type === "account" ? accountMap.get(memo.entity_id) : undefined;
      const linkedAsset = memo.entity_type === "asset" ? assetMap.get(memo.entity_id) : undefined;
      const linkedLiability = memo.entity_type === "liability" ? liabilityMap.get(memo.entity_id) : undefined;
      const linkedGoalName = memo.entity_type === "goal" ? goalNameMap.get(memo.entity_id) : undefined;
      const meta = memoEntityRoute(memo);
      const summary =
        memo.entity_type === "entry" || memo.entity_type === "ledger_entry"
          ? undefined
          : memo.entity_type === "goal"
            ? attachmentSummaries.goal[memo.entity_id]
            : memo.entity_type === "asset"
              ? attachmentSummaries.asset[memo.entity_id]
              : memo.entity_type === "liability"
                ? attachmentSummaries.liability[memo.entity_id]
                : undefined;
      const tagSummary = memo.tags.map((t) => `#${t}`).join(" ");
      const detailParts = [
        tagSummary || null,
        memo.order_no ? `订单 ${memo.order_no}` : null,
        memo.companion ? `同行 ${memo.companion}` : null,
        memo.location ? `地点 ${memo.location}` : null,
        memo.vision_story || memo.memo_markdown || null,
      ].filter(Boolean);
      const item: SearchItem = {
        id: `memo:${memo.entity_type}:${memo.entity_id}`,
        kind: linkedEntry
          ? "entry"
          : memo.entity_type === "goal"
            ? "goal"
            : memo.entity_type === "account"
              ? "account"
              : memo.entity_type === "asset"
                ? "asset"
                : memo.entity_type === "liability"
                  ? "liability"
                  : memo.entity_type === "venture"
                    ? "venture"
                    : memo.entity_type === "subscription"
                      ? "subscription"
                      : "entry",
        title:
          linkedEntry?.merchant_name?.trim() ||
          linkedAccount?.name ||
          linkedAsset?.name ||
          linkedLiability?.name ||
          linkedGoalName ||
          (memo.order_no ? `订单 ${memo.order_no}` : `${meta.label}备注`),
        subtitle: detailParts.join(" · ") || `${meta.label} · ${memo.entity_id}`,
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
  }, [memoMatches, memoRows.data, entries, accounts, assets, liabilities, attachmentSummaries, isDemo, goals, realGoals]);

  const memoByItemId = useMemo(
    () => new Map(memoEntries.map((m) => [m.item.id, m.memo])),
    [memoEntries],
  );
  const memoItemById = useMemo(
    () => new Map(memoEntries.map((m) => [m.item.id, m.item])),
    [memoEntries],
  );

  const groupedResults = useMemo(
    () => showFilteredView && !isDebouncing ? searchGroupedItems(allItems, debouncedQuery, { scope }).map(group =>
      group.kind === "entry" ? { ...group, totalMatches: plan?.exactTotal && page ? page.total : group.totalMatches + (previous ? previous.count - previous.matches.length : 0) } : group) : [],
    [allItems, debouncedQuery, scope, showFilteredView, isDebouncing, plan, page, previous],
  );

  const totalFound = useMemo(
    () => groupedResults.reduce((sum, g) => sum + g.totalMatches, 0) + memoEntries.length,
    [groupedResults, memoEntries.length],
  );

  const navigateTo = useCallback(
    (routePath: string) => {
      if (onNavigate) onNavigate(routePath);
      else location.hash = routePath;
    },
    [onNavigate],
  );

  const restoreOpenerFocus = useCallback(() => {
    const target = openerRef.current;
    setTimeout(() => {
      if (target?.isConnected) target.focus();
      else document.getElementById("main")?.focus();
    }, 0);
  }, []);

  const handleRunAction = useCallback(
    (actionId: string) => {
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      if (actionId === "cmd:toggle-dataset") {
        void setDataset(dataset === "demo" ? "real" : "demo");
        return;
      }
      if (actionId === "cmd:open-accounts") {
        sessionStorage.setItem("yunshu.settingsScrollTarget", "settings-accounts");
        navigateTo("/settings");
        return;
      }
      if (actionId === "cmd:cycle-theme") {
        cycleTheme();
        return;
      }
      if (actionId === "cmd:open-fx") {
        sessionStorage.setItem("yunshu.settingsScrollTarget", "settings-fx");
        navigateTo("/settings");
        return;
      }
      if (actionId === "cmd:open-account-switcher") {
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_ACCOUNT_SWITCHER));
        return;
      }
      if (actionId === "action:quick-entry") {
        sessionStorage.setItem("yunshu.openCreate", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
        const cur = location.hash.replace(/^#/, "");
        if (cur !== "/today" && cur !== "/ledger") navigateTo("/ledger");
        return;
      }
      if (actionId === "action:paste-quick-entry") {
        const isOnLedger = location.hash.replace(/^#\/?/, "") === "ledger";
        void readClipboardImageFile().then((pastedFile) => {
          triggerPasteQuickEntry(pastedFile, isOnLedger, () => navigateTo("/ledger"));
        });
        return;
      }
      if (actionId === "action:import-csv") {
        sessionStorage.setItem("yunshu.openImport", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_IMPORT));
        if (location.hash.replace(/^#/, "") !== "/ledger") navigateTo("/ledger");
        return;
      }
      if (actionId === "action:privacy-mask") {
        window.dispatchEvent(new CustomEvent(EVENT_TOGGLE_PRIVACY));
        return;
      }
      if (actionId === "action:shortcuts") {
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_SHORTCUTS));
        return;
      }
      if (actionId === "action:diagnostics") {
        sessionStorage.setItem("yunshu.settingsTab", "advanced");
        navigateTo("/settings");
      }
    },
    [onOpenChange, navigateTo, setDataset, dataset, cycleTheme],
  );

  const handleSelectItem = useCallback(
    (item: SearchItem) => {
      if (item.kind === "command" && item.commandId) {
        handleRunAction(item.commandId);
        return;
      }
      setRecentVisits(recordRecentVisit(item, recentKey));
      if (item.entry) setRecentRows(rows => [item.entry!, ...rows.filter(r => r.entry_id !== item.entry!.entry_id)].slice(0, 5));
      if (item.kind === "entry" && item.entry) {
        openingDetailRef.current = true;
        onOpenChange(false);
        setSelectedEntry(item.entry);
        return;
      }
      if (item.settingsAnchor) {
        sessionStorage.setItem("yunshu.settingsScrollTarget", item.settingsAnchor);
        if (location.hash.replace(/^#/, "") === item.route) {
          const anchor = item.settingsAnchor;
          requestAnimationFrame(() => {
            document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
          });
        }
      }
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      navigateTo(item.route);
    },
    [recentKey, onOpenChange, navigateTo, handleRunAction],
  );

  const handleSelectRecent = useCallback(
    (recent: RecentVisitItem) => {
      const liveItem = itemById.get(recent.id) ?? memoItemById.get(recent.id);
      if (liveItem) {
        handleSelectItem(liveItem);
        return;
      }
      if (recent.id.startsWith("memo:entry:") || recent.id.startsWith("memo:ledger_entry:")) {
        const eid = recent.id.split(":").slice(2).join(":");
        const found = itemById.get("entry:" + eid)?.entry;
        if (found) {
          openingDetailRef.current = true;
          onOpenChange(false);
          setSelectedEntry(found);
          return;
        }
      }
      if (recent.id.startsWith("memo:account:")) {
        sessionStorage.setItem("yunshu.settingsScrollTarget", "settings-accounts");
      }
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      navigateTo(recent.route);
    },
    [itemById, memoItemById, entries, handleSelectItem, onOpenChange, navigateTo],
  );

  const handleSaveQuickDraft = useCallback(async () => {
    if (!quickDraft || quickDraft.amount_minor <= 0 || quickSaving) return;
    setQuickSaving(true);
    setQuickFeedback(null);
    try {
      await createEntry(toCreateEntryRequest(quickDraft), {
        dataset: info?.dataset,
        allRows: entries,
      });
      setQuickFeedback("已保存至「待确认」草稿队列，须人工确认后方计入统计。");
      changeInput("");
      setDebouncedQuery("");
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      navigateTo("/ledger");
    } catch (err) {
      setQuickFeedback(err instanceof Error ? err.message : "快速记账创建草稿失败");
    } finally {
      setQuickSaving(false);
    }
  }, [quickDraft, quickSaving, info?.dataset, entries, onOpenChange, navigateTo]);

  const previewItem = useMemo<SearchItem | null>(() => {
    if (isDebouncing) return null;
    if (activeValue) {
      const cleanId = activeValue.startsWith("recent:") ? activeValue.slice(7) : activeValue;
      const hit = itemById.get(cleanId) ?? memoItemById.get(cleanId);
      if (hit) return hit;
    }
    if (showFilteredView) {
      return groupedResults[0]?.items[0] ?? memoEntries[0]?.item ?? null;
    }
    return pageItems[0] ?? null;
  }, [activeValue, itemById, memoItemById, showFilteredView, groupedResults, memoEntries, pageItems, isDebouncing]);

  const previewMemo = useMemo<EntityMemo | null>(
    () => (previewItem ? memoByItemId.get(previewItem.id) ?? null : null),
    [previewItem, memoByItemId],
  );

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          size="lg"
          className="top-[14vh] translate-y-0 overflow-hidden rounded-xl border p-0 max-sm:top-0 max-sm:bottom-auto max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-0 max-sm:rounded-t-none max-sm:rounded-b-2xl max-sm:data-open:slide-in-from-top-10 max-sm:data-closed:slide-out-to-top-10"
          showCloseButton={false}
          data-testid="global-search-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!openingDetailRef.current) {
              restoreOpenerFocus();
            }
          }}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>全局搜索与快速跳转</DialogTitle>
            <DialogDescription>检索账目、账户、分类、命令、事业、订阅、目标或跳转到指定页面</DialogDescription>
          </DialogHeader>
          <Command
            shouldFilter={false}
            loop
            value={activeValue}
            onValueChange={setActiveValue}
            className="rounded-xl"
          >
            {isMobile ? (
              <div className="flex items-center gap-1 pr-2">
                <div className="min-w-0 flex-1">
                  <CommandInput
                    value={inputValue}
                    onValueChange={changeInput}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) e.stopPropagation();
                    }}
                    placeholder="搜商户、大于500、待确认、有凭证、命令…"
                    aria-label="全局搜索输入框"
                    data-testid="global-search-input"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenChange(false)}
                  data-testid="global-search-cancel"
                  className="mt-1 h-10 shrink-0 rounded-md px-2 text-sm font-medium text-primary transition-colors active:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  取消
                </button>
              </div>
            ) : (
              <CommandInput
                value={inputValue}
                onValueChange={changeInput}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) e.stopPropagation();
                }}
                placeholder="搜商户、大于500、待确认、有凭证、命令…（中文输入法直输）"
                aria-label="全局搜索输入框"
                data-testid="global-search-input"
              />
            )}

            {/* 作用域筛选胶囊 + 中文免符号快捷筛选 */}
            <div
              data-testid="search-scope-pills"
              role="group"
              aria-label="检索作用域"
              className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/70 px-2.5 py-1.5"
            >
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
                        bumpQuery(n => n + 1);
                        setScope(s.id);
                        if (queryPred.scopePrefix && s.id !== queryPred.scopePrefix) {
                          setInputValue("");
                          setDebouncedQuery("");
                        }
                      }}
                      className={cn(
                        "shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                {(
                  [
                    { label: "大于500", token: "大于500" },
                    { label: "待确认", token: "待确认" },
                    { label: "有凭证", token: "有凭证" },
                    { label: "外币", token: "外币" },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.token}
                    type="button"
                    data-testid={`search-quick-chip-${chip.token}`}
                    onClick={() => {
                      const next = inputValue.trim() ? `${inputValue.trim()} ${chip.token}` : chip.token;
                      changeInput(next);
                      setDebouncedQuery(next);
                    }}
                    className="shrink-0 rounded-full border border-border/70 bg-card px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/35 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    + {chip.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {isLoading
                ? `正在搜索「${inputValue.trim()}」…`
                : showFilteredView
                  ? totalFound > 0
                    ? `找到 ${totalFound} 条匹配结果`
                    : `没有匹配「${debouncedQuery.trim()}」`
                  : recentVisits.length > 0
                    ? `显示最近访问的 ${recentVisits.length} 条记录和页面跳转`
                    : "显示快速页面跳转"}
            </div>

            {isLoading && (
              <div
                className="flex flex-col gap-2 border-b border-border/70 px-3 py-2.5 text-xs text-muted-foreground"
                data-testid="global-search-loading"
                aria-busy="true"
              >
                <span>{isDebouncing ? "正在检索…" : "正在加载账本与规划索引…"}</span>
                <div className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              </div>
            )}

            <div className="flex min-h-0">
              <CommandList className="max-h-[min(54vh,23rem)] flex-1">
                {quickFeedback && (
                  <div role="status" className="border-b border-border/70 px-3 py-2 text-xs text-foreground">
                    {quickFeedback}
                  </div>
                )}

                {hasQuery && !isLoading && quickDraft && (
                  <>
                    <CommandGroup heading="快速记账预览（存为待确认草稿）" data-testid="search-group-quick-capture">
                      <CommandItem
                        value={`quick-capture:${quickDraft.input}`}
                        onSelect={() => void handleSaveQuickDraft()}
                        disabled={quickSaving}
                        className="min-h-11 gap-2.5"
                        data-testid="search-quick-capture-commit"
                      >
                        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-foreground">
                          <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm font-medium">
                            {quickDraft.merchant_name ?? "快捷记账"} · {quickDraft.business_date}
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {quickDraft.direction === "income" ? "收入" : quickDraft.direction === "refund" ? "退款" : "支出"}
                            {quickDraft.category_id ? ` · ${quickDraft.category_id}` : ""}
                            {quickDraft.warnings.length > 0 ? ` · ${quickDraft.warnings[0]}` : " · 仅存为待确认草稿"}
                          </span>
                        </div>
                        <MoneyCell
                          minor={quickDraft.amount_minor}
                          currency={quickDraft.currency || "CNY"}
                          direction={quickDraft.direction as "expense" | "income" | "refund"}
                          className="text-sm font-medium"
                        />
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator />
                  </>
                )}

                {/* 1. 无检索词且全部作用域：置顶最近访问 + 页面跳转 + 核心快捷操作(5) + 工作区命令 */}
                {!showFilteredView && !isDebouncing && (
                  <>
                    {recentVisits.length > 0 && (
                      <CommandGroup heading="最近访问" data-testid="search-group-recent">
                        {recentVisits.map((r) => (
                          <CommandItem
                            key={`recent:${r.id}`}
                            value={`recent:${r.id}`}
                            onSelect={() => handleSelectRecent(r)}
                            className="min-h-10 gap-2.5"
                            data-testid={`search-recent-${r.id}`}
                          >
                            <RecentGlyph kind={r.kind} />
                            <div className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate text-sm font-medium">{r.title}</span>
                              <span className="truncate text-xs text-muted-foreground">
                                {SEARCH_CATEGORY_LABEL[r.kind]} · {r.subtitle}
                              </span>
                            </div>
                            {r.amountText && (
                              <span className="num shrink-0 text-xs font-medium text-foreground">{r.amountText}</span>
                            )}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    )}

                    {recentVisits.length > 0 && <CommandSeparator />}

                    <CommandGroup heading="页面跳转" data-testid="search-group-pages">
                      {pageItems.map((item) => (
                        <CommandItem
                          key={item.id}
                          value={item.id}
                          onSelect={() => handleSelectItem(item)}
                          className="min-h-10 gap-2.5"
                          data-testid={`search-item-${item.id}`}
                        >
                          <ItemGlyph item={item} />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm font-medium">{item.title}</span>
                            <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
                          </div>
                          <CommandShortcut className="inline-flex items-center gap-1 tracking-normal">
                            <span>跳转</span>
                            <ArrowRight className="size-3" strokeWidth={1.75} aria-hidden="true" />
                          </CommandShortcut>
                        </CommandItem>
                      ))}
                    </CommandGroup>

                    <CommandSeparator />

                    <CommandGroup heading="快捷操作" data-testid="search-group-actions">
                      {CORE_QUICK_ACTIONS.map((action) => (
                        <CommandItem
                          key={action.id}
                          value={action.id}
                          onSelect={() => handleRunAction(action.id)}
                          className="min-h-10 gap-2.5"
                          data-testid={`search-item-${action.id}`}
                        >
                          <QuickActionGlyph kind={action.icon} />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm font-medium">{action.title}</span>
                            <span className="truncate text-xs text-muted-foreground">{action.subtitle}</span>
                          </div>
                          {action.shortcut && (
                            <CommandShortcut className="num tracking-normal">{action.shortcut}</CommandShortcut>
                          )}
                        </CommandItem>
                      ))}
                    </CommandGroup>

                    <CommandSeparator />

                    <CommandGroup heading="工作区与系统命令" data-testid="search-group-commands">
                      {WORKSPACE_QUICK_COMMANDS.map((action) => (
                        <CommandItem
                          key={action.id}
                          value={action.id}
                          onSelect={() => handleRunAction(action.id)}
                          className="min-h-10 gap-2.5"
                          data-testid={`search-item-${action.id}`}
                        >
                          <QuickActionGlyph kind={action.icon} />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm font-medium">{action.title}</span>
                            <span className="truncate text-xs text-muted-foreground">{action.subtitle}</span>
                          </div>
                          {action.shortcut && (
                            <CommandShortcut className="num tracking-normal">{action.shortcut}</CommandShortcut>
                          )}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </>
                )}

                {/* 2. 有搜索词或选定作用域：分组展示 */}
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
                          {group.items.map((item) => (
                            <CommandItem
                              key={item.id}
                              value={item.id}
                              onSelect={() => handleSelectItem(item)}
                              className="min-h-11 gap-2.5"
                              data-testid={`search-item-${item.id}`}
                            >
                              <ItemGlyph item={item} />
                              <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-sm font-medium">{item.title}</span>
                                <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
                              </div>
                              <div className="flex shrink-0 flex-col items-end">
                                {item.amountText ? (
                                  <span className="num text-sm font-medium text-foreground">{item.amountText}</span>
                                ) : null}
                                {item.statusLabel ? (
                                  <span
                                    className={cn(
                                      "text-[11px]",
                                      item.statusTone ? TONE_CLS[item.statusTone] : "text-muted-foreground",
                                    )}
                                  >
                                    {item.statusLabel}
                                  </span>
                                ) : null}
                              </div>
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </div>
                    ))}

                    {memoEntries.length > 0 && (
                      <div>
                        {groupedResults.length > 0 && <CommandSeparator />}
                        <CommandGroup
                          heading={`标签与结构化备注（${memoEntries.length}）`}
                          data-testid="search-group-memos"
                        >
                          {memoEntries.map(({ item }) => (
                            <CommandItem
                              key={item.id}
                              value={item.id}
                              onSelect={() => handleSelectItem(item)}
                              className="min-h-11 gap-2.5"
                              data-testid={`search-item-${item.id}`}
                            >
                              <ItemGlyph item={item} />
                              <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-sm font-medium">{item.title}</span>
                                <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
                              </div>
                              {item.statusLabel ? (
                                <span className="shrink-0 text-[11px] text-info-text">{item.statusLabel}</span>
                              ) : null}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </div>
                    )}
                  </>
                )}

                {/* 3. 空结果 + 建议 */}
                {page?.next_cursor && !result.loading && <CommandItem value="search:more" onSelect={() => {
                  const group = groupedResults.find(g => g.kind === "entry");
                  setMore({ key: requestKey, cursor: page.next_cursor!, asOf: page.as_of, matches: group?.items ?? [],
                    count: group?.totalMatches ?? 0, scanned: (previous?.scanned ?? 0) + page.rows.length });
                }}>
                  继续检索账目（已检索 {(previous?.scanned ?? 0) + page.rows.length} / {page.total}）
                </CommandItem>}
                {result.error && <CommandItem value="search:retry" onSelect={result.reload}>读取账目失败 · 重试</CommandItem>}
                {showFilteredView && !result.error && !page?.next_cursor && !isLoading && !quickDraft && groupedResults.length === 0 && memoEntries.length === 0 && (
                  <div className="flex flex-col items-center gap-3 px-4 py-7 text-center" data-testid="search-empty-state">
                    <div className="flex flex-col gap-1">
                      <p className="text-sm font-medium text-foreground">
                        {debouncedQuery.trim() ? `没有匹配「${debouncedQuery.trim()}」` : "该作用域下暂无条目"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        试试商户名、&gt;500、!pending、!凭证、@招行、#餐饮、$USD 或 &gt;切换。
                      </p>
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
                          className="rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </CommandList>

              <SearchPreviewPanel
                key={previewItem?.id}
                item={previewItem}
                memo={previewMemo}
                dataset={dataset}
                thumbCache={thumbCacheRef.current}
              />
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
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-8 max-md:px-2"
                >
                  清空最近记录
                </button>
              ) : (
                <span className="num">
                  {allItems.length} 条可检索项
                </span>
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
