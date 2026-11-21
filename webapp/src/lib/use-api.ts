import { useCallback, useEffect, useState } from "react";

/** 一次取数的状态。失败时不保留旧数据（ui-contract §1：不显示上次结果）；重取期间保留上一份成功结果。 */
export interface ApiState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

type Dep = string | number | boolean | null;

/** 调一次 src/lib/api.ts；deps 变了或 reload() 就重取。loading 由「请求键 ≠ 已落地键」推出，effect 里不同步 setState。 */
export function useApi<T>(call: () => Promise<T>, deps: readonly Dep[]): ApiState<T> {
  const [tick, setTick] = useState(0);
  const key = JSON.stringify([...deps, tick]);
  const [settled, setSettled] = useState<{ key: string; data: T | null; error: Error | null } | null>(null);
  useEffect(() => {
    let alive = true;
    call().then(
      (data) => alive && setSettled({ key, data, error: null }),
      (error: unknown) => alive && setSettled({ key, data: null, error: error instanceof Error ? error : new Error(String(error)) }),
    );
    return () => {
      alive = false;
    };
    // 依赖由调用方通过 deps 给出（已折进 key）；call 每次渲染都是新闭包，不应触发重取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: settled?.data ?? null, error: settled?.key === key ? settled.error : null, loading: settled?.key !== key, reload };
}
