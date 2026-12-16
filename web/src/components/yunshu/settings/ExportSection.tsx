import { useMemo, useState } from "react";
import { Check, Copy, Download, FileSpreadsheet, FileText, Info } from "lucide-react";
import type { CategoryShare, EntryRow, Source } from "@/mygo";
import { addDays, addMonths, money, percent, timeHM } from "@/lib/format";
import { currencyExponent } from "@/lib/fx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Section } from "@/components/yunshu/Section";
import { cn } from "@/lib/utils";

type ExportFormat = "csv" | "json" | "markdown";
type RangePreset = "this_month" | "last_month" | "last_3m" | "custom";

const FORMAT_META: Record<ExportFormat, { label: string; short: string; ext: string; mime: string }> = {
  csv: {
    label: "CSV 表格（明细流水 · UTF-8）",
    short: "CSV",
    ext: "csv",
    mime: "text/csv;charset=utf-8",
  },
  json: {
    label: "JSON 数据包（含口径元数据）",
    short: "JSON",
    ext: "json",
    mime: "application/json;charset=utf-8",
  },
  markdown: {
    label: "Markdown 月报（可读汇总）",
    short: "Markdown 月报",
    ext: "md",
    mime: "text/markdown;charset=utf-8",
  },
};

const DIRECTION_LABEL: Record<string, string> = {
  expense: "支出",
  income: "收入",
  refund: "退款",
  transfer: "转账",
};

const STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认",
  pending: "待确认",
  excluded: "不计入",
};

const PENDING_LABEL: Record<string, string> = {
  missing_evidence: "缺凭据",
  amount_inferred: "金额推断",
  source_conflict: "来源不一致",
  duplicate_candidate: "疑似重复",
  invalid_mapping: "归类冲突",
};

export function csvEscape(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function mdCell(raw: string): string {
  return raw
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|");
}

export function formatShanghaiISO(date = new Date()): string {
  const shanghaiMs = date.getTime() + 8 * 3600_000;
  return `${new Date(shanghaiMs).toISOString().slice(0, 19)}+08:00`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 按币种真实小数位（JPY/KRW=0、CNY/USD=2、KWD=3）使用整数格式化金额，避免浮点漂移或 100× 错位。 */
export function formatMinorExact(minor: number, currency: string): string {
  const exp = currencyExponent(currency) ?? 2;
  const neg = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  if (exp === 0) return `${neg ? "-" : ""}${abs}`;
  const scale = 10 ** exp;
  const whole = Math.floor(abs / scale);
  const frac = String(abs % scale).padStart(exp, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function sumByCurrency(rows: EntryRow[]): Array<{ currency: string; minor: number }> {
  const byCur = new Map<string, number>();
  for (const r of rows) {
    const cur = (r.currency || "CNY").trim().toUpperCase() || "CNY";
    byCur.set(cur, (byCur.get(cur) ?? 0) + r.amount_minor);
  }
  return [...byCur.entries()]
    .map(([currency, minor]) => ({ currency, minor }))
    .sort((a, b) => {
      if (a.currency === "CNY") return -1;
      if (b.currency === "CNY") return 1;
      return a.currency.localeCompare(b.currency);
    });
}

function formatRowsTotal(rows: EntryRow[]): string {
  if (rows.length === 0) return "—";
  const totals = sumByCurrency(rows);
  return totals.map((t) => money(t.minor, t.currency)).join(" + ");
}

export function buildCsv(rows: EntryRow[]): { content: string; lineCount: number } {
  const header = [
    "业务日期",
    "发生时间",
    "商户",
    "分类",
    "账户",
    "方向",
    "状态",
    "待确认原因",
    "金额(原币种)",
    "币种",
    "账目ID",
    "版本号",
  ].join(",");
  const body = rows.map((r) => {
    const amountExact = formatMinorExact(r.amount_minor, r.currency);
    const reason = r.pending_reason ? (PENDING_LABEL[r.pending_reason] ?? r.pending_reason) : "";
    return [
      r.business_date,
      r.occurred_at,
      csvEscape(r.merchant_name ?? "未知商户"),
      csvEscape(r.category_name),
      csvEscape(r.account_name || ""),
      DIRECTION_LABEL[r.direction] ?? r.direction,
      STATUS_LABEL[r.status] ?? r.status,
      csvEscape(reason),
      amountExact,
      r.currency,
      r.entry_id,
      String(r.revision),
    ].join(",");
  });
  return {
    content: `\uFEFF${[header, ...body].join("\n")}\n`,
    lineCount: 1 + body.length,
  };
}

export function buildMarkdownReport({
  rows,
  range,
  asOf,
  includePending,
  categories,
  sources,
}: {
  rows: EntryRow[];
  range: { from: string; to: string };
  asOf: string;
  includePending: boolean;
  categories: CategoryShare[];
  sources: Source[];
  dataset?: string;
}): { content: string; lineCount: number } {
  const confirmed = rows.filter((r) => r.status === "confirmed");
  const pending = rows.filter((r) => r.status === "pending");
  const expenseConfirmed = confirmed.filter((r) => r.direction === "expense");
  const incomeConfirmed = confirmed.filter((r) => r.direction === "income");
  const refundConfirmed = confirmed.filter((r) => r.direction === "refund");
  const expenseByCurrency = sumByCurrency(expenseConfirmed);
  const singleExpenseCurrency =
    expenseByCurrency.length === 1 ? expenseByCurrency[0]!.currency : null;
  const totalExpenseSingle =
    singleExpenseCurrency != null ? expenseByCurrency[0]!.minor : 0;

  const byCat = new Map<string, { name: string; count: number; rows: EntryRow[]; sortMinor: number }>();
  for (const r of expenseConfirmed) {
    const key = r.category_id ?? "uncategorized";
    const cur = byCat.get(key) ?? { name: r.category_name || "未归类", count: 0, rows: [], sortMinor: 0 };
    cur.count += 1;
    cur.rows.push(r);
    cur.sortMinor += r.amount_minor;
    byCat.set(key, cur);
  }
  const catRows = [...byCat.values()].sort((a, b) => b.sortMinor - a.sortMinor);

  const byMerchant = new Map<string, { name: string; count: number; rows: EntryRow[]; sortMinor: number }>();
  for (const r of expenseConfirmed) {
    const name = r.merchant_name ?? "未知商户";
    const cur = byMerchant.get(name) ?? { name, count: 0, rows: [], sortMinor: 0 };
    cur.count += 1;
    cur.rows.push(r);
    cur.sortMinor += r.amount_minor;
    byMerchant.set(name, cur);
  }
  const merchantRows = [...byMerchant.values()].sort((a, b) => b.sortMinor - a.sortMinor).slice(0, 10);

  const lines: string[] = [
    `# 云枢账本导出报告（${range.from} 至 ${range.to}）`,
    "",
    `- **数据截至**：${asOf.slice(0, 10)} ${timeHM(asOf)}（北京时间）`,
    `- **数据集**：本地账本`,
    `- **统计口径**：${includePending ? "含已确认与待确认账目（待确认不计入正式支出合计）" : "仅含已确认账目（待确认、不计入及未来日期不导出）"}`,
    `- **导出记录数**：共 ${rows.length} 笔（已确认 ${confirmed.length} 笔${includePending ? `，待确认 ${pending.length} 笔` : ""}）`,
    "",
    "## 一、收支汇总（仅已确认）",
    "",
    `- 已确认支出：${formatRowsTotal(expenseConfirmed)}`,
    `- 已确认收入：${formatRowsTotal(incomeConfirmed)}`,
    `- 已确认退款：${formatRowsTotal(refundConfirmed)}`,
  ];

  if (includePending) {
    lines.push(`- 待确认（不计入正式合计）：${pending.length} 笔 · ${formatRowsTotal(pending)}`);
  }

  lines.push("", "## 二、分类支出明细（已确认）", "");
  if (catRows.length === 0) {
    lines.push("该时间范围内暂无已确认分类支出。", "");
  } else {
    lines.push("| 分类 | 笔数 | 金额 | 占比 |", "| --- | ---: | ---: | ---: |");
    for (const c of catRows) {
      const share =
        singleExpenseCurrency != null && totalExpenseSingle > 0
          ? percent(c.sortMinor / totalExpenseSingle, 1)
          : "—";
      lines.push(`| ${mdCell(c.name)} | ${c.count} | ${formatRowsTotal(c.rows)} | ${share} |`);
    }
    lines.push("");
  }

  if (merchantRows.length > 0) {
    lines.push("## 三、主要商户 Top 10（已确认支出）", "", "| 商户 | 笔数 | 金额 |", "| --- | ---: | ---: |");
    for (const m of merchantRows) {
      lines.push(`| ${mdCell(m.name)} | ${m.count} | ${formatRowsTotal(m.rows)} |`);
    }
    lines.push("");
  }

  if (sources.length > 0) {
    lines.push("## 四、数据来源覆盖", "", "| 来源 | 状态 | 覆盖区间 |", "| --- | --- | --- |");
    for (const s of sources) {
      const cov = s.coverage_start && s.coverage_end ? `${s.coverage_start} 至 ${s.coverage_end}` : "—";
      lines.push(`| ${mdCell(s.name)} | ${mdCell(s.status)} | ${mdCell(cov)} |`);
    }
    lines.push("");
  } else if (categories.length > 0) {
    lines.push(`（已加载 ${categories.length} 个系统分类口径）`, "");
  }

  const content = `${lines.join("\n")}\n`;
  return { content, lineCount: lines.length };
}

export function buildJsonExport({
  rows,
  range,
  asOf,
  includePending,
  dataset,
}: {
  rows: EntryRow[];
  range: { from: string; to: string };
  asOf: string;
  includePending: boolean;
  dataset?: string;
}): { content: string; lineCount: number } {
  const confirmed = rows.filter((r) => r.status === "confirmed");
  const pending = rows.filter((r) => r.status === "pending");
  const confirmedExpense = confirmed.filter((r) => r.direction === "expense");
  const expenseByCurrency = Object.fromEntries(
    sumByCurrency(confirmedExpense).map((t) => [t.currency, t.minor]),
  );
  const singleCurrencyExpense =
    Object.keys(expenseByCurrency).length <= 1
      ? confirmedExpense.reduce((s, r) => s + r.amount_minor, 0)
      : null;
  const payload = {
    schema: "yunshu-export-v1",
    exported_at: formatShanghaiISO(),
    as_of: asOf,
    dataset: dataset ?? "unknown",
    range,
    scope: includePending ? "confirmed_and_pending" : "confirmed_only",
    scope_note: includePending
      ? "包含已确认与待确认账目；待确认仅作人工核对参考，不计入正式支出合计。"
      : "只包含已确认账目；待确认、不计入及未来日期流水已排除。",
    summary: {
      row_count: rows.length,
      confirmed_count: confirmed.length,
      pending_count: pending.length,
      confirmed_expense_minor: singleCurrencyExpense,
      confirmed_expense_by_currency: expenseByCurrency,
    },
    rows,
  };
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  return { content, lineCount: content.split("\n").length - 1 };
}

/** 账本数据导出：支持 CSV / JSON / Markdown 月报，四种时间范围与显式口径选择，Blob 下载并播报。 */
export function ExportSection({
  rows,
  asOf,
  categories,
  sources,
  dataset,
}: {
  rows: EntryRow[];
  asOf: string;
  categories: CategoryShare[];
  sources: Source[];
  dataset?: string;
}) {
  const asOfDate = asOf.slice(0, 10);
  const monthStart = `${asOfDate.slice(0, 7)}-01`;
  const prevMonthStart = addMonths(monthStart, -1, 1);
  const prevMonthEnd = addDays(monthStart, -1);
  const threeMonthStart = addMonths(monthStart, -2, 1);

  const [format, setFormat] = useState<ExportFormat>("csv");
  const [rangePreset, setRangePreset] = useState<RangePreset>("this_month");
  const [customFrom, setCustomFrom] = useState(monthStart);
  const [customTo, setCustomTo] = useState(asOfDate);
  const [includePending, setIncludePending] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const range = useMemo(() => {
    if (rangePreset === "this_month") return { from: monthStart, to: asOfDate };
    if (rangePreset === "last_month") return { from: prevMonthStart, to: prevMonthEnd };
    if (rangePreset === "last_3m") return { from: threeMonthStart, to: asOfDate };
    return { from: customFrom, to: customTo };
  }, [rangePreset, monthStart, asOfDate, prevMonthStart, prevMonthEnd, threeMonthStart, customFrom, customTo]);

  const rangeError = useMemo(() => {
    if (!range.from || !range.to) return "请填写完整的起止日期";
    if (range.from > range.to) return "开始日期不能晚于结束日期";
    return null;
  }, [range]);

  const filtered = useMemo(() => {
    if (rangeError) return [];
    return rows
      .filter((r) => {
        if (r.business_date < range.from || r.business_date > range.to) return false;
        if (r.status === "confirmed") return true;
        if (r.status === "pending") return includePending;
        return false;
      })
      .sort((a, b) => b.business_date.localeCompare(a.business_date) || b.occurred_at.localeCompare(a.occurred_at) || a.entry_id.localeCompare(b.entry_id));
  }, [rows, range, includePending, rangeError]);

  const confirmedRows = useMemo(() => filtered.filter((r) => r.status === "confirmed"), [filtered]);
  const pendingRows = useMemo(() => filtered.filter((r) => r.status === "pending"), [filtered]);
  const confirmedExpenseRows = useMemo(
    () => confirmedRows.filter((r) => r.direction === "expense"),
    [confirmedRows],
  );
  const confirmedExpenseDisplay = useMemo(
    () => formatRowsTotal(confirmedExpenseRows),
    [confirmedExpenseRows],
  );
  const pendingDisplay = useMemo(() => formatRowsTotal(pendingRows), [pendingRows]);

  const built = useMemo(() => {
    if (rangeError) return { content: "", lineCount: 0 };
    if (format === "csv") return buildCsv(filtered);
    if (format === "json") return buildJsonExport({ rows: filtered, range, asOf, includePending, dataset });
    return buildMarkdownReport({ rows: filtered, range, asOf, includePending, categories, sources, dataset });
  }, [format, filtered, range, asOf, includePending, categories, sources, dataset, rangeError]);

  const meta = FORMAT_META[format];
  const fileName = `yunshu-${format === "markdown" ? "report" : "ledger"}-${range.from}_${range.to}.${meta.ext}`;
  const canExport = rangeError == null && filtered.length > 0;

  const handleDownload = () => {
    if (!canExport) return;
    const blob = new Blob([built.content], { type: meta.mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMessage(`已导出 ${fileName}（${filtered.length} 笔 · 约 ${built.lineCount} 行 · ${formatBytes(blob.size)}）`);
  };

  const handleCopyContent = async () => {
    if (!canExport) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(built.content);
      } else {
        const ta = document.createElement("textarea");
        ta.value = built.content;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setStatusMessage(`已复制 ${meta.short} 文本内容（${filtered.length} 笔 · 约 ${built.lineCount} 行），可直接粘贴归档`);
    } catch {
      setStatusMessage("剪贴板复制失败，请使用「导出」按钮保存文件");
    }
  };

  return (
    <Section
      title="导出账本"
      icon={Download}
      description="按时间范围与确认口径生成本地文件；导出不上传网络，数字保持整数分精度转换"
      contentClassName="flex flex-col gap-4"
      data-testid="export-section"
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" data-testid="export-panel">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="export-format-select" className="text-xs font-medium text-muted-foreground">
            导出格式
          </label>
          <Select
            value={format}
            onValueChange={(v) => {
              setFormat(v as ExportFormat);
              setStatusMessage(null);
            }}
          >
            <SelectTrigger
              id="export-format-select"
              size="sm"
              aria-label="导出格式"
              data-testid="export-format-select"
              className="h-9 w-full justify-between bg-card text-xs text-foreground"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="csv" className="text-xs">
                <FileSpreadsheet className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {FORMAT_META.csv.label}
              </SelectItem>
              <SelectItem value="json" className="text-xs">
                <FileText className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {FORMAT_META.json.label}
              </SelectItem>
              <SelectItem value="markdown" className="text-xs">
                <FileText className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {FORMAT_META.markdown.label}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span id="export-range-label" className="text-xs font-medium text-muted-foreground">
              时间范围
            </span>
            <span className="num text-xs text-muted-foreground">
              {range.from} 至 {range.to}
            </span>
          </div>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={rangePreset}
            aria-labelledby="export-range-label"
            onValueChange={(v) => {
              if (!v) return;
              setRangePreset(v as RangePreset);
              setStatusMessage(null);
            }}
            className="flex-wrap justify-start"
          >
            <ToggleGroupItem value="this_month" className="h-9 px-2.5 text-xs">
              本月
            </ToggleGroupItem>
            <ToggleGroupItem value="last_month" className="h-9 px-2.5 text-xs">
              上月
            </ToggleGroupItem>
            <ToggleGroupItem value="last_3m" className="h-9 px-2.5 text-xs">
              近 3 月
            </ToggleGroupItem>
            <ToggleGroupItem value="custom" className="h-9 px-2.5 text-xs">
              自定义
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {rangePreset === "custom" && (
        <div className="grid gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2" data-testid="export-custom-dates">
          <div className="flex flex-col gap-1">
            <label htmlFor="export-custom-from" className="text-xs text-muted-foreground">
              开始日期
            </label>
            <Input
              id="export-custom-from"
              type="date"
              value={customFrom}
              max={asOfDate}
              onChange={(e) => {
                setCustomFrom(e.target.value);
                setStatusMessage(null);
              }}
              className="num h-8 text-xs"
              aria-invalid={rangeError != null}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="export-custom-to" className="text-xs text-muted-foreground">
              结束日期
            </label>
            <Input
              id="export-custom-to"
              type="date"
              value={customTo}
              max={asOfDate}
              onChange={(e) => {
                setCustomTo(e.target.value);
                setStatusMessage(null);
              }}
              className="num h-8 text-xs"
              aria-invalid={rangeError != null}
            />
          </div>
        </div>
      )}

      {rangeError && (
        <p role="alert" className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
          {rangeError}
        </p>
      )}

      <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Switch
              id="export-include-pending"
              checked={includePending}
              onCheckedChange={(v) => {
                setIncludePending(v);
                setStatusMessage(null);
              }}
              aria-describedby="export-scope-note"
            />
            <label htmlFor="export-include-pending" className="cursor-pointer text-xs font-medium text-foreground">
              含待确认账目
            </label>
          </div>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
              includePending ? "border-warning/40 bg-[var(--state-warning-bg)] text-warning" : "text-muted-foreground",
            )}
          >
            <Info className="size-3 shrink-0" aria-hidden="true" />
            {includePending ? "已确认 + 待确认" : "只含已确认"}
          </span>
        </div>
        <p id="export-scope-note" className="text-xs leading-5 text-muted-foreground">
          {includePending
            ? "口径说明：包含「已确认」与「待确认」账目（待确认行将标注 pending 状态与待确认原因，不计入正式支出合计）；已排除「不计入」账目。"
            : "口径说明：仅包含「已确认」账目，自动过滤待确认、不计入及未来日期流水，与页面本月/近 30 天汇总口径一致。"}
        </p>
      </div>

      <div
        className="grid grid-cols-1 divide-y rounded-lg border bg-card sm:grid-cols-3 sm:divide-x sm:divide-y-0"
        aria-live="polite"
        aria-atomic="true"
        data-testid="export-estimate-bar"
      >
        <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">预估行数</span>
          <span className="num truncate text-base font-semibold">
            {rangeError ? "—" : `${built.lineCount} 行`}
          </span>
          <span className="num truncate text-xs text-muted-foreground">
            {rangeError ? "日期无效" : `${filtered.length} 笔账目`}
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">已确认支出</span>
          <span className="num truncate text-base font-semibold" title={confirmedExpenseDisplay}>
            {!rangeError && confirmedExpenseRows.length > 0 ? confirmedExpenseDisplay : "—"}
          </span>
          <span className="num truncate text-xs text-muted-foreground">
            {rangeError ? "—" : `${confirmedRows.length} 笔已确认`}
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">待确认</span>
          <span className={cn("num truncate text-base font-semibold", !includePending && "text-muted-foreground")}>
            {!includePending ? "不导出" : rangeError ? "—" : `${pendingRows.length} 笔`}
          </span>
          <span className="num truncate text-xs text-muted-foreground" title={pendingDisplay}>
            {!includePending ? "已按口径排除" : pendingRows.length > 0 ? pendingDisplay : "—"}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="num min-w-0 truncate font-mono text-xs text-muted-foreground" title={fileName}>
          {fileName}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canExport}
            onClick={() => void handleCopyContent()}
            data-testid="export-copy-btn"
          >
            <Copy className="size-3.5" aria-hidden="true" />
            复制内容
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canExport}
            onClick={handleDownload}
            data-testid="export-download-btn"
            aria-label={`导出 ${meta.short} 文件 ${fileName}`}
          >
            <Download className="size-4" aria-hidden="true" />
            导出 {meta.short}
          </Button>
        </div>
      </div>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusMessage ?? `当前预估导出 ${filtered.length} 笔账目，共 ${built.lineCount} 行`}
      </div>

      {statusMessage && (
        <div
          role="status"
          data-testid="export-success-banner"
          className="flex items-center gap-2 rounded-md border border-positive/35 bg-positive-bg px-3 py-2 text-xs text-positive"
        >
          <Check className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="num">{statusMessage}</span>
        </div>
      )}
    </Section>
  );
}
