import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  /** 数据集切换或原地刷新后 +1，页面据此重新调 Go */
  version: number;
  setDataset: (key: string) => Promise<void>;
  /**
   * 数据在原地被替换（例如从本地快照恢复）后调用：重读工作区信息并 +1 version，
   * 让所有页面重新调 Go。不会 reject——读取失败时保留旧 info，仍然触发重新读取。
   */
  refresh: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [version, setVersion] = useState(0);
  // 最近一次发起的工作区信息读取序号（setDataset / refresh 共用）
  const infoSeq = useRef(0);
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
    const seq = ++infoSeq.current;
    const next = await Workspace.setDataset(key);
    // 与 refresh() 交错时只采纳最后一次发起的读取，旧响应不能覆盖新数据集的信息。
    if (seq === infoSeq.current) setInfo(next);
    setVersion((v) => v + 1);
  }, []);
  const refresh = useCallback(async () => {
    const seq = ++infoSeq.current;
    const next = await Workspace.info().catch(() => null);
    if (next && seq === infoSeq.current) setInfo(next);
    setVersion((v) => v + 1);
  }, []);
  const value = useMemo(() => ({ info, version, setDataset, refresh }), [info, version, setDataset, refresh]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside WorkspaceProvider");
  return ctx;
}
