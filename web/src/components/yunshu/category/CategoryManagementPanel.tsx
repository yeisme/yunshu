import { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChevronDown,
  GitMerge,
  History,
  Lock,
  PenLine,
  Plus,
  Search,
  ShieldCheck,
  Tags,
} from "lucide-react";
import type { EntryRow } from "@/mygo";
import {
  archiveCategory,
  CATEGORY_KIND_LABEL,
  generateCategoryIdempotencyKey,
  resolveCategoryIcon,
  restoreCategory,
  swapCategoryOrder,
  type CategoryAuditLogItem,
  type CategoryKind,
  type CategoryWriteReceipt,
  type ManagedCategory,
} from "@/lib/categories";
import { parseEntryApiError } from "@/components/yunshu/entry/entry-service";
import { mmdd, money, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Section } from "@/components/yunshu/Section";
import { EmptyState } from "@/components/yunshu/EmptyState";

export interface CategoryManagementPanelProps {
  categories: ManagedCategory[];
  auditLog: CategoryAuditLogItem[];
  allRows: EntryRow[];
  asOfMonth: string;
  dataset?: string;
  onCreateClick: () => void;
  onEditClick: (cat: ManagedCategory) => void;
  onMergeClick: (cat: ManagedCategory) => void;
  onAnalyzeClick: (categoryId: string) => void;
  onActionSuccess: (receipt: CategoryWriteReceipt | null, message: string) => void;
  onActionError: (message: string) => void;
}

const ACTION_LABEL: Record<CategoryAuditLogItem["action"], string> = {
  "category.create": "新建",
  "category.update": "修改",
  "category.archive": "归档",
  "category.restore": "恢复",
  "category.merge": "合并迁移",
  "category.reorder": "调整排序",
};

/**
 * 分类管理面板：
 * - 发丝线清单表格（零卡片墙），支持按方向筛选、搜索、显示已归档
 * - 支持新建、编辑（改名/图标/排序）、上移/下移排序、合并迁移、归档/恢复（永不物理删除）
 * - 底部提供可折叠的分类变更审计轨迹（展示 audit_id、revision 与操作摘要）
 */
export function CategoryManagementPanel({
  categories,
  auditLog,
  allRows,
  asOfMonth,
  dataset,
  onCreateClick,
  onEditClick,
  onMergeClick,
  onAnalyzeClick,
  onActionSuccess,
  onActionError,
}: CategoryManagementPanelProps) {
  const [kindFilter, setKindFilter] = useState<"all" | CategoryKind>("all");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [auditExpanded, setAuditExpanded] = useState(false);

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
    return categories.filter((c) => {
      if (!showArchived && c.status === "archived") return false;
      if (kindFilter !== "all" && c.kind !== kindFilter) return false;
      if (q && !`${c.name} ${c.category_id} ${CATEGORY_KIND_LABEL[c.kind]}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [categories, showArchived, kindFilter, query]);

  const activeCount = categories.filter((c) => c.status === "active").length;
  const customCount = categories.filter((c) => !c.is_system).length;
  const archivedCount = categories.filter((c) => c.status === "archived").length;

  const handleToggleArchive = async (cat: ManagedCategory) => {
    if (busyId) return;
    setBusyId(cat.category_id);
    try {
      if (cat.status === "active") {
        const res = await archiveCategory(
          cat.category_id,
          {
            idempotency_key: generateCategoryIdempotencyKey("archive"),
            expected_revision: cat.revision,
            reason: "分类管理面板归档",
          },
          { dataset },
        );
        onActionSuccess(res, `已归档分类「${cat.name}」（历史账目保留原分类显示，不物理删除 · 审计 ${res.audit_id}）`);
      } else {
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
      }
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

  return (
    <div className="flex flex-col gap-4" data-testid="category-management-panel">
      {/* 1. 分类目录主区块 */}
      <Section
        title="分类体系管理"
        icon={Tags}
        description="系统内置 10 类受保护不可归档；自定义分类支持新建、改名、排序、归档/恢复与合并迁移（全部写入哈希链审计日志，绝不物理删除）"
        action={
          <Button
            type="button"
            size="sm"
            onClick={onCreateClick}
            data-testid="cat-mgr-create-btn"
          >
            <Plus className="size-4" aria-hidden="true" />
            新建分类
          </Button>
        }
        contentClassName="flex flex-col gap-4"
      >
        {/* 紧凑摘要 + 工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="num flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>
              启用中 <strong className="font-semibold text-foreground">{activeCount}</strong> 类
            </span>
            <span>·</span>
            <span>
              自定义 <strong className="font-semibold text-foreground">{customCount}</strong> 类
            </span>
            <span>·</span>
            <span>
              已归档 <strong className="font-semibold text-foreground">{archivedCount}</strong> 类
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-40">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索分类名称"
                aria-label="搜索分类"
                className="h-8 pl-8 text-xs"
              />
            </div>

            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={kindFilter}
              onValueChange={(v) => v && setKindFilter(v as "all" | CategoryKind)}
              aria-label="按交易方向筛选分类"
            >
              <ToggleGroupItem value="all" className="px-2.5 text-xs">
                全部
              </ToggleGroupItem>
              <ToggleGroupItem value="expense" className="px-2.5 text-xs">
                支出
              </ToggleGroupItem>
              <ToggleGroupItem value="income" className="px-2.5 text-xs">
                收入
              </ToggleGroupItem>
              <ToggleGroupItem value="transfer" className="px-2.5 text-xs">
                转账
              </ToggleGroupItem>
            </ToggleGroup>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground">
              <Switch
                checked={showArchived}
                onCheckedChange={setShowArchived}
                aria-label="显示已归档分类"
              />
              <span>含已归档</span>
            </label>
          </div>
        </div>

        {/* 分类明细表 */}
        {filtered.length === 0 ? (
          <EmptyState
            variant="no_data"
            layout="compact"
            title="还没有匹配分类 · 调整筛选或新建分类"
            description="你可以为收入（如工资、副业稿费）或细分支出（如咖啡茶饮、宠物）创建自定义分类。"
            actionLabel="新建分类"
            onAction={onCreateClick}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm" data-testid="category-management-table">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th scope="col" className="py-2 pr-3 text-left font-medium">
                    排序与名称
                  </th>
                  <th scope="col" className="px-2 py-2 text-left font-medium">
                    方向
                  </th>
                  <th scope="col" className="px-2 py-2 text-left font-medium">
                    状态
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    历史笔数
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    本月已确认
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    累计已确认
                  </th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {filtered.map((cat) => {
                  const Icon = resolveCategoryIcon(cat.category_id, cat.icon_key);
                  const stats = statsByCatId.get(cat.category_id);
                  const sameKind = categories.filter((c) => c.kind === cat.kind);
                  const kindIdx = sameKind.findIndex((c) => c.category_id === cat.category_id);
                  const canMoveUp = kindIdx > 0;
                  const canMoveDown = kindIdx >= 0 && kindIdx < sameKind.length - 1;
                  const canMerge =
                    categories.filter(
                      (c) =>
                        c.category_id !== cat.category_id &&
                        c.kind === cat.kind &&
                        c.status === "active",
                    ).length > 0;
                  const rowBusy = busyId === cat.category_id;

                  return (
                    <tr
                      key={cat.category_id}
                      data-testid={`cat-row-${cat.category_id}`}
                      className={cn(
                        "transition-colors hover:bg-muted/40",
                        cat.status === "archived" && "opacity-65",
                      )}
                    >
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-2.5">
                          <span className="num w-6 shrink-0 text-xs text-muted-foreground">
                            #{cat.sort_order}
                          </span>
                          <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-muted/40 text-foreground">
                            <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                          </span>
                          <div className="flex min-w-0 flex-col">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">{cat.name}</span>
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
                            </div>
                            <span className="num text-[11px] text-muted-foreground">
                              第 {cat.revision} 版
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="px-2 py-2.5 text-xs text-muted-foreground">
                        {CATEGORY_KIND_LABEL[cat.kind]}
                      </td>

                      <td className="px-2 py-2.5">
                        {cat.status === "active" ? (
                          <span className="inline-flex items-center rounded-full border border-positive/30 bg-positive-bg px-2 py-0.5 text-[11px] font-medium text-positive">
                            启用中
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            已归档
                          </span>
                        )}
                      </td>

                      <td className="num px-2 py-2.5 text-right text-xs text-muted-foreground">
                        {stats ? `${stats.confirmedCount} 笔` : "0 笔"}
                      </td>

                      <td className="num px-2 py-2.5 text-right text-sm font-medium text-foreground">
                        {stats && stats.monthMinor > 0 ? money(stats.monthMinor) : "—"}
                      </td>

                      <td className="num px-2 py-2.5 text-right text-sm text-muted-foreground">
                        {stats && stats.confirmedMinor > 0 ? money(stats.confirmedMinor) : "—"}
                      </td>

                      <td className="py-2.5 pl-3">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={!canMoveUp || rowBusy}
                            aria-label={`上移分类 ${cat.name}`}
                            onClick={() => void handleMove(cat, -1)}
                          >
                            <ArrowUp className="size-3.5" aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={!canMoveDown || rowBusy}
                            aria-label={`下移分类 ${cat.name}`}
                            onClick={() => void handleMove(cat, 1)}
                          >
                            <ArrowDown className="size-3.5" aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            aria-label={`查看分类 ${cat.name} 图表分析`}
                            onClick={() => onAnalyzeClick(cat.category_id)}
                          >
                            <BarChart3 className="size-3.5" aria-hidden="true" />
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
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={!canMerge || rowBusy}
                            data-testid={`cat-merge-${cat.category_id}`}
                            aria-label={`合并迁移分类 ${cat.name}`}
                            onClick={() => onMergeClick(cat)}
                          >
                            <GitMerge className="size-3" aria-hidden="true" />
                            合并
                          </Button>
                          {!cat.is_system && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={rowBusy}
                              data-testid={`cat-archive-${cat.category_id}`}
                              aria-label={cat.status === "active" ? `归档分类 ${cat.name}` : `恢复启用分类 ${cat.name}`}
                              onClick={() => void handleToggleArchive(cat)}
                            >
                              {cat.status === "active" ? (
                                <>
                                  <Archive className="size-3" aria-hidden="true" />
                                  归档
                                </>
                              ) : (
                                <>
                                  <ArchiveRestore className="size-3" aria-hidden="true" />
                                  恢复
                                </>
                              )}
                            </Button>
                          )}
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

      {/* 2. 可折叠分类变更审计轨迹 */}
      <div className="rounded-xl border border-border bg-card px-6 py-4" data-testid="category-audit-panel">
        <button
          type="button"
          aria-expanded={auditExpanded}
          onClick={() => setAuditExpanded((v) => !v)}
          className="flex min-h-9 w-full items-center justify-between gap-3 text-left"
        >
          <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldCheck className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            分类变更审计轨迹
            <span className="num text-xs font-normal text-muted-foreground">
              · {auditLog.length > 0 ? `已记录 ${auditLog.length} 条哈希链审计` : "尚无本会话变更"}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            {auditExpanded ? "收起" : "展开"}
            <ChevronDown
              className={cn("size-3.5 transition-transform", auditExpanded && "rotate-180")}
              aria-hidden="true"
            />
          </span>
        </button>

        {auditExpanded && (
          <div className="mt-3 border-t border-border pt-3">
            {auditLog.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                新建、改名、调整排序、归档或合并迁移分类时，所有变更都会携带幂等键与版本锁写入不可变审计链并列示在此。
              </p>
            ) : (
              <ul className="divide-y divide-border/70">
                {auditLog.map((item) => (
                  <li key={item.audit_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <History className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                        {ACTION_LABEL[item.action]}
                      </span>
                      <span className="truncate text-foreground">{item.summary}</span>
                    </div>
                    <div className="num flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                      <span>v{item.revision}</span>
                      <span className="font-mono">{item.audit_id}</span>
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
