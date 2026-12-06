import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getFilteredRowModel,
  getGroupedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type GroupingState,
  type Row,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Ban,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  CircleCheck,
  ClockAlert,
  Columns3,
  Ellipsis,
  Hash,
  Layers,
  List,
  Paperclip,
  PenLine,
  Plus,
  Search,
} from "lucide-react";
import { resolveSettledCnyMinor } from "@/lib/derive/account-analytics";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { VentureEntryTags } from "@/components/yunshu/VentureAttributionControl";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { EmptyState } from "@/components/yunshu/EmptyState";
import type { EntryRow, WriteResult } from "@/mygo";
import { money, mmdd, timeHM } from "@/lib/format";
import {
  computeEffectiveRateLabel,
  formatCurrencyAmount,
  formatRationalRounded,
  hasCnySettlement,
  isForeignUnsettled,
} from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import { EntryDetailDrawer } from "./EntryDetailDrawer";
import { formatMinorForInput, formatMinorPlain } from "./entry-service";

const COLUMN_LABEL: Record<string, string> = {
  business_date: "日期",
  merchant_name: "商户",
  category_name: "分类",
  account_name: "账户",
  status: "状态",
  amount_minor: "金额",
  actions: "操作",
};

function renderStatusBadge(row: EntryRow) {
  if (row.status === "voided") {
    return <StatusBadge status="excluded" label="已作废" />;
  }
  return <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} />;
}

function EntryAmountDisplay({ row, className }: { row: EntryRow; className?: string }) {
  const { masked } = usePrivacy();
  const muted = row.status === "pending" || row.status === "voided";
  const struck = row.status === "excluded" || row.status === "voided";

  if (hasCnySettlement(row)) {
    const rateShort =
      row.effective_rate_num && row.effective_rate_den
        ? formatRationalRounded(row.effective_rate_num, row.effective_rate_den, 4)
        : computeEffectiveRateLabel(row.amount_minor, row.currency, row.settlement_amount_minor!, "CNY", 4);
    const origText = formatCurrencyAmount(row.amount_minor, row.currency, { symbol: true });
    return (
      <div className={cn("flex shrink-0 flex-col items-end", className)}>
        <MoneyCell
          className="block font-medium"
          minor={row.settlement_amount_minor!}
          currency="CNY"
          direction={row.direction as "expense"}
          muted={muted}
          struck={struck}
        />
        <span
          data-testid={`entry-settled-sub-${row.entry_id}`}
          className="num font-mono text-[11px] leading-4 text-muted-foreground whitespace-nowrap"
        >
          {masked ? PRIVACY_MASK_TEXT : `${origText}${rateShort && rateShort !== "—" ? ` · @${rateShort}` : ""}`}
        </span>
      </div>
    );
  }

  if (isForeignUnsettled(row)) {
    const signedMinor = row.direction === "expense" ? -row.amount_minor : row.amount_minor;
    const origText = formatCurrencyAmount(signedMinor, row.currency, {
      symbol: true,
      sign: row.direction === "income" || row.direction === "refund",
    });
    return (
      <div className={cn("flex shrink-0 flex-col items-end", className)}>
        <span
          data-privacy-masked={masked ? "true" : undefined}
          className={cn(
            "num inline-block text-right font-medium whitespace-nowrap",
            muted && "text-muted-foreground",
            struck && "text-muted-foreground line-through",
          )}
        >
          {masked ? PRIVACY_MASK_TEXT : origText}
        </span>
        <span
          data-testid={`entry-unsettled-tag-${row.entry_id}`}
          className="text-[11px] leading-4 text-warning whitespace-nowrap"
        >
          待结算
        </span>
      </div>
    );
  }

  return (
    <MoneyCell
      className={cn("block shrink-0 font-medium", className)}
      minor={row.amount_minor}
      currency={row.currency}
      direction={row.direction as "expense"}
      muted={muted}
      struck={struck}
    />
  );
}

/** 手机排序下拉：与桌面表头排序共用同一份 sorting 状态（值 = 列 id:方向）。 */
const MOBILE_SORT_OPTIONS = [
  { value: "business_date:desc", label: "日期 · 新到旧" },
  { value: "business_date:asc", label: "日期 · 旧到新" },
  { value: "amount_minor:desc", label: "金额 · 高到低" },
  { value: "amount_minor:asc", label: "金额 · 低到高" },
  { value: "merchant_name:asc", label: "商户名 · 升序" },
  { value: "category_name:asc", label: "分类 · 升序" },
] as const;

/** 手机状态筛选胶囊：按内容宽度等分整行（grow，不用 flex-1 的 0 基准，免得文字溢出邻格）、36px 高、更紧的横向内边距。 */
const PHONE_CHIP = "grow px-2 data-[variant=segmented]:h-9";

/** 手机行内状态徽章：已确认是默认态不重复刷屏，只有待确认（带原因）/ 不计入 / 已作废才提示，文案与桌面状态列一致。 */
function PhoneStatusBadge({ row }: { row: EntryRow }) {
  if (row.status === "confirmed") return null;
  return renderStatusBadge(row);
}

interface PhoneRowProps {
  row: Row<EntryRow>;
  tabIndex: number;
  onFocus: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

/**
 * 手机账目行（< 768px 取代表格行）：整行就是一个按钮，点按打开与桌面同一个详情抽屉。
 * 编辑 / 作废收在抽屉底部（不在行内再放按钮，避免嵌套交互元素与误触）。
 * 布局：品牌图标 | 商户（截断）+ 日期·分类 + 一行徽章（非常态状态 / 事业归属，放不下就换行）| 金额，行高 ≥ 56px。
 */
function PhoneEntryRow({
  row,
  tabIndex,
  focused = false,
  onFocus,
  onKeyDown,
  onOpen,
}: PhoneRowProps & { focused?: boolean; onOpen: () => void }) {
  const r = row.original;
  const voided = r.status === "voided";
  const attachmentCount = r.attachment_count ?? 0;
  return (
    <li>
      <button
        type="button"
        data-row
        data-entry-id={r.entry_id}
        data-vim-focused={focused ? "true" : undefined}
        data-testid={`entry-card-${r.entry_id}`}
        tabIndex={tabIndex}
        onFocus={onFocus}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        className={cn(
          "flex min-h-14 w-full min-w-0 items-center gap-3 px-[var(--card-spacing,1rem)] py-3 text-left transition-colors active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
          focused && "bg-muted/65 ring-1 ring-inset ring-ring",
        )}
      >
        <BrandIcon merchant={r.merchant_name} categoryId={r.category_id} size="md" decorative />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("truncate text-sm font-medium", voided && "text-muted-foreground line-through")}>
              {r.merchant_name ?? "未知商户"}
            </span>
            {attachmentCount > 0 && (
              <span
                aria-label={`包含 ${attachmentCount} 份凭证`}
                data-testid={`entry-mobile-attachment-badge-${r.entry_id}`}
                className="num inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-muted/40 px-1 py-0.5 text-[11px] leading-none text-muted-foreground"
              >
                <Paperclip className="size-2.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span>{attachmentCount}</span>
              </span>
            )}
          </span>
          <span className="num text-xs leading-4 text-muted-foreground">
            {mmdd(r.business_date)} {timeHM(r.occurred_at)} ·{" "}
            <span className={r.category_name === "未归类" ? "text-warning" : undefined}>{r.category_name}</span>
          </span>
          {/* 状态徽章 / 事业归属标签：两者都可能不渲染（已确认且无归属），空壳 span 靠 empty:hidden 收起 */}
          <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 empty:hidden">
            <PhoneStatusBadge row={r} />
            <VentureEntryTags entryId={r.entry_id} />
          </span>
        </span>
        <EntryAmountDisplay row={r} className="text-sm" />
      </button>
    </li>
  );
}

/** 手机「按分类分组」的组头：整行可点展开 / 收起，右侧是组内已确认小计（与桌面聚合口径一致）。 */
function PhoneGroupRow({ row, tabIndex, onFocus, onKeyDown }: PhoneRowProps) {
  const expanded = row.getIsExpanded();
  return (
    <li>
      <button
        type="button"
        data-row
        tabIndex={tabIndex}
        aria-expanded={expanded}
        onFocus={onFocus}
        onClick={() => row.toggleExpanded()}
        onKeyDown={onKeyDown}
        className="flex min-h-12 w-full min-w-0 items-center gap-2 bg-muted/40 px-[var(--card-spacing,1rem)] py-2.5 text-left transition-colors active:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        {expanded ? (
          <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        )}
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="truncate text-sm font-medium">{String(row.groupingValue)}</span>
          <span className="num shrink-0 text-xs text-muted-foreground">（{row.subRows.length} 笔）</span>
        </span>
        <span className="num shrink-0 text-sm font-medium">{groupSpendLabel(row.getValue<number | null>("amount_minor"))}</span>
      </button>
    </li>
  );
}

function groupSpendLabel(netMinor: number | null) {
  return netMinor == null ? "含未结算外币" : "净支出 " + money(netMinor);
}

export interface EntryLedgerTableProps {
  rows: EntryRow[];
  pageSize?: number;
  /** Vim 键盘漫游当前聚焦的账目 ID（标准模式保持 null/undefined，不额外高亮） */
  focusedEntryId?: string | null;
  /** 当前表格实际可见的账目叶子行变化时回调，供页级 Vim j/k 导航对齐排序与筛选 */
  onVisibleRowsChange?: (visibleRows: EntryRow[]) => void;
  onEdit: (row: EntryRow) => void;
  onVoid: (row: EntryRow) => void;
  onMutated?: (result: WriteResult, summaryText: string) => void;
  onCreateSimilar?: (row: EntryRow) => void;
  onCreateClick?: () => void;
}

/**
 * 可编辑账本流水表：
 * - 保留原 EntriesTable 全部搜索、筛选、分组、排序、键盘漫游与下钻能力
 * - 每行提供悬停出现且键盘 Tab 可达的「编辑 / 作废」操作菜单
 * - 支持显示「已作废」状态（划线保留，不物理删除）
 */
export function EntryLedgerTable({
  rows,
  pageSize = 50,
  focusedEntryId = null,
  onVisibleRowsChange,
  onEdit,
  onVoid,
  onMutated,
  onCreateSimilar,
  onCreateClick,
}: EntryLedgerTableProps) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "business_date", desc: true }]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [status, setStatus] = useState("all");
  const [grouping, setGrouping] = useState<GroupingState>([]);
  const [visibility, setVisibility] = useState<VisibilityState>({ account_name: false });
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  // 窄屏（< 768px）：表格换成堆叠行列表，分页改成「再显示 N 笔」，一屏不再把 477 笔一次铺开
  const isMobile = useIsMobile();
  const [limit, setLimit] = useState(pageSize);
  const listRef = useRef<HTMLUListElement>(null);

  const data = useMemo(() => (status === "all" ? rows : rows.filter((r) => r.status === status)), [rows, status]);
  const counts = useMemo(
    () => {
      const result: Record<string, number> = {};
      for (const row of rows) result[row.status] = (result[row.status] ?? 0) + 1;
      return result;
    },
    [rows],
  );

  const columns = useMemo<ColumnDef<EntryRow>[]>(
    () => [
      {
        accessorKey: "business_date",
        header: "日期",
        cell: (c) => (
          <span className="num text-muted-foreground">
            {mmdd(c.row.original.business_date)} {timeHM(c.row.original.occurred_at)}
          </span>
        ),
        aggregatedCell: () => null,
      },
      {
        accessorKey: "merchant_name",
        header: "商户",
        cell: (c) => {
          const r = c.row.original;
          const attachmentCount = r.attachment_count ?? 0;
          return (
            <span className="flex min-w-0 items-center gap-2.5">
              <BrandIcon merchant={r.merchant_name} categoryId={r.category_id} size="sm" />
              <span className={cn("truncate font-medium", r.status === "voided" && "text-muted-foreground line-through")}>
                {r.merchant_name ?? "未知商户"}
              </span>
              {attachmentCount > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected(r.entry_id);
                  }}
                  aria-label={`包含 ${attachmentCount} 份凭证`}
                  data-testid={`entry-attachment-badge-${r.entry_id}`}
                  className="num inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[11px] leading-4 font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Paperclip className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span>{attachmentCount}</span>
                </button>
              )}
              <VentureEntryTags entryId={r.entry_id} />
            </span>
          );
        },
        aggregatedCell: () => null,
      },
      {
        accessorKey: "category_name",
        header: "分类",
        cell: (c) => (
          <span className={c.getValue<string>() === "未归类" ? "text-warning" : "text-muted-foreground"}>
            {c.getValue<string>()}
          </span>
        ),
      },
      {
        accessorKey: "account_name",
        header: "账户",
        cell: (c) => <span className="text-muted-foreground">{c.getValue<string>()}</span>,
        aggregatedCell: () => null,
      },
      {
        accessorKey: "status",
        header: "状态",
        // 已确认是常态：安静的灰字仍回答「算不算」；只有待确认 / 不计入 / 已作废这些例外才用彩色徽章（与手机端一致）
        cell: (c) =>
          c.row.original.status === "confirmed" ? (
            <span className="text-xs text-muted-foreground">已确认</span>
          ) : (
            renderStatusBadge(c.row.original)
          ),
        aggregatedCell: () => null,
      },
      {
        accessorKey: "amount_minor",
        header: "金额",
        meta: { align: "right" },
        aggregationFn: (_id, leafRows) => {
          let netMinor = 0;
          for (const { original } of leafRows) {
            if (original.status !== "confirmed" || (original.direction !== "expense" && original.direction !== "refund")) continue;
            const amountMinor = resolveSettledCnyMinor(original);
            if (amountMinor == null) return null;
            netMinor += original.direction === "refund" ? -amountMinor : amountMinor;
          }
          return netMinor;
        },
        aggregatedCell: (c) => <span className="num block text-right font-medium">{groupSpendLabel(c.getValue<number | null>())}</span>,
        cell: (c) => <EntryAmountDisplay row={c.row.original} />,
      },
      {
        id: "actions",
        header: "操作",
        enableSorting: false,
        meta: { align: "right" },
        aggregatedCell: () => null,
        cell: (c) => {
          const r = c.row.original;
          if (r.status === "voided") {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          const label = r.merchant_name ?? "未知商户";
          return (
            <div
              className="flex justify-end opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
              onClick={(e) => e.stopPropagation()}
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-label={`操作 ${label} ${money(r.amount_minor, r.currency)}`}
                    data-testid={`entry-row-actions-${r.entry_id}`}
                    data-entry-action-trigger="true"
                  >
                    <Ellipsis className="size-4" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    data-testid={`entry-row-edit-${r.entry_id}`}
                    onSelect={() => onEdit(r)}
                  >
                    <PenLine className="size-3.5" aria-hidden="true" />
                    编辑账目
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    data-testid={`entry-row-void-${r.entry_id}`}
                    onSelect={() => onVoid(r)}
                  >
                    <Ban className="size-3.5" aria-hidden="true" />
                    作废账目
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [onEdit, onVoid],
  );

  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter, grouping, columnVisibility: visibility },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onGroupingChange: setGrouping,
    onColumnVisibilityChange: setVisibility,
    globalFilterFn: (row, _col, q: string) => {
      const r = row.original;
      const stlPlain =
        r.settlement_amount_minor != null
          ? ` ${formatMinorPlain(r.settlement_amount_minor)} ${formatMinorForInput(r.settlement_amount_minor)}`
          : "";
      const hay = `${r.merchant_name ?? "未知商户"} ${r.category_name} ${r.account_name} ${r.currency} ${formatMinorPlain(r.amount_minor)} ${formatMinorForInput(r.amount_minor)}${stlPlain}`.toLowerCase();
      return hay.includes(String(q).trim().toLowerCase());
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getGroupedRowModel: getGroupedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    autoResetExpanded: false,
  });

  const all = table.getRowModel().rows;
  const visible = useMemo(
    () => grouping.length || showAll ? all : all.slice(0, isMobile ? limit : pageSize),
    [all, grouping.length, showAll, isMobile, limit, pageSize],
  );
  const detail = selected ? (rows.find((r) => r.entry_id === selected) ?? null) : null;
  const active = Math.min(cursor, Math.max(0, visible.length - 1));

  const visibleLeafRows = useMemo(
    () => visible.filter((row) => !row.getIsGrouped()).map((row) => row.original),
    [visible],
  );
  const visibleLeafKey = useMemo(
    () => visibleLeafRows.map((r) => r.entry_id).join("\0"),
    [visibleLeafRows],
  );
  const lastReportedKeyRef = useRef<string | null>(null);
  const onVisibleRowsChangeRef = useRef(onVisibleRowsChange);
  onVisibleRowsChangeRef.current = onVisibleRowsChange;

  useEffect(() => {
    if (lastReportedKeyRef.current === visibleLeafKey) return;
    lastReportedKeyRef.current = visibleLeafKey;
    onVisibleRowsChangeRef.current?.(visibleLeafRows);
  }, [visibleLeafKey, visibleLeafRows]);

  useEffect(() => {
    if (!focusedEntryId) return;
    const container = isMobile ? listRef.current : bodyRef.current;
    if (!container) return;
    const target = Array.from(container.querySelectorAll<HTMLElement>("[data-entry-id]")).find(
      (node) => node.dataset.entryId === focusedEntryId,
    );
    target?.scrollIntoView({ block: "nearest" });
  }, [focusedEntryId, isMobile]);

  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(visible.length - 1, i));
    setCursor(next);
    if (isMobile) listRef.current?.querySelectorAll<HTMLElement>("button[data-row]")[next]?.focus();
    else bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]")[next]?.focus();
  };

  // open 缺省 = 只做方向键漫游（手机行本身是 <button>，Enter / 空格交给原生点击，避免 keydown 与 keyup 各触发一次）
  const onRowKey = (e: KeyboardEvent<HTMLElement>, i: number, open?: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown") (e.preventDefault(), focusRow(i + 1));
    else if (e.key === "ArrowUp") (e.preventDefault(), focusRow(i - 1));
    else if (e.key === "Home") (e.preventDefault(), focusRow(0));
    else if (e.key === "End") (e.preventDefault(), focusRow(visible.length - 1));
    else if (open && (e.key === "Enter" || e.key === " ")) (e.preventDefault(), open());
  };

  const changeSearch = (value: string) => {
    setGlobalFilter(value);
    setLimit(pageSize);
  };
  const changeStatus = (value: string) => {
    setStatus(value);
    setLimit(pageSize);
  };

  // 状态筛选（桌面 / 手机共用一份选项；手机换成整行等分的分段控件，去掉图标省宽，放不下时整体换行而不是撑出屏幕）
  const statusToggle = (
    <ToggleGroup
      type="single"
      size="sm"
      variant="segmented"
      value={status}
      onValueChange={(v) => v && changeStatus(v)}
      aria-label="按状态筛选"
      className={isMobile ? "w-full flex-wrap" : undefined}
    >
      <ToggleGroupItem value="all" aria-label={`全部 ${rows.length} 笔`} className={isMobile ? PHONE_CHIP : undefined}>
        {!isMobile && <List className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
        全部
      </ToggleGroupItem>
      <ToggleGroupItem value="confirmed" aria-label={`已确认 ${counts.confirmed ?? 0} 笔`} className={isMobile ? PHONE_CHIP : undefined}>
        {!isMobile && <CircleCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
        已确认
      </ToggleGroupItem>
      <ToggleGroupItem value="pending" aria-label={`待确认 ${counts.pending ?? 0} 笔`} className={isMobile ? PHONE_CHIP : undefined}>
        {!isMobile && <ClockAlert className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
        待确认
        {counts.pending ? <span className="num text-xs text-warning">{counts.pending}</span> : null}
      </ToggleGroupItem>
      <ToggleGroupItem value="excluded" aria-label={`不计入 ${counts.excluded ?? 0} 笔`} className={isMobile ? PHONE_CHIP : undefined}>
        {!isMobile && <Ban className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
        不计入
      </ToggleGroupItem>
      {(counts.voided ?? 0) > 0 && (
        <ToggleGroupItem value="voided" aria-label={`已作废 ${counts.voided ?? 0} 笔`} className={isMobile ? PHONE_CHIP : undefined}>
          {!isMobile && <Ban className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
          已作废
          <span className="num text-xs text-muted-foreground">{counts.voided}</span>
        </ToggleGroupItem>
      )}
    </ToggleGroup>
  );

  const groupButton = (
    <Button
      type="button"
      size={isMobile ? "lg" : "sm"}
      variant={grouping.length ? "secondary" : "outline"}
      onClick={() => setGrouping((g) => (g.length ? [] : ["category_name"]))}
      aria-pressed={grouping.length > 0}
      className={isMobile ? "shrink-0" : undefined}
    >
      <Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />
      按分类分组
    </Button>
  );

  const sortValue = sorting[0] ? `${sorting[0].id}:${sorting[0].desc ? "desc" : "asc"}` : "";

  return (
    <div className="flex flex-col gap-3">
      {isMobile ? (
        <div className="flex flex-col gap-2.5" data-testid="entry-mobile-toolbar">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <Input
              value={globalFilter}
              onChange={(e) => changeSearch(e.target.value)}
              placeholder="搜商户、分类或金额（如 88.00）"
              className="h-10 pl-8"
              aria-label="搜索流水"
            />
          </div>
          {statusToggle}
          <div className="flex items-center gap-2">
            <Select
              value={sortValue}
              onValueChange={(v) => {
                const [id, dir] = v.split(":");
                setSorting([{ id: id!, desc: dir === "desc" }]);
                setLimit(pageSize);
              }}
            >
              <SelectTrigger
                size="default"
                aria-label="排序方式"
                data-testid="entry-mobile-sort"
                className="h-10 min-w-0 flex-1 bg-card"
              >
                <SelectValue placeholder="排序" />
              </SelectTrigger>
              <SelectContent>
                {MOBILE_SORT_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {groupButton}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-40 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <Input
              value={globalFilter}
              onChange={(e) => changeSearch(e.target.value)}
              placeholder="搜商户、分类或金额（如 88.00）"
              className="h-8 pl-8"
              aria-label="搜索流水"
            />
          </div>
          {statusToggle}
          {groupButton}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" aria-label="选择显示的列">
                <Columns3 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                列
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>显示的列</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {table.getAllLeafColumns().map((col) => (
                <DropdownMenuCheckboxItem
                  key={col.id}
                  checked={col.getIsVisible()}
                  disabled={col.id === "merchant_name" || col.id === "amount_minor" || col.id === "actions"}
                  onCheckedChange={(v) => col.toggleVisibility(!!v)}
                >
                  {COLUMN_LABEL[col.id] ?? col.id}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {visible.length === 0 ? (
        <EmptyState
          variant="no_data"
          icon={Search}
          layout="compact"
          title="这笔还没进账 · 没有匹配的流水"
          description="换个关键词或状态筛选，或点击「记一笔」手工补录到待确认队列。"
          actionLabel={onCreateClick ? "记一笔" : undefined}
          actionIcon={Plus}
          onAction={onCreateClick}
        />
      ) : isMobile ? (
        // 手机：堆叠行列表（hairline 分隔、边到边按压反馈），负外边距抵消卡片内边距
        <ul
          ref={listRef}
          aria-label="账目流水"
          data-testid="entry-mobile-list"
          className="-mx-[var(--card-spacing,1rem)] divide-y divide-border border-y border-border"
        >
          {visible.map((row, i) =>
            row.getIsGrouped() ? (
              <PhoneGroupRow
                key={row.id}
                row={row}
                tabIndex={i === active ? 0 : -1}
                onFocus={() => setCursor(i)}
                onKeyDown={(e) => onRowKey(e, i)}
              />
            ) : (
              <PhoneEntryRow
                key={row.id}
                row={row}
                focused={focusedEntryId != null && focusedEntryId === row.original.entry_id}
                tabIndex={i === active ? 0 : -1}
                onFocus={() => setCursor(i)}
                onKeyDown={(e) => onRowKey(e, i)}
                onOpen={() => setSelected(row.original.entry_id)}
              />
            ),
          )}
        </ul>
      ) : (
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((hg) => (
              <TableRow key={hg.id} className="hover:bg-transparent">
                {hg.headers.map((h) => {
                  const right = (h.column.columnDef.meta as { align?: string } | undefined)?.align === "right";
                  const sorted = h.column.getIsSorted();
                  const SortIcon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowDownUp;
                  return (
                    <TableHead
                      key={h.id}
                      className={cn("h-9 text-xs text-muted-foreground", right && "text-right")}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                    >
                      {h.isPlaceholder ? null : h.column.getCanSort() ? (
                        <button
                          type="button"
                          className={cn(
                            "inline-flex items-center gap-1 rounded-sm hover:text-foreground",
                            right && "flex-row-reverse",
                          )}
                          onClick={h.column.getToggleSortingHandler()}
                        >
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          <SortIcon
                            className={cn("size-3", !sorted && "opacity-50")}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        </button>
                      ) : (
                        flexRender(h.column.columnDef.header, h.getContext())
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody ref={bodyRef}>
            {visible.map((row, i) => {
              const grouped = row.getIsGrouped();
              const isVimFocused = !grouped && focusedEntryId != null && focusedEntryId === row.original.entry_id;
              const open = () => {
                if (grouped) return row.toggleExpanded();
                setSelected(row.original.entry_id);
              };
              return (
                <TableRow
                  key={row.id}
                  data-row
                  data-entry-id={!grouped ? row.original.entry_id : undefined}
                  data-vim-focused={isVimFocused ? "true" : undefined}
                  tabIndex={i === active ? 0 : -1}
                  onFocus={() => setCursor(i)}
                  onClick={open}
                  onKeyDown={(e) => onRowKey(e, i, open)}
                  aria-selected={!grouped && selected === row.original.entry_id}
                  data-state={!grouped && selected === row.original.entry_id ? "selected" : undefined}
                  // 键盘游标与悬停同一层浅底；选中行在首格内侧多一条 2px 强调色竖线（抽屉打开时仍能定位是哪一行）
                  className={cn(
                    "group h-11 cursor-pointer focus-visible:bg-muted/50 [&[data-state=selected]>td:first-child]:shadow-[inset_2px_0_0_var(--ring)]",
                    isVimFocused &&
                      "bg-muted/65 outline-1 -outline-offset-1 outline-ring/70 [&>td:first-child]:shadow-[inset_2px_0_0_var(--ring)]",
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const right = (cell.column.columnDef.meta as { align?: string } | undefined)?.align === "right";
                    return (
                      <TableCell key={cell.id} className={cn("py-1.5", right && "text-right")}>
                        {cell.getIsGrouped() ? (
                          <span className="inline-flex items-center gap-1 font-medium">
                            {row.getIsExpanded() ? (
                              <ChevronDown className="size-4" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="size-4" aria-hidden="true" />
                            )}
                            {String(cell.getValue())}
                            <span className="num text-xs text-muted-foreground">（{row.subRows.length} 笔）</span>
                          </span>
                        ) : cell.getIsAggregated() ? (
                          flexRender(cell.column.columnDef.aggregatedCell ?? cell.column.columnDef.cell, cell.getContext())
                        ) : cell.getIsPlaceholder() ? null : (
                          flexRender(cell.column.columnDef.cell, cell.getContext())
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {all.length > visible.length &&
        (isMobile ? (
          <div className="flex flex-col gap-2 text-xs text-muted-foreground">
            <span className="num inline-flex items-center gap-1.5" aria-live="polite">
              <Hash className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              显示 {visible.length} / 共 {all.length} 笔（按当前排序与筛选）
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="lg"
                variant="outline"
                className="min-w-0 flex-1"
                data-testid="entry-mobile-load-more"
                onClick={() => setLimit((n) => n + pageSize)}
              >
                <ChevronDown className="size-4" strokeWidth={1.75} aria-hidden="true" />
                再显示 {Math.min(pageSize, all.length - visible.length)} 笔
              </Button>
              <Button type="button" size="lg" variant="ghost" className="shrink-0" onClick={() => setShowAll(true)}>
                <ChevronsDown className="size-4" strokeWidth={1.75} aria-hidden="true" />
                显示全部
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="num inline-flex items-center gap-1.5">
              <Hash className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              显示 {visible.length} / 共 {all.length} 笔（按当前排序与筛选）
            </span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setShowAll(true)}>
              <ChevronsDown className="size-4" strokeWidth={1.75} aria-hidden="true" />
              显示全部
            </Button>
          </div>
        ))}

      <EntryDetailDrawer
        row={detail}
        allRows={rows}
        onClose={() => setSelected(null)}
        onSelectEntry={(next) => setSelected(next.entry_id)}
        onEdit={onEdit}
        onVoid={onVoid}
        onMutated={onMutated}
        onCreateSimilar={onCreateSimilar}
      />
    </div>
  );
}
