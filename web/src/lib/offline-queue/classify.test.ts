import { describe, expect, test } from "bun:test";
import { classifyError, classifyFailure, readCommitPayload } from "./classify";

describe("classifyFailure", () => {
  test("IDEMPOTENCY_IN_PROGRESS is retryable, not a conflict", () => {
    const decision = classifyFailure({ code: "IDEMPOTENCY_IN_PROGRESS", status: 409 });
    expect(decision.state).toBe("retry_wait");
    expect(decision.code).toBe("IDEMPOTENCY_IN_PROGRESS");
  });

  test("INVALID_ARGUMENT is a permanent rejection", () => {
    expect(classifyFailure({ code: "INVALID_ARGUMENT", status: 400 }).state).toBe("rejected");
  });

  test("401 is blocked_auth regardless of payload code", () => {
    expect(classifyFailure({ status: 401 }).state).toBe("blocked_auth");
    expect(classifyFailure({ code: "AUTH_INVALID", status: 401 }).state).toBe("blocked_auth");
    expect(classifyFailure({ code: "DEVICE_REVOKED", status: 401 }).state).toBe("blocked_auth");
  });

  test("hub mismatch blocks the queue for the user", () => {
    const decision = classifyFailure({ code: "YUNSHU_HUB_MISMATCH" });
    expect(decision.state).toBe("blocked_auth");
    expect(decision.code).toBe("YUNSHU_HUB_MISMATCH");
  });

  test("idempotency conflict needs a human", () => {
    expect(classifyFailure({ code: "YUNSHU_IDEMPOTENCY_CONFLICT", status: 409 }).state).toBe("conflict");
  });

  test("5xx, 429 and storage pressure are retryable", () => {
    expect(classifyFailure({ status: 503 }).state).toBe("retry_wait");
    expect(classifyFailure({ status: 429 }).state).toBe("retry_wait");
    expect(classifyFailure({ code: "STORAGE_BUSY" }).state).toBe("retry_wait");
    expect(classifyFailure({ code: "STORAGE_UNAVAILABLE" }).state).toBe("retry_wait");
  });

  test("Retry-After wins over the exponential backoff hint", () => {
    const decision = classifyFailure({ status: 429, retryAfterMs: 12_000 });
    expect(decision.state).toBe("retry_wait");
    expect(decision.retryAfterMs).toBe(12_000);
  });

  test("remaining domain rejections never retry forever", () => {
    for (const code of ["NOT_FOUND", "PERMISSION_DENIED", "DUPLICATE", "CURRENCY_MIXED", "REVISION_CONFLICT"]) {
      expect(classifyFailure({ code, status: 400 }).state).toBe("rejected");
    }
  });

  test("unmapped 4xx is rejected, unmapped 5xx retries", () => {
    expect(classifyFailure({ code: "SOMETHING_NEW", status: 422 }).state).toBe("rejected");
    expect(classifyFailure({ code: "SOMETHING_NEW", status: 502 }).state).toBe("retry_wait");
  });

  test("a bare TypeError is a network error, never a bad argument", () => {
    const error = new TypeError("Failed to fetch");
    const decision = classifyError(error);
    expect(decision.state).toBe("retry_wait");
    expect(decision.code).toBe("YUNSHU_NETWORK_ERROR");
  });

  test("classifyError reads code and status off the RPC call error", () => {
    const error = Object.assign(new Error("AUTH_INVALID"), { name: "CallError", code: "AUTH_INVALID", status: 401 });
    expect(classifyError(error)).toEqual({ state: "blocked_auth", code: "AUTH_INVALID" });
  });

  test("unknown garbage falls back to a network retry", () => {
    expect(classifyError(undefined).state).toBe("retry_wait");
  });
});

describe("readCommitPayload", () => {
  test("reads entry_id and the idempotent replay flag", () => {
    expect(readCommitPayload({ entry_id: "ent_1", idempotent_replay: true })).toEqual({
      entryId: "ent_1",
      idempotentReplay: true,
    });
  });

  test("treats a replayed response without entry_id as a success", () => {
    expect(readCommitPayload({ idempotent_replay: true })).toEqual({ idempotentReplay: true });
  });

  test("reads a nested entry object", () => {
    expect(readCommitPayload({ entry: { entry_id: "ent_2" } })).toEqual({
      entryId: "ent_2",
      idempotentReplay: false,
    });
  });

  test("does not invent an entry id for an empty payload", () => {
    expect(readCommitPayload(null)).toEqual({ idempotentReplay: false });
    expect(readCommitPayload("ok")).toEqual({ idempotentReplay: false });
    expect(readCommitPayload({})).toEqual({ idempotentReplay: false });
  });
});
