import { useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { MotionChoice } from "@/lib/theme";
import { money } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { easeOutQuart, lerpMinor } from "@/lib/motion/physics";
import { readMotionMode, useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/* ---------------- AnimatedAmount ---------------- */

type SplitPreset = "kpi" | "deck" | "ticket";
/** 拆分只允许两种字号组合，保证 layout-audit 字号仍是 6 档。 */
const SPLIT_CLS: Record<SplitPreset, { int: string; minor: string }> = {
  kpi: { int: "text-3xl", minor: "text-base" }, // 30 / 16
  deck: { int: "text-3xl", minor: "text-base" }, // 30 / 16
  ticket: { int: "text-xl", minor: "text-xs" }, // 20 / 12
};

/** "−¥1,234.56" → { head: "−¥", int: "1,234", tail: ".56" }；"USD 124.99" → head "USD "。 */
export function splitMoneyText(text: string): { head: string; int: string; tail: string } {
  const m = /^([−+]?(?:¥|[A-Z]{3} )?)([\d,]+)(\.\d+)?$/.exec(text);
  return m ? { head: m[1] ?? "", int: m[2] ?? "", tail: m[3] ?? "" } : { head: "", int: text, tail: "" };
}

export interface AnimatedAmountProps {
  /** 整数分；null = 未知（显示 —，不是 0） */
  minor: number | null | undefined;
  currency?: string;
  whole?: boolean;
  sign?: boolean;
  split?: SplitPreset;
  className?: string;
  "data-testid"?: string;
}

function writeText(el: HTMLElement | null, text: string) {
  const node = el?.firstChild;
  if (node?.nodeType === Node.TEXT_NODE) node.nodeValue = text;
}

const interpolate = (from: number, to: number, t: number) => from * (1 - t) + to * t;

// React owns the accessible final value. Only the visual text nodes follow frames.
function useNumberTween(
  value: number | null,
  mode: MotionChoice,
  write: (value: number) => void,
  interpolateFrame: typeof interpolate,
) {
  const displayed = useRef(value);
  const paint = useRef(write);
  useLayoutEffect(() => { paint.current = write; });
  useLayoutEffect(() => {
    const from = displayed.current;
    displayed.current = value;
    if (value === null) return;
    if (from === null || from === value || mode === "reduced" || readMotionMode() === "reduced") {
      paint.current(value);
      return;
    }
    const duration = mode === "subtle" ? 160 : 260;
    const start = performance.now();
    let raf: number;
    const frame = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / duration));
      const next = t === 1 ? value : interpolateFrame(from, value, easeOutQuart(t));
      displayed.current = next;
      paint.current(next);
      if (t < 1) raf = requestAnimationFrame(frame);
    };
    displayed.current = from;
    paint.current(from);
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [value, mode, interpolateFrame]);
}

function AmountText({ minor, currency, whole, sign, split, mode }: AnimatedAmountProps & { mode: MotionChoice }) {
  const headRef = useRef<HTMLSpanElement>(null);
  const intRef = useRef<HTMLSpanElement>(null);
  const tailRef = useRef<HTMLSpanElement>(null);
  const format = (n: number | null) => money(n, currency, { whole, sign });
  const finalText = format(minor ?? null);
  useNumberTween(minor ?? null, mode, (n) => {
    const text = format(n);
    if (!split) return writeText(intRef.current, text);
    const { head, int, tail } = splitMoneyText(text);
    writeText(headRef.current, head);
    writeText(intRef.current, int);
    writeText(tailRef.current, tail);
  }, lerpMinor);
  if (!split) return <span ref={intRef}>{finalText}</span>;
  const parts = splitMoneyText(finalText);
  return <>
    <span ref={headRef} className={SPLIT_CLS[split].minor}>{parts.head}</span>
    <span ref={intRef} className={SPLIT_CLS[split].int}>{parts.int}</span>
    <span ref={tailRef} className={SPLIT_CLS[split].minor}>{parts.tail}</span>
  </>;
}

const digits = Array.from({ length: 10 }, (_, i) => i);

function Odometer({ text }: { text: string }) {
  const { head, int, tail } = splitMoneyText(text);
  const places = (part: string, offset: number) => Array.from(part, (char, i) => {
    const place = part.slice(i + 1).replace(/\D/g, "").length + offset;
    const key = part.length - i;
    return /\d/.test(char) ? (
      <span key={key} className="ys-odo-win">
        <span className="ys-odo-col" style={{ "--d": Number(char), "--k": place } as CSSProperties}>
          {digits.map((digit) => <span key={digit}>{digit}</span>)}
        </span>
      </span>
    ) : <span key={key}>{char}</span>;
  });
  return <>
    <span className="text-base">{head}</span>
    <span className="ys-odo text-3xl">{places(int, tail.replace(/\D/g, "").length)}</span>
    <span className="ys-odo text-base">{places(tail, 0)}</span>
  </>;
}

export function AnimatedAmount({ minor, currency = "CNY", whole, sign, split, className, "data-testid": testId }: AnimatedAmountProps) {
  const { masked } = usePrivacy();
  const mode = useMotionMode();
  const value = minor != null && Number.isSafeInteger(minor) ? minor : null;
  if (masked) return (
    <span data-privacy-masked="true" className={cn("num whitespace-nowrap", className)} title="隐私遮罩已开启 (⌘⇧P)" data-testid={testId}>
      {PRIVACY_MASK_TEXT}
    </span>
  );
  const finalText = money(value, currency, { whole, sign });
  return (
    <span className={cn("num inline-flex items-baseline whitespace-nowrap", className)} title={value == null ? "未知，不等于 0" : undefined} data-testid={testId}>
      <span aria-hidden="true" className="inline-flex items-baseline" key={`${currency}-${split}-${Boolean(whole)}-${Boolean(sign)}`}>
        {split === "deck" && value !== null && mode === "expressive" ? <Odometer text={finalText} /> : (
          <AmountText minor={value} currency={currency} whole={whole} sign={sign} split={split} mode={mode} />
        )}
      </span>
      <span className="sr-only">{finalText}</span>
    </span>
  );
}

export interface AnimatedNumberProps {
  value: number | null;
  format: (n: number) => string;
  nullText: string;
}

export function AnimatedNumber({ value, format, nullText }: AnimatedNumberProps) {
  const mode = useMotionMode();
  const visual = useRef<HTMLSpanElement>(null);
  const valid = value != null && Number.isFinite(value) ? value : null;
  const text = valid == null ? nullText : format(valid);
  useNumberTween(valid, mode, (n) => writeText(visual.current, format(n)), interpolate);
  return <span className="num whitespace-nowrap">
    <span aria-hidden="true" ref={visual}>{text}</span><span className="sr-only">{text}</span>
  </span>;
}

/* ---------------- RubberStamp ---------------- */

export type StampLabel = "已扣" | "已确认" | "已达成" | "已回本";

export interface RubberStampProps {
  label: StampLabel;
  /** 上弧印文：可核对的事实，如 "12.01"；无事实传 null 不印 */
  arc?: string | null;
  /** 下弧印文：来源短名，如 "招行 · 1234"（≤ 8 字）；无则不印，禁止装饰文字 */
  foot?: string | null;
  size?: 40 | 56 | 64;
  /** 只有状态「本会话刚发生」时为 true（由数据差分决定） */
  animate?: boolean;
  decorative?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function RubberStamp({ label, arc = null, foot = null, size = 56, animate = false, decorative = false, className, "data-testid": testId }: RubberStampProps) {
  const uid = useId();
  const inkId = `ys-ink-${uid}`;
  const topId = `ys-arc-t-${uid}`;
  const footId = `ys-arc-b-${uid}`;
  const mode = useMotionMode();
  const play = animate && mode !== "reduced";
  const a11y = decorative
    ? { "aria-hidden": true as const }
    : { role: "img" as const, "aria-label": arc ? `${label} · ${arc}` : label };
  return (
    <span
      className={cn("ys-stamp-wrap", mode === "subtle" && "after:hidden", className)}
      data-animate={play ? "true" : undefined}
      data-testid={testId}
      style={{ "--stamp-size": `${size}px` } as CSSProperties}
    >
      <svg viewBox="0 0 64 64" className="ys-stamp" focusable="false" {...a11y}>
        <defs>
          <filter id={inkId} x="-10%" y="-10%" width="120%" height="120%">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" seed="7" result="n" />
            <feDisplacementMap in="SourceGraphic" in2="n" scale="1.4" xChannelSelector="R" yChannelSelector="G" />
          </filter>
          <path id={topId} d="M 12.5 32 A 19.5 19.5 0 0 1 51.5 32" />
          <path id={footId} d="M 14 33 A 18 18 0 0 0 50 33" />
        </defs>
        <g filter={`url(#${inkId})`} fill="none" stroke="currentColor">
          <circle cx="32" cy="32" r="29.5" strokeWidth="2.4" />
          <circle cx="32" cy="32" r="25" strokeWidth="0.9" />
          {arc && (
            <text fontSize="6" letterSpacing="0.8" fill="currentColor" stroke="none">
              <textPath href={`#${topId}`} startOffset="50%" textAnchor="middle">{arc}</textPath>
            </text>
          )}
          {foot && (
            <text fontSize="5.4" letterSpacing="1.2" fill="currentColor" stroke="none">
              <textPath href={`#${footId}`} startOffset="50%" textAnchor="middle">{foot}</textPath>
            </text>
          )}
          <text x="32" y="36.6" fontSize={label.length >= 3 ? 11 : 13} fontWeight={600} textAnchor="middle" fill="currentColor" stroke="none">
            {label}
          </text>
        </g>
      </svg>
    </span>
  );
}

export interface TicketSplitBarProps {
  /** 已发生（已扣 / 已用 / 已回收），整数分 */
  doneMinor: number;
  /** 尚未发生（待扣 / 剩余 / 待回收），整数分；null = 未知 → 右段用既有 .hatch（缺口），不画未来斜纹 */
  restMinor: number | null;
  currency?: string;
  labels: { done: string; rest: string };
  tone?: "accent" | "positive" | "warning" | "negative";
  /** 超出额（预算超支 / 已回本超出），整数分 */
  overMinor?: number | null;
  /** 朱砂「今」刻：0..1 */
  marker?: { at: number; label: string; "data-testid"?: string } | null;
  size?: "md" | "sm";
  role?: "group" | "progressbar";
  ariaLabel: string;
  /** role="progressbar" 时必填 */
  progress?: { now: number; text: string };
  "data-testid"?: string;
}

export function TicketSplitBar({ doneMinor, restMinor, currency, labels, tone = "accent", overMinor, marker,
  size = "md", role = "group", ariaLabel, progress, "data-testid": testId }: TicketSplitBarProps) {
  const done = Math.max(0, doneMinor);
  const rest = restMinor == null ? null : Math.max(0, restMinor);
  const pct = rest === null ? 100 : done + rest > 0 ? (done / (done + rest)) * 100 : 0;
  const inside = size === "md" && pct >= 30 && pct <= 70;
  const over = overMinor != null && overMinor > 0;
  const caption = (label: string, amount: number | null) => (
    <span className="inline-flex flex-wrap items-baseline gap-x-1 text-xs">
      {label}<AnimatedAmount minor={amount} currency={currency} className="text-base font-semibold" />
    </span>
  );
  return (
    <div role={role} aria-label={ariaLabel} data-testid={testId}
      aria-valuemin={role === "progressbar" ? 0 : undefined} aria-valuemax={role === "progressbar" ? 100 : undefined}
      aria-valuenow={role === "progressbar" ? progress?.now : undefined}
      aria-valuetext={role === "progressbar" ? progress?.text : undefined}>
      <div className="ys-split-wrap">
        <div className="ys-split ys-progress-track" style={{ "--split-at": pct + "%" } as CSSProperties} data-size={size} data-tone={tone}
          data-over={over || undefined} data-empty={done === 0 ? "done" : rest === 0 ? "rest" : undefined}>
          <div className={cn("ys-split-done", !inside && "px-0!")}>{inside && caption(labels.done, doneMinor)}</div>
          <div className={cn("ys-split-rest", rest === null ? "hatch absolute! inset-y-0 right-0 w-3.5" : "ys-hatch-future", !inside && "px-0!")}>
            {inside && caption(labels.rest, restMinor)}
          </div>
        </div>
        {marker && <span className="ys-split-marker" title={marker.label} data-testid={marker["data-testid"]}
          style={{ "--marker-at": Math.max(0, Math.min(1, marker.at)) * 100 + "%" } as CSSProperties} />}
      </div>
      {!inside && <div className="mt-1 flex flex-wrap justify-between gap-x-2">
        {caption(labels.done, doneMinor)}{caption(labels.rest, restMinor)}
      </div>}
      {over && <div className="text-xs">超出 <AnimatedAmount minor={overMinor} currency={currency} /></div>}
    </div>
  );
}

export function IconTile({ size, children }: { size: 34 | 40 | 56 | 68; children: ReactNode }) {
  return <span className="ys-icon-tile" style={{ "--tile": size + "px" } as CSSProperties}>{children}</span>;
}
