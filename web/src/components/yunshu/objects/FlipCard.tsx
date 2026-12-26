import { useLayoutEffect, useRef, type ReactNode } from "react";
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

/** The rotor is shared by booklets, tickets, decks and the motion preview.
 * Keep both faces mounted (including uncontrolled inputs). CSS handles the
 * visible side at the actual rotation angle, even when a turn is reversed. */
export function FlipCard({ front, back, flipped, className, testId, axis = "Y", onToggle }: FlipCardProps) {
  const root = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // An internal "return" button just became inert. Never take focus from
    // an external switch, a deck gesture, or an independently opened dialog.
    const el = root.current;
    const face = lastFocused.current;
    if (el && face?.inert && (document.activeElement === document.body || face.contains(document.activeElement))) {
      el.querySelector<HTMLElement>(".ys-flip-face:not([inert])")?.focus({ preventScroll: true });
    }
    lastFocused.current = null;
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
