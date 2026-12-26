import { RowPrint } from "@/components/yunshu/RowPrint";
import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClockAlert,
  Cpu,
  List,
  Minus,
  Plus,
  ReceiptText,
  RefreshCw,
  SlidersHorizontal,
  Wallet,
  X,
  AlertCircle,
  Ban,
  BarChart3,
  FileUp,
  Paperclip,
  Tags,
} from "@/lib/ink-icons";
import { BookmarkPlus, ChartColumnBig, Store, Undo2 } from "lucide-react";
import {
  Ledger,
  Rules,
  Tags as TagsService,
  type AppEntryRow,
  type EntryRow,
  type LedgerPageQuery,
  type TagItem,
  type WriteResult,
} from "@/mygo";
import { invalidateQueryCache, useWorkspace } from "@/lib/go";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { detailQueries, EMPTY_LEDGER_ROWS, mergeLedgerRows, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { addDays, money, mmdd, PENDING_REASON } from "@/lib/format";
import { buildRuleIdempotencyKey } from "@/lib/rules";
import { useIsMobile } from "@/lib/use-mobile";
import { deriveAccountAnalytics } from "@/lib/derive/account-analytics";
import { ledgerStatusAmount, type LedgerDay } from "@/lib/derive/ledger";
import { formatCurrencyAmount } from "@/lib/fx";
import {
  consumeDroppedCsv,
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  isEditableTarget,
  type DroppedCsvPayload,
} from "@/lib/shortcuts";
import { getLogicalShortcutKey } from "@/lib/ime";
import { DatePicker } from "@/components/ui/date-picker";
import { readCalendarLink, replaceCalendarLink } from "@/lib/calendar-links";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Section } from "@/components/yunshu/Section";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { ImportWizardDialog } from "@/components/yunshu/ImportWizard";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Button } from "@/components/ui/button";
import { AccountAnalyticsCharts } from "@/components/yunshu/charts/AccountAnalyticsCharts";
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { useReviewCalendar } from "@/components/yunshu/ledger/use-review-calendar";
import { MonthlyReviewReader } from "@/components/yunshu/today/MonthlyReviewReader";
import { LedgerCalendarView } from "@/components/yunshu/ledger/LedgerCalendarView";
import { LedgerDayStatement } from "@/components/yunshu/ledger/LedgerDayStatement";
import { DayDetailPanel, MerchantDetailPanel } from "@/components/yunshu/sidebar/DrilldownAnalyticsPanels";
import { notifyPersistedRulesChanged } from "@/components/yunshu/category/PersistedRulesWorkbench";
import { parseDomainApiError } from "@/components/yunshu/shared/form-utils";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { resolveAccountIdFromName } from "@/components/yunshu/entry/entry-service";
import { EntrySplitsTagsDrawer } from "@/components/yunshu/entry/EntrySplitsTagsDrawer";
import { PendingReceiptDeck } from "@/components/yunshu/entry/EntryReceiptCard";
import { GhostDeck } from "@/components/yunshu/objects";
import {
  confirmEntries,
  deriveAccountOptions,
  EntryDetailDrawer,
  EntryFormDialog,
  EntryLedgerTable,
  EntryVoidDialog,
  generateIdempotencyKey,
  parseEntryApiError,
  PendingBatchBar,
  updateEntry,
  voidEntry,
} from "@/components/yunshu/entry";
import { cn } from "@/lib/utils";

const PENDING_PREVIEW_COUNT = 3;
const LEDGER_RECEIPT_DECK_KEY = "yunshu:ledger-receipt-deck-expanded";
const PENDING_VIRTUAL_THRESHOLD = 80;
const PENDING_VIRTUAL_ROW_HEIGHT = 60;
const PENDING_VIRTUAL_VIEWPORT_HEIGHT = 420;
const PENDING_VIRTUAL_OVERSCAN = 8;
const LedgerTable = memo(EntryLedgerTable);

export interface LedgerEvidenceState {
  count: number | null;
  loading: boolean;
  error: boolean;
}

export function resolveLedgerEvidenceState({
  scoped,
  summary,
  scopedSummary,
  scopedLoading,
  scopedError,
}: {
  scoped: boolean;
  summary: { evidence_count: number } | null | undefined;
  scopedSummary: { evidence_count: number } | null | undefined;
  scopedLoading: boolean;
  scopedError: Error | null | undefined;
}): LedgerEvidenceState {
  if (!scoped) {
    return {
      count: summary ? summary.evidence_count : null,
      loading: !summary,
      error: false,
    };
  }
  if (scopedError) {
    return { count: null, loading: false, error: true };
  }
  if (scopedLoading || !scopedSummary) {
    return { count: null, loading: true, error: false };
  }
  return { count: scopedSummary.evidence_count, loading: false, error: false };
}

export function resolveLedgerEvidenceCount({
  scoped,
  summary,
  scopedSummary,
}: {
  scoped: boolean;
  summary: { evidence_count: number } | null | undefined;
  scopedSummary: { evidence_count: number } | null | undefined;
}): number | null {
  return resolveLedgerEvidenceState({
    scoped,
    summary,
    scopedSummary,
    scopedLoading: scoped && !scopedSummary,
    scopedError: null,
  }).count;
}

export const LEDGER_EXPAND_PENDING_ANNOUNCEMENT = "已展开核对队列，待确认账目未计入合计";
export const LEDGER_EMPTY_DESCRIPTION = "新记、导入或 Agent 推送的账目先进入待确认队列，确认后计入合计。";

export function LedgerEvidenceFilter({
  count,
  loading = false,
  error = false,
  errorId,
  active,
  onToggle,
}: {
  count: number | null;
  loading?: boolean;
  error?: boolean;
  errorId?: string;
  active: boolean;
  onToggle: () => void;
}) {
  const isBusy = !error && (loading || count === null);
  const label = error
    ? "有凭证"
    : isBusy
      ? "有凭证 …"
      : `有凭证 ${count} 笔`;
  return (
    <Button type="button" size="sm" variant={active ? "secondary" : "outline"} aria-pressed={active}
      aria-busy={isBusy || undefined}
      aria-describedby={error && errorId ? errorId : undefined}
      onClick={onToggle} data-testid="ledger-evidence-filter-btn"
      className={cn("max-md:h-10", active && "border-ring/50 bg-accent text-accent-foreground")}>
      <Paperclip className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      <span className="num">{label}</span>
    </Button>
  );
}

/**
 * 手机（< 768px）卡片内边距收紧到 16px：列表行 / 图表要尽量多留宽度（390 屏内容区 310 → 326px），
 * 与 KPI 条的 p-4 同一节奏。只作用于账本页的区块；想全站统一可改 Section 的默认内边距后删掉这个常量。
 */
const PHONE_CARD = "max-md:[--card-spacing:--spacing(4)]";

interface FeedbackBanner {
  tone: "success" | "error";
  text: string;
  detail?: string;
  refreshable?: boolean;
}

declare global {
  interface Window {
    __yunshuPendingPasteFile?: File | null;
  }
}

export type LedgerKeymapMode = "standard" | "vim";

export const KEYMAP_MODE_STORAGE_KEY = "yunshu:keymap-mode";
export const EVENT_KEYMAP_MODE_CHANGED = "yunshu:keymap-mode-changed";

export function readLedgerKeymapMode(): LedgerKeymapMode {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(KEYMAP_MODE_STORAGE_KEY) === "vim"
      ? "vim"
      : "standard";
  } catch {
    return "standard";
  }
}

export interface LedgerFilterCriteria {
  chartDate?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  onlyWithEvidence?: boolean;
}

export function hasEntryEvidence(row: Pick<EntryRow, "attachment_count">): boolean {
  return (row.attachment_count ?? 0) > 0;
}

export function countRowsWithEvidence(rows: readonly Pick<EntryRow, "attachment_count">[]): number {
  let count = 0;
  for (const row of rows) {
    if (hasEntryEvidence(row)) count += 1;
  }
  return count;
}

export function filterLedgerRows(
  rows: readonly EntryRow[],
  criteria: LedgerFilterCriteria,
  resolveAccountId: (accountName: string) => string = resolveAccountIdFromName,
): EntryRow[] {
  const chartDate = criteria.chartDate?.trim() || "";
  const accountId = criteria.accountId?.trim() || "";
  const accountName = criteria.accountName?.trim() || "";
  const onlyWithEvidence = Boolean(criteria.onlyWithEvidence);

  if (!chartDate && !accountId && !accountName && !onlyWithEvidence) {
    return rows as EntryRow[];
  }

  return rows.filter((row) => {
    if (chartDate && row.business_date !== chartDate) return false;
    if (accountId || accountName) {
      const matchesName = Boolean(accountName && row.account_name === accountName);
      const matchesId = Boolean(accountId && resolveAccountId(row.account_name) === accountId);
      if (!matchesName && !matchesId) return false;
    }
    if (onlyWithEvidence && !hasEntryEvidence(row)) return false;
    return true;
  });
}

export function clampRowIndex(index: number, total: number): number {
  if (total <= 0) return -1;
  if (!Number.isFinite(index) || index < 0) return 0;
  if (index >= total) return total - 1;
  return Math.trunc(index);
}

export function stepVimRowCursor(
  rows: readonly Pick<EntryRow, "entry_id">[],
  currentEntryId: string | null,
  direction: "next" | "prev",
  options: { wrap?: boolean } = {},
): string | null {
  if (rows.length === 0) return null;
  const wrap = options.wrap ?? false;
  const idx = currentEntryId ? rows.findIndex((r) => r.entry_id === currentEntryId) : -1;
  if (idx === -1) {
    return direction === "prev" && wrap ? rows[rows.length - 1]!.entry_id : rows[0]!.entry_id;
  }
  if (direction === "next") {
    const nextIdx = idx + 1 >= rows.length ? (wrap ? 0 : rows.length - 1) : idx + 1;
    return rows[nextIdx]!.entry_id;
  }
  const prevIdx = idx - 1 < 0 ? (wrap ? rows.length - 1 : 0) : idx - 1;
  return rows[prevIdx]!.entry_id;
}

export function reconcileFocusedEntryId(
  rows: readonly Pick<EntryRow, "entry_id">[],
  currentEntryId: string | null,
): string | null {
  if (!currentEntryId || rows.length === 0) return null;
  return rows.some((r) => r.entry_id === currentEntryId) ? currentEntryId : rows[0]!.entry_id;
}

export interface LedgerPageProps {
  initialAccountId?: string;
  onConsumeInitialAccount?: () => void;
}

/** 账本：支持记一笔、行内编辑/作废与待确认队列批量操作，全部经由 internal/app 写接口。 */
export default function LedgerPage(props: LedgerPageProps = {}) {
  const { info, version } = useWorkspace();
  return <LedgerView key={JSON.stringify([info?.dataset, version])} {...props} />;
}

function LedgerView({ initialAccountId, onConsumeInitialAccount }: LedgerPageProps) {
  const { info, version } = useWorkspace();
  const { masked } = usePrivacy();
  const [importOpen, setImportOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "calendar" | "day">(() => readCalendarLink("date") ? "day" : "list");
  const [dayTools, setDayTools] = useState(false);
  const [folioOpen, setFolioOpen] = useState(false);
  const [splitsTarget, setSplitsTarget] = useState<AppEntryRow | null>(null);
  const [availableTags, setAvailableTags] = useState<TagItem[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [droppedCsv, setDroppedCsv] = useState<DroppedCsvPayload | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createPrefill, setCreatePrefill] = useState<{
    merchant?: string;
    date?: string;
    categoryId?: string | null;
    pastedFile?: File | null;
    focusEvidence?: boolean;
  } | null>(null);
  const [inspectTarget, setInspectTarget] = useState<EntryRow | null>(null);
  const [editTarget, setEditTarget] = useState<EntryRow | null>(null);
  const [voidTarget, setVoidTarget] = useState<EntryRow | null>(null);

  const openCreateModal = (prefill?: {
    merchant?: string;
    date?: string;
    categoryId?: string | null;
    pastedFile?: File | null;
    focusEvidence?: boolean;
  }) => {
    setCreatePrefill(prefill ?? null);
    setCreateOpen(true);
  };

  const [pendingExpanded, setPendingExpanded] = useState(() =>
    typeof location !== "undefined" && new URLSearchParams(location.hash.split("?")[1]).get("pending") === "1",
  );
  const [receiptDeckExpanded, setReceiptDeckExpanded] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(LEDGER_RECEIPT_DECK_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const toggleReceiptDeckExpanded = useCallback((next: boolean) => {
    setReceiptDeckExpanded(next);
    try {
      window.localStorage.setItem(LEDGER_RECEIPT_DECK_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  }, []);
  const [refreshTick, setRefreshTick] = useState(0);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState<"confirm" | "reclassify" | "exclude" | null>(null);
  const [batchProgress, setBatchProgress] = useState("");
  const [dailyWindowDays, setDailyWindowDays] = useState<14 | 30 | 90>(30);
  const [selectedChartDate, setSelectedChartDate] = useState(() => readCalendarLink("date"));
  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => initialAccountId ?? "");
  const [onlyWithEvidence, setOnlyWithEvidence] = useState(false);
  const [accountChartsOpen, setAccountChartsOpen] = useState(false);
  const [keymapMode, setKeymapMode] = useState<LedgerKeymapMode>(() => readLedgerKeymapMode());
  const [visibleLedgerRows, setVisibleLedgerRows] = useState(EMPTY_LEDGER_ROWS);
  const openEmptyCreate = useCallback(() => {
    setCreatePrefill(null);
    setCreateOpen(true);
  }, []);
  const [chartsReady, setChartsReady] = useState(() => typeof window === "undefined" || typeof window.requestAnimationFrame !== "function");
  const [focusedEntryId, setFocusedEntryId] = useState<string | null>(null);
  const { items: allAccounts } = useAccounts(info?.dataset, version);

  useEffect(() => {
    if (!initialAccountId) return;
    setSelectedAccountId(initialAccountId);
    setLiveAnnouncement("已按所选账户筛选账本流水");
    onConsumeInitialAccount?.();
  }, [initialAccountId, onConsumeInitialAccount]);

  const pendingSectionRef = useRef<HTMLDivElement | null>(null);
  const batchConfirmKeyRef = useRef<{ sig: string; key: string } | null>(null);
  const [drill, setDrill] = useState<{
    title: string;
    subtitle: string;
    headerLeading?: ReactNode;
    dayIndex?: number;
    day?: LedgerDay;
    merchant?: string;
    evidence?: ReactNode;
    evidenceSummary?: string;
    actions?: ReactNode;
  } | null>(null);

  useEffect(() => {
    const initialDrop = consumeDroppedCsv();
    if (initialDrop) {
      sessionStorage.removeItem("yunshu.openImport");
      setDroppedCsv(initialDrop);
      setImportOpen(true);
    } else if (sessionStorage.getItem("yunshu.openImport") === "1") {
      sessionStorage.removeItem("yunshu.openImport");
      setImportOpen(true);
    }
    const pendingPasteFile = window.__yunshuPendingPasteFile ?? null;
    if ("__yunshuPendingPasteFile" in window) {
      window.__yunshuPendingPasteFile = null;
    }
    const pendingFocusEvidence = sessionStorage.getItem("yunshu.openCreateFocusEvidence") === "1";
    sessionStorage.removeItem("yunshu.openCreateFocusEvidence");

    if (sessionStorage.getItem("yunshu.openCreate") === "1" || pendingPasteFile || pendingFocusEvidence) {
      sessionStorage.removeItem("yunshu.openCreate");
      openCreateModal(
        pendingPasteFile || pendingFocusEvidence
          ? {
              pastedFile: pendingPasteFile,
              focusEvidence: pendingFocusEvidence || Boolean(pendingPasteFile),
            }
          : undefined,
      );
    }
    const onOpenImport = (e: Event) => {
      sessionStorage.removeItem("yunshu.openImport");
      const detail = (e as CustomEvent<DroppedCsvPayload | undefined>).detail;
      const stashed = detail ?? consumeDroppedCsv();
      if (stashed) setDroppedCsv(stashed);
      setImportOpen(true);
    };
    const onOpenQuickEntry = (e: Event) => {
      sessionStorage.removeItem("yunshu.openCreate");
      sessionStorage.removeItem("yunshu.openCreateFocusEvidence");
      const detail = (
        e as CustomEvent<{ pastedFile?: File | null; focusEvidence?: boolean } | undefined>
      ).detail;
      const windowFile = window.__yunshuPendingPasteFile ?? null;
      if ("__yunshuPendingPasteFile" in window) {
        window.__yunshuPendingPasteFile = null;
      }
      const pastedFile = detail?.pastedFile ?? windowFile ?? null;
      const focusEvidence = Boolean(detail?.focusEvidence || pastedFile);
      openCreateModal(
        pastedFile || focusEvidence ? { pastedFile, focusEvidence } : undefined,
      );
    };
    window.addEventListener(EVENT_OPEN_IMPORT, onOpenImport);
    window.addEventListener(EVENT_OPEN_QUICK_ENTRY, onOpenQuickEntry);
    return () => {
      window.removeEventListener(EVENT_OPEN_IMPORT, onOpenImport);
      window.removeEventListener(EVENT_OPEN_QUICK_ENTRY, onOpenQuickEntry);
    };
  }, []);

  useEffect(() => {
    const syncKeymapMode = (e?: Event) => {
      const detailMode = (e as CustomEvent<{ mode?: string } | undefined> | undefined)?.detail?.mode;
      if (detailMode === "vim" || detailMode === "standard") {
        setKeymapMode(detailMode);
        return;
      }
      setKeymapMode(readLedgerKeymapMode());
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === KEYMAP_MODE_STORAGE_KEY) {
        syncKeymapMode();
      }
    };
    window.addEventListener(EVENT_KEYMAP_MODE_CHANGED, syncKeymapMode);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_KEYMAP_MODE_CHANGED, syncKeymapMode);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const requestedVersion = JSON.stringify([info?.dataset, version, refreshTick]);
  const rows = useLedgerRead(requestedVersion, () => Ledger.entriesSummary({ days: 30 }), "workspace");
  const readVersion = rows.loadedKey ?? requestedVersion;
  const summary = rows.data;
  const cutoff = summary?.as_of;
  const asOf = summary?.daily.at(-1)?.date ?? cutoff?.slice(0, 10) ?? "";
  const readKey = (query: unknown) => cutoff ? JSON.stringify([readVersion, cutoff, query]) : null;
  useEffect(() => {
    let active = true;
    TagsService.listTags(false)
      .then((list) => {
        if (active) setAvailableTags(list ?? []);
      })
      .catch(() => {
        if (active) setAvailableTags([]);
      });
    return () => {
      active = false;
    };
  }, [info?.dataset, version, refreshTick]);

  const scope = useMemo<LedgerPageQuery>(() => ({
    as_of: cutoff,
    ...(selectedAccountId && { account_id: selectedAccountId }),
    ...(selectedChartDate && { from: selectedChartDate, to: selectedChartDate }),
    ...(onlyWithEvidence && { has_evidence: true }),
    ...(selectedTagIds.length > 0 && { tag_ids: selectedTagIds }),
  }), [cutoff, selectedAccountId, selectedChartDate, onlyWithEvidence, selectedTagIds]);
  const hasScopeFilters = Boolean(selectedAccountId || selectedChartDate || selectedTagIds.length > 0);
  const scoped = hasScopeFilters || onlyWithEvidence;
  const scopedSummary = useLedgerRead(scoped ? readKey(scope) : null, () => Ledger.entriesSummary(scope));
  const tableSummary = scoped ? scopedSummary.data : summary;
  const chart = useLedgerRead(dailyWindowDays !== 30 ? readKey(dailyWindowDays) : null, () =>
    Ledger.entriesSummary({ as_of: cutoff, days: dailyWindowDays }));
  const daySummary = dailyWindowDays === 30 ? summary : chart.data;
  const days = useMemo<LedgerDay[]>(() => (daySummary?.daily ?? []).map(d => ({
    ...d, state: d.state === "observed" || d.state === "no_record" ? d.state : "gap",
  })), [daySummary?.daily]);
  const tableReady = visibleLedgerRows.length > 0 || tableSummary?.total === 0;
  useEffect(() => {
    if (chartsReady || !summary) return;
    let frame = 0;
    const afterPaint = () => { frame = requestAnimationFrame(() => setChartsReady(true)); };
    // A failed table request must not prevent the independent charts from rendering.
    const fallback = tableReady ? undefined : window.setTimeout(afterPaint, 1000);
    if (tableReady) frame = requestAnimationFrame(afterPaint);
    return () => { clearTimeout(fallback); cancelAnimationFrame(frame); };
  }, [chartsReady, summary, tableReady]);
  const pendingCount = summary?.status_counts.pending ?? 0;
  const [deferredTriage, setDeferredTriage] = useState<{
    action: "confirm" | "exclude";
    row: EntryRow;
    timerId: number;
  } | null>(null);
  const deferredRef = useRef<{
    action: "confirm" | "exclude";
    row: EntryRow;
    timerId: number;
  } | null>(null);
  const pendingPreview = useLedgerRead(pendingCount > 0 ? readKey("pending-preview") : null, () =>
    Ledger.queryEntriesPage({ status: "pending", page_size: PENDING_PREVIEW_COUNT, as_of: cutoff }));
  const pendingFull = useLedgerRead(pendingCount > 0 && (pendingExpanded || deferredTriage || selectedPendingIds.length > 0)
    ? readKey("pending-full") : null, signal => readLedgerMatches({ status: "pending", as_of: cutoff }, signal));
  const pending = pendingFull.data ?? pendingPreview.data?.rows ?? EMPTY_LEDGER_ROWS;

  const needHistory = Boolean(summary?.total) && (createOpen || editTarget != null);
  const history = useLedgerRead(
    needHistory ? readKey("form-history") : null,
    async () => (await Ledger.queryEntriesPage({ page_size: 200, as_of: cutoff })).rows,
    "form-history",
  );
  const confirmed = useLedgerRead(accountChartsOpen ? readKey("confirmed") : null, signal =>
    readLedgerMatches({ status: "confirmed", as_of: cutoff }, signal));
  const calendar = useReviewCalendar(cutoff, readVersion, viewMode !== "list" || folioOpen, selectedChartDate?.slice(0, 7));
  const setCalendarMonth = calendar.onMonthChange;
  useEffect(() => {
    // Changing only the query keeps LedgerView mounted. Follow browser history
    // and pasted links, while in-page date changes use replaceState below.
    const syncDay = () => {
      if (!/^#\/?ledger\/?(?:\?|$)/.test(location.hash)) return;
      const next = readCalendarLink("date", asOf);
      if (!next) replaceCalendarLink("date", null);
      if (next) setCalendarMonth(next.slice(0, 7));
      setFolioOpen(false);
      setDayTools(false);
      setSelectedChartDate(next);
      setViewMode(next ? "day" : "list");
      setPendingExpanded(!next && new URLSearchParams(location.hash.split("?")[1]).get("pending") === "1");
    };
    // The reporting cutoff is only known after the initial summary arrives.
    if (asOf && new URLSearchParams(location.hash.split("?")[1]).has("date")) syncDay();
    window.addEventListener("hashchange", syncDay);
    return () => window.removeEventListener("hashchange", syncDay);
  }, [asOf, setCalendarMonth]);
  // 从总览进入时只展开本次核对。用户收起后，刷新或回退不再强制展开。
  useEffect(() => {
    if (pendingExpanded && viewMode === "list") return;
    const [path, query] = location.hash.split("?");
    const params = new URLSearchParams(query);
    if (!params.has("pending") || !/^#\/?ledger\/?$/.test(path ?? "")) return;
    params.delete("pending");
    window.history.replaceState(window.history.state, "", path + (params.size ? "?" + params : ""));
  }, [pendingExpanded, viewMode]);

  const showDay = (date: string) => {
    setSelectedChartDate(date);
    setCalendarMonth(date.slice(0, 7));
    setViewMode("day");
    replaceCalendarLink("date", date);
    setLiveAnnouncement(`已按日期 ${date} 筛选账本流水`);
  };
  const showCalendar = () => {
    if (viewMode === "calendar") return;
    if (selectedChartDate) setCalendarMonth(selectedChartDate.slice(0, 7));
    setViewMode("calendar");
    if (viewMode === "day") requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(".ys-ledger-calendar [data-selected]")?.focus({ preventScroll: true });
    });
    replaceCalendarLink("date", null);
  };
  const showList = () => {
    // 月历与列表共享筛选。只有从单日账单点击「全部流水」才退出日期限定。
    if (viewMode === "day") setSelectedChartDate(null);
    setViewMode("list");
    replaceCalendarLink("date", null);
  };
  const dayToolsCollapsed = viewMode === "day" && !dayTools;
  const detail = useLedgerRead(inspectTarget ? readKey(inspectTarget.entry_id) : null, async signal => {
    const matches = await Promise.all(detailQueries(inspectTarget!).map(q => readLedgerMatches({ ...q, as_of: cutoff }, signal)));
    return mergeLedgerRows(...matches);
  }, inspectTarget?.entry_id);
  const drillQuery = drill?.day ? { from: drill.day.date, to: drill.day.date } : drill?.merchant ? { merchant_name: drill.merchant } : null;
  const drillRows = useLedgerRead(drillQuery ? readKey(drillQuery) : null, signal => readLedgerMatches({ ...drillQuery, as_of: cutoff }, signal));
  const [merchantRuleOffer, setMerchantRuleOffer] = useState<{
    merchant: string;
    categoryId: string;
    categoryName: string;
    matchingRows: EntryRow[];
  } | null>(null);
  const [ruleBusy, setRuleBusy] = useState<"batch" | "persist" | null>(null);

  const list = useMemo(() => mergeLedgerRows(pending, visibleLedgerRows, detail.data ?? EMPTY_LEDGER_ROWS), [pending, visibleLedgerRows, detail.data]);
  const selectedAccountObj = allAccounts.find(a => a.account_id === selectedAccountId);
  const evidenceState = resolveLedgerEvidenceState({
    scoped: hasScopeFilters,
    summary,
    scopedSummary: scopedSummary.data,
    scopedLoading: scopedSummary.loading,
    scopedError: scopedSummary.error,
  });
  const accountAnalytics = useMemo(() => accountChartsOpen && confirmed.data
    ? deriveAccountAnalytics({ accounts: allAccounts, rows: confirmed.data, asOf, resolveAccountId: resolveAccountIdFromName })
    : null, [accountChartsOpen, allAccounts, confirmed.data, asOf]);

  useEffect(() => {
    if (keymapMode !== "vim") {
      setFocusedEntryId(null);
      return;
    }
    setFocusedEntryId((prev) => reconcileFocusedEntryId(visibleLedgerRows, prev));
  }, [keymapMode, visibleLedgerRows]);

  const anyModalOpen =
    createOpen ||
    importOpen ||
    inspectTarget != null ||
    editTarget != null ||
    voidTarget != null ||
    drill != null ||
    accountChartsOpen;

  useEffect(() => {
    if (keymapMode !== "vim" || anyModalOpen || viewMode === "calendar") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (visibleLedgerRows.length === 0) return;

      const logicalKey = getLogicalShortcutKey(e);
      if (logicalKey === "j" && !e.shiftKey) {
        e.preventDefault();
        setFocusedEntryId((prev) => stepVimRowCursor(visibleLedgerRows, prev, "next"));
        return;
      }
      if (logicalKey === "k" && !e.shiftKey) {
        e.preventDefault();
        setFocusedEntryId((prev) => stepVimRowCursor(visibleLedgerRows, prev, "prev"));
        return;
      }
      if (!focusedEntryId) return;
      const visibleMatch = visibleLedgerRows.find((r) => r.entry_id === focusedEntryId);
      if (!visibleMatch) return;
      const targetRow = list.find((r) => r.entry_id === visibleMatch.entry_id) ?? visibleMatch;

      if (logicalKey === "Enter") {
        if (
          e.target instanceof HTMLElement &&
          e.target.closest("button, a, [role='button'], [role='menuitem'], [data-row]")
        ) {
          return;
        }
        e.preventDefault();
        setInspectTarget(targetRow);
      } else if (logicalKey === "e" && !e.shiftKey) {
        e.preventDefault();
        setEditTarget(targetRow);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keymapMode, anyModalOpen, visibleLedgerRows, focusedEntryId, list, viewMode]);

  const visiblePending = useMemo(
    () => (deferredTriage ? pending.filter((r) => r.entry_id !== deferredTriage.row.entry_id) : pending),
    [pending, deferredTriage],
  );
  const pendingIdSet = useMemo(() => new Set(pending.map((r) => r.entry_id)), [pending]);

  useEffect(() => {
    return () => {
      if (deferredRef.current) {
        window.clearTimeout(deferredRef.current.timerId);
        deferredRef.current = null;
      }
    };
  }, []);

  // 列表刷新后自动剔除已不再处于 pending 的勾选 ID
  useEffect(() => {
    if (!summary || (pendingCount && !pendingFull.data)) return;
    setSelectedPendingIds((prev) => {
      const next = prev.filter((id) => pendingIdSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [pendingIdSet, pendingFull.data, pendingCount, summary]);

  const selectedPendingRows = useMemo(
    () => {
      const selected = new Set(selectedPendingIds);
      return visiblePending.filter((r) => selected.has(r.entry_id));
    },
    [visiblePending, selectedPendingIds],
  );

  const reloadLedger = () => {
    invalidateQueryCache();
    setRefreshTick(n => n + 1);
  };

  const announceResult = (banner: FeedbackBanner) => {
    setFeedback(banner);
    setLiveAnnouncement(banner.detail ? `${banner.text} ${banner.detail}` : banner.text);
  };

  const handleGoToPending = () => {
    showList();
    setImportOpen(false);
    setPendingExpanded(true);
    setLiveAnnouncement(LEDGER_EXPAND_PENDING_ANNOUNCEMENT);
    setTimeout(() => {
      pendingSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      pendingSectionRef.current?.focus();
    }, 60);
  };

  const handleWriteSuccess = (res: WriteResult, summaryText: string) => {
    announceResult({
      tone: "success",
      text: summaryText,
      detail: `审计编号 ${res.audit_id}`,
    });
    reloadLedger();
  };

  const commitSingleTriage = async (action: "confirm" | "exclude", row: EntryRow) => {
    try {
      if (action === "confirm") {
        const res = await confirmEntries(
          [row.entry_id],
          {
            idempotency_key: generateIdempotencyKey("confirm"),
            expected_revisions: { [row.entry_id]: row.revision },
            reason: "待确认键盘分拣确认",
          },
          { dataset: info?.dataset, allRows: list },
        );
        const auditId = res[0]?.audit_id ?? "";
        announceResult({
          tone: "success",
          text: `已确认「${row.merchant_name ?? "未知商户"}」（${money(row.amount_minor, row.currency)}）`,
          detail: auditId ? `审计编号 ${auditId}` : undefined,
        });
        if (row.merchant_name && row.category_id && row.category_id !== "uncategorized" && lifetime.current) {
          const merchant = row.merchant_name;
          const categoryId = row.category_id;
          void readLedgerMatches({ status: "pending", merchant_name: merchant, as_of: cutoff }, lifetime.current.signal).then(matches => {
            const matchingRows = matches.filter(p => p.entry_id !== row.entry_id && p.category_id !== categoryId);
            if (matchingRows.length) setMerchantRuleOffer({ merchant, categoryId, categoryName: row.category_name, matchingRows });
          }).catch(() => { /* The entry confirmation already succeeded. */ });
        }
      } else {
        const res = await voidEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("void"),
            expected_revision: row.revision,
            reason: "待确认键盘分拣排除",
          },
          { dataset: info?.dataset, allRows: list },
        );
        announceResult({
          tone: "success",
          text: `已排除「${row.merchant_name ?? "未知商户"}」（不计入统计）`,
          detail: `审计编号 ${res.audit_id}`,
        });
      }
      reloadLedger();
    } catch (err) {
      const parsed = parseEntryApiError(err);
      announceResult({
        tone: "error",
        text: `分拣提交失败：${parsed.message}`,
        refreshable: parsed.isRevisionConflict,
      });
    }
  };

  const scheduleDeferredTriage = (action: "confirm" | "exclude", row: EntryRow) => {
    if (deferredRef.current) {
      const prev = deferredRef.current;
      window.clearTimeout(prev.timerId);
      deferredRef.current = null;
      void commitSingleTriage(prev.action, prev.row);
    }
    setMerchantRuleOffer(null);
    const timerId = window.setTimeout(() => {
      deferredRef.current = null;
      setDeferredTriage(null);
      void commitSingleTriage(action, row);
    }, 4000);
    const next = { action, row, timerId };
    deferredRef.current = next;
    setDeferredTriage(next);
    setLiveAnnouncement(
      `${action === "confirm" ? "将在 4 秒内确认" : "将在 4 秒内排除"}「${row.merchant_name ?? "未知商户"}」，可按撤销取消`,
    );
  };

  const cancelDeferredTriage = useCallback(() => {
    if (!deferredRef.current) return;
    window.clearTimeout(deferredRef.current.timerId);
    deferredRef.current = null;
    setDeferredTriage(null);
    setLiveAnnouncement("已撤销该笔待确认操作");
  }, []);

  // 即便收起队列或切换到月历，四秒内仍可撤销。
  useEffect(() => {
    if (!deferredTriage || anyModalOpen) return;
    const undo = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const key = getLogicalShortcutKey(event);
      if (key.toLowerCase() !== "z" && key !== "Escape") return;
      event.preventDefault();
      cancelDeferredTriage();
    };
    window.addEventListener("keydown", undo);
    return () => window.removeEventListener("keydown", undo);
  }, [anyModalOpen, cancelDeferredTriage, deferredTriage]);

  const applyMerchantRuleOffer = async () => {
    if (!merchantRuleOffer || ruleBusy != null) return;
    const offer = merchantRuleOffer;
    const accountOptions = deriveAccountOptions(list);
    setRuleBusy("batch");
    let ok = 0;
    try {
      for (const r of offer.matchingRows) {
        await updateEntry(
          r.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_cat"),
            expected_revision: r.revision,
            category_id: offer.categoryId,
            reason: `同商户归类规则（${offer.merchant} → ${offer.categoryName}）`,
          },
          { dataset: info?.dataset, accountOptions, currentRow: r, allRows: list },
        );
        ok += 1;
      }
      setMerchantRuleOffer(null);
      reloadLedger();
      announceResult({
        tone: "success",
        text: `已将其余 ${ok} 笔「${offer.merchant}」归类为「${offer.categoryName}」`,
      });
    } catch (err) {
      const parsed = parseEntryApiError(err);
      announceResult({
        tone: "error",
        text: `批量归类同商户账目失败：${parsed.message}`,
        refreshable: parsed.isRevisionConflict,
      });
    } finally {
      setRuleBusy(null);
    }
  };

  const saveMerchantPermanentRule = async () => {
    if (!merchantRuleOffer || ruleBusy != null) return;

    const offer = merchantRuleOffer;
    setRuleBusy("persist");
    try {
      const req = {
        matcher_type: "merchant_exact" as const,
        matcher_value: offer.merchant,
        category_id: offer.categoryId,
        priority: 100,
        enabled: true,
        reason: `同商户永久归类规则（${offer.merchant} → ${offer.categoryName}）`,
      };
      const res = await Rules.createRule({
        ...req,
        idempotency_key: buildRuleIdempotencyKey("create", req),
      });
      notifyPersistedRulesChanged();
      setMerchantRuleOffer(null);
      announceResult({
        tone: "success",
        text: `已保存永久归类规则「${res.rule.matcher_value} → ${offer.categoryName}」`,
        detail: `审计编号 ${res.audit_id}`,
      });
    } catch (err) {
      const parsed = parseDomainApiError(err);
      announceResult({
        tone: "error",
        text: `保存永久归类规则失败：${parsed.message}`,
        refreshable: parsed.isRevisionConflict,
      });
    } finally {
      setRuleBusy(null);
    }
  };

  /** 批量确认：单事务调用 Ledger.confirmEntries（全成功或全回滚），带 expected_revisions 与 idempotency_key。 */
  const handleBatchConfirm = async () => {
    if (selectedPendingRows.length === 0 || batchBusy) return;
    const targets = selectedPendingRows;
    const amount = ledgerStatusAmount(targets);
    setBatchBusy("confirm");
    setBatchProgress(`正在批量确认 ${targets.length} 笔…`);
    setFeedback(null);

    const expectedRevisions: Record<string, number> = {};
    for (const r of targets) expectedRevisions[r.entry_id] = r.revision;

    const batchSig = targets
      .map((r) => `${r.entry_id}:${r.revision}`)
      .sort()
      .join(",");
    if (!batchConfirmKeyRef.current || batchConfirmKeyRef.current.sig !== batchSig) {
      batchConfirmKeyRef.current = { sig: batchSig, key: generateIdempotencyKey("confirm") };
    }

    try {
      const results = await confirmEntries(
        targets.map((r) => r.entry_id),
        {
          idempotency_key: batchConfirmKeyRef.current.key,
          expected_revisions: expectedRevisions,
          reason: "账本待确认队列批量确认",
        },
        { dataset: info?.dataset, allRows: list },
      );
      batchConfirmKeyRef.current = null;
      setSelectedPendingIds([]);
      const firstAudit = results[0]?.audit_id ?? "";
      const lastAudit = results[results.length - 1]?.audit_id ?? "";
      announceResult({
        tone: "success",
        text: `已批量确认 ${results.length} 笔${amount ? "（合计 " + amount + "）" : ""}，已计入统计`,
        detail:
          results.length > 1
            ? `已写入 ${results.length} 条连续审计链记录（${firstAudit} … ${lastAudit}）`
            : `审计编号 ${firstAudit}`,
      });
      reloadLedger();
    } catch (err) {
      const parsed = parseEntryApiError(err);
      if (!parsed.retryable) {
        batchConfirmKeyRef.current = null;
      }
      announceResult({
        tone: "error",
        text: `批量确认未提交（已整批回滚）：${parsed.message}`,
        refreshable: parsed.isRevisionConflict,
      });
    } finally {
      setBatchBusy(null);
      setBatchProgress("");
    }
  };

  /** 批量改分类：逐笔携带 expected_revision 调用 updateEntry，改分类不自动确认。 */
  const handleBatchReclassify = async (categoryId: string | null) => {
    if (selectedPendingRows.length === 0 || batchBusy) return;
    const targets = selectedPendingRows;
    setBatchBusy("reclassify");
    const accountOptions = deriveAccountOptions(list);
    setFeedback(null);

    let okCount = 0;
    const failures: string[] = [];
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!;
      setBatchProgress(`正在改分类 ${i + 1}/${targets.length}…`);
      try {
        await updateEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_cat"),
            expected_revision: row.revision,
            category_id: categoryId ?? "",
            reason: "待确认队列批量修改分类",
          },
          { dataset: info?.dataset, accountOptions, currentRow: row, allRows: list },
        );
        okCount += 1;
      } catch (err) {
        const parsed = parseEntryApiError(err);
        failures.push(`${row.merchant_name ?? row.entry_id}：${parsed.message}`);
      }
    }

    setBatchBusy(null);
    setBatchProgress("");
    setSelectedPendingIds([]);
    reloadLedger();

    if (failures.length === 0) {
      announceResult({
        tone: "success",
        text: `已为 ${okCount} 笔待确认账目更新分类（仍保持待确认，未自动计入合计）`,
      });
    } else {
      announceResult({
        tone: "error",
        text: `批量改分类完成：成功 ${okCount} 笔，失败 ${failures.length} 笔`,
        detail: failures[0],
      });
    }
  };

  /** 批量排除（作废）：二次确认后逐笔携带 expected_revision 调用 voidEntry，绝不物理删除。 */
  const handleBatchExclude = async () => {
    if (selectedPendingRows.length === 0 || batchBusy) return;
    const targets = selectedPendingRows;
    setBatchBusy("exclude");
    setFeedback(null);

    let okCount = 0;
    const failures: string[] = [];
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!;
      setBatchProgress(`正在作废排除 ${i + 1}/${targets.length}…`);
      try {
        await voidEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_void"),
            expected_revision: row.revision,
            reason: "待确认队列批量排除作废",
          },
          { dataset: info?.dataset, currentRow: row, allRows: list },
        );
        okCount += 1;
      } catch (err) {
        const parsed = parseEntryApiError(err);
        failures.push(`${row.merchant_name ?? row.entry_id}：${parsed.message}`);
      }
    }

    setBatchBusy(null);
    setBatchProgress("");
    setSelectedPendingIds([]);
    reloadLedger();

    if (failures.length === 0) {
      announceResult({
        tone: "success",
        text: `已批量排除（作废）${okCount} 笔账目，记录仍保留在审计日志中`,
      });
    } else {
      announceResult({
        tone: "error",
        text: `批量排除完成：成功 ${okCount} 笔，失败 ${failures.length} 笔`,
        detail: failures[0],
      });
    }
  };

  if (rows.loading && !rows.data) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-12" />
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (rows.error || !summary) return <LoadError error={rows.error ?? null} onRetry={rows.reload} />;

  const waitingFor = inspectTarget && !detail.data ? { name: "账目明细", read: detail, close: () => setInspectTarget(null) }
    : needHistory && !history.data ? {
      name: importOpen ? "导入账单" : "历史账目",
      read: history,
      close: () => { setCreateOpen(false); setCreatePrefill(null); setEditTarget(null); setImportOpen(false); setDroppedCsv(null); },
    } : null;
  const dialogs = (<>
      {waitingFor && <Dialog open onOpenChange={open => { if (!open) waitingFor.close(); }}>
        <DialogContent size="sm" aria-describedby={undefined}>
          <DialogHeader><DialogTitle>{waitingFor.name}</DialogTitle></DialogHeader>
          {waitingFor.read.error ? <LoadError error={waitingFor.read.error} onRetry={waitingFor.read.reload} /> : <p role="status">正在读取相关流水…</p>}
          <Button variant="outline" onClick={waitingFor.close}>取消</Button>
        </DialogContent>
      </Dialog>}
      <EntryFormDialog
        mode="create"
        open={createOpen && (summary.total === 0 || !!history.data)}
        onClose={() => {
          setCreateOpen(false);
          setCreatePrefill(null);
        }}
        existingRows={history.data ?? EMPTY_LEDGER_ROWS}
        onSuccess={handleWriteSuccess}
        initialMerchant={createPrefill?.merchant}
        initialDate={createPrefill?.date}
        initialCategoryId={createPrefill?.categoryId}
        initialPastedFile={createPrefill?.pastedFile ?? null}
        autoFocusEvidence={createPrefill?.focusEvidence ?? false}
      />
      {importOpen && (
        <Suspense fallback={null}>
          <ImportWizardDialog
            open
            onClose={() => {
              setImportOpen(false);
              setDroppedCsv(null);
            }}
            existingEntries={history.data ?? EMPTY_LEDGER_ROWS}
            initialDroppedFile={droppedCsv}
            onConsumedDroppedFile={() => setDroppedCsv(null)}
            onImported={() => reloadLedger()}
            onGoToPending={handleGoToPending}
          />
        </Suspense>
      )}
      {splitsTarget && (
        <EntrySplitsTagsDrawer
          open
          entryId={splitsTarget.entry_id}
          entryTitle={splitsTarget.merchant_name ?? splitsTarget.category_name}
          totalAmountMinor={splitsTarget.amount_minor}
          currency={splitsTarget.currency}
          direction={splitsTarget.direction}
          initialTagIds={splitsTarget.tags?.map((t) => t.tag_id)}
          onClose={() => setSplitsTarget(null)}
          onSuccess={(msg) => {
            setSplitsTarget(null);
            reloadLedger();
            announceResult({ tone: "success", text: msg });
          }}
        />
      )}
    </>);

  if (summary.total === 0) {
    return (<>
      <div className="grid gap-4" data-testid="ledger-page">
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
        <div
          data-testid="ledger-review-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="num inline-flex h-7 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-medium text-muted-foreground">
              <ClockAlert className="size-3.5" aria-hidden="true" />
              0 笔待核对
            </span>
            <a
              href="#/agents"
              data-testid="ledger-agents-link"
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Cpu className="size-3.5" aria-hidden="true" />
              Agent 连接
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setImportOpen(true)} data-testid="ledger-open-import-btn">
              <FileUp className="size-4" aria-hidden="true" />
              导入账单
            </Button>
          </div>
        </div>
        <GhostDeck
          shape="portrait"
          icon={ReceiptText}
          objectLabel="消费小票"
          title="还没有账单 · 导入账单、接入 Agent 或手动记一笔"
          description={LEDGER_EMPTY_DESCRIPTION}
          testId="ledger-empty-ghost-deck"
          actions={
            <>
              <Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" aria-hidden="true" />
                记一笔
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                <FileUp className="size-4" aria-hidden="true" />
                导入账单
              </Button>
            </>
          }
        />
      </div>
      {dialogs}
    </>);
  }

  const covered = summary.current_covered_days;
  const currentMinor = summary.current_minor;
  const prevTotal = summary.previous_minor;
  const deferring = deferredTriage && pendingIdSet.has(deferredTriage.row.entry_id);
  const queueCount = deferring ? visiblePending.length : pendingCount;
  const pendingAmount = deferring ? ledgerStatusAmount(visiblePending)
    : summary.pending_amount_minor != null && summary.pending_currency
      ? formatCurrencyAmount(summary.pending_amount_minor, summary.pending_currency) : null;
  const excludedAmount = summary.excluded_amount_minor != null && summary.excluded_currency ? formatCurrencyAmount(summary.excluded_amount_minor, summary.excluded_currency) : null;
  const excludedCount = (summary.status_counts.excluded ?? 0) + (summary.status_counts.voided ?? 0);
  const dailyAverage = daySummary?.daily_covered_days ? Math.round(daySummary.daily_total_minor / daySummary.daily_covered_days) : null;
  const prevStart = addDays(asOf, -59);
  const prevEnd = addDays(asOf, -30);
  const openLedgerDayDrill = (idx: number) => {
    const day = days[idx];
    if (!day) return;
    setDrill({
      title: `每日分析 · ${day.date}`,
      dayIndex: idx,
      subtitle: day.state === "gap" ? "当日存在来源缺口" : "当日来源正常",
      day,
      evidenceSummary: day.state === "gap" ? "覆盖核验 · 该日存在来源缺口" : "覆盖核验 · 当日来源正常",
      evidence: (
        <p className="text-xs text-muted-foreground">
          {day.state === "gap"
            ? `业务日 ${day.date} 未被全部账单来源覆盖，缺口日不按 0 参与日均计算。`
            : `统计范围：${day.date} 北京时间，日均基准来自近 ${dailyWindowDays} 天已覆盖日。`}
        </p>
      ),
      actions: (
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => {
                setDrill(null);
                openCreateModal({ date: day.date });
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              补记该日一笔
            </Button>
            {scoped && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="ledger-reset-filters-btn"
                onClick={() => {
                  setSelectedAccountId("");
                  setSelectedChartDate(null);
                  setOnlyWithEvidence(false);
                  setSelectedTagIds([]);
                  announceResult({ tone: "success", text: "已重置筛选" });
                }}
              >
                重置筛选
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="max-md:h-10"
              onClick={() => {
                setSelectedChartDate(day.date);
                setDrill(null);
                setLiveAnnouncement("已按日期 " + day.date + " 筛选流水");
                requestAnimationFrame(() => document.getElementById("ledger-all-entries")?.scrollIntoView({ block: "start" }));
              }}
            >
              只看表格该日
            </Button>
          </div>
          <Button type="button" size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDrill(null)}>
            关闭
          </Button>
        </div>
      ),
    });
  };

  return (<>
    <div
      className={cn("grid min-w-0 gap-4 [&>*]:min-w-0", selectedPendingRows.length > 0 && "pb-24 max-md:pb-32")}
      data-testid="ledger-page"
      data-ledger-view={viewMode}
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="ledger-live-region">
        {liveAnnouncement}
      </div>

      <div
        data-testid="ledger-review-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          {queueCount > 0 ? (
            <button
              type="button"
              data-testid="ledger-pending-pill"
              onClick={handleGoToPending}
              className="num inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-warning/40 bg-warning-bg px-3 text-xs font-medium text-warning transition-colors hover:bg-warning-bg/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-10"
            >
              <ClockAlert className="size-3.5 shrink-0" aria-hidden="true" />
              <span>待核对 {queueCount} 笔</span>
            </button>
          ) : (
            <span
              data-testid="ledger-pending-pill"
              className="num inline-flex h-8 items-center gap-1.5 rounded-full border border-positive/30 bg-positive-bg px-3 text-xs font-medium text-positive max-md:h-10"
            >
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span>0 笔待核对</span>
            </span>
          )}
          <a
            href="#/agents"
            data-testid="ledger-agents-link"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-10"
          >
            <Cpu className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Agent 连接</span>
          </a>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="切换流水视图"
            className="inline-flex items-center rounded-lg border border-border bg-muted/60 p-0.5"
          >
            <button
              type="button"
              aria-pressed={viewMode === "list"}
              data-testid="ledger-view-list"
              onClick={showList}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-9",
                viewMode === "list"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <List className="size-3.5" aria-hidden="true" />
              <span>列表</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "calendar"}
              data-testid="ledger-view-calendar"
              onClick={showCalendar}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-9",
                viewMode === "calendar"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <CalendarDays className="size-3.5" aria-hidden="true" />
              <span>月历</span>
            </button>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={() => setImportOpen(true)}
            data-testid="ledger-open-import-btn"
            aria-label="导入账单"
            title="导入账单"
          >
            <FileUp className="size-4" aria-hidden="true" />
            <span>导入账单</span>
          </Button>
        </div>
      </div>

      {/* 写操作结果行内反馈条（遵循 LAYOUT-SYSTEM-V1 §7.6，不用浮动 toast） */}
      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          aria-live={feedback.tone === "error" ? "assertive" : "polite"}
          data-testid="ledger-feedback-banner"
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border p-3 text-xs max-md:flex-wrap",
            feedback.tone === "success"
              ? "border-positive/35 bg-positive-bg text-positive"
              : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          <div className="flex min-w-0 items-start gap-2 max-md:flex-1">
            {feedback.tone === "success" ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <p className="font-medium text-foreground">{feedback.text}</p>
              {feedback.detail && <p className="mt-0.5 text-muted-foreground">{feedback.detail}</p>}
            </div>
          </div>
          {/* 手机：group 用 contents 展开成 banner 的直接子项，靠 order 让 × 留在首行右上角、刷新按钮折到下一行整行 */}
          <div className="flex shrink-0 items-center gap-1.5 max-md:contents">
            {merchantRuleOffer && feedback.tone === "success" && (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="max-md:order-3 max-md:h-9"
                  disabled={ruleBusy != null}
                  onClick={() => void applyMerchantRuleOffer()}
                  data-testid="ledger-merchant-rule-offer-btn"
                >
                  <Tags className="size-3.5" aria-hidden="true" />
                  {ruleBusy === "batch"
                    ? "正在归类…"
                    : `同商户 ${merchantRuleOffer.matchingRows.length} 笔均设为「${merchantRuleOffer.categoryName}」`}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  className="max-md:order-4 max-md:h-9"
                  disabled={ruleBusy != null}
                  onClick={() => void saveMerchantPermanentRule()}
                  data-testid="ledger-merchant-rule-persist-btn"
                >
                  <BookmarkPlus className="size-3.5" aria-hidden="true" />
                  {ruleBusy === "persist" ? "正在保存…" : "保存为永久规则"}
                </Button>
              </>
            )}
            {feedback.refreshable && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="max-md:order-3 max-md:h-9 max-md:basis-full"
                onClick={() => {
                  reloadLedger();
                  setFeedback(null);
                }}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新最新数据
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="max-md:order-2 max-md:size-9 max-md:px-0"
              aria-label="关闭操作提示"
              onClick={() => setFeedback(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {deferredTriage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="ledger-deferred-triage-banner"
          className="flex items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-bg px-3.5 py-2 text-xs text-foreground"
        >
          <span className="min-w-0 truncate">
            {deferredTriage.action === "confirm" ? "将在 4 秒内确认入账：" : "将在 4 秒内排除作废："}
            <strong className="font-medium">{deferredTriage.row.merchant_name ?? "未知商户"}</strong>（
            <span className="num">
              {masked ? PRIVACY_MASK_TEXT : money(deferredTriage.row.amount_minor, deferredTriage.row.currency)}
            </span>）
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={cancelDeferredTriage}
            data-testid="ledger-deferred-undo-btn"
          >
            <Undo2 className="size-3.5" aria-hidden="true" />
            撤销
          </Button>
        </div>
      )}

      {(viewMode === "list" || deferredTriage || selectedPendingRows.length > 0) && queueCount > 0 && (
        <div
          id="ledger-pending-section"
          ref={pendingSectionRef}
          tabIndex={-1}
          className="flex scroll-mt-28 flex-col gap-2 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-md:scroll-mt-24"
        >
          {(pendingPreview.error || pendingFull.error) && (
            <LoadError error={pendingFull.error ?? pendingPreview.error ?? null} onRetry={pendingFull.error ? pendingFull.reload : pendingPreview.reload} />
          )}
          <PendingQueue
            rows={visiblePending}
            expanded={pendingExpanded}
            onExpand={setPendingExpanded}
            totalCount={queueCount}
            amount={deferredTriage || !pendingAmount ? null : masked ? PRIVACY_MASK_TEXT : pendingAmount}
            ready={pendingExpanded ? Boolean(pendingFull.data) : Boolean(pendingFull.data || pendingPreview.data)}
            selectedIds={selectedPendingIds}
            inspectedEntryId={inspectTarget?.entry_id ?? null}
            modalOpen={anyModalOpen}
            disableJkNavigation={keymapMode === "vim"}
            onChangeSelectedIds={setSelectedPendingIds}
            onSelectRow={setInspectTarget}
            onQuickEdit={setEditTarget}
            onQuickConfirm={(row) => scheduleDeferredTriage("confirm", row)}
            onQuickExclude={(row) => scheduleDeferredTriage("exclude", row)}
          />
          {visiblePending.length > 0 && (
            receiptDeckExpanded ? (
              <div
                data-testid="ledger-receipt-deck-expanded"
                className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-card px-3.5 py-2.5"
              >
                <PendingReceiptDeck
                  rows={visiblePending}
                  onInspect={(row) => setInspectTarget(row)}
                  onQuickConfirm={(row) => scheduleDeferredTriage("confirm", row)}
                  onQuickExclude={(row) => scheduleDeferredTriage("exclude", row)}
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-hairline pt-2 text-2xs text-muted-foreground">
                  <span>收起小票叠后可直接在首屏查看下方账本筛选与流水表</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-testid="ledger-receipt-deck-toggle"
                    aria-expanded={true}
                    onClick={() => toggleReceiptDeckExpanded(false)}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    收起小票叠
                    <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ) : (
              <div
                data-testid="ledger-receipt-deck-collapsed-bar"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-hairline bg-card px-4 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                  <ReceiptText className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                  <span className="font-medium text-foreground">待确认小票叠</span>
                  <span className="num text-muted-foreground">
                    第 1 / {visiblePending.length} 张 · 点按展开翻阅实体小票
                  </span>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  data-testid="ledger-receipt-deck-toggle"
                  aria-expanded={false}
                  onClick={() => toggleReceiptDeckExpanded(true)}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  展开小票叠
                  <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            )
          )}
        </div>
      )}

      {viewMode === "list" && <div id="ledger-overview" className="scroll-mt-28 max-md:scroll-mt-24">
        <KpiStrip columns={3} data-testid="ledger-kpi-grid">
          <KpiCell
            className="border-b sm:col-span-2 xl:col-span-1 xl:border-r xl:border-b-0"
            label="近 30 天已确认"
            icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden="true" />}
            value={masked && currentMinor != null ? PRIVACY_MASK_TEXT : money(currentMinor)}
            badge={
              currentMinor != null && prevTotal != null && prevTotal > 0 ? (
                <DeltaBadge
                  state={currentMinor > prevTotal ? "up" : currentMinor < prevTotal ? "down" : "flat"}
                  ratio={(currentMinor - prevTotal) / prevTotal}
                />
              ) : (
                <DeltaBadge state="not_comparable" reason="不可比" />
              )
            }
            conclusion={
              summary.current_missing_fx
                ? "有外币流水尚未结算为人民币"
                : covered > 0 && currentMinor != null
                  ? `覆盖的 ${covered} 天里日均 ${masked ? PRIVACY_MASK_TEXT : money(Math.round(currentMinor / covered))}`
                  : "这 30 天没有来源覆盖"
            }
            footnote={`${mmdd(addDays(asOf, -29))} 至 ${mmdd(asOf)} · 只算已确认 · 缺口日不当 0 天`}
          />
          <KpiCell
            className="border-b sm:border-r sm:border-b-0"
            label="待确认"
            icon={<ClockAlert className="size-4" strokeWidth={1.75} aria-hidden="true" />}
            value={`${queueCount}`}
            unit="笔"
            conclusion={queueCount ? (pendingAmount ? (masked ? PRIVACY_MASK_TEXT : pendingAmount) + " 不计入合计" : "含不同币种或方向，分别核对") : "没有要处理的"}
            footnote="勾选可批量确认；确认后才进合计"
          />
          <KpiCell
            label="不计入 / 已作废"
            icon={<Ban className="size-4" strokeWidth={1.75} aria-hidden="true" />}
            value={`${excludedCount}`}
            unit="笔"
            conclusion={excludedCount ? (excludedAmount ? (masked ? PRIVACY_MASK_TEXT : excludedAmount) + " 永远不进合计" : "不同币种或方向的记录均已排除") : "没有被排除或作废的账"}
            footnote="重复、排除或作废；保留审计记录，不物理删除"
          />
        </KpiStrip>
      </div>}

      {viewMode === "list" && (
        <div id="ledger-trends" className="grid scroll-mt-28 gap-4 xl:grid-cols-5 2xl:grid-cols-12 max-md:scroll-mt-24">
          {/* xl 两卡等高：每日图卡的内容区 flex-1 + 图表 fill，跟随右侧 Top 8 卡拉伸，不在图下留空 */}
          <Section
            className={cn("xl:col-span-3 2xl:col-span-7", PHONE_CARD)}
            contentClassName="flex flex-1 flex-col"
            title={`近 ${dailyWindowDays} 天每日`}
            icon={ChartColumnBig}
            description="实心为已确认，虚框为待确认（不计入合计），斜线表示当日暂无来源记录，虚线为日均参考"
            action={
              <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="每日柱图时间窗口">
                {([14, 30, 90] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={dailyWindowDays === d}
                    onClick={() => setDailyWindowDays(d)}
                    className={cn(
                      "min-h-6 rounded-sm px-2 text-2xs font-medium transition-colors",
                      dailyWindowDays === d ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {d}天
                  </button>
                ))}
              </div>
            }
          >
            {chart.error ? <LoadError error={chart.error} onRetry={chart.reload} /> : !daySummary ? <p role="status">正在读取每日金额…</p> : daySummary.daily_missing_fx ? <p className="text-sm text-muted-foreground">所选时段有外币流水尚未结算为人民币，暂时无法绘制每日金额。</p> : <LedgerDailyChart
              ready={chartsReady}
              fill
              days={days}
              average={dailyAverage}
              selectedDate={drill?.day?.date ?? selectedChartDate}
              onDayClick={(day) => {
                const idx = days.findIndex((d) => d.date === day.date);
                if (idx >= 0) openLedgerDayDrill(idx);
              }}
            />}
          </Section>
          <Section
            className={cn("xl:col-span-2 2xl:col-span-5", PHONE_CARD)}
            title="商户 Top 8 · 对比前 30 天"
            icon={Store}
            description={
              summary.prev_covered
                ? `粗条为近 30 天，细条为 ${mmdd(prevStart)} 至 ${mmdd(prevEnd)}，仅统计已确认`
                : "前 30 天记录不完整，仅展示本期支出"
            }
          >
            {summary.merchant_missing_fx ? <p className="text-sm text-muted-foreground">商户流水含未结算外币，暂时无法按人民币排名。</p> : <MerchantCompareBars
              ready={chartsReady}
              rows={summary.merchants}
              prevCovered={summary.prev_covered}
              onMerchantClick={(merchant) => {
                setDrill({
                  title: merchant.merchant,
                  subtitle: summary.prev_covered
                    ? `近 30 天对比 ${mmdd(prevStart)} 至 ${mmdd(prevEnd)}`
                    : "近 30 天消费趋势与历史明细",
                  headerLeading: <BrandIcon merchant={merchant.merchant} size="lg" decorative />,
                  merchant: merchant.merchant,
                  evidenceSummary: summary.prev_covered
                    ? "对比口径 · 前后 30 天均已覆盖"
                    : "对比口径 · 前 30 天来源未完全覆盖",
                  evidence: (
                    <p className="text-xs text-muted-foreground">
                      按商户名称「{merchant.merchant}」汇总已确认支出；待确认与作废记录不计入区间对比。
                    </p>
                  ),
                  actions: (
                    <div className="flex w-full items-center justify-between gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="max-md:h-10"
                        onClick={() => {
                          setDrill(null);
                          openCreateModal({ merchant: merchant.merchant });
                        }}
                      >
                        <Plus className="size-3.5" aria-hidden="true" />
                        记一笔该商户
                      </Button>
                      <Button type="button" size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDrill(null)}>
                        关闭
                      </Button>
                    </div>
                  ),
                });
              }}
            />}
            {!summary.merchant_missing_fx && summary.merchant_rest_count > 0 && (
              <p className="num mt-3 text-xs text-muted-foreground">
                其余 {summary.merchant_rest_count} 个商户合计 {masked ? PRIVACY_MASK_TEXT : money(summary.merchant_rest_minor)}
              </p>
            )}
          </Section>
        </div>
      )}

      {viewMode === "calendar" ? (
        calendar.month ? <>
          <LedgerCalendarView
            review={calendar.data} month={calendar.month} days={calendar.days} loading={calendar.loading} error={calendar.error}
            today={cutoff?.slice(0, 10)} onRetry={calendar.reload} selectedDate={selectedChartDate}
            onMonthChange={calendar.onMonthChange} onOpenFolio={() => setFolioOpen(true)}
            onSelectDate={showDay}
          />
          {folioOpen && <MonthlyReviewReader calendar={calendar} onOpenChange={setFolioOpen} />}
        </> : <Skeleton className="h-80 w-full rounded-xl" />
      ) : viewMode === "day" && selectedChartDate && selectedChartDate <= asOf ? (
        <LedgerDayStatement date={selectedChartDate} today={asOf} calendar={calendar} onDate={showDay} onCalendar={showCalendar} />
      ) : null}

      {viewMode !== "calendar" && (
        <Section
          anchorId="ledger-all-entries"
          size="sm"
          className={cn(
            PHONE_CARD,
            "gap-3 [&>[data-slot=card-header]]:items-center",
            "[&_input[aria-label=搜索流水]]:placeholder:text-(--ledger-sub) [&_input[aria-label=搜索流水]]:placeholder:opacity-100",
            // 超窄屏优先保留排序方向、分组和导出的完整文字。
            "max-[390px]:[&_[data-testid=entry-mobile-sort]~button_svg]:hidden max-[390px]:[&_[data-testid=entry-mobile-sort]~button]:px-2",
            "max-[390px]:[&_[data-testid=entry-mobile-sort]]:px-1.5 max-[390px]:[&_[data-testid=entry-mobile-sort]]:text-xs",
            // 跳过作废或分组行。仅首个可操作行在静止时保留提示，悬停和键盘焦点仍由表格处理。
            "sm:[&_tr:nth-child(1_of_tr:has([data-entry-action-trigger])):not(:hover,:focus-within)_div:has(>[data-entry-action-trigger])]:opacity-60",
            viewMode === "list" && [
              "[&>[data-slot=card-header]>div:first-child]:min-w-fit [&>[data-slot=card-header]>div:first-child]:flex-none",
              "[&>[data-slot=card-header]>div:last-child]:grow max-sm:[&>[data-slot=card-header]>div:last-child]:contents",
            ],
            "[&_[data-slot=toggle-group-item][data-state=on]]:bg-[var(--ledger-selected)]! [&_[data-slot=toggle-group-item][data-state=on]]:font-semibold [&_[data-slot=toggle-group-item][data-state=on]]:shadow-none",
            // 全账本的待确认笔数由核对条显示，限定范围后保留筛选器自己的计数。
            !scoped && "[&_[data-slot=toggle-group-item]>.num.text-warning]:hidden",
          )}
          title={viewMode === "day" ? "当日流水" : "全部流水"}
          icon={ReceiptText}
          description={viewMode === "day" && (selectedAccountId || onlyWithEvidence || selectedTagIds.length > 0)
            ? "已限定筛选范围，小票仍包含全日流水。" : undefined}
          action={
            <div className={cn("flex min-w-0 flex-1 flex-wrap items-center gap-2", viewMode === "list" && "max-sm:contents")}>
              {viewMode === "day" && <Button type="button" size="sm" variant="outline"
                className="rounded-full" aria-expanded={dayTools} data-testid="ledger-day-tools"
                onClick={() => setDayTools(value => !value)}>
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />{dayTools ? "收起筛选" : "筛选与导出"}
              </Button>}
              {!dayToolsCollapsed && <>
                <LedgerEvidenceFilter
                  count={evidenceState.count}
                  loading={evidenceState.loading}
                  error={evidenceState.error}
                  errorId="ledger-scoped-summary-error"
                  active={onlyWithEvidence}
                  onToggle={() => setOnlyWithEvidence(value => !value)}
                />
                <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:order-last max-sm:grid max-sm:w-full max-sm:grid-cols-2">
                  <DatePicker
                    value={selectedChartDate ?? ""}
                    onValueChange={(nextIso) => {
                      if (viewMode === "day") {
                        if (nextIso) showDay(nextIso);
                        else showList();
                        return;
                      }
                      setSelectedChartDate(nextIso || null);
                      setLiveAnnouncement(nextIso ? `已按日期 ${nextIso} 筛选账本流水` : "已清除日期筛选");
                    }}
                    today={asOf || undefined}
                    maxDate={viewMode === "day" ? asOf : undefined}
                    placeholder="按日期筛选"
                    clearable
                    size="sm"
                    className="w-full min-w-0 max-w-full sm:w-48"
                    aria-label="按业务日期筛选流水"
                    data-testid="ledger-date-filter"
                  />
                  <AccountSelect
                    value={selectedAccountId}
                    onValueChange={setSelectedAccountId}
                    accounts={allAccounts}
                    noneValue=""
                    noneLabel="全部账户"
                    placeholder="全部账户"
                    includeArchived
                    size="sm"
                    className="w-full min-w-0 max-w-full sm:w-52"
                    aria-label="按账户筛选流水"
                    data-testid="ledger-account-filter"
                  />
                </div>
              </>}
            </div>
          }
        >
          {!dayToolsCollapsed && (selectedChartDate || selectedAccountObj || availableTags.length > 0) && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {selectedChartDate && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => viewMode === "day" ? showList() : setSelectedChartDate(null)}
                  data-testid="ledger-clear-chart-date-filter"
                >
                  已筛选 {selectedChartDate}（{tableSummary?.total ?? "…"} 笔）
                  <X className="size-3" aria-hidden="true" />
                </Button>
              )}
              {selectedAccountObj && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setSelectedAccountId("")}
                  data-testid="ledger-clear-account-filter"
                >
                  账户：{selectedAccountObj.name}（{tableSummary?.total ?? "…"} 笔）
                  <X className="size-3" aria-hidden="true" />
                </Button>
              )}
              {availableTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1" data-testid="ledger-tag-filter-bar">
                  {availableTags.slice(0, 8).map((tag) => {
                    const active = selectedTagIds.includes(tag.tag_id);
                    return (
                      <button
                        key={tag.tag_id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setSelectedTagIds((prev) =>
                            prev.includes(tag.tag_id)
                              ? prev.filter((id) => id !== tag.tag_id)
                              : [...prev, tag.tag_id],
                          )
                        }
                        className={cn(
                          "inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          active
                            ? "border-primary/40 bg-primary/12 text-primary"
                            : "border-border-hairline bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        #{tag.name}
                      </button>
                    );
                  })}
                  {selectedTagIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedTagIds([])}
                      className="cursor-pointer rounded-sm px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      清空标签
                    </button>
                  )}
                </div>
              )}
              {[onlyWithEvidence, Boolean(selectedChartDate), Boolean(selectedAccountId), selectedTagIds.length > 0].filter(Boolean).length >= 2 && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  data-testid="ledger-clear-all-filters-btn"
                  onClick={() => {
                    setOnlyWithEvidence(false);
                    if (viewMode === "day") showList();
                    else setSelectedChartDate(null);
                    setSelectedAccountId("");
                    setSelectedTagIds([]);
                    setLiveAnnouncement("已重置全部筛选条件");
                  }}
                >
                  清空筛选
                </Button>
              )}
            </div>
          )}
          {scopedSummary.error && (
            <div id="ledger-scoped-summary-error" data-testid="ledger-scoped-summary-error">
              <LoadError error={scopedSummary.error} onRetry={scopedSummary.reload} />
            </div>
          )}
          <LedgerTable
            toolsCollapsed={dayToolsCollapsed}
            scope={scope}
            version={readVersion}
            summary={tableSummary}
            selectedId={inspectTarget?.entry_id}
            onInspect={setInspectTarget}
            focusedEntryId={keymapMode === "vim" ? focusedEntryId : null}
            onVisibleRowsChange={setVisibleLedgerRows}
            onEdit={setEditTarget}
            onVoid={setVoidTarget}
            onSplitTags={(row) => setSplitsTarget(row)}
            onCreateClick={openEmptyCreate}
            onExportFeedback={(result) => announceResult({ tone: result.ok ? "success" : "error", text: result.text, detail: result.detail })}
          />
        </Section>
      )}

      {/* 底部浮动待确认批量操作条 */}
      <PendingBatchBar
        selectedRows={selectedPendingRows}
        busyAction={batchBusy}
        progressText={batchProgress}
        onBatchConfirm={() => void handleBatchConfirm()}
        onBatchReclassify={(catId) => void handleBatchReclassify(catId)}
        onBatchExclude={() => void handleBatchExclude()}
        onClearSelection={() => setSelectedPendingIds([])}
      />

      {/* 编辑账目居中弹窗 */}
      <EntryFormDialog
        mode="edit"
        open={editTarget != null && !!history.data}
        entry={editTarget}
        onClose={() => setEditTarget(null)}
        existingRows={history.data ?? EMPTY_LEDGER_ROWS}
        onSuccess={handleWriteSuccess}
        onRefreshRequested={reloadLedger}
      />

      {/* 统一账目深度分析侧边栏（供待确认队列及图表跳转单笔复用） */}
      <EntryDetailDrawer
        row={detail.data ? inspectTarget : null}
        allRows={detail.data ?? EMPTY_LEDGER_ROWS}
        onClose={() => setInspectTarget(null)}
        onSelectEntry={(next) => setInspectTarget(next)}
        onEdit={(row) => setEditTarget(row)}
        onSplitsTags={(row) => setSplitsTarget(row)}
        onVoid={(row) => setVoidTarget(row)}
        onMutated={handleWriteSuccess}
        onCreateSimilar={(row) =>
          openCreateModal({
            merchant: row.merchant_name ?? undefined,
            categoryId: row.category_id,
          })
        }
      />

      {/* 作废二次确认弹窗 */}
      <EntryVoidDialog
        open={voidTarget != null}
        entry={voidTarget}
        allRows={list}
        onClose={() => setVoidTarget(null)}
        onVoided={handleWriteSuccess}
        onRefreshRequested={reloadLedger}
      />

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.day && drillRows.data ? drillRows.data.length + " 笔记录 · " + drill.subtitle : drill?.subtitle}
        headerLeading={drill?.headerLeading}
        evidence={drill?.evidence}
        evidenceSummary={drill?.evidenceSummary}
        actions={drill?.actions}
        navigation={
          drill?.dayIndex != null && days.length > 1
            ? {
                index: drill.dayIndex,
                total: days.length,
                prevLabel: "前一天",
                nextLabel: "后一天",
                onPrev: () => openLedgerDayDrill(Math.max(0, drill.dayIndex! - 1)),
                onNext: () => openLedgerDayDrill(Math.min(days.length - 1, drill.dayIndex! + 1)),
              }
            : undefined
        }
      >
        {drillRows.error ? <LoadError error={drillRows.error} onRetry={drillRows.reload} /> : !drillRows.data ? <p role="status">正在读取明细…</p> : drill?.day ? (
          <DayDetailPanel date={drill.day.date} allRows={drillRows.data} dailyAvgMinor={dailyAverage} isGapDay={drill.day.state === "gap"}
            onSelectEntry={row => { setDrill(null); setInspectTarget(row); }} />
        ) : drill?.merchant ? <MerchantDetailPanel merchantName={drill.merchant} allRows={drillRows.data} asOf={asOf} prevCovered={summary.prev_covered}
          onSelectEntry={row => { setDrill(null); setInspectTarget(row); }} /> : null}
      </ChartDetailSheet>

      <Sheet open={accountChartsOpen} onOpenChange={setAccountChartsOpen}>
        <SheetContent
          side="right"
          size="lg"
          data-testid="ledger-account-charts-sheet"
          className="gap-0 overflow-hidden"
        >
          <SheetHeader className="border-b border-border pr-12">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold">
              <BarChart3 className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              账户消费与趋势分析
            </SheetTitle>
            <SheetDescription className="text-xs">
              按人民币统计已确认支出。选择账户可查看近 6 个月的走势和流水。
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto p-4">
            {confirmed.error ? <LoadError error={confirmed.error} onRetry={confirmed.reload} /> : !accountAnalytics ? <p role="status">正在读取账户流水…</p> : accountAnalytics.structure.totalAccounts === 0 ? (
              <EmptyState
                variant="no_data"
                layout="compact"
                icon={BarChart3}
                title="暂无账户分析数据"
                description="在设置中添加账户并确认支出流水后，即可在此查看各账户消费占比与趋势。"
              />
            ) : (
              <AccountAnalyticsCharts
                analytics={accountAnalytics}
                onSelectAccount={(accountId) => {
                  setSelectedAccountId(accountId);
                  setAccountChartsOpen(false);
                  setLiveAnnouncement("已按所选账户筛选账本流水");
                }}
                className="mb-0 lg:grid-cols-1 [&>*]:lg:col-span-1"
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
    {dialogs}
  </>);
}

const FILTER_REASON_OPTIONS: { key: string; label: string }[] = [
  { key: "missing_evidence", label: pendingReason("missing_evidence") },
  { key: "amount_inferred", label: pendingReason("amount_inferred") },
  { key: "source_conflict", label: pendingReason("source_conflict") },
  { key: "duplicate_candidate", label: pendingReason("duplicate_candidate") },
];

/** 默认折叠的待确认摘要：支持每行 checkbox 与全选、键盘分拣（j/k/Enter/e/c/x）。 */
function PendingQueue({
  rows,
  expanded,
  onExpand,
  totalCount,
  amount,
  ready,
  selectedIds,
  inspectedEntryId = null,
  modalOpen = false,
  disableJkNavigation = false,
  onChangeSelectedIds,
  onSelectRow,
  onQuickEdit,
  onQuickConfirm,
  onQuickExclude,
}: {
  rows: EntryRow[];
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  totalCount: number;
  amount: string | null;
  ready: boolean;
  selectedIds: string[];
  inspectedEntryId?: string | null;
  modalOpen?: boolean;
  disableJkNavigation?: boolean;
  onChangeSelectedIds: (next: string[]) => void;
  onSelectRow: (row: EntryRow) => void;
  onQuickEdit?: (row: EntryRow) => void;
  onQuickConfirm?: (row: EntryRow) => void;
  onQuickExclude?: (row: EntryRow) => void;
}) {
  const { masked } = usePrivacy();
  const [reasonFilter, setReasonFilter] = useState<string>("all");
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [keyboardActive, setKeyboardActive] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobile();

  const countByKey = rows.reduce<Record<string, number>>((acc, row) => {
    const key = row.pending_reason ?? "other";
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  const extraReasons = Object.keys(countByKey).filter(
    (k) => !FILTER_REASON_OPTIONS.some((opt) => opt.key === k),
  );
  const filterOptions = [
    ...FILTER_REASON_OPTIONS,
    ...extraReasons.map((key) => ({ key, label: pendingReason(key === "other" ? null : key) })),
  ];
  const filteredRows = useMemo(() => reasonFilter === "all" ? rows
    : rows.filter(row => (row.pending_reason ?? "other") === reasonFilter), [reasonFilter, rows]);
  const visible = expanded ? filteredRows : rows.slice(0, PENDING_PREVIEW_COUNT);
  const hiddenCount = Math.max(0, totalCount - visible.length);
  const canToggle = totalCount > PENDING_PREVIEW_COUNT;
  const activeOptionLabel = filterOptions.find((o) => o.key === reasonFilter)?.label ?? "全部原因";

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const visibleSelectedCount = visible.filter((r) => selectedSet.has(r.entry_id)).length;
  const allVisibleSelected = visible.length > 0 && visibleSelectedCount === visible.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  useEffect(() => {
    if (visible.length === 0) {
      setKeyboardActive(false);
      setFocusedIdx(0);
      return;
    }
    setFocusedIdx((prev) => Math.min(prev, visible.length - 1));
  }, [visible.length]);

  const useVirtualWindow = !isMobile && visible.length > PENDING_VIRTUAL_THRESHOLD;

  useEffect(() => {
    setKeyboardActive(false);
    setFocusedIdx(0);
    setScrollTop(0);
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [reasonFilter]);

  useEffect(() => {
    if (!keyboardActive || !listScrollRef.current) return;
    const el = listScrollRef.current;
    if (!useVirtualWindow) {
      el.querySelector('[data-kbd-focused="true"]')?.scrollIntoView({ block: "nearest" });
      return;
    }
    const rowTop = focusedIdx * PENDING_VIRTUAL_ROW_HEIGHT;
    const rowBottom = rowTop + PENDING_VIRTUAL_ROW_HEIGHT;
    if (rowTop < el.scrollTop) {
      el.scrollTop = rowTop;
      setScrollTop(rowTop);
    } else if (rowBottom > el.scrollTop + PENDING_VIRTUAL_VIEWPORT_HEIGHT) {
      const next = Math.max(0, rowBottom - PENDING_VIRTUAL_VIEWPORT_HEIGHT);
      el.scrollTop = next;
      setScrollTop(next);
    }
  }, [focusedIdx, keyboardActive, useVirtualWindow]);

  useEffect(() => {
    if (!keyboardActive) return;
    const leaveKeyboardMode = () => setKeyboardActive(false);
    window.addEventListener("pointerdown", leaveKeyboardMode, true);
    return () => window.removeEventListener("pointerdown", leaveKeyboardMode, true);
  }, [keyboardActive]);

  useEffect(() => {
    if (modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      const logicalKey = getLogicalShortcutKey(e);
      const lower = logicalKey.toLowerCase();
      if (e.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"]')) return;
      if (visible.length === 0 || disableJkNavigation) return;
      if (lower === "j") {
        e.preventDefault();
        setKeyboardActive(true);
        setFocusedIdx((prev) => keyboardActive ? (prev + 1) % visible.length : 0);
        return;
      }
      if (lower === "k") {
        e.preventDefault();
        setKeyboardActive(true);
        setFocusedIdx((prev) => keyboardActive ? (prev - 1 + visible.length) % visible.length : visible.length - 1);
        return;
      }
      if (!keyboardActive || e.repeat) return;
      if (e.key === "Tab") {
        setKeyboardActive(false);
        return;
      }
      const current = visible[Math.min(focusedIdx, visible.length - 1)];
      if (!current) return;
      if (e.key === "Enter") {
        e.preventDefault();
        onSelectRow(current);
      } else if (lower === "e") {
        e.preventDefault();
        onQuickEdit?.(current);
      } else if (lower === "c") {
        e.preventDefault();
        onQuickConfirm?.(current);
      } else if (lower === "x") {
        e.preventDefault();
        onQuickExclude?.(current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen, disableJkNavigation, visible, focusedIdx, keyboardActive, onSelectRow, onQuickEdit, onQuickConfirm, onQuickExclude]);

  const toggleOne = (entryId: string) => {
    if (selectedSet.has(entryId)) {
      onChangeSelectedIds(selectedIds.filter((id) => id !== entryId));
    } else {
      onChangeSelectedIds([...selectedIds, entryId]);
    }
  };

  const toggleAllVisible = () => {
    const visibleIds = visible.map((r) => r.entry_id);
    if (allVisibleSelected) {
      const drop = new Set(visibleIds);
      onChangeSelectedIds(selectedIds.filter((id) => !drop.has(id)));
    } else {
      const merged = new Set([...selectedIds, ...visibleIds]);
      onChangeSelectedIds([...merged]);
    }
  };

  const startIdx = useVirtualWindow
    ? Math.max(0, Math.floor(scrollTop / PENDING_VIRTUAL_ROW_HEIGHT) - PENDING_VIRTUAL_OVERSCAN)
    : 0;
  const endIdx = useVirtualWindow
    ? Math.min(
        visible.length,
        Math.ceil((scrollTop + PENDING_VIRTUAL_VIEWPORT_HEIGHT) / PENDING_VIRTUAL_ROW_HEIGHT) +
          PENDING_VIRTUAL_OVERSCAN,
      )
    : visible.length;
  const topSpacerPx = useVirtualWindow ? startIdx * PENDING_VIRTUAL_ROW_HEIGHT : 0;
  const bottomSpacerPx = useVirtualWindow ? Math.max(0, visible.length - endIdx) * PENDING_VIRTUAL_ROW_HEIGHT : 0;
  const renderedRows = useVirtualWindow ? visible.slice(startIdx, endIdx) : visible;

  return (
    <Section
      className={cn(
        PHONE_CARD,
        "ys-paper-folio border-border bg-[color-mix(in_oklab,var(--paper)_60%,var(--card))] shadow-xs",
      )}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>待确认队列</span>
          <span className="num inline-flex items-center rounded-full border border-warning/40 bg-warning-bg px-2 py-0.5 text-xs font-semibold text-[color-mix(in_oklab,var(--state-warning)_62%,var(--foreground))]">
            {totalCount} 笔
          </span>
          {amount && (
            <span
              data-testid="pending-queue-subtotal"
              className="num inline-flex items-center rounded-md border border-dashed border-border bg-background/70 px-2 py-0.5 font-mono text-xs font-semibold text-foreground"
            >
              合计 {amount}
            </span>
          )}
        </span>
      }
      icon={ClockAlert}
      description={`全账本待确认 · 确认后按账目日期计入统计 · 当前 ${visible.length} / ${totalCount} 笔`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          {expanded && (
            <Select value={reasonFilter} onValueChange={setReasonFilter}>
              <SelectTrigger size="sm" aria-label="按原因筛选" data-testid="pending-reason-filter"
                className="min-w-32 bg-card text-xs max-md:h-10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="all">全部原因</SelectItem>
                {filterOptions.map((opt) => (
                  <SelectItem key={opt.key} value={opt.key} className="num text-xs">
                    {opt.label}（{countByKey[opt.key] ?? 0}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground select-none hover:bg-muted/40 max-md:min-h-10">
            <span className="relative inline-flex size-4 shrink-0 items-center justify-center max-md:size-6">
              <input
                ref={selectAllRef}
                type="checkbox"
                disabled={!visible.length}
                checked={allVisibleSelected}
                onChange={toggleAllVisible}
                aria-label={`全选当前显示的 ${visible.length} 笔待确认账目`}
                data-testid="pending-select-all"
                className="peer size-4 cursor-pointer appearance-none rounded-[5px] border border-muted-foreground/75 bg-card transition-colors hover:border-primary checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background max-md:size-6"
              />
              {allVisibleSelected ? (
                <Check
                  className="pointer-events-none absolute size-3 text-primary-foreground max-md:size-4"
                  strokeWidth={2.75}
                  aria-hidden="true"
                />
              ) : someVisibleSelected ? (
                <Minus
                  className="pointer-events-none absolute size-3 text-primary-foreground max-md:size-4"
                  strokeWidth={2.75}
                  aria-hidden="true"
                />
              ) : null}
            </span>
            <span className="num">全选当前 {visible.length} 笔</span>
          </label>
          {canToggle && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              aria-expanded={expanded}
              aria-controls="ledger-pending-list"
              data-testid="toggle-pending-queue"
              onClick={() => {
                setReasonFilter("all");
                onExpand(!expanded);
              }}
            >
              {expanded ? (
                <>
                  <ChevronUp className="size-4" aria-hidden="true" />
                  收起待确认队列
                </>
              ) : (
                <>
                  <ChevronDown className="size-4" aria-hidden="true" />
                  展开 {totalCount} 笔待确认
                </>
              )}
            </Button>
          )}
        </div>
      }
      contentClassName="flex flex-col gap-2"
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {!ready ? "正在读取待确认队列" : expanded
          ? reasonFilter === "all"
            ? `已展开全部 ${totalCount} 笔待确认账目`
            : `按原因筛选「${activeOptionLabel}」，显示 ${visible.length} 笔`
          : `已收起待确认队列，当前显示前 ${visible.length} 笔，共 ${totalCount} 笔`}
      </div>
      <div
        id="ledger-pending-list"
        ref={listScrollRef}
        data-virtualized={useVirtualWindow ? "true" : undefined}
        onScroll={useVirtualWindow ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        className="min-w-0 max-h-[420px] divide-y divide-border/70 overflow-y-auto pr-1 max-md:max-h-72 max-md:pr-0"
      >
        {!ready ? (
          <p role="status" className="py-4 text-sm text-muted-foreground">正在读取待确认队列…</p>
        ) : visible.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
            <span>「{activeOptionLabel}」下暂无待确认账目。</span>
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setReasonFilter("all")}>
              查看全部原因
            </Button>
          </div>
        ) : (
          <>
          {topSpacerPx > 0 && <div aria-hidden="true" style={{ height: `${topSpacerPx}px` }} />}
          {renderedRows.map((row, offset) => {
            const idx = startIdx + offset;
            const checked = selectedSet.has(row.entry_id);
            const inspected = inspectedEntryId === row.entry_id;
            const focused = keyboardActive && idx === focusedIdx;
            const label = row.merchant_name ?? "未知商户";
            return (
              <div
                key={row.entry_id}
                data-testid={`pending-row-${row.entry_id}`}
                data-selected={checked || inspected ? "true" : undefined}
                data-kbd-focused={focused ? "true" : undefined}
                className={cn(
                  "today-entry-row flex min-h-11 w-full items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors max-md:min-h-14 max-md:gap-1 max-md:px-0",
                  inspected && "ys-selected-row",
                  !inspected && checked && "bg-muted/50",
                )}
              >
                {/* 手机：整个 44×44 的 label 都是勾选热区，checkbox 本体 24px（WCAG 2.5.8），与右侧行按钮之间留 4px 间隔 */}
                <label className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-muted/60 max-md:size-11">
                  <span className="relative inline-flex size-4 shrink-0 items-center justify-center max-md:size-6">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleOne(row.entry_id)}
                      aria-label={`选择待确认账目 ${label} ${masked ? PRIVACY_MASK_TEXT : money(row.amount_minor, row.currency)}`}
                      data-testid={`pending-checkbox-${row.entry_id}`}
                      className="peer size-4 cursor-pointer appearance-none rounded-[5px] border border-muted-foreground/75 bg-card transition-colors hover:border-primary checked:border-primary checked:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background max-md:size-6"
                    />
                    {checked && (
                      <Check
                        className="pointer-events-none absolute size-3 text-primary-foreground max-md:size-4"
                        strokeWidth={2.75}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => onSelectRow(row)}
                  aria-current={inspected || undefined}
                  className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-2.5 rounded-sm text-left focus-visible:-outline-offset-2 max-md:min-h-12 max-md:flex-nowrap max-md:gap-3 max-md:py-1.5"
                >
                  <div className="min-w-36 flex-initial max-md:min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{label}</span>
                      {(() => {
                        const stamp = pendingReasonBadgeSpec(row.pending_reason);
                        return (
                          <span
                            data-pending-reason={row.pending_reason ?? "other"}
                            className={cn(
                              "inline-flex items-center rounded-sm border px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap",
                              stamp.className,
                            )}
                          >
                            {stamp.label}
                          </span>
                        );
                      })()}
                    </div>
                    <p className="num mt-0.5 text-xs text-muted-foreground">
                      <span className="max-md:whitespace-nowrap">
                        {mmdd(row.business_date)} · {row.category_name}
                      </span>
                    </p>
                  </div>
                  <RowPrint merchant={row.merchant_name} categoryId={row.category_id} />
                  <MoneyCell
                    minor={row.amount_minor}
                    currency={row.currency}
                    direction={row.direction as "expense"}
                    muted
                    className="text-sm font-medium max-md:shrink-0"
                  />
                </button>
              </div>
            );
          })}
          {bottomSpacerPx > 0 && <div aria-hidden="true" style={{ height: `${bottomSpacerPx}px` }} />}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-border/80 pt-2 text-xs text-muted-foreground">
        <p className="num text-foreground/80">
          {!expanded && hiddenCount > 0
            ? `当前仅显示前 ${visible.length} 笔摘要，其余 ${hiddenCount} 笔已折叠。`
            : `共显示 ${visible.length} / ${totalCount} 笔待核对账目。`}
        </p>
        <span className="hidden text-2xs font-medium text-foreground/80 sm:inline">
          快捷分拣：j/k 移动 · Enter 检视 · c 确认 · e 编辑 · x 排除
        </span>
      </div>
    </Section>
  );
}

export interface PendingReasonBadgeSpec {
  label: string;
  className: string;
}

/** Shares the exact canonical PENDING_REASON copy & warm amber stamp family with EntryReceiptCard. */
export function pendingReasonBadgeSpec(reason: string | null): PendingReasonBadgeSpec {
  const warningInk = "text-[color-mix(in_oklab,var(--state-warning)_62%,var(--foreground))]";
  const label = pendingReason(reason);
  switch (reason) {
    case "source_conflict":
      return {
        label,
        className: `border-warning/45 bg-warning-bg ${warningInk}`,
      };
    case "amount_inferred":
      return {
        label,
        className: `border-warning/45 bg-warning-bg ${warningInk}`,
      };
    case "missing_evidence":
      return {
        label,
        className: `border-dashed border-warning/45 bg-warning-bg/75 ${warningInk}`,
      };
    case "duplicate_candidate":
      return {
        label,
        className: `border-dashed border-warning/55 bg-warning-bg/85 ${warningInk}`,
      };
    case "invalid_mapping":
      return {
        label,
        className: `border-warning/45 bg-warning-bg ${warningInk}`,
      };
    default:
      return {
        label,
        className: "border-dashed border-border bg-muted/60 text-foreground/80",
      };
  }
}

function pendingReason(reason: string | null): string {
  return PENDING_REASON[reason ?? ""] ?? "待人工确认";
}
