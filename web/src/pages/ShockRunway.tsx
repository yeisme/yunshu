import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Database,
  Info,
  RotateCcw,
  Scissors,
  ShieldAlert,
  SlidersHorizontal,
  Target,
  TrendingDown,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import { PlannerEnvelope, type Cuttable, type EnvelopeShockResult, type ShockInput } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { money } from "@/lib/format";
import { magneticPull } from "@/lib/motion/physics";
import { readMotionMode } from "@/lib/motion/use-motion";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { AnimatedNumber } from "@/components/yunshu/motion/MotionPrimitives";
import { PageToolbar } from "@/components/yunshu/PageToolbar";
import { Section } from "@/components/yunshu/Section";
import { buildShockTrajectory, ShockRunwayChart, type ShockBaselineSnapshot } from "@/components/yunshu/charts/ShockRunwayChart";

const ZERO_INPUT: ShockInput = {
  income_stop_months: 0,
  one_off_minor: 0,
  fixed_cost_pct: 0,
  cut_categories: [],
};

const MAX_ONE_OFF_YUAN = 200000;
const SEVERE_ONE_OFF_YUAN = 50000;
const SEVERE_FIXED_COST_PCT = 15;

function ShockRuler({ id, label, testId, value, max, step, presets, onChange }: {
  id: string;
  label: string;
  testId?: string;
  value: number;
  max: number;
  step: number;
  presets: readonly number[];
  onChange?: (value: number) => void;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  const tickTimer = useRef<number | undefined>(undefined);
  const keyboard = useRef(false);
  useEffect(() => () => window.clearTimeout(tickTimer.current), []);

  function change([raw]: number[]) {
    if (raw == null) return;
    // Sample drags at tenths of a step so the pull widens a preset's landing zone.
    // Radix keyboard increments still represent whole scenario steps (Page keys use ten).
    let input = raw;
    if (keyboard.current && raw > 0 && raw < max) {
      const round = raw > value ? Math.ceil : Math.floor;
      input = value % step === 0 ? value + (raw - value) * 10 : round(value / step) * step;
    }
    const pull = magneticPull(input, presets, step * 1.25);
    const position = keyboard.current ? input : pull.pos;
    const next = Math.max(0, Math.min(max, Math.round(position / step) * step));
    if (next === value) return;
    const el = wrapper.current;
    if (next === pull.detent && el && readMotionMode() !== "reduced") {
      window.clearTimeout(tickTimer.current);
      delete el.dataset.tick;
      void el.offsetWidth;
      el.dataset.tick = "true";
      tickTimer.current = window.setTimeout(() => { delete el.dataset.tick; }, 90);
    }
    onChange?.(next);
  }

  return (
    <div ref={wrapper} className="ys-ruler-slider" style={{ "--ticks": 24 } as CSSProperties} data-testid={testId}>
      <Slider
        id={id}
        aria-label={label}
        value={[value]}
        min={0}
        max={max}
        step={step / 10}
        onPointerDownCapture={() => { keyboard.current = false; }}
        onKeyDownCapture={() => { keyboard.current = true; }}
        onValueChange={change}
        className="h-10"
      />
    </div>
  );
}

/**
 * 手机上预设分段控件：三段等分整宽，文字允许折成两行（「断收 6 月 + 5 万冲击」≈ 112px，三等分后一段只有 ~115px），
 * 每段 ≥ 40px 高。分段项自带 data-[variant=segmented]:h-7，需要同权重的 max-md 变体才压得过去。
 */
const PRESET_ITEM =
  "max-md:min-h-10 max-md:flex-1 max-md:px-1.5 max-md:py-1 max-md:leading-tight max-md:whitespace-normal max-md:data-[variant=segmented]:h-auto";

type DrillState = {
  title: string;
  subtitle?: string;
  body: ReactNode;
  evidence?: ReactNode;
  actions?: ReactNode;
};

/** 三个互斥的场景预设（顶部分段控件） */
export type ShockPreset = "zero" | "stop6" | "severe";

export const SHOCK_PAGE_ANCHORS: readonly PageAnchorItem[] = [
  { id: "shock-kpi", label: "概览 KPI", icon: Clock },
  { id: "shock-controls", label: "压力滑杆与预设", icon: SlidersHorizontal },
  { id: "shock-trajectory", label: "资金消耗曲线", icon: ShieldAlert },
  { id: "shock-levers", label: "可削减与目标顺延", icon: Scissors },
  { id: "shock-evidence", label: "数据源与口径", icon: Info },
];

export function buildShockPageAnchors(hasContent: boolean): readonly PageAnchorItem[] {
  return hasContent ? SHOCK_PAGE_ANCHORS : [];
}

export function isRealShockScope(
  env: Pick<EnvelopeShockResult, "data_scope"> | null | undefined,
  workspaceDataset?: string | null,
): boolean {
  const scope = env?.data_scope;
  if (scope) {
    if (scope.includes("dataset=real")) return true;
    if (scope.includes("dataset=demo")) return false;
  }
  return workspaceDataset === "real";
}

export interface GroupedCoverageSource {
  key: string;
  name: string;
  count: number;
  label: string;
}

export function dedupeCoverageSources(
  sources: readonly { source_id: string; name: string }[],
): GroupedCoverageSource[] {
  const map = new Map<string, { key: string; name: string; count: number }>();
  for (const s of sources) {
    const name = s.name.trim() || s.source_id;
    const existing = map.get(name);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(name, { key: s.source_id || name, name, count: 1 });
    }
  }
  return Array.from(map.values()).map((item) => ({
    ...item,
    label: item.count > 1 ? `${item.name} ×${item.count}` : item.name,
  }));
}

export function isShockPopulatedState(env: EnvelopeShockResult | null | undefined): boolean {
  const res = env?.data ?? null;
  if (!res) return false;
  if (env?.error || env?.state === "error" || env?.state === "empty" || res.state === "empty") return false;
  return true;
}

function navigateShockHash(hashPath: string) {
  if (typeof window !== "undefined" && window.location) {
    window.location.hash = hashPath;
  } else if (typeof location !== "undefined") {
    location.hash = hashPath;
  }
}

export interface ShockRunwayViewProps {
  env: EnvelopeShockResult | null;
  loading: boolean;
  err: Error | null;
  workspaceDataset?: string | null;
  isMobile?: boolean;
  incomeStopMonths: number;
  oneOffYuan: number;
  fixedCostPct: number;
  cutCategories: string[];
  lockedBaseline?: ShockBaselineSnapshot | null;
  onChangeIncomeStopMonths?: (months: number) => void;
  onChangeOneOffYuan?: (yuan: number) => void;
  onChangeFixedCostPct?: (pct: number) => void;
  onToggleCut?: (category: string) => void;
  onClearCuts?: () => void;
  onApplyPreset?: (preset: ShockPreset) => void;
  onLockBaseline?: (snap: ShockBaselineSnapshot) => void;
  onClearBaseline?: () => void;
  onRetry?: () => void;
  onSwitchDemo?: () => void | Promise<void>;
  onNavigate?: (hashPath: string) => void;
}

/**
 * 现金流压力测试（Shock Runway）：
 * 只读预览服务 PlannerEnvelope.PreviewShockRunway 的完整前端交互。
 * 绝不修改账本、订阅或目标；真实数据缺失时诚实展示空态，不伪造数字。
 */
export default function ShockRunwayPage() {
  const { info, version, setDataset } = useWorkspace();
  const isMobile = useIsMobile();
  const [incomeStopMonths, setIncomeStopMonths] = useState(0);
  const [oneOffYuan, setOneOffYuan] = useState(0);
  const [fixedCostPct, setFixedCostPct] = useState(0);
  const [cutCategories, setCutCategories] = useState<string[]>([]);

  const [env, setEnv] = useState<EnvelopeShockResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<Error | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [lockedBaseline, setLockedBaseline] = useState<ShockBaselineSnapshot | null>(null);

  const input = useMemo<ShockInput>(
    () => ({
      income_stop_months: incomeStopMonths,
      one_off_minor: Math.round(oneOffYuan * 100),
      fixed_cost_pct: fixedCostPct,
      cut_categories: cutCategories,
    }),
    [incomeStopMonths, oneOffYuan, fixedCostPct, cutCategories],
  );

  // 支持 URL hash 查询参数预置状态（仅用于初次打开，用户随时可继续交互）
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    const stopParam = query.get("stop");
    const oneOffParam = query.get("oneoff");
    const pctParam = query.get("pct");
    const cutsParam = query.get("cuts");
    if (stopParam != null) setIncomeStopMonths(Math.min(12, Math.max(0, Number(stopParam) || 0)));
    if (oneOffParam != null) setOneOffYuan(Math.min(MAX_ONE_OFF_YUAN, Math.max(0, Number(oneOffParam) || 0)));
    if (pctParam != null) setFixedCostPct(Math.min(50, Math.max(0, Number(pctParam) || 0)));
    if (cutsParam) setCutCategories(cutsParam.split(",").filter(Boolean));
  }, []);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      setLoading(true);
      PlannerEnvelope.previewShockRunway(input).then(
        (res) => {
          if (!alive) return;
          setEnv(res);
          setErr(null);
          setLoading(false);
        },
        (e: unknown) => {
          if (!alive) return;
          setEnv(null);
          setErr(e instanceof Error ? e : new Error(String(e)));
          setLoading(false);
        },
      );
    }, 60);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [input, version, reloadTick]);

  const toggleCut = (category: string) => {
    setCutCategories((prev) => (prev.includes(category) ? prev.filter((c) => c !== category) : [...prev, category]));
  };

  const applyPreset = (preset: ShockPreset) => {
    if (preset === "zero") {
      setIncomeStopMonths(ZERO_INPUT.income_stop_months);
      setOneOffYuan(0);
      setFixedCostPct(0);
      setCutCategories([]);
    } else if (preset === "stop6") {
      setIncomeStopMonths(6);
      setOneOffYuan(0);
      setFixedCostPct(0);
    } else {
      setIncomeStopMonths(6);
      setOneOffYuan(SEVERE_ONE_OFF_YUAN);
      setFixedCostPct(SEVERE_FIXED_COST_PCT);
    }
  };

  useEffect(() => {
    const onOpenShockPreset = (ev: Event) => {
      const detail = (ev as CustomEvent<{ preset?: ShockPreset }> | undefined)?.detail;
      const preset: ShockPreset =
        detail?.preset === "severe" || detail?.preset === "zero" ? detail.preset : "stop6";
      applyPreset(preset);
      const reduced =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.requestAnimationFrame(() => {
        document.getElementById("shock-controls")?.scrollIntoView({
          behavior: reduced ? "auto" : "smooth",
          block: "start",
        });
      });
    };
    window.addEventListener("yunshu:open-shock-preset", onOpenShockPreset);
    return () => window.removeEventListener("yunshu:open-shock-preset", onOpenShockPreset);
  }, []);

  return (
    <ShockRunwayView
      env={env}
      loading={loading}
      err={err}
      workspaceDataset={info?.dataset}
      isMobile={isMobile}
      incomeStopMonths={incomeStopMonths}
      oneOffYuan={oneOffYuan}
      fixedCostPct={fixedCostPct}
      cutCategories={cutCategories}
      lockedBaseline={lockedBaseline}
      onChangeIncomeStopMonths={setIncomeStopMonths}
      onChangeOneOffYuan={setOneOffYuan}
      onChangeFixedCostPct={setFixedCostPct}
      onToggleCut={toggleCut}
      onClearCuts={() => setCutCategories([])}
      onApplyPreset={applyPreset}
      onLockBaseline={setLockedBaseline}
      onClearBaseline={() => setLockedBaseline(null)}
      onRetry={() => setReloadTick((n) => n + 1)}
      onSwitchDemo={() => setDataset("demo")}
      onNavigate={navigateShockHash}
    />
  );
}

export function ShockRunwayView({
  env,
  loading,
  err,
  workspaceDataset,
  isMobile = false,
  incomeStopMonths,
  oneOffYuan,
  fixedCostPct,
  cutCategories,
  lockedBaseline = null,
  onChangeIncomeStopMonths,
  onChangeOneOffYuan,
  onChangeFixedCostPct,
  onToggleCut,
  onClearCuts,
  onApplyPreset,
  onLockBaseline,
  onClearBaseline,
  onRetry,
  onSwitchDemo,
  onNavigate = navigateShockHash,
}: ShockRunwayViewProps) {
  const [drill, setDrill] = useState<DrillState | null>(null);
  const res = env?.data ?? null;
  const isError = Boolean(err || env?.state === "error" || env?.error);
  const isEmpty = !res || env?.state === "empty" || res.state === "empty";
  const isPopulated = Boolean(!(loading && !env) && !isError && isShockPopulatedState(env));
  const isRealMode = isRealShockScope(env, workspaceDataset);

  const shockAnchors = useMemo(() => buildShockPageAnchors(isPopulated), [isPopulated]);
  usePageAnchors(shockAnchors, "shock");

  if (loading && !env) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
        <Skeleton className="h-64" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  if (isError) {
    const errorObj = err ?? new Error(env?.error?.message ?? "压力测试计算失败");
    return <LoadError error={errorObj} onRetry={() => onRetry?.()} />;
  }

  const openEvidenceSheet = () => {
    setDrill({
      title: "压力测试口径与来源证据",
      subtitle: `${env?.formula ?? "plan-shock-v1"} · ${env?.data_scope ?? ""}`,
      body: (
        <div className="flex flex-col gap-4 text-sm">
          {res?.warnings && res.warnings.length > 0 && (
            <div className="rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning">
              <h3 className="mb-1 text-xs font-medium">风险与数据披露</h3>
              <ul className="list-disc space-y-1 pl-4">
                {res.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">计算假设</h3>
            {res?.assumptions && res.assumptions.length > 0 ? (
              <ul className="list-disc space-y-1.5 pl-4 text-xs leading-5 text-foreground">
                {res.assumptions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">暂无可用假设说明</p>
            )}
          </div>
          {res?.coverage?.sources && res.coverage.sources.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">数据来源与覆盖</h3>
              <ul className="divide-y rounded-lg border text-xs">
                {res.coverage.sources.map((s) => (
                  <li key={s.source_id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="font-medium">{s.name}</span>
                    <span className="num text-muted-foreground">
                      {s.coverage_start && s.coverage_end ? `${s.coverage_start} ~ ${s.coverage_end}` : s.status}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ),
      evidence: (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="font-mono">formula: {env?.formula ?? "plan-shock-v1"}</span>
          <span className="font-mono">scope: {env?.data_scope ?? "unknown"}</span>
          <span className="num">as_of: {env?.as_of ?? "—"} · state: {env?.state ?? "empty"}</span>
        </div>
      ),
      actions: (
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">仅作推演预览，不会修改账本与目标</span>
          <Button size="sm" variant="outline" className="max-md:h-10" onClick={() => setDrill(null)}>
            关闭
          </Button>
        </div>
      ),
    });
  };

  if (isEmpty) {
    return (
      <div className="flex flex-col gap-4">
        <Card className="p-6" data-testid="shock-empty-state">
          <EmptyState
            variant="unavailable"
            icon={ShieldAlert}
            layout="compact"
            title={isRealMode ? "真实账本暂无足够压力测试数据" : "还没有足够数据 · 无法计算压力测试"}
            description={
              res?.unavailable_cause ??
              (isRealMode
                ? "当前真实账本缺少可动用流动资产（现金/活期账户）或月度收支基线；云枢不会用假设或演示数字替你填空。"
                : "缺少可动用流动资产、刚性月支出或完整来源覆盖；云枢不会用假设或演示数字替你填空。")
            }
          />
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
            <Button
              type="button"
              size="sm"
              variant="default"
              className="max-md:h-10"
              onClick={() => onNavigate("/balance")}
              data-testid="shock-empty-balance-btn"
            >
              <Wallet className="size-4" strokeWidth={1.75} aria-hidden />
              前往资产负债录入账户
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => onNavigate("/goals")}
              data-testid="shock-empty-goals-btn"
            >
              <Target className="size-4" strokeWidth={1.75} aria-hidden />
              去设置月度收支基线
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="max-md:h-10"
              onClick={openEvidenceSheet}
              data-testid="shock-empty-evidence-btn"
            >
              <Info className="size-3.5" aria-hidden />
              查看缺失原因与口径
            </Button>
            {isRealMode && (
              <Button
                type="button"
                size="sm"
                variant="link"
                className="text-xs text-muted-foreground max-md:h-10"
                onClick={() => void onSwitchDemo?.()}
                data-testid="shock-empty-demo-btn"
              >
                切换演示数据预览
              </Button>
            )}
          </div>
        </Card>
        <ChartDetailSheet
          open={drill != null}
          onClose={() => setDrill(null)}
          title={drill?.title ?? ""}
          subtitle={drill?.subtitle}
          evidence={drill?.evidence}
          actions={drill?.actions}
        >
          {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
        </ChartDetailSheet>
      </div>
    );
  }

  const selectedCutItems = res.cuttable_list.filter((c) => c.selected);
  const selectedCutMonthly = selectedCutItems.reduce((s, c) => s + c.monthly_minor, 0);
  const totalCuttableMonthly = res.cuttable_list.reduce((s, c) => s + c.monthly_minor, 0);

  const runwayTone =
    res.runway_months == null
      ? "positive"
      : res.runway_months < 3
        ? "negative"
        : res.runway_months < 6
          ? "warning"
          : "positive";

  const runwayBadgeText =
    res.runway_months == null
      ? "安全缓冲"
      : res.runway_months === 0
        ? "当即见底"
        : res.runway_months < 3
          ? "高风险"
          : res.runway_months < 6
            ? "需预案"
            : "缓冲尚可";

  const isZeroShock = incomeStopMonths === 0 && oneOffYuan === 0 && fixedCostPct === 0;
  const activePreset: ShockPreset | "" =
    isZeroShock && cutCategories.length === 0
      ? "zero"
      : incomeStopMonths === 6 && oneOffYuan === 0 && fixedCostPct === 0
        ? "stop6"
        : incomeStopMonths === 6 && oneOffYuan === SEVERE_ONE_OFF_YUAN && fixedCostPct === SEVERE_FIXED_COST_PCT
          ? "severe"
          : "";

  const presetToggle = (
    <ToggleGroup
      type="single"
      size="sm"
      variant="segmented"
      value={activePreset}
      onValueChange={(v) => v && onApplyPreset?.(v as ShockPreset)}
      aria-label="场景预设"
      className="max-md:w-full max-md:items-stretch"
    >
      <ToggleGroupItem value="zero" data-testid="preset-zero" className={PRESET_ITEM}>
        当前基准
      </ToggleGroupItem>
      <ToggleGroupItem value="stop6" data-testid="preset-stop6" className={PRESET_ITEM}>
        收入中断 6 月
      </ToggleGroupItem>
      <ToggleGroupItem value="severe" data-testid="preset-severe" className={PRESET_ITEM}>
        {/* 手机上在「+」前主动断行（「断收 6 月」/「+ 5 万冲击」），否则三等分后会被截成「…5 万冲 / 击」；
            外层单个 span 让桌面仍是同一行内联文本（空格保留），版面不变 */}
        <span>
          <span className="max-md:block">断收 6 月</span> <span className="max-md:block">+ 5 万冲击</span>
        </span>
      </ToggleGroupItem>
    </ToggleGroup>
  );
  const resetButton = (
    <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => onApplyPreset?.("zero")} aria-label="重置全部参数">
      <RotateCcw className="size-4" strokeWidth={1.75} aria-hidden />
      重置
    </Button>
  );

  return (
    <div className="flex flex-col gap-4" data-testid="shock-runway-page">
      {/* 顶部精简预设行（唯一 h1 与演示胶囊收敛在 App 顶栏，确保 1100px 窄屏首屏看见滑杆与 24 月走势图）：
          三个预设互斥 → macOS 分段控件；参数被手动拖离任一预设时不高亮任何一段，「重置」独立为幽灵按钮。
          手机（< md）：分段控件 w-fit 且 shrink-0，和「重置」并排在 360px 宽下会横向撑破，
          所以手机走整宽布局——标题 + 重置一行，三段预设等分整宽另起一行（只渲染其中一套）。 */}
      <PageToolbar
        lead={
          isMobile ? (
            <div className="flex flex-col gap-2" data-testid="shock-preset-bar">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-foreground">场景预设</h2>
                {resetButton}
              </div>
              {presetToggle}
            </div>
          ) : (
            <h2 className="text-sm font-semibold text-foreground">场景预设</h2>
          )
        }
        actions={
          isMobile ? undefined : (
            <>
              {presetToggle}
              {resetButton}
            </>
          )
        }
      />

      {isRealMode && (
        <div
          data-testid="shock-real-banner"
          className="flex flex-col gap-2.5 rounded-xl border border-info/30 bg-info-bg/60 px-4 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="border-info/40 bg-background text-[11px] font-medium text-info-text">
                <Database className="size-3" strokeWidth={1.75} aria-hidden />
                实时账本测算
              </Badge>
              <span className="font-medium text-foreground">
                真实账户流动资产 · 负债月供 · 收支基线 / 近 6 个月净支出
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <span className="num">
                基准日 {env?.as_of ? env.as_of.slice(0, 10) : "—"} · 覆盖 {res.coverage.covered_days} 天
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-info-text hover:text-info-text max-md:h-8"
                onClick={openEvidenceSheet}
                data-testid="shock-real-banner-evidence-btn"
              >
                口径详情
              </Button>
            </div>
          </div>

          {res.coverage.sources.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground" data-testid="shock-real-sources">
              <span>接入来源：</span>
              {dedupeCoverageSources(res.coverage.sources).map((s) => (
                <Badge key={s.key} variant="outline" className="bg-background text-[11px] font-normal text-foreground">
                  {s.label}
                </Badge>
              ))}
            </div>
          )}

          {res.warnings.length > 0 && (
            <div
              data-testid="shock-real-warnings"
              className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-bg px-3 py-2 text-xs text-warning"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <ul className="list-disc space-y-0.5 pl-4 leading-5">
                {res.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* 四项核心 KPI：统一发丝线容器（p-4），消除卡片墙并在首屏保留滑杆与走势图 */}
      {/* 手机（< 640）：四格排成 2×2（原先纵向堆叠 ≈ 610px，占满一屏才见到滑杆）；大数字降到 20px 以免 147px 宽的格子放不下「24 月内无」 */}
      <div id="shock-kpi" className="scroll-mt-24">
        <KpiStrip columns={4} className="max-sm:grid-cols-2" aria-live="polite" aria-atomic="false" data-testid="shock-kpi-strip">
          <KpiCell
            className="border-b sm:border-r xl:border-b-0 max-sm:border-r"
            label="资金可撑月数"
            icon={<Clock className="size-4" strokeWidth={1.75} aria-hidden />}
            value={
              <span className="max-sm:text-xl">
                <AnimatedNumber value={res.runway_months} format={n => n.toFixed(1)} nullText="未耗尽" />
              </span>
            }
            unit={res.runway_months != null ? "个月" : undefined}
            badge={
              <span
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium",
                  runwayTone === "positive" && "bg-positive-bg text-positive",
                  runwayTone === "warning" && "bg-warning-bg text-warning",
                  runwayTone === "negative" && "bg-negative-bg text-negative",
                )}
              >
                {runwayBadgeText}
              </span>
            }
            conclusion={
              res.depletion_note
                ? res.depletion_note
                : res.runway_months === 0
                  ? "可动用流动资产已被一次性冲击耗尽"
                  : `当前冲击下可支撑约 ${res.runway_months?.toFixed(1)} 个月`
            }
            footnote={
              incomeStopMonths > 0
                ? `前 ${incomeStopMonths} 个月按刚性月支出消耗，之后恢复收入与常规支出`
                : "收入未中断，按常规收支差额评估"
            }
          />

          <KpiCell
            className="border-b xl:border-r xl:border-b-0"
            label="预计见底日期"
            icon={<CalendarClock className="size-4" strokeWidth={1.75} aria-hidden />}
            value={<span className="max-sm:text-xl">{res.depletion_date ?? "24 月内无"}</span>}
            badge={
              res.depletion_date ? (
                <Badge variant="outline" className="border-negative/40 text-negative">
                  资金吃紧
                </Badge>
              ) : (
                <Badge variant="outline" className="border-positive/40 text-positive">
                  安全
                </Badge>
              )
            }
            conclusion={
              res.depletion_date
                ? `若不补充资金，预计 ${res.depletion_date} 现金流见底`
                : (res.depletion_note ?? "24 个月内不会见底")
            }
            footnote={`基准日 ${env?.as_of.slice(0, 10) ?? "—"} · 北京时间`}
          />

          <KpiCell
            className="border-b sm:border-r sm:border-b-0 max-sm:border-r max-sm:border-b-0"
            label="月缺口"
            icon={<TrendingDown className="size-4" strokeWidth={1.75} aria-hidden />}
            value={<span className="max-sm:text-xl">{money(res.monthly_gap_minor)}</span>}
            unit="/ 月"
            badge={
              res.monthly_gap_minor > 0 ? (
                <Badge variant="outline" className="border-warning/40 text-warning">
                  净消耗
                </Badge>
              ) : (
                <Badge variant="outline" className="border-positive/40 text-positive">
                  无缺口
                </Badge>
              )
            }
            conclusion={
              incomeStopMonths > 0
                ? `中断期按刚性月支出 ${money(res.rigid_monthly_minor)} 计算`
                : res.monthly_gap_minor === 0
                  ? "收入覆盖支出与月供，无月度缺口"
                  : `恢复后每月净消耗 ${money(res.monthly_gap_minor)}`
            }
            footnote={
              selectedCutItems.length > 0
                ? `已勾选 ${selectedCutItems.length} 项削减（恢复后省 ${money(selectedCutMonthly)}/月）`
                : "勾选下方可削减分类可降低恢复后月缺口"
            }
          />

          <KpiCell
            label="冲击后可动用资产"
            icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden />}
            value={<span className="max-sm:text-xl">{money(res.liquid_minor, "CNY", { whole: true })}</span>}
            badge={
              oneOffYuan > 0 ? (
                <Badge variant="outline" className="num text-negative">
                  −{money(Math.round(oneOffYuan * 100), "CNY", { whole: true })}
                </Badge>
              ) : undefined
            }
            conclusion={`刚性月支出 ${money(res.rigid_monthly_minor)}/月${fixedCostPct > 0 ? `（含 +${fixedCostPct}%）` : ""}`}
            footnote="仅计入可随时动用的流动资产，不含锁定与自用资产"
          />
        </KpiStrip>
      </div>

      {/* 参数滑杆区 + 现金流跑道曲线 */}
      <div className="grid gap-4 xl:grid-cols-5">
        <Section
          id="shock-controls"
          className="xl:col-span-2 scroll-mt-24"
          title="三项压力参数"
          icon={SlidersHorizontal}
          description={isRealMode ? "基于当前账本实时推演，不会修改任何记录" : "基于当前快照实时推演，不会修改任何记录"}
          contentClassName="flex flex-col gap-4"
        >
          {/* 滑杆 1：收入中断 0–12 月 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <label htmlFor="slider-income-stop" className="font-medium">
                收入中断时长
              </label>
              <span className="num font-semibold" data-testid="val-income-stop">
                {incomeStopMonths} 个月
              </span>
            </div>
            <ShockRuler
              id="slider-income-stop"
              testId="shock-ruler-income"
              value={incomeStopMonths}
              max={12}
              step={1}
              presets={[0, 3, 6, 12]}
              onChange={onChangeIncomeStopMonths}
              label="收入中断月数（0 到 12 个月）"
            />
            <div className="num flex justify-between text-[11px] text-muted-foreground">
              <span>0 月（无中断）</span>
              <span>6 月</span>
              <span>12 月</span>
            </div>
          </div>

          {/* 滑杆 2：一次性支出 0–200,000 元 */}
          <div className="flex flex-col gap-2 border-t pt-4">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <label htmlFor="slider-one-off" className="font-medium">
                一次性大额支出
              </label>
              <span className="num font-semibold" data-testid="val-one-off">
                {money(Math.round(oneOffYuan * 100), "CNY", { whole: true })}
              </span>
            </div>
            <ShockRuler
              id="slider-one-off"
              testId="shock-ruler-one-off"
              value={oneOffYuan}
              max={MAX_ONE_OFF_YUAN}
              step={5000}
              presets={[0, SEVERE_ONE_OFF_YUAN]}
              onChange={onChangeOneOffYuan}
              label="一次性支出（0 到 200,000 元）"
            />
            <div className="num flex justify-between text-[11px] text-muted-foreground">
              <span>¥0</span>
              <span>¥100,000</span>
              <span>¥200,000</span>
            </div>
          </div>

          {/* 滑杆 3：固定成本上涨 0–50% */}
          <div className="flex flex-col gap-2 border-t pt-4">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <label htmlFor="slider-fixed-pct" className="font-medium">
                固定成本上涨
              </label>
              <span className="num font-semibold" data-testid="val-fixed-pct">
                +{fixedCostPct}%
              </span>
            </div>
            <ShockRuler
              id="slider-fixed-pct"
              value={fixedCostPct}
              max={50}
              step={1}
              presets={[0, SEVERE_FIXED_COST_PCT]}
              onChange={onChangeFixedCostPct}
              label="固定成本上涨百分比（0 到 50%）"
            />
            <div className="num flex justify-between text-[11px] text-muted-foreground">
              <span>0%</span>
              <span>+25%</span>
              <span>+50%</span>
            </div>
          </div>

          <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">当前组合：</span>
            断收 <span className="num font-medium text-foreground">{incomeStopMonths}</span> 月 · 一次性{" "}
            <span className="num font-medium text-foreground">{money(Math.round(oneOffYuan * 100), "CNY", { whole: true })}</span> · 刚性上浮{" "}
            <span className="num font-medium text-foreground">+{fixedCostPct}%</span> · 勾选削减{" "}
            <span className="num font-medium text-foreground">{selectedCutItems.length}</span> 项
          </div>
        </Section>

        <Section
          id="shock-trajectory"
          className="xl:col-span-3 scroll-mt-24"
          title="未来 24 个月可动用资产走势"
          icon={ShieldAlert}
          description="按当前流动资产与刚性月支出推演；收入恢复后若不再净消耗则保守持平，不假设额外结余或投资收益"
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              {lockedBaseline ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onClearBaseline?.()}
                  data-testid="shock-clear-baseline-btn"
                >
                  清除基准对比
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onLockBaseline?.({
                      label: `断收${incomeStopMonths}月`,
                      points: buildShockTrajectory(res, incomeStopMonths),
                      runwayMonths: res.runway_months ?? null,
                      liquidMinor: res.liquid_minor,
                    })
                  }
                  data-testid="shock-lock-baseline-btn"
                >
                  锁定当前方案为基准
                </Button>
              )}
              {!isMobile && (
                <Button size="sm" variant="outline" onClick={openEvidenceSheet}>
                  查看假设与证据
                </Button>
              )}
            </div>
          }
          contentClassName="max-md:flex max-md:flex-col max-md:gap-3"
        >
          {lockedBaseline && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/20 px-2.5 py-1.5 text-xs">
              <span className="font-medium text-foreground">对比基准：{lockedBaseline.label}</span>
              <span className="num text-muted-foreground">
                起始流动资产差异 {money(res.liquid_minor - lockedBaseline.liquidMinor, "CNY", { whole: true, sign: true })}
                {res.runway_months != null && lockedBaseline.runwayMonths != null
                  ? ` · 可撑月数 ${res.runway_months - lockedBaseline.runwayMonths >= 0 ? "+" : ""}${(res.runway_months - lockedBaseline.runwayMonths).toFixed(1)} 月`
                  : ""}
              </span>
            </div>
          )}
          <ShockRunwayChart
            result={res}
            incomeStopMonths={incomeStopMonths}
            baseline={lockedBaseline}
            height={250}
            onSelectPoint={(pt) => {
              const rows = buildShockTrajectory(res, incomeStopMonths).slice(0, 13);
              setDrill({
                title: `逐月余额变化 · ${pt.month === 0 ? "起始点" : `第 ${pt.month} 个月`}`,
                subtitle: `当前节点余额 ${money(pt.liquid_minor, "CNY", { whole: true })} · 公式 ${env?.formula ?? "plan-shock-v1"}`,
                body: (
                  <div className="flex flex-col gap-3">
                    <p className="text-xs text-muted-foreground">
                      展示前 12 个月末的保守剩余流动资产（扣除一次性支出 {money(Math.round(oneOffYuan * 100), "CNY", { whole: true })}，中断期按刚性月支出 {money(res.rigid_monthly_minor)}/月）。
                    </p>
                    <div className="divide-y rounded-lg border text-sm">
                      {rows.map((r) => (
                        <div
                          key={r.month}
                          className={cn(
                            "flex items-center justify-between px-3 py-2",
                            r.month === pt.month && "bg-muted/60 font-medium",
                          )}
                        >
                          <span className="num">{r.month === 0 ? "现在（M0）" : `第 ${r.month} 个月`}</span>
                          <span className={cn("num", r.liquid_minor === 0 && "text-negative")}>
                            {money(r.liquid_minor, "CNY", { whole: true })}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ),
                evidence: (
                  <p className="text-xs text-muted-foreground">
                    PlannerEnvelope.PreviewShockRunway · {env?.data_scope} · 刚性支出 {money(res.rigid_monthly_minor)}/月
                  </p>
                ),
                actions: (
                  <div className="flex w-full items-center justify-between gap-2">
                    <Button size="sm" variant="outline" className="max-md:h-10" onClick={openEvidenceSheet}>
                      打开完整假设与来源
                    </Button>
                    <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDrill(null)}>
                      关闭
                    </Button>
                  </div>
                ),
              });
            }}
          />
          {isMobile && (
            <Button size="sm" variant="outline" className="self-start max-md:h-10" onClick={openEvidenceSheet}>
              查看假设与证据
            </Button>
          )}
        </Section>
      </div>

      {/* 下半区：可削减清单（可勾选） + 可推迟目标与诚实披露 */}
      <div id="shock-levers" className="grid gap-4 scroll-mt-24 xl:grid-cols-2">
        <Section
          title="可削减支出清单"
          icon={Scissors}
          description="按近 6 个完整月已确认支出估算，勾选后实时重算；主要改善收入恢复后的月度现金流"
          action={
            <span className="num text-xs text-muted-foreground">
              已选 <strong className="font-medium text-foreground">{selectedCutItems.length}</strong>/{res.cuttable_list.length} · 省{" "}
              <strong className="font-medium text-positive">{money(selectedCutMonthly)}</strong>/月
            </span>
          }
          contentClassName="flex flex-col gap-2"
        >
          {res.cuttable_list.length === 0 ? (
            <EmptyState
              variant="zero"
              layout="compact"
              title="还没有可削减分类 · 按常规刚性支出估算"
              description="近 6 个完整月里没有可识别的非刚性分类支出。"
            />
          ) : (
            <>
              <ul className="divide-y rounded-lg border" data-testid="cuttable-list">
                {res.cuttable_list.map((item) => (
                  <CuttableRow key={item.category} item={item} onToggle={() => onToggleCut?.(item.category)} />
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
                <span className="num">全部可削减潜力合计 {money(totalCuttableMonthly)}/月（不保证每笔均可随时停掉）</span>
                {selectedCutItems.length > 0 && (
                  <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => onClearCuts?.()}>
                    清空勾选
                  </Button>
                )}
              </div>
            </>
          )}
        </Section>

        <div className="flex flex-col gap-4">
          <Section
            title="可推迟目标"
            icon={Target}
            description="仅列出未设固定截止日且允许延后的目标，可在冲击期暂缓储蓄"
            action={
              <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => onNavigate("/goals")}>
                去目标页
                <ChevronRight className="size-3.5" aria-hidden />
              </Button>
            }
          >
            {res.deferrable_goals.length === 0 ? (
              <EmptyState
                variant="zero"
                layout="compact"
                title="没有可推迟目标 · 全部为固定死线"
                description="当前全部目标都是固定死线，或尚未设置可延后月数。"
              />
            ) : (
              <ul className="divide-y rounded-lg border" data-testid="deferrable-goals">
                {res.deferrable_goals.map((name) => (
                  <li key={name} className="flex items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2.5 text-sm max-md:min-h-12 max-md:flex-wrap">
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <Target className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                      {name}
                    </span>
                    <Badge variant="outline" className="shrink-0 text-xs font-normal whitespace-nowrap text-muted-foreground">
                      冲击期可暂缓
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section
            id="shock-evidence"
            className="scroll-mt-24"
            title="口径与覆盖摘要"
            icon={Info}
            description={`${isRealMode ? "真实账本口径 · " : "演示快照口径 · "}覆盖 ${res.coverage.covered_days} 天 · ${res.coverage.missing_ranges.length > 0 ? `存在 ${res.coverage.missing_ranges.length} 段来源缺口` : "近 6 个完整月回溯无缺口"}`}
            action={
              <Button size="sm" variant="outline" className="max-md:h-10" onClick={openEvidenceSheet}>
                完整假设与证据（{res.assumptions.length}）
              </Button>
            }
          >
            <div className="flex flex-col gap-2 text-xs text-muted-foreground">
              {res.assumptions.slice(0, 3).map((a) => (
                <p key={a} className="leading-5">
                  · {a}
                </p>
              ))}
              {res.warnings.length > 0 && (
                <ul
                  data-testid="shock-evidence-warnings"
                  className="space-y-1 rounded-lg border border-warning/30 bg-warning-bg/70 px-3 py-2 text-warning"
                >
                  {res.warnings.map((w) => (
                    <li key={w} className="leading-5">
                      注：{w}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>
        </div>
      </div>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
        actions={drill?.actions}
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </div>
  );
}

function CuttableRow({ item, onToggle }: { item: Cuttable; onToggle: () => void }) {
  const effectText = item.prevents_depletion
    ? "勾选后可避免见底"
    : item.runway_extension_months != null && item.runway_extension_months > 0
      ? `可多撑 +${item.runway_extension_months.toFixed(1)} 月`
      : "恢复后减少月支出";

  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={item.selected}
        onClick={onToggle}
        data-testid={`cut-${item.category}`}
        className={cn(
          "flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/50",
          item.selected && "bg-muted/40",
        )}
      >
        <span className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "grid size-4 shrink-0 place-items-center rounded border transition-colors",
              item.selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-muted-foreground/40 bg-background",
            )}
            aria-hidden
          >
            {item.selected && <Check className="size-3" strokeWidth={2.5} />}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium">{item.label}</span>
            <span className="text-xs text-muted-foreground">{effectText}</span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2 max-md:flex-col-reverse max-md:items-end max-md:gap-1">
          {item.selected && (
            <Badge variant="outline" className="border-positive/40 bg-positive-bg text-[11px] text-positive">
              已计入削减
            </Badge>
          )}
          <span className="num text-sm font-semibold whitespace-nowrap">−{money(item.monthly_minor)}/月</span>
        </span>
      </button>
    </li>
  );
}
