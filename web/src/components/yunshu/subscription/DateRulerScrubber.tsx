import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { DetentRuler } from "@/components/yunshu/motion";
import { addDays, relDays } from "@/lib/format";
import { nearestDetent } from "@/lib/motion/physics";
import { readMotionMode } from "@/lib/motion/use-motion";
import { usePrivacy } from "@/lib/privacy";
import { ticketAmount, type TicketControlProps } from "./SubscriptionTicketDeck";
import { clamp, dateLabel, useScrubGesture, type ScrubFrame } from "./scrub-channel";

// Keep the primitive's eleven major tick slots mounted. Rebase their day coordinates when either surface scrubs.
const slots = Array.from({ length: 11 }, (_, i) => i - 5);
const markers = slots.map((at) => ({ at, kind: "event" as const }));
const ignore = () => {};
export function DateRulerScrubber({
  asOf,
  tickets,
  selected,
  channel,
  onCommit,
}: TicketControlProps & { asOf: string }) {
  const host = useRef<HTMLDivElement>(null);
  const { masked } = usePrivacy();
  const gesture = useScrubGesture(
    channel,
    "day",
    selected,
    onCommit,
    () => parseFloat(getComputedStyle(document.documentElement).fontSize) * 2.25,
  );
  const ticket = tickets[selected];
  useLayoutEffect(() => {
    const ruler = host.current?.querySelector<HTMLElement>(".ys-ruler");
    if (!ruler) return;
    const nodes = Array.from(ruler.querySelectorAll<HTMLElement>(".ys-ruler-track > *"), (el) => ({
      el,
      offset: Number(el.style.getPropertyValue("--i")),
    }));
    const needle = ruler.querySelector<HTMLElement>(".ys-ruler-needle")!;
    let center: number | undefined,
      lastStop: number | undefined,
      timer = 0;
    function paint({ day, settled }: ScrubFrame) {
      const next = Math.floor(day);
      ruler!.style.setProperty("--pos", String(day));
      if (next !== center) {
        center = next;
        for (const { el, offset } of nodes) {
          const at = next + offset;
          el.style.setProperty("--i", String(at));
          el.hidden = at < 0 || at > 30;
          if (el.classList.contains("ys-ruler-label") && !el.hidden)
            el.textContent = at === 0 ? "今天" : String(Number(addDays(asOf, at).slice(8)));
          if (el.classList.contains("ys-ruler-marker")) {
            el.hidden = at !== 0 && !channel.stops.includes(at);
            el.dataset.kind = at === 0 ? "today" : "event";
          }
        }
      }
      const nearest = nearestDetent(day, channel.stops);
      const stop = Math.abs(day - nearest) < 0.32 ? nearest : undefined;
      if (!settled && stop != null && stop !== lastStop && readMotionMode() !== "reduced") {
        delete needle.dataset.tick;
        void needle.offsetWidth;
        needle.dataset.tick = "true";
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          delete needle.dataset.tick;
        }, 90);
      }
      lastStop = stop;
    }
    paint(channel.get());
    const unsubscribe = channel.subscribe(paint);
    return () => {
      unsubscribe();
      clearTimeout(timer);
      delete needle.dataset.tick;
      // Restore fixed slot coordinates before a data refresh subscribes a new channel.
      for (const { el, offset } of nodes) el.style.setProperty("--i", String(offset));
    };
  }, [channel, asOf]);
  if (!ticket) return null;
  function keyDown(e: KeyboardEvent) {
    const day = channel.days[selected]!;
    const targets: Record<string, number> = {
      ArrowRight: selected + 1,
      ArrowUp: selected + 1,
      ArrowLeft: selected - 1,
      ArrowDown: selected - 1,
      Home: 0,
      End: tickets.length - 1,
    };
    let target = targets[e.key];
    if (e.key === "PageUp" || e.key === "PageDown")
      target = channel.days.indexOf(nearestDetent(day + (e.key === "PageUp" ? 7 : -7), channel.stops));
    if (target == null) return;
    e.preventDefault();
    gesture.settle(clamp(target, 0, tickets.length - 1));
  }
  return (
    <div
      ref={host}
      role="slider"
      tabIndex={0}
      aria-label="预计扣费日期"
      aria-valuemin={0}
      aria-valuemax={tickets.length - 1}
      aria-valuenow={selected}
      aria-valuetext={[
        dateLabel(ticket.date),
        ticket.merchant_name,
        ticketAmount(ticket, masked),
        relDays(ticket.dayOffset),
      ].join(" · ")}
      data-testid="subs-date-ruler"
      data-mobile-scroll="subs-date-ruler"
      className="touch-pan-y cursor-grab focus-visible:outline-ring [&_.ys-ruler-label]:font-medium"
      onKeyDown={keyDown}
      {...gesture.events}
    >
      <div inert aria-hidden="true" className="pointer-events-none">
        <DetentRuler
          surface="paper"
          value={0}
          min={-5}
          max={5}
          minorPerMajor={3}
          markers={markers}
          label={String}
          ariaLabel="日期刻度"
          ariaValueText={String}
          onCommit={ignore}
        />
      </div>
    </div>
  );
}
