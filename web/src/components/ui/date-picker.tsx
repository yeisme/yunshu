"use client";

import * as React from "react";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, X } from "@/lib/ink-icons";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { Popover } from "radix-ui";
import { isImeComposing, normalizeFullWidthDigits } from "@/lib/ime";
import { cn } from "@/lib/utils";
import { useCalendarMotion } from "@/lib/calendar-interactions";

/** 星期表头（周一至周日，中文习惯） */
export const CHINESE_WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export const CHINESE_MONTH_LABELS = [
  "1月",
  "2月",
  "3月",
  "4月",
  "5月",
  "6月",
  "7月",
  "8月",
  "9月",
  "10月",
  "11月",
  "12月",
] as const;

export interface IsoDateParts {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
}

export interface CalendarCell {
  readonly iso: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly inCurrentMonth: boolean;
  readonly isWeekend: boolean;
}

export interface QuickDatePreset {
  readonly id: "today" | "yesterday" | "day_before" | "month_start" | "prev_month_end";
  readonly label: string;
  readonly value: string;
}

export interface DateRangeValue {
  readonly start: string;
  readonly end: string;
}

export interface QuickDateRangePreset {
  readonly id: string;
  readonly label: string;
  readonly range: DateRangeValue;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 构造严格合法的 YYYY-MM-DD；非法日期（如 2026-02-29、2026-04-31）返回 null。 */
export function buildIsoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 解析严格 YYYY-MM-DD 字符串为年月日结构。 */
export function parseIsoDateParts(iso: string | null | undefined): IsoDateParts | null {
  if (!iso) return null;
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!buildIsoDate(year, month, day)) return null;
  return { year, month, day };
}

/** 获取本地日期对应的 YYYY-MM-DD（不经 UTC 偏移漂移）。 */
export function getLocalTodayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** 按天数增减 YYYY-MM-DD（基于纯 UTC 整数日计算，零夏令时偏差）。 */
export function shiftIsoDate(iso: string, deltaDays: number): string {
  const parts = parseIsoDateParts(iso);
  if (!parts) return iso;
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 获取指定年月的天数。 */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 按月数增减 YYYY-MM-DD，月末自动钳位（如 1月31日 +1月 -> 2月28/29日）。 */
export function shiftIsoMonth(iso: string, deltaMonths: number): string {
  const parts = parseIsoDateParts(iso);
  if (!parts) return iso;
  const totalMonths = parts.year * 12 + (parts.month - 1) + deltaMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = (totalMonths % 12 + 12) % 12 + 1;
  const clampedDay = Math.min(parts.day, daysInMonth(nextYear, nextMonth));
  return buildIsoDate(nextYear, nextMonth, clampedDay) ?? iso;
}

/** 比较两个 YYYY-MM-DD 日期：a < b 返回 -1，相等返回 0，a > b 返回 1。 */
export function compareIsoDate(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 返回周一在 0..6 内的偏移量（周一=0，周日=6）。 */
function mondayWeekdayIndex(year: number, month: number, day: number): number {
  const jsDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
  return (jsDay + 6) % 7;
}

/** 构建 6×7 = 42 格中文月历（周一为每行首列）。 */
export function buildCalendarMonthGrid(year: number, month: number): CalendarCell[] {
  const firstOffset = mondayWeekdayIndex(year, month, 1);
  // Adjacent cells can spill into 1899/2101. Keep the grid renderable
  // while disallowing out-of-range selections and navigation.
  const gridStart = Date.UTC(year, month - 1, 1 - firstOffset);
  const cells: CalendarCell[] = [];

  for (let i = 0; i < 42; i += 1) {
    const date = new Date(gridStart + i * 86_400_000);
    const iso = date.toISOString().slice(0, 10);
    const parts = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    const col = i % 7;
    cells.push({
      iso,
      year: parts.year,
      month: parts.month,
      day: parts.day,
      inCurrentMonth: parts.year === year && parts.month === month,
      isWeekend: col >= 5,
    });
  }
  return cells;
}

/** 计算单日快捷预设（今天 / 昨天 / 前天 / 本月初 / 上月末）。 */
export function resolveQuickDatePresets(referenceIso?: string): QuickDatePreset[] {
  const today = parseIsoDateParts(referenceIso) ? referenceIso! : getLocalTodayIso();
  const parts = parseIsoDateParts(today)!;
  const monthStart = buildIsoDate(parts.year, parts.month, 1)!;
  const prevMonthEnd = shiftIsoDate(monthStart, -1);

  return [
    { id: "today", label: "今天", value: today },
    { id: "yesterday", label: "昨天", value: shiftIsoDate(today, -1) },
    { id: "day_before", label: "前天", value: shiftIsoDate(today, -2) },
    { id: "month_start", label: "本月初", value: monthStart },
    { id: "prev_month_end", label: "上月末", value: prevMonthEnd },
  ];
}

/** 计算日期区间快捷预设（今天 / 近7天 / 本月 / 上月 / 近30天）。 */
export function resolveQuickDateRangePresets(referenceIso?: string): QuickDateRangePreset[] {
  const today = parseIsoDateParts(referenceIso) ? referenceIso! : getLocalTodayIso();
  const parts = parseIsoDateParts(today)!;
  const monthStart = buildIsoDate(parts.year, parts.month, 1)!;
  const monthEnd = buildIsoDate(parts.year, parts.month, daysInMonth(parts.year, parts.month))!;
  const prevMonthEnd = shiftIsoDate(monthStart, -1);
  const prevParts = parseIsoDateParts(prevMonthEnd)!;
  const prevMonthStart = buildIsoDate(prevParts.year, prevParts.month, 1)!;

  return [
    { id: "today", label: "今天", range: { start: today, end: today } },
    { id: "last_7d", label: "近7天", range: { start: shiftIsoDate(today, -6), end: today } },
    { id: "this_month", label: "本月", range: { start: monthStart, end: monthEnd } },
    { id: "last_month", label: "上月", range: { start: prevMonthStart, end: prevMonthEnd } },
    { id: "last_30d", label: "近30天", range: { start: shiftIsoDate(today, -29), end: today } },
  ];
}

/**
 * 中文输入法零切换日期解析器：
 * - 全角数字与符号归一化：`２０２６－１２－０７` → `2026-12-07`
 * - 中文年月日：`2026年12月7日` / `2026年12月07号` → `2026-12-07`
 * - 点号/斜杠/横杠/空格：`2026.12.7` / `2026。12。7` / `2026/12/7` / `2026-12-7` → `2026-12-07`
 * - 8 位紧凑数字：`20261207` → `2026-12-07`
 * - 同年短写：`12月7日` / `12.7` / `12/7`（使用 referenceIso 所在年份）
 * - 快捷中文词：`今天` / `昨天` / `前天` / `本月初` / `上月末` / `明天`
 * 非法日期（如 2026-02-29）严格返回 null。
 */
export function parseChineseDateInput(raw: string, referenceIso?: string): string | null {
  if (!raw) return null;
  const today = parseIsoDateParts(referenceIso) ? referenceIso! : getLocalTodayIso();
  const refParts = parseIsoDateParts(today)!;

  const trimmed = normalizeFullWidthDigits(raw)
    .replace(/\u3000/g, " ")
    .trim();
  if (!trimmed) return null;

  // 自然语言相对词
  if (trimmed === "今天" || trimmed === "今日") return today;
  if (trimmed === "昨天" || trimmed === "昨日") return shiftIsoDate(today, -1);
  if (trimmed === "前天") return shiftIsoDate(today, -2);
  if (trimmed === "明天" || trimmed === "明日") return shiftIsoDate(today, 1);
  if (trimmed === "本月初" || trimmed === "月初") {
    return buildIsoDate(refParts.year, refParts.month, 1);
  }
  if (trimmed === "上月末" || trimmed === "上月底") {
    const monthStart = buildIsoDate(refParts.year, refParts.month, 1)!;
    return shiftIsoDate(monthStart, -1);
  }

  // 全角分隔符归一（－ — – ． 。 ／ 、）
  const normalized = trimmed
    .replace(/[－—–−]/g, "-")
    .replace(/[．。]/g, ".")
    .replace(/[／、]/g, "/")
    .replace(/\s+/g, " ");

  // 1) 中文年月日：2026年12月7日 / 2026年12月7号 / 2026年12月7
  const cnFull = normalized.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?$/);
  if (cnFull) {
    return buildIsoDate(Number(cnFull[1]), Number(cnFull[2]), Number(cnFull[3]));
  }

  // 2) 年-月-日 / 年.月.日 / 年/月/日 / 年 月 日
  const sepFull = normalized.match(/^(\d{4})[-./ ](\d{1,2})[-./ ](\d{1,2})$/);
  if (sepFull) {
    return buildIsoDate(Number(sepFull[1]), Number(sepFull[2]), Number(sepFull[3]));
  }

  // 3) 8 位紧凑数字：20261207
  const compact = normalized.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    return buildIsoDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  }

  // 4) 同年中文月日：12月7日 / 12月7号
  const cnShort = normalized.match(/^(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?$/);
  if (cnShort) {
    return buildIsoDate(refParts.year, Number(cnShort[1]), Number(cnShort[2]));
  }

  // 5) 同年短写：12.7 / 12/7 / 12-7
  const sepShort = normalized.match(/^(\d{1,2})[-./](\d{1,2})$/);
  if (sepShort) {
    return buildIsoDate(refParts.year, Number(sepShort[1]), Number(sepShort[2]));
  }

  return null;
}

/** 格式化 YYYY-MM-DD 为可读中文展示（如 2026年12月7日）。 */
export function formatChineseDateLabel(iso: string | null | undefined): string {
  const parts = parseIsoDateParts(iso);
  if (!parts) return "";
  return `${parts.year}年${parts.month}月${parts.day}日`;
}

function isDateDisabled(iso: string, minDate?: string, maxDate?: string): boolean {
  if (!parseIsoDateParts(iso)) return true;
  if (minDate && parseIsoDateParts(minDate) && compareIsoDate(iso, minDate) < 0) return true;
  if (maxDate && parseIsoDateParts(maxDate) && compareIsoDate(iso, maxDate) > 0) return true;
  return false;
}

function focusTouchCalendar(event: Event) {
  if (!window.matchMedia("(pointer: coarse)").matches || !(event.target instanceof HTMLElement)) return;
  const date = event.target.querySelector<HTMLButtonElement>('[data-iso][tabindex="0"]:enabled')
    ?? event.target.querySelector<HTMLButtonElement>("[data-iso]:enabled");
  // Focusing the IME input on touch immediately brings up a software keyboard.
  event.preventDefault();
  (date ?? event.target).focus({ preventScroll: true });
}

/** 键盘方向键计算下一个聚焦日期（抽离为纯函数以便单元测试）。 */
export function computeCalendarArrowTarget(
  currentIso: string,
  key: string,
  shiftKey = false,
): string | null {
  switch (key) {
    case "ArrowLeft":
      return shiftIsoDate(currentIso, -1);
    case "ArrowRight":
      return shiftIsoDate(currentIso, 1);
    case "ArrowUp":
      return shiftIsoDate(currentIso, -7);
    case "ArrowDown":
      return shiftIsoDate(currentIso, 7);
    case "PageUp":
      return shiftIsoMonth(currentIso, shiftKey ? -12 : -1);
    case "PageDown":
      return shiftIsoMonth(currentIso, shiftKey ? 12 : 1);
    case "Home": {
      const parts = parseIsoDateParts(currentIso);
      if (!parts) return null;
      return shiftIsoDate(currentIso, -mondayWeekdayIndex(parts.year, parts.month, parts.day));
    }
    case "End": {
      const parts = parseIsoDateParts(currentIso);
      if (!parts) return null;
      return shiftIsoDate(currentIso, 6 - mondayWeekdayIndex(parts.year, parts.month, parts.day));
    }
    default:
      return null;
  }
}

type CalendarPanelView = "days" | "months" | "years";

interface CalendarPanelProps {
  mode: "single" | "range";
  selectedIso?: string;
  rangeValue?: DateRangeValue;
  draftStart?: string | null;
  hoverIso?: string | null;
  todayIso: string;
  minDate?: string;
  maxDate?: string;
  onSelectDate: (iso: string) => void;
  onHoverDate?: (iso: string | null) => void;
  onSelectPresetRange?: (range: DateRangeValue) => void;
  onRequestClose: () => void;
  testIdPrefix?: string;
}

function CalendarPanel({
  mode,
  selectedIso,
  rangeValue,
  draftStart,
  hoverIso,
  todayIso,
  minDate,
  maxDate,
  onSelectDate,
  onHoverDate,
  onSelectPresetRange,
  onRequestClose,
  testIdPrefix = "date-picker",
}: CalendarPanelProps) {
  const initialAnchor =
    (mode === "single"
      ? parseIsoDateParts(selectedIso)
        ? selectedIso!
        : todayIso
      : parseIsoDateParts(draftStart)
        ? draftStart!
        : parseIsoDateParts(rangeValue?.start)
          ? rangeValue!.start
          : todayIso);

  const initialParts = parseIsoDateParts(initialAnchor) ?? parseIsoDateParts(todayIso)!;
  const [viewYear, setViewYear] = React.useState(initialParts.year);
  const [viewMonth, setViewMonth] = React.useState(initialParts.month);
  const [panelView, setPanelView] = React.useState<CalendarPanelView>("days");
  const [focusedIso, setFocusedIso] = React.useState(initialAnchor);
  const [imeInput, setImeInput] = React.useState(
    mode === "single" ? (selectedIso ?? "") : "",
  );
  const [imeError, setImeError] = React.useState<string | null>(null);
  const monthMotion = useCalendarMotion(`${viewYear}-${pad2(viewMonth)}`, delta => stepMonth(delta));
  const gridRef = monthMotion.ref;

  React.useEffect(() => {
    if (mode === "single" && selectedIso && parseIsoDateParts(selectedIso)) {
      const p = parseIsoDateParts(selectedIso)!;
      setViewYear(p.year);
      setViewMonth(p.month);
      setFocusedIso(selectedIso);
      setImeInput(selectedIso);
      setImeError(null);
    }
  }, [mode, selectedIso]);

  const cells = React.useMemo(
    () => buildCalendarMonthGrid(viewYear, viewMonth),
    [viewYear, viewMonth],
  );

  const singlePresets = React.useMemo(() => resolveQuickDatePresets(todayIso), [todayIso]);
  const rangePresets = React.useMemo(() => resolveQuickDateRangePresets(todayIso), [todayIso]);

  const jumpToIso = React.useCallback((iso: string, shouldFocusCell: boolean) => {
    const parts = parseIsoDateParts(iso);
    if (!parts) return;
    setViewYear(parts.year);
    setViewMonth(parts.month);
    setFocusedIso(iso);
    setPanelView("days");
    if (shouldFocusCell && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const btn = gridRef.current?.querySelector<HTMLButtonElement>(`button[data-iso="${iso}"]`);
        btn?.focus();
      });
    }
  }, []);

  const visitMonth = (year: number, month: number) => {
    const day = Math.min(parseIsoDateParts(focusedIso)?.day ?? 1, daysInMonth(year, month));
    const next = buildIsoDate(year, month, day);
    if (!next) return;
    setViewYear(year);
    setViewMonth(month);
    setFocusedIso(minDate && next < minDate ? minDate : maxDate && next > maxDate ? maxDate : next);
    onHoverDate?.(null);
  };

  const stepMonth = (delta: number) => {
    const base = buildIsoDate(viewYear, viewMonth, 1);
    const target = base && parseIsoDateParts(shiftIsoMonth(base, delta));
    if (target) visitMonth(target.year, target.month);
  };

  const stepYear = (delta: number) => {
    visitMonth(Math.max(1900, Math.min(2100, viewYear + delta)), viewMonth);
  };

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onRequestClose();
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!isDateDisabled(focusedIso, minDate, maxDate)) {
        onSelectDate(focusedIso);
      }
      return;
    }
    const target = computeCalendarArrowTarget(focusedIso, e.key, e.shiftKey);
    if (target) {
      e.preventDefault();
      if (!isDateDisabled(target, minDate, maxDate)) jumpToIso(target, true);
    }
  };

  const handleImeCommit = () => {
    const raw = imeInput.trim();
    if (!raw) {
      setImeError(null);
      return;
    }
    const parsed = parseChineseDateInput(raw, todayIso);
    if (!parsed) {
      setImeError("日期格式无效，示例：2026年12月7日 或 2026.12.7");
      return;
    }
    if (isDateDisabled(parsed, minDate, maxDate)) {
      setImeError("所选日期超出允许范围");
      return;
    }
    setImeError(null);
    setImeInput(parsed);
    jumpToIso(parsed, false);
    onSelectDate(parsed);
  };

  // 计算区间高亮上下界
  const previewRange = React.useMemo<{ start: string; end: string } | null>(() => {
    if (mode !== "range") return null;
    if (draftStart) {
      const anchorEnd = hoverIso && parseIsoDateParts(hoverIso) ? hoverIso : draftStart;
      return compareIsoDate(draftStart, anchorEnd) <= 0
        ? { start: draftStart, end: anchorEnd }
        : { start: anchorEnd, end: draftStart };
    }
    if (rangeValue?.start && rangeValue?.end) {
      return compareIsoDate(rangeValue.start, rangeValue.end) <= 0
        ? { start: rangeValue.start, end: rangeValue.end }
        : { start: rangeValue.end, end: rangeValue.start };
    }
    return null;
  }, [mode, draftStart, hoverIso, rangeValue]);

  const decadeStart = Math.floor(viewYear / 12) * 12;
  const yearChoices = Array.from({ length: 12 }, (_, idx) => decadeStart + idx);

  return (
    <div
      className="flex w-[18.75rem] flex-col gap-2.5 p-3 text-popover-foreground select-none"
      data-testid={`${testIdPrefix}-panel`}
    >
      {/* 中文输入法快速日期解析框 */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={imeInput}
            onChange={(e) => {
              setImeInput(e.target.value);
              if (imeError) setImeError(null);
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                handleImeCommit();
              }
            }}
            placeholder={
              mode === "single"
                ? "输入 2026年12月7日 / 2026.12.7 / 今天"
                : draftStart
                  ? "输入结束日期（支持中文）后回车"
                  : "输入开始日期（支持中文）后回车"
            }
            aria-label="中文日期快速输入"
            data-testid={`${testIdPrefix}-ime-input`}
            className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
          />
          <button
            type="button"
            onClick={handleImeCommit}
            data-testid={`${testIdPrefix}-ime-apply`}
            className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            定位
          </button>
        </div>
        {imeError ? (
          <p className="text-2xs text-negative" role="alert">
            {imeError}
          </p>
        ) : null}
      </div>

      {/* 快捷预设条 */}
      <div
        className="flex flex-wrap items-center gap-1"
        role="group"
        aria-label="快捷日期预设"
        data-testid={`${testIdPrefix}-presets`}
      >
        {mode === "single"
          ? singlePresets.map((preset) => {
              const active = selectedIso === preset.value;
              const disabled = isDateDisabled(preset.value, minDate, maxDate);
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    jumpToIso(preset.value, false);
                    onSelectDate(preset.value);
                  }}
                  data-testid={`${testIdPrefix}-preset-${preset.id}`}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-muted/70 text-foreground hover:bg-accent",
                  )}
                >
                  {preset.label}
                </button>
              );
            })
          : rangePresets.map((preset) => {
              const active =
                !draftStart &&
                rangeValue?.start === preset.range.start &&
                rangeValue?.end === preset.range.end;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    jumpToIso(preset.range.start, false);
                    onSelectPresetRange?.(preset.range);
                  }}
                  data-testid={`${testIdPrefix}-range-preset-${preset.id}`}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-muted/70 text-foreground hover:bg-accent",
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
      </div>

      {/* 年月导航头 */}
      <div className="flex items-center justify-between gap-1 border-t border-border pt-2">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => stepYear(panelView === "years" ? -12 : -1)}
            aria-label={panelView === "years" ? "前十二年" : "上一年"}
            disabled={panelView === "years" ? decadeStart <= 1900 : viewYear <= 1900}
            data-testid={`${testIdPrefix}-prev-year`}
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronsLeft className="size-3.5" aria-hidden="true" />
          </button>
          {panelView === "days" ? (
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              disabled={viewYear === 1900 && viewMonth === 1}
              aria-label="上个月"
              data-testid={`${testIdPrefix}-prev-month`}
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPanelView((v) => (v === "years" ? "days" : "years"))}
            data-testid={`${testIdPrefix}-year-switch`}
            className="rounded-md px-1.5 py-1 text-sm font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {viewYear}年
          </button>
          <button
            type="button"
            onClick={() => setPanelView((v) => (v === "months" ? "days" : "months"))}
            data-testid={`${testIdPrefix}-month-switch`}
            className="rounded-md px-1.5 py-1 text-sm font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {viewMonth}月
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          {panelView === "days" ? (
            <button
              type="button"
              onClick={() => stepMonth(1)}
              disabled={viewYear === 2100 && viewMonth === 12}
              aria-label="下个月"
              data-testid={`${testIdPrefix}-next-month`}
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => stepYear(panelView === "years" ? 12 : 1)}
            aria-label={panelView === "years" ? "后十二年" : "下一年"}
            disabled={panelView === "years" ? decadeStart + 11 >= 2100 : viewYear >= 2100}
            data-testid={`${testIdPrefix}-next-year`}
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronsRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 日 / 月 / 年 三态面板 */}
      {panelView === "months" ? (
        <div
          className="grid grid-cols-3 gap-1.5 py-1"
          role="grid"
          aria-label="选择月份"
          data-testid={`${testIdPrefix}-month-grid`}
        >
          {CHINESE_MONTH_LABELS.map((label, idx) => {
            const monthNum = idx + 1;
            const active = monthNum === viewMonth;
            return (
              <button
                key={label}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  visitMonth(viewYear, monthNum);
                  setPanelView("days");
                }}
                className={cn(
                  "h-9 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted/50 text-foreground hover:bg-accent",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : panelView === "years" ? (
        <div
          className="grid grid-cols-3 gap-1.5 py-1"
          role="grid"
          aria-label="选择年份"
          data-testid={`${testIdPrefix}-year-grid`}
        >
          {yearChoices.map((yr) => {
            const active = yr === viewYear;
            return (
              <button
                key={yr}
                type="button"
                disabled={yr < 1900 || yr > 2100}
                aria-pressed={active}
                onClick={() => {
                  visitMonth(yr, viewMonth);
                  setPanelView("months");
                }}
                className={cn(
                  "num h-9 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted/50 text-foreground hover:bg-accent",
                )}
              >
                {yr}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {/* 中文周次表头 一二三四五六日 */}
          <div
            className="grid grid-cols-7 gap-0.5 text-center"
            role="row"
            data-testid={`${testIdPrefix}-weekdays`}
          >
            {CHINESE_WEEKDAYS.map((wd, idx) => (
              <span
                key={wd}
                role="columnheader"
                className={cn(
                  "py-1 text-2xs font-medium",
                  idx >= 5 ? "text-muted-foreground/80" : "text-muted-foreground",
                )}
              >
                {wd}
              </span>
            ))}
          </div>

          {/* 42 格日期网格，支持方向键漫游焦点 */}
          <div
            {...monthMotion}
            role="grid"
            aria-label={`${viewYear}年${viewMonth}月日历`}
            onKeyDown={handleGridKeyDown}
            onMouseLeave={() => onHoverDate?.(null)}
            className="ys-calendar-swipe ys-picker-grid grid grid-cols-7 gap-0.5"
            data-testid={`${testIdPrefix}-day-grid`}
          >
            {cells.map((cell) => {
              const disabled = isDateDisabled(cell.iso, minDate, maxDate);
              const isToday = cell.iso === todayIso;
              const isFocused = cell.iso === focusedIso;
              const isSelectedSingle = mode === "single" && selectedIso === cell.iso;
              const isRangeStart = previewRange !== null && cell.iso === previewRange.start;
              const isRangeEnd = previewRange !== null && cell.iso === previewRange.end;
              const isInRange =
                previewRange !== null &&
                compareIsoDate(cell.iso, previewRange.start) > 0 &&
                compareIsoDate(cell.iso, previewRange.end) < 0;
              const isSelected = isSelectedSingle || isRangeStart || isRangeEnd;

              return (
                <button
                  key={cell.iso}
                  type="button"
                  role="gridcell"
                  disabled={disabled}
                  data-iso={cell.iso}
                  data-today={isToday || undefined}
                  data-selected={isSelected || undefined}
                  data-in-range={isInRange || undefined}
                  aria-label={formatChineseDateLabel(cell.iso)}
                  aria-selected={isSelected}
                  aria-current={isToday ? "date" : undefined}
                  tabIndex={isFocused ? 0 : -1}
                  onFocus={() => setFocusedIso(cell.iso)}
                  onMouseEnter={() => onHoverDate?.(cell.iso)}
                  onClick={() => {
                    if (disabled) return;
                    setFocusedIso(cell.iso);
                    onSelectDate(cell.iso);
                  }}
                  className={cn(
                    "num relative grid h-8 w-full place-items-center rounded-lg text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35",
                    !cell.inCurrentMonth && "text-muted-foreground/55",
                    cell.inCurrentMonth && !isSelected && "text-foreground",
                    isInRange && !isSelected && "bg-primary/12 text-foreground",
                    !isSelected && !isInRange && "hover:bg-accent",
                    isSelected && "bg-primary font-semibold text-primary-foreground",
                    isToday && !isSelected && "font-semibold ring-1 ring-inset ring-primary/60",
                  )}
                >
                  <span>{cell.day}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 底部提示栏 */}
      <div className="flex items-center justify-between border-t border-border pt-2 text-2xs text-muted-foreground">
        <span>
          {mode === "range"
            ? draftStart
              ? `已选开始：${draftStart}，请选择结束日期`
              : "支持方向键移动与回车确认"
            : "方向键切换日期，回车确认"}
        </span>
        <button
          type="button"
          onClick={() => {
            jumpToIso(todayIso, false);
            if (mode === "single" && !isDateDisabled(todayIso, minDate, maxDate)) {
              onSelectDate(todayIso);
            }
          }}
          className="font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          回到今天
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// DatePicker (Single Date)
// ============================================================================

export interface DatePickerProps {
  /** YYYY-MM-DD 格式值 */
  value: string;
  onValueChange: (nextIso: string) => void;
  placeholder?: string;
  today?: string;
  minDate?: string;
  maxDate?: string;
  clearable?: boolean;
  disabled?: boolean;
  size?: "sm" | "default";
  /** 是否通过 Radix Portal 挂载至 body（默认 true，z-[75] 防 Dialog/Sheet 遮挡） */
  portal?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "data-testid"?: string;
}

export function DatePicker({
  value,
  onValueChange,
  placeholder = "选择日期",
  today,
  minDate,
  maxDate,
  clearable = false,
  disabled = false,
  size = "default",
  portal = true,
  id,
  className,
  "aria-label": ariaLabel = "选择日期",
  "aria-invalid": ariaInvalid,
  "data-testid": testId = "date-picker",
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const todayIso = React.useMemo(
    () => (today && parseIsoDateParts(today) ? today : getLocalTodayIso()),
    [today],
  );

  const hasValidValue = Boolean(value && parseIsoDateParts(value));

  const content = (
    <Popover.Content
      align="start"
      sideOffset={6}
      avoidCollisions
      collisionPadding={16}
      data-slot="date-picker-content"
      onOpenAutoFocus={focusTouchCalendar}
      data-testid={`${testId}-popover`}
      onWheel={(e) => e.stopPropagation()}
      className="ys-spatial-sheet z-[75] rounded-xl bg-popover p-0 text-popover-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95"
    >
      <CalendarPanel
        mode="single"
        selectedIso={hasValidValue ? value : undefined}
        todayIso={todayIso}
        minDate={minDate}
        maxDate={maxDate}
        testIdPrefix={testId}
        onSelectDate={(iso) => {
          onValueChange(iso);
          setOpen(false);
        }}
        onRequestClose={() => setOpen(false)}
      />
    </Popover.Content>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div className={cn("inline-flex items-center", className)}>
        <Popover.Trigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            aria-invalid={ariaInvalid}
            data-slot="date-picker-trigger"
            data-testid={testId}
            className={cn(
              "inline-flex w-full items-center justify-between gap-2 rounded-[10px] border border-input bg-transparent px-3 text-left text-sm transition-[color,box-shadow,border-color] outline-none hover:border-foreground/25 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive",
              size === "sm" ? "h-8 text-xs" : "h-10 text-sm",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <CalendarIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span
                className={cn(
                  "num truncate",
                  hasValidValue ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {hasValidValue ? `${value} (${formatChineseDateLabel(value)})` : placeholder}
              </span>
            </span>
            {clearable && hasValidValue && !disabled ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label="清除日期"
                data-testid={`${testId}-clear`}
                onClick={(e) => {
                  e.stopPropagation();
                  onValueChange("");
                }}
                className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </span>
            ) : null}
          </button>
        </Popover.Trigger>
      </div>
      {portal ? <Popover.Portal>{content}</Popover.Portal> : content}
    </Popover.Root>
  );
}

// ============================================================================
// DateRangePicker
// ============================================================================

export interface DateRangePickerProps {
  value: DateRangeValue;
  onValueChange: (nextRange: DateRangeValue) => void;
  placeholder?: string;
  today?: string;
  minDate?: string;
  maxDate?: string;
  clearable?: boolean;
  disabled?: boolean;
  size?: "sm" | "default";
  portal?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

export function DateRangePicker({
  value,
  onValueChange,
  placeholder = "选择日期范围",
  today,
  minDate,
  maxDate,
  clearable = false,
  disabled = false,
  size = "default",
  portal = true,
  id,
  className,
  "aria-label": ariaLabel = "选择日期范围",
  "data-testid": testId = "date-range-picker",
}: DateRangePickerProps) {
  const [open, setOpen] = React.useState(false);
  const [draftStart, setDraftStart] = React.useState<string | null>(null);
  const [hoverIso, setHoverIso] = React.useState<string | null>(null);

  const todayIso = React.useMemo(
    () => (today && parseIsoDateParts(today) ? today : getLocalTodayIso()),
    [today],
  );

  const hasValidRange = Boolean(
    parseIsoDateParts(value.start) && parseIsoDateParts(value.end),
  );

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setDraftStart(null);
      setHoverIso(null);
    }
  };

  const handlePickDate = (iso: string) => {
    if (!draftStart) {
      setDraftStart(iso);
      return;
    }
    const ordered: DateRangeValue =
      compareIsoDate(draftStart, iso) <= 0
        ? { start: draftStart, end: iso }
        : { start: iso, end: draftStart };
    onValueChange(ordered);
    setDraftStart(null);
    setHoverIso(null);
    setOpen(false);
  };

  const content = (
    <Popover.Content
      align="start"
      sideOffset={6}
      avoidCollisions
      collisionPadding={16}
      data-slot="date-range-picker-content"
      onOpenAutoFocus={focusTouchCalendar}
      data-testid={`${testId}-popover`}
      onWheel={(e) => e.stopPropagation()}
      className="ys-spatial-sheet z-[75] rounded-xl bg-popover p-0 text-popover-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95"
    >
      <CalendarPanel
        mode="range"
        rangeValue={value}
        draftStart={draftStart}
        hoverIso={hoverIso}
        todayIso={todayIso}
        minDate={minDate}
        maxDate={maxDate}
        testIdPrefix={testId}
        onSelectDate={handlePickDate}
        onHoverDate={setHoverIso}
        onSelectPresetRange={(range) => {
          onValueChange(range);
          setDraftStart(null);
          setOpen(false);
        }}
        onRequestClose={() => handleOpenChange(false)}
      />
    </Popover.Content>
  );

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <div className={cn("inline-flex items-center", className)}>
        <Popover.Trigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-slot="date-range-picker-trigger"
            data-testid={testId}
            className={cn(
              "inline-flex w-full items-center justify-between gap-2 rounded-[10px] border border-input bg-transparent px-3 text-left text-sm transition-[color,box-shadow,border-color] outline-none hover:border-foreground/25 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50",
              size === "sm" ? "h-8 text-xs" : "h-10 text-sm",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <CalendarIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span
                className={cn(
                  "num truncate",
                  hasValidRange ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {hasValidRange ? `${value.start} 至 ${value.end}` : placeholder}
              </span>
            </span>
            {clearable && hasValidRange && !disabled ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label="清除日期范围"
                data-testid={`${testId}-clear`}
                onClick={(e) => {
                  e.stopPropagation();
                  onValueChange({ start: "", end: "" });
                }}
                className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </span>
            ) : null}
          </button>
        </Popover.Trigger>
      </div>
      {portal ? <Popover.Portal>{content}</Popover.Portal> : content}
    </Popover.Root>
  );
}
