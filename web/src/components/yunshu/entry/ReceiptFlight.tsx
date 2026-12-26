import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useMotionMode } from "@/lib/motion/use-motion";

type CoinAnchor = Pick<DOMRect, "x" | "y" | "width" | "height">;

/** Sample a shallow arc once in viewport coordinates. */
export function coinFrames(start: CoinAnchor, end: CoinAnchor, lane: number): Keyframe[] {
  const dx = end.x + end.width / 2 - start.x - start.width / 2;
  const dy = end.y + end.height / 2 - start.y - start.height / 2;
  const lift = Math.min(104, Math.abs(dy) * .34);
  return Array.from({ length: 21 }, (_, i) => {
    const t = i / 20;
    const arc = 4 * t * (1 - t);
    const x = start.x + start.width / 2 + dx * t + lane * 36 * arc;
    const y = start.y + start.height / 2 + dy * t - lift * arc;
    return {
      transform: `translate3d(${x}px,${y}px,0) rotate(${lane * 32 * arc}deg) rotateY(${360 * t}deg) scale(${.65 + .45 * arc})`,
      opacity: Math.min(1, t * 8, (1 - t) * 6),
    };
  });
}

export function ReceiptFlight({ origin, target }: {
  origin: DOMRect;
  target: RefObject<HTMLElement | null>;
}) {
  const layer = useRef<HTMLSpanElement>(null);
  const mode = useMotionMode();
  const [finished, setFinished] = useState(false);
  useLayoutEffect(() => {
    if (finished) return;
    const amount = target.current;
    if (!amount || !layer.current || mode !== "expressive" || typeof amount.animate !== "function") {
      setFinished(true);
      return;
    }
    const end = amount.getBoundingClientRect();
    if (end.bottom < 0 || end.top > innerHeight || amount.closest("[inert]")) {
      setFinished(true);
      return;
    }
    const flights = Array.from(layer.current.children, (el, i) =>
      el.animate(coinFrames(origin, end, i - 1), { duration: 450, delay: i * 65, easing: "ease-out" }),
    );
    let active = true;
    const stop = () => { if (active) setFinished(true); };
    void Promise.allSettled(flights.map(a => a.finished)).then(stop);
    window.addEventListener("resize", stop);
    // 账本队列移除行时会触发文档的滚动锚定。抽屉固定在视口上，只在抽屉内部滚动时取消。
    const sheet = amount.closest('[data-slot="sheet-content"]');
    sheet?.addEventListener("scroll", stop, true);
    const observer = new MutationObserver(() => {
      if (sheet?.hasAttribute("inert")) stop();
    });
    if (sheet) observer.observe(sheet, { attributes: true, attributeFilter: ["inert"] });
    return () => {
      active = false;
      observer.disconnect();
      flights.forEach(a => a.cancel());
      window.removeEventListener("resize", stop);
      sheet?.removeEventListener("scroll", stop, true);
    };
  }, [origin, target, mode, finished]);

  if (finished || mode !== "expressive" || typeof document === "undefined") return null;
  return createPortal(
    <span ref={layer} aria-hidden="true" className="ys-coin-flight"><i /><i /><i /></span>,
    document.body,
  );
}
