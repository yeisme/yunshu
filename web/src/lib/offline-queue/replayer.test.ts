import { describe, expect, test } from "bun:test";
import { createQueueCipher, type QueueCipher } from "./crypto";
import { OfflineQueueEngine, QueueFullError, computeBackoffMs } from "./replayer";
import { MemoryQueueStore } from "./store-memory";
import type { QueueRecordV1 } from "./types";

const HUB = "hub-A";
const START = 1_000_000;

interface Harness {
  store: MemoryQueueStore;
  cipher: QueueCipher;
  engine: OfflineQueueEngine;
  calls: { method: string; args: unknown[] }[];
  /** 推进假时钟。 */
  tick(ms: number): void;
  enqueue(id: string, over?: Partial<QueueRecordV1>): Promise<QueueRecordV1>;
  fail(error: unknown): void;
  reply(payload: unknown): void;
  settle(): Promise<unknown>;
}

interface HarnessOptions {
  online?: boolean;
  available?: boolean;
  hub?: string | null;
  store?: MemoryQueueStore;
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const store = options.store ?? new MemoryQueueStore();
  await store.open();
  const cipher = await createQueueCipher(store);
  let clock = START;
  let online = options.online ?? true;
  let respond: (method: string, args: unknown[]) => Promise<unknown> = async () => ({ entry_id: "ent_ok" });
  const calls: { method: string; args: unknown[] }[] = [];

  const engine = new OfflineQueueEngine({
    store,
    cipher,
    callWith: (method, args) => {
      calls.push({ method, args });
      return respond(method, args);
    },
    available: options.available ?? true,
    isOnline: () => online,
    now: () => clock,
    random: () => 0.5,
    resolveHubId: async () => (options.hub === undefined ? HUB : options.hub),
    withLock: async (fn) => fn(),
    // 关闭自动定时器，让测试只由显式的 flush / setOnline 驱动。
    schedule: () => 0,
    cancel: () => {},
  });
  await engine.init();

  return {
    store,
    cipher,
    engine,
    calls,
    tick(ms) {
      clock += ms;
    },
    async enqueue(id, over = {}) {
      const hubId = over.hub_id ?? HUB;
      const method = over.method ?? "Ledger.CreateEntry";
      const sealed = await cipher.seal({
        hubId,
        id,
        method,
        payload: { args: [{ idempotency_key: id, amount_minor: 500, merchant_name: "某商户", note: "私密备注" }] },
      });
      const record: QueueRecordV1 = {
        id,
        v: 1,
        hub_id: hubId,
        profile_id: "default",
        origin: "https://hub.example",
        method,
        state: "queued",
        attempts: 0,
        next_attempt_at: clock,
        created_at: clock,
        captured_at: "2026-12-15T10:00:00+08:00",
        hint: { direction: "expense", category_id: "food" },
        iv: sealed.iv,
        ct: sealed.ct,
        aad: sealed.aad,
        ...over,
      };
      await engine.enqueue(record);
      return record;
    },
    fail(error) {
      respond = async () => {
        throw error;
      };
    },
    reply(payload) {
      respond = async () => payload;
    },
    settle() {
      online = true;
      engine.setOnline(true);
      return engine.flush();
    },
  };
}

function stateOf(h: Harness, id: string): string {
  return h.engine.listItems().find((item) => item.id === id)?.state ?? "missing";
}

describe("OfflineQueueEngine replay", () => {
  test("replays queued records one at a time in FIFO order and marks them done", async () => {
    const h = await harness({ online: false });
    await h.enqueue("mqe_1", { created_at: 1 });
    await h.enqueue("mqe_2", { created_at: 2 });
    await h.enqueue("mqe_3", { created_at: 3 });
    expect(h.calls.length).toBe(0);
    expect(h.engine.getSummary().queued).toBe(3);

    await h.settle();

    expect(h.calls.map((call) => (call.args[0] as { idempotency_key: string }).idempotency_key)).toEqual([
      "mqe_1",
      "mqe_2",
      "mqe_3",
    ]);
    expect(h.calls.every((call) => call.method === "Ledger.CreateEntry")).toBe(true);
    expect(h.engine.listItems().every((item) => item.state === "done")).toBe(true);
    expect(h.engine.getSummary().queued).toBe(0);
    expect(h.engine.getSummary().lastCommittedCount).toBe(3);
  });

  test("idempotent_replay:true counts as done even without an entry id", async () => {
    const h = await harness({ online: false });
    h.reply({ idempotent_replay: true });
    await h.enqueue("mqe_1");
    await h.settle();
    expect(stateOf(h, "mqe_1")).toBe("done");
    expect(h.engine.listItems()[0]?.result_entry_id).toBe(undefined);
  });

  test("keeps the plaintext out of the queue record and only passes it to RPC", async () => {
    const h = await harness({ online: false });
    const record = await h.enqueue("mqe_1");
    expect(JSON.stringify(record.hint)).toBe('{"direction":"expense","category_id":"food"}');
    expect(JSON.stringify(h.engine.listItems()).includes("某商户")).toBe(false);
    expect(JSON.stringify(h.engine.listItems()).includes("500")).toBe(false);

    await h.settle();
    // 解密后的请求体逐字节带着原始字段发出去。
    const args = h.calls[0]!.args[0] as { amount_minor: number; merchant_name: string };
    expect(args.amount_minor).toBe(500);
    expect(args.merchant_name).toBe("某商户");
  });

  test("401 moves the record to blocked_auth and EVENT_PWA_AUTH_READY restores it", async () => {
    const h = await harness({ online: false });
    h.fail(Object.assign(new Error("AUTH_INVALID"), { name: "CallError", code: "AUTH_INVALID", status: 401 }));
    await h.enqueue("mqe_1");
    await h.settle();

    expect(stateOf(h, "mqe_1")).toBe("blocked_auth");
    expect(h.engine.getSummary().blockedAuth).toBe(1);
    expect(h.engine.listItems()[0]?.last_error_code).toBe("AUTH_INVALID");

    h.reply({ entry_id: "ent_recovered" });
    expect(await h.engine.onAuthReady()).toBe(1);
    await h.engine.flush();

    expect(stateOf(h, "mqe_1")).toBe("done");
    expect(h.engine.getSummary().blockedAuth).toBe(0);
    expect(h.engine.listItems()[0]?.result_entry_id).toBe("ent_recovered");
  });

  test("hub_id mismatch blocks the queue with YUNSHU_HUB_MISMATCH and never sends", async () => {
    const h = await harness({ online: false, hub: "hub-B" });
    await h.enqueue("mqe_1", { hub_id: HUB });
    await h.settle();

    expect(stateOf(h, "mqe_1")).toBe("blocked_auth");
    expect(h.engine.listItems()[0]?.last_error_code).toBe("YUNSHU_HUB_MISMATCH");
    expect(h.calls.length).toBe(0);
  });

  test("network errors and storage pressure retry with jittered exponential backoff", async () => {
    const h = await harness({ online: false });
    h.fail(new TypeError("Failed to fetch"));
    await h.enqueue("mqe_1");
    await h.settle();

    expect(stateOf(h, "mqe_1")).toBe("retry_wait");
    expect(h.engine.listItems()[0]?.last_error_code).toBe("YUNSHU_NETWORK_ERROR");
    const first = h.engine.getRecord("mqe_1")!;
    expect(first.attempts).toBe(1);
    // random() === 0.5 ⇒ 抖动为 0，退避正好 2s。
    expect(first.next_attempt_at).toBe(START + 2000);

    h.tick(2000);
    h.fail(Object.assign(new Error("busy"), { code: "STORAGE_BUSY", status: 503 }));
    await h.engine.flush();
    const second = h.engine.getRecord("mqe_1")!;
    expect(second.attempts).toBe(2);
    expect(second.next_attempt_at).toBe(START + 2000 + 4000);
  });

  test("Retry-After overrides the exponential backoff", async () => {
    const h = await harness({ online: false });
    h.fail(Object.assign(new Error("slow down"), { code: "YUNSHU_RATE_LIMITED", status: 429, retryAfterMs: 12_000 }));
    await h.enqueue("mqe_1");
    await h.settle();
    expect(h.engine.getRecord("mqe_1")!.next_attempt_at).toBe(START + 12_000);
  });

  test("retryNow clears the backoff window and replays immediately", async () => {
    const h = await harness({ online: false });
    h.fail(new TypeError("Failed to fetch"));
    await h.enqueue("mqe_1");
    await h.settle();
    expect(stateOf(h, "mqe_1")).toBe("retry_wait");

    h.reply({ entry_id: "ent_retry" });
    await h.engine.retryNow();
    expect(stateOf(h, "mqe_1")).toBe("done");
  });

  test("IDEMPOTENCY_IN_PROGRESS waits instead of raising a conflict", async () => {
    const h = await harness({ online: false });
    h.fail(Object.assign(new Error("in progress"), { code: "IDEMPOTENCY_IN_PROGRESS", status: 409 }));
    await h.enqueue("mqe_1");
    await h.settle();
    expect(stateOf(h, "mqe_1")).toBe("retry_wait");
    expect(h.engine.getSummary().needsAttention).toBe(0);
  });

  test("INVALID_ARGUMENT is rejected and counted as needing attention", async () => {
    const h = await harness({ online: false });
    h.fail(Object.assign(new Error("bad arg"), { code: "INVALID_ARGUMENT", status: 400 }));
    await h.enqueue("mqe_1");
    await h.settle();
    expect(stateOf(h, "mqe_1")).toBe("rejected");
    expect(h.engine.getSummary().needsAttention).toBe(1);
  });
});

describe("OfflineQueueEngine recovery", () => {
  test("recovers sending records whose 60s lease has expired, and keeps fresh ones", async () => {
    const store = new MemoryQueueStore();
    await store.open();
    const cipher = await createQueueCipher(store);
    const base = (id: string, over: Partial<QueueRecordV1>): QueueRecordV1 => ({
      id,
      v: 1,
      hub_id: HUB,
      profile_id: "default",
      origin: "https://hub.example",
      method: "Ledger.CreateEntry",
      state: "sending",
      attempts: 1,
      next_attempt_at: START,
      created_at: 1,
      captured_at: "2026-12-15T10:00:00+08:00",
      hint: { direction: "expense" },
      iv: new Uint8Array(12),
      ct: new ArrayBuffer(0),
      aad: "",
      ...over,
    });
    // 租约已过期（next_attempt_at 在过去）⇒ 崩溃残留，恢复为 queued。
    await store.put(base("stale", { next_attempt_at: START - 61_000 }));
    // 租约还没到期 ⇒ 可能另有标签页在发，保持原样。
    await store.put(base("fresh", { next_attempt_at: START + 30_000 }));

    const engine = new OfflineQueueEngine({
      store,
      cipher,
      callWith: async () => ({ entry_id: "ent" }),
      available: true,
      isOnline: () => false,
      now: () => START,
      random: () => 0.5,
      resolveHubId: async () => HUB,
      withLock: async (fn) => fn(),
      schedule: () => 0,
      cancel: () => {},
    });
    await engine.init();

    expect(engine.getRecord("stale")?.state).toBe("queued");
    expect(engine.getRecord("fresh")?.state).toBe("sending");
  });

  test("accepts 500 records and rejects the 501st with YUNSHU_QUEUE_FULL", async () => {
    const h = await harness({ online: false });
    for (let index = 0; index < 500; index += 1) {
      await h.enqueue(`mqe_${String(index).padStart(3, "0")}`, { created_at: index });
    }
    expect(h.engine.getSummary().total).toBe(500);
    let error: unknown = null;
    try {
      await h.enqueue("mqe_overflow", { created_at: 999 });
    } catch (caught) {
      error = caught;
    }
    expect(error instanceof QueueFullError).toBe(true);
    expect((error as QueueFullError).code).toBe("YUNSHU_QUEUE_FULL");
    expect(h.engine.getSummary().total).toBe(500);
  });

  test("retryWithNewKey re-seals the payload under a fresh idempotency key", async () => {
    const h = await harness({ online: false });
    h.fail(Object.assign(new Error("conflict"), { code: "YUNSHU_IDEMPOTENCY_CONFLICT", status: 409 }));
    await h.enqueue("mqe_old");
    await h.settle();
    expect(stateOf(h, "mqe_old")).toBe("conflict");

    const next = await h.engine.retryWithNewKey("mqe_old", "mqe_new");
    expect(next).toBe("mqe_new");
    expect(h.engine.getRecord("mqe_old")).toBe(undefined);
    expect(stateOf(h, "mqe_new")).toBe("queued");

    h.reply({ entry_id: "ent_new" });
    await h.engine.flush();
    const args = h.calls[1]!.args[0] as { idempotency_key: string; amount_minor: number };
    expect(args.idempotency_key).toBe("mqe_new");
    expect(args.amount_minor).toBe(500);
    expect(stateOf(h, "mqe_new")).toBe("done");
  });

  test("wipeAll makes the stored ciphertext undecryptable", async () => {
    const h = await harness({ online: false });
    await h.enqueue("mqe_1");
    await h.engine.wipeAll();
    expect(h.engine.getSummary().total).toBe(0);
    expect(await h.store.getKey("qk1")).toBe(null);
    expect(h.store.isOpen()).toBe(true);
  });
});

describe("computeBackoffMs", () => {
  test("doubles from 2s, caps at 5min, and honours Retry-After", () => {
    expect(computeBackoffMs(1, { random: () => 0.5 })).toBe(2000);
    expect(computeBackoffMs(2, { random: () => 0.5 })).toBe(4000);
    expect(computeBackoffMs(10, { random: () => 0.5 })).toBe(300_000);
    expect(computeBackoffMs(1, { retryAfterMs: 9000, random: () => 0.5 })).toBe(9000);
  });

  test("jitter stays inside plus or minus 20 percent", () => {
    const low = computeBackoffMs(3, { random: () => 0 });
    const high = computeBackoffMs(3, { random: () => 0.999 });
    expect(low).toBe(6400);
    expect(high <= 9600).toBe(true);
    expect(high >= 9500).toBe(true);
  });
});
