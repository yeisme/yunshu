import { describe, expect, test } from "bun:test";
import {
  configureOfflineQueue,
  detectQueueAvailability,
  discardItem,
  getQueueSummary,
  listItems,
  resetOfflineQueueForTests,
  retryItemWithNewKey,
  startReplayer,
  submitCapture,
  wipeAll,
  type QueueRecordV1,
  type WriteRequest,
} from "./index";
import { MemoryQueueStore } from "./store-memory";

const HUB = "hub-A";
const NOW = 1_000_000;

function request(over: Partial<WriteRequest> = {}): WriteRequest {
  return {
    idempotency_key: "mqe_client_key",
    amount_minor: 12_345,
    currency: "CNY",
    direction: "expense",
    category_id: "food",
    account_id: "acct_1",
    merchant_name: "某商户",
    note: "私密备注",
    occurred_at: "2026-12-15T10:00:00+08:00",
    ...over,
  };
}

function storedRecord(id: string): QueueRecordV1 {
  return {
    id,
    v: 1,
    hub_id: HUB,
    profile_id: "default",
    origin: "https://hub.example",
    method: "Ledger.CreateEntry",
    state: "queued",
    attempts: 0,
    next_attempt_at: NOW,
    created_at: NOW,
    captured_at: "2026-12-15T10:00:00+08:00",
    hint: { direction: "expense" },
    iv: new Uint8Array(12),
    ct: new ArrayBuffer(0),
    aad: "",
  };
}

interface SetupOptions {
  available?: boolean;
  reasonUnavailable?: "insecure_context" | "no_indexeddb" | "native_runtime";
  online?: boolean;
  call?: (method: string, args: unknown[]) => Promise<unknown>;
  store?: MemoryQueueStore;
  hubId?: string | null;
}

async function setup(options: SetupOptions = {}) {
  resetOfflineQueueForTests();
  const store = options.store ?? new MemoryQueueStore();
  const calls: { method: string; args: unknown[] }[] = [];
  const call =
    options.call ?? (async () => ({ entry_id: "ent_committed" }));
  configureOfflineQueue({
    availability: () =>
      options.available === false
        ? { available: false, reasonUnavailable: options.reasonUnavailable ?? "insecure_context" }
        : { available: true },
    createStore: () => store,
    fetchHubId: async () => (options.hubId === undefined ? HUB : options.hubId),
    isOnline: () => options.online ?? true,
    callWith: () => (method, args) => {
      calls.push({ method, args });
      return call(method, args);
    },
    origin: () => "https://hub.example",
    now: () => NOW,
    randomHex: (bytes) =>
      Array.from({ length: bytes * 2 }, () => "a").join(""),
  });
  return { store, calls };
}

describe("submitCapture", () => {
  test("queues the record while offline and never calls the RPC", async () => {
    const { store, calls } = await setup({ online: false });
    const outcome = await submitCapture("Ledger.CreateEntry", request(), { waitMs: 20 });

    expect(outcome).toEqual({ kind: "queued", id: "mqe_client_key", slow: false });
    expect(calls.length).toBe(0);
    expect(await store.count()).toBe(1);
    expect(getQueueSummary().queued).toBe(1);
    expect(getQueueSummary().available).toBe(true);
  });

  test("returns committed when the server answers inside waitMs", async () => {
    await setup();
    const outcome = await submitCapture("Ledger.CreateEntry", request(), { waitMs: 200 });
    expect(outcome).toEqual({ kind: "committed", id: "mqe_client_key", entry_id: "ent_committed" });
    const items = await listItems();
    expect(items.length).toBe(1);
    expect(items[0]?.state).toBe("done");
  });

  test("returns queued(slow) when the RPC outlives waitMs", async () => {
    await setup({
      call: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ entry_id: "ent_late" }), 80);
        }),
    });
    const outcome = await submitCapture("Ledger.CreateEntry", request(), { waitMs: 10 });
    expect(outcome).toEqual({ kind: "queued", id: "mqe_client_key", slow: true });
  });

  test("the native runtime never enqueues", async () => {
    const { store, calls } = await setup({ available: false, reasonUnavailable: "native_runtime" });
    const outcome = await submitCapture("Ledger.CreateEntryConfirmed", request(), { waitMs: 50 });
    expect(outcome).toEqual({ kind: "committed", id: "mqe_client_key", entry_id: "ent_committed" });
    expect(calls.length).toBe(1);
    expect(calls[0]?.method).toBe("Ledger.CreateEntryConfirmed");
    expect(await store.count()).toBe(0);
  });

  test("insecure context falls back to a direct call", async () => {
    const { store } = await setup({ available: false, reasonUnavailable: "insecure_context" });
    expect(detectQueueAvailability()).toEqual({ available: false, reasonUnavailable: "insecure_context" });
    const outcome = await submitCapture("Ledger.CreateEntry", request());
    expect(outcome.kind).toBe("committed");
    expect(await store.count()).toBe(0);
  });

  test("insecure context plus a network error keeps the form data with YUNSHU_OFFLINE_UNAVAILABLE", async () => {
    await setup({
      available: false,
      reasonUnavailable: "insecure_context",
      call: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const outcome = await submitCapture("Ledger.CreateEntry", request());
    expect(outcome.kind).toBe("rejected");
    expect(outcome.kind === "rejected" ? outcome.code : "").toBe("YUNSHU_OFFLINE_UNAVAILABLE");
  });

  test("the 501st capture is rejected with YUNSHU_QUEUE_FULL", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    for (let index = 0; index < 500; index += 1) {
      await store.put(storedRecord(`mqe_${String(index).padStart(3, "0")}`));
    }
    await setup({ store });
    const outcome = await submitCapture("Ledger.CreateEntry", request({ idempotency_key: "mqe_overflow" }));
    expect(outcome.kind).toBe("rejected");
    expect(outcome.kind === "rejected" ? outcome.code : "").toBe("YUNSHU_QUEUE_FULL");
    expect(await store.count()).toBe(500);
  });

  test("rejects a non-integer amount before touching storage", async () => {
    const { store } = await setup();
    const outcome = await submitCapture("Ledger.CreateEntry", request({ amount_minor: 12.5 }));
    expect(outcome.kind).toBe("rejected");
    expect(outcome.kind === "rejected" ? outcome.code : "").toBe("INVALID_ARGUMENT");
    expect(await store.count()).toBe(0);
  });

  test("the persisted record leaks neither merchant nor amount", async () => {
    const { store } = await setup({ online: false });
    await submitCapture("Ledger.CreateEntry", request(), { waitMs: 10 });
    const rows = await store.all();
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    expect(row.hint).toEqual({ direction: "expense", category_id: "food", account_id: "acct_1" });
    expect(JSON.stringify(row.hint).includes("某商户")).toBe(false);
    expect(new TextDecoder().decode(row.ct).includes("某商户")).toBe(false);

    const views = JSON.stringify(await listItems());
    expect(views.includes("某商户")).toBe(false);
    expect(views.includes("12345")).toBe(false);
  });

  test("stores the hub binding for later isolation checks", async () => {
    const { store } = await setup({ online: false });
    await submitCapture("Ledger.CreateEntry", request(), { waitMs: 5 });
    expect(await store.getMeta("hub")).toEqual({ hub_id: HUB, bound_at: NOW });
    expect((await store.all())[0]?.hub_id).toBe(HUB);
    expect((await store.all())[0]?.aad).toBe(`${HUB}|mqe_client_key|Ledger.CreateEntry|v1`);
  });

  test("falls back to a direct call when no hub_id can be resolved", async () => {
    const { store, calls } = await setup({ hubId: null });
    const outcome = await submitCapture("Ledger.CreateEntry", request());
    expect(outcome).toEqual({ kind: "committed", id: "mqe_client_key", entry_id: "ent_committed" });
    expect(calls.length).toBe(1);
    expect(await store.count()).toBe(0);
  });

  test("maps a 401 to a rejected outcome that keeps the record for later", async () => {
    await setup({
      call: async () => {
        throw Object.assign(new Error("AUTH_INVALID"), { name: "CallError", code: "AUTH_INVALID", status: 401 });
      },
    });
    const outcome = await submitCapture("Ledger.CreateEntry", request(), { waitMs: 200 });
    expect(outcome.kind).toBe("rejected");
    expect(outcome.kind === "rejected" ? outcome.code : "").toBe("AUTH_INVALID");
    const items = await listItems();
    expect(items[0]?.state).toBe("blocked_auth");
    expect(getQueueSummary().blockedAuth).toBe(1);
  });
});

describe("queue maintenance API", () => {
  test("discardItem removes exactly one record", async () => {
    const { store } = await setup({ online: false });
    await submitCapture("Ledger.CreateEntry", request({ idempotency_key: "mqe_a" }), { waitMs: 5 });
    await submitCapture("Ledger.CreateEntry", request({ idempotency_key: "mqe_b" }), { waitMs: 5 });
    await discardItem("mqe_a");
    expect((await listItems()).map((item) => item.id)).toEqual(["mqe_b"]);
    expect(await store.count()).toBe(1);
  });

  test("retryItemWithNewKey re-queues under a fresh idempotency key", async () => {
    const { store } = await setup({ online: false });
    await submitCapture("Ledger.CreateEntry", request(), { waitMs: 5 });
    const next = await retryItemWithNewKey("mqe_client_key");
    expect(typeof next).toBe("string");
    const rows = await store.all();
    expect(rows.length).toBe(1);
    expect(rows[0]?.id).toBe(next ?? "");
    expect(rows[0]?.aad).toBe(`${HUB}|${next}|Ledger.CreateEntry|v1`);
  });

  test("wipeAll encrypts-shreds the queue", async () => {
    const { store } = await setup({ online: false });
    await submitCapture("Ledger.CreateEntry", request(), { waitMs: 5 });
    await wipeAll();
    expect(await store.count()).toBe(0);
    expect(await store.getKey("qk1")).toBe(null);
    expect(getQueueSummary().total).toBe(0);
  });

  test("startReplayer is idempotent and its stoppers are safe to double-call", async () => {
    await setup({ online: false });
    const stopA = startReplayer();
    const stopB = startReplayer();
    stopA();
    stopB();
    stopB();
    expect(true).toBe(true);
  });
});
