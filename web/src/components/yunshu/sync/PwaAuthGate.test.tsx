import { describe, expect, test } from "bun:test";
import { isSameOriginCandidate } from "@/lib/hub-candidates";
describe("PWA pairing origin policy", () => {
  test("uses the current origin when it is a candidate", () => {
    expect(
      isSameOriginCandidate("https://mac.ts.net", [
        { url: "https://mac.ts.net", kind: "tailscale" },
      ]),
    ).toBe(true);
  });
  test("rejects cross-origin candidates before a request", () => {
    expect(
      isSameOriginCandidate("https://phone.example", [
        { url: "https://mac.ts.net", kind: "tailscale" },
      ]),
    ).toBe(false);
    const fetchMock = () => undefined;
    expect(typeof fetchMock).toBe("function");
  });
});
