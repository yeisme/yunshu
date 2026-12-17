import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, OctagonAlert } from "lucide-react";
import { AnimatedAmount } from "@/components/yunshu/motion";
import { resolveBrandCardRecipe, type BrandCardRecipe } from "@/lib/brand-cards";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { currencyExponent, formatCurrencyAmount } from "@/lib/fx";
import { money } from "@/lib/format";
import {
  FAN_STAGE_DESKTOP,
  FAN_STAGE_MOBILE,
  FAN_STAGE_WIDE,
  computeFanScale,
  computeMobileStageGeometry,
  fanStageCssTransform3D,
  fanStagePose3D,
  mobileCarouselCssTransform3D,
  mobileCarouselPose3D,
} from "@/lib/motion/physics";
import { useMotionMode } from "@/lib/motion/use-motion";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { billingPeriodLabel } from "./subscription-service";
import { clamp, dateLabel, useScrubGesture, type ScrubChannel, type ScrubFrame } from "./scrub-channel";

export type DeckTicketFace = DeckTicket & { previous_amount_minor?: number | null };

const ANNUAL_MULTIPLIER: Partial<Record<DeckTicket["billing_period"], number>> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  half_yearly: 2,
};

export function cadenceShortLabel(period: DeckTicket["billing_period"]): string {
  switch (period) {
    case "weekly":
      return "周付";
    case "monthly":
      return "月付";
    case "quarterly":
      return "季付";
    case "half_yearly":
      return "半年付";
    case "yearly":
      return "年付";
    default:
      return "";
  }
}

function compactStubAmount(minor: number, currency: string): string {
  if (!Number.isSafeInteger(minor)) return "—";
  if (currency === "CNY" && minor % 100 === 0) {
    return money(minor, "CNY", { whole: true });
  }
  return formatCurrencyAmount(minor, currency);
}

export function stubMicroLabel(ticket: DeckTicketFace, masked: boolean): string {
  if (masked) return "";
  const amount = ticket.amount_minor;
  if (amount == null || !Number.isSafeInteger(amount)) return "";
  if (ticket.price_up) {
    const prev = ticket.previous_amount_minor;
    if (prev != null && Number.isSafeInteger(prev) && prev !== amount) {
      return `原 ${compactStubAmount(prev, ticket.currency)} → ${compactStubAmount(amount, ticket.currency)}`;
    }
  }
  const mult = ANNUAL_MULTIPLIER[ticket.billing_period];
  if (mult != null) {
    const annualBig = BigInt(amount) * BigInt(mult);
    if (annualBig <= BigInt(Number.MAX_SAFE_INTEGER) && annualBig >= BigInt(Number.MIN_SAFE_INTEGER)) {
      const annualText = `年化 ${compactStubAmount(Number(annualBig), ticket.currency)}`;
      return ticket.price_up ? `新价 · ${annualText}` : annualText;
    }
  }
  return ticket.price_up ? "涨价首期生效" : "";
}

export function ticketAmount(ticket: Pick<DeckTicket, "amount_minor" | "currency">, masked: boolean) {
  return masked
    ? PRIVACY_MASK_TEXT
    : ticket.amount_minor == null
      ? "金额不定"
      : formatCurrencyAmount(ticket.amount_minor, ticket.currency);
}

export function kindLabel(t: DeckTicket) {
  if (t.kind === "after_cancel") return "已退订仍预计扣费";
  if (t.amount_minor == null) return "金额不定";
  if (t.price_up) return "涨价首期";
  return t.kind === "trial_convert" ? "试用转正" : t.kind === "manual" ? "需手动续" : "自动续费";
}

export const planLabel = (t: DeckTicket) =>
  [t.plan_name, billingPeriodLabel(t.billing_period)].filter(Boolean).join(" · ");

export function MonochromeGlyph({
  recipe,
  kind,
  heroSizePx = 68,
}: {
  recipe: BrandCardRecipe;
  kind: "hero" | "watermark";
  heroSizePx?: number;
}) {
  const { silhouette } = recipe;
  const isHero = kind === "hero";
  const layer = isHero ? recipe.heroIcon : recipe.watermark;

  return (
    <span
      data-slot={isHero ? "brand-hero-icon" : "brand-watermark"}
      data-brand-icon-kind={silhouette.kind}
      data-icon-size={layer.sizePx}
      aria-hidden="true"
      className={
        isHero
          ? "relative z-1 grid shrink-0 place-items-center bg-transparent select-none"
          : "ys-ticket-watermark pointer-events-none select-none"
      }
      style={layer.style}
    >
      {silhouette.kind === "path" && silhouette.path ? (
        <svg
          viewBox={silhouette.viewBox}
          width={isHero ? heroSizePx : layer.sizePx}
          height={isHero ? heroSizePx : layer.sizePx}
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d={silhouette.path} />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          width={isHero ? heroSizePx : layer.sizePx}
          height={isHero ? heroSizePx : layer.sizePx}
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <text
            x="12"
            y="16.5"
            textAnchor="middle"
            fontSize="14"
            fontWeight="700"
            fill="currentColor"
          >
            {silhouette.monogram}
          </text>
        </svg>
      )}
    </span>
  );
}

export function SubscriptionTicketFace({
  ticket,
  center,
  masked,
  sameDayIndex,
  sameDayTotal,
  size = "stage",
  footerHint,
}: {
  ticket: DeckTicketFace;
  center: boolean;
  masked: boolean;
  sameDayIndex: number;
  sameDayTotal: number;
  size?: "stage" | "fullscreen";
  footerHint?: string;
}) {
  const recipe = resolveBrandCardRecipe(ticket.merchant_name);
  const { theme } = recipe;
  const cadenceText = cadenceShortLabel(ticket.billing_period);
  const microText = stubMicroLabel(ticket, masked);
  const isFullscreen = size === "fullscreen";

  const surfaceStyle = {
    backgroundImage: theme.bgGradient,
    backgroundColor: theme.surfaceColor,
    color: theme.inkColor,
    boxShadow: `inset 0 1px 0 ${theme.borderColor}, inset 0 0 0 1px ${theme.borderColor}`,
    "--ticket-rim": theme.borderColor,
    "--ticket-brand-color": theme.surfaceColor,
  } as CSSProperties;

  const pillStyle: CSSProperties = {
    backgroundColor: theme.pillBg,
    color: theme.inkColor,
    boxShadow: `inset 0 0 0 1px ${theme.borderColor}`,
  };

  return (
    <span
      data-slot="brand-ticket-face"
      data-brand-card={theme.brandKey ?? "fallback"}
      data-light-card={theme.isLightCard ? "true" : "false"}
      className={cn(
        "ys-ticket ys-ticket-vertical ys-ticket-pass relative grid grid-rows-[61%_1fr] overflow-hidden text-center",
        center && "ys-ticket-pass-center motion-safe:hover:-translate-y-1 transition-transform duration-200",
        isFullscreen && "ys-ticket-pass-fullscreen",
      )}
      style={surfaceStyle}
    >
      <MonochromeGlyph recipe={recipe} kind="watermark" />
      {center && <span className="ys-ticket-specular" aria-hidden="true" />}
      <span
        data-field="cadence"
        data-testid={!isFullscreen && center && cadenceText ? "subs-ticket-cadence-pill" : undefined}
        hidden={!cadenceText}
        className="absolute top-3 left-3 z-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-xs"
        style={pillStyle}
      >
        {cadenceText}
      </span>
      <span
        data-field="same-day"
        data-testid={!isFullscreen && center && sameDayTotal > 1 ? "subs-ticket-same-day-pill" : undefined}
        hidden={sameDayTotal <= 1}
        className="num absolute top-3 right-3 z-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-xs"
        style={pillStyle}
      >
        {sameDayTotal > 1 ? `同日 ${sameDayIndex}/${sameDayTotal}` : ""}
      </span>
      <span
        className={cn(
          "relative z-1 flex min-w-0 flex-col items-center justify-center px-5 pt-5 pb-3",
          isFullscreen ? "gap-2.5 px-6 pt-6" : "gap-1.5",
        )}
      >
        <MonochromeGlyph recipe={recipe} kind="hero" heroSizePx={isFullscreen ? 84 : 68} />
        <span
          data-field="merchant"
          className={cn(
            "ys-ticket-merchant max-w-full truncate leading-snug font-semibold tracking-tight",
            isFullscreen ? "text-xl" : "text-base",
          )}
          style={{ color: theme.inkColor }}
        >
          {ticket.merchant_name}
        </span>
        <span
          data-field="plan"
          className={cn(
            "max-w-full truncate leading-tight",
            isFullscreen ? "text-sm" : "text-xs",
          )}
          style={{ color: theme.mutedInkColor }}
        >
          {planLabel(ticket)}
        </span>
        <span
          data-field="date"
          className={cn(
            "num mt-0.5 rounded-full font-medium",
            isFullscreen ? "px-3 py-1 text-xs" : "px-2.5 py-0.5 text-[11px]",
          )}
          style={pillStyle}
        >
          {dateLabel(ticket.date)}
        </span>
      </span>
      <span
        className={cn(
          "relative z-1 flex min-w-0 flex-col items-center justify-center px-4 pt-2.5 pb-3",
          isFullscreen ? "gap-2 px-6 pb-4" : "gap-1",
        )}
      >
        <span data-slot="ticket-tear-line" className="ys-ticket-perf" aria-hidden="true" />
        <span
          data-field="amount"
          className={cn(
            "ys-ticket-amount num max-w-full truncate leading-none font-semibold tracking-tight",
            isFullscreen ? "text-3xl" : "text-xl",
          )}
          style={{ color: theme.inkColor }}
        >
          {center && ticket.amount_minor != null && (currencyExponent(ticket.currency) ?? 2) === 2 ? (
            <AnimatedAmount minor={ticket.amount_minor} currency={ticket.currency} split="deck" />
          ) : (
            ticketAmount(ticket, masked)
          )}
        </span>
        <span
          data-field="kind"
          className={cn(
            "inline-flex items-center gap-1 rounded-full font-medium",
            isFullscreen ? "px-3 py-1 text-xs" : "px-2.5 py-0.5 text-[11px]",
          )}
          style={pillStyle}
          data-alert={ticket.kind === "after_cancel" || undefined}
        >
          <span hidden={ticket.kind !== "after_cancel"}>
            <OctagonAlert className="size-3" aria-hidden="true" />
          </span>
          <span>{kindLabel(ticket)}</span>
        </span>
        <span
          data-field="stub-micro-row"
          hidden={!microText && ticket.currency === "CNY"}
          className="num flex max-w-full items-center justify-center gap-1 text-[11px] leading-tight"
          style={{ color: theme.mutedInkColor }}
        >
          <span
            data-field="stub-micro"
            data-testid={!isFullscreen && center && microText ? "subs-ticket-stub-micro" : undefined}
            hidden={!microText}
            className="truncate"
          >
            {microText}
          </span>
          <span
            data-field="stub-sep"
            hidden={!microText || ticket.currency === "CNY"}
            aria-hidden="true"
          >
            ·
          </span>
          <span
            data-field="foreign"
            hidden={ticket.currency === "CNY"}
            className="shrink-0"
          >
            {microText ? "不折算" : "外币 · 不折算"}
          </span>
        </span>
        {footerHint && (
          <span
            className="mt-1 text-[11px] font-medium tracking-wide opacity-80"
            style={{ color: theme.mutedInkColor }}
          >
            {footerHint}
          </span>
        )}
      </span>
    </span>
  );
}

function updateMonochromeSvg(host: Element | null, recipe: BrandCardRecipe, sizePx: number) {
  if (!host) return;
  const svg = host.querySelector("svg");
  if (!svg) return;
  const { silhouette } = recipe;
  svg.setAttribute("viewBox", silhouette.viewBox);
  svg.setAttribute("width", String(sizePx));
  svg.setAttribute("height", String(sizePx));
  svg.replaceChildren();
  const ns = "http://www.w3.org/2000/svg";
  if (silhouette.kind === "path" && silhouette.path) {
    const pathEl = document.createElementNS(ns, "path");
    pathEl.setAttribute("d", silhouette.path);
    svg.appendChild(pathEl);
  } else {
    const textEl = document.createElementNS(ns, "text");
    textEl.setAttribute("x", "12");
    textEl.setAttribute("y", "16.5");
    textEl.setAttribute("text-anchor", "middle");
    textEl.setAttribute("font-size", "14");
    textEl.setAttribute("font-weight", "700");
    textEl.setAttribute("fill", "currentColor");
    textEl.textContent = silhouette.monogram;
    svg.appendChild(textEl);
  }
}

export function paintPreview(
  el: HTMLElement,
  t: DeckTicketFace,
  masked: boolean,
  sameDay: { index: number; total: number },
  heroSizePx = 68,
) {
  const recipe = resolveBrandCardRecipe(t.merchant_name);
  const { theme } = recipe;
  const cadenceText = cadenceShortLabel(t.billing_period);
  const microText = stubMicroLabel(t, masked);
  const face = el.querySelector<HTMLElement>('[data-slot="brand-ticket-face"]');
  if (face) {
    face.style.backgroundImage = theme.bgGradient;
    face.style.backgroundColor = theme.surfaceColor;
    face.style.color = theme.inkColor;
    face.style.boxShadow = `inset 0 1px 0 ${theme.borderColor}, inset 0 0 0 1px ${theme.borderColor}`;
    face.style.setProperty("--ticket-rim", theme.borderColor);
    face.style.setProperty("--ticket-brand-color", theme.surfaceColor);
    face.dataset.brandCard = theme.brandKey ?? "fallback";
    face.dataset.lightCard = theme.isLightCard ? "true" : "false";
  }

  const heroHost = el.querySelector<HTMLElement>('[data-slot="brand-hero-icon"]');
  if (heroHost) heroHost.style.color = theme.inkColor;
  updateMonochromeSvg(heroHost, recipe, heroSizePx);

  const wmHost = el.querySelector<HTMLElement>('[data-slot="brand-watermark"]');
  if (wmHost) wmHost.style.color = theme.inkColor;
  updateMonochromeSvg(wmHost, recipe, recipe.watermark.sizePx);

  const fields = {
    merchant: t.merchant_name,
    plan: planLabel(t),
    date: dateLabel(t.date),
    amount: ticketAmount(t, masked),
  };
  for (const [name, value] of Object.entries(fields)) {
    const node = el.querySelector<HTMLElement>('[data-field="' + name + '"]');
    if (node) {
      node.textContent = value;
      node.style.color = name === "plan" ? theme.mutedInkColor : theme.inkColor;
      if (name === "date") {
        node.style.backgroundColor = theme.pillBg;
        node.style.boxShadow = `inset 0 0 0 1px ${theme.borderColor}`;
      }
    }
  }
  const kind = el.querySelector<HTMLElement>('[data-field="kind"]');
  if (kind) {
    if (kind.lastElementChild) kind.lastElementChild.textContent = kindLabel(t);
    kind.firstElementChild?.toggleAttribute("hidden", t.kind !== "after_cancel");
    kind.toggleAttribute("data-alert", t.kind === "after_cancel");
    kind.style.backgroundColor = theme.pillBg;
    kind.style.color = theme.inkColor;
    kind.style.boxShadow = `inset 0 0 0 1px ${theme.borderColor}`;
  }
  const cadenceNode = el.querySelector<HTMLElement>('[data-field="cadence"]');
  if (cadenceNode) {
    cadenceNode.toggleAttribute("hidden", !cadenceText);
    cadenceNode.textContent = cadenceText;
    cadenceNode.style.backgroundColor = theme.pillBg;
    cadenceNode.style.color = theme.inkColor;
    cadenceNode.style.boxShadow = `inset 0 0 0 1px ${theme.borderColor}`;
  }
  const sameDayNode = el.querySelector<HTMLElement>('[data-field="same-day"]');
  if (sameDayNode) {
    sameDayNode.toggleAttribute("hidden", sameDay.total <= 1);
    sameDayNode.textContent = sameDay.total > 1 ? `同日 ${sameDay.index}/${sameDay.total}` : "";
    sameDayNode.style.backgroundColor = theme.pillBg;
    sameDayNode.style.color = theme.inkColor;
    sameDayNode.style.boxShadow = `inset 0 0 0 1px ${theme.borderColor}`;
  }
  const microRow = el.querySelector<HTMLElement>('[data-field="stub-micro-row"]');
  if (microRow) {
    microRow.toggleAttribute("hidden", !microText && t.currency === "CNY");
    microRow.style.color = theme.mutedInkColor;
  }
  const microNode = el.querySelector<HTMLElement>('[data-field="stub-micro"]');
  if (microNode) {
    microNode.toggleAttribute("hidden", !microText);
    microNode.textContent = microText;
  }
  const sepNode = el.querySelector<HTMLElement>('[data-field="stub-sep"]');
  if (sepNode) {
    sepNode.toggleAttribute("hidden", !microText || t.currency === "CNY");
  }
  const foreign = el.querySelector<HTMLElement>('[data-field="foreign"]');
  if (foreign) {
    foreign.toggleAttribute("hidden", t.currency === "CNY");
    foreign.textContent = microText ? "不折算" : "外币 · 不折算";
  }
  el.style.setProperty("--card-hue", String(theme.brandHue));
  el.style.setProperty("--ticket-brand-color", theme.surfaceColor);
}

export interface TicketControlProps {
  tickets: readonly DeckTicketFace[];
  selected: number;
  channel: ScrubChannel;
  onCommit: (index: number) => void;
}

export function SubscriptionTicketDeck({
  tickets,
  selected,
  channel,
  onCommit,
  onOpen,
}: TicketControlProps & { onOpen: (id: string) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const fan = useRef<HTMLDivElement>(null);
  const step = useRef(86);
  const focusAfter = useRef(false);
  const prevSelectedRef = useRef(selected);
  const switchDir: "next" | "prev" | null =
    selected > prevSelectedRef.current ? "next" : selected < prevSelectedRef.current ? "prev" : null;
  useEffect(() => {
    prevSelectedRef.current = selected;
  }, [selected]);
  const { masked } = usePrivacy();
  const mode = useMotionMode();
  const gesture = useScrubGesture(channel, "index", selected, onCommit, () => step.current);
  const sameDayMeta = useMemo(() => {
    const byDate = new Map<string, DeckTicket[]>();
    for (const t of tickets) {
      const group = byDate.get(t.date);
      if (group) group.push(t);
      else byDate.set(t.date, [t]);
    }
    const meta = new Map<string, { index: number; total: number }>();
    for (const group of byDate.values()) {
      group.forEach((t, idx) => {
        meta.set(t.key, { index: idx + 1, total: group.length });
      });
    }
    return meta;
  }, [tickets]);
  const start = Math.max(0, selected - 3);
  const mounted = tickets.slice(start, selected + 4);

  useLayoutEffect(() => {
    const el = stage.current!;
    const root = fan.current!;
    const originals = new Map(
      Array.from(root.children, (node) => [Number((node as HTMLElement).dataset.index), node as HTMLElement]),
    );
    const previews = new Map<number, HTMLElement>();
    let geometry = FAN_STAGE_MOBILE;
    let mobileStage = false;

    function paint({ index, settled }: ScrubFrame) {
      const reach = mobileStage ? (settled ? 2 : 2.4) : settled ? 3 : 3.4;
      for (const [i, node] of previews)
        if (Math.abs(i - index) > reach || (settled && originals.has(i))) {
          node.remove();
          previews.delete(i);
        }
      for (const [i, node] of originals) node.hidden = Math.abs(i - index) > reach;
      for (
        let i = Math.max(0, Math.ceil(index - reach));
        i <= Math.min(tickets.length - 1, Math.floor(index + reach));
        i++
      ) {
        let node = originals.get(i) ?? previews.get(i);
        if (!node) {
          const face = root.querySelector(".ys-ticket");
          if (!face) continue;
          node = document.createElement("div");
          node.className = "ys-deck-card ys-ticket-card ys-ticket-shadow pointer-events-none";
          node.setAttribute("aria-hidden", "true");
          const clone = face.cloneNode(true) as HTMLElement;
          clone.querySelector(".ys-ticket-specular")?.remove();
          clone.classList.remove("ys-ticket-pass-center", "motion-safe:hover:-translate-y-1");
          node.appendChild(clone);
          const ticket = tickets[i]!;
          paintPreview(node, ticket, masked, sameDayMeta.get(ticket.key) ?? { index: 1, total: 1 });
          root.appendChild(node);
          previews.set(i, node);
        }
        const offset = i - index;
        const pose = mobileStage ? mobileCarouselPose3D(offset, geometry) : fanStagePose3D(offset, geometry);
        node.style.transform = mobileStage
          ? mobileCarouselCssTransform3D(offset, geometry)
          : fanStageCssTransform3D(offset, geometry);
        node.style.opacity = String(pose.opacity);
        node.style.zIndex = String(pose.z);
        node.style.filter = pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : "";
        node.style.setProperty("--drag-offset", clamp(offset, -1.2, 1.2).toFixed(3));
        node.dataset.offset = String(Math.round(offset));
        node.dataset.side = offset < -0.25 ? "left" : offset > 0.25 ? "right" : "center";
        node.dataset.peek = Math.abs(offset) >= 0.5 && Math.abs(offset) <= (mobileStage ? 1.6 : 2.6) ? "true" : "false";
      }
    }

    function measure(width: number) {
      mobileStage = width > 0 && width < 480;
      if (mobileStage) {
        const preset = computeMobileStageGeometry(width);
        geometry = mode === "expressive" ? preset : { ...preset, rotStep: 2 };
        step.current = Math.max(120, preset.cardW * 0.62);
        el.dataset.mobileStage = "true";
        el.style.setProperty("--fan-scale", "1");
        el.style.setProperty("--card-w", preset.cardW + "px");
        el.style.setProperty("--card-h", preset.cardH + "px");
        el.style.setProperty("--deck-h", Math.ceil(preset.cardH + 34) + "px");
      } else {
        const preset = width >= 640 ? FAN_STAGE_WIDE : FAN_STAGE_DESKTOP;
        geometry = mode === "expressive" ? preset : { ...preset, rotStep: 4.5 };
        const scale = computeFanScale(width, preset, 12);
        step.current = Math.max(84, preset.cardW * scale * 0.52);
        delete el.dataset.mobileStage;
        el.style.setProperty("--fan-scale", String(scale));
        el.style.setProperty("--card-w", preset.cardW + "px");
        el.style.setProperty("--card-h", preset.cardH + "px");
        el.style.setProperty("--deck-h", Math.ceil((preset.cardH + 46) * scale + 20) + "px");
      }
      paint(channel.get());
    }

    measure(el.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(el);
    const unsubscribe = channel.subscribe(paint);
    if (focusAfter.current) {
      root.querySelector("button")?.focus({ preventScroll: true });
      focusAfter.current = false;
    }
    return () => {
      unsubscribe();
      observer.disconnect();
      for (const node of previews.values()) node.remove();
    };
  }, [tickets, selected, channel, mode, masked, sameDayMeta]);

  function keyDown(e: KeyboardEvent) {
    const current = channel.target();
    const index = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: tickets.length - 1 }[e.key];
    if (index == null) return;
    e.preventDefault();
    const target = clamp(index, 0, tickets.length - 1);
    focusAfter.current = target !== selected;
    channel.animateTo(target, { onComplete: onCommit });
  }

  return (
    <div
      ref={stage}
      className="ys-deck ys-ticket-stage touch-pan-y overflow-clip [&_[data-alert]]:bg-negative-bg [&_[data-alert]]:text-negative"
      data-testid="subs-ticket-deck"
      data-mobile-scroll="subs-ticket-deck"
      {...gesture.events}
    >
      <div ref={fan} className="ys-deck-fan">
        {mounted.map((t, j) => {
          const i = start + j,
            f = i - selected,
            center = f === 0;
          const pose = fanStagePose3D(f, FAN_STAGE_DESKTOP);
          const brandTheme = resolveBrandCardRecipe(t.merchant_name).theme;
          const props = {
            className: cn(
              "ys-deck-card ys-ticket-card ys-ticket-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
              center && "ys-ticket-card-center",
              center && switchDir === "next" && "ys-deck-arrive-next",
              center && switchDir === "prev" && "ys-deck-arrive-prev",
            ),
            "data-offset": f,
            "data-index": i,
            "data-side": f < 0 ? "left" : f > 0 ? "right" : "center",
            "data-peek": Math.abs(f) >= 1 && Math.abs(f) <= 2 ? "true" : "false",
            "data-switch-dir": center && switchDir ? switchDir : undefined,
            style: {
              transform: fanStageCssTransform3D(f, FAN_STAGE_DESKTOP),
              opacity: pose.opacity,
              zIndex: pose.z,
              filter: pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : undefined,
              "--card-hue": brandTheme.brandHue,
              "--ticket-brand-color": brandTheme.surfaceColor,
              "--drag-offset": clamp(f, -1.2, 1.2).toFixed(3),
            } as CSSProperties,
          };
          const meta = sameDayMeta.get(t.key) ?? { index: 1, total: 1 };
          const face = (
            <SubscriptionTicketFace
              ticket={t}
              center={center}
              masked={masked}
              sameDayIndex={meta.index}
              sameDayTotal={meta.total}
            />
          );
          return center ? (
            <button
              key={`center-${t.key}`}
              type="button"
              {...props}
              data-testid="subs-ticket-center"
              onKeyDown={keyDown}
              aria-label={"打开 " + t.merchant_name + " 详情，" + dateLabel(t.date) + "，" + ticketAmount(t, masked)}
              onClick={(e) => {
                if (e.detail === 0 || !gesture.suppressClick.current) onOpen(t.subscription_id);
              }}
            >
              {face}
            </button>
          ) : (
            <div
              key={t.key}
              {...props}
              aria-hidden="true"
              onClick={() => {
                if (!gesture.suppressClick.current) channel.animateTo(i, { onComplete: onCommit });
              }}
            >
              {face}
            </div>
          );
        })}
      </div>
      {tickets.length > 1 && (
        <>
          <button
            type="button"
            data-testid="subs-deck-prev"
            disabled={selected <= 0}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              const target = clamp(channel.target() - 1, 0, tickets.length - 1);
              if (target !== channel.target() || selected > 0) channel.animateTo(target, { onComplete: onCommit });
            }}
            aria-label="上一张订阅卡"
            className="ys-deck-nav-btn left-2 max-sm:hidden sm:left-3"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="subs-deck-next"
            disabled={selected >= tickets.length - 1}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              const target = clamp(channel.target() + 1, 0, tickets.length - 1);
              if (target !== channel.target() || selected < tickets.length - 1) {
                channel.animateTo(target, { onComplete: onCommit });
              }
            }}
            aria-label="下一张订阅卡"
            className="ys-deck-nav-btn right-2 max-sm:hidden sm:right-3"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
