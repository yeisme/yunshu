import { describe, expect, test } from "bun:test";
import {
  ATTENTION_STATES,
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  DONE_RETENTION_COUNT,
  ERROR_HUB_MISMATCH,
  ERROR_OFFLINE_UNAVAILABLE,
  ERROR_QUEUE_FULL,
  OFFLINE_DB_NAME,
  OFFLINE_QUEUE_LIMIT,
  OFFLINE_SCHEMA_VERSION,
  QUEUE_STATES,
  REPLAYABLE_STATES,
  REPLAY_LOCK_NAME,
  SENDING_STALE_MS,
} from "./types";

describe("queue contract constants", () => {
  test("the state machine is fully enumerated and stable", () => {
    expect(QUEUE_STATES).toEqual([
      "queued",
      "sending",
      "retry_wait",
      "blocked_auth",
      "conflict",
      "rejected",
      "done",
    ]);
    // 七个状态互不重复。
    expect(new Set(QUEUE_STATES).size).toBe(7);
    // 需要人工处理的只有冲突与拒绝。
    expect(ATTENTION_STATES).toEqual(["conflict", "rejected"]);
    // 调度器只拾取等待中与退避到期两种状态。
    expect(REPLAYABLE_STATES).toEqual(["queued", "retry_wait"]);
    for (const state of [...ATTENTION_STATES, ...REPLAYABLE_STATES]) {
      expect(QUEUE_STATES.includes(state)).toBe(true);
    }
  });

  test("storage identity, limits and timings match the design doc", () => {
    expect(OFFLINE_DB_NAME).toBe("yunshu-offline-v1");
    expect(OFFLINE_SCHEMA_VERSION).toBe(1);
    expect(OFFLINE_QUEUE_LIMIT).toBe(500);
    expect(SENDING_STALE_MS).toBe(60_000);
    expect(REPLAY_LOCK_NAME).toBe("yunshu-offline-replay");
    expect(BACKOFF_BASE_MS).toBe(2_000);
    expect(BACKOFF_MAX_MS).toBe(300_000);
    expect(DONE_RETENTION_COUNT).toBe(50);
  });

  test("error codes are the documented literals", () => {
    expect(ERROR_QUEUE_FULL).toBe("YUNSHU_QUEUE_FULL");
    expect(ERROR_OFFLINE_UNAVAILABLE).toBe("YUNSHU_OFFLINE_UNAVAILABLE");
    expect(ERROR_HUB_MISMATCH).toBe("YUNSHU_HUB_MISMATCH");
  });
});
