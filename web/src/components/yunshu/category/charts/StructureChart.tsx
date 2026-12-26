import { useMemo, useState } from "react";
import type { CategoryShare } from "@/mygo";
import type { CategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import { money } from "@/lib/format";
import { CategoryTreemap } from "@/components/yunshu/charts/CategoryTreemap";
import { ChartEmptyState } from "@/components/yunshu/charts/shared";
import { StructureBarsView, type BarSortKey } from "./StructureBarsView";
import { StructureDeltaView } from "./StructureDeltaView";
import { StructureDonutView } from "./StructureDonutView";

/** 分类结构视图：排行与环比条 / 增减归因发散条 / 面积树图 / 环形构成 */
export type StructureViewMode = "bars" | "delta" | "treemap" | "donut";

export function CategoryStructureChart({
  suite,
  mode,
  selectedCategoryId,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  mode: StructureViewMode;
  selectedCategoryId?: string | null;
  onSelectCategory: (categoryId: string) => void;
}) {
  // 排序维度放在外层：在排行 / 构成 / 树图之间切换后回到排行，仍是用户上次选的维度。
  const [barSort, setBarSort] = useState<BarSortKey>("amount");
  const activeItems = useMemo(() => suite.breakdown.filter((item) => item.amountMinor > 0), [suite.breakdown]);

  if (suite.totalConfirmedMinor === 0 || activeItems.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="当前区间暂无已确认记录"
        detail={
          suite.pendingCount > 0
            ? `另有 ${suite.pendingCount} 笔待确认（${money(suite.pendingMinor, suite.currency)}），确认入账后会出现在分类构成中。`
            : "来源已覆盖，本区间没有已确认分类消费。"
        }
      />
    );
  }

  if (mode === "delta") {
    return (
      <StructureDeltaView
        suite={suite}
        selectedCategoryId={selectedCategoryId}
        onSelectCategory={onSelectCategory}
      />
    );
  }

  if (mode === "treemap") {
    // 复用深浅双态校准后的原生 SVG CategoryTreemap
    const asShares: CategoryShare[] = activeItems.map((i) => ({
      category_id: i.categoryId,
      name: i.name,
      amount_minor: i.amountMinor,
      share: i.share,
      delta_minor: i.deltaMinor,
      direction: i.deltaDirection,
      entry_count: i.entryCount,
    }));
    return (
      <CategoryTreemap
        rows={asShares}
        currency={suite.currency}
        height={280}
        onPointSelect={(_, payload) => onSelectCategory(payload.raw.category_id)}
      />
    );
  }

  if (mode === "donut") {
    return (
      <StructureDonutView
        suite={suite}
        items={activeItems}
        selectedCategoryId={selectedCategoryId}
        onSelectCategory={onSelectCategory}
      />
    );
  }

  return (
    <StructureBarsView
      suite={suite}
      items={activeItems}
      sort={barSort}
      onSortChange={setBarSort}
      selectedCategoryId={selectedCategoryId}
      onSelectCategory={onSelectCategory}
    />
  );
}
