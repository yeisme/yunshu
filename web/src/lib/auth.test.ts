import { describe, expect, test } from "bun:test";
import {
  evaluatePasswordRules,
  unwrapDataKey,
  utf8ByteLength,
  validateEmail,
  validateLoginPassword,
  validateRegisterPassword,
  wrapNewDataKey,
} from "./auth-crypto";
import {
  clearMemoryAccessToken,
  clearSessionTokens,
  hasMemoryAccessToken,
  readMemoryAccessToken,
  resolveRefreshTokenByRef,
  storeSessionTokens,
} from "./auth-vault";
import { mapAuthServerError, validateServerBaseUrl } from "./auth-client";

describe("auth-crypto validation aligned with server/internal/auth", () => {
  test("validates email syntax and rejects whitespace or invalid domain", () => {
    expect(validateEmail("") !== null).toBe(true);
    expect(validateEmail("not-an-email") !== null).toBe(true);
    expect(validateEmail("user@localhost") !== null).toBe(true);
    expect(validateEmail("user name@yunshu.app") !== null).toBe(true);
    expect(validateEmail("  Owner@Yunshu.App  ")).toBe(null);
  });

  test("enforces >=10 chars, <=72 UTF-8 bytes, no repetition, no sequence, no email", () => {
    expect((validateRegisterPassword("short123", "owner@yunshu.app") ?? "").includes("至少需要 10")).toBe(true);
    expect((validateRegisterPassword("aaaaaaaaaa", "owner@yunshu.app") ?? "").includes("单一重复")).toBe(true);
    expect((validateRegisterPassword("0123456789", "owner@yunshu.app") ?? "").includes("连续")).toBe(true);
    expect((validateRegisterPassword("1234567890", "owner@yunshu.app") ?? "").includes("连续")).toBe(true);
    expect((validateRegisterPassword("abcdefghij", "owner@yunshu.app") ?? "").includes("连续")).toBe(true);
    expect((validateRegisterPassword("my-owner-pass-2026", "owner@yunshu.app") ?? "").includes("邮箱用户名")).toBe(true);
    // 25 Chinese characters = 75 UTF-8 bytes (> 72 byte bcrypt cap)
    const longChinese = "云".repeat(25);
    expect(utf8ByteLength(longChinese)).toBe(75);
    expect((validateRegisterPassword(longChinese, "owner@yunshu.app") ?? "").includes("72 字节")).toBe(true);
    expect(validateRegisterPassword("maple-harbor-quartz-791!", "owner@yunshu.app")).toBe(null);

    const rules = evaluatePasswordRules("maple-harbor-quartz-791!", "owner@yunshu.app");
    expect(rules.every((r) => r.passed)).toBe(true);
  });

  test("validates login password empty and >72 byte boundary", () => {
    expect(validateLoginPassword("") !== null).toBe(true);
    expect((validateLoginPassword("a".repeat(73)) ?? "").includes("72 字节")).toBe(true);
    expect(validateLoginPassword("any-valid-password")).toBe(null);
  });

  test("wrapNewDataKey produces verifiable AES-256-GCM bundle and rejects wrong password", async () => {
    const pw = "maple-harbor-quartz-791!";
    const bundle = await wrapNewDataKey(pw);
    expect(bundle.wrappedDataKey.startsWith("v1:aes256gcm:")).toBe(true);
    expect(bundle.kdfParams.alg).toBe("pbkdf2-sha256");
    expect(bundle.kdfParams.key_len).toBe(32);

    const dek = await unwrapDataKey(pw, bundle.wrappedDataKey, bundle.kdfParams);
    expect(dek.byteLength).toBe(32);

    let failed = false;
    try {
      await unwrapDataKey("wrong-passphrase-999!", bundle.wrappedDataKey, bundle.kdfParams);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
});

describe("auth-vault non-localStorage custody", () => {
  test("stores access token in private RAM and returns opaque mem_ref without native Keychain", async () => {
    try {
      const receipt = await storeSessionTokens({
        userId: "usr_01",
        deviceId: "dev_01",
        sessionId: "ses_01",
        accessToken: "ys_at_secret_value",
        accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
        refreshToken: "ys_rt_secret_value",
        refreshExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });

      expect(receipt.custody).toBe("memory_fallback");
      expect(receipt.refreshRef.startsWith("mem_ref_")).toBe(true);
      expect(receipt.refreshRef.includes("ys_rt_secret_value")).toBe(false);
      expect(hasMemoryAccessToken()).toBe(true);
      expect(readMemoryAccessToken().token).toBe("ys_at_secret_value");
      expect(await resolveRefreshTokenByRef(receipt.refreshRef)).toBe("ys_rt_secret_value");

      clearMemoryAccessToken();
      expect(hasMemoryAccessToken()).toBe(false);
      expect(readMemoryAccessToken().token).toBe(null);

      await clearSessionTokens(receipt.refreshRef);
      expect(await resolveRefreshTokenByRef(receipt.refreshRef)).toBe(null);
    } finally {
      await clearSessionTokens(null);
    }
  });

  test("delegates refresh token to MyGo Keychain binding when available", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const keychainStore = new Map<string, string>();
    (globalThis as { mygo?: unknown }).mygo = {
      preview: false,
      call: async (method: string, ...args: unknown[]) => {
        calls.push({ method, args });
        if (method === "Auth.StoreRefreshToken") {
          const payload = args[0] as { user_id: string; device_id: string; refresh_token: string };
          const ref = `kc_ref:${payload.user_id}:${payload.device_id}`;
          keychainStore.set(ref, payload.refresh_token);
          return { ref };
        }
        if (method === "Auth.LoadRefreshToken") {
          return keychainStore.get(String(args[0])) ?? null;
        }
        if (method === "Auth.DeleteRefreshToken") {
          keychainStore.delete(String(args[0]));
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    };

    try {
      const receipt = await storeSessionTokens({
        userId: "usr_kc",
        deviceId: "dev_kc",
        sessionId: "ses_kc",
        accessToken: "ys_at_kc",
        accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
        refreshToken: "ys_rt_kc",
        refreshExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });

      expect(receipt.custody).toBe("keychain");
      expect(receipt.refreshRef).toBe("kc_ref:usr_kc:dev_kc");
      expect(await resolveRefreshTokenByRef(receipt.refreshRef)).toBe("ys_rt_kc");

      await clearSessionTokens(receipt.refreshRef);
      expect(keychainStore.size).toBe(0);
      expect(calls.map((c) => c.method)).toEqual([
        "Auth.StoreRefreshToken",
        "Auth.LoadRefreshToken",
        "Auth.DeleteRefreshToken",
      ]);
    } finally {
      await clearSessionTokens(null);
      delete (globalThis as { mygo?: unknown }).mygo;
    }
  });
});

describe("auth-client error mapping and endpoint validation", () => {
  test("maps server YUNSHU_* error codes into concrete Chinese inline errors", () => {
    const dup = mapAuthServerError(
      409,
      { error: { code: "YUNSHU_EMAIL_EXISTS", message: "exists" } },
      null,
      "register",
    );
    expect(dup.field).toBe("email");
    expect(dup.message.includes("已注册")).toBe(true);

    const weak = mapAuthServerError(
      400,
      { error: { code: "YUNSHU_WEAK_PASSWORD", message: "common weak-password dictionary" } },
      null,
      "register",
    );
    expect(weak.field).toBe("password");
    expect(weak.message.includes("弱密码")).toBe(true);

    const locked = mapAuthServerError(
      429,
      {
        locked_until: "2026-11-25T10:30:00Z",
        error: { code: "YUNSHU_AUTH_LOCKED", message: "locked", retryable: true },
      },
      "900",
      "login",
    );
    expect(locked.retryable).toBe(true);
    expect(locked.message.includes("锁定")).toBe(true);

    const badReset = mapAuthServerError(
      401,
      { error: { code: "YUNSHU_AUTH_INVALID_TOKEN", message: "email token expired" } },
      null,
      "reset_token",
    );
    expect(badReset.field).toBe("token");
    expect(badReset.message.includes("已过期")).toBe(true);
  });

  test("validates sync server base URL", () => {
    expect(validateServerBaseUrl("")).toBe(null);
    expect(validateServerBaseUrl("http://127.0.0.1:8787")).toBe(null);
    expect(validateServerBaseUrl("ftp://127.0.0.1:8787") !== null).toBe(true);
    expect(validateServerBaseUrl("not a url") !== null).toBe(true);
  });
});
