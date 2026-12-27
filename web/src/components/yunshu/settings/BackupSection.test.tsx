import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { StoreBackupRecord } from "@/mygo";
import { BackupSection, displayBackupTime } from "./BackupSection";

function backup(day: number): StoreBackupRecord {
  return {
    created_at: `2026-12-${day}T23:59:00+08:00`,
    file: `snapshot-${day}.db`, path: `/tmp/snapshot-${day}.db`,
    kind: "manual", bytes: 2048, sha256: "12345678", app_version: "1.1.0",
    schema_version: 24, row_counts: { ledger_entries: 29 },
  };
}

const render = (data: StoreBackupRecord[] | null, error: Error | null = null) =>
  renderToStaticMarkup(
    <BackupSection dataset="real" backups={{ data, error, loading: !data && !error, reload: () => {} }} />,
  );

describe("settings backup controls", () => {
  test("dates follow ledger day boundaries and never say today for a future backup", () => {
    const now = new Date("2026-12-24T01:00:00+08:00");
    expect(displayBackupTime(backup(23).created_at, now)).toBe("昨天 23:59");
    expect(displayBackupTime("2026-12-24T00:01:00+08:00", now)).toBe("今天 00:01");
    expect(displayBackupTime(backup(25).created_at, now)).toBe("12-25 23:59");
    expect(displayBackupTime("invalid", now)).toBe("—");
  });

  test("newest three snapshots are visible, with metadata in disclosures and one verify action per row", () => {
    const html = render([backup(19), backup(21), backup(22), backup(20)]);
    expect(html.includes("查看全部 4 份备份")).toBe(true);
    expect(html.includes("snapshot-19.db")).toBe(false);
    expect(html.indexOf("snapshot-22.db") < html.indexOf("snapshot-21.db")).toBe(true);
    expect(html.match(/data-testid="backup-integrity-btn"/g)?.length).toBe(1);
    expect(html.match(/data-testid="restore-backup-/g)?.length).toBe(3);
    expect(html.match(/<details>.*?schema v24.*?SHA-256.*?<\/details>/g)?.length).toBe(3);
    expect(html.includes('data-testid="archive-restore-toggle"')).toBe(true);
    expect(html.includes('data-testid="archive-verify-path-input"')).toBe(false);
    expect(html.includes('data-testid="restore-confirm-dialog"')).toBe(false);
  });

  test("empty, unavailable and loading states still offer backup without a misleading restore action", () => {
    const empty = render([]);
    const loading = render(null);
    const error = render(null, new Error("unavailable"));
    expect(empty.includes("还没有备份")).toBe(true);
    expect(loading.includes("正在读取备份记录")).toBe(true);
    expect(error.includes("无法读取备份记录")).toBe(true);
    for (const html of [empty, loading, error]) {
      expect(html.includes('data-testid="backup-now-btn"')).toBe(true);
      expect(html.includes('data-testid="restore-backup-')).toBe(false);
      expect(html.includes('data-testid="backup-integrity-btn"')).toBe(false);
    }
  });
});
