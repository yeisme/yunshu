import type { EntryRow, LedgerPage, LedgerPageQuery } from "@/mygo";

const DIRECTION_LABEL: Record<string, string> = { expense: "支出", income: "收入", refund: "退款", transfer: "转账" };
const STATUS_LABEL: Record<string, string> = { confirmed: "已确认", pending: "待确认", excluded: "不计入" };
const PENDING_LABEL: Record<string, string> = { missing_evidence: "缺凭据", amount_inferred: "金额推断", source_conflict: "来源不一致", duplicate_candidate: "疑似重复", invalid_mapping: "归类冲突" };

export function csvEscape(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export function mdCell(raw: string): string { return raw.replace(/\r?\n/g, " ").replace(/\|/g, "\\|"); }
export function formatShanghaiISO(date = new Date()): string {
  const shanghaiMs = date.getTime() + 8 * 3600_000;
  return `${new Date(shanghaiMs).toISOString().slice(0, 19)}+08:00`;
}
export function buildCsv(rows: EntryRow[]): { content: string; lineCount: number } {
  const header = ["业务日期", "发生时间", "商户", "分类", "账户", "方向", "状态", "待确认原因", "金额(元)", "币种", "账目ID", "版本号"].join(",");
  const body = rows.map((r) => [r.business_date, r.occurred_at, csvEscape(r.merchant_name ?? "未知商户"), csvEscape(r.category_name), csvEscape(r.account_name || ""), DIRECTION_LABEL[r.direction] ?? r.direction, STATUS_LABEL[r.status] ?? r.status, csvEscape(r.pending_reason ? (PENDING_LABEL[r.pending_reason] ?? r.pending_reason) : ""), (r.amount_minor / 100).toFixed(2), r.currency, r.entry_id, String(r.revision)].join(","));
  return { content: `\uFEFF${[header, ...body].join("\n")}\n`, lineCount: body.length + 1 };
}
export function triggerTextDownload(filename: string, content: string, mime = "text/csv;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.style.display = "none";
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function exportFilteredLedgerCsv(
  query: LedgerPageQuery,
  fetchPage: (query: LedgerPageQuery) => Promise<LedgerPage>,
  deps: { now?: () => Date; download?: typeof triggerTextDownload; maxPages?: number } = {},
) {
  const rows: EntryRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < (deps.maxPages ?? 100); page += 1) {
    const result = await fetchPage({ ...query, page_size: 200, ...(cursor ? { cursor } : {}) });
    rows.push(...result.rows);
    if (!result.next_cursor) break;
    cursor = result.next_cursor;
  }
  if (!rows.length) return { ok: false as const, count: 0, reason: "empty" as const };
  const filename = `yunshu-ledger-${(deps.now ?? (() => new Date()))().toISOString().slice(0, 10)}.csv`;
  (deps.download ?? triggerTextDownload)(filename, buildCsv(rows).content, "text/csv;charset=utf-8");
  return { ok: true as const, count: rows.length, filename };
}
