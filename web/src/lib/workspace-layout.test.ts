import { describe, expect, test } from "bun:test";
import {
  computeDockedInspectorReservePx,
  DEFAULT_WORKSPACE_LAYOUT_PREFS,
  publishDockedInspectorWidth,
  readWorkspaceLayoutPrefs,
  writeWorkspaceLayoutPrefs,
} from "./workspace-layout";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("workspace-layout preferences and inspector docking", () => {
  test("returns defaults on empty or malformed storage", () => {
    const store = memoryStorage();
    expect(readWorkspaceLayoutPrefs(store)).toEqual(DEFAULT_WORKSPACE_LAYOUT_PREFS);
    store.setItem("yunshu:workspace-layout-v1", "{bad-json");
    expect(readWorkspaceLayoutPrefs(store)).toEqual(DEFAULT_WORKSPACE_LAYOUT_PREFS);
  });

  test("persists sidebarCollapsed, wideCanvasMode, and inspectorSideBySide patches", () => {
    const store = memoryStorage();
    const first = writeWorkspaceLayoutPrefs(
      { sidebarCollapsed: true, wideCanvasMode: "full" },
      store,
    );
    expect(first.sidebarCollapsed).toBe(true);
    expect(first.wideCanvasMode).toBe("full");
    expect(first.inspectorSideBySide).toBe(true);

    const second = writeWorkspaceLayoutPrefs({ inspectorSideBySide: false }, store);
    expect(second.sidebarCollapsed).toBe(true);
    expect(second.wideCanvasMode).toBe("full");
    expect(second.inspectorSideBySide).toBe(false);
    expect(readWorkspaceLayoutPrefs(store)).toEqual(second);
  });

  test("computes docked inspector reserve width cleanly across multiple sheets", () => {
    publishDockedInspectorWidth("sheet-a", 448);
    expect(computeDockedInspectorReservePx()).toBe(472);
    publishDockedInspectorWidth("sheet-b", 680);
    expect(computeDockedInspectorReservePx()).toBe(704);
    publishDockedInspectorWidth("sheet-b", null);
    expect(computeDockedInspectorReservePx()).toBe(472);
    publishDockedInspectorWidth("sheet-a", null);
    expect(computeDockedInspectorReservePx()).toBe(0);
  });
});
