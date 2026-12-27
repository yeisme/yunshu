import { describe, expect, test } from "bun:test";
import {
  readDesktopConfirmOnSave,
  readQuickEntryAccounts,
  readQuickEntryPrefs,
  writeDesktopConfirmOnSave,
  writeQuickEntryAccounts,
  writeQuickEntryPrefs,
} from "./quick-entry-prefs";

function withStorage<T>(run: () => T): T {
  const previous = (globalThis as { localStorage?: Storage }).localStorage;
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  try {
    return run();
  } finally {
    if (previous)
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: previous,
      });
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

describe("quick-entry-prefs", () => {
  test("returns the documented defaults", () =>
    withStorage(() => {
      expect(readQuickEntryPrefs()).toEqual({
        v: 1,
        confirmOnSave: true,
        lastAccountId: "",
        lastCurrency: "CNY",
        lastCategory: { expense: "cat_food" },
        amountChips: { CNY: [1000, 1500, 2000, 3000, 5000, 10000] },
      });
      expect(readDesktopConfirmOnSave()).toBe(false);
    }));
  test("round trips valid preferences", () =>
    withStorage(() => {
      const prefs = readQuickEntryPrefs();
      prefs.lastAccountId = "acct_wechat";
      prefs.amountChips.CNY = [1250];
      writeQuickEntryPrefs(prefs);
      expect(readQuickEntryPrefs()).toEqual(prefs);
    }));
  test("rejects corrupt JSON, schema and non-positive chips", () =>
    withStorage(() => {
      localStorage.setItem("yunshu.mqe.v2", "{");
      expect(readQuickEntryPrefs().lastCurrency).toBe("CNY");
      localStorage.setItem("yunshu.mqe.v2", JSON.stringify({ v: 2 }));
      expect((readQuickEntryPrefs().amountChips.CNY ?? []).length).toBe(6);
      localStorage.setItem(
        "yunshu.mqe.v2",
        JSON.stringify({
          v: 1,
          confirmOnSave: true,
          lastAccountId: "",
          lastCurrency: "CNY",
          lastCategory: {},
          amountChips: { CNY: [0, -1] },
        }),
      );
      expect(readQuickEntryPrefs().amountChips.CNY).toEqual([
        1000, 1500, 2000, 3000, 5000, 10000,
      ]);
    }));
  test("persists desktop confirmation both ways", () =>
    withStorage(() => {
      writeDesktopConfirmOnSave(true);
      expect(readDesktopConfirmOnSave()).toBe(true);
      writeDesktopConfirmOnSave(false);
      expect(readDesktopConfirmOnSave()).toBe(false);
    }));
  test("limits account cache and strips sensitive fields", () =>
    withStorage(() => {
      writeQuickEntryAccounts(
        Array.from(
          { length: 35 },
          (_, index) =>
            ({
              id: `acct_${index}`,
              name: `账户 ${index}`,
              currency: "CNY",
              balance_minor: 99,
              last4: "1234",
            }) as never,
        ),
      );
      const cached = readQuickEntryAccounts();
      expect(cached.length).toBe(30);
      expect(cached[0]).toEqual({
        id: "acct_0",
        name: "账户 0",
        currency: "CNY",
      });
      expect(Object.keys(cached[0] ?? {})).toEqual(["id", "name", "currency"]);
    }));
});
