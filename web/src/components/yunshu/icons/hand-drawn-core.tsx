import type { LucideProps } from "lucide-react/icons";
import { createElement, forwardRef, type ReactElement } from "react";

export type HandDrawnIconProps = LucideProps & { displayName?: string };
export type HandDrawnIcon = { (props: HandDrawnIconProps): ReactElement<LucideProps>; displayName: string };
export type LucideIcon = HandDrawnIcon;

export function createHandDrawnIcon(_displayName: string, paths: string[]): HandDrawnIcon {
  const Icon = forwardRef<SVGSVGElement, HandDrawnIconProps>(function HandDrawnGlyph(
    { size = 24, strokeWidth = 2.15, color, className, style, ...props },
    ref,
  ) {
    return createElement(
      "svg",
      {
        ...props,
        ref,
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: color ?? "currentColor",
        strokeWidth,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        className: ["ys-handdrawn-glyph", className, _displayName === "Ellipsis" ? "lucide-ellipsis" : null]
          .filter(Boolean)
          .join(" "),
        style,
        filter: "url(#ys-handdrawn-ink)",
        "aria-hidden": props["aria-label"] ? undefined : true,
      },
      // Offset marker/watercolor ink-wash bleed for unmistakable hand-drawn character
      createElement(
        "g",
        { fill: "currentColor", fillOpacity: 0.24, stroke: "none", transform: "translate(1.1 1.1)" },
        createElement("path", { d: paths[0] }),
      ),
      paths.map((d, i) => createElement("path", { key: i, d })),
    );
  });
  Icon.displayName = _displayName;
  return Icon as HandDrawnIcon;
}

// Bespoke hand-drawn Sparkles glyph (intentionally avoids `lucide-sparkles` class)
export const Sparkles = createHandDrawnIcon("Sparkles", [
  "M12 2.8 C12.6 7.4 14.6 9.4 19.2 10 C14.6 10.6 12.6 12.6 12 17.2 C11.4 12.6 9.4 10.6 4.8 10 C9.4 9.4 11.4 7.4 12 2.8 Z",
  "M19.2 15.5 C19.5 17.1 20.3 17.9 21.8 18.2 C20.3 18.5 19.5 19.3 19.2 20.8 C18.9 19.3 18.1 18.5 16.6 18.2 C18.1 17.9 18.9 17.1 19.2 15.5 Z",
]);

// Core Navigation & Planning & Tools Icons (organic hand-sketched Q/C bezier strokes)
export const PieChart = createHandDrawnIcon("PieChart", [
  "M11.6 3.2 C6.4 3.4 3.1 7.6 3.3 12.4 C3.5 17.6 7.8 21.1 12.8 20.8 C17.7 20.5 21.1 16.5 20.8 11.8 Q16.2 12.1 11.8 11.9 Q11.9 7.5 11.6 3.2 Z",
  "M14.2 2.8 C17.8 3.3 20.6 6.1 21.1 9.6 Q17.6 9.8 14.1 9.5 Q14.0 6.1 14.2 2.8 Z",
]);
export const Tags = createHandDrawnIcon("Tags", [
  "M3.4 5.2 Q7.8 4.8 11.8 5.3 Q16.2 9.4 20.3 13.8 Q16.8 17.4 13.5 20.6 Q9.1 16.2 4.8 11.9 Q3.6 8.6 3.4 5.2 Z",
  "M7.4 8.4 C7.8 8.0 8.5 8.1 8.6 8.7 C8.7 9.2 8.0 9.6 7.5 9.3 C7.1 9.0 7.1 8.6 7.4 8.4 Z",
  "M14.5 4.2 Q18.1 7.8 21.2 11.2",
]);
export const Tag = createHandDrawnIcon("Tag", [
  "M4.2 5.4 Q8.6 4.9 12.6 5.4 Q16.4 9.1 19.8 12.6 Q16.1 16.4 12.4 19.8 Q8.4 16.1 4.4 12.2 Q4.0 8.8 4.2 5.4 Z",
  "M8.1 8.8 C8.5 8.5 9.1 8.7 9.1 9.2 C9.1 9.7 8.4 10.0 8.0 9.6 C7.7 9.3 7.8 9.0 8.1 8.8 Z",
]);
export const ShieldCheck = createHandDrawnIcon("ShieldCheck", [
  "M12.1 3.1 Q15.8 4.8 19.2 5.9 Q19.5 11.4 17.8 15.6 Q15.4 19.1 12.0 20.9 Q8.6 19.0 6.2 15.5 Q4.5 11.2 4.8 5.8 Q8.4 4.7 12.1 3.1 Z",
  "M8.2 12.3 Q9.8 14.1 11.0 15.4 Q13.8 11.8 16.8 8.6",
]);
export const Compass = createHandDrawnIcon("Compass", [
  "M12.2 3.1 C6.9 3.0 3.0 7.1 3.2 12.3 C3.4 17.5 7.5 21.0 12.5 20.8 C17.6 20.6 21.1 16.4 20.8 11.5 C20.5 6.8 16.8 3.2 12.2 3.1 Z",
  "M15.8 8.2 Q14.3 11.4 13.1 13.9 Q10.6 15.0 8.2 15.8 Q9.6 12.7 10.8 10.2 Q13.2 9.1 15.8 8.2 Z",
]);
export const LayoutGrid = createHandDrawnIcon("LayoutGrid", [
  "M3.8 4.2 Q6.9 3.7 10.1 4.1 Q10.4 7.1 10.0 10.1 Q6.8 10.4 3.9 10.0 Q3.5 7.1 3.8 4.2 Z",
  "M13.9 4.0 Q17.0 3.7 20.1 4.2 Q20.4 7.1 19.9 10.0 Q16.9 10.3 13.8 9.9 Q13.6 7.0 13.9 4.0 Z",
  "M3.9 14.0 Q7.0 13.6 10.0 14.1 Q10.3 17.1 9.9 20.0 Q6.9 20.4 3.8 19.9 Q3.6 17.0 3.9 14.0 Z",
  "M14.0 13.9 Q17.1 13.6 20.2 14.1 Q20.4 17.1 20.0 20.1 Q17.0 20.3 13.9 19.9 Q13.7 16.9 14.0 13.9 Z",
]);
export const ReceiptText = createHandDrawnIcon("ReceiptText", [
  "M5.2 3.4 Q12.0 2.9 18.8 3.5 Q19.2 12.2 18.7 20.6 Q17.1 19.2 15.6 18.7 Q14.0 19.9 12.5 20.8 Q10.9 19.4 9.5 18.7 Q7.8 19.9 6.3 20.7 Q5.4 19.6 5.0 18.9 Q4.8 11.2 5.2 3.4 Z",
  "M8.2 8.1 Q12.1 7.7 15.8 8.2",
  "M8.1 11.9 Q11.9 12.3 15.7 11.8",
  "M8.3 15.6 Q10.8 15.4 13.4 15.7",
]);
export const WalletCards = createHandDrawnIcon("WalletCards", [
  "M3.8 7.2 Q11.0 6.7 18.4 7.1 Q20.2 7.3 20.1 9.2 Q20.3 13.6 19.9 18.2 Q19.8 20.1 17.9 19.9 Q11.2 20.3 5.6 19.9 Q3.8 19.8 3.9 17.9 Q3.6 12.5 3.8 7.2 Z",
  "M4.0 10.4 Q12.0 9.9 20.0 10.3",
  "M6.1 6.8 Q8.2 4.3 14.2 4.2 Q17.2 4.3 18.4 6.9",
  "M14.8 14.8 Q16.1 14.5 17.4 14.9",
]);
export const TrendingUp = createHandDrawnIcon("TrendingUp", [
  "M3.6 17.2 Q6.6 14.1 9.1 11.8 Q11.1 13.5 13.1 14.9 Q16.6 10.9 20.2 6.9",
  "M14.8 6.8 Q17.6 6.5 20.2 6.9 Q20.4 9.6 19.9 12.2",
]);
export const TrendingDown = createHandDrawnIcon("TrendingDown", [
  "M3.6 6.9 Q6.5 9.8 9.1 12.1 Q11.2 10.5 13.2 8.9 Q16.7 13.0 20.2 17.1",
  "M14.9 17.2 Q17.6 17.4 20.2 17.1 Q20.3 14.4 19.9 11.9",
]);
export const CalendarClock = createHandDrawnIcon("CalendarClock", [
  "M4.6 4.4 Q11.8 3.9 19.1 4.5 Q19.4 9.6 19.0 14.8 Q11.9 15.2 4.7 14.9 Q4.4 9.6 4.6 4.4 Z",
  "M8.1 2.4 Q7.9 4.2 8.2 5.9",
  "M15.8 2.3 Q16.1 4.2 15.7 5.9",
  "M13.8 17.6 C13.8 15.3 16.0 13.7 18.3 13.9 C20.6 14.1 22.1 16.1 21.8 18.4 C21.5 20.6 19.5 22.0 17.2 21.7 C15.1 21.4 13.8 19.6 13.8 17.6 Z",
  "M17.8 15.8 Q17.9 17.0 17.8 18.1 Q18.9 18.7 19.9 19.2",
]);
export const Bot = createHandDrawnIcon("Bot", [
  "M6.6 8.3 Q12.0 7.7 17.4 8.3 Q17.9 13.2 17.3 18.1 Q12.0 18.6 6.7 18.0 Q6.2 13.1 6.6 8.3 Z",
  "M12.0 4.1 Q12.2 6.0 11.9 8.0",
  "M9.1 4.1 Q12.0 3.7 14.9 4.2",
  "M9.8 12.1 C10.2 11.8 10.6 12.2 10.3 12.6",
  "M13.8 12.1 C14.2 11.8 14.6 12.2 14.3 12.6",
  "M9.2 15.6 Q12.0 16.3 14.8 15.5",
]);
export const Settings2 = createHandDrawnIcon("Settings2", [
  "M3.8 7.2 Q12.0 6.8 20.2 7.1",
  "M3.9 16.9 Q12.1 17.3 20.1 16.8",
  "M8.9 4.8 Q9.3 7.1 8.8 9.4",
  "M15.1 14.6 Q14.7 16.9 15.2 19.2",
]);
export const Search = createHandDrawnIcon("Search", [
  "M10.4 3.9 C6.7 4.0 3.9 6.9 4.1 10.5 C4.3 14.1 7.2 16.8 10.8 16.6 C14.3 16.4 16.9 13.5 16.6 9.9 C16.4 6.5 13.7 3.8 10.4 3.9 Z",
  "M14.8 14.6 Q17.5 17.3 20.2 20.1",
]);
export const SearchIcon = Search;
export const Plus = createHandDrawnIcon("Plus", [
  "M12.1 4.8 Q11.8 12.0 12.0 19.2",
  "M4.9 12.1 Q12.0 11.7 19.1 12.0",
]);
export const Check = createHandDrawnIcon("Check", ["M4.8 12.3 Q7.6 15.1 9.9 17.2 Q14.4 11.8 19.2 6.8"]);
export const CheckIcon = Check;
export const X = createHandDrawnIcon("X", [
  "M5.8 5.9 Q11.9 11.8 18.2 18.1",
  "M18.1 5.8 Q12.1 12.0 5.9 18.2",
]);
export const XIcon = X;
export const Ellipsis = createHandDrawnIcon("Ellipsis", [
  "M4.9 12.0 C5.2 11.7 5.7 12.1 5.3 12.4",
  "M11.8 11.9 C12.1 11.6 12.6 12.0 12.2 12.3",
  "M18.8 12.0 C19.1 11.7 19.6 12.1 19.2 12.4",
]);

// Category & Ledger Icons (all 48 category symbols with authentic hand-drawn strokes)
export const House = createHandDrawnIcon("House", [
  "M2.9 11.3 Q7.4 7.0 12.1 3.1 Q16.6 7.1 21.1 11.0 Q20.4 11.2 19.5 11.1 Q19.8 15.6 19.3 20.1 Q12.0 19.7 4.7 20.2 Q4.3 15.6 4.6 11.2 Q3.7 11.3 2.9 11.3 Z",
  "M9.1 20.0 Q8.8 16.8 9.2 13.9 Q12.0 13.6 14.9 14.0 Q15.2 16.9 14.8 20.0",
  "M16.2 6.4 Q16.3 4.6 16.1 3.5",
]);
export const Home = House;
export const Utensils = createHandDrawnIcon("Utensils", [
  "M5.6 3.2 Q5.4 7.4 5.8 10.9 Q7.5 12.8 9.2 10.8 Q9.5 7.1 9.1 3.1",
  "M7.4 3.2 Q7.6 11.6 7.3 20.2",
  "M16.9 3.1 Q17.2 11.5 16.8 20.1",
  "M16.9 3.2 C20.8 6.8 20.9 10.1 16.9 10.2",
]);
export const UtensilsCrossed = createHandDrawnIcon("UtensilsCrossed", [
  "M5.1 4.2 Q12.0 11.6 18.9 19.1",
  "M18.8 4.1 Q12.1 11.7 5.2 19.0",
  "M7.8 3.9 Q8.1 7.1 7.7 9.9",
  "M16.2 4.0 Q15.9 7.0 16.3 10.0",
]);
export const Coffee = createHandDrawnIcon("Coffee", [
  "M4.8 8.2 Q10.9 7.8 17.1 8.1 Q17.4 11.6 17.0 14.9 Q16.6 18.4 13.8 19.9 Q11.1 20.3 8.8 19.9 Q5.8 18.6 5.0 15.1 Q4.6 11.6 4.8 8.2 Z",
  "M17.1 10.1 C21.8 9.9 21.9 15.2 17.8 15.0",
  "M8.4 4.8 Q8.9 3.4 9.5 4.9",
  "M12.6 4.7 Q13.1 3.3 13.7 4.8",
]);
export const Soup = createHandDrawnIcon("Soup", [
  "M4.1 11.2 Q12.0 10.7 19.9 11.1 C19.1 17.1 16.1 20.1 12.1 19.9 C8.0 20.2 5.0 17.0 4.1 11.2 Z",
  "M7.1 7.2 Q7.9 4.9 9.1 7.1",
  "M11.9 7.0 Q12.9 4.7 14.0 7.1",
  "M16.8 7.2 Q17.8 5.0 18.9 7.1",
]);
export const Train = createHandDrawnIcon("Train", [
  "M6.1 4.1 Q12.0 3.6 17.9 4.2 Q18.4 10.8 17.8 17.1 Q12.0 19.2 6.2 17.0 Q5.7 10.6 6.1 4.1 Z",
  "M8.9 19.6 Q7.8 20.9 6.8 22.1",
  "M15.1 19.6 Q16.2 20.9 17.2 22.1",
  "M7.9 8.1 Q9.1 7.9 10.2 8.2",
  "M13.8 8.1 Q15.0 7.9 16.1 8.2",
]);
export const Car = createHandDrawnIcon("Car", [
  "M3.9 15.8 Q4.9 12.4 6.1 9.1 Q12.0 8.6 17.9 9.2 Q19.1 12.5 20.1 15.9 Q20.2 17.6 19.8 19.1 Q11.9 19.4 4.2 19.0 Q3.8 17.4 3.9 15.8 Z",
  "M6.8 9.0 Q7.9 7.0 9.1 5.1 Q12.0 4.8 15.0 5.2 Q16.1 7.1 17.1 9.1",
  "M7.0 16.9 C7.4 16.6 7.8 17.0 7.4 17.3",
  "M16.8 16.9 C17.2 16.6 17.6 17.0 17.2 17.3",
]);
export const Bus = createHandDrawnIcon("Bus", [
  "M5.1 4.2 Q12.0 3.7 18.9 4.1 Q19.3 11.6 18.8 19.0 Q12.0 19.3 5.2 18.9 Q4.8 11.5 5.1 4.2 Z",
  "M5.2 9.1 Q12.0 8.8 18.8 9.2",
  "M8.1 21.8 Q7.9 20.4 8.2 19.0",
  "M15.9 21.8 Q16.1 20.4 15.8 19.0",
  "M7.9 13.1 Q9.1 12.9 10.1 13.2",
  "M13.9 13.1 Q15.1 12.9 16.1 13.2",
]);
export const Bike = createHandDrawnIcon("Bike", [
  "M4.9 17.0 C4.9 15.1 6.3 13.8 8.0 13.9 C9.8 14.0 11.1 15.3 11.0 17.1 C10.9 18.8 9.6 20.0 7.9 20.0 C6.2 20.0 4.9 18.6 4.9 17.0 Z",
  "M14.9 17.0 C14.9 15.1 16.3 13.8 18.0 13.9 C19.8 14.0 21.1 15.3 21.0 17.1 C20.9 18.8 19.6 20.0 17.9 20.0 C16.2 20.0 14.9 18.6 14.9 17.0 Z",
  "M8.1 16.9 Q9.6 13.0 11.1 9.1 Q13.1 13.0 15.1 17.0 Q11.6 17.1 8.1 16.9",
  "M11.1 9.1 Q13.5 8.8 16.0 9.2",
]);
export const Fuel = createHandDrawnIcon("Fuel", [
  "M5.9 4.2 Q10.5 3.8 15.1 4.1 Q15.4 12.0 14.9 20.0 Q10.4 20.3 6.0 19.9 Q5.6 12.1 5.9 4.2 Z",
  "M15.0 7.1 Q16.6 6.9 18.0 7.2 Q19.1 8.6 20.0 10.1 Q20.3 14.1 19.9 18.1 C19.6 20.1 17.1 20.1 17.0 18.0 Q16.9 15.0 17.1 12.0",
  "M8.9 8.1 Q10.5 7.9 12.1 8.2",
]);
export const Plane = createHandDrawnIcon("Plane", [
  "M3.1 12.1 Q12.0 8.5 20.9 5.1 Q18.5 8.6 16.0 12.0 Q18.5 15.5 20.8 19.0 Q12.0 15.6 3.1 12.1 Z",
  "M10.1 10.0 Q9.8 7.0 10.2 4.1 Q11.6 6.6 13.0 9.1",
  "M10.1 14.0 Q9.9 17.0 10.2 19.9 Q11.6 17.4 13.1 14.9",
]);
export const Repeat = createHandDrawnIcon("Repeat", [
  "M3.9 8.2 Q11.0 7.7 18.0 8.1 Q16.6 6.5 15.1 5.0",
  "M20.1 15.8 Q13.0 16.3 6.0 15.9 Q7.5 17.5 9.0 19.0",
]);
export const Cloud = createHandDrawnIcon("Cloud", [
  "M6.1 18.1 Q12.0 18.5 17.9 17.9 C22.1 17.8 22.0 12.1 18.0 11.1 C17.1 5.9 10.1 4.9 8.0 10.1 C3.1 9.0 2.0 18.2 6.1 18.1 Z",
]);
export const AppWindow = createHandDrawnIcon("AppWindow", [
  "M4.1 5.2 Q12.0 4.7 19.9 5.1 Q20.3 12.0 19.8 18.9 Q12.0 19.4 4.2 18.9 Q3.8 12.1 4.1 5.2 Z",
  "M4.1 9.1 Q12.0 8.8 19.9 9.2",
  "M7.0 7.1 C7.3 6.8 7.7 7.1 7.4 7.4",
  "M10.0 7.1 C10.3 6.8 10.7 7.1 10.4 7.4",
]);
export const Laptop = createHandDrawnIcon("Laptop", [
  "M5.0 5.2 Q12.0 4.7 19.0 5.1 Q19.3 10.5 18.9 15.9 Q12.0 16.3 5.1 16.0 Q4.8 10.6 5.0 5.2 Z",
  "M3.1 19.1 Q12.0 18.6 20.9 19.0",
]);
export const Smartphone = createHandDrawnIcon("Smartphone", [
  "M7.1 3.2 Q12.0 2.8 16.9 3.1 Q17.3 12.0 16.8 20.9 Q12.0 21.3 7.2 20.9 Q6.8 12.1 7.1 3.2 Z",
  "M10.9 18.0 Q12.0 17.8 13.1 18.1",
]);
export const ShoppingBag = createHandDrawnIcon("ShoppingBag", [
  "M4.9 8.2 Q12.0 7.6 19.1 8.1 Q18.6 14.1 17.9 20.0 Q12.0 20.4 6.1 19.9 Q5.5 14.1 4.9 8.2 Z",
  "M8.9 8.1 C8.8 3.1 15.2 3.0 15.0 8.1",
]);
export const ShoppingCart = createHandDrawnIcon("ShoppingCart", [
  "M3.9 5.1 Q5.0 4.9 6.1 5.2 Q7.1 10.6 8.1 16.0 Q13.5 16.3 18.9 15.9 Q20.0 12.5 21.0 9.0 Q14.0 8.7 7.0 9.1",
  "M8.9 19.9 C9.2 19.6 9.6 20.0 9.2 20.3",
  "M16.9 19.9 C17.2 19.6 17.6 20.0 17.2 20.3",
]);
export const Shirt = createHandDrawnIcon("Shirt", [
  "M8.1 4.1 Q6.0 5.5 4.1 7.1 Q5.5 9.1 7.0 11.0 Q8.1 10.0 9.1 9.0 Q8.9 14.5 9.2 19.9 Q12.0 20.3 14.9 19.9 Q15.2 14.4 14.9 9.0 Q16.0 10.0 17.0 11.0 Q18.5 9.0 19.9 7.1 Q18.0 5.6 16.0 4.1 C14.0 7.1 10.1 7.0 8.1 4.1 Z",
]);
export const Package = createHandDrawnIcon("Package", [
  "M4.1 7.1 Q8.0 5.0 12.0 3.1 Q16.0 5.1 19.9 7.0 Q20.2 12.0 19.8 17.0 Q16.0 19.0 12.0 20.9 Q8.0 19.0 4.2 17.0 Q3.9 12.1 4.1 7.1 Z",
  "M4.2 7.2 Q8.1 9.1 12.0 11.0 Q16.0 9.0 19.8 7.1",
  "M12.0 11.0 Q12.2 16.0 11.9 20.9",
]);
export const HeartPulse = createHandDrawnIcon("HeartPulse", [
  "M12.0 20.1 C4.1 15.1 3.0 10.0 6.1 7.0 C8.1 4.9 10.1 7.0 12.0 9.1 C14.0 7.0 16.0 5.0 18.0 7.1 C21.0 10.0 19.9 15.1 12.0 20.1 Z",
  "M5.9 12.0 Q7.5 11.8 9.0 12.1 Q9.6 10.5 10.1 9.0 Q11.5 12.0 13.0 15.0 Q14.0 13.0 15.0 11.0 Q17.0 11.2 19.0 10.9",
]);
export const Stethoscope = createHandDrawnIcon("Stethoscope", [
  "M6.0 4.1 Q5.8 7.0 6.1 10.0 A4 4 0 0 0 14.0 10.0 Q14.2 7.0 13.9 4.1",
  "M6.0 4.1 Q5.0 3.9 4.0 4.2",
  "M14.0 4.1 Q15.0 3.9 16.0 4.2",
  "M14.0 14.0 A4 4 0 0 0 21.9 14.0 Q22.1 12.5 21.8 11.0",
]);
export const Dumbbell = createHandDrawnIcon("Dumbbell", [
  "M4.1 9.0 Q3.9 12.0 4.2 15.0",
  "M7.1 7.0 Q6.8 12.0 7.2 17.0",
  "M16.9 7.0 Q17.2 12.0 16.8 17.0",
  "M19.9 9.0 Q20.1 12.0 19.8 15.0",
  "M7.1 12.1 Q12.0 11.7 16.9 12.0",
]);
export const Pill = createHandDrawnIcon("Pill", [
  "M7.0 17.0 C4.5 14.5 4.8 10.8 7.1 9.0 Q11.1 7.0 15.0 5.1 C17.5 4.0 20.4 6.4 19.9 9.2 C19.5 11.4 18.8 12.6 18.8 12.9 Q14.9 15.0 11.0 17.0 C9.4 17.8 8.0 17.8 7.0 17.0 Z",
  "M8.1 10.1 Q12.0 13.1 15.9 16.0",
]);
export const Users = createHandDrawnIcon("Users", [
  "M9.0 11.1 C6.8 11.2 5.7 9.5 6.1 7.5 C6.4 5.8 7.9 4.9 9.4 5.2 C11.1 5.5 12.1 7.2 11.8 9.0 C11.5 10.4 10.3 11.1 9.0 11.1 Z",
  "M3.1 19.9 C3.2 15.0 14.8 15.0 15.0 19.9",
  "M16.0 6.1 C18.2 6.8 19.4 8.8 18.9 11.0",
  "M17.0 15.1 C20.8 15.2 21.9 18.0 22.0 19.9",
]);
export const Gift = createHandDrawnIcon("Gift", [
  "M4.1 10.1 Q12.0 9.6 19.9 10.0 Q20.2 15.0 19.8 19.9 Q12.0 20.4 4.2 19.9 Q3.8 15.1 4.1 10.1 Z",
  "M3.1 7.1 Q12.0 6.7 20.9 7.0 Q21.1 8.5 20.8 10.0 Q12.0 10.3 3.2 9.9 Q2.9 8.5 3.1 7.1 Z",
  "M12.0 7.0 Q12.2 13.5 11.9 19.9",
  "M12.0 7.0 C7.1 7.1 7.0 3.0 10.1 4.1 C12.0 5.0 12.1 7.0 12.0 7.0",
  "M12.0 7.0 C16.9 7.1 17.0 3.0 13.9 4.1 C12.0 5.0 11.9 7.0 12.0 7.0",
]);
export const BookOpen = createHandDrawnIcon("BookOpen", [
  "M4.1 5.1 C7.0 4.0 10.0 5.1 12.0 7.0 Q12.2 13.5 11.9 20.0 C9.9 18.0 7.0 17.1 4.1 18.0 Q3.9 11.5 4.1 5.1 Z",
  "M19.9 5.1 C17.0 4.0 14.0 5.1 12.0 7.0 Q11.8 13.5 12.1 20.0 C14.1 18.0 17.0 17.1 19.9 18.0 Q20.1 11.5 19.9 5.1 Z",
]);
export const GraduationCap = createHandDrawnIcon("GraduationCap", [
  "M3.1 9.1 Q7.5 6.5 12.0 4.1 Q16.5 6.6 20.9 9.0 Q16.4 11.5 12.0 14.0 Q7.5 11.5 3.1 9.1 Z",
  "M7.1 12.0 Q6.9 14.5 7.2 17.0 C10.0 20.0 14.0 20.0 16.9 17.0 Q17.1 14.5 16.9 12.0",
  "M20.9 9.0 Q21.2 12.5 20.8 16.0",
]);
export const Film = createHandDrawnIcon("Film", [
  "M5.1 4.1 Q12.0 3.7 18.9 4.2 Q19.2 12.0 18.8 19.9 Q12.0 20.3 5.2 19.9 Q4.8 12.1 5.1 4.1 Z",
  "M5.2 8.1 Q12.0 7.8 18.8 8.2",
  "M5.2 15.9 Q12.0 16.3 18.8 15.9",
  "M8.1 4.1 Q7.9 6.1 8.2 8.0",
  "M15.9 16.0 Q16.1 18.0 15.8 19.9",
]);
export const Music = createHandDrawnIcon("Music", [
  "M9.1 18.0 Q8.8 11.5 9.2 5.0 Q14.5 4.0 19.9 3.1 Q20.2 9.5 19.8 16.0",
  "M9.1 18.0 A3 3 0 1 0 9.1 12.0",
  "M19.8 16.0 A3 3 0 1 0 19.8 10.0",
]);
export const Gamepad2 = createHandDrawnIcon("Gamepad2", [
  "M5.0 9.1 Q12.0 8.6 19.0 9.1 C22.0 9.2 21.9 18.0 18.9 19.0 Q17.5 17.0 16.0 15.0 Q12.0 15.3 8.0 15.0 Q6.5 17.0 5.1 19.0 C2.1 18.0 2.0 9.2 5.0 9.1 Z",
  "M7.1 11.0 Q6.9 12.5 7.2 14.0",
  "M5.6 12.5 Q7.1 12.3 8.5 12.6",
  "M16.9 12.0 C17.2 11.7 17.6 12.1 17.2 12.4",
  "M18.9 14.0 C19.2 13.7 19.6 14.1 19.2 14.4",
]);
export const PawPrint = createHandDrawnIcon("PawPrint", [
  "M7.0 13.1 C3.1 14.0 4.1 20.0 8.0 19.0 C10.0 18.0 9.9 15.0 7.0 13.1 Z",
  "M17.0 13.1 C20.9 14.0 19.9 20.0 16.0 19.0 C14.0 18.0 14.1 15.0 17.0 13.1 Z",
  "M8.0 8.0 C6.5 7.9 5.8 6.4 6.5 5.0 C7.2 3.8 8.9 3.9 9.6 5.1 C10.2 6.3 9.5 8.0 8.0 8.0 Z",
  "M16.0 8.0 C14.5 7.9 13.8 6.4 14.5 5.0 C15.2 3.8 16.9 3.9 17.6 5.1 C18.2 6.3 17.5 8.0 16.0 8.0 Z",
  "M12.0 18.0 C8.1 16.0 9.1 11.0 12.0 10.0 C15.0 11.0 15.9 16.0 12.0 18.0 Z",
]);
export const Zap = createHandDrawnIcon("Zap", [
  "M13.1 2.2 Q9.0 7.6 5.0 13.0 Q8.0 13.2 11.0 12.9 Q10.4 17.5 10.1 21.9 Q14.5 16.0 19.0 10.1 Q16.0 9.9 13.0 10.1 Q13.2 6.1 13.1 2.2 Z",
]);
export const Droplets = createHandDrawnIcon("Droplets", [
  "M8.0 4.1 C4.1 9.0 4.1 14.0 8.0 16.0 C12.0 14.0 11.9 9.0 8.0 4.1 Z",
  "M16.1 9.0 C13.0 13.0 13.1 18.0 17.0 20.0 C21.0 18.0 20.0 13.0 16.1 9.0 Z",
]);
export const Flame = createHandDrawnIcon("Flame", [
  "M12.0 3.1 C17.0 8.0 19.0 12.0 17.0 17.0 C15.0 21.0 8.1 21.0 6.1 17.0 C4.1 13.0 8.0 10.0 10.0 8.0 C10.1 6.0 11.1 4.0 12.0 3.1 Z",
  "M12.0 12.1 C14.0 15.0 13.9 17.0 12.0 18.0 C10.1 17.0 10.1 15.0 12.0 12.1 Z",
]);
export const Wrench = createHandDrawnIcon("Wrench", [
  "M15.0 5.1 C14.2 7.2 16.5 9.8 18.9 9.1 Q14.5 13.5 10.0 18.0 C8.2 19.2 5.9 17.2 7.1 15.0 Q11.5 10.5 16.0 6.0 C15.7 5.5 15.3 5.2 15.0 5.1 Z",
]);
export const Building2 = createHandDrawnIcon("Building2", [
  "M5.0 19.9 Q4.8 12.5 5.1 5.1 Q10.0 4.7 15.0 5.1 Q15.3 12.5 14.9 20.0",
  "M15.0 10.1 Q17.5 9.8 20.0 10.2 Q20.3 15.0 19.9 20.0",
  "M8.0 8.0 Q9.5 7.8 11.0 8.1",
  "M8.0 12.0 Q9.5 11.8 11.0 12.1",
  "M8.0 16.0 Q9.5 15.8 11.0 16.1",
  "M17.0 14.0 Q17.5 13.8 18.1 14.1",
  "M17.0 17.0 Q17.5 16.8 18.1 17.1",
]);
export const Wallet = createHandDrawnIcon("Wallet", [
  "M4.1 7.1 Q11.5 6.7 18.9 7.1 Q21.0 7.2 20.9 9.1 Q21.1 14.0 20.8 18.9 Q12.4 19.3 4.2 18.9 Q3.8 13.0 4.1 7.1 Z",
  "M4.1 7.1 Q4.0 6.0 4.2 5.0 Q11.0 4.6 18.0 5.1",
  "M16.0 13.0 Q18.0 12.8 20.0 13.1",
]);
export const Briefcase = createHandDrawnIcon("Briefcase", [
  "M4.1 8.1 Q12.0 7.6 19.9 8.1 Q20.3 14.0 19.8 19.9 Q12.0 20.3 4.2 19.9 Q3.8 14.0 4.1 8.1 Z",
  "M9.0 8.0 Q8.8 6.5 9.1 5.0 Q12.0 4.7 14.9 5.1 Q15.1 6.5 14.9 8.0",
  "M4.1 13.0 Q12.0 13.4 19.9 12.9",
]);
export const Landmark = createHandDrawnIcon("Landmark", [
  "M3.1 9.0 Q7.5 6.5 12.0 4.1 Q16.5 6.5 20.9 9.0 Q12.0 9.4 3.1 9.0 Z",
  "M5.1 10.0 Q4.9 14.0 5.2 18.0",
  "M10.0 10.0 Q9.8 14.0 10.1 18.0",
  "M15.0 10.0 Q14.8 14.0 15.1 18.0",
  "M19.9 10.0 Q20.1 14.0 19.8 18.0",
  "M3.1 20.0 Q12.0 19.6 20.9 20.1",
]);
export const CreditCard = createHandDrawnIcon("CreditCard", [
  "M4.1 6.2 Q12.0 5.7 19.9 6.1 Q20.3 12.0 19.8 17.9 Q12.0 18.3 4.2 17.9 Q3.8 12.0 4.1 6.2 Z",
  "M4.1 10.1 Q12.0 9.8 19.9 10.2",
  "M8.0 15.0 Q10.0 14.8 12.0 15.1",
]);
export const PiggyBank = createHandDrawnIcon("PiggyBank", [
  "M5.0 14.0 C3.1 10.0 7.1 7.0 12.0 7.1 C18.0 7.0 21.0 10.1 19.0 16.0 Q17.5 16.2 16.0 15.9 Q15.0 17.5 14.0 19.0 Q11.0 19.3 8.0 19.0 Q7.5 17.5 7.0 16.0 Q6.0 15.0 5.0 14.0 Z",
  "M15.9 11.0 C16.2 10.7 16.6 11.1 16.2 11.4",
  "M12.0 7.0 Q11.8 5.5 12.1 4.1 Q13.5 3.9 15.0 4.2",
]);
export const Coins = createHandDrawnIcon("Coins", [
  "M6.0 7.0 C6.2 5.4 17.8 5.4 18.0 7.0 C17.8 8.6 6.2 8.6 6.0 7.0 Z",
  "M6.0 7.0 Q5.8 9.5 6.1 12.0 C6.3 13.8 17.7 13.8 18.0 12.0 Q18.2 9.5 18.0 7.0",
  "M6.0 12.0 Q5.8 14.5 6.1 17.0 C6.3 18.8 17.7 18.8 18.0 17.0 Q18.2 14.5 18.0 12.0",
]);
export const Banknote = createHandDrawnIcon("Banknote", [
  "M3.1 7.1 Q12.0 6.7 20.9 7.1 Q21.2 12.0 20.8 16.9 Q12.0 17.3 3.2 16.9 Q2.9 12.0 3.1 7.1 Z",
  "M12.0 10.0 C10.4 10.1 10.1 13.8 12.0 14.0 C13.9 13.9 13.8 10.1 12.0 10.0 Z",
  "M6.0 10.0 C6.3 9.7 6.7 10.1 6.3 10.4",
  "M17.9 14.0 C18.2 13.7 18.6 14.1 18.2 14.4",
]);
export const Award = createHandDrawnIcon("Award", [
  "M7.1 4.1 Q12.0 3.7 16.9 4.1 Q17.1 7.5 16.9 11.0 C16.6 14.6 7.4 14.6 7.1 11.0 Q6.9 7.5 7.1 4.1 Z",
  "M9.1 15.0 Q8.0 18.0 7.1 21.0 Q9.5 19.5 12.0 18.0 Q14.5 19.5 16.9 21.0 Q16.0 18.0 14.9 15.0",
  "M10.0 8.0 Q12.0 7.8 14.0 8.1",
]);
export const Hash = createHandDrawnIcon("Hash", [
  "M9.1 3.1 Q8.0 12.0 7.0 20.9",
  "M17.0 3.2 Q16.0 12.0 15.0 20.9",
  "M4.1 9.1 Q12.0 8.7 19.9 9.0",
  "M3.1 15.1 Q11.0 14.7 18.9 15.0",
]);
export const CircleHelp = createHandDrawnIcon("CircleHelp", [
  "M12.0 3.1 C6.8 3.2 3.1 7.2 3.2 12.1 C3.3 17.3 7.4 20.9 12.3 20.8 C17.5 20.6 21.0 16.4 20.8 11.6 C20.5 6.8 16.8 3.1 12.0 3.1 Z",
  "M9.0 9.1 C9.1 6.1 15.0 6.0 15.0 9.0 C14.9 11.0 12.0 11.0 12.1 14.0",
  "M11.9 17.0 C12.2 16.7 12.6 17.1 12.2 17.4",
]);
