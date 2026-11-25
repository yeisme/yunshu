import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  ChevronDown,
  Ellipsis,
  EyeOff,
  GitMerge,
  History,
  Layers,
  Lock,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
} from "lucide-react";
import type { EntryRow } from "@/mygo";
import {
  CATEGORY_GROUP_LABEL,
  CATEGORY_KIND_LABEL,
  CATEGORY_QUICK_PRESETS,
  generateCategoryIdempotencyKey,
  resolveCategoryIcon,
  restoreCategory,
  swapCategoryOrder,
  type CategoryAuditLogItem,
  type CategoryGroupTag,
  type CategoryKind,
  type CategoryQuickPreset,
  type CategoryWriteReceipt,
  type ManagedCategory,
} from "@/lib/categories";
import { parseEntryApiError } from "@/components/yunshu/entry/entry-service";
import { mmdd, money, moneyCompact, percent, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Section } from "@/components/yunshu/Section";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { EmptyState } from "@/components/yunshu/EmptyState";

export interface CategoryManagementPanelProps {
  categories: ManagedCategory[];
  auditLog: CategoryAuditLogItem[];
  allRows: EntryRow[];
  asOfMonth: string;
  dataset?: string;
  onCreateClick: () => void;
  onCreateFromPreset: (preset: CategoryQuickPreset) => void;
  onEditClick: (cat: ManagedCategory) => void;
  onMergeClick: (cat: ManagedCategory) => void;
  onArchiveClick: (cat: ManagedCategory) => void;
  onAnalyzeClick: (categoryId: string) => void;
  onCreateEntryForCategory: (categoryId: string) => void;
  onActionSuccess: (receipt: CategoryWriteReceipt | null, message: string) => void;
  onActionError: (message: string) => void;
}

/**
 * 行操作菜单里的「合并 / 记一笔 / 归档·恢复」三组动作：桌面表格与手机列表共用同一份，
 * 文案、test id 与禁用规则只此一处（手机端在它前面再加 编辑 / 上移 / 下移）。
 * 窄屏菜单项加高到 ≥ 44px，方便拇指点按。
 */
function CategoryRowMenuItems({
  cat,
  canMerge,
  onMerge,
  onCreateEntry,
  onArchive,
  onRestore,
}: {
  cat: ManagedCategory;
  canMerge: boolean;
  onMerge: () => void;
  onCreateEntry: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  return (
    <>
      <DropdownMenuItem
        disabled={!canMerge}
        data-testid={`cat-menu-merge-${cat.category_id}`}
        onSelect={onMerge}
        className="flex items-start gap-2.5 py-2 max-md:py-3"
      >
        <GitMerge className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="flex min-w-0 flex-col">
          <span className="text-xs font-medium text-foreground">合并并迁移账目…</span>
          <span className="text-[11px] text-muted-foreground">将全部流水并入同类并逐笔留审计</span>
        </span>
      </DropdownMenuItem>

      {cat.status === "active" && (
        <DropdownMenuItem
          data-testid={`cat-menu-entry-${cat.category_id}`}
          onSelect={onCreateEntry}
          className="flex items-start gap-2.5 py-2 max-md:py-3"
        >
          <Plus className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="text-xs font-medium text-foreground">记一笔该分类</span>
            <span className="text-[11px] text-muted-foreground">预填「{cat.name}」快速记账</span>
          </span>
        </DropdownMenuItem>
      )}

      <DropdownMenuSeparator />

      {cat.is_system ? (
        <DropdownMenuItem disabled className="flex items-start gap-2.5 py-2 max-md:py-3">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="text-xs font-medium">系统内置 · 不可归档</span>
            <span className="text-[11px] text-muted-foreground">内置分类受保护，可改名、调序或合并</span>
          </span>
        </DropdownMenuItem>
      ) : cat.status === "active" ? (
        <DropdownMenuItem
          data-testid={`cat-menu-archive-${cat.category_id}`}
          onSelect={onArchive}
          className="flex items-start gap-2.5 py-2 max-md:py-3"
        >
          <EyeOff className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="text-xs font-medium text-warning">停用并归档…</span>
            <span className="text-[11px] text-muted-foreground">新记账不再显示，历史账目完整保留</span>
          </span>
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          data-testid={`cat-menu-restore-${cat.category_id}`}
          onSelect={onRestore}
          className="flex items-start gap-2.5 py-2 max-md:py-3"
        >
          <RotateCcw className="mt-0.5 size-3.5 shrink-0 text-positive" aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="text-xs font-medium text-positive">重新启用分类</span>
            <span className="text-[11px] text-muted-foreground">恢复出现在记账表单与筛选列表</span>
          </span>
        </DropdownMenuItem>
      )}
    </>
  );
}

interface CategoryRowState {
  Icon: ReturnType<typeof resolveCategoryIcon>;
  stats?: { confirmedCount: number; confirmedMinor: number; monthMinor: number };
  canMoveUp: boolean;
  canMoveDown: boolean;
  canMerge: boolean;
  rowBusy: boolean;
  monthMinor: number;
  budgetMinor: number | null;
  budgetRatio: number | null;
  budgetOver: boolean;
  budgetNear: boolean;
}

/**
 * 窄屏分类行（替代桌面 8 列表格）：行本体 = 一个 ≥ 56px 的整行按钮（点按进深度分析），
 * 右侧「⋯」是并列的兄弟按钮（编辑 / 调序 / 合并 / 记一笔 / 归档 全在菜单里），两者不嵌套。
 * 状态胶囊与徽章一律 nowrap，金额 / 笔数靠右不折行。
 */
function CategoryMobileRow({
  cat,
  state,
  manualSortEnabled,
  onAnalyze,
  onEdit,
  onMove,
  onMerge,
  onCreateEntry,
  onArchive,
  onRestore,
}: {
  cat: ManagedCategory;
  state: CategoryRowState;
  manualSortEnabled: boolean;
  onAnalyze: () => void;
  onEdit: () => void;
  onMove: (delta: -1 | 1) => void;
  onMerge: () => void;
  onCreateEntry: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const { Icon, stats, canMoveUp, canMoveDown, canMerge, rowBusy, monthMinor, budgetMinor, budgetRatio, budgetOver, budgetNear } =
    state;
  const sortHint = manualSortEnabled ? null : "切回「默认顺序」后可调序";
  return (
    <li
      data-testid={`cat-card-${cat.category_id}`}
      className={cn("flex items-center gap-1", cat.status === "archived" && "opacity-65")}
    >
      <button
        type="button"
        onClick={onAnalyze}
        aria-label={`查看分类 ${cat.name} 的图表分析`}
        className="-mx-1 flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-2.5 text-left transition-colors active:bg-muted/60"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/40 text-foreground">
          <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{cat.name}</span>
            {cat.is_system ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border bg-muted/50 px-1.5 text-[11px] whitespace-nowrap text-muted-foreground">
                <Lock className="size-2.5" aria-hidden="true" />
                系统
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center rounded border border-info/30 bg-info-bg px-1.5 text-[11px] whitespace-nowrap text-info-text">
                自定义
              </span>
            )}
          </span>
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
            <span className="whitespace-nowrap">{CATEGORY_KIND_LABEL[cat.kind]}</span>
            {cat.status === "active" ? (
              <span className="inline-flex shrink-0 items-center rounded-full border border-positive/30 bg-positive-bg px-2 py-0.5 font-medium whitespace-nowrap text-positive">
                启用中
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-muted px-2 py-0.5 font-medium whitespace-nowrap text-muted-foreground">
                已归档
              </span>
            )}
            {budgetMinor != null && (
              <span
                className={cn(
                  "num whitespace-nowrap",
                  budgetOver ? "font-medium text-negative" : budgetNear ? "font-medium text-warning" : "",
                )}
              >
                限 {moneyCompact(budgetMinor)} · {percent(budgetRatio, 0)}
              </span>
            )}
          </span>
        </span>
        <span className="num flex shrink-0 flex-col items-end gap-1 text-right">
          <span className="text-sm font-medium whitespace-nowrap text-foreground">
            {monthMinor > 0 ? money(monthMinor) : "—"}
          </span>
          <span className="text-[11px] whitespace-nowrap text-muted-foreground">
            {stats ? `${stats.confirmedCount} 笔` : "0 笔"}
          </span>
        </span>
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            disabled={rowBusy}
            data-testid={`cat-more-${cat.category_id}`}
            aria-label={`分类 ${cat.name} 更多操作`}
            className="-mr-2 size-11 shrink-0 text-muted-foreground"
          >
            <Ellipsis className="size-5" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem
            data-testid={`cat-edit-${cat.category_id}`}
            onSelect={onEdit}
            className="flex items-start gap-2.5 py-3"
          >
            <PenLine className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex min-w-0 flex-col">
              <span className="text-xs font-medium text-foreground">编辑分类</span>
              <span className="text-[11px] text-muted-foreground">名称、图标、分组与月度参考上限</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canMoveUp}
            data-testid={`cat-move-up-${cat.category_id}`}
            onSelect={() => onMove(-1)}
            className="flex items-start gap-2.5 py-3"
          >
            <ArrowUp className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex min-w-0 flex-col">
              <span className="text-xs font-medium text-foreground">上移一位</span>
              {sortHint && <span className="text-[11px] text-muted-foreground">{sortHint}</span>}
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canMoveDown}
            data-testid={`cat-move-down-${cat.category_id}`}
            onSelect={() => onMove(1)}
            className="flex items-start gap-2.5 py-3"
          >
            <ArrowDown className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex min-w-0 flex-col">
              <span className="text-xs font-medium text-foreground">下移一位</span>
              {sortHint && <span className="text-[11px] text-muted-foreground">{sortHint}</span>}
            </span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <CategoryRowMenuItems
            cat={cat}
            canMerge={canMerge}
            onMerge={onMerge}
            onCreateEntry={onCreateEntry}
            onArchive={onArchive}
            onRestore={onRestore}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

const ACTION_LABEL: Record<CategoryAuditLogItem["action"], string> = {
  "category.create": "新建",
  "category.update": "修改",
  "category.archive": "停用归档",
  "category.restore": "重新启用",
  "category.merge": "合并迁移",
  "category.reorder": "调整排序",
};

type SortCol = "order" | "count" | "month" | "total";
type SortDir = "asc" | "desc";
type AuditFilter = "all" | "edit" | "reorder" | "lifecycle";

/** 手机端用一个「排序」下拉代替表头排序按钮：值 = `列:方向`，与桌面 toggleSort 的状态完全同源。 */
const SORT_OPTIONS: readonly { value: `${SortCol}:${SortDir}`; label: string }[] = [
  { value: "order:asc", label: "默认顺序" },
  { value: "order:desc", label: "默认顺序（倒序）" },
  { value: "count:desc", label: "历史笔数 多 → 少" },
  { value: "count:asc", label: "历史笔数 少 → 多" },
  { value: "month:desc", label: "本月已确认 高 → 低" },
  { value: "month:asc", label: "本月已确认 低 → 高" },
  { value: "total:desc", label: "累计已确认 高 → 低" },
  { value: "total:asc", label: "累计已确认 低 → 高" },
];

/**
 * 分类体系管理工作台：
 * - 顶部 3 格发丝线健康摘要 + 常用分类快捷模板（一键预填新建弹窗）
 * - 左侧「排序」列承载紧邻 #序号 的 ↑↓ 微调按钮（带 Tooltip）；右侧「操作」列全部使用带清晰中文文案的固定三槽按钮（分析 / 编辑 / 更多 ▾），
 *   彻底消除纯图标操作含义不直观与系统/自定义行不对齐的问题
 * - 「停用并归档」采用 EyeOff 图标 + 一行后果说明并经二次确认弹窗写入审计链，绝不物理删除
 */
export function CategoryManagementPanel({
  categories,
  auditLog,
  allRows,
  asOfMonth,
  dataset,
  onCreateClick,
  onCreateFromPreset,
  onEditClick,
  onMergeClick,
  onArchiveClick,
  onAnalyzeClick,
  onCreateEntryForCategory,
  onActionSuccess,
  onActionError,
}: CategoryManagementPanelProps) {
  const [kindFilter, setKindFilter] = useState<"all" | CategoryKind>("all");
  const [groupFilter, setGroupFilter] = useState<"all" | CategoryGroupTag>("all");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(true);
  const [sortCol, setSortCol] = useState<SortCol>("order");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [auditExpanded, setAuditExpanded] = useState(false);
  const [auditFilter, setAuditFilter] = useState<AuditFilter>("all");
  // 窄屏（< md）把分类明细表换成触控列表：只渲染一套结构，避免隐藏的重复表格
  const isMobile = useIsMobile();

  // 实时汇总每个分类的历史与本月已确认金额及笔数（纯整数分）
  const statsByCatId = useMemo(() => {
    const map = new Map<
      string,
      { totalCount: number; confirmedCount: number; confirmedMinor: number; monthMinor: number }
    >();
    for (const r of allRows) {
      if (r.status === "voided" || !r.category_id) continue;
      const cur = map.get(r.category_id) ?? {
        totalCount: 0,
        confirmedCount: 0,
        confirmedMinor: 0,
        monthMinor: 0,
      };
      cur.totalCount += 1;
      if (r.status === "confirmed") {
        cur.confirmedCount += 1;
        const amt = Math.trunc(r.amount_minor);
        cur.confirmedMinor += amt;
        if (r.business_date.slice(0, 7) === asOfMonth) {
          cur.monthMinor += amt;
        }
      }
      map.set(r.category_id, cur);
    }
    return map;
  }, [allRows, asOfMonth]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = categories.filter((c) => {
      if (!showArchived && c.status === "archived") return false;
      if (kindFilter !== "all" && c.kind !== kindFilter) return false;
      if (groupFilter !== "all" && c.group_tag !== groupFilter) return false;
      if (
        q &&
        !`${c.name} ${c.category_id} ${CATEGORY_KIND_LABEL[c.kind]} ${c.note ?? ""}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });

    if (sortCol === "order" && sortDir === "asc") return list;

    const factor = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      const sa = statsByCatId.get(a.category_id);
      const sb = statsByCatId.get(b.category_id);
      if (sortCol === "order") return (a.sort_order - b.sort_order) * factor;
      if (sortCol === "count") return ((sa?.confirmedCount ?? 0) - (sb?.confirmedCount ?? 0)) * factor;
      if (sortCol === "month") return ((sa?.monthMinor ?? 0) - (sb?.monthMinor ?? 0)) * factor;
      return ((sa?.confirmedMinor ?? 0) - (sb?.confirmedMinor ?? 0)) * factor;
    });
  }, [categories, showArchived, kindFilter, groupFilter, query, sortCol, sortDir, statsByCatId]);

  const activeCount = categories.filter((c) => c.status === "active").length;
  const customCount = categories.filter((c) => !c.is_system).length;
  const archivedCount = categories.filter((c) => c.status === "archived").length;
  const incomeActiveCount = categories.filter((c) => c.status === "active" && c.kind === "income").length;
  const uncatIncomeCount = useMemo(
    () => allRows.filter((r) => r.status !== "voided" && r.status !== "excluded" && r.direction === "income" && !r.category_id).length,
    [allRows],
  );

  const budgetedCategories = useMemo(
    () => categories.filter((c) => c.status === "active" && c.monthly_budget_minor != null && c.monthly_budget_minor > 0),
    [categories],
  );
  const overBudgetCount = useMemo(
    () =>
      budgetedCategories.filter((c) => {
        const m = statsByCatId.get(c.category_id)?.monthMinor ?? 0;
        return c.monthly_budget_minor != null && m > c.monthly_budget_minor;
      }).length,
    [budgetedCategories, statsByCatId],
  );

  // 未创建的常用快捷分类模板
  const availablePresets = useMemo(() => {
    const existingNames = new Set(categories.map((c) => c.name.trim().toLowerCase()));
    return CATEGORY_QUICK_PRESETS.filter((p) => !existingNames.has(p.name.trim().toLowerCase()));
  }, [categories]);

  const filteredAudit = useMemo(() => {
    if (auditFilter === "all") return auditLog;
    if (auditFilter === "edit") return auditLog.filter((a) => a.action === "category.create" || a.action === "category.update");
    if (auditFilter === "reorder") return auditLog.filter((a) => a.action === "category.reorder");
    return auditLog.filter(
      (a) => a.action === "category.archive" || a.action === "category.restore" || a.action === "category.merge",
    );
  }, [auditLog, auditFilter]);

  const toggleSort = (col: SortCol) => {
    if (sortCol === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortDir(col === "order" ? "asc" : "desc");
    }
  };

  const handleRestore = async (cat: ManagedCategory) => {
    if (busyId) return;
    setBusyId(cat.category_id);
    try {
      const res = await restoreCategory(
        cat.category_id,
        {
          idempotency_key: generateCategoryIdempotencyKey("restore"),
          expected_revision: cat.revision,
          reason: "分类管理面板重新启用",
        },
        { dataset },
      );
      onActionSuccess(res, `已重新启用分类「${cat.name}」（审计 ${res.audit_id}）`);
    } catch (err) {
      onActionError(parseEntryApiError(err).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleMove = async (cat: ManagedCategory, delta: -1 | 1) => {
    if (busyId) return;
    const sameKind = categories.filter((c) => c.kind === cat.kind);
    const idx = sameKind.findIndex((c) => c.category_id === cat.category_id);
    const peer = sameKind[idx + delta];
    if (!peer) return;
    setBusyId(cat.category_id);
    try {
      const receipts = await swapCategoryOrder(cat.category_id, peer.category_id, { dataset });
      onActionSuccess(
        receipts[0] ?? null,
        `已调整「${cat.name}」与「${peer.name}」显示顺序（同步更新图表与记账分类网格）`,
      );
    } catch (err) {
      onActionError(parseEntryApiError(err).message);
    } finally {
      setBusyId(null);
    }
  };

  const manualSortEnabled = sortCol === "order" && sortDir === "asc";

  /** 单行分类的派生状态：桌面表格行与手机列表行共用，两套结构不会各判各的 */
  const rowState = (cat: ManagedCategory): CategoryRowState => {
    const stats = statsByCatId.get(cat.category_id);
    const sameKind = categories.filter((c) => c.kind === cat.kind);
    const kindIdx = sameKind.findIndex((c) => c.category_id === cat.category_id);
    const monthMinor = stats?.monthMinor ?? 0;
    const budgetMinor = cat.monthly_budget_minor ?? null;
    const budgetRatio = budgetMinor != null && budgetMinor > 0 ? monthMinor / budgetMinor : null;
    return {
      Icon: resolveCategoryIcon(cat.category_id, cat.icon_key),
      stats,
      canMoveUp: manualSortEnabled && kindIdx > 0,
      canMoveDown: manualSortEnabled && kindIdx >= 0 && kindIdx < sameKind.length - 1,
      canMerge:
        categories.filter(
          (c) => c.category_id !== cat.category_id && c.kind === cat.kind && c.status === "active",
        ).length > 0,
      rowBusy: busyId === cat.category_id,
      monthMinor,
      budgetMinor,
      budgetRatio,
      budgetOver: budgetRatio != null && budgetRatio > 1,
      budgetNear: budgetRatio != null && budgetRatio >= 0.85 && budgetRatio <= 1,
    };
  };

  return (
    <div className="flex flex-col gap-4" data-testid="category-management-panel">
      {/* 1. 顶部 3 格发丝线体系健康摘要条（零卡片墙） */}
      <KpiStrip columns={3} data-testid="cat-mgr-summary-strip">
        <KpiCell
          className="border-b sm:border-r xl:border-b-0"
          label="分类体系规模"
          icon={<Tags className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          compactValue
          value={`${activeCount} 启用`}
          conclusion={`系统内置 10 类 · 自定义 ${customCount} 类 · 已归档 ${archivedCount} 类`}
          footnote="全生命周期写入不可变审计链，永不物理删除"
        />
        <KpiCell
          className="border-b xl:border-r xl:border-b-0"
          label="收支分类完整度"
          icon={<Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          compactValue
          value={incomeActiveCount > 0 ? "支出 + 收入已建" : "缺收入分类"}
          conclusion={
            incomeActiveCount > 0
              ? `已建 ${incomeActiveCount} 个收入分类，可完整区分薪资与副业`
              : uncatIncomeCount > 0
                ? `检测到 ${uncatIncomeCount} 笔收入账目尚未归类`
                : "目前仅启用支出分类"
          }
          footnote={
            incomeActiveCount === 0 && availablePresets[0] ? (
              <button
                type="button"
                onClick={() => onCreateFromPreset(availablePresets[0]!)}
                className="font-medium text-warning hover:underline"
              >
                一键预填新建「{availablePresets[0].name}」→
              </button>
            ) : (
              "支持按支出 / 收入 / 转账三方向独立维护"
            )
          }
        />
        <KpiCell
          label="月度参考上限覆盖"
          icon={<SlidersHorizontal className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          compactValue
          value={budgetedCategories.length > 0 ? `${budgetedCategories.length} / ${activeCount}` : "—"}
          unknown={budgetedCategories.length === 0}
          conclusion={
            budgetedCategories.length > 0
              ? overBudgetCount > 0
                ? `本月 ${overBudgetCount} 个分类超过参考上限`
                : `已设上限分类本月全部在预算区间内`
              : "尚未为任何分类配置月度上限"
          }
          footnote="点击任意分类「编辑」可设定月度参考上限（元）"
        />
      </KpiStrip>

      {/* 2. 分类目录主区块 */}
      <Section
        title="分类体系管理"
        icon={Tags}
        description={
          isMobile
            ? "点按分类查看分析；右侧「⋯」可编辑、调序、合并或归档。归档不会删除历史账目，随时可恢复"
            : "左侧 #序号旁可微调显示顺序，右侧操作列统一带明确中文标签；「停用并归档」不会删除历史账目且随时可恢复"
        }
        action={
          <Button
            type="button"
            size="sm"
            onClick={onCreateClick}
            data-testid="cat-mgr-create-btn"
            className="max-md:h-10"
          >
            <Plus className="size-4" aria-hidden="true" />
            新建分类
          </Button>
        }
        contentClassName="flex flex-col gap-4"
      >
        {/* 快捷模板条：仅展示尚未创建的常用分类，点击预填新建弹窗 */}
        {availablePresets.length > 0 &&
          (() => {
            const presetChips = availablePresets.slice(0, 5).map((preset) => {
              const PIcon = resolveCategoryIcon(null, preset.icon_key);
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`cat-preset-${preset.id}`}
                  onClick={() => onCreateFromPreset(preset)}
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs text-foreground transition-colors hover:border-primary/50 hover:bg-muted/50 max-md:min-h-9 max-md:shrink-0 max-md:px-2.5 max-md:whitespace-nowrap"
                >
                  <Plus className="size-3 text-muted-foreground" aria-hidden="true" />
                  <PIcon className="size-3 text-muted-foreground" aria-hidden="true" />
                  <span>{preset.name}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {CATEGORY_KIND_LABEL[preset.kind]}
                  </span>
                </button>
              );
            });
            // 窄屏：5 个模板芯片堆成竖列要吃掉 250px，改成一行可横滑的芯片带（筛选芯片类，符合设计过的横滑条场景）
            return isMobile ? (
              <div
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/20 py-2"
                data-testid="cat-quick-presets"
              >
                <span className="px-3 text-[11px] font-medium text-muted-foreground">快捷新增模板（左右滑动）</span>
                <div
                  data-mobile-scroll="cat-presets"
                  className="overflow-x-auto overscroll-x-contain px-3 [scrollbar-width:none]"
                >
                  <div className="flex w-max items-center gap-1.5">{presetChips}</div>
                </div>
              </div>
            ) : (
              <div
                className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/20 px-3 py-2"
                data-testid="cat-quick-presets"
              >
                <span className="text-[11px] font-medium text-muted-foreground">快捷新增模板：</span>
                {presetChips}
              </div>
            );
          })()}

        {/* 筛选与搜索工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-2 max-md:w-full">
            <div className="relative min-w-44 max-md:w-full">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索名称或范围说明"
                aria-label="搜索分类"
                className="h-8 pl-8 text-xs max-md:h-10"
              />
            </div>

            {/* 窄屏：两组筛选各占一整行，选项等分铺满（4 项 / 5 项在 360 宽内都放得下，无需横滑） */}
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={kindFilter}
              onValueChange={(v) => v && setKindFilter(v as "all" | CategoryKind)}
              aria-label="按交易方向筛选分类"
              className="max-md:w-full"
            >
              <ToggleGroupItem value="all" className="px-2.5 text-xs max-md:h-10 max-md:flex-1">
                全部
              </ToggleGroupItem>
              <ToggleGroupItem value="expense" className="px-2.5 text-xs max-md:h-10 max-md:flex-1">
                支出
              </ToggleGroupItem>
              <ToggleGroupItem value="income" className="px-2.5 text-xs max-md:h-10 max-md:flex-1">
                收入
              </ToggleGroupItem>
              <ToggleGroupItem value="transfer" className="px-2.5 text-xs max-md:h-10 max-md:flex-1">
                转账
              </ToggleGroupItem>
            </ToggleGroup>

            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={groupFilter}
              onValueChange={(v) => v && setGroupFilter(v as "all" | CategoryGroupTag)}
              aria-label="按属性分组筛选分类"
              className="max-md:w-full"
            >
              <ToggleGroupItem value="all" className="px-2 text-xs max-md:h-10 max-md:flex-[1.6] max-md:px-1">
                不限分组
              </ToggleGroupItem>
              <ToggleGroupItem value="fixed" className="px-2 text-xs max-md:h-10 max-md:flex-1 max-md:px-1">
                刚性
              </ToggleGroupItem>
              <ToggleGroupItem value="daily" className="px-2 text-xs max-md:h-10 max-md:flex-1 max-md:px-1">
                日常
              </ToggleGroupItem>
              <ToggleGroupItem value="flexible" className="px-2 text-xs max-md:h-10 max-md:flex-1 max-md:px-1">
                弹性
              </ToggleGroupItem>
              <ToggleGroupItem value="tools" className="px-2 text-xs max-md:h-10 max-md:flex-1 max-md:px-1">
                工具
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground max-md:min-h-10">
            <Switch
              checked={showArchived}
              onCheckedChange={setShowArchived}
              aria-label="显示已归档分类"
            />
            <span>含已归档</span>
          </label>

          {/* 窄屏专属：排序下拉（桌面靠表头排序按钮），与「含已归档」同一行 */}
          {isMobile && (
            <Select
              value={`${sortCol}:${sortDir}`}
              onValueChange={(v) => {
                const [col, dir] = v.split(":") as [SortCol, SortDir];
                setSortCol(col);
                setSortDir(dir);
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="分类排序方式"
                data-testid="cat-mgr-sort-select"
                className="h-10 min-w-0 flex-1 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SORT_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value} className="text-xs">
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* 分类明细表 */}
        {filtered.length === 0 ? (
          <EmptyState
            variant="no_data"
            layout="compact"
            title="还没有匹配分类 · 调整筛选或新建分类"
            description="你可以清除搜索与分组条件，或直接新建收入与细分支出分类。"
            actionLabel="新建分类"
            onAction={onCreateClick}
          />
        ) : isMobile ? (
          <div className="flex flex-col gap-1" data-testid="category-management-list">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
              <span className="num">共 {filtered.length} 个分类</span>
              <span>金额：本月已确认 · 笔数：历史累计</span>
            </div>
            <ul className="flex flex-col divide-y divide-border" aria-label="分类列表">
              {filtered.map((cat) => (
                <CategoryMobileRow
                  key={cat.category_id}
                  cat={cat}
                  state={rowState(cat)}
                  manualSortEnabled={manualSortEnabled}
                  onAnalyze={() => onAnalyzeClick(cat.category_id)}
                  onEdit={() => onEditClick(cat)}
                  onMove={(delta) => void handleMove(cat, delta)}
                  onMerge={() => onMergeClick(cat)}
                  onCreateEntry={() => onCreateEntryForCategory(cat.category_id)}
                  onArchive={() => onArchiveClick(cat)}
                  onRestore={() => void handleRestore(cat)}
                />
              ))}
            </ul>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm" data-testid="category-management-table">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th scope="col" className="w-24 py-2 pr-2 text-left font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort("order")}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
                    >
                      排序
                      <ArrowUpDown className="size-3" aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col" className="px-2 py-2 text-left font-medium">
                    分类与分组
                  </th>
                  <th scope="col" className="px-2 py-2 text-left font-medium">
                    方向与状态
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort("count")}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
                    >
                      历史笔数
                      <ArrowUpDown className="size-3" aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort("month")}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
                    >
                      本月已确认
                      <ArrowUpDown className="size-3" aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col" className="hidden px-2 py-2 text-right font-medium lg:table-cell">
                    月度上限
                  </th>
                  <th scope="col" className="hidden px-2 py-2 text-right font-medium xl:table-cell">
                    <button
                      type="button"
                      onClick={() => toggleSort("total")}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
                    >
                      累计已确认
                      <ArrowUpDown className="size-3" aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {filtered.map((cat) => {
                  const {
                    Icon,
                    stats,
                    canMoveUp,
                    canMoveDown,
                    canMerge,
                    rowBusy,
                    monthMinor,
                    budgetMinor,
                    budgetRatio,
                    budgetOver,
                    budgetNear,
                  } = rowState(cat);

                  return (
                    <tr
                      key={cat.category_id}
                      data-testid={`cat-row-${cat.category_id}`}
                      className={cn(
                        "transition-colors hover:bg-muted/35",
                        cat.status === "archived" && "opacity-65",
                      )}
                    >
                      {/* 列 1：左侧排序号 + 紧邻微调箭头（带 Tooltip，与行尾业务动作解耦） */}
                      <td className="py-2.5 pr-2">
                        <div className="flex items-center gap-1">
                          <span className="num w-7 shrink-0 text-xs text-muted-foreground">
                            #{cat.sort_order}
                          </span>
                          <div className="inline-flex items-center rounded-md border border-border/70 bg-background">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={!canMoveUp || rowBusy}
                                  aria-label={`上移分类 ${cat.name}`}
                                  onClick={() => void handleMove(cat, -1)}
                                  className="rounded-r-none"
                                >
                                  <ArrowUp className="size-3" aria-hidden="true" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                {manualSortEnabled ? "上移一位" : "切回默认 #排序后可调序"}
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={!canMoveDown || rowBusy}
                                  aria-label={`下移分类 ${cat.name}`}
                                  onClick={() => void handleMove(cat, 1)}
                                  className="rounded-l-none border-l border-border/70"
                                >
                                  <ArrowDown className="size-3" aria-hidden="true" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                {manualSortEnabled ? "下移一位" : "切回默认 #排序后可调序"}
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        </div>
                      </td>

                      {/* 列 2：可点击分类名称 + 系统/自定义与分组徽章 + 备注 */}
                      <td className="px-2 py-2.5">
                        <button
                          type="button"
                          onClick={() => onAnalyzeClick(cat.category_id)}
                          className="group flex min-h-9 max-w-64 items-center gap-2.5 rounded-md text-left"
                          aria-label={`查看分类 ${cat.name} 的图表分析`}
                        >
                          <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-muted/40 text-foreground">
                            <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-foreground group-hover:text-primary group-hover:underline">
                                {cat.name}
                              </span>
                              {cat.is_system ? (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border bg-muted/50 px-1.5 py-0 text-[11px] text-muted-foreground">
                                  <Lock className="size-2.5" aria-hidden="true" />
                                  系统
                                </span>
                              ) : (
                                <span className="inline-flex shrink-0 items-center rounded border border-info/30 bg-info-bg px-1.5 py-0 text-[11px] text-info-text">
                                  自定义
                                </span>
                              )}
                              {cat.group_tag && (
                                <span className="hidden shrink-0 rounded border border-border/70 bg-background px-1.5 py-0 text-[11px] text-muted-foreground sm:inline-flex">
                                  {CATEGORY_GROUP_LABEL[cat.group_tag]}
                                </span>
                              )}
                            </span>
                            <span className="num truncate text-[11px] text-muted-foreground">
                              第 {cat.revision} 版{cat.note ? ` · ${cat.note}` : ""}
                            </span>
                          </span>
                        </button>
                      </td>

                      {/* 列 3：方向与状态 */}
                      <td className="px-2 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            {CATEGORY_KIND_LABEL[cat.kind]}
                          </span>
                          {cat.status === "active" ? (
                            <span className="inline-flex items-center rounded-full border border-positive/30 bg-positive-bg px-2 py-0.5 text-[11px] font-medium text-positive">
                              启用中
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                              已归档
                            </span>
                          )}
                        </div>
                      </td>

                      {/* 列 4：历史笔数 */}
                      <td className="num px-2 py-2.5 text-right text-xs text-muted-foreground">
                        {stats ? `${stats.confirmedCount} 笔` : "0 笔"}
                      </td>

                      {/* 列 5：本月已确认 */}
                      <td className="num px-2 py-2.5 text-right text-sm font-medium text-foreground">
                        {monthMinor > 0 ? money(monthMinor) : "—"}
                      </td>

                      {/* 列 6：月度参考上限与进度 */}
                      <td className="hidden px-2 py-2.5 text-right lg:table-cell">
                        {budgetMinor != null ? (
                          <div className="ml-auto flex w-28 flex-col items-end gap-1">
                            <span
                              className={cn(
                                "num text-xs font-medium",
                                budgetOver
                                  ? "text-negative"
                                  : budgetNear
                                    ? "text-warning"
                                    : "text-foreground",
                              )}
                            >
                              {moneyCompact(budgetMinor)} · {percent(budgetRatio, 0)}
                            </span>
                            <span className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                              <span
                                className="block h-full rounded-full"
                                style={{
                                  width: `${Math.min(100, Math.max(4, Math.round((budgetRatio ?? 0) * 100)))}%`,
                                  backgroundColor: budgetOver
                                    ? "var(--state-negative)"
                                    : budgetNear
                                      ? "var(--state-warning)"
                                      : "var(--series-accent)",
                                }}
                              />
                            </span>
                          </div>
                        ) : (
                          <span className="num text-xs text-muted-foreground">—</span>
                        )}
                      </td>

                      {/* 列 7：累计已确认 */}
                      <td className="num hidden px-2 py-2.5 text-right text-sm text-muted-foreground xl:table-cell">
                        {stats && stats.confirmedMinor > 0 ? money(stats.confirmedMinor) : "—"}
                      </td>

                      {/* 列 8：统一对齐的带文字操作按钮（分析 / 编辑 / 更多 ▾），零神秘纯图标 */}
                      <td className="py-2.5 pl-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            data-testid={`cat-analyze-${cat.category_id}`}
                            aria-label={`查看分类 ${cat.name} 图表分析`}
                            onClick={() => onAnalyzeClick(cat.category_id)}
                          >
                            <BarChart3 className="size-3" aria-hidden="true" />
                            分析
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={rowBusy}
                            data-testid={`cat-edit-${cat.category_id}`}
                            aria-label={`编辑分类 ${cat.name}`}
                            onClick={() => onEditClick(cat)}
                          >
                            <PenLine className="size-3" aria-hidden="true" />
                            编辑
                          </Button>

                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={rowBusy}
                                data-testid={`cat-more-${cat.category_id}`}
                                aria-label={`分类 ${cat.name} 更多操作`}
                              >
                                更多
                                <ChevronDown className="size-3" aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-64">
                              <CategoryRowMenuItems
                                cat={cat}
                                canMerge={canMerge}
                                onMerge={() => onMergeClick(cat)}
                                onCreateEntry={() => onCreateEntryForCategory(cat.category_id)}
                                onArchive={() => onArchiveClick(cat)}
                                onRestore={() => void handleRestore(cat)}
                              />
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {/* 3. 可折叠分类变更审计轨迹（支持按动作类型筛选与查看哈希摘要） */}
      <div className="rounded-xl border border-border bg-card px-6 py-4 max-md:px-4" data-testid="category-audit-panel">
        <button
          type="button"
          aria-expanded={auditExpanded}
          onClick={() => setAuditExpanded((v) => !v)}
          className="flex min-h-9 w-full items-center justify-between gap-3 text-left max-md:min-h-11"
        >
          <span className="flex items-center gap-2 text-sm font-semibold text-foreground max-md:min-w-0 max-md:flex-1 max-md:flex-wrap max-md:gap-y-0">
            <ShieldCheck className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            分类变更审计轨迹
            <span className="num text-xs font-normal text-muted-foreground">
              · {auditLog.length > 0 ? `已记录 ${auditLog.length} 条哈希链审计` : "尚无本会话变更"}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground max-md:shrink-0 max-md:whitespace-nowrap">
            {auditExpanded ? "收起" : "展开"}
            <ChevronDown
              className={cn("size-3.5 transition-transform", auditExpanded && "rotate-180")}
              aria-hidden="true"
            />
          </span>
        </button>

        {auditExpanded && (
          <div className="mt-3 flex flex-col gap-3 border-t border-border pt-3">
            {auditLog.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ToggleGroup
                  type="single"
                  size="sm"
                  variant="outline"
                  value={auditFilter}
                  onValueChange={(v) => v && setAuditFilter(v as AuditFilter)}
                  aria-label="按操作类型筛选审计日志"
                >
                  <ToggleGroupItem value="all" className="px-2 text-xs">
                    全部 ({auditLog.length})
                  </ToggleGroupItem>
                  <ToggleGroupItem value="edit" className="px-2 text-xs">
                    新建与修改
                  </ToggleGroupItem>
                  <ToggleGroupItem value="reorder" className="px-2 text-xs">
                    排序
                  </ToggleGroupItem>
                  <ToggleGroupItem value="lifecycle" className="px-2 text-xs">
                    归档与合并
                  </ToggleGroupItem>
                </ToggleGroup>
                <span className="text-[11px] text-muted-foreground">
                  每条变更携带幂等键与 SHA-256 链式摘要
                </span>
              </div>
            )}

            {filteredAudit.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {auditLog.length === 0
                  ? "新建、改名、调整排序、停用归档或合并迁移分类时，所有变更都会携带幂等键与版本锁写入不可变审计链并列示在此。"
                  : "当前筛选下暂无对应类型的审计记录。"}
              </p>
            ) : (
              <ul className="divide-y divide-border/70">
                {filteredAudit.map((item) => (
                  <li key={item.audit_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <History className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                        {ACTION_LABEL[item.action]}
                      </span>
                      <span className="truncate text-foreground">{item.summary}</span>
                    </div>
                    <div className="num flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                      <span>v{item.revision}</span>
                      <span className="font-mono">{item.audit_id}</span>
                      <span className="hidden font-mono md:inline" title={item.event_hash}>
                        {item.event_hash.slice(0, 15)}…
                      </span>
                      <span>
                        {mmdd(item.occurred_at)} {timeHM(item.occurred_at)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
