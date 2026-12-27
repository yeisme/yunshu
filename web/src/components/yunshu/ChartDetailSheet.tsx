import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Info,
  ShieldCheck,
  AlertTriangle,
  BarChart3,
  Database,
} from "@/lib/ink-icons";
import { Maximize2, Minimize2, PanelRight, PictureInPicture2, Pin, PinOff, type LucideIcon } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  type OverlayWidthTier,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import {
  InspectorCollectorCard,
  type InspectorCollectorFact,
  type InspectorCollectorSpecRow,
} from "@/components/yunshu/InspectorCollectorCard";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import { resolveCategoryTokens } from "@/lib/category-palette";
import { useIsMobile } from "@/lib/use-mobile";
import {
  publishDockedInspectorWidth,
  useWideViewport,
  useWorkspaceLayoutPrefs,
} from "@/lib/workspace-layout";
import { cn } from "@/lib/utils";

export type InspectorMode = "docked" | "floating";

export interface InspectorPrefs {
  mode: InspectorMode;
  widthPx: number | null;
}

export const INSPECTOR_MIN_WIDTH = 400;
export const INSPECTOR_MAX_WIDTH = 920;
export const INSPECTOR_WIDE_WIDTH = 680;
export const INSPECTOR_FLOATING_DEFAULT_WIDTH = 760;

const STORAGE_MODE_KEY = "yunshu.inspector.mode";
const STORAGE_WIDTH_KEY = "yunshu.inspector.widthPx";
const EVENT_INSPECTOR_PREFS = "yunshu:inspector-prefs";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function notifyPrefsChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(EVENT_INSPECTOR_PREFS));
  }
}

/** 将侧边栏宽度限制在 [400, 920] 像素区间。 */
export function clampInspectorWidth(px: number): number {
  if (!Number.isFinite(px)) return INSPECTOR_MIN_WIDTH;
  return Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, Math.round(px)));
}

/** 读取持久化的检视器模式与宽度偏好，空存储默认 { mode: "docked", widthPx: null }。 */
export function readInspectorPrefs(storage?: Pick<Storage, "getItem"> | null): InspectorPrefs {
  const store =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? (() => {
            try {
              return window.localStorage;
            } catch {
              return null;
            }
          })()
        : null;
  if (!store) return { mode: "docked", widthPx: null };
  try {
    const rawMode = store.getItem(STORAGE_MODE_KEY);
    const mode: InspectorMode = rawMode === "floating" ? "floating" : "docked";
    const rawWidth = store.getItem(STORAGE_WIDTH_KEY);
    if (rawWidth == null || rawWidth.trim() === "") {
      return { mode, widthPx: null };
    }
    const parsed = Number(rawWidth);
    const widthPx = Number.isFinite(parsed) && parsed > 0 ? clampInspectorWidth(parsed) : null;
    return { mode, widthPx };
  } catch {
    return { mode: "docked", widthPx: null };
  }
}

/** 持久化自定义宽度（传 null 恢复默认宽度）。 */
export function writeInspectorWidth(
  px: number | null,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): number | null {
  const store = storage !== undefined ? storage : resolveStorage();
  if (px == null || !Number.isFinite(px)) {
    try {
      store?.removeItem(STORAGE_WIDTH_KEY);
    } catch {
      // 隐私模式静默忽略
    }
    notifyPrefsChanged();
    return null;
  }
  const clamped = clampInspectorWidth(px);
  try {
    store?.setItem(STORAGE_WIDTH_KEY, String(clamped));
  } catch {
    // 隐私模式静默忽略
  }
  notifyPrefsChanged();
  return clamped;
}

/** 持久化检视器停靠/悬浮模式。 */
export function writeInspectorMode(
  mode: InspectorMode,
  storage?: Pick<Storage, "setItem"> | null,
): InspectorMode {
  const next: InspectorMode = mode === "floating" ? "floating" : "docked";
  const store = storage !== undefined ? storage : resolveStorage();
  try {
    store?.setItem(STORAGE_MODE_KEY, next);
  } catch {
    // 隐私模式静默忽略
  }
  notifyPrefsChanged();
  return next;
}

export interface ChartDrilldownBreakdownItem {
  label: string;
  value: string;
  tone?: "default" | "positive" | "negative" | "warning" | "muted";
  categoryId?: string;
  merchant?: string;
  icon?: LucideIcon;
  deltaLabel?: string;
  deltaTone?: "positive" | "negative" | "warning" | "muted";
}

export type ChartPointStatus =
  | "observed"
  | "open"
  | "no_record"
  | "future"
  | "gap"
  | "partial"
  | "unavailable";

export interface ChartDrilldownPayload<T = unknown> {
  /** 图表标识 */
  chartId?: string;
  /** 标题（如日期、月份、商户、目标名） */
  title: string;
  /** 时间标签（如 2026-11-30、2026-11、第 3 月） */
  time: string;
  /** 主数值可读文本（未知或缺口显示 "—"） */
  value: string;
  /** 原始数值（分或标量，null 表示未知/缺口） */
  rawValue?: number | null;
  /** 单位（如 元、元/月、%） */
  unit?: string;
  /** 数据来源（如 Ledger.Entries · 已确认） */
  source: string;
  /** 数据状态 */
  status: ChartPointStatus;
  /** 状态中文说明 */
  statusLabel: string;
  /** 补充说明（笔数、缺口原因、share_bp 等） */
  note?: string;
  /** 细分构成列表 */
  breakdown?: ChartDrilldownBreakdownItem[];
  /** 公式 / 审计标记 */
  formula?: string;
  /** 原始数据项 */
  raw: T;
}

export type ChartPointSelectHandler<T = unknown> = (
  index: number,
  payload: ChartDrilldownPayload<T>,
) => void;

export interface ChartDetailCollectorProps {
  /** 顶部左侧发丝轨眉标（如「支出分类 · 排名 #5」） */
  kicker?: string;
  /** 卡片标目（未传时复用 Sheet title） */
  title?: string;
  subtitle?: string;
  /** 正面核心财务主数（传入时呈现财务标本卡排版） */
  primaryValue?: string;
  /** 核心主数辅助说明 */
  primarySub?: string;
  /** 正面底部发丝分隔的精炼事实读数（最多 3 项） */
  facts?: readonly InspectorCollectorFact[];
  backSummary?: string;
  backMeta?: string;
  /** 背面手表保修卡式发丝线规格表 */
  backSpecs?: readonly InspectorCollectorSpecRow[];
}

export interface ChartDetailSheetProps {
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  title?: string;
  subtitle?: string;
  /** 可选头部前置视觉标识（如品牌图标或分类图标） */
  headerLeading?: ReactNode;
  /** 可选顶部 3D 翻面财务标本卡扩展数据（传入主数与规格表，避免重复顶栏标题） */
  collector?: ChartDetailCollectorProps;
  /** 独立小票已有摘要和可翻阅的凭据背面，无需再插入一张空白摘要。 */
  hideCollector?: boolean;
  /** 可选顶部 Hero 横幅插槽（品牌色金额卡 / 摘要横幅，与头部柔光自然衔接） */
  hero?: ReactNode;
  /** 可选头部微醺品牌色 token（如 OKLCH 品牌主色），仅做极轻表面晕染，不写死渐变 */
  heroWashColor?: string;
  /** 抽屉宽度三档：sm=384px（确认类） / md=448px（详情，默认） / lg=640px（复杂表单/月报） */
  size?: OverlayWidthTier;
  /** 点击遮罩是否允许关闭（详情类默认 true；高风险确认类传 false） */
  dismissible?: boolean;
  /** 通用图表下钻载荷：未传自定义 children 时自动渲染结构化明细 */
  payload?: ChartDrilldownPayload | null;
  children?: ReactNode;
  /** 来源与审计信息（默认折叠展示，避免技术标识抢占阅读视野） */
  evidence?: ReactNode;
  /** 折叠态下的人话摘要（如「已核验 1 条来源 · 第 2 版」） */
  evidenceSummary?: string;
  /** 是否隐藏默认底部来源折叠区（当自定义 children 内部自行承载来源折叠时使用） */
  hideEvidenceSection?: boolean;
  /** 连续步进导航（← / → 在同图表数据点间切换，忽略输入框焦点） */
  navigation?: {
    index: number;
    total: number;
    prevLabel?: string;
    nextLabel?: string;
    onPrev: () => void;
    onNext: () => void;
  };
  /** 底部操作栏（向后兼容旧属性；若同时传入 footer 则优先渲染 footer） */
  actions?: ReactNode;
  /** 可选毛玻璃吸底操作栏插槽（优先于 actions） */
  footer?: ReactNode;
  className?: string;
}

const STATUS_BADGE_STYLE: Record<ChartPointStatus, string> = {
  observed: "border-border bg-muted/50 text-foreground",
  open: "border-[var(--series-accent)]/40 bg-[color-mix(in_oklab,var(--series-accent)_12%,transparent)] text-[var(--series-accent)]",
  no_record: "border-border bg-muted/40 text-muted-foreground",
  future: "border-dashed border-border bg-transparent text-muted-foreground",
  gap: "border-dashed border-warning/60 bg-[var(--state-warning-bg)] text-warning",
  partial: "border-dashed border-warning/60 bg-[var(--state-warning-bg)] text-warning",
  unavailable: "border-border bg-muted/40 text-muted-foreground",
};

const BREAKDOWN_TONE: Record<NonNullable<ChartDrilldownBreakdownItem["tone"]>, string> = {
  default: "text-foreground",
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  muted: "text-muted-foreground",
};

const DELTA_PILL_TONE: Record<NonNullable<ChartDrilldownBreakdownItem["deltaTone"]>, string> = {
  positive: "border-positive/25 bg-positive-bg text-positive",
  negative: "border-negative/25 bg-negative-bg text-negative",
  warning: "border-warning/30 bg-warning-bg text-warning",
  muted: "border-border bg-muted/60 text-muted-foreground",
};

const DEFAULT_TIER_WIDTH: Record<OverlayWidthTier, number> = {
  sm: 384,
  md: 448,
  lg: 640,
};

function parseComparableMagnitude(raw: string): number | null {
  const cleaned = raw.replace(/[¥￥,\s%]/g, "").replace(/^[+−-]/, "");
  const m = cleaned.match(/^\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// The caller clears its selection immediately. Keep the last page inside Radix's
// exit animation so the sheet doesn't collapse into the fallback title/footer.
const SheetPage = memo(
  function SheetPage({ children }: { open: boolean; children: ReactNode }) { return <>{children}</>; },
  (_, next) => !next.open,
);

/** Shared right-side / floating / mobile-bottom drilldown surface for chart and summary interactions. */
export function ChartDetailSheet({
  open,
  onClose,
  onClosed,
  title,
  subtitle,
  headerLeading,
  collector,
  hideCollector = false,
  hero,
  heroWashColor,
  size = "md",
  dismissible = true,
  payload,
  children,
  evidence,
  evidenceSummary,
  hideEvidenceSection = false,
  navigation,
  actions,
  footer,
  className,
}: ChartDetailSheetProps) {
  const isMobile = useIsMobile();
  const isWideViewport = useWideViewport();
  const [layoutPrefs, updateLayoutPrefs] = useWorkspaceLayoutPrefs();
  const dockInstanceId = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [prefs, setPrefs] = useState<InspectorPrefs>(() => readInspectorPrefs());
  const [resizing, setResizing] = useState(false);
  const [floatingOffset, setFloatingOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [draggingFloating, setDraggingFloating] = useState(false);

  useEffect(() => {
    const syncPrefs = () => setPrefs(readInspectorPrefs());
    window.addEventListener(EVENT_INSPECTOR_PREFS, syncPrefs);
    return () => window.removeEventListener(EVENT_INSPECTOR_PREFS, syncPrefs);
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setEvidenceOpen(false);
      setPrefs(readInspectorPrefs());
      setFloatingOffset({ x: 0, y: 0 });
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open || !navigation || navigation.total <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && navigation.index > 0) {
        e.preventDefault();
        navigation.onPrev();
      } else if (e.key === "ArrowRight" && navigation.index < navigation.total - 1) {
        e.preventDefault();
        navigation.onNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, navigation]);

  const isFloating = !isMobile && prefs.mode === "floating";
  const sheetSide = isMobile ? "bottom" : "right";
  const activeCustomWidthPx = isMobile ? null : prefs.widthPx;
  const isWideOrCustom = prefs.widthPx != null;
  const sideBySideActive =
    open && !isMobile && !isFloating && dismissible && isWideViewport && layoutPrefs.inspectorSideBySide;
  const effectiveDockWidth = activeCustomWidthPx ?? DEFAULT_TIER_WIDTH[size];

  useEffect(() => {
    if (sideBySideActive) {
      publishDockedInspectorWidth(dockInstanceId, effectiveDockWidth);
    } else {
      publishDockedInspectorWidth(dockInstanceId, null);
    }
    return () => {
      publishDockedInspectorWidth(dockInstanceId, null);
    };
  }, [sideBySideActive, dockInstanceId, effectiveDockWidth]);

  const handleToggleWidth = () => {
    if (isWideOrCustom) {
      const next = writeInspectorWidth(null);
      setPrefs((prev) => ({ ...prev, widthPx: next }));
    } else {
      const next = writeInspectorWidth(INSPECTOR_WIDE_WIDTH);
      setPrefs((prev) => ({ ...prev, widthPx: next }));
    }
  };

  const handleToggleMode = () => {
    const nextMode: InspectorMode = prefs.mode === "floating" ? "docked" : "floating";
    writeInspectorMode(nextMode);
    setPrefs((prev) => ({ ...prev, mode: nextMode }));
    setFloatingOffset({ x: 0, y: 0 });
  };

  const handleResetWidth = () => {
    const next = writeInspectorWidth(null);
    setPrefs((prev) => ({ ...prev, widthPx: next }));
  };

  const handleResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isMobile || isFloating) return;
    e.preventDefault();
    const startX = e.clientX;
    const measuredWidth = contentRef.current?.getBoundingClientRect().width;
    const startWidth = measuredWidth && measuredWidth > 0 ? measuredWidth : (prefs.widthPx ?? DEFAULT_TIER_WIDTH[size]);
    let latestWidth = clampInspectorWidth(startWidth);
    setResizing(true);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = startX - moveEvent.clientX;
      latestWidth = clampInspectorWidth(startWidth + deltaX);
      setPrefs((prev) => ({ ...prev, widthPx: latestWidth }));
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      setResizing(false);
      writeInspectorWidth(latestWidth);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const handleFloatingHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isFloating || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [role='button']")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = floatingOffset;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    const maxDx = Math.max(120, Math.floor(vw / 2 - 120));
    const maxDy = Math.max(80, Math.floor(vh / 2 - 100));
    setDraggingFloating(true);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const nextX = Math.max(-maxDx, Math.min(maxDx, origin.x + (moveEvent.clientX - startX)));
      const nextY = Math.max(-maxDy, Math.min(maxDy, origin.y + (moveEvent.clientY - startY)));
      setFloatingOffset({ x: nextX, y: nextY });
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      setDraggingFloating(false);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const resolvedTitle = title || payload?.title || "数据明细";
  const resolvedSubtitle =
    subtitle ?? (payload ? [payload.time, payload.statusLabel].filter(Boolean).join(" · ") : undefined);

  const isMissingData = payload?.status === "gap" || payload?.status === "unavailable";

  const breakdownMagnitudes = (payload?.breakdown ?? []).map((item) => parseComparableMagnitude(item.value));
  const breakdownTotal = breakdownMagnitudes.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const showBreakdownBars =
    (payload?.breakdown?.length ?? 0) >= 2 &&
    breakdownTotal > 0 &&
    breakdownMagnitudes.filter((n) => n != null).length >= 2;

  const genericBody = payload ? (
    <div className="flex flex-col gap-3.5">
      <div className="ys-inspector-section flex items-start justify-between gap-3 p-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <BarChart3 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {payload.unit ? `数值（单位：${payload.unit}）` : "数值"}
          </span>
          <span
            className={cn(
              "num text-3xl leading-tight font-semibold tracking-tight",
              isMissingData && "text-warning",
            )}
          >
            {isMissingData ? "—" : payload.value}
          </span>
          {isMissingData && (
            <span className="text-xs text-warning">无数据，非 0（来源未覆盖或缺失）</span>
          )}
        </div>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
            STATUS_BADGE_STYLE[payload.status],
          )}
        >
          {isMissingData ? (
            <AlertTriangle className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          )}
          {payload.statusLabel}
        </span>
      </div>

      <dl className="ys-inspector-section grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 p-4 text-sm">
        <dt className="flex items-center gap-1.5 text-muted-foreground">
          <CalendarDays className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          时间
        </dt>
        <dd className="num text-right font-medium">{payload.time || "—"}</dd>
        <dt className="flex items-center gap-1.5 text-muted-foreground">
          <Database className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          数据来源
        </dt>
        <dd className="text-right text-xs leading-5">{payload.source || "本地账本"}</dd>
        {payload.note && (
          <>
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <Info className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              说明
            </dt>
            <dd className="text-right text-xs leading-5 text-muted-foreground">{payload.note}</dd>
          </>
        )}
      </dl>

      {payload.breakdown && payload.breakdown.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <BarChart3 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            构成与明细
          </h3>
          <ul className="ys-inspector-section divide-y divide-border-hairline text-sm">
            {payload.breakdown.map((item, idx) => {
              const mag = breakdownMagnitudes[idx];
              const pct = showBreakdownBars && mag != null ? Math.min(100, Math.round((mag / breakdownTotal) * 100)) : null;
              const barColor = item.categoryId
                ? resolveCategoryTokens(item.categoryId).color
                : idx === 0
                  ? "var(--series-accent)"
                  : "var(--series-3)";
              const iconTone =
                item.tone === "positive"
                  ? "positive"
                  : item.tone === "negative"
                    ? "negative"
                    : item.tone === "warning"
                      ? "warning"
                      : "neutral";
              return (
                <li key={`${item.label}-${idx}`} className="flex flex-col gap-1.5 px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2.5">
                    <span className="flex min-w-0 items-center gap-2">
                      {item.categoryId ? (
                        <CategoryIconBadge categoryId={item.categoryId} size="sm" />
                      ) : item.merchant ? (
                        <BrandIcon merchant={item.merchant} size="sm" decorative />
                      ) : item.icon ? (
                        <YunshuIcon icon={item.icon} size="sm" tone={iconTone} decorative />
                      ) : null}
                      <span className="min-w-0 truncate text-muted-foreground">{item.label}</span>
                      {item.deltaLabel ? (
                        <span
                          className={cn(
                            "num shrink-0 rounded-full border px-1.5 py-0 text-2xs font-medium",
                            DELTA_PILL_TONE[item.deltaTone ?? "muted"],
                          )}
                        >
                          {item.deltaLabel}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "num shrink-0 font-medium",
                        BREAKDOWN_TONE[item.tone ?? "default"],
                      )}
                    >
                      {item.value}
                    </span>
                  </div>
                  {pct != null && (
                    <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{
                          width: `${Math.max(4, pct)}%`,
                          backgroundColor: barColor,
                        }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">暂无明细数据</p>
  );

  const resolvedEvidence =
    evidence ??
    (payload ? (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>
          {payload.source || "本地账本"} · {payload.statusLabel}
        </p>
        {payload.formula && <p className="font-mono text-2xs">计算口径：{payload.formula}</p>}
      </div>
    ) : undefined);

  const resolvedEvidenceSummary =
    evidenceSummary ?? (payload ? `数据核验 · ${payload.statusLabel}` : "来源与核验信息");

  const resolvedFooter =
    footer ??
    actions ?? (
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-2xs text-muted-foreground">
          按 <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-2xs">Esc</kbd> 关闭
        </span>
        <Button size="sm" variant="outline" onClick={onClose}>
          关闭
        </Button>
      </div>
    );

  const headerWashStyle: CSSProperties | undefined = heroWashColor
    ? {
        backgroundColor: `color-mix(in oklab, ${heroWashColor} 7%, var(--popover))`,
      }
    : hero
      ? {
          backgroundColor: "color-mix(in oklab, var(--primary) 5%, var(--popover))",
        }
      : undefined;

  const collectorKicker = collector?.kicker ?? (payload?.time || undefined);
  const collectorTitle = collector?.title ?? resolvedTitle;
  const collectorSubtitle = collector?.subtitle ?? (payload ? payload.note : resolvedSubtitle);
  const collectorPrimaryValue =
    collector?.primaryValue ?? (payload ? (isMissingData ? "—" : payload.value) : undefined);
  const collectorPrimarySub =
    collector?.primarySub ??
    (payload
      ? [payload.unit ? `单位：${payload.unit}` : null, payload.statusLabel].filter(Boolean).join(" · ")
      : undefined);
  const collectorBackSpecs: readonly InspectorCollectorSpecRow[] | undefined =
    collector?.backSpecs ??
    (payload
      ? [
          { label: "时间", value: payload.time || "—", mono: true },
          { label: "状态", value: payload.statusLabel },
          { label: "来源", value: payload.source || "本地账本" },
          ...(payload.formula ? [{ label: "口径", value: payload.formula, mono: true }] : []),
        ]
      : undefined);

  return (
    <Sheet
      open={open}
      modal={!sideBySideActive}
      onOpenChange={(next) => {
        if (!next && open) onClose();
      }}
    >
      <SheetContent
        ref={contentRef}
        inert={!open}
        side={sheetSide}
        size={size}
        customWidthPx={activeCustomWidthPx}
        floating={isFloating}
        floatingOffset={floatingOffset}
        hideOverlay={sideBySideActive}
        data-side-by-side={sideBySideActive ? "true" : undefined}
        preventOutsideClose={!dismissible}
        className={cn("gap-0", resizing && "transition-none", className)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) target.focus();
            else document.getElementById("main")?.focus();
            onClosed?.();
          }, 0);
        }}
      >
        <SheetPage open={open}>
        {/* 桌面贴靠模式左侧 6px 拖拽调节条（400–920px，双击恢复默认宽度） */}
        {!isMobile && !isFloating && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖拽调整侧边栏宽度，双击恢复默认"
            data-testid="sheet-resize-handle"
            onDoubleClick={handleResetWidth}
            onPointerDown={handleResizePointerDown}
            className={cn(
              "group/resize absolute inset-y-0 left-0 z-20 flex w-1.5 cursor-col-resize touch-none items-center justify-center transition-colors hover:bg-primary/20",
              resizing && "bg-primary/30",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-12 w-0.5 rounded-full bg-border transition-colors group-hover/resize:bg-primary",
                resizing && "bg-primary",
              )}
            />
          </div>
        )}

        <SheetHeader
          onPointerDown={handleFloatingHeaderPointerDown}
          style={headerWashStyle}
          data-has-hero={hero ? "true" : undefined}
          className={cn(
            "shrink-0 border-b border-border-hairline px-5 py-4 pr-12 max-md:px-4 max-md:py-3.5 max-md:pr-12",
            isFloating && (draggingFloating ? "cursor-grabbing select-none" : "cursor-grab select-none"),
          )}
        >
          <div className="flex items-start gap-3">
            {headerLeading && (
              <div
                data-slot="inspector-header-emblem"
                className="mt-0.5 shrink-0 rounded-xl ring-1 ring-border-hairline"
              >
                {headerLeading}
              </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <SheetTitle className="truncate text-base font-semibold">{resolvedTitle}</SheetTitle>
                <div className="flex shrink-0 items-center gap-1">
                  {navigation && navigation.total > 1 && (
                    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="相邻数据点切换">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        disabled={navigation.index <= 0}
                        onClick={navigation.onPrev}
                        aria-label={navigation.prevLabel ?? "上一项"}
                        data-testid="sheet-nav-prev"
                      >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                      </Button>
                      <span className="num px-1 text-2xs text-muted-foreground">
                        {navigation.index + 1}/{navigation.total}
                      </span>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        disabled={navigation.index >= navigation.total - 1}
                        onClick={navigation.onNext}
                        aria-label={navigation.nextLabel ?? "下一项"}
                        data-testid="sheet-nav-next"
                      >
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                  {!isMobile && (
                    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="检视面板视图控制">
                      {isWideViewport && !isFloating && dismissible && (
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          onClick={() =>
                            updateLayoutPrefs({
                              inspectorSideBySide: !layoutPrefs.inspectorSideBySide,
                            })
                          }
                          aria-label={
                            layoutPrefs.inspectorSideBySide
                              ? "切换为遮罩聚焦浮层"
                              : "宽屏并排固定（无暗幕让位）"
                          }
                          title={
                            layoutPrefs.inspectorSideBySide
                              ? "已开启宽屏并排 · 点击切为遮罩聚焦"
                              : "切换为宽屏并排让位"
                          }
                          data-testid="sheet-toggle-side-by-side"
                        >
                          {layoutPrefs.inspectorSideBySide ? (
                            <Pin className="size-3.5 text-primary" aria-hidden="true" />
                          ) : (
                            <PinOff className="size-3.5" aria-hidden="true" />
                          )}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        onClick={handleToggleWidth}
                        aria-label={isWideOrCustom ? "恢复默认宽度" : "切换为加宽视图 (680px)"}
                        title={isWideOrCustom ? "恢复默认宽度" : "加宽视图 (680px)"}
                        data-testid="sheet-toggle-width"
                      >
                        {isWideOrCustom ? (
                          <Minimize2 className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Maximize2 className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        onClick={handleToggleMode}
                        aria-label={isFloating ? "停靠右侧悬浮卡片" : "弹出为居中独立浮窗"}
                        title={isFloating ? "停靠右侧悬浮卡片" : "弹出为居中独立浮窗"}
                        data-testid="sheet-toggle-mode"
                      >
                        {isFloating ? (
                          <PanelRight className="size-3.5" aria-hidden="true" />
                        ) : (
                          <PictureInPicture2 className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
              {resolvedSubtitle ? (
                <SheetDescription className="text-xs leading-5">{resolvedSubtitle}</SheetDescription>
              ) : null}
            </div>
          </div>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {open && !hideCollector && (headerLeading || resolvedTitle) && (
            <div className="px-5 pt-4 pb-1 max-md:px-4 max-md:pt-3.5">
              <InspectorCollectorCard
                cardKey={`${collectorTitle}::${collectorKicker ?? ""}::${resolvedSubtitle ?? ""}`}
                emblem={headerLeading}
                kicker={collectorKicker}
                title={collectorTitle}
                subtitle={collectorSubtitle}
                primaryValue={collectorPrimaryValue}
                primarySub={collectorPrimarySub}
                facts={collector?.facts}
                accentColor={heroWashColor}
                backSummary={collector?.backSummary ?? resolvedEvidenceSummary}
                backMeta={collector?.backMeta ?? payload?.formula ?? payload?.source}
                backSpecs={collectorBackSpecs}
              />
            </div>
          )}
          {hero && (
            <div
              data-slot="inspector-hero"
              className="px-5 pt-3 pb-1.5 max-md:px-4 max-md:pt-3"
            >
              {hero}
            </div>
          )}
          {/* 窄屏抽屉满宽：内边距与页面主区一致收到 16px，把宽度留给图表与指标 */}
          <section className={cn("p-5 max-md:p-4", hero && "pt-3.5 max-md:pt-3")} aria-label="明细与分析">
            {children ?? genericBody}
          </section>
          {!hideEvidenceSection && resolvedEvidence && (
            <section className="border-t border-border-hairline bg-muted/12 px-5 py-3.5 max-md:px-4" aria-label="来源与核验">
              <button
                type="button"
                aria-expanded={evidenceOpen}
                onClick={() => setEvidenceOpen((v) => !v)}
                className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{resolvedEvidenceSummary}</span>
                </span>
                <ChevronDown
                  className={cn(
                    "size-3.5 shrink-0 transition-transform duration-150",
                    evidenceOpen && "rotate-180",
                  )}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
              {evidenceOpen && <div className="mt-2.5 border-t border-border/70 pt-2.5">{resolvedEvidence}</div>}
            </section>
          )}
        </div>
        <SheetFooter
          data-slot="inspector-footer"
          className="sticky bottom-0 z-10 shrink-0 border-t border-border-hairline bg-popover/92 px-5 py-3.5 shadow-xs supports-backdrop-filter:backdrop-blur-md max-md:px-4"
        >
          {resolvedFooter}
        </SheetFooter>
        </SheetPage>
      </SheetContent>
    </Sheet>
  );
}
