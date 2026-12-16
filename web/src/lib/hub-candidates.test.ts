import { describe, expect, test } from "bun:test";
import {
  candidateKindLabel,
  ignoredVirtualNetworkLabel,
  isPwaRecommendedCandidate,
  isSameOriginCandidate,
} from "./hub-candidates";
describe("hub candidates", () => {
  test("labels and origin matching", () => {
    expect(candidateKindLabel("tailscale")).toBe("Tailscale · 推荐");
    expect(
      isPwaRecommendedCandidate({
        url: "https://mac.ts.net",
        kind: "tailscale",
      }),
    ).toBe(true);
    expect(
      isSameOriginCandidate("https://mac.ts.net/app", [
        { url: "https://mac.ts.net", kind: "tailscale" },
      ]),
    ).toBe(true);
    expect(
      ignoredVirtualNetworkLabel([
        { url: "http://a", ignored: true },
        { url: "http://b", kind: "virtual" },
      ]),
    ).toBe("已忽略 2 个虚拟网卡地址");
  });
});
