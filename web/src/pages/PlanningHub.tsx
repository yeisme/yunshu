import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Briefcase, PieChart, ShieldAlert } from "lucide-react";
import { Cashflow, type CashflowMonthlyCenter } from "@/mygo";
import { Skeleton } from "@/components/ui/skeleton";
import { SpatialSegmentedControl } from "@/components/yunshu/spatial";
import { CashflowCenterCard } from "@/components/yunshu/budget/CashflowCenterCard";
import { useCategories } from "@/lib/categories";
import { useWorkspace } from "@/lib/go";

const CategoriesPage = lazy(() => import("@/pages/Categories"));
const VenturesPage = lazy(() => import("@/pages/Ventures"));
const ShockRunwayPage = lazy(() => import("@/pages/ShockRunway"));

export type PlanningTab = "cashflow" | "ventures" | "shock";

function parsePlanningTabFromHash(): PlanningTab {
  const hash = location.hash;
  if (hash.startsWith("#/ventures") || hash.includes("tab=ventures")) return "ventures";
  if (hash.startsWith("#/shock") || hash.includes("tab=shock")) return "shock";
  return "cashflow";
}

/** 统一「规划与工具」旗舰页（#/planning）：现金流与预算分析 + 副业与事业 + 抗风险压力测试 */
export default function PlanningHubPage() {
  const { info, version } = useWorkspace();
  const { categories } = useCategories(info?.dataset);
  const [tab, setTab] = useState<PlanningTab>(parsePlanningTabFromHash);
  const [cashflowData, setCashflowData] = useState<CashflowMonthlyCenter | null>(null);

  const categoryLabels = useMemo(
    () => new Map(categories.map((c) => [c.category_id, c.name])),
    [categories],
  );

  useEffect(() => {
    const sync = () => setTab(parsePlanningTabFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    if (tab !== "cashflow") return;
    let active = true;
    void (async () => {
      try {
        const month = (info?.as_of || new Date().toISOString()).slice(0, 7);
        const res = await Cashflow.monthlyCenter(month);
        if (active && res) setCashflowData(res);
      } catch {
        // 静默降级
      }
    })();
    return () => {
      active = false;
    };
  }, [tab, info?.as_of, version]);

  const handleTab = (next: PlanningTab) => {
    setTab(next);
    const desired = next === "cashflow" ? "#/planning" : `#/planning?tab=${next}`;
    if (location.hash !== desired) {
      history.replaceState(null, "", desired);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="planning-hub-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SpatialSegmentedControl
          ariaLabel="规划与工具模块切换"
          data-testid="planning-segment"
          value={tab}
          onChange={handleTab}
          options={[
            { value: "cashflow", label: "现金流与预算", icon: PieChart },
            { value: "ventures", label: "副业与事业", icon: Briefcase },
            { value: "shock", label: "抗风险压力测试", icon: ShieldAlert },
          ]}
        />
      </div>

      {tab === "cashflow" && cashflowData && (
        <CashflowCenterCard data={cashflowData} categoryLabels={categoryLabels} />
      )}

      <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
        {tab === "cashflow" && <CategoriesPage />}
        {tab === "ventures" && <VenturesPage />}
        {tab === "shock" && <ShockRunwayPage />}
      </Suspense>
    </div>
  );
}
