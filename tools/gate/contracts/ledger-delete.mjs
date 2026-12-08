import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Each exception permits one exact SQL statement in one file. A copied statement
// or broader WHERE clause needs a separate review, even for the same table.
export const exceptions = [
  {
    file: "internal/store/expand_writers_v3.sql",
    sql: "DELETE FROM migration_review_queue WHERE missing_source_id=NEW.source_id",
    // A repaired source reference consumes its migration work item.
    reason: "来源补齐后移除已解决的迁移待办，账目与审计行保留。",
  },
  {
    file: "internal/store/migrate_v3.go",
    sql: "DELETE FROM schema_version WHERE version=3",
    // The reconciled downgrade transaction replaces schema metadata 3 with 2.
    reason: "已对账的降级事务更新 schema 版本元数据。",
  },
  {
    file: "internal/store/venture.go",
    sql: "DELETE FROM venture_link WHERE venture_id=? AND subject_kind=? AND subject_id=?",
    // Legacy store unlink removes the association edge, not either entity.
    reason: "旧 Store.UnlinkSubject 解除事业关联边，保留事业与账目实体。",
  },
  {
    file: "internal/app/venture.go",
    sql: "DELETE FROM venture_link WHERE venture_id = ? AND subject_kind = ? AND subject_id = ?",
    // The application unlink writes an audit record in the same transaction.
    reason: "事业解除关联在同一事务追加审计，删除对象仅为关联边。",
  },
  {
    file: "internal/syncclient/apply.go",
    sql: "DELETE FROM venture_link WHERE venture_id = ? AND subject_kind = ? AND subject_id = ?",
    // Applies a synchronized unlink to its local association projection.
    reason: "同步重放解除关联操作，移除本地关联投影。",
  },
  {
    file: "internal/syncclient/client.go",
    sql: "DELETE FROM sync_outbox WHERE batch_id = ?",
    // A server-acknowledged batch no longer needs its transport retry item.
    reason: "服务端确认批次后清理发送重试队列，保留 changelog 与同步状态。",
  },
  {
    file: "internal/syncclient/client.go",
    sql: "DELETE FROM sync_outbox",
    // clearStaleOutboxLocked rebuilds stale transport batches from changelog.
    reason: "清理可从 changelog 重建的过期发送批次，保留原始账目与变更历史。",
  },
  {
    file: "internal/app/splits_tags_v23.go",
    sql: "DELETE FROM ledger_entry_splits WHERE entry_id=?",
    // SaveEntrySplits atomically replaces split allocations for one entry while recording before/after audit + changelog.
    reason: "单笔拆分明细在同一事务内原子替换并记录 before/after 审计与 changelog，主账目完整保留。",
  },
  {
    file: "internal/app/splits_tags_v23.go",
    sql: "DELETE FROM ledger_entry_tags WHERE entry_id=?",
    // SetEntryTags atomically replaces tag association edges for one entry inside an audited mutation.
    reason: "单笔流水标签关联边在同一事务内原子更新并写入审计与 changelog，账目与标签实体均保留。",
  },
];

const normalize = (text) => text.trim().replace(/\s+/g, " ");
const blank = (text) => text.replace(/[^\n]/g, " ");

async function sourceFiles(root, relative = "internal") {
  const files = [];
  for (const entry of await readdir(resolve(root, relative), { withFileTypes: true })) {
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await sourceFiles(root, path));
    // Test sources deliberately issue forbidden DELETE to verify DB triggers.
    // Scan all production Go and SQL, including migrations and embedded SQL.
    else if (/\.(go|sql)$/.test(path) && !path.endsWith("_test.go")) files.push(path);
  }
  return files.sort();
}

function sqlSources(text, file) {
  if (file.endsWith(".sql")) return [{ sql: text, offset: 0 }];
  const parts = [];
  // Tokenize Go comments, quoted literals and raw literals. Comment contents
  // cannot accidentally turn a documented DELETE into executable SQL.
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`[^`]*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;
  for (const token of text.matchAll(tokens)) {
    const value = token[0];
    if (value.startsWith("//") || value.startsWith("/*") || value.startsWith("'")) continue;
    const sql = value.startsWith("`") ? value.slice(1, -1) : decodeGoString(value.slice(1, -1));
    const previous = parts.at(-1);
    const gap = previous && text.slice(previous.end, token.index)
      .replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, blank);
    if (previous && /^\s*\+\s*$/.test(gap)) {
      previous.sql += sql;
      previous.end = token.index + value.length;
      previous.concatenated = true;
    } else {
      parts.push({ sql, offset: token.index + 1, end: token.index + value.length });
    }
  }
  return parts;
}

function decodeGoString(value) {
  return value.replace(/\\(x[\da-f]{2}|u[\da-f]{4}|U[\da-f]{8}|[0-7]{3}|.)/gi, (_, escape) => {
    if (/^[xuU]/.test(escape)) return String.fromCodePoint(parseInt(escape.slice(1), 16));
    if (/^[0-7]{3}$/.test(escape)) return String.fromCodePoint(parseInt(escape, 8));
    return ({ n: "\n", r: "\r", t: "\t", a: "\x07", b: "\b", f: "\f", v: "\v" })[escape] ?? escape;
  });
}

export async function check(ctx) {
  const errors = [];
  const used = new Set();
  for (const file of await sourceFiles(ctx.root)) {
    const text = await readFile(resolve(ctx.root, file), "utf8");
    for (const { sql, offset, concatenated } of sqlSources(text, file)) {
      // Ignore SQL comments while retaining positions and quoted SQL contents.
      const cleaned = sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g,
        (token) => token.startsWith("--") || token.startsWith("/*") ? blank(token) : token);
      for (const match of cleaned.matchAll(/\bDELETE\s+FROM\b[^;]*/gi)) {
        const statement = normalize(match[0]);
        const key = exceptions.findIndex((entry) => entry.file === file && normalize(entry.sql) === statement);
        if (key >= 0 && !used.has(key)) {
          used.add(key);
          continue;
        }
        // Raw literals preserve exact lines. Interpreted/concatenated literals
        // report the containing literal's line because escapes are decoded.
        const raw = !concatenated && (file.endsWith(".sql") || text[offset - 1] === "`");
        const line = text.slice(0, offset + (raw ? match.index : 0)).split("\n").length;
        errors.push(`${file}:${line}: [ledger-delete] 禁止物理删除 (${statement})；账目使用 voided 状态并保留审计，非账目清理须添加带理由的精确语句白名单。`);
      }
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const errors = await check({ root });
  console.log(errors.length ? errors.join("\n") : "ledger-delete OK");
  process.exitCode = errors.length ? 1 : 0;
}
