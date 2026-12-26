import { describe, expect, test } from "bun:test";
import { readCalendarLink } from "./calendar-links";

describe("calendar bookmarks", () => {
  test("the overview opens only valid local issues through the reporting month", () => {
    const issue = (hash: string) => readCalendarLink("review", "2026-11", hash);
    expect(issue("#/overview?review=2026-11")).toBe("2026-11");
    expect(issue("#/today?review=1900-01")).toBe("1900-01");
    expect(issue("#/ledger?review=2026-10")).toBe(null);
    for (const month of ["2026-12", "2025-13", "1899-12", "2026-1", "2025-01-01", ""]) {
      expect(issue("#/overview?review=" + month)).toBe(null);
    }
  });

  test("a daily statement uses one real business date from the ledger route", () => {
    const day = (hash: string) => readCalendarLink("date", "2026-11-05", hash);
    expect(day("#/ledger?date=2024-02-29")).toBe("2024-02-29");
    expect(day("#/ledger?date=2026-11-05")).toBe("2026-11-05");
    expect(day("#/overview?date=2026-11-02")).toBe(null);
    for (const date of ["2026-11-06", "2026-02-29", "2026-01", "2026-04-31", ""]) {
      expect(day("#/ledger?date=" + date)).toBe(null);
    }
  });
});
