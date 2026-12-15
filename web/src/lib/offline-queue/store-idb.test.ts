import { describe, expect, test } from "bun:test";
import { MemoryQueueStore } from "./store-memory";
import { IndexedDbQueueStore, isIndexedDbAvailable, requestPersistentStorage, wipeStore } from "./store-idb";
import type { QueueRecordV1 } from "./types";

function record(id: string, createdAt: number): QueueRecordV1 {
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
  };
}

async function rejection(promise: Promise<unknown>): Promise<Error | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

describe("IndexedDbQueueStore", () => {
  test("reports IndexedDB as unavailable in this runtime and open fails cleanly", async () => {
    // Bun 没有 IndexedDB 实现；这里断言探测结果与失败路径，而不是假装可用。
    expect(isIndexedDbAvailable()).toBe(false);
    const store = new IndexedDbQueueStore();
    const error = await rejection(store.open());
    expect(error === null).toBe(false);
  });

  test("requestPersistentStorage never throws when the API is missing", async () => {
    expect(await requestPersistentStorage()).toBe(false);
  });

  test("wipeStore is storage-agnostic", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    await store.put(record("a", 100));
    await wipeStore(store);
    expect(await store.count()).toBe(0);
  });
});
