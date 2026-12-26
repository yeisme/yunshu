import { StationeryPrint, subscriptionPrint, updatePrint } from "../StationeryPrint";
import { useMemo, type CSSProperties } from "react";
import { OctagonAlert } from "lucide-react";
import { AnimatedAmount } from "@/components/yunshu/motion";
import { resolveBrandCardTheme } from "@/lib/brand-cards";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import { currencyExponent, formatCurrencyAmount } from "@/lib/fx";
import { money } from "@/lib/format";
import { ObjectDeck } from "@/components/yunshu/objects/ObjectDeck";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { billingPeriodLabel } from "./subscription-service";
import { dateLabel, type ScrubChannel } from "./scrub-channel";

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
  const theme = resolveBrandCardTheme(ticket.merchant_name);
  const cadenceText = cadenceShortLabel(ticket.billing_period);
  const microText = stubMicroLabel(ticket, masked);
  const isFullscreen = size === "fullscreen";

  return (
    <span
      data-slot="brand-ticket-face"
      data-brand-card={theme.brandKey ?? "fallback"}
      className={cn(
        "ys-ticket ys-ticket-vertical ys-ticket-pass relative grid grid-rows-[61%_1fr] overflow-hidden text-center",
        center && "ys-ticket-pass-center motion-safe:hover:-translate-y-1 transition-transform duration-200",
        isFullscreen && "ys-ticket-pass-fullscreen",
      )}
      style={{ "--ticket-brand-color": theme.surfaceColor } as CSSProperties}
    >
      <span className="ys-ticket-fibres" aria-hidden="true" />
      <span
        data-field="cadence"
        data-testid={!isFullscreen && center && cadenceText ? "subs-ticket-cadence-pill" : undefined}
        hidden={!cadenceText}
        className="absolute top-3 left-3 z-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-2xs font-medium"
      >
        {cadenceText}
      </span>
      <span
        data-field="same-day"
        data-testid={!isFullscreen && center && sameDayTotal > 1 ? "subs-ticket-same-day-pill" : undefined}
        hidden={sameDayTotal <= 1}
        className="num absolute top-3 right-3 z-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-2xs font-medium"
      >
        {sameDayTotal > 1 ? `同日 ${sameDayIndex}/${sameDayTotal}` : ""}
      </span>
      <span
        className={cn(
          "relative z-1 flex min-w-0 flex-col items-center justify-center px-5 pt-5 pb-3",
          isFullscreen ? "gap-2.5 px-6 pt-6" : "gap-1.5",
        )}
      >
        <StationeryPrint className="ys-ticket-print" subject={subscriptionPrint(ticket.merchant_name)} />
        <span
          data-field="merchant"
          className={cn(
            "ys-ticket-merchant max-w-full truncate leading-snug font-semibold tracking-tight",
            isFullscreen ? "text-xl" : "text-base",
          )}
        >
          {ticket.merchant_name}
        </span>
        <span
          data-field="plan"
          className={cn(
            "max-w-full truncate leading-tight",
            isFullscreen ? "text-sm" : "text-xs",
          )}
        >
          {planLabel(ticket)}
        </span>
        <span
          data-field="date"
          className={cn(
            "num mt-0.5 rounded-full font-medium",
            isFullscreen ? "px-3 py-1 text-xs" : "px-2.5 py-0.5 text-2xs",
          )}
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
            isFullscreen ? "px-3 py-1 text-xs" : "px-2.5 py-0.5 text-2xs",
          )}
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
          className="num flex max-w-full items-center justify-center gap-1 text-2xs leading-tight"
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
            className="max-w-full truncate text-2xs font-medium tracking-wide"
          >
            {footerHint}
          </span>
        )}
      </span>
    </span>
  );
}

export function paintPreview(
  el: HTMLElement,
  t: DeckTicketFace,
  masked: boolean,
  sameDay: { index: number; total: number },
) {
  const theme = resolveBrandCardTheme(t.merchant_name);
  const cadenceText = cadenceShortLabel(t.billing_period);
  const microText = stubMicroLabel(t, masked);
  const face = el.querySelector<HTMLElement>('[data-slot="brand-ticket-face"]');
  if (face) {
    face.style.setProperty("--ticket-brand-color", theme.surfaceColor);
    face.dataset.brandCard = theme.brandKey ?? "fallback";
    updatePrint(face.querySelector(".ys-ticket-print"), subscriptionPrint(t.merchant_name));
  }

  const fields = {
    merchant: t.merchant_name,
    plan: planLabel(t),
    date: dateLabel(t.date),
    amount: ticketAmount(t, masked),
  };
  for (const [name, value] of Object.entries(fields)) {
    const node = el.querySelector<HTMLElement>('[data-field="' + name + '"]');
    if (node) node.textContent = value;
  }
  const kind = el.querySelector<HTMLElement>('[data-field="kind"]');
  if (kind) {
    if (kind.lastElementChild) kind.lastElementChild.textContent = kindLabel(t);
    kind.firstElementChild?.toggleAttribute("hidden", t.kind !== "after_cancel");
    kind.toggleAttribute("data-alert", t.kind === "after_cancel");
  }
  const cadenceNode = el.querySelector<HTMLElement>('[data-field="cadence"]');
  if (cadenceNode) {
    cadenceNode.toggleAttribute("hidden", !cadenceText);
    cadenceNode.textContent = cadenceText;
  }
  const sameDayNode = el.querySelector<HTMLElement>('[data-field="same-day"]');
  if (sameDayNode) {
    sameDayNode.toggleAttribute("hidden", sameDay.total <= 1);
    sameDayNode.textContent = sameDay.total > 1 ? `同日 ${sameDay.index}/${sameDay.total}` : "";
  }
  const microRow = el.querySelector<HTMLElement>('[data-field="stub-micro-row"]');
  if (microRow) {
    microRow.toggleAttribute("hidden", !microText && t.currency === "CNY");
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

/** 订阅票根卡组：器物引擎 ObjectDeck 的「票根」皮肤（UI-SYSTEM-V3 §1.1）。 */
export function SubscriptionTicketDeck({
  tickets,
  selected,
  channel,
  onCommit,
  onOpen,
}: TicketControlProps & { onOpen: (id: string) => void }) {
  const { masked } = usePrivacy();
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
  const metaOf = (t: DeckTicketFace) => sameDayMeta.get(t.key) ?? { index: 1, total: 1 };

  return (
    <ObjectDeck
      items={tickets}
      getKey={(t) => t.key}
      selected={selected}
      channel={channel}
      onCommit={onCommit}
      shape="portrait"
      className="ys-ticket-stage [&_[data-alert]]:bg-negative-bg [&_[data-alert]]:text-negative"
      cardClassName="ys-ticket-card ys-ticket-shadow"
      centerCardClassName="ys-ticket-card-center"
      cardStyle={(t) => {
        const theme = resolveBrandCardTheme(t.merchant_name);
        return { "--card-hue": theme.brandHue, "--ticket-brand-color": theme.surfaceColor } as CSSProperties;
      }}
      renderFace={(t, { center }) => {
        const meta = metaOf(t);
        return (
          <SubscriptionTicketFace
            ticket={t}
            center={center}
            masked={masked}
            sameDayIndex={meta.index}
            sameDayTotal={meta.total}
          />
        );
      }}
      paintPreview={(node, t) => {
        node
          .querySelector('[data-slot="brand-ticket-face"]')
          ?.classList.remove("ys-ticket-pass-center", "motion-safe:hover:-translate-y-1");
        paintPreview(node, t, masked, metaOf(t));
      }}
      previewKey={masked ? "masked" : "plain"}
      centerLabel={(t) => "打开 " + t.merchant_name + " 详情，" + dateLabel(t.date) + "，" + ticketAmount(t, masked)}
      onOpen={(t) => onOpen(t.subscription_id)}
      testIds={{ deck: "subs-ticket-deck", center: "subs-ticket-center", prev: "subs-deck-prev", next: "subs-deck-next" }}
      navLabels={{ prev: "上一张订阅卡", next: "下一张订阅卡" }}
      mobileScrollId="subs-ticket-deck"
    />
  );
}
