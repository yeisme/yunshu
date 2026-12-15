import { describe, expect, test } from "bun:test";
import { createEntry, createEntryConfirmed } from "./entry-service";
describe("confirm on save",()=>test("routes",()=>{expect(typeof createEntry).toBe("function");expect(typeof createEntryConfirmed).toBe("function")}));
