import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveAmountTier,
  resolveWidgetDisplayState,
  maskCurrencyText,
} from "./widget-display-state";

describe("widget display vectors", () => {
  const vectors = JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../testdata/widgets/display_state_vectors.json",
      ),
      "utf8",
    ),
  );
  for (const vector of vectors.cases)
    test(vector.id, () => {
      const actual = resolveWidgetDisplayState({
        snapshot: vector.snapshot,
        now: vector.now,
      });
      expect(actual).toEqual({
        base: vector.expect.base,
        rolledOver: vector.expect.rolled_over,
        aged: vector.expect.aged,
        stale: vector.expect.stale,
        statusSlot: vector.expect.status_slot,
        runwayTone: vector.expect.runway_tone,
        masked: vector.expect.masked,
        showPendingBadge: vector.expect.show_pending_badge,
      });
    });
  const tiers = JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../testdata/widgets/numeric_tier_vectors.json",
      ),
      "utf8",
    ),
  );
  for (const vector of tiers.cases)
    test(`tier ${vector.text}`, () =>
      expect(resolveAmountTier(vector.text)).toEqual({
        tier: vector.tier,
        androidSp: vector.android_sp,
        webPx: vector.web_px,
      }));
  test("masks currency without assuming CNY", () => {
    expect(maskCurrencyText("$12.00", "USD")).toBe("$••••");
    expect(maskCurrencyText("未设预算", "USD")).toBe("未设预算");
  });
});
