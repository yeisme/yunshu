import { useMemo, useState } from "react";
import {
  flexRender, getCoreRowModel, getExpandedRowModel, getFilteredRowModel, getGroupedRowModel, getSortedRowModel, useReactTable,
  type ColumnDef, type GroupingState, type SortingState, type VisibilityState,
} from "@tanstack/react-table";
import { ArrowDownUp, ChevronDown, ChevronRight, Columns3, Layers, Search } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BrandIcon } from "./BrandIcon";
import { MoneyCell } from "./MoneyCell";
import { StatusBadge, type EntryStatus } from "./StatusBadge";
import { EmptyState } from "./EmptyState";
import type { EntryRow } from "@/lib/api";
import { money, mmdd, timeHM } from "@/lib/format";

const COLUMN_LABEL: Record<string, string> = { business_date: "日期", merchant_name: "商户", category_name: "分类", account_name: "账户", status: "状态", amount_minor: "金额" };

/** 流水表（TanStack Table v8）：排序、搜索、状态筛选、列显隐、按分类分组（组内小计）。待确认与不计入照列，但金额灰显，不进合计。 */
export function EntriesTable({ rows, pageSize = 12 }: { rows: EntryRow[]; pageSize?: number }) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "business_date", desc: true }]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [status, setStatus] = useState("all");
  const [grouping, setGrouping] = useState<GroupingState>([]);
  const [visibility, setVisibility] = useState<VisibilityState>({ account_name: false });
  const [showAll, setShowAll] = useState(false);
  const data = useMemo(() => (status === "all" ? rows : rows.filter((r) => r.status === status)), [rows, status]);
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
        header: () => <span className="block text-right">金额</span>,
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
  // 未启用 React Compiler；TanStack Table v8 的实例本来就不做记忆化，这条提示不适用。
  // eslint-disable-next-line react-hooks/incompatible-library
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
  // 分组或点了「显示全部」才全量渲染；否则只画前 pageSize 行，并在表尾明说截断了多少
  const visible = grouping.length || showAll ? all : all.slice(0, pageSize);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} />
          <Input value={globalFilter} onChange={(e) => setGlobalFilter(e.target.value)} placeholder="搜商户、分类或金额（如 21.5）" className="h-8 pl-8" aria-label="搜索流水" />
        </div>
        <ToggleGroup type="single" size="sm" variant="outline" value={status} onValueChange={(v) => v && setStatus(v)} aria-label="按状态筛选">
          <ToggleGroupItem value="all">全部</ToggleGroupItem>
          <ToggleGroupItem value="confirmed">已确认</ToggleGroupItem>
          <ToggleGroupItem value="pending">待确认</ToggleGroupItem>
          <ToggleGroupItem value="excluded">不计入</ToggleGroupItem>
        </ToggleGroup>
        <Button size="sm" variant={grouping.length ? "secondary" : "outline"} onClick={() => setGrouping((g) => (g.length ? [] : ["category_name"]))} aria-pressed={grouping.length > 0}>
          <Layers className="size-4" strokeWidth={1.5} />
          按分类分组
        </Button>
        <DropdownMenu>
          {/* React 18 下 shadcn 组件是不转发 ref 的函数组件，asChild 会丢锚点；直接把按钮样式给 Trigger 本身 */}
          <DropdownMenuTrigger className={buttonVariants({ size: "sm", variant: "outline" })} aria-label="选择显示的列">
            <Columns3 className="size-4" strokeWidth={1.5} />列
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
        <EmptyState variant="empty_period" compact title="这笔还没进账" description="换个关键词，或者去账本补录一笔（补录只会生成待确认）。" />
      ) : (
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((hg) => (
              <TableRow key={hg.id}>
                {hg.headers.map((h) => (
                  <TableHead key={h.id} className="h-9 text-xs">
                    {h.isPlaceholder ? null : h.column.getCanSort() ? (
                      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={h.column.getToggleSortingHandler()}>
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        <ArrowDownUp className="size-3 opacity-50" strokeWidth={1.5} />
                      </button>
                    ) : (
                      flexRender(h.column.columnDef.header, h.getContext())
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {visible.map((row) => (
              <TableRow key={row.id} className="h-11" data-state={row.original?.status === "pending" ? "pending" : undefined}>
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id} className="py-1.5">
                    {cell.getIsGrouped() ? (
                      <button type="button" onClick={row.getToggleExpandedHandler()} className="inline-flex items-center gap-1 font-medium">
                        {row.getIsExpanded() ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                        {String(cell.getValue())}
                        <span className="text-xs text-muted-foreground">（{row.subRows.length} 笔）</span>
                      </button>
                    ) : cell.getIsAggregated() ? (
                      flexRender(cell.column.columnDef.aggregatedCell ?? cell.column.columnDef.cell, cell.getContext())
                    ) : cell.getIsPlaceholder() ? null : (
                      flexRender(cell.column.columnDef.cell, cell.getContext())
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {all.length > visible.length && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="num">显示 {visible.length} / 共 {all.length} 笔（按当前排序与筛选）</span>
          <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>显示全部</Button>
        </div>
      )}
    </div>
  );
}
