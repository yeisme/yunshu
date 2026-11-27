import { describe, expect, test } from "bun:test";
import { CATEGORY_ICON_CHOICES } from "./categories";
import { ICON_LIBRARY, ICONS } from "./icons";
import { assertIconSemanticRegistry, ICON_SEMANTICS, resolveIcon } from "./icon-semantics";

describe("icon semantics & lucide registry", () => {
  test("passes cross-surface static assertion vectors", () => {
    let threw = false;
    try {
      assertIconSemanticRegistry();
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
  });

  test("forbids banned sparkle icons across icon registry and semantic map", () => {
    expect("wand-sparkles" in ICON_LIBRARY).toBe(false);
    expect("sparkle" in ICON_LIBRARY).toBe(false);
    expect(Boolean(ICONS.action.classify)).toBe(true);
  });

  test("provides expanded semantic groups (goal, venture, liability, log) and 64+ category icons", () => {
    expect(Object.keys(ICONS.goal).length).toBe(12);
    expect(Object.keys(ICONS.venture).length).toBe(4);
    expect(Object.keys(ICONS.liability).length).toBe(6);
    expect(Object.keys(ICONS.log).length).toBe(7);

    expect(Object.keys(ICON_SEMANTICS.goals).length).toBe(12);
    expect(Object.keys(ICON_SEMANTICS.ventures).length).toBe(4);
    expect(Object.keys(ICON_SEMANTICS.liabilities).length).toBe(6);
    expect(Object.keys(ICON_SEMANTICS.logs).length).toBe(7);

    expect(CATEGORY_ICON_CHOICES.length >= 64).toBe(true);
    expect(resolveIcon("goal.emergency").tier).toBe("goal");
    expect(resolveIcon("venture.product").tier).toBe("venture");
    expect(resolveIcon("liability.mortgage").tier).toBe("liability");
    expect(resolveIcon("log.chain_ok").tier).toBe("log");
  });
});
