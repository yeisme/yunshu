import { useLayoutEffect, useRef } from "react";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { IconTile, RubberStamp } from "@/components/yunshu/motion";
import { useMotionMode } from "@/lib/motion/use-motion";
import { usePrivacy } from "@/lib/privacy";
import type { CalendarRenewalEvent } from "@/lib/subscription-calendar";
import { dateLabel } from "./scrub-channel";
import { ticketAmount } from "./SubscriptionTicketDeck";

export const chargeStatus = { confirmed: "已扣", pending: "待确认", forecast: "预计待扣" };
export function SubscriptionTicketStubRow({
  event,
  date,
  accountName,
  onOpen,
  testId = true,
}: {
  event: CalendarRenewalEvent;
  date: string;
  accountName?: string;
  onOpen: (id: string) => void;
  testId?: boolean;
}) {
  const { masked } = usePrivacy();
  const mode = useMotionMode();
  const previous = useRef(event);
  const slam =
    mode !== "reduced" &&
    previous.current.key === event.key &&
    previous.current.status === "pending" &&
    event.status === "confirmed";
  useLayoutEffect(() => {
    previous.current = event;
  }, [event]);
  const state = event.status === "confirmed" ? "paid" : event.status;
  const amount = ticketAmount(event, masked);
  return (
    <button
      type="button"
      className="ys-stub-row focus-visible:outline-ring"
      data-state={state}
      data-testid={testId ? "sub-stub-" + event.subscription_id + "-" + date : undefined}
      aria-label={[event.merchant_name, dateLabel(date), accountName, amount, chargeStatus[event.status]]
        .filter(Boolean)
        .join(" · ")}
      onClick={() => onOpen(event.subscription_id)}
    >
      <span className="ys-ticket ys-stub-main" data-stamping={slam || undefined}>
        <IconTile size={40}>
          <EntityAvatar
            entityType="subscription"
            entityId={event.subscription_id}
            fallbackQuery={event.merchant_name}
            size="md"
            decorative
          />
        </IconTile>
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="truncate text-sm font-medium">{event.merchant_name}</span>
          <span className="text-xs">
            {dateLabel(date)}
            {accountName && " · " + accountName}
          </span>
        </span>
        {state === "paid" && (
          <RubberStamp label="已扣" arc={date.slice(5).replace("-", ".")} size={40} animate={slam} decorative />
        )}
      </span>
      <span className="ys-ticket ys-stub-tear" data-state={state}>
        <span className="num text-base font-semibold">{amount}</span>
        <span className="text-xs">
          {event.currency} · {chargeStatus[event.status]}
        </span>
      </span>
    </button>
  );
}
