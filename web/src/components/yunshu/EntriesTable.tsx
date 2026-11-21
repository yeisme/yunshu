import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  flexRender, getCoreRowModel, getExpandedRowModel, getFilteredRowModel, getGroupedRowModel, getSortedRowModel, useReactTable,
  type ColumnDef, type GroupingState, type SortingState, type VisibilityState,
} from "@tanstack/react-table";
import {
  ArrowDown, ArrowDownUp, ArrowUp, Ban, CalendarDays, ChevronDown, ChevronRight, ChevronsDown, CircleCheck, ClockAlert, Columns3, Fingerprint, Hash, Layers, List,
  Search, Tag, Wallet,
} from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { BrandIcon } from "./BrandIcon";
import { MoneyCell } from "./MoneyCell";
import { StatusBadge, type EntryStatus } from "./StatusBadge";
import { EmptyState } from "./EmptyState";
import type { EntryRow } from "@/mygo";
import { recognizeBrand } from "@/lib/brands";
import { money, mmdd, timeHM, PENDING_REASON } from "@/lib/format";
import { cn } from "@/lib/utils";

const COLUMN_LABEL: Record<string, string> = { business_date: "日期", merchant_name: "商户", category_name: "分类", account_name: "账户", status: "状态", amount_minor: "金额" };
const VIA: Record<string, string> = { exact: "精确识别", alias: "别名识别", fuzzy: "模糊识别", none: "未识别品牌（用分类图标）" };

/** 为什么这笔进 / 不进合计（ui-contract §3：每行都能回答「这笔算不算」） */
function countsWhy(r: EntryRow): string {
  if (r.status === "confirmed") return r.direction === "refund" ? "已确认退款：从合计里减掉" : "已确认：计入合计";
  if (r.status === "pending") return `待确认（${PENDING_REASON[r.pending_reason ?? ""] ?? r.pending_reason ?? "原因未知"}）：不计入合计，确认后才算`;
  return "不计入：被标为排除，永远不进合计";
}

/** 关掉详情后焦点回到打开它的那一行（受控打开没有 Trigger，Radix 不会自动还焦点） */
function EntryDetail({ row, onClose, onClosed }: { row: EntryRow | null; onClose: () => void; onClosed: () => void }) {
  const m = row ? recognizeBrand(row.merchant_name) : null;
  return (
    <Sheet open={row != null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-md" onCloseAutoFocus={(e) => (e.preventDefault(), onClosed())}>
        {row && (
          <>
            <SheetHeader className="gap-3 border-b p-6">
              <div className="flex items-center gap-3">
                <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="lg" match={m ?? undefined} />
                <div className="flex min-w-0 flex-col">
                  <SheetTitle className="truncate text-base">{row.merchant_name ?? "未知商户"}</SheetTitle>
                  <SheetDescription className="text-xs">{VIA[m?.via ?? "none"]}{m?.matched ? ` · 命中「${m.matched}」` : ""}</SheetDescription>
                </div>
              </div>
              <div className="flex items-end justify-between gap-3">
                <MoneyCell className="text-3xl font-semibold tracking-tight" minor={row.amount_minor} currency={row.currency} direction={row.direction as "expense"} muted={row.status === "pending"} struck={row.status === "excluded"} />
                <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} />
              </div>
              <p className="text-xs text-muted-foreground">{countsWhy(row)}</p>
            </SheetHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 p-6 text-sm">
              <dt className="flex items-center gap-1.5 text-muted-foreground"><CalendarDays className="size-4" strokeWidth={1.75} aria-hidden />发生</dt>
              <dd className="num text-right">{row.business_date} {timeHM(row.occurred_at)} · 北京时间</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Tag className="size-4" strokeWidth={1.75} aria-hidden />分类</dt>
              <dd className={cn("text-right", row.category_id == null && "text-warning")}>{row.category_name}</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Wallet className="size-4" strokeWidth={1.75} aria-hidden />账户</dt>
              <dd className="text-right">{row.account_name || "—"}</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Layers className="size-4" strokeWidth={1.75} aria-hidden />来源引用</dt>
              <dd className="num text-right">{row.source_ref_count} 条 · 第 {row.revision} 版</dd>
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Fingerprint className="size-4" strokeWidth={1.75} aria-hidden />账目编号</dt>
              <dd className="truncate text-right font-mono text-xs leading-5" title={row.entry_id}>{row.entry_id}</dd>
            </dl>
            <p className="mt-auto border-t px-6 py-4 text-xs text-muted-foreground">
              只读：确认、改分类、标不计入需要后端的 expected_revision 与审计记录，接上之后在这里操作。
            </p>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/**
 * 流水表（TanStack Table v8）：排序、搜索、状态筛选、列显隐、按分类分组（组内小计）、行选中看详情。
 * 待确认与不计入照列，但金额灰显 / 划线，不进合计。键盘：↑↓ 在行间移动，Enter 打开详情，Esc 关闭。
 */
export function EntriesTable({ rows, pageSize = 12 }: { rows: EntryRow[]; pageSize?: number }) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "business_date", desc: true }]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [status, setStatus] = useState("all");
  const [grouping, setGrouping] = useState<GroupingState>([]);
  const [visibility, setVisibility] = useState<VisibilityState>({ account_name: false });
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const data = useMemo(() => (status === "all" ? rows : rows.filter((r) => r.status === status)), [rows, status]);
  const counts = useMemo(() => rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {}), [rows]);
  const columns = useMemo<ColumnDef<EntryRow>[]>(
    () => [
      { accessorKey: "business_date", header: "日期", cell: (c) => <span className="num text-muted-foreground">{mmdd(c.row.original.business_date)} {timeHM(c.row.original.occurred_at)}</span>, aggregatedCell: () => null },
      {
        accessorKey: "merchant_name",
        header: "商户",
        cell: (c) => (
          <span className="flex min-w-0 items-center gap-2.5">
            <BrandIcon merchant={c.row.original.merchant_name} categoryId={c.row.original.category_id} size="sm" />
            <span className="truncate font-medium">{c.row.original.merchant_name ?? "未知商户"}</span>
          </span>
        ),
        aggregatedCell: () => null,
      },
      { accessorKey: "category_name", header: "分类", cell: (c) => <span className={c.getValue<string>() === "未归类" ? "text-warning" : "text-muted-foreground"}>{c.getValue<string>()}</span> },
      { accessorKey: "account_name", header: "账户", cell: (c) => <span className="text-muted-foreground">{c.getValue<string>()}</span>, aggregatedCell: () => null },
      {
        accessorKey: "status",
        header: "状态",
        cell: (c) => <StatusBadge status={c.row.original.status as EntryStatus} reason={c.row.original.pending_reason} />,
        aggregatedCell: () => null,
      },
      {
        accessorKey: "amount_minor",
        header: "金额",
        meta: { align: "right" },
        aggregationFn: (_id, leafRows) => leafRows.reduce((s, r) => s + (r.original.status === "confirmed" ? r.original.amount_minor : 0), 0),
        aggregatedCell: (c) => <span className="num block text-right font-medium">小计 {money(c.getValue<number>())}</span>,
        cell: (c) => {
          const r = c.row.original;
          return <MoneyCell className="block" minor={r.amount_minor} currency={r.currency} direction={r.direction as "expense"} muted={r.status === "pending"} struck={r.status === "excluded"} />;
        },
      },
    ],
    [],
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
      const hay = `${r.merchant_name ?? "未知商户"} ${r.category_name} ${r.account_name} ${(r.amount_minor / 100).toFixed(2)}`.toLowerCase();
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
  // 分组或点了「显示全部」才全量渲染；否则只画前 pageSize 行，并在表尾写明截断了多少
  const visible = grouping.length || showAll ? all : all.slice(0, pageSize);
  const detail = selected ? (rows.find((r) => r.entry_id === selected) ?? null) : null;
  const active = Math.min(cursor, Math.max(0, visible.length - 1));

  // 行间漫游焦点（roving tabindex）：整张表只占一个 Tab 位，↑↓ / Home / End 在行间移动
  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(visible.length - 1, i));
    setCursor(next);
    bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-row]")[next]?.focus();
  };
  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, open: () => void) => {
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
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          <Input value={globalFilter} onChange={(e) => setGlobalFilter(e.target.value)} placeholder="搜商户、分类或金额（如 21.5）" className="h-8 pl-8" aria-label="搜索流水" />
        </div>
        <ToggleGroup type="single" size="sm" variant="outline" value={status} onValueChange={(v) => v && setStatus(v)} aria-label="按状态筛选">
          <ToggleGroupItem value="all" aria-label={`全部 ${rows.length} 笔`}><List className="size-4" strokeWidth={1.75} aria-hidden />全部</ToggleGroupItem>
          <ToggleGroupItem value="confirmed" aria-label={`已确认 ${counts.confirmed ?? 0} 笔`}><CircleCheck className="size-4" strokeWidth={1.75} aria-hidden />已确认</ToggleGroupItem>
          <ToggleGroupItem value="pending" aria-label={`待确认 ${counts.pending ?? 0} 笔`}><ClockAlert className="size-4" strokeWidth={1.75} aria-hidden />待确认{counts.pending ? <span className="num text-xs text-warning">{counts.pending}</span> : null}</ToggleGroupItem>
          <ToggleGroupItem value="excluded" aria-label={`不计入 ${counts.excluded ?? 0} 笔`}><Ban className="size-4" strokeWidth={1.75} aria-hidden />不计入</ToggleGroupItem>
        </ToggleGroup>
        <Button size="sm" variant={grouping.length ? "secondary" : "outline"} onClick={() => setGrouping((g) => (g.length ? [] : ["category_name"]))} aria-pressed={grouping.length > 0}>
          <Layers className="size-4" strokeWidth={1.75} aria-hidden />
          按分类分组
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" aria-label="选择显示的列">
              <Columns3 className="size-4" strokeWidth={1.75} aria-hidden />列
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>显示的列</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {table.getAllLeafColumns().map((col) => (
              <DropdownMenuCheckboxItem key={col.id} checked={col.getIsVisible()} disabled={col.id === "merchant_name" || col.id === "amount_minor"} onCheckedChange={(v) => col.toggleVisibility(!!v)}>
                {COLUMN_LABEL[col.id] ?? col.id}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {visible.length === 0 ? (
        <EmptyState variant="no_data" icon={Search} layout="compact" title="没有匹配的流水" description="换个关键词或状态筛选；补录只会生成待确认，不会直接进合计。" />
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
                    <TableHead key={h.id} className={cn("h-9 text-xs text-muted-foreground", right && "text-right")} aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}>
                      {h.isPlaceholder ? null : h.column.getCanSort() ? (
                        <button type="button" className={cn("inline-flex items-center gap-1 rounded-sm hover:text-foreground", right && "flex-row-reverse")} onClick={h.column.getToggleSortingHandler()}>
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          <SortIcon className={cn("size-3", !sorted && "opacity-50")} strokeWidth={1.75} aria-hidden />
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
                openerRef.current = bodyRef.current?.querySelectorAll<HTMLElement>("tr[data-row]")[i] ?? null;
                setSelected(row.original.entry_id);
              };
              return (
                <TableRow
                  key={row.id}
                  data-row
                  tabIndex={i === active ? 0 : -1}
                  onFocus={() => setCursor(i)}
                  onClick={open}
                  onKeyDown={(e) => onRowKey(e, i, open)}
                  aria-selected={!grouped && selected === row.original.entry_id}
                  data-state={!grouped && selected === row.original.entry_id ? "selected" : undefined}
                  className="h-11 cursor-pointer"
                >
                  {row.getVisibleCells().map((cell) => {
                    const right = (cell.column.columnDef.meta as { align?: string } | undefined)?.align === "right";
                    return (
                      <TableCell key={cell.id} className={cn("py-1.5", right && "text-right")}>
                        {cell.getIsGrouped() ? (
                          <span className="inline-flex items-center gap-1 font-medium">
                            {row.getIsExpanded() ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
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
          <span className="num inline-flex items-center gap-1.5"><Hash className="size-3.5" strokeWidth={1.75} aria-hidden />显示 {visible.length} / 共 {all.length} 笔（按当前排序与筛选）</span>
          <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
            <ChevronsDown className="size-4" strokeWidth={1.75} aria-hidden />
            显示全部
          </Button>
        </div>
      )}
      <EntryDetail row={detail} onClose={() => setSelected(null)} onClosed={() => openerRef.current?.focus()} />
    </div>
  );
}
