import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BellRing,
  Building2,
  ChartLine,
  ChartNoAxesCombined,
  Cpu,
  FileCheck2,
  List,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  ScrollText,
  Shield,
} from "./ink-icons";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("Art-1 & Art-2 ink-icons expansion & object material calibration", () => {
  test("exports all 14 Art-1/Art-2 hand-drawn nib icons with consistent 24-unit SVG geometry across 14/16/20px", () => {
    const entries = [
      ["scroll", ScrollText],
      ["maximize", Maximize2],
      ["chip", Cpu],
      ["list", List],
      ["building", Building2],
      ["line-chart", ChartLine],
      ["combined-chart", ChartNoAxesCombined],
      ["panel-close", PanelLeftClose],
      ["panel-open", PanelLeftOpen],
      ["file-verified", FileCheck2],
      ["pause", Pause],
      ["play", Play],
      ["shield", Shield],
      ["bell-ring", BellRing],
    ] as const;

    for (const [inkName, Icon] of entries) {
      for (const size of [14, 16, 20]) {
        const html = renderToStaticMarkup(<Icon size={size} />);
        expect(html.includes('class="ys-ink"')).toBe(true);
        expect(html.includes(`data-ink="${inkName}"`)).toBe(true);
        expect(html.includes(`width="${size}"`)).toBe(true);
        expect(html.includes(`height="${size}"`)).toBe(true);
        expect(html.includes('viewBox="0 0 24 24"')).toBe(true);
        expect((html.match(/<path /g) ?? []).length >= 2).toBe(true);
      }
    }
  });

  test("ObjectDeck and App consume hand-drawn arrows and sidebar toggles from @/lib/ink-icons", () => {
    const deckSrc = read("../components/yunshu/objects/ObjectDeck.tsx");
    expect(deckSrc.includes('from "@/lib/ink-icons"')).toBe(true);
    expect(deckSrc.includes('ChevronLeft, ChevronRight } from "lucide-react"')).toBe(false);

    const appSrc = read("../App.tsx");
    expect(appSrc.includes("PanelLeftClose")).toBe(true);
    expect(appSrc.includes("PanelLeftOpen")).toBe(true);
    expect(/import\s*\{[^}]*PanelLeftClose[^}]*\}\s*from\s*"lucide-react"/.test(appSrc)).toBe(false);
  });

  test("objects.css differentiates wallet, certificate, and agent-key flip backs without touching non-back porcelain", () => {
    const css = read("../styles/objects.css");
    for (const kind of ["wallet", "certificate", "agent-key"]) {
      expect(css.includes(`.ys-flip-back > .ys-mat-porcelain[data-back-kind="${kind}"]`)).toBe(true);
      expect(css.includes(`.dark .ys-flip-back > .ys-mat-porcelain[data-back-kind="${kind}"]`)).toBe(true);
    }
    expect(css.includes('html[data-paper="off"] .ys-flip-back > .ys-mat-porcelain::after')).toBe(true);
    expect(css.includes(".ys-flip-face[inert] { visibility: hidden; }")).toBe(true);
  });

  test("style.css keeps 30-day ruler labels & multi-slot counters legible and adds paper-folio + allocation ticks", () => {
    const css = read("../style.css");
    expect(css.includes("max-width: calc(2.25rem - 4px)")).toBe(true);
    expect(css.includes("[data-ruler-multi-slot]")).toBe(true);
    expect(css.includes("color: var(--ledger-ink)")).toBe(true);
    expect(css.includes("--ruler-label: var(--ledger-ink)")).toBe(true);
    expect(css.includes("opacity: max(0.76, calc(1 - var(--d) / 14))")).toBe(true);
    expect(css.includes(':is([data-paper-folio="true"], .ys-paper-folio)')).toBe(true);
    expect(css.includes('[data-testid="investments-allocation-bar"] + div > span::before')).toBe(true);
    expect(css.includes('[data-testid="investments-allocation-bar"] [data-sliver="true"]')).toBe(true);
  });

  test("ledger-day.css aligns summary back footers, notches blue empty stub, avoids plane wing whiteout, and keeps RowPrint clarity", () => {
    const css = read("../styles/ledger-day.css");
    expect(css.includes(".dark .ys-daily-card .ys-sketch-plane")).toBe(true);
    expect(css.includes("brightness(1.18)")).toBe(false);
    expect(css.includes("ellipse 62% 54%")).toBe(true);
    expect(css.includes(".ys-summary-leaf .ys-flip-front :is(.ys-daily-card, .ys-review-card)")).toBe(true);
    expect(css.includes("min-height: 24px")).toBe(true);
    expect(css.includes(".ys-note-ticket")).toBe(true);
    expect(css.includes("mask-image:")).toBe(true);
    expect(css.includes(".ys-note-review-stamp")).toBe(true);
    expect(css.includes("margin: 8px 0 0;")).toBe(true);
    expect(css.includes(".ys-row-engraving")).toBe(true);
    expect(css.includes("opacity: .38")).toBe(true);
    expect(css.includes(":focus-visible .ys-row-engraving")).toBe(true);
  });

  test("stationery.css exposes reusable true-notched ticket utilities that keep punch-outs when paper grain is off", () => {
    const css = read("../styles/stationery.css");
    expect(css.includes(".ys-notched-ticket,")).toBe(true);
    expect(css.includes(".ys-ticket-notch-sm")).toBe(true);
    expect(css.includes('html[data-paper="off"] :is(.ys-notched-ticket, .ys-ticket-notch-sm)::before')).toBe(true);
    expect(css.includes(".ys-ticket-tear")).toBe(true);
  });
});
