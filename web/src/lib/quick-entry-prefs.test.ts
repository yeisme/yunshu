import { describe, expect, test } from "bun:test";
import { readDesktopConfirmOnSave, readQuickEntryPrefs, writeDesktopConfirmOnSave } from "./quick-entry-prefs";
const data=new Map<string,string>(); Object.defineProperty(globalThis,"localStorage",{value:{getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k),clear:()=>data.clear(),key:(i:number)=>Array.from(data.keys())[i]??null,get length(){return data.size}}});
describe("quick entry prefs",()=>{test("defaults",()=>{localStorage.clear();expect(readQuickEntryPrefs().amountChips.CNY).toEqual([1000,1500,2000,3000,5000,10000]);expect(readDesktopConfirmOnSave()).toBe(false)});test("persists",()=>{writeDesktopConfirmOnSave(true);expect(readDesktopConfirmOnSave()).toBe(true)})});
