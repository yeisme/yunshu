// 同步冲突的轻量状态层（常驻主包，不引任何标签表）：「接受现状」的本机持久化、未读计数、业务时区时间格式。
// 账本数据一律不在这里改：LWW 合并结果 Go 侧已写入，「接受现状」只记录「我看过、认可现状」。

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
    try {
      f = new Intl.DateTimeFormat("en-CA", { ...opts, timeZone });
    } catch {
      f = new Intl.DateTimeFormat("en-CA", opts);
    }
    dtfCache.set(timeZone, f);
  }
  return f;
}

/**
 * RFC 3339 → 业务时区的「YYYY-MM-DD HH:mm」（short 去掉年份）。
 * Go 侧冲突时间戳是 UTC（…Z），不能像 timeHM 那样直接截字符串，否则北京时间 09:22 会显示成 01:22。
 */
export function formatInstant(iso: string, timeZone = "Asia/Shanghai"): { full: string; short: string; time: string } {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return { full: iso, short: iso, time: iso };
  const parts = Object.fromEntries(dtf(timeZone).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  const full = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  return { full, short: full.slice(5), time: full.slice(11) };
}

export const CONFLICT_ACK_STORAGE_KEY = "yunshu.sync.conflictAcks.v1";
/** 最多记多少条已接受（按接受时间保留最新的），避免长年累积 */
export const CONFLICT_ACK_LIMIT = 2000;

export type ConflictAcks = Readonly<Record<string, string>>;

export interface ConflictAckState {
  /** conflict_id → 接受时间（RFC 3339） */
  acks: ConflictAcks;
  /** 是否真的写进了本机存储（隐私模式 / 配额满时为 false：只在本次打开期间有效） */
  persistent: boolean;
}

export interface ConflictAckStore {
  getState(): ConflictAckState;
  subscribe(listener: () => void): () => void;
  accept(ids: readonly string[], at: string): void;
  unaccept(id: string): void;
  /** 其他窗口改了存储（storage 事件）时重新读一遍 */
  reload(): void;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const asObject = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** 容错解析：结构不对、JSON 坏掉都当作「没有接受记录」，不抛错 */
export function parseConflictAcks(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const accepted = asObject(asObject(JSON.parse(raw) as unknown)?.accepted);
    if (!accepted) return {};
    const out: Record<string, string> = {};
    for (const [id, at] of Object.entries(accepted)) {
      if (id && typeof at === "string" && at) out[id] = at;
    }
    return out;
  } catch {
    return {};
  }
}

function capAcks(acks: Record<string, string>): Record<string, string> {
  const entries = Object.entries(acks);
  if (entries.length <= CONFLICT_ACK_LIMIT) return acks;
  entries.sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0));
  return Object.fromEntries(entries.slice(0, CONFLICT_ACK_LIMIT));
}

export function createConflictAckStore(storage: StorageLike | null): ConflictAckStore {
  const read = (): Record<string, string> => {
    if (!storage) return {};
    try {
      return parseConflictAcks(storage.getItem(CONFLICT_ACK_STORAGE_KEY));
    } catch {
      return {};
    }
  };
  let state: ConflictAckState = { acks: read(), persistent: storage != null };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  const commit = (next: Record<string, string>) => {
    const capped = capAcks(next);
    let persistent = false;
    if (storage) {
      try {
        storage.setItem(CONFLICT_ACK_STORAGE_KEY, JSON.stringify({ v: 1, accepted: capped }));
        persistent = true;
      } catch {
        persistent = false;
      }
    }
    state = { acks: capped, persistent };
    emit();
  };
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accept(ids, at) {
      const fresh = ids.filter((id) => id && !state.acks[id]);
      if (fresh.length === 0) return;
      const next: Record<string, string> = { ...state.acks };
      for (const id of fresh) next[id] = at;
      commit(next);
    },
    unaccept(id) {
      if (!state.acks[id]) return;
      const next: Record<string, string> = { ...state.acks };
      delete next[id];
      commit(next);
    },
    reload() {
      state = { acks: read(), persistent: state.persistent };
      emit();
    },
  };
}

/** 未读 = 还没「接受现状」的冲突 */
export function countUnread(records: readonly { conflict_id: string }[], acks: ConflictAcks): number {
  let n = 0;
  for (const r of records) if (!acks[r.conflict_id]) n++;
  return n;
}
