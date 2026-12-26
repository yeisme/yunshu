import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { EntityAppearance } from "@/mygo";
import type { WalletCard } from "@/lib/derive/wallet";
import type { SpatialAccountBalanceItem } from "./SpatialAccountsGrid";
import {
  WalletCardDeck,
  buildWalletDeckItems,
  computeCreditUtilization,
  formatDueDateMark,
} from "./WalletCardDeck";

function renderWithProviders(node: ReactNode): string {
  return renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>{node}</PrivacyProvider>
    </ThemeProvider>,
  );
}

function makeWalletCard(overrides: Partial<WalletCard> = {}): WalletCard {
  return {
    account: {
      account_id: "acct_cmb",
      name: "招商银行储蓄卡",
      account_type: "bank",
      institution: "招商银行",
      currency: "CNY",
      last4: "2381",
      card_network: "unionpay",
      status: "active",
      source_id: null,
      opened_on: null,
      closed_on: null,
      revision: 1,
      updated_at: "2026-12-18T10:00:00Z",
    },
    assets: [],
    balanceMinor: 4862040,
    foreignValues: [],
    missingFx: false,
    missingValuation: false,
    staleDays: null,
    stale: false,
    statements: [],
    ...overrides,
  };
}

describe("WalletCardDeck helpers & SSR contract", () => {
  test("buildWalletDeckItems merges wallet cards with live credit balances and excludes archived accounts", () => {
    const liveBalances: SpatialAccountBalanceItem[] = [
      {
        account_id: "acct_cc",
        name: "中信悦卡",
        account_type: "card",
        institution: "中信银行",
        currency: "CNY",
        last4: "7706",
        card_network: "visa",
        status: "active",
        computed_balance_minor: -201490,
        credit_limit_minor: 5000000,
        billed_minor: 150000,
        unbilled_minor: 51490,
        statement_day: 18,
        due_day: 5,
        days_until_due: 4,
      },
      {
        account_id: "acct_archived",
        name: "已注销旧卡",
        account_type: "bank",
        currency: "CNY",
        status: "archived",
        computed_balance_minor: 0,
      },
    ];
    const items = buildWalletDeckItems([makeWalletCard()], liveBalances);
    expect(items.length).toBe(2);
    expect(items[0]?.accountId).toBe("acct_cmb");
    expect(items[1]?.accountId).toBe("acct_cc");
    expect(items[1]?.daysUntilDue).toBe(4);
  });

  test("computeCreditUtilization & formatDueDateMark handle credit cards and edge cases", () => {
    const util = computeCreditUtilization({
      accountType: "card",
      balanceMinor: -200000,
      creditLimitMinor: 1000000,
      billedMinor: 150000,
      unbilledMinor: 50000,
    });
    expect(util?.usedMinor).toBe(200000);
    expect(Math.abs((util?.ratio ?? 0) - 0.2) < 1e-6).toBe(true);

    expect(
      computeCreditUtilization({
        accountType: "bank",
        balanceMinor: 500000,
        creditLimitMinor: null,
        billedMinor: null,
        unbilledMinor: null,
      }),
    ).toBe(null);

    expect(formatDueDateMark({ daysUntilDue: 0, dueDay: 5, dueOn: null })).toBe("今日还款");
    expect(formatDueDateMark({ daysUntilDue: 4, dueDay: 5, dueOn: null })).toBe("4 天后还款");
    expect(formatDueDateMark({ daysUntilDue: null, dueDay: null, dueOn: "2027-01-05" })?.includes("01-05")).toBe(true);
    expect(formatDueDateMark({ daysUntilDue: null, dueDay: 12, dueOn: null })).toBe("每月 12 日还款");
  });

  test("renders landscape enamel ObjectDeck with a printed bridge, credit meter, due mark, and porcelain back", () => {
    const ccBalance: SpatialAccountBalanceItem = {
      account_id: "acct_cc",
      name: "中信悦卡",
      account_type: "card",
      institution: "中信银行",
      currency: "CNY",
      last4: "7706",
      card_network: "visa",
      status: "active",
      computed_balance_minor: -201490,
      credit_limit_minor: 5000000,
      billed_minor: 150000,
      unbilled_minor: 51490,
      statement_day: 18,
      due_day: 5,
      days_until_due: 4,
    };
    const items = buildWalletDeckItems([], [ccBalance]);
    const appearances = new Map<string, EntityAppearance>();
    const html = renderWithProviders(
      <WalletCardDeck
        items={items}
        appearances={appearances}
        onRepayCard={() => {}}
        onReconcile={() => {}}
      />,
    );
    for (const token of [
      'data-shape="landscape"',
      "ys-mat-enamel",
      "ys-enamel ys-wallet-print",
      'data-print="bridge"',
      "ys-mat-porcelain",
      "中信悦卡",
      'data-testid="wallet-deck-credit-meter"',
      'data-testid="wallet-deck-due-mark"',
      "4 天后还款",
      'data-testid="wallet-deck-flip-btn"',
      'data-testid="wallet-deck-repay-btn"',
    ]) {
      expect(html.includes(token)).toBe(true);
    }
    expect(html.split("</button>").every((part) => (part.match(/<button\b/g)?.length ?? 0) <= 1)).toBe(true);
  });

  test("renders landscape GhostDeck empty state when items is empty", () => {
    const html = renderWithProviders(
      <WalletCardDeck items={[]} appearances={new Map()} onAddAccount={() => {}} />,
    );
    expect(html.includes("ys-ghost-deck")).toBe(true);
    expect(html.includes('data-shape="landscape"')).toBe(true);
    expect(html.includes("银行卡")).toBe(true);
  });
});
