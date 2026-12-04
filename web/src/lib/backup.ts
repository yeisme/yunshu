import type { StoreBackupRecord, StoreVerifyResult } from "@/mygo";

/**
 * Pure presentation helpers for local SQLite snapshots (`Store.*` bindings in `@/mygo`).
 * No runtime access here: BackupSection owns the calls, this module only shapes what they return.
 */

/** Snapshot kinds reported by `Store.ListBackups` (internal/store/backup_manage.go). */
export type BackupKind = "manual" | "pre_restore" | "migration";

const KIND_LABEL: Record<BackupKind, string> = {
  manual: "手动快照",
  pre_restore: "恢复前留存",
  migration: "迁移前快照",
};

export function isBackupKind(kind: unknown): kind is BackupKind {
  return typeof kind === "string" && Object.hasOwn(KIND_LABEL, kind);
}

/**
 * Chinese label for a snapshot kind. `kind` comes from a directory scan on the Go side, so an
 * unknown value falls back to a neutral「快照」 instead of being guessed (or echoing `toString`).
 */
export function backupKindLabel(kind: string | null | undefined): string {
  return isBackupKind(kind) ? KIND_LABEL[kind] : "快照";
}

const SIZE_UNITS: ReadonlyArray<readonly [unit: string, digits: number]> = [
  ["B", 0],
  ["KB", 1],
  ["MB", 2],
  ["GB", 2],
  ["TB", 2],
];

/**
 * File size in binary units, the way Finder / `ls -lh` users read it:
 * 512 → "512 B", 1536 → "1.5 KB", 196608 → "192.0 KB", 5242880 → "5.00 MB".
 * Promotion happens after rounding, so 1048575 B reads "1.00 MB" rather than "1024.0 KB".
 * Unknown, negative or non-finite sizes read "—" rather than a fake "0 B".
 */
export function formatBackupSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  let value = bytes;
  for (const [index, [unit, digits]] of SIZE_UNITS.entries()) {
    const shown = value.toFixed(digits);
    if (Number(shown) < 1024 || index === SIZE_UNITS.length - 1) return `${shown} ${unit}`;
    value /= 1024;
  }
  return "—";
}

/**
 * Short SHA-256 fingerprint (default 8 hex digits, lower-cased) for visual cross-checking against
 * the manifest. Accepts an optional `sha256:` prefix; anything that is not hex reads "—".
 */
export function shortSha256(sha: string | null | undefined, length = 8): string {
  const hex = (sha ?? "").trim().replace(/^sha256:/i, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(hex)) return "—";
  return hex.slice(0, Math.max(1, Math.trunc(length) || 8));
}

/** Domain tables surfaced on each snapshot, in display order. */
export type RowCountKey = "ledger_entries" | "subscriptions" | "goals" | "accounts" | "classification_rule";

/**
 * `tables` lists the physical SQLite tables that hold each domain. Accounts live in the canonical
 * `account` table plus the legacy `ledger_accounts` mirror (internal/store/normalize.go reads the
 * union), so the largest of them is shown: exact before and after the v3 migration, never summed
 * twice.
 */
const KEY_TABLES: ReadonlyArray<{ key: RowCountKey; label: string; tables: readonly string[] }> = [
  { key: "ledger_entries", label: "账目", tables: ["ledger_entries"] },
  { key: "subscriptions", label: "订阅", tables: ["subscriptions"] },
  { key: "goals", label: "目标", tables: ["goals"] },
  { key: "accounts", label: "账户", tables: ["accounts", "account", "ledger_accounts"] },
  { key: "classification_rule", label: "规则", tables: ["classification_rule"] },
];

const countFmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

export interface RowCountChip {
  key: RowCountKey;
  label: string;
  count: number;
  /** Grouped count, e.g. "1,234" */
  countText: string;
  /** e.g. "账目 1,234" */
  text: string;
}

export interface RowCountSummary {
  /** Highlighted domain tables present in the snapshot (zero counts included: an empty table is a fact). */
  chips: RowCountChip[];
  /** Valid tables in the snapshot, highlighted or not. */
  tableCount: number;
  /** Rows across every valid table. */
  totalRows: number;
  /** Valid tables not represented by a chip (audit_events, lineage_records, …). */
  otherTableCount: number;
  /** Rows in those non-highlighted tables. */
  otherRows: number;
  /** One-line plain text for aria-labels and live regions; "" when there is nothing to highlight. */
  text: string;
}

const isRowCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * Condenses a snapshot's per-table `row_counts` (and canonical `domain_counts` when available)
 * into the handful of numbers a person checks before overwriting their ledger. Malformed entries
 * (negative, fractional, non-numeric) are ignored, not coerced; a missing domain/table produces no
 * chip rather than a misleading 0.
 */
export function summarizeRowCounts(
  rowCounts: Record<string, number> | null | undefined,
  domainCounts?: Record<string, number> | null,
): RowCountSummary {
  const valid = new Map<string, number>();
  if (rowCounts && typeof rowCounts === "object") {
    for (const [table, count] of Object.entries(rowCounts)) {
      if (isRowCount(count)) valid.set(table, count);
    }
  }

  const validDomains = new Map<string, number>();
  if (domainCounts && typeof domainCounts === "object") {
    for (const [domain, count] of Object.entries(domainCounts)) {
      if (isRowCount(count)) validDomains.set(domain, count);
    }
  }

  const hasDomainCounts = validDomains.size > 0;
  const chips: RowCountChip[] = [];
  const consumed = new Set<string>();
  for (const { key, label, tables } of KEY_TABLES) {
    const present = tables.filter((table) => valid.has(table));
    let count: number | undefined;
    if (hasDomainCounts) {
      if (validDomains.has(key)) {
        count = validDomains.get(key);
      }
    } else if (present.length > 0) {
      count = Math.max(...present.map((table) => valid.get(table) ?? 0));
    }
    if (count === undefined) continue;
    for (const table of present) consumed.add(table);
    const countText = countFmt.format(count);
    chips.push({ key, label, count, countText, text: `${label} ${countText}` });
  }

  let totalRows = 0;
  let otherRows = 0;
  for (const [table, count] of valid) {
    totalRows += count;
    if (!consumed.has(table)) otherRows += count;
  }

  return {
    chips,
    tableCount: valid.size,
    totalRows,
    otherTableCount: valid.size - consumed.size,
    otherRows,
    text: chips.map((chip) => chip.text).join(" · "),
  };
}

/** Whether a SQLite PRAGMA check string reports a clean result. */
export function isCheckOk(value: string | null | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "ok";
}

export interface VerifyCheckRow {
  key: "integrity_check" | "foreign_key_check" | "sha256";
  label: string;
  value: string;
  ok: boolean;
}

/**
 * The three checks a verification result is judged by. The SHA-256 row compares the digest just
 * computed against the snapshot's manifest when the record is known; without one it can only
 * report that a digest was produced.
 */
export function verifyCheckRows(
  result: Pick<StoreVerifyResult, "integrity_check" | "foreign_key_check" | "sha256" | "sha256_prefix">,
  record?: Pick<StoreBackupRecord, "sha256"> | null,
): VerifyCheckRow[] {
  const prefix = shortSha256(result.sha256_prefix || result.sha256);
  const digest = (result.sha256 ?? "").trim().toLowerCase();
  const expected = (record?.sha256 ?? "").trim().toLowerCase();
  const shaOk = prefix !== "—" && (expected === "" || digest === "" || digest === expected);
  return [
    { key: "integrity_check", label: "integrity_check", value: result.integrity_check || "—", ok: isCheckOk(result.integrity_check) },
    { key: "foreign_key_check", label: "foreign_key_check", value: result.foreign_key_check || "—", ok: isCheckOk(result.foreign_key_check) },
    {
      key: "sha256",
      label: "SHA-256",
      value: expected && digest && digest !== expected ? `${prefix}（与清单不一致）` : prefix,
      ok: shaOk,
    },
  ];
}

/** Grouped integer for counts shown next to row-count chips ("1,234"). */
export function formatRowCount(count: number): string {
  return countFmt.format(count);
}

const shanghaiDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Epoch ms of the Asia/Shanghai calendar day containing `at`, built from parts (no locale layout assumed). */
function shanghaiDayStart(at: number): number {
  const parts = shanghaiDay.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"));
}

const shanghaiMinute = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * "MM-DD HH:mm" on the Asia/Shanghai clock. Go stamps snapshots with a +08:00 offset while the
 * browser preview stamps UTC; formatting the instant (instead of slicing the string) keeps both
 * readings identical. Unparseable input reads "—".
 */
export function formatBackupTime(iso: string | null | undefined): string {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return "—";
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    shanghaiMinute.formatToParts(at).find((p) => p.type === type)?.value ?? "";
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

/**
 * Whole Asia/Shanghai calendar days between a snapshot and `now` (0 = same day). Null when either
 * timestamp is unparseable or the snapshot is dated after `now`.
 */
export function backupAgeDays(createdAt: string | null | undefined, now: string | Date): number | null {
  const created = Date.parse(createdAt ?? "");
  const current = typeof now === "string" ? Date.parse(now) : now.getTime();
  if (!Number.isFinite(created) || !Number.isFinite(current) || created > current) return null;
  return Math.round((shanghaiDayStart(current) - shanghaiDayStart(created)) / 86_400_000);
}

/**
 * Relative age of a snapshot on Asia/Shanghai calendar days (the ledger's business timezone):
 * "今天" / "昨天" / "3 天前". Returns null when the age is unknown or in the future, so callers
 * fall back to the absolute time instead of printing "明天".
 */
export function backupAgeLabel(createdAt: string | null | undefined, now: string | Date): string | null {
  const days = backupAgeDays(createdAt, now);
  if (days == null) return null;
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  return `${days} 天前`;
}

/** Most recent snapshot by `created_at`, without trusting list order; unparseable stamps sort last. */
export function newestBackup<T extends Pick<StoreBackupRecord, "created_at">>(records: readonly T[]): T | null {
  let best: T | null = null;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const record of records) {
    const at = Date.parse(record.created_at);
    const key = Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
    if (best == null || key > bestAt) {
      best = record;
      bestAt = key;
    }
  }
  return best;
}

/** Writes (backup / restore) are only allowed against the real ledger; every other dataset is read-only. */
export type BackupMode = "real" | "demo";

export function backupModeOf(dataset: string | null | undefined): BackupMode {
  return dataset === "real" ? "real" : "demo";
}

export const DEMO_READ_ONLY_NOTICE = "当前为演示数据模式（只读）— 切换至真实账本后可执行本地快照写入与恢复";

/** Snapshots older than this many days turn the protection verdict into a nudge. */
export const BACKUP_STALE_DAYS = 7;

export interface BackupProtection {
  tone: "positive" | "warning" | "info";
  title: string;
  detail: string;
}

/**
 * One-line "am I protected?" verdict shown above the snapshot list, in the spirit of a finance app
 * answering the question before showing the table.
 */
export function backupProtection(
  records: readonly Pick<StoreBackupRecord, "created_at">[],
  mode: BackupMode,
  now: string | Date,
): BackupProtection {
  if (mode === "demo") {
    return {
      tone: "info",
      title: DEMO_READ_ONLY_NOTICE,
      detail: records.length > 0
        ? "仍可校验演示快照；立即备份与恢复写入已停用。"
        : "演示数据集不包含本地快照；立即备份与恢复写入已停用。",
    };
  }
  const latest = newestBackup(records);
  if (!latest) {
    return { tone: "warning", title: "还没有本地快照", detail: "立即备份一次，为当前账本建立第一个恢复点。" };
  }
  const days = backupAgeDays(latest.created_at, now);
  const age = backupAgeLabel(latest.created_at, now);
  const when = `${formatBackupTime(latest.created_at)}${age ? `（${age}）` : ""}`;
  if (days != null && days > BACKUP_STALE_DAYS) {
    return {
      tone: "warning",
      title: `最近一次快照已是 ${age}`,
      detail: `上次 ${when}；超过 ${BACKUP_STALE_DAYS} 天未备份，建议立即备份以缩小可能丢失的范围。`,
    };
  }
  return {
    tone: "positive",
    title: "已有本地恢复点",
    detail: `最近一次 ${when} · 共 ${records.length} 份快照`,
  };
}
