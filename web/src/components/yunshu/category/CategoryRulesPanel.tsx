import { useMemo, useState } from "react";
import {
  BookmarkPlus,
  CheckCircle2,
  GitBranch,
  PieChart,
  Plus,
  ShieldAlert,
  Tags,
  TriangleAlert,
} from "lucide-react";
import { Rules, type ClassificationRuleSnapshot, type EntryRow, type WriteResult } from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import {
  categoryCompatibleWithDirection,
  resolveCategoryIcon,
  type CategoryKind,
  type ManagedCategory,
} from "@/lib/categories";
import { UNCATEGORIZED_ID, type CategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import { deriveRules } from "@/lib/derive/settings";
import {
  buildRuleIdempotencyKey,
  DEMO_READONLY_RULE_HINT,
  findMatchingPersistedRule,
  isReadOnlyDemoRulesMode,
} from "@/lib/rules";
import { parseDomainApiError } from "@/components/yunshu/shared/form-utils";
import {
  deriveAccountOptions,
  generateIdempotencyKey,
  parseEntryApiError,
  UNCATEGORIZED_VALUE,
  updateEntry,
} from "@/components/yunshu/entry/entry-service";
import { mmdd, money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Section } from "@/components/yunshu/Section";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { EmptyState } from "@/components/yunshu/EmptyState";
import {
  notifyPersistedRulesChanged,
  PersistedRulesWorkbench,
} from "./PersistedRulesWorkbench";

export interface CategoryRulesPanelProps {
  suite: CategoryAnalyticsSuite;
  allRows: EntryRow[];
  categories: ManagedCategory[];
  dataset?: string;
  workspaceVersion?: number;
  onEntryMutated: (res: WriteResult, message: string) => void;
  onRulesApplied?: () => void;
  onActionSuccess?: (message: string) => void;
  onActionError: (message: string) => void;
  onSelectCategory: (categoryId: string) => void;
  onCreateCategoryWithKind?: (kind: CategoryKind) => void;
}

/**
 * 归类覆盖、未归类清理工作台与商户归类规则面板：
 * - 升级原设置页静态覆盖条为可交互点击下钻的分类覆盖横条
 * - 直接列出未归类账目并支持一键改分类（经由 updateEntry 写入审计链）
 * - 接入持久化归类规则工作台（SQLite 规则引擎 CRUD + 试跑 + 启停 + 应用）
 * - 展示商户归类规则、冲突提醒与可一键存为永久规则的品牌归类建议
 */
export function CategoryRulesPanel({
  suite,
  allRows,
  categories,
  dataset,
  workspaceVersion = 0,
  onEntryMutated,
  onRulesApplied,
  onActionSuccess,
  onActionError,
  onSelectCategory,
  onCreateCategoryWithKind,
}: CategoryRulesPanelProps) {
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  const [busyMerchant, setBusyMerchant] = useState<string | null>(null);
  const [savingRuleMerchant, setSavingRuleMerchant] = useState<string | null>(null);
  const [persistedRules, setPersistedRules] = useState<ClassificationRuleSnapshot[]>([]);
  const [createSignal, setCreateSignal] = useState(0);
  const [showAllUncat, setShowAllUncat] = useState(false);
  // 窄屏：覆盖条细段点不准，改成纯展示条，点按交给下方图例列表（每项 ≥ 40px 高）
  const isMobile = useIsMobile();
  const readOnlyDemo = isReadOnlyDemoRulesMode(dataset, isPreview());

  const accountOptions = useMemo(() => deriveAccountOptions(allRows), [allRows]);
  const activeCategories = useMemo(
    () => categories.filter((c) => c.status === "active"),
    [categories],
  );
  const { rules, conflicts, suggestions } = useMemo(() => deriveRules(allRows), [allRows]);

  // 聚合出现 ≥ 2 次的未归类商户（如「工资入账 11 笔」），支持一键按商户批量归类
  const repeatedUncatMerchants = useMemo(() => {
    const groups = new Map<
      string,
      { merchant: string; direction: string; entries: EntryRow[]; totalMinor: number; confirmedCount: number }
    >();
    for (const r of suite.uncategorizedEntries) {
      const m = (r.merchant_name ?? "").trim();
      if (!m) continue;
      const key = `${r.direction}::${m}`;
      const cur = groups.get(key) ?? {
        merchant: m,
        direction: r.direction,
        entries: [],
        totalMinor: 0,
        confirmedCount: 0,
      };
      cur.entries.push(r);
      cur.totalMinor += Math.trunc(r.amount_minor);
      if (r.status === "confirmed") cur.confirmedCount += 1;
      groups.set(key, cur);
    }
    return [...groups.values()]
      .filter((g) => g.entries.length >= 2)
      .sort((a, b) => b.entries.length - a.entries.length || b.totalMinor - a.totalMinor)
      .slice(0, 3);
  }, [suite.uncategorizedEntries]);

  const handleBatchAssignMerchant = async (
    merchant: string,
    entries: EntryRow[],
    nextCategoryId: string,
  ) => {
    if (!nextCategoryId || nextCategoryId === UNCATEGORIZED_VALUE || busyMerchant) return;
    setBusyMerchant(merchant);
    const target = categories.find((c) => c.category_id === nextCategoryId);
    let lastRes: WriteResult | null = null;
    let count = 0;
    try {
      for (const row of entries) {
        lastRes = await updateEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_cat"),
            expected_revision: row.revision,
            category_id: nextCategoryId,
            reason: `按同商户「${merchant}」批量归类`,
          },
          { dataset, accountOptions, currentRow: row, allRows },
        );
        count += 1;
      }
      if (lastRes) {
        onEntryMutated(
          lastRes,
          `已将「${merchant}」的 ${count} 笔账目批量归至「${target?.name ?? nextCategoryId}」（已逐笔留存审计记录）`,
        );
      }
    } catch (err) {
      onActionError(parseEntryApiError(err).message);
    } finally {
      setBusyMerchant(null);
    }
  };

  const handleAssignCategory = async (row: EntryRow, nextCategoryId: string) => {
    if (!nextCategoryId || nextCategoryId === UNCATEGORIZED_VALUE || busyEntryId) return;
    setBusyEntryId(row.entry_id);
    try {
      const target = categories.find((c) => c.category_id === nextCategoryId);
      const res = await updateEntry(
        row.entry_id,
        {
          idempotency_key: generateIdempotencyKey("edit"),
          expected_revision: row.revision,
          category_id: nextCategoryId,
          reason: "分类中心快速归类",
        },
        { dataset, accountOptions, currentRow: row, allRows },
      );
      onEntryMutated(
        res,
        `已将「${row.merchant_name ?? "未知商户"}」归类至「${target?.name ?? nextCategoryId}」${row.status === "confirmed" ? "（已留存已确认修改审计）" : ""}`,
      );
    } catch (err) {
      onActionError(parseEntryApiError(err).message);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleApplySuggestion = async (merchant: string, categoryId: string, categoryName: string) => {
    if (busyMerchant) return;
    const targets = allRows.filter(
      (r) =>
        r.status !== "voided" &&
        r.status !== "excluded" &&
        !r.category_id &&
        (r.merchant_name ?? "").trim() === merchant,
    );
    if (targets.length === 0) return;
    setBusyMerchant(merchant);
    let lastRes: WriteResult | null = null;
    let count = 0;
    try {
      for (const row of targets) {
        lastRes = await updateEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_cat"),
            expected_revision: row.revision,
            category_id: categoryId,
            reason: `采纳商户「${merchant}」品牌归类建议`,
          },
          { dataset, accountOptions, currentRow: row, allRows },
        );
        count += 1;
      }
      if (lastRes) {
        onEntryMutated(lastRes, `已将「${merchant}」的 ${count} 笔未归类账目归至「${categoryName}」`);
      }
    } catch (err) {
      onActionError(parseEntryApiError(err).message);
    } finally {
      setBusyMerchant(null);
    }
  };

  const handleSaveSuggestionRule = async (merchant: string, categoryId: string, categoryName: string) => {
    if (savingRuleMerchant) return;
    if (readOnlyDemo) {
      onActionError(DEMO_READONLY_RULE_HINT);
      return;
    }
    setSavingRuleMerchant(merchant);
    try {
      const req = {
        matcher_type: "merchant_exact" as const,
        matcher_value: merchant,
        category_id: categoryId,
        priority: 100,
        enabled: true,
        reason: `分类规则工作台建议沉淀永久规则（${merchant} → ${categoryName}）`,
      };
      const res = await Rules.createRule({
        ...req,
        idempotency_key: buildRuleIdempotencyKey("create", req),
      });
      notifyPersistedRulesChanged();
      onActionSuccess?.(`已将「${res.rule.matcher_value} → ${categoryName}」保存为永久规则（审计 ${res.audit_id}）`);
    } catch (err) {
      onActionError(parseDomainApiError(err).message);
    } finally {
      setSavingRuleMerchant(null);
    }
  };

  const barItems = useMemo(
    () =>
      suite.breakdown
        .filter((b) => b.amountMinor > 0)
        .sort((a, b) =>
          a.categoryId === UNCATEGORIZED_ID
            ? 1
            : b.categoryId === UNCATEGORIZED_ID
              ? -1
              : b.amountMinor - a.amountMinor,
        ),
    [suite.breakdown],
  );

  const shade = (i: number) =>
    `color-mix(in oklab, var(--series-1) ${Math.max(20, 88 - i * 11)}%, transparent)`;

  return (
    <div className="flex flex-col gap-4" data-testid="category-rules-panel">
      {/* 1. 区间归类覆盖条（可点击单段直接下钻对应分类） */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Section
          title="区间归类覆盖"
          icon={PieChart}
          description={
            isMobile
              ? `${suite.rangeLabel} · 点按下方任一分类查看分析`
              : `${suite.rangeLabel} · 点击任意分类段直接打开该分类分析`
          }
          action={
            <span className="rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
              当前口径：{suite.direction === "expense" ? "已确认支出" : "已确认收入"}
            </span>
          }
          contentClassName="flex flex-col gap-3"
        >
          {suite.totalConfirmedMinor === 0 ? (
            <EmptyState
              variant="zero"
              layout="compact"
              title="当前区间暂无已确认记录"
              description="有已确认账目后自动计算归类覆盖率。"
            />
          ) : (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <span className="num text-xl font-semibold text-foreground">
                    {percent(suite.categorizedRatio, 1)}
                  </span>
                  <span className="text-xs text-muted-foreground">已归类占比</span>
                </div>
                <span className="num text-xs text-muted-foreground">
                  未归类{" "}
                  <strong className={cn("font-semibold", suite.uncategorizedMinor > 0 ? "text-warning" : "text-foreground")}>
                    {money(suite.uncategorizedMinor, suite.currency)}
                  </strong>
                  （{suite.uncategorizedCount} 笔）
                </span>
              </div>

              {isMobile ? (
                <div
                  className="flex h-3.5 w-full overflow-hidden rounded-full bg-muted"
                  role="img"
                  aria-label={`区间已归类 ${percent(suite.categorizedRatio, 1)}，未归类 ${money(suite.uncategorizedMinor, suite.currency)}`}
                  data-testid="category-coverage-bar"
                >
                  {barItems.map((item, idx) => (
                    <span
                      key={item.categoryId}
                      className="h-full border-r border-card last:border-r-0"
                      style={{
                        width: `${Math.max(1.2, (item.amountMinor / suite.totalConfirmedMinor) * 100)}%`,
                        background:
                          item.categoryId === UNCATEGORIZED_ID
                            ? "var(--state-warning)"
                            : shade(idx),
                      }}
                    />
                  ))}
                </div>
              ) : (
                <div
                  className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
                  role="group"
                  aria-label={`区间已归类 ${percent(suite.categorizedRatio, 1)}，未归类 ${money(suite.uncategorizedMinor, suite.currency)}`}
                >
                  {barItems.map((item, idx) => (
                    <button
                      key={item.categoryId}
                      type="button"
                      onClick={() => onSelectCategory(item.categoryId)}
                      title={`${item.name} ${money(item.amountMinor, suite.currency)}（${percent(item.share, 1)}）`}
                      aria-label={`${item.name} ${money(item.amountMinor, suite.currency)}，占比 ${percent(item.share, 1)}`}
                      className="h-full border-r border-card transition-opacity last:border-r-0 hover:opacity-80"
                      style={{
                        width: `${Math.max(1.2, (item.amountMinor / suite.totalConfirmedMinor) * 100)}%`,
                        background:
                          item.categoryId === UNCATEGORIZED_ID
                            ? "var(--state-warning)"
                            : shade(idx),
                      }}
                    />
                  ))}
                </div>
              )}

              <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs max-md:gap-x-2 max-md:gap-y-0.5 sm:grid-cols-3">
                {barItems.map((item, idx) => (
                  <li key={item.categoryId}>
                    <button
                      type="button"
                      onClick={() => onSelectCategory(item.categoryId)}
                      className="flex min-h-7 w-full items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-muted/50 max-md:min-h-10 max-md:px-2 max-md:active:bg-muted/60"
                    >
                      <span
                        className="size-2.5 shrink-0 rounded-[2px]"
                        style={{
                          background:
                            item.categoryId === UNCATEGORIZED_ID
                              ? "var(--state-warning)"
                              : shade(idx),
                        }}
                        aria-hidden="true"
                      />
                      <span className="truncate text-foreground">{item.name}</span>
                      <span className="num ml-auto text-muted-foreground">
                        {percent(item.share, 0)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        {/* 2. 未归类账目快速清理工作台 */}
        <Section
          title={`未归类待清理（${suite.uncategorizedEntries.length} 笔）`}
          icon={ShieldAlert}
          description="行内直接选择分类并立即提交审计写入；修改已确认账目会自动留存修改前/后哈希"
          contentClassName="flex flex-col gap-3"
        >
          {suite.uncategorizedEntries.length > 0 &&
            suite.uncategorizedEntries.some((r) => r.direction === "income") &&
            !activeCategories.some((c) => c.kind === "income") && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-bg px-3 py-2 text-xs">
                <span className="text-foreground">
                  其中{" "}
                  <strong className="num font-semibold">
                    {suite.uncategorizedEntries.filter((r) => r.direction === "income").length}
                  </strong>{" "}
                  笔为收入记录，尚未建立收入分类，新建后即可一键归类。
                </span>
                {onCreateCategoryWithKind && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="max-md:h-9"
                    data-testid="rules-create-income-cat-btn"
                    onClick={() => onCreateCategoryWithKind("income")}
                  >
                    <Plus className="size-3" aria-hidden="true" />
                    新建收入分类
                  </Button>
                )}
              </div>
            )}
          {/* 同商户多笔未归类：提供一键批量归类快捷栏 */}
          {repeatedUncatMerchants.some((g) =>
            activeCategories.some((c) => categoryCompatibleWithDirection(c.kind, g.direction)),
          ) && (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3">
              <span className="text-[11px] font-medium text-muted-foreground">
                高频同商户批量归类（逐笔写入审计日志）
              </span>
              <ul className="flex flex-col gap-2">
                {repeatedUncatMerchants.map((g) => {
                  const eligible = activeCategories.filter((c) =>
                    categoryCompatibleWithDirection(c.kind, g.direction),
                  );
                  if (eligible.length === 0) return null;
                  const busy = busyMerchant === g.merchant;
                  return (
                    <li key={`${g.direction}-${g.merchant}`} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="num min-w-0 text-foreground">
                        <strong className="font-medium">{g.merchant}</strong> · {g.entries.length} 笔（{money(g.totalMinor)}）
                      </span>
                      <Select
                        disabled={busy || busyMerchant != null}
                        value={UNCATEGORIZED_VALUE}
                        onValueChange={(val) => void handleBatchAssignMerchant(g.merchant, g.entries, val)}
                      >
                        <SelectTrigger
                          aria-label={`将 ${g.merchant} 的 ${g.entries.length} 笔批量归类`}
                          size="sm"
                          className="h-8 w-36 text-xs max-md:h-10 max-md:w-full"
                        >
                          <SelectValue placeholder={busy ? "正在批量归类…" : `批量归类 (${g.entries.length}笔)`} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={UNCATEGORIZED_VALUE} disabled className="text-xs">
                            批量归类 ({g.entries.length}笔)
                          </SelectItem>
                          {eligible.map((c) => (
                            <SelectItem key={c.category_id} value={c.category_id} className="text-xs">
                              {c.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {suite.uncategorizedEntries.length === 0 ? (
            <div className="flex items-center gap-2.5 rounded-lg border border-positive/30 bg-positive-bg px-3.5 py-3 text-xs text-positive">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
              <span className="text-foreground">
                当前所有有效账目均已归类，覆盖率 100%，无需手动补录分类。
              </span>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                {(showAllUncat ? suite.uncategorizedEntries : suite.uncategorizedEntries.slice(0, 6)).map((row) => {
                const eligibleCats = activeCategories.filter((c) =>
                  categoryCompatibleWithDirection(c.kind, row.direction),
                );
                const busy = busyEntryId === row.entry_id;
                return (
                  <li
                    key={row.entry_id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-2 max-md:py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <BrandIcon merchant={row.merchant_name} size="sm" decorative />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {row.merchant_name ?? "未知商户"}
                        </p>
                        <div className="num flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="max-md:whitespace-nowrap">{mmdd(row.business_date)}</span>
                          <StatusBadge
                            status={row.status as EntryStatus}
                            reason={row.pending_reason}
                            compact
                          />
                        </div>
                      </div>
                    </div>

                    {/* 窄屏 contents：金额落在第一行右侧，选择器独占第二行整宽（避免把商户名挤成一个字） */}
                    <div className="flex shrink-0 items-center gap-2 max-md:contents">
                      <MoneyCell
                        minor={row.amount_minor}
                        currency={row.currency}
                        direction={row.direction as "expense"}
                        muted={row.status === "pending"}
                        className="text-xs font-medium max-md:text-sm"
                      />
                      <Select
                        disabled={busy || eligibleCats.length === 0}
                        value={UNCATEGORIZED_VALUE}
                        onValueChange={(val) => void handleAssignCategory(row, val)}
                      >
                        <SelectTrigger
                          aria-label={`为 ${row.merchant_name ?? "未知商户"} 选择分类`}
                          size="sm"
                          className="h-8 w-28 text-xs max-md:col-span-2 max-md:h-10 max-md:w-full"
                        >
                          <SelectValue placeholder={busy ? "保存中…" : "选分类"} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={UNCATEGORIZED_VALUE} disabled className="text-xs">
                            未归类
                          </SelectItem>
                          {eligibleCats.map((c) => {
                            const Icon = resolveCategoryIcon(c.category_id, c.icon_key);
                            return (
                              <SelectItem key={c.category_id} value={c.category_id} className="text-xs">
                                <span className="inline-flex items-center gap-1.5">
                                  <Icon className="size-3 text-muted-foreground" aria-hidden="true" />
                                  <span>{c.name}</span>
                                </span>
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    </div>
                  </li>
                );
              })}
              </ul>
              {suite.uncategorizedEntries.length > 6 && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="num">
                    {showAllUncat
                      ? `已展开全部 ${suite.uncategorizedEntries.length} 笔`
                      : `当前显示前 6 笔，另有 ${suite.uncategorizedEntries.length - 6} 笔`}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="max-md:h-9"
                    onClick={() => setShowAllUncat((v) => !v)}
                  >
                    {showAllUncat ? "收起列表" : `展开全部 (${suite.uncategorizedEntries.length})`}
                  </Button>
                </div>
              )}
            </>
          )}
        </Section>
      </div>

      {/* 2. 已持久化规则（SQLite 规则引擎） */}
      <div className="grid gap-4">
        <Section
          title="已持久化规则（SQLite 规则引擎）"
          icon={Tags}
          description="支持商户精确、商户包含与来源精确规则；支持试跑影响预览、启停控制与审计留痕"
          action={
            <Button
              type="button"
              size="sm"
              className="max-md:h-9"
              data-testid="rules-create-btn"
              onClick={() => setCreateSignal((n) => n + 1)}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              新建规则
            </Button>
          }
          contentClassName="flex flex-col gap-3"
        >
          <PersistedRulesWorkbench
            showHeader={false}
            createSignal={createSignal}
            categories={categories}
            dataset={dataset}
            workspaceVersion={workspaceVersion}
            onRulesLoaded={setPersistedRules}
            onRuleMutated={(msg) => onActionSuccess?.(msg)}
            onEntriesApplied={onRulesApplied}
            onActionError={onActionError}
          />
        </Section>
      </div>

      {/* 3. 商户归类规则与品牌建议 */}
      <div className="grid gap-4">
        <Section
          title="商户归类规则与冲突核查"
          icon={Tags}
          description="从已确认账目自动沉淀「商户 → 分类」映射；同一商户归到多类时标出冲突，品牌建议支持一键批量归类或存为永久规则"
          contentClassName="flex flex-col gap-4"
        >
          {conflicts.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-warning">
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                发现 {conflicts.length} 个商户曾归入多个分类（无法唯一命中时将保持未归类）
              </div>
              <ul className="flex flex-col gap-1 pl-5 text-foreground">
                {conflicts.map((c) => (
                  <li key={c.merchant}>
                    {c.merchant}：{c.categories.join(" / ")}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {suggestions.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <GitBranch className="size-3.5" aria-hidden="true" />
                可采纳的品牌归类建议（{suggestions.length} 项）
              </h3>
              <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                {suggestions.map((s) => {
                  const alreadySaved = findMatchingPersistedRule(persistedRules, "merchant_exact", s.merchant);
                  const savingRule = savingRuleMerchant === s.merchant;
                  return (
                    <li key={s.merchant} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5 max-md:basis-full">
                        <BrandIcon merchant={s.merchant} categoryId={s.category_id} size="sm" decorative />
                        <div className="min-w-0">
                          <p className="truncate text-sm text-foreground">
                            <span className="font-medium">{s.merchant}</span>{" "}
                            <span className="text-muted-foreground">→</span> {s.category_name}
                          </p>
                          <p className="num text-xs text-muted-foreground">
                            命中 {s.count} 笔 · 合计 {money(s.amount_minor)}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full">
                        {alreadySaved ? (
                          <Badge
                            variant="outline"
                            className="h-6 border-positive/35 bg-positive-bg px-2 text-xs font-normal text-positive"
                          >
                            已存为永久规则
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="max-md:h-10 max-md:flex-1"
                            disabled={savingRule || savingRuleMerchant != null || readOnlyDemo}
                            data-testid={`cat-save-suggestion-${s.merchant}`}
                            onClick={() => void handleSaveSuggestionRule(s.merchant, s.category_id, s.category_name)}
                          >
                            <BookmarkPlus className="size-3.5" aria-hidden="true" />
                            {savingRule ? "正在保存…" : "存为永久规则"}
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="max-md:h-10 max-md:flex-1"
                          disabled={busyMerchant != null}
                          onClick={() => void handleApplySuggestion(s.merchant, s.category_id, s.category_name)}
                        >
                          {busyMerchant === s.merchant ? "正在应用…" : "一键应用"}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>已沉淀商户映射规则 · 共 {rules.length} 条</span>
              <span>按命中笔数降序</span>
            </div>
            {rules.length === 0 ? (
              <EmptyState
                variant="no_data"
                layout="compact"
                title="还没有商户归类规则"
                description="确认任意已归类账目后，这里自动归纳对应商户规则。"
              />
            ) : (
              <ul className="grid grid-cols-1 divide-y divide-border rounded-lg border border-border bg-card sm:grid-cols-2 sm:divide-y-0">
                {rules.slice(0, 12).map((r) => (
                  <li
                    key={r.rule_id}
                    className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2 text-xs last:border-b-0 sm:odd:border-r"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <BrandIcon merchant={r.matcher_value} categoryId={r.category_id} size="sm" decorative />
                      <span className="truncate font-medium text-foreground">{r.matcher_value}</span>
                      <span className="text-muted-foreground">→</span>
                      <button
                        type="button"
                        onClick={() => onSelectCategory(r.category_id)}
                        className="shrink-0 font-medium text-primary hover:underline max-md:-mx-1 max-md:inline-flex max-md:min-h-9 max-md:items-center max-md:px-1"
                      >
                        {r.category_name}
                      </button>
                    </span>
                    <span className="num shrink-0 text-[11px] text-muted-foreground max-md:whitespace-nowrap">
                      {r.confirmed_count} 笔 · {mmdd(r.last_date)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      </div>
    </div>
  );
}
