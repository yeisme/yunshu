import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type KeyboardEvent } from "react";
import { readMotionMode } from "@/lib/motion/use-motion";

// One gesture changes one month. Native vertical scroll, zoom and pointer
// cancellation take precedence, including gestures beginning over a button.
export function useCalendarMotion(month: string, step: (delta: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const suppressClick = useRef(false);
  const previous = useRef(month);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = month;
    const mode = readMotionMode();
    if (before === month || mode === "reduced" || !ref.current?.animate) return;
    const dx = (month > before ? 1 : -1) * (mode === "subtle" ? 6 : 20);
    const animation = ref.current.animate([
      { opacity: 0.45, transform: `translateX(${dx}px)` },
      { opacity: 1, transform: "translateX(0)" },
    ], { duration: mode === "subtle" ? 150 : 260, easing: "cubic-bezier(.16,1,.3,1)" });
    return () => animation.cancel();
  }, [month]);
  return {
    ref,
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      suppressClick.current = false;
      start.current = e.pointerType === "touch" && e.isPrimary ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
    },
    onPointerCancel() { start.current = null; },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      const from = start.current;
      start.current = null;
      if (!from || e.pointerId !== from.id) return;
      const dx = e.clientX - from.x, dy = e.clientY - from.y;
      if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
      suppressClick.current = true;
      step(dx > 0 ? -1 : 1);
    },
    onClickCapture(e: MouseEvent<HTMLDivElement>) {
      if (suppressClick.current && e.detail !== 0) {
        e.preventDefault();
        e.stopPropagation();
      }
      suppressClick.current = false;
    },
  };
}

export function useCalendarPreview(month: string, initialDate?: string) {
  const [active, setActive] = useState("");
  const [cursor, setCursor] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const clear = () => window.clearTimeout(timer.current);
  useEffect(() => { setActive(""); setCursor(""); return clear; }, [month]);
  // One Tab stop per month. Arrow keys move among dates inside the grid.
  const anchor = cursor.startsWith(month + "-") ? cursor :
    initialDate?.startsWith(month + "-") ? initialDate : month + "-01";
  return {
    active: active.startsWith(month + "-") ? active : "",
    cellProps(date: string) {
      return {
        "data-cal-date": date,
        tabIndex: date === anchor ? 0 : -1,
        onPointerEnter(e: PointerEvent<HTMLButtonElement>) {
          if (e.pointerType !== "mouse") return;
          clear();
          timer.current = window.setTimeout(() => setActive(date), 120);
        },
        onPointerLeave() { clear(); setActive(""); },
        onFocus(e: React.FocusEvent<HTMLButtonElement>) {
          setCursor(date);
          if (e.target.matches(":focus-visible")) { clear(); setActive(date); }
        },
        onBlur() { clear(); setActive(""); },
      };
    },
  };
}

export function handleCalendarKeys(e: KeyboardEvent<HTMLDivElement>) {
  if (e.altKey || e.metaKey || e.ctrlKey || e.defaultPrevented) return;
  const btn = (e.target as Element).closest<HTMLButtonElement>("button[data-cal-date]");
  if (!btn) return;
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-cal-date]:not(:disabled)"));
  const index = buttons.indexOf(btn);
  // A subscription grid can have just a few actionable dates, so a week
  // means seven calendar days, not seven buttons.
  const day = (el: HTMLButtonElement) => Number(el.dataset.calDate?.slice(-2));
  const next = e.key === "ArrowUp" ? buttons.findIndex(el => day(el) > day(btn) - 7) - 1
    : e.key === "ArrowDown" ? buttons.findIndex(el => day(el) >= day(btn) + 7)
    : { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[e.key];
  if (next == null) return;
  e.preventDefault();
  buttons[next]?.focus();
}
