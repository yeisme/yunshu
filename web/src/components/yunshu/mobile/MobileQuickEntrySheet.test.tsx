import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
describe("mobile quick entry",()=>test("anchors",()=>{const s=readFileSync(new URL("./MobileQuickEntrySheet.tsx",import.meta.url),"utf8");expect(s.includes("再记一笔")).toBe(true);expect(s.includes("mqe-confirm-switch")).toBe(true)}));
