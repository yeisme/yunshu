import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Ban,
  BarChart3,
  BookmarkPlus,
  Bot,
  CalendarDays,
  ChartColumnBig,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClockAlert,
  FileUp,
  List,
  Paperclip,
  Plus,
  ReceiptText,
  RefreshCw,
  Store,
  Tags,
  Undo2,
  Wallet,
  X,
} from "lucide-react";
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
import { isPreview } from "@/lib/mygo-preview";
import { detailQueries, EMPTY_LEDGER_ROWS, mergeLedgerRows, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { addDays, money, mmdd } from "@/lib/format";
import { buildRuleIdempotencyKey, DEMO_READONLY_RULE_HINT, isReadOnlyDemoRulesMode } from "@/lib/rules";
import { useIsMobile } from "@/lib/use-mobile";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
import { deriveAccountAnalytics } from "@/lib/derive/account-analytics";
import { ledgerStatusAmount, type LedgerDay } from "@/lib/derive/ledger";
import { formatCurrencyAmount, hasCnySettlement } from "@/lib/fx";
import {
  consumeDroppedCsv,
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  isEditableTarget,
  type DroppedCsvPayload,
} from "@/lib/shortcuts";
import { getLogicalShortcutKey } from "@/lib/ime";
import { DatePicker, daysInMonth, getLocalTodayIso } from "@/components/ui/date-picker";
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
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Button } from "@/components/ui/button";
import { AccountAnalyticsCharts } from "@/components/yunshu/charts/AccountAnalyticsCharts";
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { LedgerCalendarView, type LedgerCalendarDaySummary } from "@/components/yunshu/ledger/LedgerCalendarView";
import { DayDetailPanel, MerchantDetailPanel } from "@/components/yunshu/sidebar/DrilldownAnalyticsPanels";
import { notifyPersistedRulesChanged } from "@/components/yunshu/category/PersistedRulesWorkbench";
import { parseDomainApiError } from "@/components/yunshu/shared/form-utils";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { resolveAccountIdFromName } from "@/components/yunshu/entry/entry-service";
import { EntrySplitsTagsDrawer } from "@/components/yunshu/entry/EntrySplitsTagsDrawer";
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
const PENDING_VIRTUAL_THRESHOLD = 80;
const PENDING_VIRTUAL_ROW_HEIGHT = 60;
const PENDING_VIRTUAL_VIEWPORT_HEIGHT = 420;
const PENDING_VIRTUAL_OVERSCAN = 8;
const LedgerTable = memo(EntryLedgerTable);

function normalizeCalendarMonthPayload(payload: unknown): LedgerCalendarDaySummary[] | null {
  const raw = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { days?: unknown }).days)
      ? (payload as { days: unknown[] }).days
      : null;
  if (!raw) return null;
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === "object" && typeof (item as { date?: unknown }).date === "string"),
    )
    .map((item) => ({
      date: String(item.date),
      expense_minor: Number(item.expense_minor ?? 0) || 0,
      income_minor: Number(item.income_minor ?? 0) || 0,
      count: Number(item.count ?? 0) || 0,
      pending_count: Number(item.pending_count ?? 0) || 0,
    }));
}

function aggregateCalendarMonthDays(rows: readonly EntryRow[]): LedgerCalendarDaySummary[] {
  const byDate = new Map<string, { expense: number; income: number; count: number; pending: number }>();
  for (const row of rows) {
    if (row.status === "voided" || row.status === "excluded") continue;
    const date = row.business_date;
    if (!date) continue;
    let bucket = byDate.get(date);
    if (!bucket) {
      bucket = { expense: 0, income: 0, count: 0, pending: 0 };
      byDate.set(date, bucket);
    }
    bucket.count += 1;
    if (row.status === "pending") {
      bucket.pending += 1;
      continue;
    }
    const minor = hasCnySettlement(row) ? row.settlement_amount_minor! : row.amount_minor;
    if (!Number.isSafeInteger(minor)) continue;
    if (row.direction === "expense") {
      bucket.expense += Math.abs(minor);
    } else if (row.direction === "income" || row.direction === "refund") {
      bucket.income += Math.abs(minor);
    }
  }
  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, agg]) => ({
      date,
      expense_minor: agg.expense,
      income_minor: agg.income,
      count: agg.count,
      pending_count: agg.pending,
    }));
}

async function loadLedgerCalendarMonth(
  month: string,
  cutoff: string | undefined,
  signal: AbortSignal,
): Promise<LedgerCalendarDaySummary[]> {
  const optionalRpc = (Ledger as unknown as { calendarMonth?: (m: string) => Promise<unknown> }).calendarMonth;
  if (typeof optionalRpc === "function") {
    try {
      const payload = await optionalRpc(month);
      signal.throwIfAborted();
      const normalized = normalizeCalendarMonthPayload(payload);
      if (normalized) return normalized;
    } catch {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      // 后端尚未启用 calendarMonth 时优雅降级为当月流水聚合
    }
  }
  const match = month.match(/^(\d{4})-(\d{2})$/);
  const year = match ? Number(match[1]) : Number(getLocalTodayIso().slice(0, 4));
  const mon = match ? Number(match[2]) : Number(getLocalTodayIso().slice(5, 7));
  const lastDay = daysInMonth(year, mon);
  const from = `${year}-${mon < 10 ? `0${mon}` : mon}-01`;
  const to = `${year}-${mon < 10 ? `0${mon}` : mon}-${lastDay < 10 ? `0${lastDay}` : lastDay}`;
  const monthRows = await readLedgerMatches({ from, to, as_of: cutoff }, signal);
  return aggregateCalendarMonthDays(monthRows);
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
  const isMobile = useIsMobile();
  const [importOpen, setImportOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
  const [calendarMonth, setCalendarMonth] = useState<string>("");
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

  const [pendingExpanded, setPendingExpanded] = useState(false);
  const [pendingRequested, setPendingRequested] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState<"confirm" | "reclassify" | "exclude" | null>(null);
  const [batchProgress, setBatchProgress] = useState("");
  const [dailyWindowDays, setDailyWindowDays] = useState<14 | 30 | 90>(30);
  const [selectedChartDate, setSelectedChartDate] = useState<string | null>(null);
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
  const scoped = Boolean(selectedAccountId || selectedChartDate || onlyWithEvidence || selectedTagIds.length > 0);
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
  const pendingPreview = useLedgerRead(pendingCount ? readKey("pending-preview") : null, () =>
    Ledger.queryEntriesPage({ status: "pending", page_size: PENDING_PREVIEW_COUNT, as_of: cutoff }));
  const pendingFull = useLedgerRead(pendingCount && pendingRequested
    ? readKey("pending-full") : null, signal => readLedgerMatches({ status: "pending", as_of: cutoff }, signal));
  const pending = pendingFull.data ?? pendingPreview.data?.rows ?? EMPTY_LEDGER_ROWS;

  const needHistory = Boolean(summary?.total) && (createOpen || editTarget != null || (importOpen && isPreview()));
  const history = useLedgerRead(needHistory ? readKey("form-history") : null, signal => readLedgerMatches({ as_of: cutoff }, signal), "form-history");
  const confirmed = useLedgerRead(accountChartsOpen ? readKey("confirmed") : null, signal =>
    readLedgerMatches({ status: "confirmed", as_of: cutoff }, signal));
  const activeCalendarMonth = calendarMonth || (asOf ? asOf.slice(0, 7) : getLocalTodayIso().slice(0, 7));
  const calendarDays = useLedgerRead(
    viewMode === "calendar" ? readKey(["calendar-month", activeCalendarMonth]) : null,
    (signal) => loadLedgerCalendarMonth(activeCalendarMonth, cutoff, signal),
  );
  const detail = useLedgerRead(inspectTarget ? readKey(inspectTarget.entry_id) : null, async signal => {
    const matches = await Promise.all(detailQueries(inspectTarget!).map(q => readLedgerMatches({ ...q, as_of: cutoff }, signal)));
    return mergeLedgerRows(...matches);
  }, inspectTarget?.entry_id);
  const drillQuery = drill?.day ? { from: drill.day.date, to: drill.day.date } : drill?.merchant ? { merchant_name: drill.merchant } : null;
  const drillRows = useLedgerRead(drillQuery ? readKey(drillQuery) : null, signal => readLedgerMatches({ ...drillQuery, as_of: cutoff }, signal));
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
  const [merchantRuleOffer, setMerchantRuleOffer] = useState<{
    merchant: string;
    categoryId: string;
    categoryName: string;
    matchingRows: EntryRow[];
  } | null>(null);
  const [ruleBusy, setRuleBusy] = useState<"batch" | "persist" | null>(null);

  const list = useMemo(() => mergeLedgerRows(pending, visibleLedgerRows, detail.data ?? EMPTY_LEDGER_ROWS), [pending, visibleLedgerRows, detail.data]);
  const selectedAccountObj = allAccounts.find(a => a.account_id === selectedAccountId);
  const evidenceCount = summary?.evidence_count ?? 0;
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
    if (keymapMode !== "vim" || anyModalOpen) return;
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
  }, [keymapMode, anyModalOpen, visibleLedgerRows, focusedEntryId, list]);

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
    if (!summary || (pendingCount && !pendingFull.data && (!pendingPreview.data || pendingRequested))) return;
    setSelectedPendingIds((prev) => {
      const next = prev.filter((id) => pendingIdSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [pendingIdSet, pendingFull.data, pendingPreview.data, pendingRequested, pendingCount, summary]);

  const selectedPendingRows = useMemo(
    () => {
      const selected = new Set(selectedPendingIds);
      return pending.filter((r) => selected.has(r.entry_id));
    },
    [pending, selectedPendingIds],
  );

  const ledgerAnchors = useMemo<readonly PageAnchorItem[]>(() => {
    if (rows.loading && !rows.data) return [];
    return [
      ...(pendingCount > 0
        ? [{ id: "ledger-pending-section", label: "待确认", icon: ClockAlert }]
        : []),
      { id: "ledger-overview", label: "收支概览", icon: Wallet },
      { id: "ledger-trends", label: "趋势与商户", icon: ChartColumnBig },
      { id: "ledger-all-entries", label: "全部流水", icon: ReceiptText },
    ];
  }, [rows.loading, rows.data, pendingCount]);
  usePageAnchors(ledgerAnchors, "ledger");

  const reloadLedger = () => {
    invalidateQueryCache();
    setRefreshTick(n => n + 1);
  };

  const announceResult = (banner: FeedbackBanner) => {
    setFeedback(banner);
    setLiveAnnouncement(banner.detail ? `${banner.text} ${banner.detail}` : banner.text);
  };

  const handleGoToPending = () => {
    setImportOpen(false);
    setPendingRequested(true);
    setPendingExpanded(true);
    setLiveAnnouncement("已跳转至待确认队列，新导入账目不计入合计");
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

  const cancelDeferredTriage = () => {
    if (!deferredRef.current) return;
    window.clearTimeout(deferredRef.current.timerId);
    deferredRef.current = null;
    setDeferredTriage(null);
    setLiveAnnouncement("已撤销该笔待确认操作");
  };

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
            reason: `同商户一键归类规则（${offer.merchant} → ${offer.categoryName}）`,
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
    if (isReadOnlyDemoRulesMode(info?.dataset, isPreview())) {
      announceResult({ tone: "error", text: DEMO_READONLY_RULE_HINT });
      return;
    }
    const offer = merchantRuleOffer;
    setRuleBusy("persist");
    try {
      const req = {
        matcher_type: "merchant_exact" as const,
        matcher_value: offer.merchant,
        category_id: offer.categoryId,
        priority: 100,
        enabled: true,
        reason: `待确认分拣沉淀同商户永久规则（${offer.merchant} → ${offer.categoryName}）`,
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
        <div className="grid gap-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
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
      {importOpen && (summary.total === 0 || !isPreview() || !!history.data) && (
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
              <Bot className="size-3.5" aria-hidden="true" />
              Agent 连接
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setImportOpen(true)} data-testid="ledger-open-import-btn">
              <FileUp className="size-4" aria-hidden="true" />
              导入账单
            </Button>
            <Button type="button" size="sm" className="max-md:h-10" onClick={() => setCreateOpen(true)} data-testid="ledger-create-entry-btn">
              <Plus className="size-4" aria-hidden="true" />
              记一笔
            </Button>
          </div>
        </div>
        <EmptyState
          variant="no_data"
          title="还没有账单 · 导入账单、接入 Agent 或手动记一笔"
          description="新记、导入或 Agent 推送的账目先进入待确认队列，人类复核确认后才会计入合计。"
          onAction={() => setCreateOpen(true)}
          actionLabel="记一笔"
          actionIcon={Plus}
        />
      </div>
      {dialogs}
    </>);
  }

  const covered = summary.current_covered_days;
  const currentMinor = summary.current_minor;
  const prevTotal = summary.previous_minor;
  const pendingAmount = summary.pending_amount_minor != null && summary.pending_currency ? formatCurrencyAmount(summary.pending_amount_minor, summary.pending_currency) : null;
  const excludedAmount = summary.excluded_amount_minor != null && summary.excluded_currency ? formatCurrencyAmount(summary.excluded_amount_minor, summary.excluded_currency) : null;
  const excludedCount = (summary.status_counts.excluded ?? 0) + (summary.status_counts.voided ?? 0);
  const dailyAverage = daySummary?.daily_covered_days ? Math.round(daySummary.daily_total_minor / daySummary.daily_covered_days) : null;
  const prevStart = addDays(asOf, -59);
  const prevEnd = addDays(asOf, -30);
  const openLedgerDayDrill = (idx: number) => {
    const day = days[idx];
    if (!day) return;
    setSelectedChartDate((prev) => (prev === day.date ? prev : day.date));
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
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="max-md:h-10"
              onClick={() => {
                setSelectedChartDate(day.date);
                setDrill(null);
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
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="ledger-live-region">
        {liveAnnouncement}
      </div>

      {/* 人类复核与核心操作条（Agent-First 精简顶部，替代旧版双层工具栏 + NLP 快记条） */}
      <div
        data-testid="ledger-review-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          {pendingCount > 0 ? (
            <button
              type="button"
              data-testid="ledger-pending-pill"
              onClick={handleGoToPending}
              className="num inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-warning/40 bg-warning-bg px-3 text-xs font-medium text-warning transition-colors hover:bg-warning-bg/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-10"
            >
              <ClockAlert className="size-3.5 shrink-0" aria-hidden="true" />
              <span>待核对 {pendingCount} 笔</span>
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
            <Bot className="size-3.5 shrink-0" aria-hidden="true" />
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
              onClick={() => setViewMode("list")}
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
              onClick={() => setViewMode("calendar")}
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
          >
            <FileUp className="size-4" aria-hidden="true" />
            导入账单
          </Button>
          <Button
            type="button"
            size="sm"
            className="max-md:h-10"
            onClick={() => setCreateOpen(true)}
            data-testid="ledger-create-entry-btn"
          >
            <Plus className="size-4" aria-hidden="true" />
            记一笔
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

      {/* 默认折叠的待确认摘要：支持多选 checkbox 与全选，选中后弹出底部浮动批量操作条 */}
      <div
        id="ledger-pending-section"
        ref={pendingSectionRef}
        tabIndex={-1}
        className="flex scroll-mt-28 flex-col gap-2 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-md:scroll-mt-24"
      >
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
              <span className="num">{money(deferredTriage.row.amount_minor, deferredTriage.row.currency)}</span>）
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
        {(pendingPreview.error || pendingFull.error) && <LoadError error={pendingFull.error ?? pendingPreview.error ?? null} onRetry={pendingFull.error ? pendingFull.reload : pendingPreview.reload} />}
        <PendingQueue
          rows={visiblePending}
          expanded={pendingExpanded}
          onExpand={expanded => {
            if (expanded) setPendingRequested(true);
            setPendingExpanded(expanded);
          }}
          totalCount={pendingCount - (deferredTriage && pendingIdSet.has(deferredTriage.row.entry_id) ? 1 : 0)}
          amount={deferredTriage ? null : pendingAmount}
          ready={pendingExpanded ? Boolean(pendingFull.data) : Boolean(pendingFull.data || pendingPreview.data)}
          selectedIds={selectedPendingIds}
          modalOpen={anyModalOpen}
          disableJkNavigation={keymapMode === "vim"}
          onChangeSelectedIds={setSelectedPendingIds}
          onSelectRow={(row) => setInspectTarget(row)}
          onQuickEdit={(row) => setEditTarget(row)}
          onQuickConfirm={(row) => scheduleDeferredTriage("confirm", row)}
          onQuickExclude={(row) => scheduleDeferredTriage("exclude", row)}
          onCancelDeferred={deferredTriage ? cancelDeferredTriage : undefined}
        />
      </div>

      <div id="ledger-overview" className="scroll-mt-28 max-md:scroll-mt-24">
      <KpiStrip columns={3} data-testid="ledger-kpi-grid">
        <KpiCell
          className="border-b sm:col-span-2 xl:col-span-1 xl:border-r xl:border-b-0"
          label="近 30 天已确认"
          icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          value={money(currentMinor)}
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
          conclusion={summary.current_missing_fx ? "有外币流水尚未结算为人民币" : covered > 0 && currentMinor != null ? `覆盖的 ${covered} 天里日均 ${money(Math.round(currentMinor / covered))}` : "这 30 天没有来源覆盖"}
          footnote={`${mmdd(addDays(asOf, -29))} 至 ${mmdd(asOf)} · 只算已确认 · 缺口日不当 0 天`}
        />
        <KpiCell
          className="border-b sm:border-r sm:border-b-0"
          label="待确认"
          icon={<ClockAlert className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          value={`${pendingCount}`}
          unit="笔"
          conclusion={pendingCount ? (pendingAmount ? pendingAmount + " 不计入合计" : "含不同币种或方向，分别核对") : "没有要处理的"}
          footnote="勾选可批量确认；确认后才进合计"
        />
        <KpiCell
          label="不计入 / 已作废"
          icon={<Ban className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          value={`${excludedCount}`}
          unit="笔"
          conclusion={excludedCount ? (excludedAmount ? excludedAmount + " 永远不进合计" : "不同币种或方向的记录均已排除") : "没有被排除或作废的账"}
          footnote="重复、排除或作废；保留审计记录，不物理删除"
        />
      </KpiStrip>
      </div>

      {viewMode === "calendar" ? (
        calendarDays.error ? (
          <LoadError error={calendarDays.error} onRetry={calendarDays.reload} />
        ) : calendarDays.loading && !calendarDays.data ? (
          <Skeleton className="h-80 w-full rounded-xl" />
        ) : (
          <LedgerCalendarView
            month={activeCalendarMonth}
            days={calendarDays.data ?? []}
            selectedDate={selectedChartDate}
            today={asOf || undefined}
            onMonthChange={setCalendarMonth}
            onSelectDate={(ymd) => {
              setSelectedChartDate(ymd);
              setViewMode("list");
              setLiveAnnouncement(`已按日期 ${ymd} 筛选账本流水并切换至列表视图`);
            }}
          />
        )
      ) : (
        <>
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
                  onClick={() => {
                    setDailyWindowDays(d);
                    setSelectedChartDate(null);
                  }}
                  className={cn(
                    "min-h-6 rounded-sm px-2 text-[11px] font-medium transition-colors",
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
            selectedDate={selectedChartDate}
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
              其余 {summary.merchant_rest_count} 个商户合计 {money(summary.merchant_rest_minor)}
            </p>
          )}
        </Section>
      </div>

      <Section
        anchorId="ledger-all-entries"
        className={PHONE_CARD}
        title="全部流水"
        icon={ReceiptText}
        description={
          isMobile
            ? "轻点任意一笔查看详情，可在底部编辑、作废或确认入账"
            : keymapMode === "vim"
              ? "悬停或键盘 Tab 至行尾可编辑或作废；Vim 模式支持 j/k 移动、Enter 查看详情、e 编辑"
              : "悬停或键盘 Tab 至行尾可编辑或作废；↑↓ 切换行，Enter 查看详情"
        }
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAccountChartsOpen(true)}
            data-testid="ledger-account-charts-btn"
            className="max-md:h-10"
          >
            <BarChart3 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>账户图表</span>
          </Button>
        }
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={onlyWithEvidence ? "secondary" : "outline"}
              aria-pressed={onlyWithEvidence}
              onClick={() => setOnlyWithEvidence((v) => !v)}
              data-testid="ledger-evidence-filter-btn"
              className={cn(
                "max-md:h-10",
                onlyWithEvidence && "border-ring/50 bg-accent text-accent-foreground",
              )}
            >
              <Paperclip className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>仅看有凭证</span>
              <span className="num text-xs text-muted-foreground">{evidenceCount}</span>
            </Button>
            {selectedChartDate && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setSelectedChartDate(null)}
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
                    className="cursor-pointer px-1.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    清空标签
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <DatePicker
              value={selectedChartDate ?? ""}
              onValueChange={(nextIso) => {
                setSelectedChartDate(nextIso || null);
                setLiveAnnouncement(nextIso ? `已按日期 ${nextIso} 筛选账本流水` : "已清除日期筛选");
              }}
              today={asOf || undefined}
              placeholder="按日期筛选"
              clearable
              size="sm"
              className="w-44 max-w-full sm:w-48"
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
              className="w-44 max-w-full sm:w-52"
              aria-label="按账户筛选流水"
              data-testid="ledger-account-filter"
            />
          </div>
        </div>
        {scopedSummary.error && <LoadError error={scopedSummary.error} onRetry={scopedSummary.reload} />}
        <LedgerTable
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
        />
      </Section>
        </>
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
              按人民币结算口径统计各账户已确认支出占比与近 6 个月趋势，点击任意账户立即筛选账本流水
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
  { key: "missing_evidence", label: "缺证据" },
  { key: "amount_inferred", label: "金额推断" },
  { key: "source_conflict", label: "来源冲突" },
  { key: "duplicate_candidate", label: "疑似重复" },
];

/** 默认折叠的待确认摘要：支持每行 checkbox 与全选、键盘分拣（j/k/Enter/e/c/x）。 */
function PendingQueue({
  rows,
  expanded, onExpand, totalCount, amount, ready,
  selectedIds,
  modalOpen = false,
  disableJkNavigation = false,
  onChangeSelectedIds,
  onSelectRow,
  onQuickEdit,
  onQuickConfirm,
  onQuickExclude,
  onCancelDeferred,
}: {
  rows: EntryRow[];
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  totalCount: number;
  amount: string | null;
  ready: boolean;
  selectedIds: string[];
  modalOpen?: boolean;
  disableJkNavigation?: boolean;
  onChangeSelectedIds: (next: string[]) => void;
  onSelectRow: (row: EntryRow) => void;
  onQuickEdit?: (row: EntryRow) => void;
  onQuickConfirm?: (row: EntryRow) => void;
  onQuickExclude?: (row: EntryRow) => void;
  onCancelDeferred?: () => void;
}) {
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
  const filteredRows =
    expanded && reasonFilter !== "all"
      ? rows.filter((row) => (row.pending_reason ?? "other") === reasonFilter)
      : rows;
  const filteredAmount = ledgerStatusAmount(filteredRows);
  const visible = expanded ? (ready ? filteredRows : EMPTY_LEDGER_ROWS) : rows.slice(0, PENDING_PREVIEW_COUNT);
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

  const useVirtualWindow = expanded && !isMobile && visible.length > PENDING_VIRTUAL_THRESHOLD;

  useEffect(() => {
    setScrollTop(0);
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [expanded, reasonFilter]);

  useEffect(() => {
    if (!keyboardActive || !useVirtualWindow || !listScrollRef.current) return;
    const el = listScrollRef.current;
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
    if (modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      const logicalKey = getLogicalShortcutKey(e);
      const lower = logicalKey.toLowerCase();
      if (lower === "z" || (logicalKey === "Escape" && onCancelDeferred)) {
        if (onCancelDeferred) {
          e.preventDefault();
          onCancelDeferred();
        }
        return;
      }
      if (visible.length === 0 || disableJkNavigation) return;
      if (lower === "j") {
        e.preventDefault();
        setKeyboardActive(true);
        setFocusedIdx((prev) => (prev + 1) % visible.length);
        return;
      }
      if (lower === "k") {
        e.preventDefault();
        setKeyboardActive(true);
        setFocusedIdx((prev) => (prev - 1 + visible.length) % visible.length);
        return;
      }
      if (!keyboardActive) return;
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
  }, [modalOpen, disableJkNavigation, visible, focusedIdx, keyboardActive, onSelectRow, onQuickEdit, onQuickConfirm, onQuickExclude, onCancelDeferred]);

  if (!totalCount) return null;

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

  const reasonCounts = rows.reduce<Record<string, number>>((acc, row) => {
    const label = pendingReason(row.pending_reason);
    acc[label] = (acc[label] ?? 0) + 1;
    return acc;
  }, {});
  const reasonSummary = Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]);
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
      className={PHONE_CARD}
      title={`待确认队列（${totalCount} 笔）`}
      icon={ClockAlert}
      description={`${amount ? "合计 " + amount + "，" : ""}确认后才计入本月统计 · 勾选可批量处理，支持 j/k/Enter/e/c/x 快捷分拣`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground select-none hover:bg-muted/40 max-md:min-h-10">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleAllVisible}
              aria-label={`全选当前显示的 ${visible.length} 笔待确认账目`}
              data-testid="pending-select-all"
              className="size-4 cursor-pointer rounded border-border accent-[var(--ring)] max-md:size-6"
            />
            <span>全选（{visible.length}）</span>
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
            ? `已展开全部 ${totalCount} 笔待确认账目${amount ? "，合计 " + amount : ""}`
            : `已按原因筛选「${activeOptionLabel}」，显示 ${filteredRows.length} 笔${filteredAmount ? "，合计 " + filteredAmount : ""}`
          : `已收起待确认队列，当前显示前 ${visible.length} 笔，共 ${totalCount} 笔`}
      </div>
      {expanded && ready && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground max-md:flex-col max-md:items-stretch">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-foreground">按原因分布：</span>
            {reasonSummary.map(([label, count]) => (
              <span key={label} className="num">
                {label} {count} 笔
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="ledger-pending-reason-filter" className="whitespace-nowrap text-xs text-muted-foreground">
              按原因筛选
            </label>
            <Select value={reasonFilter} onValueChange={setReasonFilter}>
              <SelectTrigger
                id="ledger-pending-reason-filter"
                size="sm"
                aria-label="按原因筛选"
                data-testid="pending-reason-filter"
                className="h-8 min-w-36 bg-card text-xs text-foreground max-md:h-10 max-md:flex-1"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="all" className="num text-xs">
                  全部原因（{totalCount}）
                </SelectItem>
                {filterOptions.map((opt) => (
                  <SelectItem key={opt.key} value={opt.key} className="num text-xs">
                    {opt.label}（{countByKey[opt.key] ?? 0}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
      <div
        id="ledger-pending-list"
        ref={listScrollRef}
        data-virtualized={useVirtualWindow ? "true" : undefined}
        onScroll={useVirtualWindow ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        className={
          expanded
            ? "max-h-[420px] divide-y divide-border/70 overflow-y-auto pr-1 max-md:max-h-none max-md:overflow-visible max-md:pr-0"
            : "divide-y divide-border/70"
        }
      >
        {!ready ? <p role="status" className="py-4 text-sm text-muted-foreground">正在读取待确认队列…</p> : visible.length === 0 ? (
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
            const focused = keyboardActive && idx === focusedIdx;
            const label = row.merchant_name ?? "未知商户";
            return (
              <div
                key={row.entry_id}
                data-testid={`pending-row-${row.entry_id}`}
                data-selected={checked ? "true" : undefined}
                data-kbd-focused={focused ? "true" : undefined}
                className={cn(
                  "today-entry-row flex min-h-11 w-full items-center gap-2 px-1.5 py-1.5 max-md:min-h-14 max-md:gap-1 max-md:px-0",
                  // 勾选 = 与账本表格选中行同一条 2px 强调竖线；j/k 游标不弱于悬停（65%）并带内描边
                  checked && "bg-muted/40 shadow-[inset_2px_0_0_var(--ring)]",
                  focused && "bg-muted/65 ring-1 ring-inset ring-ring",
                )}
              >
                {/* 手机：整个 44×44 的 label 都是勾选热区，checkbox 本体 24px（WCAG 2.5.8），与右侧行按钮之间留 4px 间隔 */}
                <label className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-muted/60 max-md:size-11">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOne(row.entry_id)}
                    aria-label={`选择待确认账目 ${label} ${money(row.amount_minor, row.currency)}`}
                    data-testid={`pending-checkbox-${row.entry_id}`}
                    className="size-4 cursor-pointer rounded border-border accent-[var(--ring)] max-md:size-6"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onSelectRow(row)}
                  className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-2.5 rounded-sm text-left focus-visible:-outline-offset-2 max-md:min-h-12 max-md:flex-nowrap max-md:gap-3 max-md:py-1.5"
                >
                  <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size={isMobile ? "md" : "sm"} />
                  <div className="min-w-36 flex-1 max-md:min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{label}</span>
                      <StatusBadge status="pending" reason={row.pending_reason} compact />
                    </div>
                    {/* 手机：按「日期 · 分类 ·」/「原因」两段换行，不在原因文字中间断成单字 */}
                    <p className="num mt-0.5 text-xs text-muted-foreground">
                      <span className="max-md:whitespace-nowrap">
                        {mmdd(row.business_date)} · {row.category_name} ·
                      </span>{" "}
                      <span className="max-md:whitespace-nowrap">{pendingReason(row.pending_reason)}</span>
                    </p>
                  </div>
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
      {canToggle && !expanded && (
        <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
          <span className="num">
            {isMobile
              ? `仅显示前 ${PENDING_PREVIEW_COUNT} 笔，其余 ${totalCount - PENDING_PREVIEW_COUNT} 笔已折叠。`
              : `当前仅显示前 ${PENDING_PREVIEW_COUNT} 笔摘要，其余 ${totalCount - PENDING_PREVIEW_COUNT} 笔已折叠以保留首屏图表视野。`}
          </span>
        </div>
      )}
    </Section>
  );
}

function pendingReason(reason: string | null): string {
  return (
    (
      {
        missing_evidence: "缺少来源证据",
        amount_inferred: "金额来自推断",
        source_conflict: "来源信息冲突",
        duplicate_candidate: "疑似重复",
        invalid_mapping: "列映射或分类待修",
      } as Record<string, string>
    )[reason ?? ""] ?? "待人工确认"
  );
}
