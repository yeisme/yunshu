import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { validateIconURL } from "@/lib/appearance-service";
import { EntityAvatar } from "./EntityAvatar";
import { EntityIconPicker } from "./EntityIconPicker";
import { BankCardPreview } from "./account/BankCardPreview";
import { filterInstitutionGroups, InstitutionCombobox } from "./account/InstitutionCombobox";

function renderWithTheme(node: ReactElement): string {
  const g = globalThis as Record<string, unknown>;
  const hadWindow = "window" in g;
  const hadDocument = "document" in g;
  const prevWindow = g.window;
  const prevDocument = g.document;

  g.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  g.document = {
    documentElement: { dataset: {}, classList: { toggle() {}, add() {}, remove() {} } },
  };
  try {
    return renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadDocument) g.document = prevDocument;
    else delete g.document;
  }
}

describe("EntityIconPicker & EntityAvatar", () => {
  test("renders all 5 icon modes (auto, preset, url, attachment, none)", () => {
    const htmlAuto = renderWithTheme(
      <EntityIconPicker
        entityType="account"
        value={{ icon_mode: "auto", icon_value: "", card_style: "auto" }}
        previewName="招商银行储蓄卡"
        onChange={() => {}}
      />,
    );
    expect(htmlAuto.includes("entity-icon-mode-auto")).toBe(true);
    expect(htmlAuto.includes("entity-icon-mode-preset")).toBe(true);
    expect(htmlAuto.includes("entity-icon-mode-url")).toBe(true);
    expect(htmlAuto.includes("entity-icon-mode-attachment")).toBe(true);
    expect(htmlAuto.includes("entity-icon-mode-none")).toBe(true);
    expect(htmlAuto.includes("entity-icon-panel-auto")).toBe(true);

    const htmlPreset = renderWithTheme(
      <EntityIconPicker
        entityType="account"
        preferredCategory="finance"
        value={{ icon_mode: "preset", icon_value: "brand:cmb", card_style: "auto" }}
        onChange={() => {}}
      />,
    );
    expect(htmlPreset.includes("entity-icon-panel-preset")).toBe(true);
    expect(htmlPreset.includes("entity-icon-preset-brand-cmb")).toBe(true);

    const htmlAttachment = renderWithTheme(
      <EntityIconPicker
        entityType="asset"
        value={{ icon_mode: "attachment", icon_value: "", card_style: "auto" }}
        onChange={() => {}}
      />,
    );
    expect(htmlAttachment.includes("entity-icon-panel-attachment")).toBe(true);

    const htmlNone = renderWithTheme(
      <EntityIconPicker
        entityType="goal"
        value={{ icon_mode: "none", icon_value: "", card_style: "auto" }}
        onChange={() => {}}
      />,
    );
    expect(htmlNone.includes("entity-icon-panel-none")).toBe(true);
  });

  test("rejects javascript:, data:, and http: URLs while accepting https:", () => {
    expect(validateIconURL("javascript:alert(1)").ok).toBe(false);
    expect(validateIconURL("JAVASCRIPT:void(0)").ok).toBe(false);
    expect(validateIconURL("data:image/png;base64,AAAA").ok).toBe(false);
    expect(validateIconURL("http://example.com/icon.png").ok).toBe(false);
    expect(validateIconURL("not a url").ok).toBe(false);

    const valid = validateIconURL("https://example.com/bank-logo.png");
    expect(valid.ok).toBe(true);

    const htmlInvalidUrl = renderWithTheme(
      <EntityIconPicker
        entityType="subscription"
        value={{ icon_mode: "url", icon_value: "javascript:alert(1)", card_style: "auto" }}
        onChange={() => {}}
      />,
    );
    expect(htmlInvalidUrl.includes("entity-icon-url-error")).toBe(true);
  });

  test("EntityAvatar renders null for none mode, img for https url, and svg glyph for preset/auto", () => {
    const noneHtml = renderWithTheme(
      <EntityAvatar
        appearance={{ icon_mode: "none", icon_value: "", card_style: "auto" }}
        fallbackQuery="招商银行"
      />,
    );
    expect(noneHtml).toBe("");

    const urlHtml = renderWithTheme(
      <EntityAvatar
        appearance={{ icon_mode: "url", icon_value: "https://example.com/icon.png", card_style: "auto" }}
        fallbackQuery="测试图标"
      />,
    );
    expect(urlHtml.includes("<img")).toBe(true);
    expect(urlHtml.includes("https://example.com/icon.png")).toBe(true);

    const presetBrandHtml = renderWithTheme(
      <EntityAvatar
        appearance={{ icon_mode: "preset", icon_value: "brand:cmb", card_style: "auto" }}
        fallbackQuery="自定义名称"
      />,
    );
    expect(presetBrandHtml.includes('data-brand-tier="glyph"')).toBe(true);

    const presetSceneHtml = renderWithTheme(
      <EntityAvatar
        appearance={{ icon_mode: "preset", icon_value: "lucide:wallet", card_style: "auto" }}
        fallbackQuery="现金"
      />,
    );
    expect(presetSceneHtml.includes("<svg")).toBe(true);
  });
});

describe("InstitutionCombobox & BankCardPreview", () => {
  test("filters institutions by Chinese alias (招行), English code (cmb), and full name (招商)", () => {
    const byAlias = filterInstitutionGroups("招行");
    expect(byAlias.some((g) => g.items.some((i) => i.brandKey === "cmb"))).toBe(true);

    const byCode = filterInstitutionGroups("cmb");
    expect(byCode.some((g) => g.items.some((i) => i.brandKey === "cmb"))).toBe(true);

    const byPrefix = filterInstitutionGroups("招商");
    expect(byPrefix.some((g) => g.items.some((i) => i.brandKey === "cmb"))).toBe(true);

    const comboHtml = renderWithTheme(
      <InstitutionCombobox value="招商银行" onChange={() => {}} />,
    );
    expect(comboHtml.includes("招商银行")).toBe(true);
    expect(comboHtml.includes('data-brand-tier="glyph"')).toBe(true);
  });

  test("BankCardPreview renders bank emblem, masked last4, currency, dual card network, and style switcher", () => {
    const html = renderWithTheme(
      <BankCardPreview
        name="招商银行经典白"
        institution="招商银行"
        accountType="card"
        currency="CNY"
        last4="6218"
        cardNetwork="unionpay_visa"
        appearance={{ icon_mode: "auto", icon_value: "", card_style: "obsidian" }}
        onCardStyleChange={() => {}}
      />,
    );
    expect(html.includes("bank-card-preview")).toBe(true);
    expect(html.includes("招商银行经典白")).toBe(true);
    expect(html.includes("6218")).toBe(true);
    expect(html.includes("CNY")).toBe(true);
    expect(html.includes("银联")).toBe(true);
    expect(html.includes("Visa")).toBe(true);
    expect(html.includes("card-style-option-obsidian")).toBe(true);
    expect(html.includes("card-style-option-emerald")).toBe(true);
  });
});
