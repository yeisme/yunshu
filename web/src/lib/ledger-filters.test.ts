import { describe, expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import {
  KEYMAP_MODE_STORAGE_KEY,
  clampRowIndex,
  countRowsWithEvidence,
  filterLedgerRows,
  hasEntryEvidence,
  readLedgerKeymapMode,
  reconcileFocusedEntryId,
  stepVimRowCursor,
} from "@/pages/Ledger";

function makeEntry(overrides: Partial<EntryRow>): EntryRow {
  return {
    entry_id: "ent_default",
    occurred_at: "2026-11-20T12:00:00+08:00",
    business_date: "2026-11-20",
    merchant_name: "星巴克",
    category_id: "cat_food",
    category_name: "餐饮",
    direction: "expense",
    amount_minor: 3500,
    currency: "CNY",
    status: "confirmed",
    pending_reason: null,
    account_name: "支付宝",
    source_ref_count: 1,
    revision: 1,
    ...overrides,
  };
}

const SAMPLE_ROWS: EntryRow[] = [
  makeEntry({
    entry_id: "ent_1",
    business_date: "2026-11-20",
    account_name: "支付宝",
    status: "confirmed",
    attachment_count: 2,
  }),
  makeEntry({
    entry_id: "ent_2",
    business_date: "2026-11-20",
    account_name: "微信支付",
    status: "pending",
    pending_reason: "missing_evidence",
    attachment_count: 0,
  }),
  makeEntry({
    entry_id: "ent_3",
    business_date: "2026-11-21",
    account_name: "支付宝",
    status: "confirmed",
    attachment_count: 1,
  }),
  makeEntry({
    entry_id: "ent_4",
    business_date: "2026-11-21",
    account_name: "招商银行信用卡",
    status: "excluded",
  }),
];

const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

describe("ledger evidence helpers", () => {
  test("hasEntryEvidence and countRowsWithEvidence handle positive, zero and undefined counts", () => {
    expect(hasEntryEvidence({ attachment_count: 2 })).toBe(true);
    expect(hasEntryEvidence({ attachment_count: 1 })).toBe(true);
    expect(hasEntryEvidence({ attachment_count: 0 })).toBe(false);
    expect(hasEntryEvidence({ attachment_count: undefined })).toBe(false);

    expect(countRowsWithEvidence(SAMPLE_ROWS)).toBe(2);
    expect(countRowsWithEvidence([])).toBe(0);
  });

  test("filterLedgerRows composes onlyWithEvidence with account and chart date filters", () => {
    expect(filterLedgerRows(SAMPLE_ROWS, {}).map((r) => r.entry_id)).toEqual([
      "ent_1",
      "ent_2",
      "ent_3",
      "ent_4",
    ]);

    expect(filterLedgerRows(SAMPLE_ROWS, { onlyWithEvidence: true }).map((r) => r.entry_id)).toEqual([
      "ent_1",
      "ent_3",
    ]);

    expect(
      filterLedgerRows(SAMPLE_ROWS, {
        onlyWithEvidence: true,
        accountId: "acct_alipay",
        accountName: "支付宝",
        chartDate: "2026-11-21",
      }).map((r) => r.entry_id),
    ).toEqual(["ent_3"]);

    expect(
      filterLedgerRows(SAMPLE_ROWS, {
        onlyWithEvidence: true,
        accountId: "acct_wechat",
        accountName: "微信支付",
      }),
    ).toEqual([]);
  });

  test("filterLedgerRows supports matching by resolved accountId when accountName differs", () => {
    const customResolver = (name: string) => (name === "招商银行信用卡" ? "acct_cmb_card" : "other");
    expect(
      filterLedgerRows(
        SAMPLE_ROWS,
        { accountId: "acct_cmb_card", accountName: "我的招行卡" },
        customResolver,
      ).map((r) => r.entry_id),
    ).toEqual(["ent_4"]);
  });
});

describe("Vim ledger row cursor bounds and wrapping", () => {
  test("clampRowIndex clamps negative, overflow, empty and non-finite inputs", () => {
    expect(clampRowIndex(0, 0)).toBe(-1);
    expect(clampRowIndex(2, -3)).toBe(-1);
    expect(clampRowIndex(-5, 4)).toBe(0);
    expect(clampRowIndex(Number.NaN, 4)).toBe(0);
    expect(clampRowIndex(99, 4)).toBe(3);
    expect(clampRowIndex(2, 4)).toBe(2);
    expect(clampRowIndex(1.8, 4)).toBe(1);
  });

  test("stepVimRowCursor clamps at boundaries by default", () => {
    expect(stepVimRowCursor([], null, "next")).toBe(null);
    expect(stepVimRowCursor(SAMPLE_ROWS, null, "next")).toBe("ent_1");
    expect(stepVimRowCursor(SAMPLE_ROWS, null, "prev")).toBe("ent_1");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_1", "prev")).toBe("ent_1");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_1", "next")).toBe("ent_2");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_4", "next")).toBe("ent_4");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_4", "prev")).toBe("ent_3");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_missing", "next")).toBe("ent_1");
  });

  test("stepVimRowCursor wraps cleanly when wrap option is enabled", () => {
    expect(stepVimRowCursor(SAMPLE_ROWS, null, "prev", { wrap: true })).toBe("ent_4");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_1", "prev", { wrap: true })).toBe("ent_4");
    expect(stepVimRowCursor(SAMPLE_ROWS, "ent_4", "next", { wrap: true })).toBe("ent_1");
  });

  test("reconcileFocusedEntryId preserves valid focus or falls back to first remaining row", () => {
    expect(reconcileFocusedEntryId(SAMPLE_ROWS, null)).toBe(null);
    expect(reconcileFocusedEntryId([], "ent_1")).toBe(null);
    expect(reconcileFocusedEntryId(SAMPLE_ROWS, "ent_3")).toBe("ent_3");
    expect(
      reconcileFocusedEntryId(
        SAMPLE_ROWS.filter((r) => r.entry_id !== "ent_2"),
        "ent_2",
      ),
    ).toBe("ent_1");
  });
});

describe("readLedgerKeymapMode", () => {
  test("defaults to standard and reads vim from localStorage safely", () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: Storage }).localStorage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      removeItem: (k: string) => {
        store.delete(k);
      },
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    try {
      expect(readLedgerKeymapMode()).toBe("standard");
      store.set(KEYMAP_MODE_STORAGE_KEY, "vim");
      expect(readLedgerKeymapMode()).toBe("vim");
      store.set(KEYMAP_MODE_STORAGE_KEY, "invalid-mode");
      expect(readLedgerKeymapMode()).toBe("standard");
    } finally {
      if (originalLocalStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
      }
    }
  });
});
