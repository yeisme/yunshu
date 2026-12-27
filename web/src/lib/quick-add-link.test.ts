import { describe, expect, test } from "bun:test";
import { parseQuickAddLink } from "./quick-add-link";

describe("quick-add-link", () => {
  test("parses the custom URI and hash forms", () => {
    const uri = parseQuickAddLink(
      "yunshu://quick-add?direction=income&amount_minor=1250&currency=USD",
    );
    expect(uri?.direction).toBe("income");
    expect(uri?.amountMinor).toBe(1250);
    expect(uri?.currency).toBe("USD");
    const hash = parseQuickAddLink(
      "https://example.test/#/ledger?quick=1&direction=refund&amount=12.50",
    );
    expect(hash?.direction).toBe("refund");
    expect(hash?.amountMinor).toBe(1250);
  });
  test("prefers integer minor amount", () => {
    expect(
      parseQuickAddLink("yunshu://quick-add?amount_minor=100&amount=99.99")
        ?.amountMinor,
    ).toBe(100);
  });
  test("uses currency precision, including JPY", () => {
    expect(
      parseQuickAddLink("yunshu://quick-add?currency=JPY&amount=1500")
        ?.amountMinor,
    ).toBe(1500);
    expect(
      parseQuickAddLink("yunshu://quick-add?currency=USD&amount=15.25")
        ?.amountMinor,
    ).toBe(1525);
  });
  test("bounds text and validates confirm/source", () => {
    const value = parseQuickAddLink(
      `yunshu://quick-add?merchant=${"m".repeat(100)}&note=${"n".repeat(250)}&confirm=1&source=widget`,
    )!;
    expect(value.merchant?.length).toBe(80);
    expect(value.note?.length).toBe(200);
    expect(value.confirmOnSave).toBe(true);
    expect(value.source).toBe("widget");
    expect(parseQuickAddLink("yunshu://quick-add?source=evil")?.source).toBe(
      undefined,
    );
  });
  test("accepts bare quick-add URIs, hash route, and lock screen source", () => {
    const bare = parseQuickAddLink("yunshu://quick-add");
    expect(bare?.direction).toBe("expense");
    expect(bare?.amountMinor).toBe(undefined);
    const lock = parseQuickAddLink("yunshu://quick-add?source=lock");
    expect(lock?.source).toBe("lock");
    const hashRoute = parseQuickAddLink("https://example.test/#/quick-add?amount=18.5&merchant=Coffee");
    expect(hashRoute?.amountMinor).toBe(1850);
    expect(hashRoute?.merchant).toBe("Coffee");
  });
  test("rejects invalid links and only returns data", () => {
    expect(parseQuickAddLink("https://example.test/#/ledger")).toBe(null);
    expect(
      parseQuickAddLink("yunshu://quick-add?amount=bad")?.amountMinor,
    ).toBe(undefined);
  });
});
