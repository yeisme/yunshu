import { describe, expect, test } from "bun:test";
import { parseQuickAddLink } from "./quick-add-link";
describe("quick add links",()=>test("parses",()=>{const a=parseQuickAddLink("yunshu://quick-add?direction=income&amount_minor=1250&confirm=0")!;expect(a.direction).toBe("income");expect(a.amountMinor).toBe(1250);expect(a.confirmOnSave).toBe(false);expect(parseQuickAddLink("https://x/#/ledger?quick=1&amount=12.50")!.amountMinor).toBe(1250)}));
