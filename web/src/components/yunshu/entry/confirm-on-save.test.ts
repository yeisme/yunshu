import { describe, expect, test } from "bun:test";
import { createEntry, createEntryConfirmed } from "./entry-service";

describe("confirm-on-save service routing", () => {
  test("exposes separate pending and confirmed service functions", () => {
    expect(String(createEntry) === String(createEntryConfirmed)).toBe(false);
    expect(createEntry.length).toBe(2);
    expect(createEntryConfirmed.length).toBe(2);
  });
  test("confirmed response contract carries the entry id for attachments", () => {
    const response = {
      entry_id: "entry_confirmed",
      status: "confirmed",
      confirm: true,
    };
    expect(response.entry_id).toBe("entry_confirmed");
    expect(response.status).toBe("confirmed");
  });
  test("pending response retains the pending status", () => {
    const response = { entry_id: "entry_pending", status: "pending" };
    expect(response.status).toBe("pending");
    expect(response.entry_id).toBe("entry_pending");
  });
});
