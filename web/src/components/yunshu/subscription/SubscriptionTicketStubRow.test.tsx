import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { CalendarRenewalEvent } from "@/lib/subscription-calendar";
import { SubscriptionTicketStubRow } from "./SubscriptionTicketStubRow";

test("each stub is a single named button; only confirmed charges receive a dated, initially static receipt stamp", () => {
  for (const status of ["confirmed", "pending", "forecast"] as const) {
    const event: CalendarRenewalEvent = {
      key: "e",
      subscription_id: "s",
      merchant_name: "Notion",
      plan_name: null,
      currency: "USD",
      status,
      billing_period: "monthly",
      amount_minor: status === "forecast" ? null : 799,
      kind: "renewal",
      lifecycle_status: "active",
    };
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <SubscriptionTicketStubRow event={event} date="2026-12-01" accountName="工资卡" onOpen={() => {}} />
      </ThemeProvider>,
    );
    expect((html.match(/<button /g) ?? []).length).toBe(1);
    expect(html.includes("ys-stamp-wrap")).toBe(status === "confirmed");
    expect(html.includes("12.01")).toBe(status === "confirmed");
    expect(html.includes("data-animate=")).toBe(false);
    expect(html.includes('data-testid="sub-stub-s-2026-12-01"')).toBe(true);
    expect(html.includes("工资卡")).toBe(true);
    expect(html.includes("金额不定")).toBe(status === "forecast");
    expect(html.includes("aria-haspopup")).toBe(false);
  }
});
