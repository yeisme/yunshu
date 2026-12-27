import { describe, expect, test } from "bun:test";
import { buildAad, createQueueCipher, isCryptoAvailable, QUEUE_KEY_ID } from "./crypto";
import { MemoryQueueStore } from "./store-memory";
import { wipeStore } from "./store-idb";
import type { QueueRecordV1 } from "./types";

function record(over: Partial<QueueRecordV1> = {}): QueueRecordV1 {
  return {
    id: "mqe_00000000000000000000000000000001",
    v: 1,
    hub_id: "hub-A",
    profile_id: "default",
    origin: "https://hub.example",
    method: "Ledger.CreateEntry",
    state: "queued",
    attempts: 0,
    next_attempt_at: 0,
    created_at: 1,
    captured_at: "2026-12-15T10:00:00+08:00",
    hint: { direction: "expense", category_id: "food" },
    iv: new Uint8Array(12),
    ct: new ArrayBuffer(0),
    aad: "",
    ...over,
  };
}

const plain = { args: [{ idempotency_key: "mqe_1", amount_minor: 1234, merchant_name: "某商户" }] };

/** 只有 toBe/toEqual 可用（项目自带的 bun:test 类型声明是极简桩）。 */
async function rejection(promise: Promise<unknown>): Promise<Error | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

describe("queue cipher", () => {
  test("WebCrypto is available in the test runtime", () => {
    expect(isCryptoAvailable()).toBe(true);
  });

  test("seals and opens a round trip, and stores a non-extractable key", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    const cipher = await createQueueCipher(store, { now: () => 7 });

    const sealed = await cipher.seal({ hubId: "hub-A", id: "mqe_1", method: "Ledger.CreateEntry", payload: plain });
    expect(sealed.aad).toBe("hub-A|mqe_1|Ledger.CreateEntry|v1");
    expect(sealed.iv.byteLength).toBe(12);
    // 密文里绝不能出现明文金额或商户。
    const cipherText = new TextDecoder().decode(sealed.ct);
    expect(cipherText.includes("某商户")).toBe(false);
    expect(cipherText.includes("1234")).toBe(false);

    const opened = await cipher.open(record({ id: "mqe_1", aad: sealed.aad, iv: sealed.iv, ct: sealed.ct }));
    expect(opened).toEqual(plain);

    const stored = await store.getKey(QUEUE_KEY_ID);
    expect(stored === null).toBe(false);
    if (!stored) throw new Error("missing key");
    expect(stored.key.extractable).toBe(false);
    expect(stored.key.algorithm).toEqual({ name: "AES-GCM", length: 256 });
    expect(await rejection(globalThis.crypto.subtle.exportKey("raw", stored.key)) === null).toBe(false);
  });

  test("AAD tampering breaks decryption", async () => {
    const store = new MemoryQueueStore();
    const cipher = await createQueueCipher(store);
    const sealed = await cipher.seal({ hubId: "hub-A", id: "mqe_1", method: "Ledger.CreateEntry", payload: plain });

    const tampered = await rejection(
      cipher.open(
        record({
          id: "mqe_1",
          aad: "hub-A|mqe_1|Ledger.CreateEntryConfirmed|v1",
          iv: sealed.iv,
          ct: sealed.ct,
        }),
      ),
    );
    expect(tampered?.message).toBe("YUNSHU_QUEUE_AAD_MISMATCH");

    // 即使伪造出「自洽」的 AAD，GCM 认证仍会失败。
    const moved = await rejection(
      cipher.open(
        record({
          id: "mqe_2",
          aad: buildAad("hub-A", "mqe_2", "Ledger.CreateEntry"),
          iv: sealed.iv,
          ct: sealed.ct,
        }),
      ),
    );
    expect(moved === null).toBe(false);
  });

  test("wipeAll destroys the key so the old ciphertext can never be opened again", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    const cipher = await createQueueCipher(store);
    const sealed = await cipher.seal({ hubId: "hub-A", id: "mqe_1", method: "Ledger.CreateEntry", payload: plain });
    const sealedRecord = record({ id: "mqe_1", aad: sealed.aad, iv: sealed.iv, ct: sealed.ct });
    await store.put(sealedRecord);
    await store.setMeta("hub", { hub_id: "hub-A", bound_at: 1 });
    expect(await cipher.open(sealedRecord)).toEqual(plain);

    await cipher.destroy();
    await store.clearRecords();
    await store.deleteMeta("hub");

    expect(await store.getKey(QUEUE_KEY_ID)).toBe(null);
    expect(await store.all()).toEqual([]);
    expect(await store.getMeta("hub")).toBe(null);
    expect((await rejection(cipher.open(sealedRecord))) === null).toBe(false);

    // 重新打开的加密器会生成新密钥，旧密文依然无法解开。
    const fresh = await createQueueCipher(store);
    expect((await rejection(fresh.open(sealedRecord))) === null).toBe(false);
  });

  test("wipeStore deletes keys, hub binding and records in that order", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    const cipher = await createQueueCipher(store);
    const sealed = await cipher.seal({ hubId: "hub-A", id: "mqe_1", method: "Ledger.CreateEntry", payload: plain });
    await store.put(record({ id: "mqe_1", aad: sealed.aad, iv: sealed.iv, ct: sealed.ct }));
    await store.setMeta("hub", { hub_id: "hub-A", bound_at: 1 });

    await wipeStore(store);

    expect(await store.getKey(QUEUE_KEY_ID)).toBe(null);
    expect(await store.all()).toEqual([]);
    expect(await store.getMeta("hub")).toBe(null);
  });
});
