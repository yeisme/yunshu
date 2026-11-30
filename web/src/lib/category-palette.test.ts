import { describe, expect, test } from "bun:test";
import { resolveCategoryColorIndex, resolveCategoryTokens } from "./category-palette";

describe("category-palette", () => {
  test("maps built-in categories and icons to distinct semantic tone indices", () => {
    expect(resolveCategoryColorIndex("cat_housing", "housing")).toBe(0);
    expect(resolveCategoryColorIndex("cat_food", "food")).toBe(1);
    expect(resolveCategoryColorIndex("cat_shopping", "shopping")).toBe(2);
    expect(resolveCategoryColorIndex("cat_subscription", "subscription")).toBe(3);
    expect(resolveCategoryColorIndex("cat_health", "health")).toBe(4);
    expect(resolveCategoryColorIndex("cat_transport", "transport")).toBe(5);
    expect(resolveCategoryColorIndex("cat_education", "education")).toBe(6);
    expect(resolveCategoryColorIndex("cat_travel", "travel")).toBe(7);
  });

  test("resolves custom categories deterministically and handles uncategorized with warning tokens", () => {
    const a = resolveCategoryTokens("cat_custom_pet", "pet");
    const b = resolveCategoryTokens("cat_custom_pet", "pet");
    expect(a).toEqual(b);
    expect(a.index).toBe(2);
    expect(a.color).toBe("var(--cat-3)");
    expect(a.bg).toBe("var(--cat-3-bg)");

    const uncat = resolveCategoryTokens("uncategorized", null);
    expect(uncat.isUncategorized).toBe(true);
    expect(uncat.color).toBe("var(--state-warning)");
    expect(uncat.bg).toBe("var(--state-warning-bg)");
  });
});
