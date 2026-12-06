import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Profiles, Workspace, type WorkspaceInfo } from "@/mygo";
import { logger } from "@/lib/logger";

export interface GoState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

type ReadState<T> = Omit<GoState<T>, "reload">;

// A mounted hook can outlive several workspaces. Mask its snapshot during render, before effect cleanup.
export function createScopedRead<T>() {
  const empty: ReadState<T> = { data: null, error: null, loading: true };
  let state = empty;
  let owner: string | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  function publish(next: ReadState<T>) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: (scope: string | null) => owner === scope ? state : empty,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    cancel() { generation++; },
    async load(scope: string, call: () => Promise<T>) {
      if (owner !== scope) state = empty;
      owner = scope;
      const request = ++generation;
      const started = performance.now();
      publish({ ...state, loading: true, error: null });
      try {
        const data = await call();
        if (request !== generation) return;
        const duration = Math.round(performance.now() - started);
        if (duration > 500) logger.warn("rpc", "slow_rpc", "Go 数据读取耗时 " + duration + " ms", { duration_ms: duration });
        publish({ data, error: null, loading: false });
      } catch (reason) {
        if (request !== generation) return;
        const error = reason instanceof Error ? reason : new Error(String(reason));
        logger.error("rpc", "rpc_failed", error.message || "Go 接口调用失败", {
          duration_ms: Math.round(performance.now() - started), error_code: error.name || "RPC_ERROR",
        });
        publish({ data: null, error, loading: false });
      }
    },
  };
}

export function useGo<T>(call: () => Promise<T>, deps: unknown[]): GoState<T> {
  const workspace = useContext(WorkspaceContext);
  const scope = workspace ? workspace.scopeKey : "standalone";
  const [read] = useState(createScopedRead<T>);
  const snapshot = useCallback(() => read.snapshot(scope), [read, scope]);
  const state = useSyncExternalStore(read.subscribe, snapshot, snapshot);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (scope === null) return;
    void read.load(scope, call);
    return read.cancel;
    // The caller supplies the dependencies of its RPC.
  }, [read, scope, ...deps, tick]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return { ...state, reload };
}

interface WorkspaceState {
  info: WorkspaceInfo | null;
  scopeKey: string | null;
  profileId: string | null;
  version: number;
  setDataset: (key: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function workspaceScopeKey(profileId: string, dataset: string, visit: number) {
  return JSON.stringify([profileId, dataset, visit]);
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Pick<WorkspaceState, "info" | "scopeKey" | "version" | "profileId">>({
    info: null, scopeKey: null, version: 0, profileId: null,
  });
  const generation = useRef(0);
  const queue = useRef(Promise.resolve());
  const update = useCallback((dataset?: string) => {
    const visit = ++generation.current;
    setState(last => ({ ...last, info: null, scopeKey: null, profileId: null }));
    // Serialize native mutations as well as publication. An older SetDataset must
    // never finish on the native side after a newer selection was published.
    const task = queue.current.then(async () => {
      if (visit !== generation.current) return;
      const publish = async (read: Promise<WorkspaceInfo>) => {
        const [info, profiles] = await Promise.all([read, Profiles.listProfiles().catch(() => null)]);
        // Older bridges can lack the profiles binding. Each visit still gets an isolated read generation.
        const profileId = profiles?.active_profile_id ?? null;
        if (visit === generation.current) setState({ info, profileId, version: visit,
          scopeKey: workspaceScopeKey(profileId ?? "", info.dataset, visit) });
      };
      if (!dataset) return publish(Workspace.info());
      try {
        await publish(Workspace.setDataset(dataset));
      } catch (error) {
        if (visit === generation.current) await publish(Workspace.info());
        throw error;
      }
    });
    queue.current = task.catch(() => {});
    return task;
  }, []);
  useEffect(() => {
    void update(new URLSearchParams(location.search).get("dataset") || undefined).catch(() => {});
    return () => { generation.current++; };
  }, [update]);
  const refresh = useCallback(() => update().catch(() => {}), [update]);
  const value = useMemo(() => ({ ...state, setDataset: update, refresh }), [state, update, refresh]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside WorkspaceProvider");
  return ctx;
}
