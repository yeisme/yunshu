import { createContext, useContext } from "react";
import type { WorkspaceInfo } from "./api";

export interface WorkspaceState {
  info: WorkspaceInfo | null;
  /** 数据集切换后 +1，页面据此重新取数 */
  version: number;
  setDataset: (key: string) => Promise<void>;
}

export const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside WorkspaceProvider");
  return ctx;
}
