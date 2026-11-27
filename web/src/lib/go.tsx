import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Workspace, type WorkspaceInfo } from "@/mygo";
import { logger } from "@/lib/logger";

/** 一次 Go 调用的状态。失败时不保留旧数据（ui-contract §1：不显示上次结果）。 */
export interface GoState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

export function useGo<T>(call: () => Promise<T>, deps: unknown[]): GoState<T> {
  const [state, setState] = useState<{ data: T | null; error: Error | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const started = performance.now();
    setState((s) => ({ ...s, loading: true, error: null }));
    call().then(
      (data) => {
        if (!alive) return;
        const duration = Math.round(performance.now() - started);
        if (duration > 500) {
          logger.warn("rpc", "slow_rpc", `Go 数据读取耗时 ${duration} ms`, { duration_ms: duration });
        }
        setState({ data, error: null, loading: false });
      },
      (error: unknown) => {
        if (!alive) return;
        const err = error instanceof Error ? error : new Error(String(error));
        const duration = Math.round(performance.now() - started);
        logger.error("rpc", "rpc_failed", err.message || "Go 接口调用失败", {
          duration_ms: duration,
          error_code: err.name || "RPC_ERROR",
        });
        setState({ data: null, error: err, loading: false });
      },
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

interface WorkspaceState {
  info: WorkspaceInfo | null;
  /** 数据集切换后 +1，页面据此重新调 Go */
  version: number;
  setDataset: (key: string) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    // ?dataset=demo 启动时直接切到演示数据集（同样经由 Go 的 Workspace.SetDataset）。
    const wanted = new URLSearchParams(location.search).get("dataset");
    const first = wanted ? Workspace.setDataset(wanted) : Workspace.info();
    first.then(
      (i) => {
        setInfo(i);
        if (wanted) setVersion((v) => v + 1);
      },
      () => setInfo(null),
    );
  }, []);
  const setDataset = useCallback(async (key: string) => {
    setInfo(await Workspace.setDataset(key));
    setVersion((v) => v + 1);
  }, []);
  const value = useMemo(() => ({ info, version, setDataset }), [info, version, setDataset]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside WorkspaceProvider");
  return ctx;
}
