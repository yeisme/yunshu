import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AssetValuation } from "@/mygo";
import * as dialog from "@/components/ui/dialog";
import { WorkspaceProvider } from "@/lib/go";
import { ThemeProvider } from "@/lib/theme";
import { AssetFormDialog } from "./AssetFormDialog";
import { ASSET_QUICK_PRESETS, formatChineseMagnitudeHint } from "./asset-presets";
import { ASSET_CLASS_OPTIONS, ASSET_TYPE_OPTIONS } from "./balance-service";

// Bun's local test declarations only include describe, expect and test.
declare module "bun:test" {
  export function spyOn<T, K extends keyof T>(target: T, key: K): {
    mockImplementation(fn: T[K]): { mockRestore(): void };
  };
}

const asset: AssetValuation = {
  name: "工资卡", asset_id: "asset-bank", asset_class: "cash", liquidity: "T+0", market_value_minor: 100,
  cost_minor: null, valuation_source: "statement", valuation_at: null, stale_after_days: 7, stale_days: null,
  valuation_status: "fresh", goal_id: null, auto_inflow_minor: null,
};

function formHtml(existing?: AssetValuation) {
  // The real dialog portal requires a browser. Render just its content inline for SSR assertions.
  const portal = spyOn(dialog, "DialogContent").mockImplementation(({ children }) => <div>{children}</div>);
  const globals = globalThis as Record<string, unknown>;
  const windowBefore = globals.window;
  globals.window = { matchMedia: () => ({ matches: false }) };
  try {
    return renderToStaticMarkup(
      <ThemeProvider><WorkspaceProvider>
        <AssetFormDialog open dataset="real" mode={existing ? "edit" : "create"} asset={existing}
          onClose={() => {}} onSuccess={() => {}} />
      </WorkspaceProvider></ThemeProvider>,
    );
  } finally {
    portal.mockRestore();
    if (windowBefore === undefined) delete globals.window;
    else globals.window = windowBefore;
  }
}

describe("asset presets and magnitude hints", () => {
  test("six named presets match the existing class/type catalog, liquidity, reminder and example", () => {
    expect(ASSET_QUICK_PRESETS.map((p) => [p.label, p.asset_class, p.asset_type, p.liquidity, p.stale_after_days, p.placeholder])).toEqual([
      ["银行活期", "cash", "cash", "T+0", "7", "如 招行活期、工行工资卡"],
      ["微信/支付宝", "cash", "cash", "T+0", "7", "如 余额宝、微信零钱通"],
      ["券商/ETF", "equity", "security", "T+1", "7", "如 沪深300 ETF、纳指ETF"],
      ["定期存款", "cash", "cash", "定期/锁定", "30", "如 招行3年期大额存单"],
      ["公积金/养老", "locked", "other", "长期自用", "90", "如 住房公积金、个人养老金"],
      ["房产/车辆", "self_use", "property", "长期自用", "180", "如 自住房产、家庭车辆"],
    ]);
    expect(new Set(ASSET_QUICK_PRESETS.map((p) => p.id)).size).toBe(6);
    for (const preset of ASSET_QUICK_PRESETS) {
      expect(ASSET_CLASS_OPTIONS.some((o) => o.value === preset.asset_class)).toBe(true);
      expect(ASSET_TYPE_OPTIONS.some((o) => o.value === preset.asset_type)).toBe(true);
    }
  });

  test("uses exact thresholds and rounding, grouped digits and original currency", () => {
    for (const raw of ["9999", "9999.99", "", "0", "-150000", "1e8", "10.2.3", "12,50,00", "12500abc", "Infinity"]) {
      expect(formatChineseMagnitudeHint(raw)).toBe(null);
    }
    expect(formatChineseMagnitudeHint("10000")).toBe("≈ 1.00 万元");
    expect(formatChineseMagnitudeHint("125000")).toBe("≈ 12.50 万元");
    expect(formatChineseMagnitudeHint(" 125,000.00 ")).toBe("≈ 12.50 万元");
    expect(formatChineseMagnitudeHint("150000000")).toBe("≈ 1.50 亿元");
    expect(formatChineseMagnitudeHint("10049.99")).toBe("≈ 1.00 万元");
    expect(formatChineseMagnitudeHint("10050", "USD")).toBe("≈ 1.01 万美元");
    expect(formatChineseMagnitudeHint("90071992547409930000")).toBe("≈ 900719925474.10 亿元");
  });
});

describe("asset form disclosure", () => {
  test("create shows six pills, a left-aligned value and only core fields", () => {
    const html = formHtml();
    for (const preset of ASSET_QUICK_PRESETS) expect(html.includes(`data-testid="asset-preset-${preset.id}"`)).toBe(true);
    const value = html.match(/<input\b[^>]*data-testid="asset-form-market-value"[^>]*>/)?.[0];
    expect(value?.includes("text-left")).toBe(true);
    expect(/<button[^>]*aria-expanded="false"[^>]*data-testid="asset-form-advanced-toggle"/.test(html)).toBe(true);
    for (const id of ["name", "class", "type", "currency", "liquidity"]) expect(html.includes(`data-testid="asset-form-${id}"`)).toBe(true);
    expect(html.includes('data-testid="asset-form-cost"')).toBe(false);
  });

  test("editing an asset with any advanced detail expands the group, including zero original cost", () => {
    expect(formHtml(asset).includes('data-testid="asset-form-cost"')).toBe(false);
    for (const detail of [{ cost_minor: 0 }, { original_cost_minor: 0 }, { account_id: "account" }, { goal_id: "goal" }, { note: "备注" }]) {
      const html = formHtml({ ...asset, ...detail });
      expect(/<button[^>]*aria-expanded="true"[^>]*data-testid="asset-form-advanced-toggle"/.test(html)).toBe(true);
      expect(/<input[^>]*(?:text-left[^>]*data-testid="asset-form-cost"|data-testid="asset-form-cost"[^>]*text-left)/.test(html)).toBe(true);
      expect(html.includes('data-testid="asset-preset-bank"')).toBe(false);
    }
  });
});
