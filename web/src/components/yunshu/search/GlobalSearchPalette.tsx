import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Briefcase,
  Compass,
  Eye,
  FileUp,
  History,
  Keyboard,
  Plus,
  Repeat,
  Target,
  Terminal,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Importer,
  Ledger,
  Planner,
  Ventures as VenturesApi,
  type EntryRow,
  type Goal,
  type QuickCaptureDraft,
} from "@/mygo";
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
import { createEntry, EntryDetailDrawer } from "@/components/yunshu/entry";
import { looksLikeQuickCapture, toCreateEntryRequest } from "@/lib/quick-capture";
import { useWorkspace } from "@/lib/go";
import { useIsMobile } from "@/lib/use-mobile";
import { deriveSubscriptions, DEMO_PROFILES } from "@/lib/derive/subscriptions";
import { deriveAllVenturesOverview, useVentures, type VenturePnl } from "@/lib/ventures";
import {
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  EVENT_OPEN_SHORTCUTS,
  EVENT_TOGGLE_PRIVACY,
} from "@/lib/shortcuts";
import {
  buildEntrySearchItems,
  buildGoalSearchItems,
  buildPageSearchItems,
  buildSubscriptionSearchItems,
  buildVentureSearchItems,
  clearRecentVisits,
  readRecentVisits,
  recordRecentVisit,
  SEARCH_CATEGORY_LABEL,
  SEARCH_SUGGESTIONS,
  searchGroupedItems,
  type RecentVisitItem,
  type SearchCategory,
  type SearchItem,
} from "@/lib/search";
import { cn } from "@/lib/utils";

const TONE_CLS: Record<NonNullable<SearchItem["statusTone"]>, string> = {
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  neutral: "text-muted-foreground",
  info: "text-info-text",
};

function CategoryGlyph({ item }: { item: SearchItem }) {
  if (item.kind === "entry" || item.kind === "subscription") {
    return <BrandIcon merchant={item.merchantName} categoryId={item.categoryId} size="sm" decorative />;
  }
  if (item.kind === "venture") {
    return (
      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <Briefcase className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      </span>
    );
  }
  if (item.kind === "goal") {
    return (
      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <Target className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
      <Compass className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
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
  icon: "entry" | "import" | "privacy" | "shortcuts" | "diagnostics";
}

const QUICK_ACTIONS: QuickActionSpec[] = [
  {
    id: "action:quick-entry",
    title: "新建记账",
    subtitle: "打开记一笔表单（不跳过待确认与审计）",
    shortcut: "⌘N",
    keywords: "新建 记一笔 记账 create entry new",
    icon: "entry",
  },
  {
    id: "action:import-csv",
    title: "导入 CSV 账单",
    subtitle: "支持微信、支付宝、招商银行账单自动识别",
    shortcut: "⌘I",
    keywords: "导入 csv 账单 微信 支付宝 招行 import",
    icon: "import",
  },
  {
    id: "action:privacy-mask",
    title: "切换隐私遮罩",
    subtitle: "隐藏或恢复所有页面金额显示",
    shortcut: "⌘⇧P",
    keywords: "隐私 遮罩 隐藏 金额 mask privacy eye",
    icon: "privacy",
  },
  {
    id: "action:shortcuts",
    title: "快捷键参考",
    subtitle: "查看导航、分拣与图表抽屉键盘快捷键",
    shortcut: "?",
    keywords: "快捷键 键盘 帮助 shortcut help",
    icon: "shortcuts",
  },
  {
    id: "action:diagnostics",
    title: "诊断与运行日志",
    subtitle: "前往设置 → 高级查看脱敏结构化日志与审计链",
    keywords: "诊断 日志 审计 导出 diagnostics logs audit",
    icon: "diagnostics",
  },
];

function QuickActionGlyph({ kind }: { kind: QuickActionSpec["icon"] }) {
  const Icon =
    kind === "entry"
      ? Plus
      : kind === "import"
        ? FileUp
        : kind === "privacy"
          ? Eye
          : kind === "shortcuts"
            ? Keyboard
            : Terminal;
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

const DEBOUNCE_MS = 150;

/**
 * 全局命令面板（⌘K / Ctrl+K）：
 * 支持账目、事业、订阅、目标、页面跳转五类分组检索；
 * 150ms 防抖与加载状态、最近访问 5 条置顶、空态建议、键盘全可达与焦点精确归还；
 * 点击账目直接打开复用 ChartDetailSheet 的详情抽屉。
 */
export function GlobalSearchPalette({ open, onOpenChange, onNavigate }: GlobalSearchPaletteProps) {
  const { info, version } = useWorkspace();
  const dataset = info?.dataset ?? "demo";
  const isDemo = dataset === "demo";
  const demoVentures = useVentures();

  const [inputValue, setInputValue] = useState("");
  // 窄屏：顶部搜索面板加「取消」、收短占位符、隐藏只对键盘有意义的 ↑↓ / Enter / Esc 提示
  const isMobile = useIsMobile();
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [loadingData, setLoadingData] = useState(false);
  const [entries, setEntries] = useState<EntryRow[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [realVentures, setRealVentures] = useState<VenturePnl[]>([]);
  const [asOf, setAsOf] = useState("2026-11-30");
  const [earliest, setEarliest] = useState<string | null>(null);
  const [recentVisits, setRecentVisits] = useState<RecentVisitItem[]>(() => readRecentVisits(dataset));
  const [selectedEntry, setSelectedEntry] = useState<EntryRow | null>(null);
  const [quickDraft, setQuickDraft] = useState<QuickCaptureDraft | null>(null);
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickFeedback, setQuickFeedback] = useState<string | null>(null);

  useEffect(() => {
    const q = debouncedQuery.trim();
    if (!open || !looksLikeQuickCapture(q)) {
      setQuickDraft(null);
      return;
    }
    let cancelled = false;
    Importer.parseQuickCapture(q, info?.as_of ?? new Date().toISOString())
      .then((res) => {
        if (!cancelled) {
          setQuickDraft(res.amount_minor > 0 ? res : null);
        }
      })
      .catch(() => {
        if (!cancelled) setQuickDraft(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, debouncedQuery, info?.as_of]);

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

  // 全局快捷键：⌘K / Ctrl+K
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleOpenChange]);

  // 记录打开前的焦点元素
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openingDetailRef.current = false;
      setRecentVisits(readRecentVisits(dataset));
    }
    wasOpenRef.current = open;
  }, [open, dataset]);

  // 切换数据集时刷新最近访问记录与清理过期数据
  useEffect(() => {
    setRecentVisits(readRecentVisits(dataset));
    loadedVersionRef.current = null;
  }, [dataset, version]);

  // 150ms 防抖
  useEffect(() => {
    if (!open) return;
    if (inputValue === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(inputValue);
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [inputValue, debouncedQuery, open]);

  // 面板关闭时重置输入态，保证下次打开干净
  useEffect(() => {
    if (!open) {
      setInputValue("");
      setDebouncedQuery("");
    }
  }, [open]);

  // 按需拉取搜索数据源（首次打开或 dataset/version 变化时）
  useEffect(() => {
    if (!open) return;
    const cacheKey = `${dataset}:${version}`;
    if (loadedVersionRef.current === cacheKey) return;

    let alive = true;
    setLoadingData(true);

    const loadAll = async () => {
      const [entriesRes, todayRes, goalsRes, realVentureRes] = await Promise.all([
        Ledger.entries("", "", "all", 0).catch(() => null),
        Ledger.today().catch(() => null),
        Planner.goals().catch(() => null),
        dataset === "real"
          ? Promise.all([
              VenturesApi.listVentures().catch(() => []),
              VenturesApi.venturePnLAll("2000-01-01", info?.as_of.slice(0, 10) ?? "2026-11-30").catch(() => null),
            ])
          : Promise.resolve(null),
      ]);
      if (!alive) return;

      const nextEntries = entriesRes?.rows ?? [];
      const nextAsOf =
        entriesRes?.meta.as_of.slice(0, 10) ??
        todayRes?.meta.as_of.slice(0, 10) ??
        info?.as_of.slice(0, 10) ??
        "2026-11-30";
      const nextEarliest =
        todayRes?.data.source_coverage.sources
          .map((s) => s.coverage_start)
          .filter((d): d is string => Boolean(d))
          .sort()[0] ?? null;

      setEntries(nextEntries);
      setAsOf(nextAsOf);
      setEarliest(nextEarliest);
      setGoals(goalsRes?.goals ?? []);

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

  // 构造统一搜索索引
  const allItems = useMemo<SearchItem[]>(() => {
    const pageItems = buildPageSearchItems();
    const entryItems = buildEntrySearchItems(entries);
    const ventureItems = buildVentureSearchItems(
      isDemo ? deriveAllVenturesOverview(demoVentures.ventures, demoVentures.links).items : realVentures,
    );
    const derivedSubs = entries.length > 0
      ? deriveSubscriptions(entries, { asOf, earliest, profiles: isDemo ? DEMO_PROFILES : [] }).subs
      : [];
    const subItems = buildSubscriptionSearchItems(derivedSubs);
    const goalItems = buildGoalSearchItems(goals);

    return [...pageItems, ...ventureItems, ...goalItems, ...subItems, ...entryItems];
  }, [entries, isDemo, demoVentures.ventures, demoVentures.links, realVentures, asOf, earliest, goals]);

  const itemById = useMemo(() => new Map(allItems.map((it) => [it.id, it])), [allItems]);
  const pageItems = useMemo(() => allItems.filter((it) => it.kind === "page"), [allItems]);

  const isDebouncing = open && inputValue !== debouncedQuery;
  const isLoading = isDebouncing || (loadingData && entries.length === 0);
  const hasQuery = debouncedQuery.trim().length > 0;

  const groupedResults = useMemo(
    () => (hasQuery ? searchGroupedItems(allItems, debouncedQuery) : []),
    [allItems, debouncedQuery, hasQuery],
  );

  const totalFound = useMemo(
    () => groupedResults.reduce((sum, g) => sum + g.totalMatches, 0),
    [groupedResults],
  );

  const matchingActions = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    if (!q) return QUICK_ACTIONS;
    const terms = q.split(/\s+/).filter(Boolean);
    return QUICK_ACTIONS.filter((a) => {
      const hay = `${a.title} ${a.subtitle} ${a.keywords}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [debouncedQuery]);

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

  const handleSelectItem = useCallback(
    (item: SearchItem) => {
      setRecentVisits(recordRecentVisit(item, dataset));
      if (item.kind === "entry" && item.entry) {
        openingDetailRef.current = true;
        onOpenChange(false);
        setSelectedEntry(item.entry);
        return;
      }
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      navigateTo(item.route);
    },
    [dataset, onOpenChange, navigateTo],
  );

  const handleSelectRecent = useCallback(
    (recent: RecentVisitItem) => {
      const liveItem = itemById.get(recent.id);
      if (liveItem) {
        handleSelectItem(liveItem);
        return;
      }
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      navigateTo(recent.route);
    },
    [itemById, handleSelectItem, onOpenChange, navigateTo],
  );

  const handleRunAction = useCallback(
    (actionId: string) => {
      openingDetailRef.current = false;
      openerRef.current = null;
      onOpenChange(false);
      if (actionId === "action:quick-entry") {
        sessionStorage.setItem("yunshu.openCreate", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
        const cur = location.hash.replace(/^#/, "");
        if (cur !== "/today" && cur !== "/ledger") navigateTo("/ledger");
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
    [onOpenChange, navigateTo],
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
      setInputValue("");
      setDebouncedQuery("");
      setQuickDraft(null);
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


  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          size="lg"
          className="top-[16vh] translate-y-0 overflow-hidden rounded-xl border p-0 max-sm:top-0 max-sm:bottom-auto max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-0 max-sm:rounded-t-none max-sm:rounded-b-2xl max-sm:data-open:slide-in-from-top-10 max-sm:data-closed:slide-out-to-top-10"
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
            <DialogDescription>检索账目、事业、订阅、目标或跳转到指定页面</DialogDescription>
          </DialogHeader>
          <Command shouldFilter={false} loop className="rounded-xl">
            {isMobile ? (
              <div className="flex items-center gap-1 pr-2">
                <div className="min-w-0 flex-1">
                  <CommandInput
                    value={inputValue}
                    onValueChange={setInputValue}
                    placeholder="搜商户、金额、事业、订阅、目标…"
                    aria-label="全局搜索输入框"
                    data-testid="global-search-input"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenChange(false)}
                  data-testid="global-search-cancel"
                  className="mt-1 h-10 shrink-0 rounded-md px-2 text-sm font-medium text-primary transition-colors active:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  取消
                </button>
              </div>
            ) : (
              <CommandInput
                value={inputValue}
                onValueChange={setInputValue}
                placeholder="搜商户、>500、待确认、2026-11 或快捷操作…"
                aria-label="全局搜索输入框"
                data-testid="global-search-input"
              />
            )}

            {/* 异步防抖与搜索结果数量播报 */}
            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {isLoading
                ? `正在搜索「${inputValue.trim()}」…`
                : hasQuery
                  ? totalFound > 0
                    ? `找到 ${totalFound} 条匹配「${debouncedQuery.trim()}」的结果`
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

            <CommandList className="max-h-[min(56vh,24rem)]">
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

              {/* 1. 输入为空：置顶最近访问（最多 5 条） + 页面快速跳转 */}
              {!hasQuery && !isLoading && (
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
                        <CategoryGlyph item={item} />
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
                    {QUICK_ACTIONS.map((action) => (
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

              {/* 2. 有搜索词且有分组结果（含匹配的快捷操作） */}
              {hasQuery && !isLoading && (groupedResults.length > 0 || matchingActions.length > 0) && (
                <>
                  {matchingActions.length > 0 && (
                    <>
                      <CommandGroup heading={`快捷操作（${matchingActions.length}）`} data-testid="search-group-actions">
                        {matchingActions.map((action) => (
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
                      {groupedResults.length > 0 && <CommandSeparator />}
                    </>
                  )}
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
                            <CategoryGlyph item={item} />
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
                </>
              )}

              {/* 3. 空结果 + 建议 */}
              {hasQuery && !isLoading && !quickDraft && groupedResults.length === 0 && matchingActions.length === 0 && (
                <div className="flex flex-col items-center gap-3 px-4 py-7 text-center" data-testid="search-empty-state">
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-medium text-foreground">没有匹配「{debouncedQuery.trim()}」</p>
                    <p className="text-xs text-muted-foreground">
                      可以搜商户名（如星巴克）、金额条件（如 &gt;500）、待确认、2026-11、事业、订阅或快捷操作。
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-1.5" role="group" aria-label="推荐搜索词">
                    {SEARCH_SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => {
                          setInputValue(s);
                          setDebouncedQuery(s);
                          document.querySelector<HTMLInputElement>('[data-testid="global-search-input"]')?.focus();
                        }}
                        className="rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </CommandList>

            {/* 底部操作指引与最近记录清理 */}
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
                  onClick={() => setRecentVisits(clearRecentVisits(dataset))}
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-8 max-md:px-2"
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

      {/* 账目详情抽屉：复用 ChartDetailSheet，与 EntriesTable 口径保持一致 */}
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
