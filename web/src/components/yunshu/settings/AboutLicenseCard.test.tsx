import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AboutLicenseCard,
  BUNDLED_FONT_LICENSES,
  YUNSHU_COMMERCIAL_VERSION,
} from "./AboutLicenseCard";

describe("AboutLicenseCard", () => {
  test("renders Yunshu v1.0.0 identity, platform badge, sovereignty highlights, backup trigger, and license button", () => {
    expect(YUNSHU_COMMERCIAL_VERSION).toBe("1.0.0");
    const html = renderToStaticMarkup(
      <AboutLicenseCard onExportBackup={() => {}} />,
    );
    expect(html.includes('data-testid="about-license-card"')).toBe(true);
    expect(html.includes("关于云枢 Yunshu")).toBe(true);
    expect(html.includes("v1.0.0")).toBe(true);
    expect(html.includes(`v${YUNSHU_COMMERCIAL_VERSION}`)).toBe(true);
    expect(html.includes('data-testid="about-platform-badge"')).toBe(true);
    expect(html.includes("macOS · Linux · Windows 本地桌面版")).toBe(true);
    expect(html.includes("本机 SQLite 账本")).toBe(true);
    expect(html.includes("整数金额")).toBe(true);
    expect(html.includes("5 套离线字体")).toBe(true);
    expect(html.includes('data-testid="about-export-backup-btn"')).toBe(true);
    expect(html.includes('data-testid="about-open-licenses-btn"')).toBe(true);
    expect(html.includes("<h1")).toBe(false);
    expect(html.includes('data-slot="card"')).toBe(false);
  });

  test("lists all 5 offline SIL OFL 1.1 bundled font families with zero CDN promise", () => {
    expect(BUNDLED_FONT_LICENSES.length).toBe(5);
    for (const font of BUNDLED_FONT_LICENSES) {
      expect(font.license).toBe("SIL OFL 1.1");
    }

    const html = renderToStaticMarkup(<AboutLicenseCard defaultExpandLicenses />);
    expect(html.includes('data-testid="about-license-inventory"')).toBe(true);
    for (const name of ["Inter", "JetBrains Mono", "Noto Sans SC", "LXGW WenKai", "Noto Serif SC"]) {
      expect(html.includes(name)).toBe(true);
    }
    expect(html.includes("思源黑体")).toBe(true);
    expect(html.includes("霞鹜文楷")).toBe(true);
    expect(html.includes("思源宋体")).toBe(true);
    expect(html.includes("SIL Open Font License 1.1")).toBe(true);
  });

  test("omits backup button when onExportBackup is not provided and obeys strict static contracts", () => {
    const html = renderToStaticMarkup(<AboutLicenseCard />);
    expect(html.includes('data-testid="about-export-backup-btn"')).toBe(false);

    const src = readFileSync(fileURLToPath(new URL("./AboutLicenseCard.tsx", import.meta.url)), "utf8");
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes("outline-" + "none") && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});
