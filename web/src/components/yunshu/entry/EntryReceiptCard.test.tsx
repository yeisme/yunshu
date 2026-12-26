import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { EntryRow } from "@/mygo";
import {
  EntryReceiptCard,
  PendingReceiptDeck,
  formatReceiptSerial,
  resolveReceiptStamp,
} from "./EntryReceiptCard";
import { coinFrames } from "./ReceiptFlight";

function renderWithProviders(node: ReactNode): string {
  return renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>{node}</PrivacyProvider>
    </ThemeProvider>,
  );
}

function makeEntry(overrides: Partial<EntryRow> = {}): EntryRow {
  return {
    entry_id: "ent_20261218_a1b2",
    occurred_at: "2026-12-18T12:41:00+08:00",
    business_date: "2026-12-18",
    amount_minor: 6800,
    currency: "CNY",
    direction: "expense",
    account_name: "招行储蓄卡",
    category_id: "cat_food",
    category_name: "餐饮与茶歇",
    merchant_name: "静安寺南翔小笼馆",
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 2,
    ...overrides,
  };
}

describe("EntryReceiptCard helpers & SSR contract", () => {
  test("formatReceiptSerial produces deterministic clean serial without raw UUID clutter", () => {
    expect(formatReceiptSerial("ent_20261218_a1b2", "2026-12-18")).toBe("NO. 20261218-A1B2");
    expect(formatReceiptSerial("", "")).toBe("NO. 00000000-0000");
  });

  test("resolveReceiptStamp maps confirmed and voided only", () => {
    expect(resolveReceiptStamp("confirmed")).toBe("已确认");
    expect(resolveReceiptStamp("voided")).toBe("已作废");
    expect(resolveReceiptStamp("pending")).toBe(null);
    expect(resolveReceiptStamp("excluded")).toBe(null);
  });

  test("renders perforated paper receipt with cinnabar stamp and porcelain provenance back", () => {
    const html = renderWithProviders(
      <EntryReceiptCard
        row={makeEntry()}
        statusExplanation="已确认入账，计入本月与近 30 天支出合计"
        justStamped
      />,
    );
    for (const token of [
      "ys-mat-paper",
      "ys-perforated-top",
      "ys-mat-porcelain",
      "ys-flip",
      "静安寺南翔小笼馆",
      "NO. 20261218-A1B2",
      "已确认",
      "来源与记账口径",
      "已关联 1 条导入账单凭据",
      'data-testid="entry-receipt-flip-btn"',
    ]) {
      expect(html.includes(token)).toBe(true);
    }
  });

  test("pending receipt omits cinnabar stamp and surfaces unsettled badge for unsettled foreign currency", () => {
    const html = renderWithProviders(
      <EntryReceiptCard
        row={makeEntry({
          status: "pending",
          pending_reason: "uncategorized",
          currency: "USD",
          category_id: null,
          category_name: undefined,
          source_ref_count: 0,
        })}
        isForeignCurrency
      />,
    );
    expect(html.includes('data-testid="entry-receipt-stamp"')).toBe(false);
    expect(html.includes('data-testid="drawer-unsettled-badge"')).toBe(true);
    expect(html.includes("待结算")).toBe(true);
    expect(html.includes("手动记账 · 无外部导入源")).toBe(true);
  });

  test("voided receipt stamps 已作废 and shows settled CNY sub-line when settled", () => {
    const html = renderWithProviders(
      <EntryReceiptCard
        row={makeEntry({ status: "voided", currency: "USD", amount_minor: 1000 })}
        isForeignCurrency
        settledCnyMinor={7250}
        settledRateShort="7.2500"
      />,
    );
    expect(html.includes('data-testid="entry-receipt-stamp"')).toBe(true);
    expect(html.includes("已作废")).toBe(true);
    expect(html.includes('data-testid="drawer-original-amount-sub"')).toBe(true);
    expect(html.includes("@7.2500")).toBe(true);
  });

  test("PendingReceiptDeck renders portrait paper ObjectDeck when pending rows exist and GhostDeck when empty", () => {
    const filledHtml = renderWithProviders(
      <PendingReceiptDeck
        rows={[
          makeEntry({ entry_id: "ent_p1", status: "pending", pending_reason: "uncategorized" }),
          makeEntry({ entry_id: "ent_p2", status: "pending", merchant_name: "蓝瓶咖啡" }),
        ]}
        onInspect={() => {}}
        onQuickConfirm={() => {}}
        onQuickExclude={() => {}}
      />,
    );
    for (const token of [
      'data-testid="pending-receipt-object-deck"',
      'data-shape="portrait"',
      "ys-perforated-top",
      "蓝瓶咖啡",
    ]) {
      expect(filledHtml.includes(token)).toBe(true);
    }
    expect(filledHtml.split("</button>").every((part) => (part.match(/<button\b/g)?.length ?? 0) <= 1)).toBe(true);

    const ghostHtml = renderWithProviders(
      <PendingReceiptDeck rows={[]} showEmptyGhost onInspect={() => {}} />,
    );
    expect(ghostHtml.includes("ys-ghost-deck")).toBe(true);
    expect(ghostHtml.includes("消费小票")).toBe(true);
  });
});

test("confirmed receipts expose a single signed amount, and pending rows never animate as confirmed", () => {
  const paid = renderWithProviders(<EntryReceiptCard row={makeEntry()} justStamped />);
  expect(paid.includes('data-confirmed-now="true"')).toBe(true);
  expect(paid.includes('class="sr-only">−¥68.00')).toBe(true);
  const pending = renderWithProviders(<EntryReceiptCard row={makeEntry({ status: "pending" })} justStamped />);
  expect(pending.includes("data-confirmed-now")).toBe(false);
  const refund = renderWithProviders(<EntryReceiptCard row={makeEntry({ direction: "refund" })} />);
  expect(refund.includes('class="sr-only">+¥68.00')).toBe(true);
});

test("all three coin arcs fan out and meet at the actual receipt amount", () => {
  const start = { x: 10, y: 660, width: 100, height: 40 };
  const end = { x: 120, y: 360, width: 120, height: 40 };
  for (const lane of [-1, 0, 1]) {
    const frames = coinFrames(start, end, lane);
    expect(String(frames[0]?.transform).startsWith("translate3d(60px,680px,0)")).toBe(true);
    expect(frames[0]?.opacity).toBe(0);
    expect(String(frames[10]?.transform).startsWith(`translate3d(${120 + lane * 36}px,428px,0)`)).toBe(true);
    expect(frames[10]?.opacity).toBe(1);
    expect(String(frames.at(-1)?.transform).startsWith("translate3d(180px,380px,0)")).toBe(true);
    expect(frames.at(-1)?.opacity).toBe(0);
  }
});
