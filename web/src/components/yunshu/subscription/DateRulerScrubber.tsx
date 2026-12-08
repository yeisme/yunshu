import { useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { DetentRuler } from "@/components/yunshu/motion";
import { addDays, relDays } from "@/lib/format";
import { nearestDetent } from "@/lib/motion/physics";
import { readMotionMode } from "@/lib/motion/use-motion";
import { usePrivacy } from "@/lib/privacy";
import { ticketAmount, type TicketControlProps } from "./SubscriptionTicketDeck";
import { clamp, dateLabel, useScrubGesture, type ScrubChannel, type ScrubFrame } from "./scrub-channel";

/** Animates the ruler & deck to a target day offset; optionally cycles same-day tickets when already on that day. */
export function animateRulerDayJump(
  channel: ScrubChannel,
  tickets: readonly Pick<TicketControlProps["tickets"][number], "dayOffset">[],
  targetDay: number,
  onCommit: (index: number) => void,
  allowCycle = false,
) {
  const sameDayIndices: number[] = [];
  for (let i = 0; i < tickets.length; i += 1) {
    if (tickets[i]!.dayOffset === targetDay) sameDayIndices.push(i);
  }
  if (sameDayIndices.length === 0) return;
  const currentTarget = channel.target();
  const currentPos = sameDayIndices.indexOf(currentTarget);
  if (allowCycle && currentPos >= 0 && sameDayIndices.length > 1) {
    const nextIdx = sameDayIndices[(currentPos + 1) % sameDayIndices.length]!;
    channel.animateTo(nextIdx, { onComplete: onCommit });
    return;
  }
  channel.animateTo(sameDayIndices[0]!, { onComplete: onCommit, byDay: true });
}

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
  const badgeTrack = useRef<HTMLDivElement>(null);
  const { masked } = usePrivacy();
  const gesture = useScrubGesture(
    channel,
    "day",
    selected,
    onCommit,
    () => parseFloat(getComputedStyle(document.documentElement).fontSize) * 2.25,
  );
  const dayCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of tickets) {
      counts.set(item.dayOffset, (counts.get(item.dayOffset) ?? 0) + 1);
    }
    return counts;
  }, [tickets]);
  const hasMultiDay = useMemo(() => {
    for (const count of dayCounts.values()) {
      if (count >= 2) return true;
    }
    return false;
  }, [dayCounts]);
  const ticket = tickets[selected];
  useLayoutEffect(() => {
    const ruler = host.current?.querySelector<HTMLElement>(".ys-ruler");
    if (!ruler) return;
    const nodes = Array.from(ruler.querySelectorAll<HTMLElement>(".ys-ruler-track > *"), (el) => ({
      el,
      offset: Number(el.style.getPropertyValue("--i")),
    }));
    const badgeNodes = badgeTrack.current
      ? Array.from(badgeTrack.current.querySelectorAll<HTMLElement>("[data-ruler-multi-slot]"), (el) => ({
          el,
          offset: Number(el.dataset.rulerMultiSlot),
          text: el.querySelector<HTMLElement>('[data-slot="ruler-multi-text"]'),
        }))
      : [];
    const needle = ruler.querySelector<HTMLElement>(".ys-ruler-needle")!;
    let center: number | undefined,
      lastStop: number | undefined,
      timer = 0;
    function paint({ day, settled }: ScrubFrame) {
      const next = Math.floor(day);
      ruler!.style.setProperty("--pos", String(day));
      if (badgeTrack.current) {
        badgeTrack.current.style.transform = `translate3d(calc(${day} * -2.25rem), 0, 0)`;
      }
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
        for (const { el, offset, text } of badgeNodes) {
          const at = next + offset;
          const count = dayCounts.get(at) ?? 0;
          const visible = at >= 0 && at <= 30 && count >= 2;
          el.hidden = !visible;
          el.style.left = `calc(${at} * 2.25rem)`;
          el.dataset.day = String(at);
          el.dataset.count = String(count);
          if (visible) el.dataset.testid = `subs-ruler-multi-badge-${at}`;
          else delete el.dataset.testid;
          if (text) text.textContent = visible ? `×${count}` : "";
        }
      }
      for (const { el } of badgeNodes) {
        if (el.hidden) continue;
        const at = Number(el.dataset.day ?? "0");
        const dist = Math.abs(at - day);
        el.style.opacity = String(Math.max(0.28, 1 - dist / 5.5));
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
  }, [channel, asOf, dayCounts]);
  if (!ticket) return null;
  const initialDay = ticket.dayOffset;
  const initialCenter = Math.floor(initialDay);
  function jumpToDay(targetDay: number, allowCycle = false) {
    animateRulerDayJump(channel, tickets, targetDay, onCommit, allowCycle);
  }
  function handleRulerClick(e: MouseEvent<HTMLDivElement>) {
    if (gesture.suppressClick.current) return;
    const ruler = host.current?.querySelector<HTMLElement>(".ys-ruler");
    if (!ruler) return;
    const rect = ruler.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const gapPx = rootFontSize * 2.25;
    const currentDay = channel.get().day;
    const clickedDay = currentDay + (e.clientX - (rect.left + rect.width / 2)) / gapPx;
    const nearest = nearestDetent(clamp(clickedDay, 0, 30), channel.stops);
    jumpToDay(nearest, false);
  }
  function keyDown(e: KeyboardEvent) {
    const current = channel.target();
    const day = channel.days[current] ?? channel.days[selected]!;
    const targets: Record<string, number> = {
      ArrowRight: current + 1,
      ArrowUp: current + 1,
      ArrowLeft: current - 1,
      ArrowDown: current - 1,
      Home: 0,
      End: tickets.length - 1,
    };
    let target = targets[e.key];
    const isPage = e.key === "PageUp" || e.key === "PageDown";
    if (isPage)
      target = channel.days.indexOf(nearestDetent(day + (e.key === "PageUp" ? 7 : -7), channel.stops));
    if (target == null) return;
    e.preventDefault();
    channel.animateTo(clamp(target, 0, tickets.length - 1), { onComplete: onCommit, byDay: isPage });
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
      onClick={handleRulerClick}
      onKeyDown={keyDown}
      {...gesture.events}
    >
      {hasMultiDay && (
        <div
          aria-hidden="true"
          className="pointer-events-none relative mb-0.5 h-4 overflow-clip"
          data-testid="subs-ruler-multi-strip"
        >
          <div
            ref={badgeTrack}
            className="absolute inset-y-0 left-1/2 will-change-transform"
            style={{ transform: `translate3d(calc(${initialDay} * -2.25rem), 0, 0)` }}
          >
            {slots.map((offset) => {
              const at = initialCenter + offset;
              const count = dayCounts.get(at) ?? 0;
              const visible = at >= 0 && at <= 30 && count >= 2;
              const opacity = Math.max(0.28, 1 - Math.abs(at - initialDay) / 5.5);
              return (
                <span
                  key={offset}
                  data-ruler-multi-slot={offset}
                  data-day={at}
                  data-count={count}
                  data-testid={visible ? `subs-ruler-multi-badge-${at}` : undefined}
                  hidden={!visible}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (gesture.suppressClick.current) return;
                    const targetDay = Number(e.currentTarget.dataset.day);
                    if (Number.isFinite(targetDay)) jumpToDay(targetDay, true);
                  }}
                  style={{ left: `calc(${at} * 2.25rem)`, opacity } as CSSProperties}
                  className="num pointer-events-auto absolute top-0 inline-flex h-4 -translate-x-1/2 cursor-pointer items-center gap-0.5 rounded-full border border-primary/25 bg-primary/10 px-1.5 text-[11px] leading-none font-medium whitespace-nowrap text-primary transition-colors hover:bg-primary/20"
                >
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    <span className="size-1 rounded-full bg-primary" />
                    <span className="size-1 rounded-full bg-primary/45" />
                  </span>
                  <span data-slot="ruler-multi-text">{visible ? `×${count}` : ""}</span>
                </span>
              );
            })}
          </div>
        </div>
      )}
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
