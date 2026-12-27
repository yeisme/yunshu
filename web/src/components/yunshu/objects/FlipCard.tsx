import { useLayoutEffect, useRef, type ReactNode } from "react";
import { readMotionMode } from "@/lib/motion/use-motion";
import type { MotionChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";

export interface FlipCardProps {
  front: ReactNode;
  back: ReactNode;
  flipped: boolean;
  className?: string;
  testId?: string;
  axis?: "Y" | "X";
  /** Only for a whole-card control without other interactive children. */
  onToggle?: () => void;
}

/** Follow the rotor's CSS transition, including shortened reversals and cancellation.
 * A late rejection from an interrupted turn must not clear the next turn's light. */
export function trackFlipTurn(card: HTMLElement, mode: MotionChoice) {
  if (mode === "reduced") return;
  const rotor = card.querySelector(".ys-flip-rotor");
  const turn = rotor?.getAnimations?.().find(
    (animation) => "transitionProperty" in animation && animation.transitionProperty === "transform",
  );
  if (!turn) return;
  // A symmetric, full 180° turn crosses edge-on halfway through. Partial turns
  // (drag previews and reversals) must rely on the compositor's actual angle.
  const effect = turn.effect as KeyframeEffect | null;
  const start = effect?.getKeyframes()[0]?.transform;
  const sourceNormal = card.dataset.flipped === "true" ? 1 : -1;
  if (typeof start === "string" && typeof DOMMatrixReadOnly !== "undefined" &&
      new DOMMatrixReadOnly(start).m33 * sourceNormal > 0.9999) {
    card.dataset.fullTurn = "true";
  }
  const duration = effect?.getTiming().duration;
  if (typeof duration === "number") card.style.setProperty("--turn-time", `${duration}ms`);
  card.dataset.turning = "true";
  let active = true;
  const finish = () => {
    if (!active) return;
    active = false;
    delete card.dataset.turning;
    delete card.dataset.fullTurn;
    if (typeof duration === "number") card.style.removeProperty("--turn-time");
  };
  void turn.finished.then(finish, finish);
  return finish;
}

/** The rotor is shared by booklets, tickets, decks and the motion preview.
 * Keep both faces mounted (including uncontrolled inputs). CSS handles the
 * visible side at the actual rotation angle, even when a turn is reversed. */
export function FlipCard({ front, back, flipped, className, testId, axis = "Y", onToggle }: FlipCardProps) {
  const root = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const previous = useRef(flipped);
  useLayoutEffect(() => {
    const changed = previous.current !== flipped;
    previous.current = flipped;
    // An internal "return" button just became inert. Never take focus from
    // an external switch, a deck gesture, or an independently opened dialog.
    const el = root.current;
    const face = lastFocused.current;
    if (el && face?.inert && (document.activeElement === document.body || face.contains(document.activeElement))) {
      el.querySelector<HTMLElement>(".ys-flip-face:not([inert])")?.focus({ preventScroll: true });
    }
    lastFocused.current = null;
    if (changed && el) return trackFlipTurn(el, readMotionMode());
  }, [flipped]);
  return (
    <div ref={root} className={cn("ys-flip", onToggle && "cursor-pointer", className)}
      data-axis={axis} data-flipped={flipped} data-testid={testId}
      role={onToggle ? "button" : undefined} aria-pressed={onToggle ? flipped : undefined}
      tabIndex={onToggle ? 0 : undefined} onClick={onToggle}
      onKeyDown={onToggle ? e => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          if (!e.repeat) onToggle();
        }
      } : undefined}>
      <div className="ys-flip-rotor">
        <div className="ys-flip-face ys-flip-front" aria-hidden={flipped} inert={flipped}
          tabIndex={-1} onFocusCapture={e => { lastFocused.current = e.currentTarget; }}>
          {front}
        </div>
        <div className="ys-flip-face ys-flip-back" aria-hidden={!flipped} inert={!flipped}
          tabIndex={-1} onFocusCapture={e => { lastFocused.current = e.currentTarget; }}>
          {back}
        </div>
      </div>
    </div>
  );
}
