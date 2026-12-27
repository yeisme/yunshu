import type { LucideIcon } from "lucide-react";
import { AppWindow, Car, Cloud, Coffee, Fuel, Landmark, Music, Plane, Smartphone, Soup, Ticket, Train, Utensils } from "@/lib/ink-icons";
import { sceneForEntry } from "@/lib/icon-semantics";

interface SceneProps {
  merchant?: string | null;
  categoryId?: string | null;
  icon?: LucideIcon;
}

// Use a handful of little environments, never the merchant’s trademark.
const places = new Map<LucideIcon, string>();
function addPlace(icons: LucideIcon[], drawing: string) {
  for (const icon of icons) places.set(icon, drawing);
}
addPlace([Soup, Coffee, Utensils], // café table
  "M16 34Q13 32 13 24L23 23Q22 33 20 34M17 23Q18 18 16 14M21 23L23 17M23 25Q28 26 22 30M6 18L10 21M67 30Q73 15 82 27L85 32L67 32ZM72 25Q78 24 77 30M76 23Q81 23 81 29M69 18Q66 16 70 12");
addPlace([Car, Train, Plane, Fuel], // skyline and rails
  "M5 33L6 24L12 24L12 12L22 12L22 32M15 16L18 16M15 20L18 20M17 24L17 32M22 23L27 22L28 29M26 8L36 7M22 4L27 4M67 33Q74 19 78 22L86 33M73 32L82 19L89 32M62 38L77 40M10 39L19 38");
addPlace([Cloud, AppWindow, Smartphone, Music, Ticket], // desk and headphones
  "M9 31Q10 16 19 16C25 16 27 22 27 30M9 25L14 25L14 33L9 32M24 25L21 25L21 32L26 32M69 32L70 17L78 18L77 32M78 20L82 18L87 32L82 34ZM70 23L77 23M15 11L14 7M21 12L25 8M66 14L69 10");
addPlace([Landmark], // loose change
  "M6 29C6 25 22 24 22 28C21 32 6 33 6 29M7 29L7 33M22 28L22 33M11 24C9 19 27 19 26 23C26 26 14 27 11 24M26 23L26 28M73 32C67 26 71 14 79 15C87 18 82 32 76 33M75 30Q69 24 77 18M61 9L66 4");
const garden = "M20 33Q16 26 8 25C11 30 14 32 20 33Q13 25 17 18Q22 23 20 33Q22 24 28 24Q27 30 20 33ZM67 34Q70 27 70 20Q71 27 75 34M68 27L74 27M66 30L76 30M74 34L80 24L85 34M24 17L27 20M29 13L30 17";

/** Occupies only free space in a flex row. The actual scene is absolutely
 * positioned inside this zero-basis span and cannot squeeze the row label. */
export function RowPrint({ merchant, categoryId, icon }: SceneProps) {
  const Drawing = sceneForEntry(merchant, categoryId, icon);
  return <span className="ys-row-print" aria-hidden="true">
    <svg aria-hidden="true" className="ys-row-engraving" viewBox="0 0 94 44" fill="none" stroke="currentColor"
      strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <path d="M6 34.5Q35 33.1 79 34.1M17 37.3Q39 36.5 63 37.2M78 37.7L86 37M29 40L54 39.7"
        strokeWidth="1.15" />
      <path d={places.get(Drawing) ?? garden} strokeWidth="1.32" />
      <g transform="translate(30 2) rotate(-6 17 16)">
        <Drawing size={34} strokeWidth={1.34} />
      </g>
    </svg>
  </span>;
}
