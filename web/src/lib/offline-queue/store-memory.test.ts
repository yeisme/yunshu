import { describe, expect, test } from "bun:test";
import { MemoryQueueStore } from "./store-memory";
import { wipeStore } from "./store-idb";
import type { QueueRecordV1 } from "./types";

function record(id: string, createdAt: number, over: Partial<QueueRecordV1> = {}): QueueRecordV1 {
  return {
    id,
    v: 1,
    hub_id: "hub-A",
    profile_id: "default",
    origin: "https://hub.example",
    method: "Ledger.CreateEntry",
    state: "queued",
    attempts: 0,
    next_attempt_at: createdAt,
    created_at: createdAt,
    captured_at: "2026-12-15T10:00:00+08:00",
    hint: { direction: "expense" },
    iv: new Uint8Array(12),
    ct: new ArrayBuffer(0),
    aad: "",
    ...over,
  };
}

describe("MemoryQueueStore", () => {
  test("returns records in FIFO order and isolates meta / keys", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    await store.put(record("b", 200));
    await store.put(record("a", 100));

    expect((await store.all()).map((row) => row.id)).toEqual(["a", "b"]);
    expect(await store.count()).toBe(2);
    expect(await store.get("a")).toEqual(record("a", 100));
    expect(await store.get("missing")).toBe(null);

    await store.setMeta("hub", { hub_id: "hub-A", bound_at: 3 });
    expect(await store.getMeta("hub")).toEqual({ hub_id: "hub-A", bound_at: 3 });
    await store.deleteMeta("hub");
    expect(await store.getMeta("hub")).toBe(null);

    await store.remove("a");
    expect((await store.all()).map((row) => row.id)).toEqual(["b"]);
    await store.clearRecords();
    expect(await store.count()).toBe(0);
  });

  test("stores and removes encryption keys", async () => {
    const store = new MemoryQueueStore();
    const key = (await globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ])) as CryptoKey;
    await store.putKey({ id: "qk1", key, created_at: 1 });
    const stored = await store.getKey("qk1");
    expect(stored?.id).toBe("qk1");
    await store.deleteKeys();
    expect(await store.getKey("qk1")).toBe(null);
  });

  test("wipeStore clears keys, hub binding and records", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    await store.put(record("a", 100));
    await store.setMeta("hub", { hub_id: "hub-A", bound_at: 1 });
    await wipeStore(store);
    expect(await store.count()).toBe(0);
    expect(await store.getMeta("hub")).toBe(null);
  });
});
