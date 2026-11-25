import { useState } from "react";
import { Check, ChevronDown, ChevronRight, CircleHelp, GitBranch, Tags, TriangleAlert, Undo2, X } from "lucide-react";
import type { CategoryShare, EntryRow } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { CATEGORY_KIND_LABEL, useCategories } from "@/lib/categories";
import { deriveRules } from "@/lib/derive/settings";
import { money, mmdd } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/yunshu/Section";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { cn } from "@/lib/utils";

const VIA: Record<string, string> = { exact: "品牌名精确命中", alias: "别名命中", fuzzy: "名字里含品牌" };

/**
 * 归类规则：商户 → 分类。已生效的规则从已确认账目里归纳（domain-model §5 classification_rule 的形状）；
 * 未归类的商户按品牌识别给出建议，采用 / 忽略只在本次会话里生效（写规则要后端 classification_rule 与审计）。
 */
export function RulesSection({ rows, categories }: { rows: EntryRow[]; categories: CategoryShare[] }) {
  const { info } = useWorkspace();
  const { categories: managedCategories } = useCategories(info?.dataset);
  const { rules, conflicts, suggestions, unresolved } = deriveRules(rows);
  const [decided, setDecided] = useState<Record<string, "adopted" | "ignored">>({});
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? rules : rules.slice(0, 6);
  const countOf = new Map(categories.map((c) => [c.category_id, c.entry_count]));
  const uncategorized = countOf.get("uncategorized") ?? 0;
  return (
    <Section title="归类规则" icon={Tags} description="商户 → 分类；确认一次永久生效。已生效的从已确认账目归纳，建议按商户名识别品牌推断（未生效）" contentClassName="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h3 className="flex items-center justify-between text-xs font-medium text-muted-foreground">
          <span>已生效 · {rules.length} 条</span>
          {rules.length > 6 && (
            <button type="button" className="inline-flex items-center gap-1 rounded-sm text-xs text-[var(--series-accent)] hover:underline max-md:-mr-1.5 max-md:min-h-9 max-md:px-1.5" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              <ChevronDown className={cn("size-3.5 transition-transform", showAll && "rotate-180")} strokeWidth={1.75} aria-hidden />
              {showAll ? "收起" : `展开全部 ${rules.length} 条`}
            </button>
          )}
        </h3>
        {rules.length === 0 ? (
          <EmptyState
            variant="no_data"
            layout="compact"
            title="还没有归类规则 · 确认首笔账目自动沉淀"
            description={`当前共有 ${uncategorized} 笔未归类账目；人工确认一次商户分类后，规则会自动生效。`}
          />
        ) : (
          <ul className="flex flex-col divide-y">
            {shown.map((r) => (
              <li key={r.rule_id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <BrandIcon merchant={r.matcher_value} categoryId={r.category_id} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm"><span className="font-medium">{r.matcher_value}</span> <span className="text-muted-foreground">→</span> {r.category_name}</span>
                <span className="num shrink-0 text-xs text-muted-foreground">命中 {r.confirmed_count} 笔 · 最近 {mmdd(r.last_date)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {conflicts.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-warning"><TriangleAlert className="size-3.5" strokeWidth={1.75} aria-hidden />冲突 · {conflicts.length} 个商户归到了不止一类</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {conflicts.map((c) => <li key={c.merchant}>{c.merchant}：{c.categories.join(" / ")}（无法唯一命中时保持未归类，进待确认 invalid_mapping）</li>)}
          </ul>
        </div>
      )}

      {(suggestions.length > 0 || unresolved.length > 0) && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><GitBranch className="size-3.5" strokeWidth={1.75} aria-hidden />建议（按商户名推断，未生效）</h3>
          <ul className="flex flex-col gap-2">
            {suggestions.map((s) => {
              const d = decided[s.merchant];
              return (
                <li key={s.merchant} className={cn("flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5", d === "ignored" && "opacity-60")}>
                  <BrandIcon merchant={s.merchant} categoryId={s.category_id} size="md" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm"><span className="font-medium">{s.merchant}</span> → {s.category_name}</span>
                    <span className="num text-xs text-muted-foreground">会命中 {s.count} 笔 · 合计 {money(s.amount_minor)} · {VIA[s.via]}{s.matched ? `「${s.matched}」` : ""}</span>
                  </div>
                  {d ? (
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      {d === "adopted" ? "已采用（仅本次预览，未写入）" : "已忽略"}
                      <Button size="sm" variant="ghost" onClick={() => setDecided(({ [s.merchant]: _, ...rest }) => rest)}>
                        <Undo2 className="size-4" strokeWidth={1.75} aria-hidden />撤销
                      </Button>
                    </span>
                  ) : (
                    <span className="flex gap-2">
                      <Button size="sm" onClick={() => setDecided((m) => ({ ...m, [s.merchant]: "adopted" }))}>
                        <Check className="size-4" strokeWidth={1.75} aria-hidden />采用
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDecided((m) => ({ ...m, [s.merchant]: "ignored" }))}>
                        <X className="size-4" strokeWidth={1.75} aria-hidden />忽略
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
            {unresolved.map((u) => (
              <li key={u.merchant} className="flex items-center gap-3 rounded-lg border border-dashed px-3 py-2.5">
                <BrandIcon merchant={u.merchant} size="md" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{u.merchant}</span>
                  <span className="num text-xs text-muted-foreground">{u.count} 笔 · {money(u.amount_minor)} · 认不出品牌，需要你手动归类</span>
                </div>
                <CircleHelp className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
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
