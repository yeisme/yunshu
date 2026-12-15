import { describe, expect, test } from "bun:test";
import { resolvePairingSource } from "./PwaAuthGate";
describe("PWA pairing origin policy", () => {
  test("uses the current origin when it is a candidate", () => {
    expect(
      resolvePairingSource("https://mac.ts.net/app", [
        "https://mac.ts.net",
        "http://lan",
      ]),
    ).toEqual({ source: "https://mac.ts.net", candidates: ["http://lan"] });
  });
  test("rejects cross-origin candidates before a request", () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("cross-origin fetch");
    }) as typeof fetch;
    const result = resolvePairingSource("https://phone.example", [
      "https://mac.ts.net",
      "http://lan",
    ]);
    expect(result.source).toBe(null);
    expect(result.candidates.length).toBe(2);
    expect(calls).toBe(0);
    globalThis.fetch = originalFetch;
  });
});
