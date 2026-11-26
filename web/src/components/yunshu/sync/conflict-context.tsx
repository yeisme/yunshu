import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Sync, type ConflictRecord } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import {
  CONFLICT_ACK_STORAGE_KEY,
  countUnread,
  createConflictAckStore,
  type ConflictAcks,
  type ConflictAckStore,
} from "./conflict-store";

/** 定时巡检：Sync.Conflicts 只读本地 SQLite，前台每 60s 刷新一次 */
export const CONFLICT_POLL_MS = 60_000;
/** 切回前台 / 窗口获得焦点时，距上次刷新超过 15s 就立即刷新 */
const WAKE_STALE_MS = 15_000;

/** idle：工作区信息还没到；demo：演示数据集不参与同步（Go 侧固定返回 []） */
export type ConflictPhase = "idle" | "loading" | "ready" | "error" | "demo";

export interface SelfDevice {
  id: string | null;
  name: string | null;
  /** Sync.Status 读取失败：无法判断哪一侧是本机，只显示设备编号 */
  unknown: boolean;
}

export interface SyncConflictsValue {
  phase: ConflictPhase;
  records: ConflictRecord[];
  error: string | null;
  acks: ConflictAcks;
  persistent: boolean;
  unreadCount: number;
  totalCount: number;
  self: SelfDevice;
  timeZone: string;
  lastCheckedAt: string | null;
  refresh: () => void;
  accept: (ids: readonly string[]) => void;
  markUnread: (id: string) => void;
  reviewOpen: boolean;
  openReview: () => void;
  closeReview: () => void;
}

const Ctx = createContext<SyncConflictsValue | null>(null);

let sharedAckStore: ConflictAckStore | null = null;
function ackStore(): ConflictAckStore {
  if (!sharedAckStore) {
    let storage: Storage | null = null;
    try {
      storage = typeof window !== "undefined" ? window.localStorage : null;
    } catch {
      storage = null;
    }
    sharedAckStore = createConflictAckStore(storage);
  }
  return sharedAckStore;
}

/**
 * 同步冲突状态源：读 Go 绑定 Sync.Conflicts（逐字段 LWW 合并记录）与 Sync.Status（本机设备），
 * 定时巡检未读数，管理审阅抽屉开关；「接受现状」写本机 localStorage，不改账本。
 */
export function SyncConflictsProvider({ children }: { children: ReactNode }) {
  const { info, version } = useWorkspace();
  const dataset = info?.dataset ?? null;
  const timeZone = info?.timezone || "Asia/Shanghai";
  const store = ackStore();
  const ackState = useSyncExternalStore(store.subscribe, store.getState, store.getState);

  const [phase, setPhase] = useState<ConflictPhase>("idle");
  const [records, setRecords] = useState<ConflictRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [self, setSelf] = useState<SelfDevice>({ id: null, name: null, unknown: false });
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const seqRef = useRef(0);
  const lastLoadRef = useRef(0);
  const seenRef = useRef<Set<string> | null>(null);
  const acksRef = useRef(ackState.acks);
  acksRef.current = ackState.acks;
  const datasetRef = useRef(dataset);
  datasetRef.current = dataset;

  const load = useCallback(
    async (withStatus: boolean) => {
      if (!dataset) return;
      const seq = ++seqRef.current;
      lastLoadRef.current = Date.now();
      if (dataset === "demo") {
        setRecords([]);
        setError(null);
        setSelf({ id: null, name: null, unknown: false });
        setPhase("demo");
        return;
      }
      setPhase((p) => (p === "ready" ? p : "loading"));
      if (withStatus) {
        Sync.status().then(
          (st) => {
            if (datasetRef.current !== dataset) return;
            setSelf({ id: st.device_id || null, name: st.device_name || null, unknown: !st.device_id });
          },
          () => {
            if (datasetRef.current !== dataset) return;
            setSelf({ id: null, name: null, unknown: true });
          },
        );
      }
      try {
        const list = await Sync.conflicts();
        if (seq !== seqRef.current) return;
        const next = Array.isArray(list) ? list : [];
        const seen = seenRef.current;
        if (seen) {
          const fresh = next.filter((r) => !seen.has(r.conflict_id) && !acksRef.current[r.conflict_id]).length;
          if (fresh > 0) setAnnouncement(`巡检发现 ${fresh} 条新的同步冲突，可在设置的同步区审阅`);
        }
        seenRef.current = new Set(next.map((r) => r.conflict_id));
        setRecords(next);
        setError(null);
        setPhase("ready");
        setLastCheckedAt(new Date().toISOString());
      } catch (e) {
        if (seq !== seqRef.current) return;
        // ui-contract §1：读取失败不保留上一次的结果
        setRecords([]);
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      }
    },
    [dataset],
  );

  // 数据集切换（含首次拿到工作区信息）：重置「已见」集合，首轮不播报
  useEffect(() => {
    seenRef.current = null;
    void load(true);
  }, [load, version]);

  // 定时巡检 + 回到前台补刷
  useEffect(() => {
    if (!dataset || dataset === "demo") return;
    const tick = () => {
      if (document.visibilityState === "visible") void load(false);
    };
    const wake = () => {
      if (document.visibilityState === "visible" && Date.now() - lastLoadRef.current > WAKE_STALE_MS) void load(false);
    };
    const timer = window.setInterval(tick, CONFLICT_POLL_MS);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [dataset, load]);

  // 其他窗口改了「接受现状」
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === CONFLICT_ACK_STORAGE_KEY) store.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [store]);

  const accept = useCallback((ids: readonly string[]) => store.accept(ids, new Date().toISOString()), [store]);
  const markUnread = useCallback((id: string) => store.unaccept(id), [store]);
  const refresh = useCallback(() => void load(true), [load]);
  const openReview = useCallback(() => setReviewOpen(true), []);
  const closeReview = useCallback(() => setReviewOpen(false), []);

  const unreadCount = phase === "ready" ? countUnread(records, ackState.acks) : 0;
  const value = useMemo<SyncConflictsValue>(
    () => ({
      phase,
      records,
      error,
      acks: ackState.acks,
      persistent: ackState.persistent,
      unreadCount,
      totalCount: phase === "ready" ? records.length : 0,
      self,
      timeZone,
      lastCheckedAt,
      refresh,
      accept,
      markUnread,
      reviewOpen,
      openReview,
      closeReview,
    }),
    [phase, records, error, ackState, unreadCount, self, timeZone, lastCheckedAt, refresh, accept, markUnread, reviewOpen, openReview, closeReview],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="sync-conflicts-live">
        {announcement}
      </div>
    </Ctx.Provider>
  );
}

export function useSyncConflicts(): SyncConflictsValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useSyncConflicts outside SyncConflictsProvider");
  return ctx;
}
