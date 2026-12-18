import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  buildMinimalQrMatrix,
  classifyHubUrlZone,
  loginWithPasskey,
  PwaAuthPassCard,
} from "./PwaAuthGate";
import {
  encodeBase64Url,
  loginWithPasswordZeroPlaintext,
  type DeviceLoginStartResponse,
  type HubHealthzResponse,
} from "@/lib/remote-auth";

const SAMPLE_HEALTH: HubHealthzResponse = {
  ok: true,
  service: "yunshu-synchub",
  version: "3.0.0",
  hub_id: "hub_studio_01",
  hub_name: "书房 MacBook Pro",
  initialized: true,
  web_enabled: true,
  separate_e2ee: false,
  kdf_salt: "c2FsdA",
  kdf_params: { memory_kib: 1024, iterations: 1, parallelism: 1, key_len: 32 },
  has_wrapped_data_key: true,
  cert_fp: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  capabilities: ["sync", "web", "remote_auth_v3"],
};

const SAMPLE_CHALLENGE: DeviceLoginStartResponse = {
  request_id: "dlr_demo_01",
  user_code: "482-917",
  poll_secret: "secret_once",
  qr_uri: "yunshu-approve://v3?request_id=dlr_demo_01&code=482-917",
  expires_at: "2026-12-17T23:02:00Z",
  expires_in: 120,
};

const FIXED_NOW = new Date("2026-12-17T23:00:30Z");

describe("PwaAuthGate V3 准入通行牌", () => {
  test("classifies loopback, lan, tailscale, and public hub URLs accurately", () => {
    expect(classifyHubUrlZone("http://127.0.0.1:8787")).toBe("loopback");
    expect(classifyHubUrlZone("http://localhost:8787")).toBe("loopback");
    expect(classifyHubUrlZone("https://192.168.1.10:8787")).toBe("lan");
    expect(classifyHubUrlZone("https://10.0.0.8:8787")).toBe("lan");
    expect(classifyHubUrlZone("https://100.101.102.103:8787")).toBe("tailscale");
    expect(classifyHubUrlZone("https://mac.tail1234.ts.net")).toBe("tailscale");
    expect(classifyHubUrlZone("https://hub.example.com")).toBe("public");
  });

  test("renders default Device Approval mode with 6-digit print code, minimal QR SVG, countdown, and network badge", () => {
    const html = renderToStaticMarkup(
      <PwaAuthPassCard
        initialServerUrl="https://100.100.20.1:8787"
        initialHealth={SAMPLE_HEALTH}
        initialDeviceChallenge={SAMPLE_CHALLENGE}
        autoStartDeviceFlow={false}
        now={FIXED_NOW}
        onUnlocked={() => undefined}
      />,
    );

    expect(html.includes('data-testid="pwa-auth-pass-card"')).toBe(true);
    expect(html.includes('data-material="paper"')).toBe(true);
    expect(html.includes("ys-voucher-perf")).toBe(true);
    expect(html.includes('data-testid="pwa-auth-mode-device"')).toBe(true);
    expect(html.includes('data-testid="pwa-auth-mode-passkey"')).toBe(true);
    expect(html.includes('data-testid="pwa-auth-mode-password"')).toBe(true);
    expect(html.includes("书房 MacBook Pro")).toBe(true);
    expect(html.includes("Tailscale")).toBe(true);
    expect(html.includes("482-917")).toBe(true);
    expect(html.includes('data-testid="pwa-auth-device-qr"')).toBe(true);
    expect(html.includes("1 分 30 秒")).toBe(true);
  });

  test("renders Passkey mode with graceful unsupported Notice when browser/origin lacks WebAuthn", () => {
    const unsupportedHtml = renderToStaticMarkup(
      <PwaAuthPassCard
        initialMode="passkey"
        initialServerUrl="http://192.168.1.10:8787"
        initialHealth={SAMPLE_HEALTH}
        autoStartDeviceFlow={false}
        passkeySupportedOverride={false}
        onUnlocked={() => undefined}
      />,
    );
    expect(unsupportedHtml.includes('data-testid="pwa-auth-passkey-unsupported"')).toBe(true);
    expect(unsupportedHtml.includes("暂不支持 Passkey")).toBe(true);

    const supportedHtml = renderToStaticMarkup(
      <PwaAuthPassCard
        initialMode="passkey"
        initialServerUrl="https://hub.example.com"
        initialHealth={SAMPLE_HEALTH}
        autoStartDeviceFlow={false}
        passkeySupportedOverride={true}
        onUnlocked={() => undefined}
      />,
    );
    expect(supportedHtml.includes('data-testid="pwa-auth-passkey-btn"')).toBe(true);
    expect(supportedHtml.includes("使用 Passkey 解锁")).toBe(true);
  });

  test("renders FlipCard back face with hub_id, TLS SHA-256 fingerprint, protocol version, and zero-plaintext guarantee", () => {
    const html = renderToStaticMarkup(
      <PwaAuthPassCard
        initialFlipped
        initialServerUrl="https://192.168.1.10:8787"
        initialHealth={SAMPLE_HEALTH}
        autoStartDeviceFlow={false}
        onUnlocked={() => undefined}
      />,
    );
    expect(html.includes('data-flipped="true"')).toBe(true);
    expect(html.includes('data-testid="pwa-auth-back"')).toBe(true);
    expect(html.includes("hub_studio_01")).toBe(true);
    expect(html.includes(SAMPLE_HEALTH.cert_fp!)).toBe(true);
    expect(html.includes("Remote Auth v3")).toBe(true);
    expect(html.includes("零明文口令保证")).toBe(true);
  });

  test("stamps cinnabar 已授信 upon unlock", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <PwaAuthPassCard
          initialUnlocked
          initialHealth={SAMPLE_HEALTH}
          autoStartDeviceFlow={false}
          now={FIXED_NOW}
          onUnlocked={() => undefined}
        />
      </ThemeProvider>,
    );
    expect(html.includes('data-testid="pwa-auth-stamp"')).toBe(true);
    expect(html.includes("已授信")).toBe(true);
  });

  test("builds deterministic 21x21 QR finder matrix", () => {
    const m1 = buildMinimalQrMatrix("yunshu-approve://v3?request_id=dlr_1&code=123-456");
    const m2 = buildMinimalQrMatrix("yunshu-approve://v3?request_id=dlr_1&code=123-456");
    expect(m1.length).toBe(21);
    expect(m1[0]?.length).toBe(21);
    expect(m1).toEqual(m2);
    // Top-left finder corner (0,0) and inner core (3,3) must be dark
    expect(m1[0]?.[0]).toBe(true);
    expect(m1[3]?.[3]).toBe(true);
    expect(m1[1]?.[1]).toBe(false);
  });

  test("zero-plaintext password login NEVER transmits plaintext password in any fetch body", async () => {
    const postedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const salt = encodeBase64Url(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]));
    const secretPassword = "SuperSecretVaultPassword!2026";

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      postedBodies.push({ url, body: parsedBody });
      if (url.endsWith("/v1/auth/challenge")) {
        return new Response(
          JSON.stringify({
            challenge_id: "chg_zero_1",
            nonce: "nonce_demo_001",
            hub_id: "hub_studio_01",
            kdf_salt: salt,
            kdf_params: { memory_kib: 64, iterations: 1, parallelism: 1, key_len: 32 },
            separate_e2ee: false,
            allow_passkey: true,
            allow_device_login: true,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/vault/pair")) {
        return new Response(
          JSON.stringify({
            hub_id: "hub_studio_01",
            device_id: "dev_web_1",
            session_id: "ses_web_1",
            access_token: "ys_acc_zero_plaintext",
            access_expires_at: "2026-12-18T00:00:00Z",
            refresh_token: "ys_ref_zero_plaintext",
            refresh_expires_at: "2027-01-17T00:00:00Z",
            wrapped_data_key: "",
            wrapped_key_nonce: "",
            head_seq: 1,
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const { pair } = await loginWithPasswordZeroPlaintext(
      { baseUrl: "https://hub.local:8787", fetchImpl },
      { password: secretPassword, deviceName: "iPad Safari", platform: "ios-pwa", setCookie: true },
    );

    expect(pair.access_token).toBe("ys_acc_zero_plaintext");
    const pairPost = postedBodies.find((entry) => entry.url.endsWith("/v1/vault/pair"));
    expect(Boolean(pairPost)).toBe(true);
    expect("password" in pairPost!.body).toBe(false);
    expect(JSON.stringify(postedBodies).includes(secretPassword)).toBe(false);
    expect(typeof pairPost!.body.auth_proof_hmac).toBe("string");
    expect(pairPost!.body.challenge_id).toBe("chg_zero_1");
    expect(pairPost!.body.nonce).toBe("nonce_demo_001");
  });

  test("loginWithPasskey completes begin -> assertion -> finish ceremony", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/v1/auth/passkey/login/begin")) {
        return new Response(
          JSON.stringify({
            challenge_id: "pk_chg_1",
            publicKey: {
              challenge: encodeBase64Url(new Uint8Array([9, 8, 7, 6])),
              rpId: "hub.example.com",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/auth/passkey/login/finish")) {
        return new Response(
          JSON.stringify({
            hub_id: "hub_studio_01",
            device_id: "dev_pk_1",
            session_id: "ses_pk_1",
            access_token: "ys_acc_passkey_ok",
            access_expires_at: "2026-12-18T00:00:00Z",
            refresh_token: "ys_ref_passkey_ok",
            refresh_expires_at: "2027-01-17T00:00:00Z",
            wrapped_data_key: "",
            wrapped_key_nonce: "",
            head_seq: 2,
            auth_method: "passkey",
            passkey_used: true,
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const fakeCred = {
      id: "cred_1",
      rawId: new Uint8Array([1, 2, 3]).buffer,
      type: "public-key",
      response: {
        authenticatorData: new Uint8Array([4, 5, 6]).buffer,
        clientDataJSON: new Uint8Array([7, 8, 9]).buffer,
        signature: new Uint8Array([10, 11, 12]).buffer,
        userHandle: null,
      },
    } as unknown as PublicKeyCredential;

    const res = await loginWithPasskey(
      { baseUrl: "https://hub.example.com", fetchImpl },
      {
        credentialsContainer: {
          get: async () => fakeCred,
        },
      },
    );
    expect(res.access_token).toBe("ys_acc_passkey_ok");
    expect(urls).toEqual([
      "https://hub.example.com/v1/auth/passkey/login/begin",
      "https://hub.example.com/v1/auth/passkey/login/finish",
    ]);
  });

  test("source satisfies UI-SYSTEM-V3 static hygiene contracts", () => {
    const src = readFileSync(fileURLToPath(new URL("./PwaAuthGate.tsx", import.meta.url)), "utf8");
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
    expect(src.includes("dangerouslySetInnerHTML")).toBe(false);
    expect(/\blocalStorage\s*[.[]/.test(src)).toBe(false);
    expect(/\brounded-\[/.test(src)).toBe(false);
    expect(src.includes("/v1/vault/pair")).toBe(false);
    expect(src.includes("loginWithPasswordZeroPlaintext")).toBe(true);
  });
});
