import { useSettingsDisclosure } from "./SettingsNavigation";
import { cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { AppearanceChoice, appearanceGrid, moveRadio } from "./AppearanceChoice";
import { MotionStudioSection, type MotionStudioSectionProps } from "@/components/yunshu/motion/MotionStudioSection";
import {
  Check,
  ChevronDown,
  CircleCheck,
  Clock,
  Coins,
  Monitor,
  Moon,
  RotateCcw,
  Sun,
  CircleHelp,
  Layers,
  Scale,
} from "@/lib/ink-icons";
import { Timer } from "lucide-react";
import type { TodayData } from "@/mygo";
import { Switch } from "@/components/ui/switch";
import {
  ACCENT_PRESETS,
  DEFAULT_CUSTOM_ACCENT_HEX,
  MOTION_OPTIONS,
  normalizeHexColor,
  useTheme,
  type FontFamilyChoice,
  type MotionChoice,
  type ThemeChoice,
} from "@/lib/theme";
import { money, timeHM } from "@/lib/format";
import { useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

export type DensityChoice = "comfortable" | "compact";

export interface AccentOption {
  key: string;
  label: string;
  /** CSS 变量表达式（优先复用 T1 --accent-preset-*，缺省回退既有语义令牌，零硬编码色） */
  token: string;
  aliases?: readonly string[];
}

const ACCENT_ALIASES: Record<string, readonly string[]> = {
  blue: ["default", "system", "system-blue"],
  cyan: ["teal", "sky"],
  green: ["emerald"],
  amber: ["orange", "warm"],
  purple: ["indigo", "violet"],
};

export const ACCENT_OPTIONS: readonly AccentOption[] = ACCENT_PRESETS.map((preset) => ({
  key: preset.id,
  label: preset.label,
  token: preset.token,
  aliases: ACCENT_ALIASES[preset.id],
}));

const DEFAULT_ACCENT: AccentOption = ACCENT_OPTIONS[0]!;

export const DENSITY_OPTIONS: readonly { key: DensityChoice; label: string }[] = [
  { key: "comfortable", label: "舒适" },
  { key: "compact", label: "紧凑" },
] as const;

const motionLabels: Record<MotionChoice, string> = {
  expressive: "弹簧过渡",
  subtle: "轻微过渡",
  reduced: "减少动态效果",
};

export const THEME_OPTIONS: readonly { key: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { key: "system", label: "跟随系统", icon: Monitor },
  { key: "light", label: "浅色", icon: Sun },
  { key: "dark", label: "深色", icon: Moon },
] as const;

interface ExtendedThemeShape {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (c: ThemeChoice) => void;
  accent?: string;
  setAccent?: (accent: string) => void;
  customAccentHex?: string;
  setCustomAccentHex?: (hex: string) => void;
  density?: string;
  setDensity?: (density: string) => void;
  fontFamily?: FontFamilyChoice;
  setFontFamily?: (font: FontFamilyChoice) => void;
  resetAppearance?: () => void;
}

export interface ResolvedExtendedTheme {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (c: ThemeChoice) => void;
  accent: string;
  accentOption: AccentOption;
  setAccent: ((accent: string) => void) | null;
  customAccentHex: string;
  setCustomAccentHex: ((hex: string) => void) | null;
  density: DensityChoice;
  densityLabel: string;
  setDensity: ((density: DensityChoice) => void) | null;
  fontFamily: FontFamilyChoice;
  setFontFamily: ((font: FontFamilyChoice) => void) | null;
  resetAppearance: (() => void) | null;
}

export function resolveAccentOption(raw: string | undefined): AccentOption {
  if (!raw) return DEFAULT_ACCENT;
  const norm = raw.trim().toLowerCase();
  if (norm === "custom") {
    return { key: "custom", label: "自定义", token: "var(--accent-user)" };
  }
  return (
    ACCENT_OPTIONS.find((opt) => opt.key === norm || opt.aliases?.includes(norm)) ??
    DEFAULT_ACCENT
  );
}

/**
 * 兼容读取 useTheme()：联动主题、强调色（含自定义 OKLCH）、密度与重置。
 */
export function readExtendedTheme(raw: ReturnType<typeof useTheme>): ResolvedExtendedTheme {
  const ext = raw as unknown as ExtendedThemeShape;
  const accentOption = resolveAccentOption(typeof ext.accent === "string" ? ext.accent : undefined);
  const setAccent = typeof ext.setAccent === "function" ? (a: string) => ext.setAccent?.(a) : null;
  const customAccentHex =
    typeof ext.customAccentHex === "string"
      ? (normalizeHexColor(ext.customAccentHex) ?? DEFAULT_CUSTOM_ACCENT_HEX)
      : DEFAULT_CUSTOM_ACCENT_HEX;
  const setCustomAccentHex =
    typeof ext.setCustomAccentHex === "function"
      ? (hex: string) => ext.setCustomAccentHex?.(hex)
      : null;
  const density: DensityChoice = ext.density === "compact" ? "compact" : "comfortable";
  const setDensity =
    typeof ext.setDensity === "function" ? (d: DensityChoice) => ext.setDensity?.(d) : null;
  const fontFamily: FontFamilyChoice =
    ext.fontFamily === "lxgw-wenkai" ||
    ext.fontFamily === "source-serif" ||
    ext.fontFamily === "system"
      ? ext.fontFamily
      : "source-sans";
  const setFontFamily =
    typeof ext.setFontFamily === "function"
      ? (f: FontFamilyChoice) => ext.setFontFamily?.(f)
      : null;
  const resetAppearance =
    typeof ext.resetAppearance === "function" ? () => ext.resetAppearance?.() : null;
  const densityLabel = DENSITY_OPTIONS.find((d) => d.key === density)?.label ?? "舒适";

  return {
    choice: raw.choice,
    resolved: raw.resolved,
    setChoice: raw.setChoice,
    accent: accentOption.key,
    accentOption,
    setAccent,
    customAccentHex,
    setCustomAccentHex,
    density,
    densityLabel,
    setDensity,
    fontFamily,
    setFontFamily,
    resetAppearance,
  };
}

/**
 * 读取当前真实 DOM 解析主题（兼容外部直接切换 `<html class="dark">` 与系统跟随模式）。
 */
export function readDomResolvedTheme(fallback: "light" | "dark"): "light" | "dark" {
  if (typeof document === "undefined") return fallback;
  const classList = document.documentElement?.classList;
  if (!classList || typeof classList.contains !== "function") return fallback;
  return classList.contains("dark") ? "dark" : "light";
}

/**
 * 同步真实解析主题：响应 ThemeProvider、外部 `.dark` 类切换以及系统深浅色偏好变更。
 */
export function useResolvedThemeMode(fallbackResolved: "light" | "dark"): "light" | "dark" {
  const [resolved, setResolved] = useState<"light" | "dark">(() =>
    fallbackResolved === "dark" ? "dark" : readDomResolvedTheme(fallbackResolved),
  );

  useEffect(() => {
    const sync = () => {
      setResolved(readDomResolvedTheme(fallbackResolved));
    };
    sync();

    if (typeof document === "undefined" || !document.documentElement) return;
    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      try {
        observer = new MutationObserver(sync);
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class"],
        });
      } catch {
        observer = null;
      }
    }

    let mq: MediaQueryList | null = null;
    const onMedia = () => sync();
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      try {
        mq = window.matchMedia("(prefers-color-scheme: dark)");
        mq.addEventListener?.("change", onMedia);
      } catch {
        mq = null;
      }
    }

    return () => {
      observer?.disconnect();
      mq?.removeEventListener?.("change", onMedia);
    };
  }, [fallbackResolved]);

  return resolved;
}

/**
 * 云枢总览的主题缩略图。
 * - 全部色彩来自 web/src/style.css 的 `.ys-theme-thumb-light` / `.ys-theme-thumb-dark` / `.ys-theme-thumb-split` 作用域令牌；
 * - 完全隔离宿主 `<html class="dark">`，确保浅色与深色各自独立、跟随系统恒 50/50 浅深对半切分。
 */
export function ThemeMiniPreview({ mode }: { mode: ThemeChoice }) {
  const renderPane = (tone: "light" | "dark", halfOnly: boolean) => {
    const toneClass = tone === "light" ? "ys-theme-thumb-light" : "ys-theme-thumb-dark";
    const showSidebar = !halfOnly || tone === "light";
    return (
      <div
        data-testid={`theme-thumb-pane-${mode}-${tone}`}
        className={cn("ys-theme-thumb-pane", toneClass)}
      >
        {showSidebar && (
          <div className="ys-theme-thumb-sidebar">
            <span className="ys-theme-thumb-brand" />
            <span className="ys-theme-thumb-nav-active" />
            <span className="ys-theme-thumb-nav-line w-4/5" />
            <span className="ys-theme-thumb-nav-line w-3/5" />
          </div>
        )}
        <div className="ys-theme-thumb-body">
          <div className="ys-theme-thumb-topbar">
            <span className="ys-theme-thumb-title" />
            {!halfOnly && <span className="ys-theme-thumb-pill" />}
          </div>
          <div className="ys-theme-thumb-card">
            <span />
            {!halfOnly && <i className="ys-sketch ys-sketch-book" />}
          </div>
          <div className="ys-theme-thumb-pair"><span /><span /></div>
        </div>
      </div>
    );
  };

  return (
    <div
      aria-hidden="true"
      data-testid={`theme-thumb-${mode}`}
      className="ys-theme-thumb"
    >
      {mode === "light" && renderPane("light", false)}
      {mode === "dark" && renderPane("dark", false)}
      {mode === "system" && (
        <div className="ys-theme-thumb-split" data-testid="theme-thumb-split">
          {renderPane("light", true)}
          <span className="ys-theme-thumb-seam" />
          {renderPane("dark", true)}
        </div>
      )}
    </div>
  );
}

/** 密度微型示意：对比舒适（3 宽行）与紧凑（4 紧行）的视觉节拍 */
function DensityMiniPreview({ mode }: { mode: DensityChoice }) {
  const rows = mode === "compact" ? [0, 1, 2, 3] : [0, 1, 2];
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-10 w-12 shrink-0 flex-col justify-center rounded border border-border bg-background px-1.5",
        mode === "compact" ? "gap-[3px]" : "gap-[5px]",
      )}
    >
      {rows.map((idx) => (
        <div key={idx} className="flex items-center gap-1">
          <span
            className={cn(
              "shrink-0 rounded-[1px]",
              mode === "compact" ? "h-1 w-1" : "h-1.5 w-1.5",
              idx === 0 ? "bg-ring" : "bg-series-3",
            )}
          />
          <span
            className={cn(
              "flex-1 rounded-[1px] bg-series-2",
              mode === "compact" ? "h-[3px]" : "h-1",
            )}
          />
          <span
            className={cn(
              "w-2 shrink-0 rounded-[1px] bg-series-3",
              mode === "compact" ? "h-[3px]" : "h-1",
            )}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * 核算口径默认收起，按需查看六项计算规则。
 */
export function PolicySection({ d, asOf }: { d: TodayData | null; asOf: string }) {
  const [expanded, setExpanded] = useSettingsDisclosure("settings-policy-anchor");
  const asOfTime = timeHM(asOf);
  const rules = [
    {
      icon: CircleCheck,
      title: "只算已确认",
      body: `待确认${d && d.pending.count ? (d.pending.amount_minor != null ? ` ${money(d.pending.amount_minor)}（${d.pending.count} 笔）` : ` ${d.pending.count} 笔`) : ""}、不计入、未来日期的账，一律不进合计`,
    },
    { icon: Coins, title: "金额精确到分", body: "按分保存，显示时换算成元。" },
    { icon: Clock, title: "按北京时间切日、切月", body: "账目按北京时间归入对应的日期和月份。" },
    {
      icon: Timer,
      title: "合计不含未来",
      body:
        asOfTime === "23:59"
          ? `今天的统计边界截止于账本当前时刻（${asOfTime}），不计入次日及未来日期流水`
          : `今天的边界是现在（${asOfTime}），不是 23:59`,
    },
    {
      icon: Layers,
      title: "合计口径一致",
      body: `总览、流水和订阅中的本月已确认金额${d?.mtd.total_minor != null ? ` ${money(d.mtd.total_minor)}` : ""}采用相同的计算方式。`,
    },
    {
      icon: CircleHelp,
      title: "数据不完整时",
      body:
        d?.comparison.state === "not_comparable"
          ? `暂无可比较的上月数据（${d.comparison.reason}）。`
          : "数据缺失的日期留空。记录不足两期时，周期显示为未知。",
    },
  ];

  return (
    <section id="settings-policy" data-testid="policy-section">
      <h3>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="settings-policy-list"
          data-testid="toggle-policy-section"
          onClick={() => setExpanded((v) => !v)}
          className="settings-disclosure"
        >
          <Scale size={18} aria-hidden />
          <span>
            <strong>核算口径</strong>
            <small className="num" data-testid="policy-collapsed-summary">
              本月已确认 {d?.mtd.total_minor != null ? money(d.mtd.total_minor) : "—"} · 待确认 {d?.pending.count ?? 0} 笔未计入
            </small>
          </span>
          <ChevronDown size={17} aria-hidden />
        </button>
      </h3>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {expanded ? `已展开全部 ${rules.length} 条口径说明` : `口径六条已收起，共 ${rules.length} 条规则`}
      </div>

      {expanded && (
        <ol
          id="settings-policy-list"
          data-testid="policy-compact-list"
          className="mt-1 divide-y divide-border border-t border-border"
        >
          {rules.map((r, i) => (
            <li
              key={r.title}
              className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-4"
            >
              <div className="flex items-center gap-2">
                <span className="num w-5 shrink-0 font-mono text-xs text-muted-foreground">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <r.icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                <span className="text-sm font-medium text-foreground">{r.title}</span>
              </div>
              <p className="num pl-7 text-xs leading-5 text-muted-foreground sm:pl-0">{r.body}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function shouldShowMotionSystemOverride(selected: MotionChoice, effective: MotionChoice): boolean {
  return effective !== selected;
}

export function AppearanceSection({
  onAnnounce, motionPreview, defaultMotionPreviewOpen = false,
}: {
  onAnnounce?: (message: string) => void;
  motionPreview?: ReactNode;
  defaultMotionPreviewOpen?: boolean;
}) {
  const rawTheme = useTheme();
  const { motion, setMotion, paper, setPaper, fontFamily } = rawTheme;
  const {
    choice,
    resolved,
    setChoice,
    accent,
    accentOption,
    setAccent,
    customAccentHex,
    setCustomAccentHex,
    density,
    densityLabel,
    setDensity,
    resetAppearance,
  } = readExtendedTheme(rawTheme);
  const effectiveResolved = useResolvedThemeMode(resolved);
  const effectiveMotion = useMotionMode();
  const systemOverridesMotion = shouldShowMotionSystemOverride(motion, effectiveMotion);
  const [motionPreviewOpen, setMotionPreviewOpen] = useState(defaultMotionPreviewOpen);
  const [localLiveMessage, setLocalLiveMessage] = useState("");
  const [hexDraft, setHexDraft] = useState(customAccentHex);

  const defaultAccentRef = useRef<HTMLButtonElement>(null);
  const previewToggleRef = useRef<HTMLButtonElement>(null);
  const accentChoices = setCustomAccentHex
    ? [...ACCENT_OPTIONS, resolveAccentOption("custom")]
    : ACCENT_OPTIONS;

  useEffect(() => {
    setHexDraft(customAccentHex);
  }, [customAccentHex, accent]);

  const controlledMotionPreview =
    motionPreview && isValidElement<MotionStudioSectionProps>(motionPreview) && motionPreview.type === MotionStudioSection
      ? cloneElement(motionPreview, {
          expanded: motionPreviewOpen,
          onExpandedChange: setMotionPreviewOpen,
          headless: true,
        })
      : motionPreview;

  const validDraftHex = normalizeHexColor(hexDraft);
  const previewHex = validDraftHex ?? customAccentHex;

  const announce = (msg: string) => {
    if (onAnnounce) onAnnounce(msg);
    else setLocalLiveMessage(msg);
  };

  const handleThemeSelect = (next: ThemeChoice) => {
    if (next === choice) return;
    setChoice(next);
    const label =
      next === "system"
        ? `跟随系统（当前${effectiveResolved === "dark" ? "深色" : "浅色"}）`
        : next === "dark"
          ? "深色（手动固定）"
          : "浅色（手动固定）";
    announce(`已切换外观主题为${label}`);
  };

  const handleAccentSelect = (opt: AccentOption) => {
    if (!setAccent || opt.key === accent) return;
    setAccent(opt.key);
    announce(`已切换强调色为${opt.label}`);
  };

  const handleDensitySelect = (next: DensityChoice) => {
    if (!setDensity || next === density) return;
    setDensity(next);
    announce(`已切换到${next === "compact" ? "紧凑" : "舒适"}密度`);
  };

  const handleMotionSelect = (opt: (typeof MOTION_OPTIONS)[number]) => {
    if (motion === opt.value) return;
    setMotion(opt.value);
    announce(`动效已切换为${motionLabels[opt.value]}`);
  };

  const applyCustomAccent = () => {
    if (!validDraftHex || !setCustomAccentHex) return;
    setCustomAccentHex(validDraftHex);
    setHexDraft(validDraftHex);
    announce(`已应用自定义强调色 ${validDraftHex}`);
  };

  const isCustomized =
    choice !== "system" ||
    accent !== "blue" ||
    density !== "comfortable" ||
    motion !== "expressive" ||
    paper !== "on" ||
    fontFamily !== "source-sans";

  const themeModeSummary = choice === "system"
    ? `跟随系统 · 当前${effectiveResolved === "dark" ? "深色" : "浅色"}`
    : `当前${effectiveResolved === "dark" ? "深色" : "浅色"}`;

  return (
    <section id="settings-appearance" className="settings-section" data-testid="appearance-section">
      <div className="divide-y divide-border-hairline">
        {/* 行 1：主题可视化预览块 */}
        <div
          id="settings-theme-row"
          tabIndex={-1}
          className="settings-preference"
        >
          <div className="flex flex-col gap-0.5">
            <span id="settings-theme-label" className="text-sm font-medium text-foreground">
              主题模式
            </span>
            <span className="text-xs leading-5 text-muted-foreground" data-testid="appearance-live-badge">
              {themeModeSummary}
            </span>
            {isCustomized && resetAppearance && (
              <button
                type="button"
                data-testid="settings-appearance-reset"
                aria-label={`恢复默认外观设置（跟随系统、系统蓝、舒适密度、${motionLabels.expressive}、开启纸感）`}
                onClick={() => {
                  resetAppearance();
                  announce(`已恢复默认外观设置，动效为${motionLabels.expressive}`);
                }}
                className="inline-flex w-fit min-h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                恢复默认
              </button>
            )}
          </div>

          <div
            role="radiogroup"
            aria-labelledby="settings-theme-label"
            className={cn(appearanceGrid, "grid-cols-3")}
            data-testid="theme-preview-group"
          >
            {THEME_OPTIONS.map((opt, idx) => (
              <AppearanceChoice
                key={opt.key}
                selected={choice === opt.key}
                label={opt.label}
                testId={`settings-theme-option-${opt.key}`}
                onSelect={() => handleThemeSelect(opt.key)}
                onKeyDown={(e) => moveRadio(e, THEME_OPTIONS, idx, (next) => handleThemeSelect(next.key))}
                preview={<ThemeMiniPreview mode={opt.key} />}
                leading={<opt.icon className="size-3.5 shrink-0 max-sm:hidden" strokeWidth={1.75} aria-hidden="true" />}
              />
            ))}
          </div>
        </div>

        {/* 行 2：强调色与自定义色 */}
        <div
          id="settings-accent-row"
          tabIndex={-1}
          className="settings-preference"
        >
          <div className="flex flex-col gap-0.5">
            <span id="settings-accent-label" className="text-sm font-medium text-foreground">
              强调色
            </span>
            <span className="text-xs leading-5 text-muted-foreground">
              {setAccent
                ? "用于控件、键盘焦点和图表"
                : "当前为系统蓝"}
            </span>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div
                role="radiogroup"
                aria-labelledby="settings-accent-label"
                aria-disabled={!setAccent || undefined}
                className="settings-swatches"
                data-testid="accent-swatch-group"
              >
                {accentChoices.map((opt, idx) => {
                  const selected = accent === opt.key;
                  const custom = opt.key === "custom";
                  return (
                    <button
                      key={opt.key}
                      ref={idx === 0 ? defaultAccentRef : undefined}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      aria-label={custom ? "自定义颜色" : opt.label}
                      disabled={!setAccent}
                      data-testid={`settings-accent-option-${opt.key}`}
                      onClick={() => handleAccentSelect(opt)}
                      onKeyDown={(e) => moveRadio(e, accentChoices, idx, handleAccentSelect)}
                      className={cn(
                        "inline-flex h-9 items-center justify-center gap-1 border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                        custom ? "col-span-2 rounded-md px-2 text-xs font-medium" : "w-9 rounded-full",
                        selected ? "border-ring bg-muted/40" : custom ? "border-border hover:bg-muted" : "border-transparent hover:bg-muted/50",
                        !setAccent && "cursor-not-allowed opacity-70",
                      )}
                    >
                      {custom ? (
                        <>
                          {selected && <Check className="size-3.5" strokeWidth={2.5} aria-hidden="true" />}
                          自定义
                        </>
                      ) : (
                        <span
                          className="grid size-6 place-items-center rounded-full border border-border/60"
                          style={{ backgroundColor: opt.token }}
                          aria-hidden="true"
                        >
                          {selected && <Check className="size-3.5 text-primary-foreground" strokeWidth={2.5} aria-hidden="true" />}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {accent !== "custom" && <span className="text-xs font-medium text-foreground">{accentOption.label}</span>}
            </div>

            {accent === "custom" && setCustomAccentHex && (
              <div
                className="flex max-w-[468px] flex-wrap items-center gap-2"
                data-testid="settings-custom-accent-row"
              >
                <label
                  htmlFor="settings-custom-hex"
                  className="text-xs font-medium text-foreground"
                >
                  自定义颜色
                </label>
                <label
                  className="relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-md border border-border bg-background hover:bg-muted focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring"
                  title="打开系统取色器"
                >
                  <span
                    data-brand-registered="true"
                    className="size-5 rounded-full border border-border/60"
                    style={{ backgroundColor: previewHex }}
                    aria-hidden="true"
                  />
                  <input
                    type="color"
                    aria-label="选择自定义强调色"
                    data-testid="settings-custom-color-picker"
                    value={previewHex}
                    onChange={(e) => {
                      const next = normalizeHexColor(e.target.value);
                      if (next) {
                        setHexDraft(next);
                        setCustomAccentHex(next);
                        announce(`已应用自定义强调色 ${next}`);
                      }
                    }}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
                <input
                  id="settings-custom-hex"
                  type="text"
                  inputMode="text"
                  spellCheck={false}
                  maxLength={7}
                  value={hexDraft}
                  onChange={(e) => setHexDraft(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      applyCustomAccent();
                    }
                  }}
                  aria-invalid={!validDraftHex}
                  placeholder="#RRGGBB"
                  aria-label="自定义强调色 HEX 色值"
                  data-testid="settings-custom-hex-input"
                  className="num h-8 w-24 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
                />
                <button
                  type="button"
                  disabled={!validDraftHex}
                  onClick={applyCustomAccent}
                  data-testid="settings-custom-apply"
                  className="inline-flex h-8 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  应用
                </button>
                {setAccent && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccent("blue");
                      defaultAccentRef.current?.focus();
                      announce("已重置为系统蓝");
                    }}
                    data-testid="settings-custom-reset"
                    className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    重置
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 行 3：界面密度（舒适 / 紧凑，带示意） */}
        <div
          id="settings-density-row"
          tabIndex={-1}
          className="settings-preference"
        >
          <div className="flex flex-col gap-0.5">
            <span id="settings-density-label" className="text-sm font-medium text-foreground">
              界面密度
            </span>
            {!setDensity && (
              <span className="text-xs leading-5 text-muted-foreground">
                当前为舒适密度
              </span>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div
              role="radiogroup"
              aria-labelledby="settings-density-label"
              aria-disabled={!setDensity || undefined}
              className={cn(appearanceGrid, "grid-cols-2")}
              data-testid="density-option-group"
            >
              {DENSITY_OPTIONS.map((opt, idx) => (
                <AppearanceChoice
                  key={opt.key}
                  selected={density === opt.key}
                  label={opt.label}
                  disabled={!setDensity}
                  testId={`settings-density-option-${opt.key}`}
                  onSelect={() => handleDensitySelect(opt.key)}
                  onKeyDown={(e) => moveRadio(e, DENSITY_OPTIONS, idx, (next) => handleDensitySelect(next.key))}
                  leading={<DensityMiniPreview mode={opt.key} />}
                />
              ))}
            </div>
            {!setDensity && (
              <span className="text-xs text-muted-foreground">
                当前保持「{densityLabel}」 · 暂未开放切换
              </span>
            )}
          </div>
        </div>
        {/* 预览入口跟随右侧选项列（520px 右缘对齐），展开后的演示使用整行。 */}
        <div
          className={cn(
            "settings-preference gap-y-1.5! pb-2.5!",
            "[&>.settings-section]:col-span-full [&>.settings-section]:grid [&>.settings-section]:grid-cols-subgrid [&>.settings-section]:py-0!",
            "md:[&>.settings-section>div:first-child]:col-start-2 [&>.settings-section>div:first-child]:max-w-[520px]",
            "[&>.settings-section>div:nth-child(2)]:col-span-full",
          )}
        >
          <span id="settings-motion-label" className="text-sm font-medium text-foreground">动效风格</span>
          <div
            role="radiogroup"
            aria-labelledby="settings-motion-label"
            data-testid="motion-option-group"
            className={cn(appearanceGrid, "grid-cols-3")}
          >
            {MOTION_OPTIONS.map((opt, idx) => (
              <AppearanceChoice
                key={opt.value}
                selected={motion === opt.value}
                label={motionLabels[opt.value]}
                testId={`motion-option-${opt.value}`}
                onSelect={() => handleMotionSelect(opt)}
                onKeyDown={(e) => moveRadio(e, MOTION_OPTIONS, idx, handleMotionSelect)}
              />
            ))}
          </div>
          {motionPreview && (
            <section className="settings-section" data-testid="motion-studio-section">
              <div className="flex flex-col gap-1">
                <button
                  ref={previewToggleRef}
                  type="button"
                  aria-expanded={motionPreviewOpen}
                  aria-controls="settings-motion-preview-panel"
                  data-testid="motion-studio-toggle"
                  onClick={() => {
                    setMotionPreviewOpen((open) => {
                      const next = !open;
                      if (!next) {
                        previewToggleRef.current?.focus();
                      }
                      return next;
                    });
                  }}
                  className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-md text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span>{motionPreviewOpen ? "收起动效预览" : "预览动效"}</span>
                  <ChevronDown
                    className={cn(
                      "size-4 shrink-0 motion-safe:transition-transform motion-safe:duration-150",
                      motionPreviewOpen && "rotate-180",
                    )}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </button>
                {systemOverridesMotion && (
                  <p className="text-xs text-muted-foreground" data-testid="motion-system-override-note">
                    已按系统设置减少动态效果
                  </p>
                )}
              </div>
              <div
                id="settings-motion-preview-panel"
                hidden={!motionPreviewOpen}
                className="col-span-full"
              >
                {motionPreviewOpen ? controlledMotionPreview : null}
              </div>
            </section>
          )}
        </div>

        <div className="settings-preference">
          <div className="flex flex-col gap-0.5">
            <label htmlFor="settings-paper" className="text-sm font-medium text-foreground">票根纸感</label>
            <span id="settings-paper-hint" className="text-xs leading-5 text-muted-foreground">在票据表面显示细微纸纹</span>
          </div>
          <Switch
            id="settings-paper"
            data-testid="paper-texture-switch"
            aria-describedby="settings-paper-hint"
            checked={paper === "on"}
            onCheckedChange={(enabled) => {
              setPaper(enabled ? "on" : "off");
              announce(enabled ? "已开启票根纸感" : "已关闭票根纸感");
            }}
          />
        </div>
      </div>

      {!onAnnounce && (
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {localLiveMessage}
        </div>
      )}
    </section>
  );
}
