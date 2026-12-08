import { describe, expect, test } from "bun:test";
import { FX } from "@/mygo";
import { createHttpRpcRuntime } from "@/lib/go-rpc";
import {
  formatDefaultFxRateDecimal,
  parseDefaultFxRateDecimal,
} from "./FxSnapshotsSection";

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

describe("HTTP RPC FX default rates dispatch and error propagation", () => {
  test("routes list, upsert, enable toggle, and structured Go errors cleanly", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevMygo = g.mygo;
    const seen: Array<{ url: string; args: unknown[] }> = [];

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const args = JSON.parse(String(init?.body ?? "[]")) as unknown[];
      seen.push({ url, args });
      if (url.endsWith("/FX/ListDefaultRates")) {
        return new Response(
          JSON.stringify({
            result: [{ base_currency: "USD", quote_currency: "CNY", rate_num: 720, rate_den: 100, enabled: true }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/FX/UpsertDefaultRate")) {
        const req = args[0] as { base_currency: string; rate_num: number; rate_den: number };
        if (req.base_currency === "CNY") {
          return new Response(JSON.stringify({ code: "YUNSHU_INVALID_ARGUMENT", error: "invalid base currency" }), {
            status: 400,
          });
        }
        return new Response(
          JSON.stringify({
            result: { base_currency: req.base_currency, quote_currency: "CNY", rate_num: req.rate_num, rate_den: req.rate_den, enabled: true },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/FX/SetDefaultRateEnabled")) {
        const code = String(args[0]);
        if (code === "ZZZ") {
          return new Response(JSON.stringify({ code: "YUNSHU_NOT_FOUND", error: "currency not found" }), { status: 404 });
        }
        return new Response(
          JSON.stringify({ result: { base_currency: code, quote_currency: "CNY", rate_num: 725, rate_den: 100, enabled: Boolean(args[1]) } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
    }) as typeof fetch;

    try {
      g.mygo = createHttpRpcRuntime({ fetchImpl });

      const initial = await FX.listDefaultRates();
      expect(initial[0]?.base_currency).toBe("USD");
      expect(formatDefaultFxRateDecimal(initial[0]!.rate_num, initial[0]!.rate_den)).toBe("7.2");

      const updatedUsd = await FX.upsertDefaultRate({ base_currency: "USD", rate_num: 725, rate_den: 100 });
      expect(updatedUsd.rate_num).toBe(725);

      const disabledUsd = await FX.setDefaultRateEnabled("USD", false);
      expect(disabledUsd.enabled).toBe(false);

      await expectRejectsWith(
        () => FX.upsertDefaultRate({ base_currency: "CNY", rate_num: 1, rate_den: 1 }),
        "YUNSHU_INVALID_ARGUMENT",
      );
      await expectRejectsWith(() => FX.setDefaultRateEnabled("ZZZ", true), "YUNSHU_NOT_FOUND");
      expect(seen.map((s) => s.url)).toEqual([
        "/api/rpc/FX/ListDefaultRates",
        "/api/rpc/FX/UpsertDefaultRate",
        "/api/rpc/FX/SetDefaultRateEnabled",
        "/api/rpc/FX/UpsertDefaultRate",
        "/api/rpc/FX/SetDefaultRateEnabled",
      ]);
    } finally {
      if (prevMygo === undefined) delete g.mygo;
      else g.mygo = prevMygo;
    }
  });
});

describe("UI structure & design contract hygiene", () => {
  test("FxSnapshotsSection.tsx has zero hardcoded hex, raw dialog widths, or spinner icons", async () => {
    const bunGlobal = (
      globalThis as unknown as {
        Bun?: { file: (path: URL) => { text: () => Promise<string> } };
      }
    ).Bun;
    expect(Boolean(bunGlobal)).toBe(true);
    for (const rel of ["./FxSnapshotsSection.tsx"]) {
      const src = await bunGlobal!.file(new URL(rel, import.meta.url)).text();
      expect(/#[0-9a-fA-F]{3,8}\b/.test(src)).toBe(false);
      expect(src.includes("sm:max-w-")).toBe(false);
      expect(src.includes("animate-" + "spin")).toBe(false);
      expect(src.includes("Loader" + "2")).toBe(false);
    }
  });
});
