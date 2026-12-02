import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FX, SyncHub } from "@/mygo";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import {
  formatDefaultFxRateDecimal,
  parseDefaultFxRateDecimal,
} from "./FxSnapshotsSection";
import { SyncHubHostCard } from "./SyncSection";

async function expectRejectsWith(fn: () => Promise<unknown>, substr: string): Promise<void> {
  let caught: unknown = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  const msg = caught instanceof Error ? caught.message : String(caught ?? "");
  expect(msg.includes(substr)).toBe(true);
}

describe("Default FX rate decimal-to-rational conversion", () => {
  test("converts valid decimals to exact integer rate_num / rate_den without float drift", () => {
    expect(parseDefaultFxRateDecimal("7.25")).toEqual({
      ok: true,
      rate_num: 725,
      rate_den: 100,
    });
    expect(parseDefaultFxRateDecimal("0.048")).toEqual({
      ok: true,
      rate_num: 48,
      rate_den: 1000,
    });
    expect(parseDefaultFxRateDecimal("150")).toEqual({
      ok: true,
      rate_num: 150,
      rate_den: 1,
    });
    expect(parseDefaultFxRateDecimal("  0.9200  ")).toEqual({
      ok: true,
      rate_num: 92,
      rate_den: 100,
    });
  });

  test("rejects zero, negative, non-numeric, empty, and scientific notation inputs", () => {
    for (const bad of ["0", "0.00", "-1", "-7.25", "abc", "", "   ", "1e-2"]) {
      const res = parseDefaultFxRateDecimal(bad);
      expect(res.ok).toBe(false);
    }
  });

  test("formats rational rates back to exact decimal strings", () => {
    expect(formatDefaultFxRateDecimal(725, 100)).toBe("7.25");
    expect(formatDefaultFxRateDecimal(48, 1000)).toBe("0.048");
    expect(formatDefaultFxRateDecimal(720, 100)).toBe("7.2");
  });
});

describe("mygo-preview FX default rates & SyncHub round-trip", () => {
  test("seeds exact 8 default FX rates and supports upsert + enable toggle", async () => {
    (globalThis as { location?: { search: string } }).location = { search: "" };
    await installPreviewRuntime();

    const initial = await FX.listDefaultRates();
    expect(initial.map((r) => r.base_currency)).toEqual([
      "USD",
      "HKD",
      "EUR",
      "GBP",
      "JPY",
      "SGD",
      "AUD",
      "CAD",
    ]);
    const byCode = new Map(initial.map((r) => [r.base_currency, r]));
    expect(formatDefaultFxRateDecimal(byCode.get("USD")!.rate_num, byCode.get("USD")!.rate_den)).toBe("7.2");
    expect(formatDefaultFxRateDecimal(byCode.get("HKD")!.rate_num, byCode.get("HKD")!.rate_den)).toBe("0.92");
    expect(formatDefaultFxRateDecimal(byCode.get("EUR")!.rate_num, byCode.get("EUR")!.rate_den)).toBe("7.8");
    expect(formatDefaultFxRateDecimal(byCode.get("GBP")!.rate_num, byCode.get("GBP")!.rate_den)).toBe("9.1");
    expect(formatDefaultFxRateDecimal(byCode.get("JPY")!.rate_num, byCode.get("JPY")!.rate_den)).toBe("0.048");
    expect(formatDefaultFxRateDecimal(byCode.get("SGD")!.rate_num, byCode.get("SGD")!.rate_den)).toBe("5.35");
    expect(formatDefaultFxRateDecimal(byCode.get("AUD")!.rate_num, byCode.get("AUD")!.rate_den)).toBe("4.7");
    expect(formatDefaultFxRateDecimal(byCode.get("CAD")!.rate_num, byCode.get("CAD")!.rate_den)).toBe("5.2");

    // Update existing USD rate
    const updatedUsd = await FX.upsertDefaultRate({
      base_currency: "USD",
      rate_num: 725,
      rate_den: 100,
    });
    expect(updatedUsd.rate_num).toBe(725);
    expect(updatedUsd.rate_den).toBe(100);
    expect(updatedUsd.enabled).toBe(true);

    // Toggle USD disabled then enabled
    const disabledUsd = await FX.setDefaultRateEnabled("USD", false);
    expect(disabledUsd.enabled).toBe(false);
    const afterDisable = await FX.listDefaultRates();
    expect(afterDisable.find((r) => r.base_currency === "USD")?.enabled).toBe(false);

    const reenabledUsd = await FX.setDefaultRateEnabled("USD", true);
    expect(reenabledUsd.enabled).toBe(true);

    // Add new currency CHF
    const addedChf = await FX.upsertDefaultRate({
      base_currency: "CHF",
      rate_num: 815,
      rate_den: 100,
      enabled: true,
    });
    expect(addedChf.base_currency).toBe("CHF");
    const afterAdd = await FX.listDefaultRates();
    expect(afterAdd.some((r) => r.base_currency === "CHF")).toBe(true);

    // Negative validation
    await expectRejectsWith(
      () => FX.upsertDefaultRate({ base_currency: "CNY", rate_num: 1, rate_den: 1 }),
      "YUNSHU_INVALID_ARGUMENT",
    );
    await expectRejectsWith(
      () => FX.setDefaultRateEnabled("ZZZ", true),
      "YUNSHU_NOT_FOUND",
    );
  });

  test("supports SyncHub.Status, Start, SetAutoStart, and Stop round-trip", async () => {
    (globalThis as { location?: { search: string } }).location = { search: "" };
    await installPreviewRuntime();

    const initial = await SyncHub.status();
    expect(initial.running).toBe(false);
    expect(initial.listen_addr).toBe("0.0.0.0:8787");
    expect(initial.reachable_urls).toEqual([]);

    const started = await SyncHub.start("0.0.0.0:8787");
    expect(started.running).toBe(true);
    expect(started.reachable_urls.includes("http://127.0.0.1:8787")).toBe(true);
    expect(started.device_count >= 1).toBe(true);

    const autoEnabled = await SyncHub.setAutoStart(true, "0.0.0.0:8787");
    expect(autoEnabled.auto_start).toBe(true);
    expect(autoEnabled.running).toBe(true);

    const stopped = await SyncHub.stop();
    expect(stopped.running).toBe(false);
    expect(stopped.reachable_urls).toEqual([]);
    expect(stopped.auto_start).toBe(true);
  });
});

describe("UI structure & design contract hygiene", () => {
  test("SyncHubHostCard renders expected title, controls, and 3-step guide", () => {
    const html = renderToStaticMarkup(
      <SyncHubHostCard onConnectLocal={() => undefined} />,
    );
    expect(html.includes("synchub-host-card")).toBe(true);
    expect(html.includes("本机共享同步主机（多电脑共享）")).toBe(true);
    expect(html.includes("随应用自动启动")).toBe(true);
    expect(html.includes("其他电脑如何连接")).toBe(true);
  });

  test("FxSnapshotsSection.tsx and SyncSection.tsx have zero hardcoded hex, raw dialog widths, or spinner icons", async () => {
    const bunGlobal = (
      globalThis as unknown as {
        Bun?: { file: (path: URL) => { text: () => Promise<string> } };
      }
    ).Bun;
    expect(Boolean(bunGlobal)).toBe(true);
    for (const rel of ["./FxSnapshotsSection.tsx", "./SyncSection.tsx"]) {
      const src = await bunGlobal!.file(new URL(rel, import.meta.url)).text();
      expect(/#[0-9a-fA-F]{3,8}\b/.test(src)).toBe(false);
      expect(src.includes("sm:max-w-")).toBe(false);
      expect(src.includes("animate-" + "spin")).toBe(false);
      expect(src.includes("Loader" + "2")).toBe(false);
    }
  });
});
