import { useEffect, useState } from "react";

export type WideCanvasMode = "balanced" | "full";

export interface WorkspaceLayoutPrefs {
  sidebarCollapsed: boolean;
  wideCanvasMode: WideCanvasMode;
  inspectorSideBySide: boolean;
}

export const WORKSPACE_LAYOUT_STORAGE_KEY = "yunshu:workspace-layout-v1";
export const EVENT_WORKSPACE_LAYOUT_CHANGED = "yunshu:workspace-layout-changed";
export const WIDE_SIDE_BY_SIDE_MIN_PX = 1600;

export const DEFAULT_WORKSPACE_LAYOUT_PREFS: WorkspaceLayoutPrefs = {
  sidebarCollapsed: false,
  wideCanvasMode: "balanced",
  inspectorSideBySide: true,
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readWorkspaceLayoutPrefs(storage?: StorageLike | null): WorkspaceLayoutPrefs {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store) return { ...DEFAULT_WORKSPACE_LAYOUT_PREFS };
  try {
    const raw = store.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WORKSPACE_LAYOUT_PREFS };
    const parsed = JSON.parse(raw) as Partial<WorkspaceLayoutPrefs> | null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_WORKSPACE_LAYOUT_PREFS };
    return {
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      wideCanvasMode: parsed.wideCanvasMode === "full" ? "full" : "balanced",
      inspectorSideBySide:
        typeof parsed.inspectorSideBySide === "boolean"
          ? parsed.inspectorSideBySide
          : DEFAULT_WORKSPACE_LAYOUT_PREFS.inspectorSideBySide,
    };
  } catch {
    return { ...DEFAULT_WORKSPACE_LAYOUT_PREFS };
  }
}

export function writeWorkspaceLayoutPrefs(
  patch: Partial<WorkspaceLayoutPrefs>,
  storage?: StorageLike | null,
): WorkspaceLayoutPrefs {
  const current = readWorkspaceLayoutPrefs(storage);
  const next: WorkspaceLayoutPrefs = {
    sidebarCollapsed:
      typeof patch.sidebarCollapsed === "boolean"
        ? patch.sidebarCollapsed
        : current.sidebarCollapsed,
    wideCanvasMode:
      patch.wideCanvasMode === "full" || patch.wideCanvasMode === "balanced"
        ? patch.wideCanvasMode
        : current.wideCanvasMode,
    inspectorSideBySide:
      typeof patch.inspectorSideBySide === "boolean"
        ? patch.inspectorSideBySide
        : current.inspectorSideBySide,
  };
  const store = storage !== undefined ? storage : getDefaultStorage();
  try {
    store?.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式静默忽略
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EVENT_WORKSPACE_LAYOUT_CHANGED, { detail: next }));
  }
  return next;
}

export function useWorkspaceLayoutPrefs(): [
  WorkspaceLayoutPrefs,
  (patch: Partial<WorkspaceLayoutPrefs>) => void,
] {
  const [prefs, setPrefs] = useState<WorkspaceLayoutPrefs>(() => readWorkspaceLayoutPrefs());

  useEffect(() => {
    const sync = () => setPrefs(readWorkspaceLayoutPrefs());
    window.addEventListener(EVENT_WORKSPACE_LAYOUT_CHANGED, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT_WORKSPACE_LAYOUT_CHANGED, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const update = (patch: Partial<WorkspaceLayoutPrefs>) => {
    const next = writeWorkspaceLayoutPrefs(patch);
    setPrefs(next);
  };

  return [prefs, update];
}

export function useWideViewport(minWidthPx = WIDE_SIDE_BY_SIDE_MIN_PX): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= minWidthPx : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia(`(min-width: ${minWidthPx}px)`);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [minWidthPx]);

  return wide;
}

// ---------------------------------------------------------------------------
// 宽屏右侧并排悬浮检视器宽度协调表（零依赖发布订阅，供主画布平滑让位）
// ---------------------------------------------------------------------------
const activeInspectors = new Map<string, number>();
const dockListeners = new Set<() => void>();

export function computeDockedInspectorReservePx(map: ReadonlyMap<string, number> = activeInspectors): number {
  let maxW = 0;
  for (const w of map.values()) {
    if (Number.isFinite(w) && w > maxW) maxW = w;
  }
  // 留出 12px 右侧外距 + 12px 主画布间距 = 24px
  return maxW > 0 ? Math.round(maxW + 24) : 0;
}

export function publishDockedInspectorWidth(id: string, widthPx: number | null): void {
  const prev = activeInspectors.get(id);
  if (widthPx == null || !Number.isFinite(widthPx) || widthPx <= 0) {
    if (!activeInspectors.has(id)) return;
    activeInspectors.delete(id);
  } else {
    const next = Math.round(widthPx);
    if (prev === next) return;
    activeInspectors.set(id, next);
  }
  for (const fn of dockListeners) fn();
}

export function useDockedInspectorReservePx(): number {
  const [reserve, setReserve] = useState(() => computeDockedInspectorReservePx());
  useEffect(() => {
    const sync = () => setReserve(computeDockedInspectorReservePx());
    dockListeners.add(sync);
    sync();
    return () => {
      dockListeners.delete(sync);
    };
  }, []);
  return reserve;
}
