import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AssetValuation } from "@/mygo";
import * as dialog from "@/components/ui/dialog";
import { WorkspaceProvider } from "@/lib/go";
import { PrivacyProvider, PRIVACY_MASK_TEXT } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import {
  AssetFormDialog,
  assetInputAmounts,
  buildAssetUpdateRequest,
  evaluateAssetValuationState,
  formatQuickCostSummaryValue,
  shouldUpdateAssetValuation,
} from "./AssetFormDialog";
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

function formHtml(
  existing?: AssetValuation,
  initialFocus?: "name" | "cost",
  masked = false,
  initialAdvancedOpen?: boolean,
) {
  // The real dialog portal requires a browser. Render just its content inline for SSR assertions.
  const portal = spyOn(dialog, "DialogContent").mockImplementation(({ children }) => <div>{children}</div>);
  const globals = globalThis as Record<string, unknown>;
  const windowBefore = globals.window;
  globals.window = {
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: (key: string) => (key === "yunshu:privacy-mask" && masked ? "1" : null) },
  };
  try {
    return renderToStaticMarkup(
      <ThemeProvider><PrivacyProvider><WorkspaceProvider>
        <AssetFormDialog
          open
          dataset="real"
          initialFocus={initialFocus}
          initialAdvancedOpen={initialAdvancedOpen}
          mode={existing ? "edit" : "create"}
          asset={existing}
          onClose={() => {}}
          onSuccess={() => {}}
        />
      </WorkspaceProvider></PrivacyProvider></ThemeProvider>,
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

  test("从持仓补成本时直达精简表单：顶部显示持仓摘要与必填成本，基础字段折叠且隐藏软归档与审计链", () => {
    const html = formHtml(asset, "cost");
    expect(html.includes("录入成本 · 工资卡")).toBe(true);
    expect(html.includes("按持仓原币填写投入成本")).toBe(true);
    expect(html.includes('data-testid="asset-cost-summary"')).toBe(true);
    expect(html.includes("原币 CNY")).toBe(true);
    expect(html.includes("¥1.00")).toBe(true);
    expect(/<button[^>]*aria-expanded="false"[^>]*data-testid="asset-form-advanced-toggle"/.test(html)).toBe(true);
    const cost = html.match(/<input[^>]*data-testid="asset-form-cost"[^>]*>/)?.[0];
    expect(cost?.includes('aria-required="true"')).toBe(true);
    expect(cost?.includes("请输入投入成本")).toBe(true);
    expect(html.includes('data-testid="asset-form-name"')).toBe(false);
    expect(html.includes('data-testid="asset-form-archive-btn"')).toBe(false);
    expect(html.includes("审计轨迹")).toBe(false);

    const ordinary = formHtml(asset, "name");
    expect(ordinary.includes("编辑资产 · 工资卡")).toBe(true);
    expect(ordinary.includes('data-testid="asset-form-name"')).toBe(true);
    expect(ordinary.includes('data-testid="asset-form-archive-btn"')).toBe(true);
    expect(ordinary.includes('data-testid="asset-form-cost"')).toBe(false);
    expect(formHtml(undefined, "cost").includes('data-testid="asset-form-cost"')).toBe(false);
  });

  test("补成本收起与展开态严守全局隐私遮罩（本币/外币/未估值全量断言可见文本、表单值、可访问名称与 aria-describedby）", () => {
    const cnyAsset: AssetValuation = { ...asset, name: "沪深300", currency: "CNY", market_value_minor: 1234567 };
    const usdAsset: AssetValuation = { ...asset, name: "纳指ETF", currency: "USD", market_value_minor: 6400000, original_value_minor: 890123 };
    const unavailableAsset: AssetValuation = { ...asset, name: "待估基金", currency: "CNY", market_value_minor: 0, valuation_status: "unavailable" };

    expect(formatQuickCostSummaryValue(cnyAsset, false)).toBe("¥12,345.67");
    expect(formatQuickCostSummaryValue(cnyAsset, true)).toBe(PRIVACY_MASK_TEXT);
    expect(formatQuickCostSummaryValue(usdAsset, false)).toBe("USD 8,901.23");
    expect(formatQuickCostSummaryValue(usdAsset, true)).toBe(PRIVACY_MASK_TEXT);
    expect(formatQuickCostSummaryValue(unavailableAsset, false)).toBe("待估值");
    expect(formatQuickCostSummaryValue(unavailableAsset, true)).toBe("待估值");

    // 1. 遮罩关闭 + 展开：本币/外币有回填值与量级提示，未估值回填空串绝不填 0.00
    const cnyOpenUnmasked = formHtml(cnyAsset, "cost", false, true);
    expect(cnyOpenUnmasked.includes('value="12345.67"')).toBe(true);
    expect(cnyOpenUnmasked.includes("≈ 1.23 万元")).toBe(true);
    const usdOpenUnmasked = formHtml(usdAsset, "cost", false, true);
    expect(usdOpenUnmasked.includes('value="8901.23"')).toBe(true);
    const unavailOpenUnmasked = formHtml(unavailableAsset, "cost", false, true);
    expect(unavailOpenUnmasked.includes("0.00")).toBe(false);
    expect(unavailOpenUnmasked.includes('data-testid="asset-amount-magnitude-hint"')).toBe(false);

    // 2. 遮罩开启 + 收起与展开：本币/外币绝不挂载带原值的估值输入框与量级提示，提供「显示并编辑估值」
    for (const [item, forbidden] of [
      [cnyAsset, ["12,345.67", "12345.67", "1.23 万元", "asset-amount-magnitude-hint"]],
      [usdAsset, ["8,901.23", "8901.23", "asset-amount-magnitude-hint"]],
    ] as const) {
      const collapsed = formHtml(item, "cost", true, false);
      expect(collapsed.includes(PRIVACY_MASK_TEXT)).toBe(true);
      for (const token of forbidden) expect(collapsed.includes(token)).toBe(false);

      const expanded = formHtml(item, "cost", true, true);
      expect(expanded.includes('data-testid="asset-form-market-value"')).toBe(false);
      expect(expanded.includes('data-testid="asset-form-market-value-masked"')).toBe(true);
      expect(expanded.includes('data-testid="asset-form-reveal-valuation-btn"')).toBe(true);
      expect(expanded.includes("显示并编辑估值")).toBe(true);
      expect(expanded.includes('aria-label="当前估值已隐藏"')).toBe(true);
      expect(expanded.includes("aria-describedby")).toBe(false);
      for (const token of forbidden) expect(expanded.includes(token)).toBe(false);
    }

    // 3. 遮罩开启 + 未估值：收起与展开均显示「待估值」，绝不泄露 0.00 或量级提示
    for (const expandedFlag of [false, true]) {
      const unavailMasked = formHtml(unavailableAsset, "cost", true, expandedFlag);
      expect(unavailMasked.includes('data-testid="asset-cost-summary-value">待估值<')).toBe(true);
      expect(unavailMasked.includes('data-testid="asset-form-market-value-masked"')).toBe(false);
      expect(unavailMasked.includes("0.00")).toBe(false);
      expect(unavailMasked.includes('data-testid="asset-amount-magnitude-hint"')).toBe(false);
    }
  });

  test("未估值持仓区分缺值/真实零/主动输入：仅补成本省略估值，换币不带 0，主动输 0 或非零写入对应载荷", () => {
    const unavailableAsset: AssetValuation = { ...asset, name: "待估基金", currency: "CNY", market_value_minor: 0, valuation_status: "unavailable" };
    const realZeroAsset: AssetValuation = { ...asset, name: "已清仓基金", currency: "CNY", market_value_minor: 0, valuation_status: "fresh" };

    expect(assetInputAmounts(unavailableAsset).marketValueMinor).toBe(null);
    expect(assetInputAmounts(realZeroAsset).marketValueMinor).toBe(0);

    // 1. 未估值仅补成本（未改币种、估值留空）：保留待估值、省略 market_value_minor
    const keepUnavail = evaluateAssetValuationState({
      focusCost: true, asset: unavailableAsset, currency: "CNY", marketValueStr: "", masked: false,
    });
    expect(keepUnavail.kind).toBe("keep_unavailable");
    expect(keepUnavail.canSubmit).toBe(true);
    expect(keepUnavail.willUpdateValuation).toBe(false);
    expect(keepUnavail.summaryValue).toBe("待估值");
    expect(keepUnavail.submitLabel).toBe("保存成本");
    const keepReq = buildAssetUpdateRequest({
      asset: unavailableAsset, idempotencyKey: "k1", name: "待估基金", assetClass: "equity", assetType: "security",
      liquidity: "T+1", currency: "CNY", valuationSource: "statement", note: "",
      updateValue: keepUnavail.willUpdateValuation, marketValueMinor: keepUnavail.marketValueMinor,
      costMinor: 100000, staleAfterDays: 7, accountId: "", goalId: "", clearFields: [],
    });
    expect("market_value_minor" in keepReq).toBe(false);
    expect(keepReq.cost_minor).toBe(100000);

    // 2. 未估值仅切币种 CNY -> USD 且留空：阻断提交、要求填写美元估值、绝不产出 USD 0.00 或 market_value_minor=0
    const switchEmpty = evaluateAssetValuationState({
      focusCost: true, asset: unavailableAsset, currency: "USD", marketValueStr: "", masked: false,
    });
    expect(switchEmpty.kind).toBe("missing_required");
    expect(switchEmpty.canSubmit).toBe(false);
    expect(switchEmpty.summaryValue).toBe("待填写美元估值");
    expect(switchEmpty.inlineError).toBe("切换为美元后请填写当前估值");

    // 3. 切回原币种 USD -> CNY 且留空：撤销回到 keep_unavailable
    const revertEmpty = evaluateAssetValuationState({
      focusCost: true, asset: unavailableAsset, currency: "CNY", marketValueStr: "", masked: false,
    });
    expect(revertEmpty.kind).toBe("keep_unavailable");
    expect(revertEmpty.canSubmit).toBe(true);

    // 4. 换币并主动输入 0：允许写入 market_value_minor = 0
    const explicitZero = evaluateAssetValuationState({
      focusCost: true, asset: unavailableAsset, currency: "USD", marketValueStr: "0", masked: false,
    });
    expect(explicitZero.kind).toBe("updated");
    expect(explicitZero.canSubmit).toBe(true);
    expect(explicitZero.marketValueMinor).toBe(0);
    expect(explicitZero.summaryValue).toBe("USD 0.00");
    const zeroReq = buildAssetUpdateRequest({
      asset: unavailableAsset, idempotencyKey: "k2", name: "待估基金", assetClass: "equity", assetType: "security",
      liquidity: "T+1", currency: "USD", valuationSource: "statement", note: "",
      updateValue: explicitZero.willUpdateValuation, marketValueMinor: explicitZero.marketValueMinor,
      costMinor: 100000, staleAfterDays: 7, accountId: "", goalId: "", clearFields: [],
    });
    expect(zeroReq.market_value_minor).toBe(0);

    // 5. 换币并主动输入非零金额：同时遵守隐私遮罩与写入新估值
    const explicitVal = evaluateAssetValuationState({
      focusCost: true, asset: unavailableAsset, currency: "USD", marketValueStr: "5000", masked: true,
    });
    expect(explicitVal.kind).toBe("updated");
    expect(explicitVal.canSubmit).toBe(true);
    expect(explicitVal.marketValueMinor).toBe(500000);
    expect(explicitVal.summaryValue).toBe(PRIVACY_MASK_TEXT);
    const valReq = buildAssetUpdateRequest({
      asset: unavailableAsset, idempotencyKey: "k3", name: "待估基金", assetClass: "equity", assetType: "security",
      liquidity: "T+1", currency: "USD", valuationSource: "statement", note: "",
      updateValue: explicitVal.willUpdateValuation, marketValueMinor: explicitVal.marketValueMinor,
      costMinor: 100000, staleAfterDays: 7, accountId: "", goalId: "", clearFields: [],
    });
    expect(valReq.market_value_minor).toBe(500000);
  });

  test("换币后清空估值进入独立无效状态：绝不把旧币种市值与新币种并列，输入有效后恢复同步", () => {
    const cnyAsset: AssetValuation = { ...asset, currency: "CNY", market_value_minor: 1234567 };
    const usdAsset: AssetValuation = { ...asset, currency: "USD", market_value_minor: 6400000, original_value_minor: 890123 };

    // CNY -> USD 并清空估值：绝不回退显示 ¥12,345.67
    const cnyToUsdEmpty = evaluateAssetValuationState({
      focusCost: true, asset: cnyAsset, currency: "USD", marketValueStr: "", masked: false,
    });
    expect(cnyToUsdEmpty.canSubmit).toBe(false);
    expect(cnyToUsdEmpty.summaryValue).toBe("待填写美元估值");
    expect(cnyToUsdEmpty.summaryValue.includes("¥")).toBe(false);
    expect(cnyToUsdEmpty.inlineError).toBe("切换为美元后请填写当前估值");

    // USD -> CNY 并清空估值：显示待填写人民币估值
    const usdToCnyEmpty = evaluateAssetValuationState({
      focusCost: true, asset: usdAsset, currency: "CNY", marketValueStr: "", masked: false,
    });
    expect(usdToCnyEmpty.canSubmit).toBe(false);
    expect(usdToCnyEmpty.summaryValue).toBe("待填写人民币估值");
    expect(usdToCnyEmpty.summaryValue.includes("USD")).toBe(false);

    // 改回原币与原市值：恢复保留估值不变
    expect(shouldUpdateAssetValuation({ focusCost: true, asset: cnyAsset, currency: "CNY", marketValueMinor: 1234567 })).toBe(false);
    expect(shouldUpdateAssetValuation({ focusCost: true, asset: cnyAsset, currency: "USD", marketValueMinor: 1234567 })).toBe(true);
    expect(shouldUpdateAssetValuation({ focusCost: false, asset: cnyAsset, currency: "CNY", marketValueMinor: 1234567 })).toBe(true);

    const html = formHtml(cnyAsset, "cost", false);
    expect(html.includes("保存时保留当前估值不变")).toBe(true);
    expect(html.includes(">保存成本<")).toBe(true);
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
