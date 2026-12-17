import { describe, expect, test } from "bun:test";
import {
  EVENT_KEYMAP_MODE_CHANGED,
  EVENT_OPEN_CREATE_ASSET,
  EVENT_OPEN_CREATE_GOAL,
  EVENT_OPEN_CREATE_SUB,
  EVENT_OPEN_QUICK_ENTRY,
  filterShortcutGroups,
  getShortcutGroups,
  KEYMAP_MODE_STORAGE_KEY,
  readClipboardImageFile,
  readKeymapMode,
  SHORTCUT_GROUPS,
  triggerPasteQuickEntry,
  writeKeymapMode,
} from "./shortcuts";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

function withPatchedGlobals<T>(fn: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const origWindow = g.window;
  const origSession = g.sessionStorage;
  const origNav = g.navigator;
  const restore = () => {
    if (origWindow === undefined) delete g.window;
    else g.window = origWindow;
    if (origSession === undefined) delete g.sessionStorage;
    else g.sessionStorage = origSession;
    if (origNav === undefined) delete g.navigator;
    else g.navigator = origNav;
  };
  try {
    const result = fn();
    if (result && typeof (result as unknown as Promise<unknown>).then === "function") {
      return (result as unknown as Promise<unknown>).finally(restore) as unknown as T;
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

describe("create-flow event names", () => {
  test("the shell and pages share the three open-create events by their wire names", () => {
    expect([EVENT_OPEN_CREATE_GOAL, EVENT_OPEN_CREATE_ASSET, EVENT_OPEN_CREATE_SUB]).toEqual([
      "yunshu:open-create-goal",
      "yunshu:open-create-asset",
      "yunshu:open-create-sub",
    ]);
  });
});

describe("keymap mode persistence", () => {
  test("defaults to standard and ignores invalid persisted values", () => {
    const empty = createMemoryStorage();
    expect(readKeymapMode(empty)).toBe("standard");

    const invalid = createMemoryStorage({ [KEYMAP_MODE_STORAGE_KEY]: "emacs" });
    expect(readKeymapMode(invalid)).toBe("standard");

    const vim = createMemoryStorage({ [KEYMAP_MODE_STORAGE_KEY]: "vim" });
    expect(readKeymapMode(vim)).toBe("vim");
  });

  test("persists mode and dispatches yunshu:keymap-mode-changed", () => {
    withPatchedGlobals(() => {
      const storage = createMemoryStorage();
      const dispatched: Array<{ type: string; detail: unknown }> = [];
      (globalThis as Record<string, unknown>).window = {
        dispatchEvent(ev: CustomEvent) {
          dispatched.push({ type: ev.type, detail: ev.detail });
          return true;
        },
      };

      expect(writeKeymapMode("vim", storage)).toBe("vim");
      expect(storage.getItem(KEYMAP_MODE_STORAGE_KEY)).toBe("vim");
      expect(readKeymapMode(storage)).toBe("vim");
      expect(dispatched).toEqual([
        { type: EVENT_KEYMAP_MODE_CHANGED, detail: { mode: "vim" } },
      ]);

      expect(writeKeymapMode("standard", storage)).toBe("standard");
      expect(storage.getItem(KEYMAP_MODE_STORAGE_KEY)).toBe("standard");
      expect(dispatched.at(-1)).toEqual({
        type: EVENT_KEYMAP_MODE_CHANGED,
        detail: { mode: "standard" },
      });
    });
  });
});

describe("getShortcutGroups & filterShortcutGroups", () => {
  test("includes ⌘⇧V paste-quick-entry in both standard and vim modes", () => {
    const stdItems = SHORTCUT_GROUPS.flatMap((grp) => grp.items);
    const pasteItem = stdItems.find((item) => item.label === "粘贴截图并快记一笔");
    expect(Boolean(pasteItem)).toBe(true);
    expect(pasteItem!.keys).toEqual(["⌘⇧", "V"]);

    const vimItems = getShortcutGroups("vim").flatMap((grp) => grp.items);
    expect(vimItems.some((item) => item.label === "粘贴截图并快记一笔")).toBe(true);
  });

  test("adds Vim bindings only when mode === 'vim'", () => {
    const stdItems = getShortcutGroups("standard").flatMap((grp) => grp.items);
    expect(stdItems.some((i) => i.keys.includes("/"))).toBe(false);
    expect(stdItems.some((i) => i.label === "账本全表移动焦点行")).toBe(false);

    const vimItems = getShortcutGroups("vim").flatMap((grp) => grp.items);
    expect(vimItems.some((i) => i.keys.includes("/") && i.label.includes("搜索"))).toBe(true);
    expect(
      vimItems.some(
        (i) => i.label === "账本全表移动焦点行" && i.keys.includes("j") && i.keys.includes("k"),
      ),
    ).toBe(true);
  });

  test("filters shortcut groups by query and returns empty on non-matching term", () => {
    const vimGroups = getShortcutGroups("vim");
    const matched = filterShortcutGroups(vimGroups, "账本全表");
    expect(matched.length).toBe(1);
    expect(matched[0]!.items[0]!.label).toBe("账本全表移动焦点行");

    const pasteMatched = filterShortcutGroups(vimGroups, "⌘⇧ v");
    expect(pasteMatched.length).toBe(1);
    expect(pasteMatched[0]!.items[0]!.label).toBe("粘贴截图并快记一笔");

    expect(filterShortcutGroups(vimGroups, "不存在的快捷键xyz")).toEqual([]);
  });
});

describe("clipboard & quick-entry handoff contract", () => {
  test("readClipboardImageFile returns null gracefully when clipboard API is absent or throws", async () => {
    await withPatchedGlobals(async () => {
      const g = globalThis as Record<string, unknown>;
      delete g.navigator;
      expect(await readClipboardImageFile()).toBe(null);

      g.navigator = {
        clipboard: {
          async read() {
            throw new Error("NotAllowedError");
          },
        },
      };
      expect(await readClipboardImageFile()).toBe(null);

      g.navigator = {
        clipboard: {
          async read() {
            return [{ types: ["text/plain"], async getType() { return new Blob(["hi"]); } }];
          },
        },
      };
      expect(await readClipboardImageFile()).toBe(null);
    });
  });

  test("readClipboardImageFile converts first image/* item to File", async () => {
    await withPatchedGlobals(async () => {
      (globalThis as Record<string, unknown>).navigator = {
        clipboard: {
          async read() {
            return [
              {
                types: ["text/plain", "image/png"],
                async getType() {
                  return new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
                },
              },
            ];
          },
        },
      };
      const file = await readClipboardImageFile();
      expect(file instanceof File).toBe(true);
      expect(file!.type).toBe("image/png");
      expect(file!.name.endsWith(".png")).toBe(true);
    });
  });

  test("triggerPasteQuickEntry dispatches EVENT_OPEN_QUICK_ENTRY when already on /ledger", () => {
    withPatchedGlobals(() => {
      const dispatched: Array<{ type: string; detail: unknown }> = [];
      (globalThis as Record<string, unknown>).window = {
        dispatchEvent(ev: CustomEvent) {
          dispatched.push({ type: ev.type, detail: ev.detail });
          return true;
        },
      };
      const fakeFile = new File(["img"], "receipt.png", { type: "image/png" });
      let navigated = false;
      triggerPasteQuickEntry(fakeFile, true, () => {
        navigated = true;
      });

      expect(navigated).toBe(false);
      expect(dispatched).toEqual([
        {
          type: EVENT_OPEN_QUICK_ENTRY,
          detail: { pastedFile: fakeFile, focusEvidence: true },
        },
      ]);
    });
  });

  test("triggerPasteQuickEntry stashes pending file, sets sessionStorage flags, and navigates from non-ledger routes", () => {
    withPatchedGlobals(() => {
      const g = globalThis as Record<string, unknown>;
      const session = createMemoryStorage();
      const fakeWin: Record<string, unknown> = {
        dispatchEvent() {
          throw new Error("should not dispatch EVENT_OPEN_QUICK_ENTRY off /ledger");
        },
      };
      g.window = fakeWin;
      g.sessionStorage = session;

      const fakeFile = new File(["img"], "receipt.webp", { type: "image/webp" });
      let navigated = false;
      triggerPasteQuickEntry(fakeFile, false, () => {
        navigated = true;
      });

      expect(navigated).toBe(true);
      expect(fakeWin.__yunshuPendingPasteFile).toBe(fakeFile);
      expect(session.getItem("yunshu.openCreate")).toBe("1");
      expect(session.getItem("yunshu.openCreateFocusEvidence")).toBe("1");
    });
  });
});
