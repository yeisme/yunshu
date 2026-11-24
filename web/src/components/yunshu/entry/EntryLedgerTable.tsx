import { useMemo, useRef, useState, type KeyboardEvent } from "react";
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
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Ban,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  CircleCheck,
  ClockAlert,
  Columns3,
  Ellipsis,
  Fingerprint,
  Hash,
  Layers,
  List,
  PenLine,
  Search,
  Tag,
  Wallet,
} from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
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
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EntryVentureSection, VentureEntryTags } from "@/components/yunshu/VentureAttributionControl";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { EmptyState } from "@/components/yunshu/EmptyState";
import type { EntryRow } from "@/mygo";
import { recognizeBrand } from "@/lib/brands";
import { money, mmdd, timeHM, PENDING_REASON } from "@/lib/format";
import { cn } from "@/lib/utils";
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
const VIA: Record<string, string> = {
  exact: "精确识别",
  alias: "别名识别",
  fuzzy: "模糊识别",
  none: "未识别品牌（用分类图标）",
};

function countsWhy(r: EntryRow): string {
  if (r.status === "confirmed") return r.direction === "refund" ? "已确认退款：从合计里减掉" : "已确认：计入合计";
  if (r.status === "pending") {
    return `待确认（${PENDING_REASON[r.pending_reason ?? ""] ?? r.pending_reason ?? "原因未知"}）：不计入合计，确认后才算`;
  }
  if (r.status === "voided") return "已作废：不计入合计，完整记录保留在审计链中（不物理删除）";
  return "不计入：被标为排除，永远不进合计";
}

function renderStatusBadge(row: EntryRow) {
  if (row.status === "voided") {
    return <StatusBadge status="excluded" label="已作废" />;
  }
  return <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} />;
}

function EntryDetailDrawer({
  row,
  onClose,
  onEdit,
  onVoid,
}: {
  row: EntryRow | null;
  onClose: () => void;
  onEdit: (row: EntryRow) => void;
  onVoid: (row: EntryRow) => void;
}) {
  const m = row ? recognizeBrand(row.merchant_name) : null;
  const isVoided = row?.status === "voided";
  return (
    <ChartDetailSheet
      open={row != null}
      onClose={onClose}
      title={row?.merchant_name ?? "未知商户"}
      subtitle={row ? `${VIA[m?.via ?? "none"]}${m?.matched ? ` · 命中「${m.matched}」` : ""}` : undefined}
      evidence={
        row ? (
          <p className="text-xs text-muted-foreground">
            {row.source_ref_count > 0
              ? `${row.source_ref_count} 条来源引用 · 第 ${row.revision} 版`
              : `第 ${row.revision} 版 · 无来源可追`}
          </p>
        ) : undefined
      }
      actions={
        row ? (
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {!isVoided && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const target = row;
                      onClose();
                      onEdit(target);
                    }}
                  >
                    <PenLine className="size-3.5" aria-hidden="true" />
                    编辑
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const target = row;
                      onClose();
                      onVoid(target);
                    }}
                  >
                    <Ban className="size-3.5 text-negative" aria-hidden="true" />
                    作废
                  </Button>
                </>
              )}
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              关闭
            </Button>
          </div>
        ) : undefined
      }
    >
      {row && (
        <>
          <div className="flex items-center gap-3">
            <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="lg" match={m ?? undefined} />
            <div className="flex min-w-0 flex-col">
              <span className="text-xs text-muted-foreground">{row.business_date}</span>
            </div>
          </div>
          <div className="flex items-end justify-between gap-3">
            <MoneyCell
              className="text-3xl font-semibold tracking-tight"
              minor={row.amount_minor}
              currency={row.currency}
              direction={row.direction as "expense"}
              muted={row.status === "pending" || row.status === "voided"}
              struck={row.status === "excluded" || row.status === "voided"}
            />
            {renderStatusBadge(row)}
          </div>
          <p className="text-xs text-muted-foreground">{countsWhy(row)}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 py-4 text-sm">
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <CalendarDays className="size-4" strokeWidth={1.75} aria-hidden="true" />
              发生
            </dt>
            <dd className="num text-right">
              {row.business_date} {timeHM(row.occurred_at)} · 北京时间
            </dd>
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <Tag className="size-4" strokeWidth={1.75} aria-hidden="true" />
              分类
            </dt>
            <dd className={cn("text-right", row.category_id == null && "text-warning")}>{row.category_name}</dd>
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <Wallet className="size-4" strokeWidth={1.75} aria-hidden="true" />
              账户
            </dt>
            <dd className="text-right">{row.account_name || "—"}</dd>
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <Fingerprint className="size-4" strokeWidth={1.75} aria-hidden="true" />
              账目编号
            </dt>
            <dd className="truncate text-right font-mono text-xs leading-5" title={row.entry_id}>
              {row.entry_id}
            </dd>
          </dl>
          <EntryVentureSection row={row} />
        </>
      )}
    </ChartDetailSheet>
  );
}

export interface EntryLedgerTableProps {
  rows: EntryRow[];
  pageSize?: number;
  onEdit: (row: EntryRow) => void;
  onVoid: (row: EntryRow) => void;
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
  onEdit,
  onVoid,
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

  const data = useMemo(() => (status === "all" ? rows : rows.filter((r) => r.status === status)), [rows, status]);
  const counts = useMemo(
    () => rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {}),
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
        cell: (c) => (
          <span className="flex min-w-0 items-center gap-2.5">
            <BrandIcon merchant={c.row.original.merchant_name} categoryId={c.row.original.category_id} size="sm" />
            <span className={cn("truncate font-medium", c.row.original.status === "voided" && "text-muted-foreground line-through")}>
              {c.row.original.merchant_name ?? "未知商户"}
            </span>
            <VentureEntryTags entryId={c.row.original.entry_id} />
          </span>
        ),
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
        cell: (c) => renderStatusBadge(c.row.original),
        aggregatedCell: () => null,
      },
      {
        accessorKey: "amount_minor",
        header: "金额",
        meta: { align: "right" },
        aggregationFn: (_id, leafRows) =>
          leafRows.reduce((s, r) => s + (r.original.status === "confirmed" ? r.original.amount_minor : 0), 0),
        aggregatedCell: (c) => <span className="num block text-right font-medium">小计 {money(c.getValue<number>())}</span>,
        cell: (c) => {
          const r = c.row.original;
          return (
            <MoneyCell
              className="block"
              minor={r.amount_minor}
              currency={r.currency}
              direction={r.direction as "expense"}
              muted={r.status === "pending" || r.status === "voided"}
              struck={r.status === "excluded" || r.status === "voided"}
            />
          );
        },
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
      const hay = `${r.merchant_name ?? "未知商户"} ${r.category_name} ${r.account_name} ${formatMinorPlain(r.amount_minor)} ${formatMinorForInput(r.amount_minor)}`.toLowerCase();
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
  const visible = grouping.length || showAll ? all : all.slice(0, pageSize);
  const detail = selected ? (rows.find((r) => r.entry_id === selected) ?? null) : null;
  const active = Math.min(cursor, Math.max(0, visible.length - 1));

  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(visible.length - 1, i));
    setCursor(next);
    bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]")[next]?.focus();
  };

  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, open: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown") (e.preventDefault(), focusRow(i + 1));
    else if (e.key === "ArrowUp") (e.preventDefault(), focusRow(i - 1));
    else if (e.key === "Home") (e.preventDefault(), focusRow(0));
    else if (e.key === "End") (e.preventDefault(), focusRow(visible.length - 1));
    else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), open());
  };

  return (
    <div className="flex flex-col gap-3">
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
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={status}
          onValueChange={(v) => v && setStatus(v)}
          aria-label="按状态筛选"
        >
          <ToggleGroupItem value="all" aria-label={`全部 ${rows.length} 笔`}>
            <List className="size-4" strokeWidth={1.75} aria-hidden="true" />
            全部
          </ToggleGroupItem>
          <ToggleGroupItem value="confirmed" aria-label={`已确认 ${counts.confirmed ?? 0} 笔`}>
            <CircleCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            已确认
          </ToggleGroupItem>
          <ToggleGroupItem value="pending" aria-label={`待确认 ${counts.pending ?? 0} 笔`}>
            <ClockAlert className="size-4" strokeWidth={1.75} aria-hidden="true" />
            待确认
            {counts.pending ? <span className="num text-xs text-warning">{counts.pending}</span> : null}
          </ToggleGroupItem>
          <ToggleGroupItem value="excluded" aria-label={`不计入 ${counts.excluded ?? 0} 笔`}>
            <Ban className="size-4" strokeWidth={1.75} aria-hidden="true" />
            不计入
          </ToggleGroupItem>
          {(counts.voided ?? 0) > 0 && (
            <ToggleGroupItem value="voided" aria-label={`已作废 ${counts.voided ?? 0} 笔`}>
              <Ban className="size-4" strokeWidth={1.75} aria-hidden="true" />
              已作废
              <span className="num text-xs text-muted-foreground">{counts.voided}</span>
            </ToggleGroupItem>
          )}
        </ToggleGroup>
        <Button
          type="button"
          size="sm"
          variant={grouping.length ? "secondary" : "outline"}
          onClick={() => setGrouping((g) => (g.length ? [] : ["category_name"]))}
          aria-pressed={grouping.length > 0}
        >
          <Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />
          按分类分组
        </Button>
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

      {visible.length === 0 ? (
        <EmptyState
          variant="no_data"
          icon={Search}
          layout="compact"
          title="这笔还没进账 · 没有匹配的流水"
          description="换个关键词或状态筛选，或点击「记一笔」手工补录到待确认队列。"
          actionLabel={onCreateClick ? "记一笔" : undefined}
          onAction={onCreateClick}
        />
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
                            "inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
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
              const open = () => {
                if (grouped) return row.toggleExpanded();
                setSelected(row.original.entry_id);
              };
              return (
                <TableRow
                  key={row.id}
                  data-row
                  data-entry-id={!grouped ? row.original.entry_id : undefined}
                  tabIndex={i === active ? 0 : -1}
                  onFocus={() => setCursor(i)}
                  onClick={open}
                  onKeyDown={(e) => onRowKey(e, i, open)}
                  aria-selected={!grouped && selected === row.original.entry_id}
                  data-state={!grouped && selected === row.original.entry_id ? "selected" : undefined}
                  className="group h-11 cursor-pointer"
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

      {all.length > visible.length && (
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
      )}

      <EntryDetailDrawer row={detail} onClose={() => setSelected(null)} onEdit={onEdit} onVoid={onVoid} />
    </div>
  );
}
