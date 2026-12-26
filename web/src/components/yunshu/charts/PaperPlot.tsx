import { useId } from "react";
import "@/styles/paper-plots.css";

/** Shared by the app and offline showcase. Only a subpixel dry edge is
 * applied to ink, never to numbers, hit targets or entire chart surfaces. */
export function PlotDefinitions() {
  return <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true" focusable="false">
    <defs>
      <filter id="ys-handdrawn-ink" filterUnits="userSpaceOnUse" x="-5%" y="-8%" width="110%" height="116%" colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency=".45 .7" numOctaves="2" seed="32" result="fibres" />
        <feDisplacementMap in="SourceGraphic" in2="fibres" scale=".85" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <pattern id="ys-hatched-paper" width="6" height="6" patternUnits="userSpaceOnUse">
        <path d="M-1 2L2 -1M0 6L6 0M5 7L7 5" stroke="var(--ledger-canvas)" strokeOpacity=".32" strokeWidth=".9" />
      </pattern>
    </defs>
  </svg>;
}

/** The bottom and the top stay at the data coordinates. Build a shallow
 * bevel inside the bar, including for a negative or partially filled stack. */
export function PaperBar({ x, y, width, height, fill, opacity = 1, rx = 2, forecast }: {
  x: number; y: number; width: number; height: number; fill: string; opacity?: number; rx?: number; forecast?: boolean;
}) {
  const r = Math.max(0, Math.min(rx, height / 2, width / 3));
  const visible = width > 5 && height > 5;
  return <g className="ys-plot-bar" opacity={opacity} data-forecast={forecast || undefined}>
    <rect x={x} y={y} width={width} height={height} rx={r} fill={fill} />
    {visible && <>
      <rect x={x} y={y} width={width} height={height} rx={r} fill="url(#ys-hatched-paper)" opacity={forecast ? .95 : .5} />
      <path d={["M", x + 1.5, y + height - 2, "V", y + 2, "L", x + width - 2, y + 1.5].join(" ")}
        fill="none" stroke="var(--ledger-canvas)" strokeOpacity=".54" strokeWidth="1.2" />
      <path d={["M", x + width - 1.2, y + 2, "V", y + height - 1.2, "H", x + 2].join(" ")}
        fill="none" stroke="var(--ledger-ink)" strokeOpacity=".33" strokeWidth="1.6" />
    </>}
  </g>;
}

/** A movable reading rule, printed behind the selected point. */
export function ReadingRule({ x, top, bottom, color = "var(--ledger-green)" }: {
  x: number; top: number; bottom: number; color?: string;
}) {
  const id = useId();
  const h = Math.max(0, bottom - top);
  return <g className="ys-reading-rule" pointerEvents="none" aria-hidden="true" style={{ transform: "translateX(" + x + "px)" }}>
    <defs>
      <pattern id={id} width="12" height="20" patternUnits="userSpaceOnUse">
        <path d="M0 .5H7M0 5.5H3M0 10.5H4M0 15.5H3" stroke={color} strokeOpacity=".73" />
      </pattern>
    </defs>
    <rect x={-11} y={top} width={11} height={h} rx={1} fill="var(--ledger-cream)" fillOpacity=".6" />
    <rect x={-11} y={top} width={11} height={h} fill={"url(#" + id + ")"} />
    <path d={["M", 0, top, "V", bottom].join(" ")} stroke={color} strokeWidth="1.4" strokeOpacity=".86" />
    <path d={["M -3", top - 2, "h 6 l -3 5 Z"].join(" ")} fill={color} />
  </g>;
}

/** A die-cut rim and printer's register ticks behind the chart, not another data series. */
export function RingPaper({ x, y, radius, thickness, divisions = 48 }: {
  x: number; y: number; radius: number; thickness: number; divisions?: number;
}) {
  const inner = Math.max(1, radius - thickness / 2 - 3);
  return <g className="ys-plot-rim" pointerEvents="none" aria-hidden="true" fill="none">
    <circle cx={x} cy={y + 2} r={radius} stroke="var(--paper-shadow-far)" strokeWidth={thickness + 1} />
    <circle cx={x} cy={y} r={inner} stroke="var(--ledger-sub)" strokeOpacity=".55" strokeWidth={3}
      strokeDasharray={"1 " + Math.max(1, 2 * Math.PI * inner / divisions - 1)} />
  </g>;
}
