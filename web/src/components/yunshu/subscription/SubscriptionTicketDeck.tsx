import { useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, OctagonAlert } from "lucide-react";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { AnimatedAmount, IconTile } from "@/components/yunshu/motion";
import { ambientForMerchant } from "@/lib/ambient";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { currencyExponent, formatCurrencyAmount } from "@/lib/fx";
import {
  FAN_MOBILE,
  FAN_STAGE_DESKTOP,
  FAN_STAGE_WIDE,
  computeFanScale,
  fanStageCssTransform3D,
  fanStagePose3D,
} from "@/lib/motion/physics";
import { useMotionMode } from "@/lib/motion/use-motion";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { billingPeriodLabel } from "./subscription-service";
import { clamp, dateLabel, useScrubGesture, type ScrubChannel, type ScrubFrame } from "./scrub-channel";

export function ticketAmount(ticket: Pick<DeckTicket, "amount_minor" | "currency">, masked: boolean) {
  return masked
    ? PRIVACY_MASK_TEXT
    : ticket.amount_minor == null
      ? "金额不定"
      : formatCurrencyAmount(ticket.amount_minor, ticket.currency);
}
function kindLabel(t: DeckTicket) {
  if (t.kind === "after_cancel") return "已退订仍预计扣费";
  if (t.amount_minor == null) return "金额不定";
  if (t.price_up) return "涨价首期";
  return t.kind === "trial_convert" ? "试用转正" : t.kind === "manual" ? "需手动续" : "自动续费";
}
const planLabel = (t: DeckTicket) => [t.plan_name, billingPeriodLabel(t.billing_period)].filter(Boolean).join(" · ");
function Avatar({ ticket }: { ticket: DeckTicket }) {
  return (
    <EntityAvatar
      key={ticket.subscription_id}
      entityType="subscription"
      entityId={ticket.subscription_id}
      fallbackQuery={ticket.merchant_name}
      size="lg"
      decorative
    />
  );
}
function Face({ ticket, center, masked }: { ticket: DeckTicket; center: boolean; masked: boolean }) {
  return (
    <span className="ys-ticket ys-ticket-vertical grid grid-rows-[62%_1fr] text-center">
      {center && <span className="ys-ticket-specular" aria-hidden="true" />}
      <span className="flex min-w-0 flex-col items-center justify-center gap-1.5 px-4">
        <IconTile size={68}>
          <Avatar ticket={ticket} />
        </IconTile>
        <span data-field="merchant" className="max-w-full truncate text-base font-semibold tracking-tight">
          {ticket.merchant_name}
        </span>
        <span data-field="plan" className="max-w-full truncate text-xs opacity-80">
          {planLabel(ticket)}
        </span>
        <span data-field="date" className="num rounded-full bg-foreground/[0.06] px-2.5 py-0.5 text-xs font-medium">
          {dateLabel(ticket.date)}
        </span>
      </span>
      <span className="relative flex min-w-0 flex-col items-center justify-center gap-1 px-3">
        <span className="ys-perf-h absolute inset-x-3 top-0" />
        <span data-field="amount" className="num max-w-full truncate text-xl font-semibold tracking-tight">
          {center && ticket.amount_minor != null && (currencyExponent(ticket.currency) ?? 2) === 2 ? (
            <AnimatedAmount minor={ticket.amount_minor} currency={ticket.currency} split="deck" />
          ) : (
            ticketAmount(ticket, masked)
          )}
        </span>
        <span
          data-field="kind"
          className="inline-flex items-center gap-1 rounded-full bg-foreground/[0.05] px-2.5 py-0.5 text-xs font-medium"
          data-alert={ticket.kind === "after_cancel" || undefined}
        >
          <span hidden={ticket.kind !== "after_cancel"}>
            <OctagonAlert className="size-3" aria-hidden="true" />
          </span>
          <span>{kindLabel(ticket)}</span>
        </span>
        <span data-field="foreign" hidden={ticket.currency === "CNY"} className="text-[11px] opacity-75">
          外币 · 不折算
        </span>
      </span>
    </span>
  );
}

function paintPreview(el: HTMLElement, t: DeckTicket, avatar: Element | undefined, masked: boolean) {
  el.querySelector(".ys-icon-tile")?.replaceChildren(...(avatar ? [avatar.cloneNode(true)] : []));
  const fields = {
    merchant: t.merchant_name,
    plan: planLabel(t),
    date: dateLabel(t.date),
    amount: ticketAmount(t, masked),
  };
  for (const [name, value] of Object.entries(fields))
    el.querySelector('[data-field="' + name + '"]')!.textContent = value;
  const kind = el.querySelector<HTMLElement>('[data-field="kind"]')!;
  kind.lastElementChild!.textContent = kindLabel(t);
  kind.firstElementChild!.toggleAttribute("hidden", t.kind !== "after_cancel");
  kind.toggleAttribute("data-alert", t.kind === "after_cancel");
  el.querySelector('[data-field="foreign"]')!.toggleAttribute("hidden", t.currency === "CNY");
  el.style.setProperty("--card-hue", String(ambientForMerchant(t.merchant_name).h));
}

export interface TicketControlProps {
  tickets: readonly DeckTicket[];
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
  const icons = useRef<HTMLDivElement>(null);
  const step = useRef(86);
  const focusAfter = useRef(false);
  const { masked } = usePrivacy();
  const mode = useMotionMode();
  const gesture = useScrubGesture(channel, "index", selected, onCommit, () => step.current);
  const start = Math.max(0, selected - 3);
  const mounted = tickets.slice(start, selected + 4);
  const merchants = useMemo(() => [...new Map(tickets.map((t) => [t.subscription_id, t])).values()], [tickets]);
  useLayoutEffect(() => {
    const el = stage.current!;
    const root = fan.current!;
    const originals = new Map(
      Array.from(root.children, (node) => [Number((node as HTMLElement).dataset.index), node as HTMLElement]),
    );
    const previews = new Map<number, HTMLElement>();
    const avatars = new Map(Array.from(icons.current!.children, (node) => [(node as HTMLElement).dataset.id!, node]));
    let geometry = FAN_MOBILE;
    function paint({ index, settled }: ScrubFrame) {
      const reach = settled ? 3 : 3.4;
      for (const [i, node] of previews)
        if (Math.abs(i - index) > reach || settled) {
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
          node.className = "ys-deck-card ys-ticket-shadow pointer-events-none";
          node.setAttribute("aria-hidden", "true");
          node.appendChild(face.cloneNode(true));
          const ticket = tickets[i]!;
          paintPreview(node, ticket, avatars.get(ticket.subscription_id)?.firstElementChild ?? undefined, masked);
          root.appendChild(node);
          previews.set(i, node);
        }
        const offset = i - index;
        const pose = fanStagePose3D(offset, geometry);
        node.style.transform = fanStageCssTransform3D(offset, geometry);
        node.style.opacity = String(pose.opacity);
        node.style.zIndex = String(pose.z);
        node.style.filter = pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : "";
        node.dataset.offset = String(Math.round(offset));
        node.dataset.peek = Math.abs(offset) >= 0.5 && Math.abs(offset) <= 2.6 ? "true" : "false";
      }
    }
    function measure(width: number) {
      const preset = width >= 640 ? FAN_STAGE_WIDE : width >= 440 ? FAN_STAGE_DESKTOP : FAN_MOBILE;
      geometry = mode === "expressive" ? preset : { ...preset, rotStep: 4.5 };
      const scale = computeFanScale(width, preset, 12);
      step.current = Math.max(84, preset.cardW * scale * 0.52);
      el.style.setProperty("--fan-scale", String(scale));
      el.style.setProperty("--card-w", preset.cardW + "px");
      el.style.setProperty("--card-h", preset.cardH + "px");
      el.style.setProperty("--deck-h", Math.ceil((preset.cardH + 46) * scale + 20) + "px");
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
  }, [tickets, selected, channel, mode, masked]);
  function keyDown(e: KeyboardEvent) {
    const index = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: tickets.length - 1 }[e.key];
    if (index == null) return;
    e.preventDefault();
    const target = clamp(index, 0, tickets.length - 1);
    focusAfter.current = target !== selected;
    gesture.settle(target);
  }
  return (
    <div
      ref={stage}
      className="ys-deck touch-pan-y overflow-clip [&_[data-alert]]:bg-negative-bg [&_[data-alert]]:text-negative"
      data-testid="subs-ticket-deck"
      {...gesture.events}
    >
      <div ref={fan} className="ys-deck-fan">
        {mounted.map((t, j) => {
          const i = start + j,
            f = i - selected,
            center = f === 0;
          const pose = fanStagePose3D(f, FAN_STAGE_DESKTOP);
          const props = {
            className: "ys-deck-card ys-ticket-shadow focus-visible:outline-ring",
            "data-offset": f,
            "data-index": i,
            "data-peek": Math.abs(f) >= 1 && Math.abs(f) <= 2 ? "true" : "false",
            style: {
              transform: fanStageCssTransform3D(f, FAN_STAGE_DESKTOP),
              opacity: pose.opacity,
              zIndex: pose.z,
              filter: pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : undefined,
              "--card-hue": ambientForMerchant(t.merchant_name).h,
            } as CSSProperties,
          };
          const face = <Face ticket={t} center={center} masked={masked} />;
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
                if (!gesture.suppressClick.current) gesture.settle(i);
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
              if (selected > 0) gesture.settle(selected - 1);
            }}
            aria-label="上一张订阅卡"
            className="ys-deck-nav-btn left-2 sm:left-3"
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
              if (selected < tickets.length - 1) gesture.settle(selected + 1);
            }}
            aria-label="下一张订阅卡"
            className="ys-deck-nav-btn right-2 sm:right-3"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        </>
      )}
      {/* Only avatars are cached. Entering drag previews reuse the customized icon without mounting offstage tickets. */}
      <div hidden aria-hidden="true" ref={icons}>
        {merchants.map((t) => (
          <span key={t.subscription_id} data-id={t.subscription_id}>
            <Avatar ticket={t} />
          </span>
        ))}
      </div>
    </div>
  );
}
