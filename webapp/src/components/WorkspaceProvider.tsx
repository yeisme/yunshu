import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Workspace, type WorkspaceInfo } from "@/lib/api";
import { WorkspaceContext } from "@/lib/workspace";

/** 当前看哪份 mock 数据集（真实快照 / 演示数据）。?dataset=demo 启动时直接切到演示数据集。 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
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
