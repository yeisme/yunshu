import { createElement, type ComponentType } from "react";
import type { LucideProps } from "lucide-react/icons";
export function wrapHandDrawn(UpstreamIcon: ComponentType<LucideProps>, displayName: string) {
  function HandDrawnFallback(props: LucideProps) {
    const className = ["ys-handdrawn-glyph", props.className].filter(Boolean).join(" ");
    return createElement(UpstreamIcon, { ...props, className, strokeLinecap: "round", strokeLinejoin: "round", filter: "url(#ys-handdrawn-ink)" });
  }
  HandDrawnFallback.displayName = displayName;
  return HandDrawnFallback;
}
