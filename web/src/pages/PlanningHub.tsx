import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { PieChart, ShieldCheck, Tags } from "lucide-react";
import { Cashflow } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { SpatialSegmentedControl } from "@/components/yunshu/spatial";
import { CashflowCenterCard } from "@/components/yunshu/budget/CashflowCenterCard";
import { useCategories } from "@/lib/categories";
import { useGo, useWorkspace } from "@/lib/go";
import { useTopbarSubnav, type TopbarSubnavItem } from "@/lib/topbar-slot";

const CategoriesPage = lazy(() => import("@/pages/Categories"));

export type PlanningTab = "cashflow" | "manage" | "rules";

const EMPTY_SUBNAV: readonly TopbarSubnavItem[] = [];

function parsePlanningTabFromHash(): PlanningTab {
  const hash = location.hash;
  if (hash.includes("tab=manage") || hash.includes("tab=budgets")) return "manage";
  if (hash.includes("tab=rules")) return "rules";
  try {
    const requested = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("yunshu.categoriesTab") : null;
    if (requested === "manage") return "manage";
    if (requested === "rules") return "rules";
  } catch {
    // 忽略存储读取异常
  }
  return "cashflow";
}

function useIsDesktopLg(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return isDesktop;
}

/** 统一「规划与工具」旗舰页（#/planning）：月度现金流 + 分类与预算 + 归类规则 */
export default function PlanningHubPage() {
  const { info, version } = useWorkspace();
  const { categories } = useCategories(info?.dataset);
  const [tab, setTab] = useState<PlanningTab>(parsePlanningTabFromHash);
  const isDesktopLg = useIsDesktopLg();
  const [topbarSlotMounted, setTopbarSlotMounted] = useState(false);

  const month = (info?.as_of || new Date().toISOString()).slice(0, 7);
  const cashflow = useGo(
    () => Cashflow.monthlyCenter(month),
    [version, month],
    { cacheKey: "planning.cashflow" },
  );

  const categoryLabels = useMemo(
    () => new Map(categories.map((c) => [c.category_id, c.name])),
    [categories],
  );

  useEffect(() => {
    try {
      sessionStorage.removeItem("yunshu.categoriesTab");
    } catch {
      // 忽略存储清理异常
    }
  }, []);

  useEffect(() => {
    const sync = () => setTab(parsePlanningTabFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("yunshu:hub-subtab", { detail: { route: "planning", tab } }),
    );
  }, [tab]);

  const handleTab = useCallback((next: PlanningTab) => {
    setTab(next);
    const desired = next === "cashflow" ? "#/planning" : `#/planning?tab=${next}`;
    if (location.hash !== desired) {
      history.replaceState(null, "", desired);
    }
  }, []);

  const subnavItems = useMemo<readonly TopbarSubnavItem[]>(
    () => [
      { id: "cashflow", label: "月度现金流", icon: PieChart, testId: "categories-tab-analytics" },
      { id: "manage", label: "分类与预算", icon: Tags, testId: "categories-tab-manage" },
      { id: "rules", label: "归类规则", icon: ShieldCheck, testId: "categories-tab-rules" },
    ],
    [],
  );

  useTopbarSubnav(
    isDesktopLg ? subnavItems : EMPTY_SUBNAV,
    tab,
    (next) => handleTab(next as PlanningTab),
    "规划与工具模块切换",
  );

  useEffect(() => {
    if (!isDesktopLg) {
      setTopbarSlotMounted(false);
      return;
    }
    const check = () => {
      setTopbarSlotMounted(Boolean(document.querySelector('[data-testid="topbar-subnav-slot"]')));
    };
    check();
    const raf = window.requestAnimationFrame(check);
    return () => window.cancelAnimationFrame(raf);
  }, [isDesktopLg, tab]);

  const showInlineSegment = !isDesktopLg || !topbarSlotMounted;
  const categoriesTab = tab === "cashflow" ? "analytics" : tab;

  return (
    <div className="flex flex-col gap-5" data-testid="planning-hub-page">
      {showInlineSegment && (
        <div
          className={
            isDesktopLg
              ? "flex flex-wrap items-center justify-between gap-3"
              : "flex flex-wrap items-center justify-between gap-3 lg:hidden"
          }
        >
          <SpatialSegmentedControl
            ariaLabel="规划与工具模块切换"
            data-testid="categories-tab"
            value={tab}
            onChange={handleTab}
            options={[
              { value: "cashflow", label: "月度现金流", icon: PieChart },
              { value: "manage", label: "分类与预算", icon: Tags },
              { value: "rules", label: "归类规则", icon: ShieldCheck },
            ]}
          />
        </div>
      )}

      {tab === "cashflow" && cashflow.error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning-bg px-4 py-2.5 text-xs text-warning"
        >
          <span>{formatUserError(cashflow.error, "读取月度现金流中心").inlineText}</span>
          <Button type="button" size="xs" variant="outline" onClick={cashflow.reload}>
            重试
          </Button>
        </div>
      )}

      {tab === "cashflow" && cashflow.data && (
        <CashflowCenterCard data={cashflow.data} categoryLabels={categoryLabels} />
      )}

      <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
        <CategoriesPage
          controlledTab={categoriesTab}
          onTabChange={(next) => handleTab(next === "analytics" ? "cashflow" : next)}
          embeddedInHub
        />
      </Suspense>
    </div>
  );
}
