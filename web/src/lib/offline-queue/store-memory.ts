import type { MetaKey, QueueRecordV1, QueueStore, StoredKey } from "./types";

/**
 * 纯内存 `QueueStore`：单测默认实现（不新增 `fake-indexeddb` 依赖）。
 *
 * 语义与 `store-idb.ts` 完全一致：记录按 `created_at` 升序返回，`meta` / `keys` 分表隔离，
 * 所有写操作都被克隆，避免调用方持有内部对象引用后意外改动。
 */
export class MemoryQueueStore implements QueueStore {
  readonly kind = "memory" as const;
  private records = new Map<string, QueueRecordV1>();
  private meta = new Map<MetaKey, unknown>();
  private keys = new Map<string, StoredKey>();
  private opened = false;

  async open(): Promise<void> {
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  /** 测试辅助：观察是否已打开。 */
  isOpen(): boolean {
    return this.opened;
  }

  async count(): Promise<number> {
    return this.records.size;
  }

  async put(record: QueueRecordV1): Promise<void> {
    this.records.set(record.id, cloneRecord(record));
  }

  async get(id: string): Promise<QueueRecordV1 | null> {
    const found = this.records.get(id);
    return found ? cloneRecord(found) : null;
  }

  async all(): Promise<QueueRecordV1[]> {
    return [...this.records.values()].map(cloneRecord).sort(byCreatedAt);
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id);
  }

  async clearRecords(): Promise<void> {
    this.records.clear();
  }

  async getMeta<T = unknown>(key: MetaKey): Promise<T | null> {
    if (!this.meta.has(key)) return null;
    return structuredClone(this.meta.get(key)) as T;
  }

  async setMeta(key: MetaKey, value: unknown): Promise<void> {
    this.meta.set(key, structuredClone(value));
  }

  async deleteMeta(key: MetaKey): Promise<void> {
    this.meta.delete(key);
  }

  async getKey(id: string): Promise<StoredKey | null> {
    const found = this.keys.get(id);
    return found ? { ...found } : null;
  }

  async putKey(entry: StoredKey): Promise<void> {
    this.keys.set(entry.id, { ...entry });
  }

  async deleteKeys(): Promise<void> {
    this.keys.clear();
  }
}

function byCreatedAt(a: QueueRecordV1, b: QueueRecordV1): number {
  return a.created_at - b.created_at || a.id.localeCompare(b.id);
}

function cloneRecord(record: QueueRecordV1): QueueRecordV1 {
  return {
    ...record,
    iv: new Uint8Array(record.iv),
    ct: record.ct.slice(0),
    hint: { ...record.hint },
  };
}
