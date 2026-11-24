import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Briefcase,
  CalendarDays,
  Compass,
  Fingerprint,
  History,
  Layers,
  Repeat,
  Tag,
  Target,
  Wallet,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Ledger,
  Planner,
  Ventures as VenturesApi,
  type EntryRow,
  type Goal,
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
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { useWorkspace } from "@/lib/go";
import { recognizeBrand } from "@/lib/brands";
import { deriveSubscriptions, DEMO_PROFILES } from "@/lib/derive/subscriptions";
import { PENDING_REASON, timeHM } from "@/lib/format";
import { deriveAllVenturesOverview, useVentures, type VenturePnl } from "@/lib/ventures";
import {
  buildEntrySearchItems,
  buildGoalSearchItems,
  buildPageSearchItems,
  buildSubscriptionSearchItems,
  buildVentureSearchItems,
  clearRecentVisits,
  ENTRY_STATUS_LABEL,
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

const VIA: Record<string, string> = {
  exact: "精确识别",
  alias: "别名识别",
  fuzzy: "模糊识别",
  none: "未识别品牌（用分类图标）",
};

function countsWhy(r: EntryRow): string {
  if (r.status === "confirmed") {
    return r.direction === "refund" ? "已确认退款：从合计里减掉" : "已确认：计入合计";
  }
  if (r.status === "pending") {
    return `待确认（${PENDING_REASON[r.pending_reason ?? ""] ?? r.pending_reason ?? "原因未知"}）：不计入合计，确认后才算`;
  }
  return "不计入：被标为排除，永远不进合计";
}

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
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [loadingData, setLoadingData] = useState(false);
  const [entries, setEntries] = useState<EntryRow[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [realVentures, setRealVentures] = useState<VenturePnl[]>([]);
  const [asOf, setAsOf] = useState("2026-11-30");
  const [earliest, setEarliest] = useState<string | null>(null);
  const [recentVisits, setRecentVisits] = useState<RecentVisitItem[]>(() => readRecentVisits(dataset));
  const [selectedEntry, setSelectedEntry] = useState<EntryRow | null>(null);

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

  const entryMatch = selectedEntry ? recognizeBrand(selectedEntry.merchant_name) : null;

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          size="lg"
          className="top-[16vh] translate-y-0 overflow-hidden rounded-xl border p-0"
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
            <CommandInput
              value={inputValue}
              onValueChange={setInputValue}
              placeholder="搜商户、金额（如 3800）、事业、订阅、目标或页面…"
              aria-label="全局搜索输入框"
              data-testid="global-search-input"
            />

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
                </>
              )}

              {/* 2. 有搜索词且有分组结果 */}
              {hasQuery && !isLoading && groupedResults.length > 0 && (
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
              {hasQuery && !isLoading && groupedResults.length === 0 && (
                <div className="flex flex-col items-center gap-3 px-4 py-7 text-center" data-testid="search-empty-state">
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-medium text-foreground">没有匹配「{debouncedQuery.trim()}」</p>
                    <p className="text-xs text-muted-foreground">
                      可以搜商户名（如星巴克、淘宝）、金额数字（如 3800、88）、事业、订阅、目标或页面名。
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
              <div className="flex items-center gap-3">
                <span>↑↓ 选择</span>
                <span>Enter 打开</span>
                <span>Esc 关闭</span>
              </div>
              {!hasQuery && recentVisits.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRecentVisits(clearRecentVisits(dataset))}
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
      <ChartDetailSheet
        open={selectedEntry != null}
        onClose={() => setSelectedEntry(null)}
        onClosed={() => {
          openingDetailRef.current = false;
          restoreOpenerFocus();
        }}
        title={selectedEntry?.merchant_name ?? "未知商户"}
        subtitle={
          selectedEntry
            ? `${VIA[entryMatch?.via ?? "none"]}${entryMatch?.matched ? ` · 命中「${entryMatch.matched}」` : ""}`
            : undefined
        }
        evidence={
          selectedEntry ? (
            <p className="text-xs text-muted-foreground">
              {selectedEntry.source_ref_count > 0
                ? `${selectedEntry.source_ref_count} 条来源引用 · 第 ${selectedEntry.revision} 版`
                : "无来源可追"}
            </p>
          ) : undefined
        }
        actions={
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                openerRef.current = null;
                setSelectedEntry(null);
                navigateTo("/ledger");
              }}
            >
              去账本页查看
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedEntry(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {selectedEntry && (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <BrandIcon
                merchant={selectedEntry.merchant_name}
                categoryId={selectedEntry.category_id}
                size="lg"
                match={entryMatch ?? undefined}
                decorative
              />
              <div className="flex min-w-0 flex-col">
                <span className="num text-xs text-muted-foreground">{selectedEntry.business_date}</span>
                <span className="truncate text-sm font-medium">{selectedEntry.merchant_name ?? "未知商户"}</span>
              </div>
            </div>
            <div className="flex items-end justify-between gap-3">
              <MoneyCell
                className="text-3xl font-semibold tracking-tight"
                minor={selectedEntry.amount_minor}
                currency={selectedEntry.currency}
                direction={selectedEntry.direction as "expense"}
                muted={selectedEntry.status === "pending"}
                struck={selectedEntry.status === "excluded"}
              />
              <StatusBadge status={selectedEntry.status as EntryStatus} reason={selectedEntry.pending_reason} />
            </div>
            <p className="text-xs text-muted-foreground">{countsWhy(selectedEntry)}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 rounded-lg border p-4 text-sm">
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <CalendarDays className="size-4" strokeWidth={1.75} aria-hidden="true" />
                发生
              </dt>
              <dd className="num text-right">
                {selectedEntry.business_date} {timeHM(selectedEntry.occurred_at)} · 北京时间
              </dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <Tag className="size-4" strokeWidth={1.75} aria-hidden="true" />
                分类
              </dt>
              <dd className={cn("text-right", selectedEntry.category_id == null && "text-warning")}>
                {selectedEntry.category_name || "未归类"}
              </dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <Wallet className="size-4" strokeWidth={1.75} aria-hidden="true" />
                账户
              </dt>
              <dd className="text-right">{selectedEntry.account_name || "—"}</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />
                状态
              </dt>
              <dd className="text-right">{ENTRY_STATUS_LABEL[selectedEntry.status] ?? selectedEntry.status}</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <Fingerprint className="size-4" strokeWidth={1.75} aria-hidden="true" />
                账目编号
              </dt>
              <dd className="truncate text-right font-mono text-xs leading-5" title={selectedEntry.entry_id}>
                {selectedEntry.entry_id}
              </dd>
            </dl>
          </div>
        )}
      </ChartDetailSheet>
    </>
  );
}
