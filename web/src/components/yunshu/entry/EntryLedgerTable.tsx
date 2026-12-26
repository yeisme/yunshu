import { RowPrint } from "@/components/yunshu/RowPrint";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type Row,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  ChevronDown,
  ChevronRight,
  CircleCheck,
  ClockAlert,
  Download,
  PenLine,
  Plus,
  Search,
  ArrowRightLeft,
  Ban,
  Ellipsis,
  Layers,
  Paperclip,
} from "@/lib/ink-icons";
import { ArrowDown, ArrowDownUp, ArrowUp, Columns3, Hash, List, Split } from "lucide-react";
import { EMPTY_LEDGER_ROWS, LEDGER_PAGE_SIZE, ledgerTableQuery, sortedLedgerGroups, useLedgerPages, useLedgerRead } from "@/lib/ledger-page";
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
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { Ledger, type AppEntryRow, type EntryRow, type LedgerCategoryGroup, type LedgerPageQuery, type LedgerSummary } from "@/mygo";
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
import { exportFilteredLedgerCsv } from "@/lib/ledger-export";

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
          className="num font-mono text-2xs leading-4 text-muted-foreground whitespace-nowrap"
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
          className="text-2xs leading-4 text-warning whitespace-nowrap"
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
  focused,
  selected,
  onFocus,
  onKeyDown,
  onOpen,
}: PhoneRowProps & { focused: boolean; selected: boolean; onOpen: () => void }) {
  const r = row.original;
  const voided = r.status === "voided";
  const attachmentCount = r.attachment_count ?? 0;
  return (
    <li>
      <button
        type="button"
        data-row
        data-entry-id={r.entry_id}
        data-vim-focused={focused || undefined}
        data-selected={selected || undefined}
        aria-current={selected || undefined}
        data-testid={`entry-card-${r.entry_id}`}
        tabIndex={tabIndex}
        onFocus={onFocus}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        className={cn(
          "flex min-h-14 w-full min-w-0 items-center gap-3 px-[var(--card-spacing,1rem)] py-3 text-left transition-colors active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
          selected && "ys-selected-row",
        )}
      >
        <span className="flex min-w-0 flex-initial flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("truncate text-sm font-medium", voided && "text-muted-foreground line-through")}>
              {r.merchant_name ?? "未知商户"}
            </span>
            {attachmentCount > 0 && (
              <span
                aria-label={`包含 ${attachmentCount} 份凭证`}
                data-testid={`entry-mobile-attachment-badge-${r.entry_id}`}
                className="num inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-muted/40 px-1 py-0.5 text-2xs leading-none text-muted-foreground"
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
          {/* 状态徽章 / 事业归属标签 / 自由标签与拆分标记：空壳 span 靠 empty:hidden 收起 */}
          <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 empty:hidden">
            <PhoneStatusBadge row={r} />
            {(r as AppEntryRow).transfer_group_id && (
              <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                <ArrowRightLeft className="size-2.5" aria-hidden="true" />
                互转
              </span>
            )}
            {((r as AppEntryRow).split_count ?? 0) > 0 && (
              <span className="num inline-flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
                <Split className="size-2.5" aria-hidden="true" />
                已拆 {(r as AppEntryRow).split_count}
              </span>
            )}
            {((r as AppEntryRow).tags ?? []).slice(0, 2).map((t) => (
              <span
                key={t.tag_id}
                className="inline-flex items-center rounded-full border border-border-hairline bg-muted/60 px-1.5 py-0.5 text-2xs text-muted-foreground"
              >
                #{t.name}
              </span>
            ))}
          </span>
        </span>
        <RowPrint merchant={r.merchant_name} categoryId={r.category_id} />
        <EntryAmountDisplay row={r} className="text-sm" />
      </button>
    </li>
  );
}

function groupSpendLabel(netMinor: number | null) {
  return netMinor == null ? "含未结算外币" : "净支出 " + money(netMinor);
}

export interface EntryLedgerTableProps {
  scope: LedgerPageQuery;
  /** The day statement can collapse filters while keeping the table and its query mounted. */
  toolsCollapsed?: boolean;
  version: string;
  summary?: LedgerSummary;
  selectedId?: string;
  onInspect: (row: EntryRow) => void;
  /** Vim 键盘漫游当前聚焦的账目 ID（标准模式保持 null/undefined，不额外高亮） */
  focusedEntryId?: string | null;
  /** 当前表格实际可见的账目叶子行变化时回调，供页级 Vim j/k 导航对齐排序与筛选 */
  onVisibleRowsChange?: (visibleRows: EntryRow[]) => void;
  onEdit: (row: EntryRow) => void;
  onVoid: (row: EntryRow) => void;
  onSplitTags?: (row: AppEntryRow) => void;
  onCreateClick?: () => void;
  onExportFeedback?: (result: { ok: boolean; text: string; detail?: string }) => void;
}

/**
 * 可编辑账本流水表：
 * - 保留原 EntriesTable 全部搜索、筛选、分组、排序、键盘漫游与下钻能力
 * - 每行提供悬停出现且键盘 Tab 可达的「编辑 / 作废」操作菜单
 * - 支持显示「已作废」状态（划线保留，不物理删除）
 */
export function EntryLedgerTable({
  scope, version, summary, selectedId, onInspect,
  toolsCollapsed = false,
  focusedEntryId = null,
  onVisibleRowsChange,
  onEdit,
  onVoid,
  onSplitTags,
  onCreateClick,
  onExportFeedback,
}: EntryLedgerTableProps) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "business_date", desc: true }]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [status, setStatus] = useState("all");
  const [grouped, setGrouped] = useState(false);
  const [visibility, setVisibility] = useState<VisibilityState>({ account_name: false });
  const [activeId, setActiveId] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const query = ledgerTableQuery(scope, globalFilter, status, sorting[0]?.id, sorting[0]?.desc);
  const page = useLedgerPages(query, version, !grouped);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const exportCsv = async () => {
    if (exporting || page.loading || !page.data?.total) return;
    setExporting(true);
    try {
      const result = await exportFilteredLedgerCsv(query, (request) => Ledger.queryEntriesPage(request));
      const feedback = result.ok
        ? { ok: true, text: `已导出 ${result.filename}`, detail: `共 ${result.count} 笔流水` }
        : { ok: false, text: "当前筛选范围没有可导出的流水" };
      setExportStatus(feedback.detail ? `${feedback.text}（${feedback.detail}）` : feedback.text);
      onExportFeedback?.(feedback);
    } catch (error) {
      const feedback = { ok: false, text: "导出流水失败", detail: error instanceof Error ? error.message : "请稍后重试" };
      setExportStatus(`${feedback.text}：${feedback.detail}`);
      onExportFeedback?.(feedback);
    } finally {
      setExporting(false);
    }
  };
  const needGroups = grouped && Boolean(query.keyword || query.status);
  const groupSummary = useLedgerRead(needGroups ? JSON.stringify([version, query]) : null, () => Ledger.entriesSummary(query));
  const groupData = (needGroups ? groupSummary.data : summary)?.groups;
  const groups = useMemo(() => groupData && sortedLedgerGroups(groupData, query.sort, query.desc), [groupData, query.sort, query.desc]);
  const counts = summary?.status_counts ?? {};
  const [groupRows, setGroupRows] = useState<Record<string, EntryRow[]>>({});
  const reportGroup = useCallback((id: string, entries: EntryRow[]) => {
    setGroupRows(prev => {
      if (prev[id] === entries || (!prev[id] && !entries.length)) return prev;
      const next = { ...prev };
      if (entries.length) next[id] = entries;
      else delete next[id];
      return next;
    });
  }, []);
  const queryKey = JSON.stringify([version, query]);
  const ungroupedRows = page.data?.rows ?? EMPTY_LEDGER_ROWS;
  const visibleRows = useMemo(() => grouped
    ? (groups ?? []).flatMap(group => groupRows[JSON.stringify([queryKey, group.category_id])] ?? [])
    : ungroupedRows, [grouped, groups, groupRows, queryKey, ungroupedRows]);
  useEffect(() => { onVisibleRowsChange?.(visibleRows); }, [visibleRows, onVisibleRowsChange]);
  useEffect(() => {
    if (!focusedEntryId) return;
    const nodes = container.current?.querySelectorAll<HTMLElement>("[data-entry-id]");
    Array.from(nodes ?? []).find(node => node.dataset.entryId === focusedEntryId)?.scrollIntoView({ block: "nearest" });
  }, [focusedEntryId]);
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
      },
      {
        accessorKey: "merchant_name",
        header: "商户",
        cell: (c) => {
          const r = c.row.original;
          const attachmentCount = r.attachment_count ?? 0;
          return (
            <span className="flex min-w-0 items-center gap-2.5">
              <span className={cn("truncate font-medium", r.status === "voided" && "text-muted-foreground line-through")}>
                {r.merchant_name ?? "未知商户"}
              </span>
              {attachmentCount > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onInspect(r);
                  }}
                  aria-label={`包含 ${attachmentCount} 份凭证`}
                  data-testid={`entry-attachment-badge-${r.entry_id}`}
                  className="num inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-2xs leading-4 font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Paperclip className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span>{attachmentCount}</span>
                </button>
              )}
              {(r as AppEntryRow).transfer_group_id && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-2xs leading-4 font-medium text-muted-foreground">
                  <ArrowRightLeft className="size-2.5 shrink-0" aria-hidden="true" />
                  互转
                </span>
              )}
              {((r as AppEntryRow).split_count ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplitTags?.(r as AppEntryRow);
                  }}
                  className="num inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-2xs leading-4 font-medium text-primary hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Split className="size-2.5 shrink-0" aria-hidden="true" />
                  已拆 {(r as AppEntryRow).split_count}
                </button>
              )}
              {((r as AppEntryRow).tags ?? []).slice(0, 3).map((t) => (
                <span
                  key={t.tag_id}
                  className="inline-flex shrink-0 items-center rounded-full border border-border-hairline bg-muted/60 px-1.5 py-0.5 text-2xs leading-4 text-muted-foreground"
                >
                  #{t.name}
                </span>
              ))}
              <RowPrint merchant={r.merchant_name} categoryId={r.category_id} />
            </span>
          );
        },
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
      },
      {
        accessorKey: "amount_minor",
        header: "金额",
        meta: { align: "right" },
        cell: (c) => <EntryAmountDisplay row={c.row.original} />,
      },
      {
        id: "actions",
        header: "操作",
        enableSorting: false,
        meta: { align: "right" },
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
                  {onSplitTags && (
                    <DropdownMenuItem
                      data-testid={`entry-row-splits-${r.entry_id}`}
                      onSelect={() => onSplitTags(r as AppEntryRow)}
                    >
                      <Split className="size-3.5" aria-hidden="true" />
                      拆分与标签
                    </DropdownMenuItem>
                  )}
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
    [onEdit, onVoid, onInspect, onSplitTags],
  );

  const table = useReactTable({
    data: ungroupedRows, columns, state: { sorting, columnVisibility: visibility },
    manualSorting: true, enableMultiSort: false, enableSortingRemoval: false,
    onSortingChange: setSorting, onColumnVisibilityChange: setVisibility,
    getRowId: row => row.entry_id, getCoreRowModel: getCoreRowModel(),
  });
  const firstId = grouped ? groups?.[0]?.category_id : ungroupedRows[0]?.entry_id;
  const activeExists = visibleRows.some(row => row.entry_id === activeId) || (grouped && groups?.some(group => group.category_id === activeId));
  const focusId = activeExists ? activeId : firstId;
  const onRowKey = (e: KeyboardEvent<HTMLElement>, open: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const nodes = Array.from(container.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
    const i = nodes.indexOf(e.currentTarget);
    const index = e.key === "Home" ? 0 : e.key === "End" ? nodes.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    nodes[Math.min(nodes.length - 1, Math.max(0, index))]?.focus();
  };
  const renderRow = (row: Row<EntryRow>) => {
    const entry = row.original;
    const open = () => onInspect(entry);
    const focused = focusedEntryId === entry.entry_id;
    const common = { tabIndex: focusId === entry.entry_id ? 0 : -1, onFocus: () => setActiveId(entry.entry_id), onKeyDown: (e: KeyboardEvent<HTMLElement>) => onRowKey(e, open) };
    const selected = selectedId === entry.entry_id;
    if (isMobile) return <PhoneEntryRow key={row.id} row={row} focused={focused} selected={selected} {...common} onOpen={open} />;
    return <TableRow key={row.id} data-row data-entry-id={entry.entry_id} data-vim-focused={focused || undefined}
      data-selected={selected ? "true" : undefined}
      {...common} onClick={open} aria-selected={selected} data-state={selected ? "selected" : undefined}
      className="group h-11 cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      {row.getVisibleCells().map(cell => <TableCell key={cell.id} className={cn("py-1.5", (cell.column.columnDef.meta as { align?: string })?.align === "right" && "text-right")}>
        {flexRender(cell.column.columnDef.cell, cell.getContext())}
      </TableCell>)}
    </TableRow>;
  };
  const content = grouped ? groups?.map(group => {
    const id = JSON.stringify([queryKey, group.category_id]);
    return <CategoryRows key={id} id={id} group={group} query={query} version={version} columns={columns} visibility={visibility}
      mobile={isMobile} tabIndex={focusId === group.category_id ? 0 : -1} onFocus={() => setActiveId(group.category_id)}
      onRowKey={onRowKey} renderRow={renderRow} report={reportGroup} />;
  }) : table.getRowModel().rows.map(renderRow);
  const loading = grouped ? needGroups ? groupSummary.loading : !summary : page.loading;
  const error = grouped ? groupSummary.error : page.error;
  // 状态筛选（桌面 / 手机共用一份选项；手机换成整行等分的分段控件，去掉图标省宽，放不下时整体换行而不是撑出屏幕）
  const statusToggle = (
    <ToggleGroup
      type="single"
      size="sm"
      variant="segmented"
      value={status}
      onValueChange={(v) => v && setStatus(v)}
      aria-label="按状态筛选"
      className={isMobile ? "w-full flex-wrap" : undefined}
    >
      <ToggleGroupItem value="all" aria-label={`全部 ${summary?.total ?? 0} 笔`} className={isMobile ? PHONE_CHIP : undefined}>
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
      variant={grouped ? "secondary" : "outline"}
      onClick={() => setGrouped(g => !g)}
      aria-pressed={grouped}
      className={isMobile ? "shrink-0" : undefined}
    >
      <Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />
      按分类分组
    </Button>
  );
  const exportButton = (
    <Button type="button" size={isMobile ? "lg" : "sm"} variant="outline" disabled={exporting || page.loading || !page.data?.total} onClick={() => void exportCsv()} data-testid="ledger-export-filtered-btn" className={isMobile ? "h-10 shrink-0" : undefined}>
      <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
      {exporting ? "导出中…" : "导出"}
    </Button>
  );

  const sortValue = sorting[0] ? `${sorting[0].id}:${sorting[0].desc ? "desc" : "asc"}` : "";

  return (
    <div className="flex flex-col gap-3" ref={container}>
      {toolsCollapsed ? (globalFilter.trim() || status !== "all" || grouped) &&
        <p className="text-xs text-muted-foreground" role="status">
          {[globalFilter.trim() && "关键词筛选中", status !== "all" && "已筛选状态", grouped && "按分类分组"].filter(Boolean).join(" · ")}
        </p> : isMobile ? (
        <div className="flex flex-col gap-2.5" data-testid="entry-mobile-toolbar">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <Input
              value={globalFilter}
              onChange={(e) => setGlobalFilter(e.target.value)}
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
            {exportButton}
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
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder="搜商户、分类或金额（如 88.00）"
              className="h-8 pl-8"
              aria-label="搜索流水"
            />
          </div>
          {statusToggle}
          {groupButton}
          {exportButton}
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
      <span className="sr-only" role="status" aria-live="polite">{exportStatus}</span>

      {error ? <LoadError error={error} onRetry={grouped ? groupSummary.reload : page.reload} /> :
        !content?.length && loading ? <p role="status" className="text-sm text-muted-foreground">正在读取流水…</p> : !content?.length ? (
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
          aria-label="账目流水"
          data-testid="entry-mobile-list"
          className="-mx-[var(--card-spacing,1rem)] divide-y divide-border border-y border-border"
        >
          {content}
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
          <TableBody>{content}</TableBody>
        </Table>
      )}
      {!grouped && page.data && <MoreRows page={page} mobile={isMobile} />}

    </div>
  );
}

function MoreRows({ page, mobile }: { page: ReturnType<typeof useLedgerPages>; mobile: boolean }) {
  if (!page.data) return null;
  const { rows, total, next_cursor } = page.data;
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <span aria-live="polite" className="num inline-flex items-center gap-1.5">
        <Hash className="size-3.5" aria-hidden="true" />显示 {rows.length} / 共 {total} 笔（按当前排序与筛选）
      </span>
      {next_cursor && <Button type="button" size={mobile ? "lg" : "sm"} variant="outline"
        data-testid={mobile ? "entry-mobile-load-more" : "entry-load-more"} onClick={page.loadMore} disabled={page.loading}>
        <ChevronDown className="size-4" aria-hidden="true" />再显示 {Math.min(LEDGER_PAGE_SIZE, total - rows.length)} 笔
      </Button>}
    </div>
  );
}

function CategoryRows({ id, group, query, version, columns, visibility, mobile, tabIndex, onFocus, onRowKey, renderRow, report }: {
  id: string;
  group: LedgerCategoryGroup;
  query: LedgerPageQuery;
  version: string;
  columns: ColumnDef<EntryRow>[];
  visibility: VisibilityState;
  mobile: boolean;
  tabIndex: number;
  onFocus: () => void;
  onRowKey: (e: KeyboardEvent<HTMLElement>, open: () => void) => void;
  renderRow: (row: Row<EntryRow>) => ReactNode;
  report: (id: string, rows: EntryRow[]) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const page = useLedgerPages({ ...query, category_id: group.category_id }, version, expanded);
  const rows = (expanded && page.data?.rows) || EMPTY_LEDGER_ROWS;
  const table = useReactTable({
    data: rows, columns, state: { columnVisibility: visibility },
    getRowId: row => row.entry_id, getCoreRowModel: getCoreRowModel(),
  });
  useEffect(() => {
    report(id, rows);
    return () => report(id, EMPTY_LEDGER_ROWS);
  }, [id, rows, report]);
  const toggle = () => setExpanded(v => !v);
  const wrap = (content: ReactNode) => mobile ? <li>{content}</li> : <TableRow><TableCell colSpan={table.getVisibleLeafColumns().length}>{content}</TableCell></TableRow>;
  return <>
    {wrap(<button type="button" data-row tabIndex={tabIndex} aria-expanded={expanded} onFocus={onFocus}
      onKeyDown={e => onRowKey(e, toggle)} onClick={toggle}
      className="flex min-h-10 w-full items-center gap-2 px-2 text-left text-sm font-medium hover:bg-muted/60">
      {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
      {group.category_name}<span className="num text-xs text-muted-foreground">（{group.count} 笔）</span>
      <span className="num ml-auto">{groupSpendLabel(group.total_minor)}</span>
    </button>)}
    {expanded && <>
      {table.getRowModel().rows.map(renderRow)}
      {page.error ? wrap(<LoadError error={page.error} onRetry={page.reload} />) : page.data ? wrap(<MoreRows page={page} mobile={mobile} />) : wrap(<span role="status">正在读取流水…</span>)}
    </>}
  </>;
}
