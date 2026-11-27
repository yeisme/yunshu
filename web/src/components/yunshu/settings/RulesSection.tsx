import { useState } from "react";
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  GitBranch,
  Tags,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { Rules, type CategoryShare, type ClassificationRuleSnapshot, type EntryRow } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { CATEGORY_KIND_LABEL, useCategories } from "@/lib/categories";
import { deriveRules } from "@/lib/derive/settings";
import { money, mmdd } from "@/lib/format";
import {
  buildRuleIdempotencyKey,
  DEMO_READONLY_RULE_HINT,
  findMatchingPersistedRule,
  isReadOnlyDemoRulesMode,
} from "@/lib/rules";
import { parseDomainApiError } from "@/components/yunshu/shared/form-utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/yunshu/Section";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import {
  notifyPersistedRulesChanged,
  PersistedRulesWorkbench,
} from "@/components/yunshu/category/PersistedRulesWorkbench";
import { cn } from "@/lib/utils";

const VIA: Record<string, string> = { exact: "品牌名精确命中", alias: "别名命中", fuzzy: "名字里含品牌" };

/**
 * 归类规则：
 * 1. 顶部接入 SQLite 持久化规则工作台（Rules.* CRUD + 试跑影响预览 + 启停 + 应用到待确认/未归类）
 * 2. 保留原有从已确认账目归纳的映射参考与品牌识别建议，并支持一键将建议保存为持久化规则
 */
export function RulesSection({
  rows,
  categories,
  onDataChanged,
}: {
  rows: EntryRow[];
  categories: CategoryShare[];
  onDataChanged?: () => void;
}) {
  const { info, version } = useWorkspace();
  const { categories: managedCategories } = useCategories(info?.dataset);
  const { rules, conflicts, suggestions, unresolved } = deriveRules(rows);
  const [persistedRules, setPersistedRules] = useState<ClassificationRuleSnapshot[]>([]);
  const [savingMerchant, setSavingMerchant] = useState<string | null>(null);
  const [suggestionFeedback, setSuggestionFeedback] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [decided, setDecided] = useState<Record<string, "adopted" | "ignored">>({});
  const [showAll, setShowAll] = useState(false);

  const readOnlyDemo = isReadOnlyDemoRulesMode(info?.dataset, isPreview());
  const shown = showAll ? rules : rules.slice(0, 6);
  const countOf = new Map(categories.map((c) => [c.category_id, c.entry_count]));
  const uncategorized = countOf.get("uncategorized") ?? 0;

  const handleSaveSuggestionAsRule = async (merchant: string, categoryId: string, categoryName: string) => {
    if (savingMerchant) return;
    if (readOnlyDemo) {
      setSuggestionFeedback({ tone: "error", text: DEMO_READONLY_RULE_HINT });
      return;
    }
    setSavingMerchant(merchant);
    setSuggestionFeedback(null);
    try {
      const req = {
        matcher_type: "merchant_exact" as const,
        matcher_value: merchant,
        category_id: categoryId,
        priority: 100,
        enabled: true,
        reason: `设置页品牌建议沉淀永久规则（${merchant} → ${categoryName}）`,
      };
      const res = await Rules.createRule({
        ...req,
        idempotency_key: buildRuleIdempotencyKey("create", req),
      });
      setDecided((m) => ({ ...m, [merchant]: "adopted" }));
      setSuggestionFeedback({
        tone: "success",
        text: `已将「${res.rule.matcher_value} → ${categoryName}」保存为永久规则（审计 ${res.audit_id}）`,
      });
      notifyPersistedRulesChanged();
    } catch (err) {
      setSuggestionFeedback({ tone: "error", text: parseDomainApiError(err).message });
    } finally {
      setSavingMerchant(null);
    }
  };

  return (
    <Section
      title="归类规则"
      icon={Tags}
      description="商户 → 分类；确认一次永久生效。已持久化规则写入 SQLite 规则引擎，品牌建议支持一键存为永久规则"
      contentClassName="flex flex-col gap-5"
    >
      <PersistedRulesWorkbench
        showHeader
        categories={managedCategories}
        dataset={info?.dataset}
        workspaceVersion={version}
        onRulesLoaded={setPersistedRules}
        onEntriesApplied={onDataChanged}
      />

      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <h3 className="flex items-center justify-between text-xs font-medium text-muted-foreground">
          <span>从已确认流水归纳 · {rules.length} 条</span>
          {rules.length > 6 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-sm text-xs text-[var(--series-accent)] hover:underline max-md:-mr-1.5 max-md:min-h-9 max-md:px-1.5"
              onClick={() => setShowAll((v) => !v)}
              aria-expanded={showAll}
            >
              <ChevronDown className={cn("size-3.5 transition-transform", showAll && "rotate-180")} strokeWidth={1.75} aria-hidden="true" />
              {showAll ? "收起" : `展开全部 ${rules.length} 条`}
            </button>
          )}
        </h3>
        {rules.length === 0 ? (
          <EmptyState
            variant="no_data"
            layout="compact"
            title="还没有已确认归类归纳 · 确认首笔账目自动沉淀"
            description={`当前共有 ${uncategorized} 笔未归类账目；人工确认一次商户分类后，规则会自动生效。`}
          />
        ) : (
          <ul className="flex flex-col divide-y">
            {shown.map((r) => (
              <li key={r.rule_id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <BrandIcon merchant={r.matcher_value} categoryId={r.category_id} size="sm" decorative />
                <span className="min-w-0 flex-1 truncate text-sm">
                  <span className="font-medium">{r.matcher_value}</span>{" "}
                  <span className="text-muted-foreground">→</span> {r.category_name}
                </span>
                <span className="num shrink-0 text-xs text-muted-foreground">
                  命中 {r.confirmed_count} 笔 · 最近 {mmdd(r.last_date)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {conflicts.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-warning">
            <TriangleAlert className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            冲突 · {conflicts.length} 个商户归到了不止一类
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {conflicts.map((c) => (
              <li key={c.merchant}>
                {c.merchant}：{c.categories.join(" / ")}（无法唯一命中时保持未归类，进待确认 invalid_mapping）
              </li>
            ))}
          </ul>
        </div>
      )}

      {(suggestions.length > 0 || unresolved.length > 0) && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <GitBranch className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            建议（按商户名推断，可存为永久规则）
          </h3>
          {suggestionFeedback && (
            <div
              role={suggestionFeedback.tone === "error" ? "alert" : "status"}
              className={cn(
                "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
                suggestionFeedback.tone === "success"
                  ? "border-positive/35 bg-positive-bg text-positive"
                  : "border-negative/40 bg-negative-bg text-negative",
              )}
            >
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                {suggestionFeedback.tone === "success" ? (
                  <CheckCircle2 className="size-4 shrink-0 text-positive" aria-hidden="true" />
                ) : (
                  <AlertCircle className="size-4 shrink-0 text-negative" aria-hidden="true" />
                )}
                <span>{suggestionFeedback.text}</span>
              </span>
              <Button type="button" size="xs" variant="ghost" aria-label="关闭建议提示" onClick={() => setSuggestionFeedback(null)}>
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}
          <ul className="flex flex-col gap-2">
            {suggestions.map((s) => {
              const d = decided[s.merchant];
              const alreadySaved = findMatchingPersistedRule(persistedRules, "merchant_exact", s.merchant);
              const busy = savingMerchant === s.merchant;
              return (
                <li
                  key={s.merchant}
                  className={cn(
                    "flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5",
                    d === "ignored" && "opacity-60",
                  )}
                >
                  <BrandIcon merchant={s.merchant} categoryId={s.category_id} size="md" decorative />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm">
                      <span className="font-medium">{s.merchant}</span> → {s.category_name}
                    </span>
                    <span className="num text-xs text-muted-foreground">
                      会命中 {s.count} 笔 · 合计 {money(s.amount_minor)} · {VIA[s.via]}
                      {s.matched ? `「${s.matched}」` : ""}
                    </span>
                  </div>
                  {alreadySaved ? (
                    <Badge variant="outline" className="h-6 border-positive/35 bg-positive-bg px-2 text-xs font-normal text-positive">
                      已存为永久规则
                    </Badge>
                  ) : d ? (
                    <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {d === "adopted" ? "已采用（仅本次预览，未写入）" : "已忽略"}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy || readOnlyDemo}
                        onClick={() => void handleSaveSuggestionAsRule(s.merchant, s.category_id, s.category_name)}
                      >
                        <BookmarkPlus className="size-3.5" aria-hidden="true" />
                        {busy ? "保存中…" : "存为永久规则"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setDecided(({ [s.merchant]: _, ...rest }) => rest)}
                      >
                        <Undo2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        撤销
                      </Button>
                    </span>
                  ) : (
                    <span className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy || readOnlyDemo}
                        data-testid={`settings-save-suggestion-${s.merchant}`}
                        onClick={() => void handleSaveSuggestionAsRule(s.merchant, s.category_id, s.category_name)}
                      >
                        <BookmarkPlus className="size-3.5" aria-hidden="true" />
                        {busy ? "保存中…" : "存为永久规则"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setDecided((m) => ({ ...m, [s.merchant]: "adopted" }))}
                      >
                        <Check className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        采用
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setDecided((m) => ({ ...m, [s.merchant]: "ignored" }))}
                      >
                        <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        忽略
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
            {unresolved.map((u) => (
              <li key={u.merchant} className="flex items-center gap-3 rounded-lg border border-dashed px-3 py-2.5">
                <BrandIcon merchant={u.merchant} size="md" decorative />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{u.merchant}</span>
                  <span className="num text-xs text-muted-foreground">
                    {u.count} 笔 · {money(u.amount_minor)} · 认不出品牌，需要你手动归类
                  </span>
                </div>
                <CircleHelp className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            已配置分类（共 {managedCategories.length} 类，支持自定义与合并）· 本月笔数
          </h3>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="settings-open-category-manager"
            onClick={() => {
              sessionStorage.setItem("yunshu.categoriesTab", "manage");
              location.hash = "/categories";
            }}
          >
            管理分类与图表
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <ul className="flex flex-wrap gap-1.5">
          {managedCategories.map((c) => (
            <li
              key={c.category_id}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs",
                c.status === "archived" && "opacity-60",
              )}
            >
              {c.name}
              {!c.is_system && (
                <span className="text-[11px] text-muted-foreground">
                  · {CATEGORY_KIND_LABEL[c.kind]}
                </span>
              )}
              {countOf.get(c.category_id) ? <span className="num text-muted-foreground">{countOf.get(c.category_id)}</span> : null}
            </li>
          ))}
          <li className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs", uncategorized > 0 && "border-warning/50 text-warning")}>
            未归类 <span className="num">{uncategorized}</span>
          </li>
        </ul>
      </div>
    </Section>
  );
}
