import { describe, expect, test } from "bun:test";
import {
  bindingFromKeyboardEvent,
  detectKeymapPlatform,
  findBindingConflict,
  formatKeyBinding,
  formatKeyTokens,
  getDefaultKeyBindings,
  matchesKeyBinding,
  readKeymapConfig,
  resolveEffectiveBindings,
  writeKeymapConfig,
} from "./keymap";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("cross-platform keymap engine", () => {
  test("detects macOS, Windows, and Linux platforms accurately", () => {
    expect(detectKeymapPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", "MacIntel")).toBe("macos");
    expect(detectKeymapPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32")).toBe("windows");
    expect(detectKeymapPlatform("Mozilla/5.0 (X11; Linux x86_64)", "Linux x86_64")).toBe("linux");
  });

  test("avoids Windows browser conflicts on quick-entry, import, and nav 1..7", () => {
    const mac = getDefaultKeyBindings("macos");
    const win = getDefaultKeyBindings("windows");

    expect(formatKeyBinding(mac["open-search"], "macos")).toBe("⌘K");
    expect(formatKeyBinding(win["open-search"], "windows")).toBe("Ctrl+K");

    expect(formatKeyBinding(mac["quick-entry"], "macos")).toBe("⌘N");
    expect(formatKeyBinding(win["quick-entry"], "windows")).toBe("Alt+N");

    expect(formatKeyBinding(mac["import-csv"], "macos")).toBe("⌘I");
    expect(formatKeyBinding(win["import-csv"], "windows")).toBe("Alt+I");

    expect(formatKeyBinding(mac["nav-1"], "macos")).toBe("⌘1");
    expect(formatKeyBinding(win["nav-1"], "windows")).toBe("Alt+1");

    expect(formatKeyTokens(win["toggle-privacy"], "windows")).toEqual(["Ctrl", "Shift", "P"]);
    expect(formatKeyTokens(mac["toggle-sidebar"], "macos")).toEqual(["⌘", "\\"]);
  });

  test("matches keyboard events with Chinese IME physical e.code fallback", () => {
    const win = getDefaultKeyBindings("windows");
    expect(
      matchesKeyBinding({ key: "？", code: "Slash", shiftKey: true }, win["open-shortcuts"], "windows"),
    ).toBe(true);
    expect(
      matchesKeyBinding({ key: "Process", code: "KeyK", ctrlKey: true }, win["open-search"], "windows"),
    ).toBe(true);
    expect(
      matchesKeyBinding({ key: "Process", code: "Backslash", ctrlKey: true }, win["toggle-sidebar"], "windows"),
    ).toBe(true);
    expect(
      matchesKeyBinding({ key: "n", altKey: true }, win["quick-entry"], "windows"),
    ).toBe(true);
    expect(
      matchesKeyBinding({ key: "n", ctrlKey: true }, win["quick-entry"], "windows"),
    ).toBe(false);
  });

  test("detects binding conflicts and validates recorded bindings", () => {
    const bindings = getDefaultKeyBindings("macos");
    const conflict = findBindingConflict(bindings, "toggle-sidebar", { key: "k", mod: true });
    expect(conflict?.id).toBe("open-search");
    expect(findBindingConflict(bindings, "open-search", { key: "k", mod: true })).toBe(null);

    expect(bindingFromKeyboardEvent({ key: "Escape" }, "macos")).toBe("cancel");
    expect(bindingFromKeyboardEvent({ key: "Meta", metaKey: true }, "macos")).toBe(null);
    expect(bindingFromKeyboardEvent({ key: "a" }, "macos")).toBe(null);
    expect(bindingFromKeyboardEvent({ key: "j", metaKey: true, shiftKey: true }, "macos")).toEqual({
      key: "j",
      mod: true,
      shift: true,
    });
  });

  test("persists presets and custom overrides in storage", () => {
    const storage = createMemoryStorage();
    writeKeymapConfig(
      {
        preset: "vim",
        overrides: { "toggle-sidebar": { key: "b", mod: true } },
      },
      storage,
    );
    const loaded = readKeymapConfig(storage);
    expect(loaded.preset).toBe("vim");
    const resolved = resolveEffectiveBindings(loaded, "windows");
    expect(formatKeyBinding(resolved["toggle-sidebar"], "windows")).toBe("Ctrl+B");
  });
});
