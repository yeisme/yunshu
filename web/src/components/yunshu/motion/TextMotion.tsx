import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { money } from "@/lib/format";
import { clamp01 } from "@/lib/motion/physics";
import { readMotionMode, useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/*
 * 文字 / 数字微动效模块。
 *
 * 契约（与 MotionPrimitives 保持一致）：
 * - React 永远持有可访问的终态文本；视觉层 aria-hidden，屏幕阅读器只读到最终值。
 * - 首帧（含 SSR / headless）就是可读终态：动效只做「视觉跟随」，不负责「让内容出现」。
 * - reduced 模式跳过位移与循环，直接呈现终态；不用 scale(0)，不写十六进制色值。
 * - 样式随模块注入（React 19 <style href> 去重），只引用项目令牌，不修改 style.css。
 */

/* ---------------- 模块样式 ---------------- */

const CSS = `
.ys-tm-root { display: inline-flex; align-items: baseline; }

/* 滚轮计数器：每位一列 0–9，列高 1em，窗口裁剪。 */
.ys-tm-win { display: inline-block; height: 1em; overflow: hidden; vertical-align: baseline; }
.ys-tm-col { display: flex; flex-direction: column; transform: translate3d(0, calc(var(--d, 0) * -10%), 0); transition: transform var(--m-snap) var(--ease-spring-snap); transition-delay: calc(var(--k, 0) * 18ms); will-change: transform; }
.ys-tm-col > span { display: block; height: 1em; line-height: 1; }
.ys-tm-root[data-motion="reduced"] .ys-tm-col { transition: none; will-change: auto; }

/* 遮罩上浮显现 */
.ys-tm-reveal { display: inline; }
.ys-tm-reveal-stage { display: inline-block; vertical-align: bottom; }
.ys-tm-mask { display: inline-block; overflow: hidden; vertical-align: bottom; padding-bottom: 0.08em; margin-bottom: -0.08em; }
.ys-tm-unit { display: inline-block; transform: translate3d(0, var(--rise, 110%), 0); animation: ys-tm-rise var(--m-lift) var(--ease-out-quart) var(--delay, 0ms) forwards; will-change: transform; }
.ys-tm-root[data-motion="subtle"] .ys-tm-unit { --rise: 60%; animation-duration: var(--m-expand); }
.ys-tm-root[data-motion="reduced"] .ys-tm-unit { transform: none; animation: none; will-change: auto; }
@keyframes ys-tm-rise { to { transform: translate3d(0, 0, 0); } }

/* 打字机光标：仅在流式进行中闪烁，完成后静止，reduced 永不闪烁。 */
.ys-tm-cursor { display: inline-block; width: 0.08em; min-width: 2px; height: 1.05em; margin-inline-start: 0.08em; background-color: currentColor; vertical-align: -0.18em; animation: ys-tm-blink 880ms steps(1, end) infinite; }
.ys-tm-cursor[data-blink="false"], .ys-tm-cursor:not([data-blink]) { animation: none; opacity: 1; }
.ys-tm-cursor[data-blink="true"] { opacity: 1; }
@keyframes ys-tm-blink { 50% { opacity: 0; } }

/* 增量浮动提示 */
.ys-tm-delta { display: inline-flex; align-items: baseline; gap: 0.25em; }
.ys-tm-delta-body { display: inline-block; animation: ys-tm-delta-rise var(--m-lift) var(--ease-out-quart) both; }
.ys-tm-delta[data-dir="down"] .ys-tm-delta-body { animation-name: ys-tm-delta-drop; }
.ys-tm-delta-label { font-size: 0.75em; opacity: 0.85; }
.ys-tm-root[data-motion="subtle"] .ys-tm-delta-body, .ys-tm-delta[data-motion="subtle"] .ys-tm-delta-body { --travel: 4px; animation-duration: var(--m-expand); }
.ys-tm-delta[data-motion="reduced"] .ys-tm-delta-body { animation: none; }
@keyframes ys-tm-delta-rise { from { opacity: 0; transform: translate3d(0, var(--travel, 8px), 0); } to { opacity: 1; transform: none; } }
@keyframes ys-tm-delta-drop { from { opacity: 0; transform: translate3d(0, calc(var(--travel, 8px) * -1), 0); } to { opacity: 1; transform: none; } }

/* 流光文字：具体渐变定义在 style.css（符合 visual 契约）。 */
.ys-tm-shimmer { color: var(--primary); background-clip: text; -webkit-background-clip: text; }
@keyframes ys-tm-shimmer { from { background-position: 120% 0; } to { background-position: -120% 0; } }

/* 徽章计数交叉淡入：两层交叉，缩放从 0.6 起（不用 scale(0)） */
.ys-tm-badge { position: relative; display: inline-grid; min-width: 1.5em; place-items: center; }
.ys-tm-badge-layer { grid-area: 1 / 1; animation: ys-tm-badge-pop var(--m-pop) var(--ease-spring-pop) both; }
.ys-tm-badge[data-motion="reduced"] .ys-tm-badge-layer { animation: none; }
@keyframes ys-tm-badge-pop { from { opacity: 0; transform: scale(0.6); } to { opacity: 1; transform: scale(1); } }

/* 翻牌词轮换：固定高度窗口 + 垂直翻入。 */
.ys-tm-flip { display: inline-grid; vertical-align: bottom; }
.ys-tm-flip-face { grid-area: 1 / 1; display: inline-block; overflow: hidden; backface-visibility: hidden; animation: ys-tm-flip-in var(--m-glide) var(--ease-out-quart) both; transform-origin: 50% 100%; }
.ys-tm-flip[data-motion="reduced"] .ys-tm-flip-face { animation: none; }
@keyframes ys-tm-flip-in { from { opacity: 0; transform: translate3d(0, -70%, 0) rotateX(-60deg); } to { opacity: 1; transform: none; } }

/* 币种切换滑入 */
.ys-tm-rollover { display: inline-block; animation: ys-tm-roll-in var(--m-glide) var(--ease-spring-glide) both; }
.ys-tm-root[data-motion="reduced"] .ys-tm-rollover, .ys-tm-rollover[data-motion="reduced"] { animation: none; }
@keyframes ys-tm-roll-in { from { opacity: 0; transform: translate3d(-0.35em, 0, 0); } to { opacity: 1; transform: none; } }

/* 荧光笔扫过：具体渐变定义在 style.css（符合 visual 契约）。 */
.ys-tm-sweep[data-play="true"] { background-size: 0% 0.52em; animation: ys-tm-sweep var(--m-reveal) var(--ease-out-quart) 80ms forwards; }
.ys-tm-sweep[data-motion="reduced"], .ys-tm-sweep[data-active="true"][data-play="false"] { background-size: 100% 0.52em; animation: none; }
@keyframes ys-tm-sweep { to { background-size: 100% 0.52em; } }

@media (prefers-reduced-motion: reduce) {
  .ys-tm-unit, .ys-tm-delta-body, .ys-tm-badge-layer, .ys-tm-flip-face, .ys-tm-rollover, .ys-tm-sweep { animation: none !important; transform: none !important; }
  .ys-tm-col { transition: none !important; transform: none !important; }
  .ys-tm-shimmer[data-active="true"] { animation: none !important; background-image: none; -webkit-text-fill-color: currentColor; }
  .ys-tm-sweep[data-play="true"] { background-size: 100% 0.52em; }
  .ys-tm-cursor { animation: none !important; }
}
`;

/**
 * 模块样式：React 19 的 href+precedence 负责 SSR 去重与提升，同一棵树只会输出一份 <style>。
 * 不用模块级「已注入」标记：那会在 SSR 多次独立渲染间泄漏状态，让后续渲染丢样式。
 */
function useStyles() {
  return <style href="ys-text-motion" precedence="default">{CSS}</style>;
}

/* ---------------- RollingCounter ---------------- */

export interface RollingCounterProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
  "data-testid"?: string;
}

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

/** 非有限数值一律按 0 处理，绝不渲染 "NaN" / "Infinity"。 */
function safeValue(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export interface CounterChar {
  ch: string;
  digit: boolean;
  /** 从右数的位序（0 = 个位）；决定落位错峰延迟 */
  place: number;
}

/** 把格式化后的数字拆成带位序的字符单元；分隔符原样保留。 */
export function splitCounterChars(text: string): CounterChar[] {
  const [intPart = "", fracPart = ""] = text.split(".");
  const fracDigits = fracPart.replace(/\D/g, "").length;
  const out: CounterChar[] = [];
  const push = (part: string, offset: number) => {
    let remaining = part.replace(/\D/g, "").length;
    for (const ch of part) {
      const isDigit = ch >= "0" && ch <= "9";
      if (isDigit) remaining -= 1;
      out.push({ ch, digit: isDigit, place: offset + remaining });
    }
  };
  push(intPart, fracDigits);
  if (text.includes(".")) out.push({ ch: ".", digit: false, place: 0 });
  push(fracPart, 0);
  return out;
}

function WheelDigit({ digit, place }: { digit: number; place: number }) {
  return (
    <span className="ys-tm-win" aria-hidden="true">
      <span className="ys-tm-col" style={{ "--d": digit, "--k": place } as CSSProperties}>
        {DIGITS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </span>
    </span>
  );
}

/** 逐位垂直滚轮数字计数器：整数位从右往左错峰落位，小数位同步。 */
export function RollingCounter({
  value,
  decimals = 0,
  prefix,
  suffix,
  className,
  "data-testid": testId,
}: RollingCounterProps) {
  const mode = useMotionMode();
  const places = Math.max(0, Math.min(6, Math.trunc(Number.isFinite(decimals) ? decimals : 0)));
  const text = safeValue(value).toFixed(places);
  const chars = splitCounterChars(text);
  const negative = text.startsWith("-");
  return (
    <>
      {useStyles()}
      <span
        className={cn("ys-tm-root num inline-flex items-baseline whitespace-nowrap tabular-nums", negative && "text-state-negative", className)}
        data-motion={mode}
        data-testid={testId}
      >
        {prefix && <span aria-hidden="true">{prefix}</span>}
        <span aria-hidden="true" className="inline-flex items-baseline">
          {chars.map((c, i) =>
            c.digit ? <WheelDigit key={i} digit={Number(c.ch)} place={c.place} /> : <Fragment key={i}>{c.ch}</Fragment>,
          )}
        </span>
        {suffix && <span aria-hidden="true">{suffix}</span>}
        <span className="sr-only">{`${prefix ?? ""}${text}${suffix ?? ""}`}</span>
      </span>
    </>
  );
}

/* ---------------- SplitTextReveal ---------------- */

export interface SplitTextRevealProps {
  text: string;
  by?: "char" | "word" | "line";
  staggerMs?: number;
  delayMs?: number;
  className?: string;
}

export interface TextRevealUnit {
  text: string;
  /** 单元后必须原样输出的空白 / 换行 */
  tail: string;
}

/** 按字符 / 词 / 行切分，保留空白与换行，保证拼接后与原文逐字相等。 */
export function splitTextUnits(text: string, by: "char" | "word" | "line"): TextRevealUnit[] {
  if (by === "line") {
    const lines = text.split("\n");
    return lines.map((line, i) => ({ text: line, tail: i < lines.length - 1 ? "\n" : "" }));
  }
  if (by === "word") {
    const out: TextRevealUnit[] = [];
    const re = /\S+|\s+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const chunk = m[0];
      const isWord = /\S/.test(chunk);
      out.push({ text: isWord ? chunk : "", tail: isWord ? "" : chunk });
    }
    return out;
  }
  return Array.from(text, (ch) => (ch === "\n" ? { text: "", tail: "\n" } : { text: ch, tail: "" }));
}

const REVEAL_MAX_STAGGER = 480;

/** 遮罩上浮逐字 / 词 / 行显现。SR 读完整句子；视觉单元带 overflow 遮罩。 */
export function SplitTextReveal({ text, by = "word", staggerMs = 28, delayMs = 0, className }: SplitTextRevealProps) {
  const mode = useMotionMode();
  const units = splitTextUnits(text, by);
  const step = Math.max(0, Number.isFinite(staggerMs) ? staggerMs : 0);
  const base = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
  let visibleIndex = 0;
  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-root ys-tm-reveal", className)} data-motion={mode}>
        <span className="sr-only">{text}</span>
        <span aria-hidden="true" className="ys-tm-reveal-stage">
          {units.map((u, i) => {
            if (!u.text) return <Fragment key={`t${i}`}>{u.tail}</Fragment>;
            const order = visibleIndex++;
            const delay = base + Math.min(REVEAL_MAX_STAGGER, order * step);
            return (
              <span className="ys-tm-mask" key={`u${i}`}>
                <span className="ys-tm-unit" style={{ "--delay": `${delay}ms` } as CSSProperties}>
                  {u.text}
                </span>
                {u.tail}
              </span>
            );
          })}
        </span>
      </span>
    </>
  );
}

/* ---------------- ScrambleText ---------------- */

export interface ScrambleTextProps {
  text: string;
  /** 改变即重新播放一次解码（undefined = 挂载时播放一次） */
  trigger?: unknown;
  durationMs?: number;
  charset?: string;
  className?: string;
}

export const SCRAMBLE_CHARSET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789#$%&";

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/** 确定性的伪随机字符：同一 (index, progress) 永远得到同一结果。 */
function noiseChar(index: number, salt: number, charset: string): string {
  const hash = (Math.imul(index + 1, 2654435761) ^ Math.imul(salt + 1, 40503)) >>> 0;
  return charset[hash % charset.length] ?? "";
}

/**
 * 字符解码：稳定进度从左到右推进，未稳定的位从 charset 取伪随机字符。
 * 纯函数：首帧不改长度，末帧与原文完全相等。
 */
export function scrambleFrame(text: string, progress: number, charset: string = SCRAMBLE_CHARSET): string {
  const p = clamp01(Number.isFinite(progress) ? progress : 0);
  if (p >= 1) return text;
  if (!charset) return text;
  const locked = p <= 0 ? 0 : Math.floor(easeOutCubic(p) * text.length);
  const salt = Math.floor(p * 1000);
  return Array.from(text, (ch, i) => (i < locked || ch === " " || ch === "\n" ? ch : noiseChar(i, salt, charset))).join("");
}

/** 字符解码过渡：适合配对码 / ID。终态永远由 React 持有。 */
export function ScrambleText({ text, trigger, durationMs = 620, charset = SCRAMBLE_CHARSET, className }: ScrambleTextProps) {
  const mode = useMotionMode();
  const visual = useRef<HTMLSpanElement>(null);
  const latest = useRef(text);
  latest.current = text;
  useLayoutEffect(() => {
    const el = visual.current;
    const finalText = latest.current;
    const node = el?.firstChild;
    if (!node || node.nodeType !== 3) return;
    const write = (s: string) => {
      node.nodeValue = s;
    };
    if (mode === "reduced" || readMotionMode() === "reduced" || !charset || finalText.length === 0) {
      write(finalText);
      return;
    }
    const duration = Math.max(1, mode === "subtle" ? Math.round(durationMs * 0.55) : durationMs);
    const start = performance.now();
    let raf = 0;
    write(scrambleFrame(finalText, 0, charset));
    const frame = (now: number) => {
      const t = clamp01((now - start) / duration);
      write(scrambleFrame(finalText, t, charset));
      if (t < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      write(latest.current);
    };
    // `trigger` 是显式重播信号；`text` 变化时 React 已写入新终态，不在此依赖里重复播放。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger, mode, durationMs, charset]);
  return (
    <>
      {useStyles()}
      <span className={cn("num whitespace-nowrap", className)} data-motion={mode}>
        <span aria-hidden="true" ref={visual}>{text}</span>
        <span className="sr-only">{text}</span>
      </span>
    </>
  );
}

/* ---------------- TypewriterStream ---------------- */

export interface TypewriterStreamProps {
  text: string;
  speedMs?: number;
  cursor?: boolean;
  onComplete?: () => void;
  className?: string;
}

/** 流式打字机 + 光标闪烁。reduced 直接呈现全文并立即完成。 */
export function TypewriterStream({ text, speedMs = 28, cursor = true, onComplete, className }: TypewriterStreamProps) {
  const mode = useMotionMode();
  const reduced = mode === "reduced";
  const [shown, setShown] = useState(() => (reduced ? text.length : 0));
  const total = text.length;
  const speed = Math.max(8, Number.isFinite(speedMs) ? speedMs : 28);
  const done = reduced || shown >= total;
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (reduced) {
      setShown(text.length);
      return;
    }
    if (shown >= total) return;
    const timer = window.setTimeout(() => setShown((n) => Math.min(total, n + 1)), speed);
    return () => window.clearTimeout(timer);
  }, [shown, total, speed, reduced, text.length]);

  useEffect(() => {
    if (done) onCompleteRef.current?.();
  }, [done]);

  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-root", className)} data-motion={mode} data-done={done ? "true" : undefined}>
        <span aria-hidden="true">{text.slice(0, shown)}</span>
        {cursor && <span className="ys-tm-cursor" aria-hidden="true" data-blink={!done && !reduced ? "true" : undefined} />}
        <span className="sr-only">{text}</span>
      </span>
    </>
  );
}

/* ---------------- NumberTickerDelta ---------------- */

export interface NumberTickerDeltaProps {
  /** 整数分；正数 = 增加，负数 = 减少，0 / 非有限数不渲染 */
  deltaMinor: number;
  currency?: string;
  label?: string;
  className?: string;
}

/** 数值变化浮动增量提示（如 +¥128）。0 与非法值返回 null，避免「+¥0」噪音。 */
export function NumberTickerDelta({ deltaMinor, currency = "CNY", label, className }: NumberTickerDeltaProps) {
  const mode = useMotionMode();
  if (!Number.isFinite(deltaMinor) || deltaMinor === 0) return null;
  const text = money(deltaMinor, currency, { sign: true });
  const positive = deltaMinor > 0;
  const spoken = `${label ? `${label} ` : ""}${text}`;
  return (
    <>
      {useStyles()}
      <span
        className={cn("ys-tm-delta num whitespace-nowrap", positive ? "text-state-positive" : "text-state-negative", className)}
        data-motion={mode}
        data-dir={positive ? "up" : "down"}
        role="status"
      >
        <span aria-hidden="true" className="ys-tm-delta-body" key={text}>
          {label && <span className="ys-tm-delta-label">{label}</span>}
          {text}
        </span>
        <span className="sr-only">{spoken}</span>
      </span>
    </>
  );
}

/* ---------------- GradientShimmerText ---------------- */

export interface GradientShimmerTextProps {
  children: ReactNode;
  active?: boolean;
  className?: string;
}

/** 柔和流光文字高亮；reduced 或 inactive 时为静态强调色，不播放流光。 */
export function GradientShimmerText({ children, active = true, className }: GradientShimmerTextProps) {
  const mode = useMotionMode();
  const play = active && mode !== "reduced";
  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-shimmer", className)} data-motion={mode} data-active={play ? "true" : undefined}>
        {children}
      </span>
    </>
  );
}

/* ---------------- MorphingBadgeCount ---------------- */

export interface MorphingBadgeCountProps {
  count: number;
  max?: number;
  className?: string;
}

/** 99+ 截断；负数与非法值按 0。 */
export function badgeCountLabel(count: number, max = 99): string {
  const c = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  const m = Number.isFinite(max) ? Math.max(1, Math.trunc(max)) : 99;
  return c > m ? `${m}+` : String(c);
}

/** 徽章数字变化平滑缩放交叉淡入。0 时仍渲染（保持布局稳定），由调用方决定是否隐藏。 */
export function MorphingBadgeCount({ count, max = 99, className }: MorphingBadgeCountProps) {
  const mode = useMotionMode();
  const label = badgeCountLabel(count, max);
  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-badge num", className)} data-motion={mode} data-zero={label === "0" ? "true" : undefined}>
        <span className="ys-tm-badge-layer" key={label}>{label}</span>
        <span className="sr-only">{label}</span>
      </span>
    </>
  );
}

/* ---------------- FlipWordCycler ---------------- */

export interface FlipWordCyclerProps {
  words: readonly string[];
  intervalMs?: number;
  className?: string;
}

/** 垂直翻牌词汇轮换。SR 读全部同义词；reduced 时固定显示第一个词，不循环。 */
export function FlipWordCycler({ words, intervalMs = 2400, className }: FlipWordCyclerProps) {
  const mode = useMotionMode();
  const list = words.length > 0 ? words : [""];
  const interval = Math.max(600, Number.isFinite(intervalMs) ? intervalMs : 2400);
  const loop = mode !== "reduced" && list.length > 1;
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!loop) return;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % list.length), interval);
    return () => window.clearInterval(timer);
  }, [loop, list.length, interval]);
  const current = list[index] ?? list[0] ?? "";
  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-flip", className)} data-motion={mode} data-loop={loop ? "true" : undefined}>
        <span className="sr-only">{list.join("，")}</span>
        <span aria-hidden="true" className="ys-tm-flip-face" key={index}>{current}</span>
      </span>
    </>
  );
}

/* ---------------- CurrencyRollover ---------------- */

export interface CurrencyRolloverProps {
  amountMinor: number | null;
  currency: string;
  className?: string;
}

/** 币种切换滑入过渡：金额与币种一起以 key 重挂载触发方向性滑动。 */
export function CurrencyRollover({ amountMinor, currency, className }: CurrencyRolloverProps) {
  const mode = useMotionMode();
  const text = money(amountMinor, currency);
  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-root num whitespace-nowrap", className)} data-motion={mode}>
        <span className="sr-only">{text}</span>
        <span aria-hidden="true" className="ys-tm-rollover" key={currency} dir="ltr">
          {text}
        </span>
      </span>
    </>
  );
}

/* ---------------- HighlightSweep ---------------- */

export interface HighlightSweepProps {
  children: ReactNode;
  active?: boolean;
  className?: string;
}

/** 关键词荧光笔扫过底纹高亮；reduced 时直接显示静态底纹，inactive 时不显示底纹。 */
export function HighlightSweep({ children, active = true, className }: HighlightSweepProps) {
  const mode = useMotionMode();
  const play = active && mode !== "reduced";
  return (
    <>
      {useStyles()}
      <span
        className={cn("ys-tm-sweep", className)}
        data-motion={mode}
        data-active={active ? "true" : undefined}
        data-play={play ? "true" : undefined}
        style={active ? undefined : { backgroundImage: "none" }}
      >
        {children}
      </span>
    </>
  );
}
