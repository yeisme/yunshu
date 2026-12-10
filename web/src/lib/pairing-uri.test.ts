import { describe, expect, test } from "bun:test";
import { decodePairingURI, validateHubUrl } from "./pairing-uri";

function encodeBase64Url(obj: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function assertThrows(fn: () => unknown): void {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  expect(threw).toBe(true);
}

describe("pairing-uri v2 contract", () => {
  test("decodes valid v2 pairing URI with multiple LAN/Tailscale URLs and cert_fp", () => {
    const fp = "sha256:" + "a1b2c3d4".repeat(8);
    const uri =
      "yunshu-sync://v2?data=" +
      encodeBase64Url({
        v: 2,
        hub_id: "hub_0123456789abcdef",
        hub_name: "MacBook Pro · 云枢",
        urls: ["https://192.168.1.10:8787/", "https://100.64.1.5:8787"],
        cert_fp: fp,
        web_enabled: true,
        issued_at: "2026-12-10T09:00:00+08:00",
      });
    const parsed = decodePairingURI(uri);
    expect(parsed.v).toBe(2);
    expect(parsed.hub_id).toBe("hub_0123456789abcdef");
    expect(parsed.hub_name).toBe("MacBook Pro · 云枢");
    expect(parsed.urls).toEqual(["https://192.168.1.10:8787", "https://100.64.1.5:8787"]);
    expect(parsed.cert_fp).toBe(fp);
    expect(parsed.web_enabled).toBe(true);
  });

  test("rejects URLs containing credentials, query strings, or fragments", () => {
    assertThrows(() => validateHubUrl("https://user:pass@192.168.1.10:8787"));
    assertThrows(() => validateHubUrl("https://192.168.1.10:8787?secret=123"));
    assertThrows(() => validateHubUrl("https://192.168.1.10:8787#key"));
    assertThrows(() => validateHubUrl("ftp://192.168.1.10:8787"));
  });

  test("rejects unsupported protocol version or invalid cert_fp", () => {
    const v1Uri =
      "yunshu-sync://v1?data=" +
      encodeBase64Url({ v: 1, hub_id: "hub_1", urls: ["http://192.168.1.10:8787"] });
    assertThrows(() => decodePairingURI(v1Uri));

    const badFpUri =
      "yunshu-sync://v2?data=" +
      encodeBase64Url({
        v: 2,
        hub_id: "hub_1",
        urls: ["https://192.168.1.10:8787"],
        cert_fp: "sha256:NOTHEX",
      });
    assertThrows(() => decodePairingURI(badFpUri));
  });
});
