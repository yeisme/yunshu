import { describe, expect, test } from "bun:test";
import {
  BACKUP_STALE_DAYS,
  DEMO_READ_ONLY_NOTICE,
  backupAgeDays,
  backupAgeLabel,
  backupKindLabel,
  backupModeOf,
  backupProtection,
  formatBackupSize,
  formatBackupTime,
  formatRowCount,
  isBackupKind,
  isCheckOk,
  newestBackup,
  shortSha256,
  summarizeRowCounts,
  verifyCheckRows,
} from "./backup";

const SHA = "7f4e9c2b1a8d0e5f6c3b2a1908f7e6d5c4b3a29180f7e6d5c4b3a29180f7e6d5";

describe("formatBackupSize", () => {
  test("bytes below 1 KB stay whole", () => {
    expect(formatBackupSize(0)).toBe("0 B");
    expect(formatBackupSize(512)).toBe("512 B");
    expect(formatBackupSize(1023)).toBe("1023 B");
  });

  test("KB keeps one decimal, MB and GB keep two", () => {
    expect(formatBackupSize(1024)).toBe("1.0 KB");
    expect(formatBackupSize(1536)).toBe("1.5 KB");
    expect(formatBackupSize(196608)).toBe("192.0 KB");
    expect(formatBackupSize(5 * 1024 * 1024)).toBe("5.00 MB");
    expect(formatBackupSize(3 * 1024 ** 3)).toBe("3.00 GB");
  });

  test("promotes after rounding instead of printing 1024.0", () => {
    expect(formatBackupSize(1023.6)).toBe("1.0 KB");
    expect(formatBackupSize(1024 * 1024 - 1)).toBe("1.00 MB");
  });

  test("unknown sizes read as a dash, never a fake zero", () => {
    expect(formatBackupSize(null)).toBe("—");
    expect(formatBackupSize(undefined)).toBe("—");
    expect(formatBackupSize(-1)).toBe("—");
    expect(formatBackupSize(Number.NaN)).toBe("—");
    expect(formatBackupSize(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("backupKindLabel", () => {
  test("labels the three Go snapshot kinds", () => {
    expect(backupKindLabel("manual")).toBe("手动快照");
    expect(backupKindLabel("pre_restore")).toBe("恢复前留存");
    expect(backupKindLabel("migration")).toBe("迁移前快照");
  });

  test("unknown or prototype keys fall back to a neutral label", () => {
    expect(backupKindLabel("nightly")).toBe("快照");
    expect(backupKindLabel("")).toBe("快照");
    expect(backupKindLabel(null)).toBe("快照");
    expect(backupKindLabel(undefined)).toBe("快照");
    expect(backupKindLabel("toString")).toBe("快照");
    expect(isBackupKind("constructor")).toBe(false);
    expect(isBackupKind("pre_restore")).toBe(true);
    expect(isBackupKind(42)).toBe(false);
  });
});

describe("shortSha256", () => {
  test("takes the first 8 hex digits by default", () => {
    expect(shortSha256(SHA)).toBe("7f4e9c2b");
    expect(shortSha256(SHA, 12)).toBe("7f4e9c2b1a8d");
  });

  test("normalizes case, whitespace and the sha256: prefix", () => {
    expect(shortSha256("  7F4E9C2B1A8D  ")).toBe("7f4e9c2b");
    expect(shortSha256("sha256:9d8c7b6a5f4e3d2c1b0a")).toBe("9d8c7b6a");
  });

  test("short digests are returned whole", () => {
    expect(shortSha256("abc")).toBe("abc");
  });

  test("missing or non-hex input reads as a dash", () => {
    expect(shortSha256("")).toBe("—");
    expect(shortSha256(null)).toBe("—");
    expect(shortSha256(undefined)).toBe("—");
    expect(shortSha256("not-a-digest")).toBe("—");
    expect(shortSha256("sha256:")).toBe("—");
  });

  test("degenerate lengths fall back to sensible bounds", () => {
    expect(shortSha256(SHA, 0)).toBe("7f4e9c2b");
    expect(shortSha256(SHA, -3)).toBe("7");
    expect(shortSha256(SHA, Number.NaN)).toBe("7f4e9c2b");
  });
});

describe("summarizeRowCounts", () => {
  test("highlights key domain tables in a fixed order and counts the rest", () => {
    const summary = summarizeRowCounts({
      audit_events: 48,
      classification_rule: 6,
      ledger_accounts: 4,
      ledger_entries: 42,
    });
    expect(summary.chips.map((chip) => chip.text)).toEqual(["账目 42", "账户 4", "规则 6"]);
    expect(summary.chips.map((chip) => chip.key)).toEqual(["ledger_entries", "accounts", "classification_rule"]);
    expect(summary.tableCount).toBe(4);
    expect(summary.totalRows).toBe(100);
    expect(summary.otherTableCount).toBe(1);
    expect(summary.otherRows).toBe(48);
    expect(summary.text).toBe("账目 42 · 账户 4 · 规则 6");
  });

  test("covers all five domains and keeps real zeros", () => {
    const summary = summarizeRowCounts({
      ledger_entries: 1234,
      subscriptions: 3,
      goals: 0,
      account: 5,
      classification_rule: 2,
    });
    expect(summary.text).toBe("账目 1,234 · 订阅 3 · 目标 0 · 账户 5 · 规则 2");
    expect(summary.otherTableCount).toBe(0);
  });

  test("canonical and legacy account tables are not double-counted", () => {
    const summary = summarizeRowCounts({ account: 5, ledger_accounts: 4, audit_events: 9 });
    expect(summary.chips).toEqual([{ key: "accounts", label: "账户", count: 5, countText: "5", text: "账户 5" }]);
    expect(summary.tableCount).toBe(3);
    expect(summary.otherTableCount).toBe(1);
    expect(summary.totalRows).toBe(18);
    // The legacy mirror is consumed by the 账户 chip, so it must not leak into "other rows".
    expect(summary.otherRows).toBe(9);
  });

  test("malformed counts are ignored rather than coerced", () => {
    const summary = summarizeRowCounts({
      ledger_entries: -1,
      goals: 2.5,
      subscriptions: Number.NaN,
      audit_events: 7,
      accounts: "3" as unknown as number,
    });
    expect(summary.chips).toEqual([]);
    expect(summary.tableCount).toBe(1);
    expect(summary.totalRows).toBe(7);
    expect(summary.text).toBe("");
  });

  test("missing row_counts yield an empty summary", () => {
    const empty = { chips: [], tableCount: 0, totalRows: 0, otherTableCount: 0, otherRows: 0, text: "" };
    expect(summarizeRowCounts(null)).toEqual(empty);
    expect(summarizeRowCounts(undefined)).toEqual(empty);
    expect(summarizeRowCounts({})).toEqual(empty);
  });

  test("prefers domainCounts for highlighted chips while preserving rowCounts totals", () => {
    const summary = summarizeRowCounts(
      {
        audit_events: 48,
        account: 3,
        ledger_accounts: 99,
        ledger_entries: 12,
        classification_rule: 2,
      },
      {
        ledger_entries: 42,
        subscriptions: 1,
        goals: 0,
        accounts: 5,
        classification_rule: 6,
        attachments: 9,
      },
    );
    expect(summary.chips.map((chip) => chip.text)).toEqual([
      "账目 42",
      "订阅 1",
      "目标 0",
      "账户 5",
      "规则 6",
    ]);
    expect(summary.tableCount).toBe(5);
    expect(summary.totalRows).toBe(48 + 3 + 99 + 12 + 2);
    expect(summary.otherTableCount).toBe(1);
    expect(summary.otherRows).toBe(48);
  });

  test("falls back to KEY_TABLES heuristic when domainCounts is omitted, empty, or malformed", () => {
    const rowCounts = { ledger_entries: 10, account: 2, audit_events: 5 };
    const expected = summarizeRowCounts(rowCounts);
    expect(summarizeRowCounts(rowCounts, null)).toEqual(expected);
    expect(summarizeRowCounts(rowCounts, {})).toEqual(expected);
    expect(summarizeRowCounts(rowCounts, { ledger_entries: -1, accounts: Number.NaN })).toEqual(expected);
  });
});

describe("verifyCheckRows", () => {
  const clean = { integrity_check: "ok", foreign_key_check: "ok", sha256: SHA, sha256_prefix: "7f4e9c2b" };

  test("a clean result passes all three checks", () => {
    expect(verifyCheckRows(clean, { sha256: SHA })).toEqual([
      { key: "integrity_check", label: "integrity_check", value: "ok", ok: true },
      { key: "foreign_key_check", label: "foreign_key_check", value: "ok", ok: true },
      { key: "sha256", label: "SHA-256", value: "7f4e9c2b", ok: true },
    ]);
  });

  test("PRAGMA output other than ok fails that row only", () => {
    const rows = verifyCheckRows({ ...clean, foreign_key_check: "ledger_entries row 12 → accounts" });
    expect(rows.map((row) => row.ok)).toEqual([true, false, true]);
    expect(rows[1]?.value).toBe("ledger_entries row 12 → accounts");
  });

  test("a digest that differs from the manifest is flagged", () => {
    const rows = verifyCheckRows(clean, { sha256: "0".repeat(64) });
    expect(rows[2]).toEqual({ key: "sha256", label: "SHA-256", value: "7f4e9c2b（与清单不一致）", ok: false });
  });

  test("missing values read as a dash and fail", () => {
    const rows = verifyCheckRows({ integrity_check: "", foreign_key_check: "", sha256: "", sha256_prefix: "" });
    expect(rows.map((row) => [row.value, row.ok])).toEqual([["—", false], ["—", false], ["—", false]]);
  });

  test("isCheckOk tolerates case and whitespace only", () => {
    expect(isCheckOk(" OK ")).toBe(true);
    expect(isCheckOk("ok, 1 warning")).toBe(false);
    expect(isCheckOk(null)).toBe(false);
  });
});

describe("backupAgeLabel", () => {
  const now = "2026-11-28T20:00:00+08:00";

  test("counts Asia/Shanghai calendar days", () => {
    expect(backupAgeLabel("2026-11-28T09:30:00+08:00", now)).toBe("今天");
    expect(backupAgeLabel("2026-11-27T23:59:00+08:00", now)).toBe("昨天");
    expect(backupAgeLabel("2026-11-20T14:15:00+08:00", now)).toBe("8 天前");
    expect(backupAgeDays("2026-11-20T14:15:00+08:00", now)).toBe(8);
  });

  test("UTC timestamps are bucketed by the Shanghai day, not the UTC day", () => {
    // 2026-11-27T16:30Z is 00:30 on the 28th in Shanghai.
    expect(backupAgeLabel("2026-11-27T16:30:00Z", now)).toBe("今天");
    expect(backupAgeLabel("2026-11-27T15:30:00Z", now)).toBe("昨天");
  });

  test("accepts a Date for now", () => {
    expect(backupAgeLabel("2026-11-26T08:00:00+08:00", new Date("2026-11-28T12:00:00Z"))).toBe("2 天前");
  });

  test("future or unparseable timestamps return null", () => {
    expect(backupAgeLabel("2026-11-30T08:00:00+08:00", now)).toBe(null);
    expect(backupAgeDays("2026-11-30T08:00:00+08:00", now)).toBe(null);
    expect(backupAgeLabel("not a date", now)).toBe(null);
    expect(backupAgeLabel(null, now)).toBe(null);
    expect(backupAgeLabel("2026-11-28T09:30:00+08:00", "garbage")).toBe(null);
  });
});

describe("formatBackupTime", () => {
  test("renders the Shanghai wall clock for offset and UTC stamps alike", () => {
    expect(formatBackupTime("2026-11-28T09:30:00+08:00")).toBe("11-28 09:30");
    expect(formatBackupTime("2026-11-28T01:30:00.000Z")).toBe("11-28 09:30");
    expect(formatBackupTime("2026-11-27T16:05:00Z")).toBe("11-28 00:05");
  });

  test("unparseable input reads as a dash", () => {
    expect(formatBackupTime("")).toBe("—");
    expect(formatBackupTime(null)).toBe("—");
    expect(formatBackupTime("yesterday")).toBe("—");
  });

  test("formatRowCount groups thousands", () => {
    expect(formatRowCount(1234567)).toBe("1,234,567");
    expect(formatRowCount(0)).toBe("0");
  });
});

describe("newestBackup", () => {
  test("picks the latest created_at regardless of list order", () => {
    const records = [
      { file: "a", created_at: "2026-11-20T14:15:00+08:00" },
      { file: "b", created_at: "2026-11-28T01:30:00Z" },
      { file: "c", created_at: "2026-11-27T09:00:00+08:00" },
    ];
    expect(newestBackup(records)?.file).toBe("b");
  });

  test("unparseable stamps lose to parseable ones; empty lists yield null", () => {
    expect(newestBackup([{ file: "x", created_at: "?" }, { file: "y", created_at: "2026-01-01T00:00:00Z" }])?.file).toBe("y");
    expect(newestBackup([{ file: "x", created_at: "?" }])?.file).toBe("x");
    expect(newestBackup([])).toBe(null);
  });
});

describe("backup mode and protection verdict", () => {
  const now = "2026-11-28T20:00:00+08:00";

  test("only the real ledger allows writes", () => {
    expect(backupModeOf("real")).toBe("real");
    expect(backupModeOf("demo")).toBe("demo");
    expect(backupModeOf("visual")).toBe("demo");
    expect(backupModeOf(undefined)).toBe("demo");
  });

  test("demo mode always communicates the read-only notice verbatim", () => {
    expect(DEMO_READ_ONLY_NOTICE).toBe("当前为演示数据模式（只读）— 切换至真实账本后可执行本地快照写入与恢复");
    const verdict = backupProtection([{ created_at: "2026-11-28T09:30:00+08:00" }], "demo", now);
    expect([verdict.tone, verdict.title]).toEqual(["info", DEMO_READ_ONLY_NOTICE]);
    expect(backupProtection([], "demo", now).detail).toBe("演示数据集不包含本地快照；立即备份与恢复写入已停用。");
  });

  test("real ledger without snapshots is a warning", () => {
    expect(backupProtection([], "real", now)).toEqual({
      tone: "warning",
      title: "还没有本地快照",
      detail: "立即备份一次，为当前账本建立第一个恢复点。",
    });
  });

  test("a recent snapshot reads as protected", () => {
    const verdict = backupProtection(
      [{ created_at: "2026-11-20T14:15:00+08:00" }, { created_at: "2026-11-28T09:30:00+08:00" }],
      "real",
      now,
    );
    expect(verdict).toEqual({ tone: "positive", title: "已有本地恢复点", detail: "最近一次 11-28 09:30（今天） · 共 2 份快照" });
  });

  test("a snapshot older than the stale threshold nudges a backup", () => {
    const verdict = backupProtection([{ created_at: "2026-11-20T14:15:00+08:00" }], "real", now);
    expect([verdict.tone, verdict.title]).toEqual(["warning", "最近一次快照已是 8 天前"]);
    expect(BACKUP_STALE_DAYS).toBe(7);
  });

  test("exactly at the threshold is still protected", () => {
    expect(backupProtection([{ created_at: "2026-11-21T08:00:00+08:00" }], "real", now).tone).toBe("positive");
  });
});
