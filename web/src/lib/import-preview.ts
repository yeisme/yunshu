import { useSyncExternalStore } from "react";
import {
  Importer,
  type CSVDetectionResult,
  type EntryRow,
  type ImportDraft,
  type ImportFailure,
  type ImportMapping,
  type ImportPreview,
  type ImportResult,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";

export type MappingKey = keyof ImportMapping;

export interface MappingFieldSpec {
  key: MappingKey;
  label: string;
  required: boolean;
  hint: string;
  aliases: string[];
}

export const MAPPING_FIELDS: MappingFieldSpec[] = [
  {
    key: "date",
    label: "交易日期",
    required: true,
    hint: "支持 YYYY-MM-DD、YYYY/MM/DD、MM/DD/YYYY 或带时间",
    aliases: [
      "date",
      "occurred_at",
      "business_date",
      "transaction date",
      "created (utc)",
      "created date (utc)",
      "created",
      "created on",
      "finished on",
      "日期",
      "交易日期",
      "交易时间",
      "时间",
      "记账日期",
    ],
  },
  {
    key: "amount",
    label: "金额",
    required: true,
    hint: "支持 ¥/￥/$/€/£ 与千分位，最多两位小数",
    aliases: [
      "amount",
      "amount (usd)",
      "amount_yuan",
      "gross",
      "target amount (after fees)",
      "source amount (after fees)",
      "金额",
      "交易金额",
      "金额(元)",
      "金额（元）",
      "收支金额",
    ],
  },
  {
    key: "merchant",
    label: "商户 / 交易对方",
    required: true,
    hint: "不能为空",
    aliases: [
      "merchant",
      "merchant_name",
      "payee name",
      "payer name",
      "target name",
      "description",
      "customer description",
      "商户",
      "商户名称",
      "交易对方",
      "商品说明",
      "对方户名",
      "名称",
    ],
  },
  {
    key: "direction",
    label: "收支方向",
    required: false,
    hint: "支出 / 收入 / 退款 / 转账（可空，默认按正负号推断）",
    aliases: ["direction", "type", "方向", "收支", "收/支", "交易类型"],
  },
  {
    key: "note",
    label: "备注",
    required: false,
    hint: "可选补充说明",
    aliases: ["note", "memo", "remark", "payment reference", "category", "备注", "商品", "说明"],
  },
  {
    key: "currency",
    label: "币种",
    required: false,
    hint: "3 位 ISO 代码，可空默认 CNY",
    aliases: ["currency", "target currency", "source currency", "币种", "币别"],
  },
  {
    key: "status",
    label: "状态（导入后均入待确认）",
    required: false,
    hint: "仅保留来源参考，导入后统一进入待确认",
    aliases: ["status", "状态", "交易状态"],
  },
  {
    key: "account",
    label: "账户",
    required: false,
    hint: "如 acct_cmb 或卡号别名",
    aliases: ["account_id", "account", "card last four digits", "账户", "支付方式", "付款方式", "交易渠道"],
  },
  {
    key: "external_ref",
    label: "外部流水号",
    required: false,
    hint: "用于幂等去重",
    aliases: [
      "external_ref",
      "trade_no",
      "order_id",
      "transferwise id",
      "balance transaction id",
      "id",
      "流水号",
      "交易单号",
      "商家订单号",
    ],
  },
];

export const REQUIRED_MAPPING_KEYS: MappingKey[] = MAPPING_FIELDS.filter((f) => f.required).map((f) => f.key);
export const OPTIONAL_MAPPING_KEYS: MappingKey[] = MAPPING_FIELDS.filter((f) => !f.required).map((f) => f.key);

export const MAX_CSV_BYTES = 16 * 1024 * 1024;
export const MAX_XLSX_BYTES = MAX_CSV_BYTES;
export const IMPORT_SOURCE_ID = "src_csv_ui";

export const SAMPLE_IMPORT_CSV = [
  "交易日期,金额,商户名称,收支方向,备注,流水号",
  "2026-11-22,37.90,星巴克,支出,重复样本测试,ref_demo_dup_1",
  "2026-11-28,46.50,盒马鲜生,支出,周末生鲜采买,ref_demo_new_101",
  "2026-11-29,128.00,京东,支出,办公耗材补充,ref_demo_new_102",
  "2026-11-30,-19.90,瑞幸咖啡,,退款测试,ref_demo_new_103",
  "2026-13-40,32.00,楼下面馆,支出,非法日期行演示,ref_demo_bad_1",
  "2026-11-30,12.345,便利店,支出,超过两位小数演示,ref_demo_bad_2",
].join("\n");

export interface ParsedCsvTable {
  headers: string[];
  rows: string[][];
  rowLineNumbers: number[];
  parseErrors: ImportFailure[];
}

export type CsvFileValidation =
  | { ok: true; text: string; table: ParsedCsvTable; guessedMapping: ImportMapping }
  | { ok: false; kind: "not_csv" | "empty_file" | "too_large" | "missing_columns" | "no_data_rows" | "invalid_header"; error: string };

/** RFC-4180 兼容 CSV 解析器：支持双引号转义、字段内逗号与多行单元格，并保留每条数据行的真实行号。 */
export function parseCsvTable(rawText: string): ParsedCsvTable {
  const input = rawText.replace(/^\uFEFF/, "");
  const records: { fields: string[]; startLine: number }[] = [];
  const parseErrors: ImportFailure[] = [];

  let fields: string[] = [];
  let current = "";
  let inQuotes = false;
  let fieldStarted = false;
  let line = 1;
  let recordStartLine = 1;

  const pushField = () => {
    fields.push(current.trim());
    current = "";
    fieldStarted = false;
  };

  const pushRecord = () => {
    const nonEmpty = fields.some((f) => f.length > 0);
    if (nonEmpty) {
      records.push({ fields, startLine: recordStartLine });
    }
    fields = [];
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") line++;
        else if (ch === "\r") {
          if (input[i + 1] === "\n") i++;
          line++;
        }
        current += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted && current.length === 0) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === ",") {
      pushField();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      pushField();
      pushRecord();
      line++;
      recordStartLine = line;
    } else {
      current += ch;
      fieldStarted = true;
    }
  }

  if (inQuotes) {
    parseErrors.push({ row: recordStartLine, reason: "引号未闭合，请检查该行英文双引号配对" });
  }
  if (current.length > 0 || fields.length > 0) {
    pushField();
    pushRecord();
  }

  const headers = (records[0]?.fields ?? []).map((h) => h.normalize("NFKC").trim());
  const dataRecords = records.slice(1);
  return {
    headers,
    rows: dataRecords.map((r) => r.fields),
    rowLineNumbers: dataRecords.map((r) => r.startLine),
    parseErrors,
  };
}

/** 根据 CSV 表头自动猜测列映射（确保同一表头不被重复映射到多个字段）。 */
export function guessImportMapping(headers: string[]): ImportMapping {
  const result: ImportMapping = {
    date: "",
    amount: "",
    merchant: "",
    note: "",
    currency: "",
    direction: "",
    status: "",
    account: "",
    external_ref: "",
  };
  const used = new Set<string>();
  const normalized = headers.map((h) => ({ raw: h, norm: h.normalize("NFKC").trim().toLowerCase() }));

  for (const field of MAPPING_FIELDS) {
    const exact = normalized.find((h) => !used.has(h.raw) && field.aliases.includes(h.norm));
    if (exact) {
      result[field.key] = exact.raw;
      used.add(exact.raw);
    }
  }
  // 次级回退：仅对未匹配的必需列做包含关键词尝试
  for (const field of MAPPING_FIELDS) {
    if (result[field.key] || !field.required) continue;
    const fuzzy = normalized.find((h) => !used.has(h.raw) && field.aliases.some((alias) => h.norm.includes(alias)));
    if (fuzzy) {
      result[field.key] = fuzzy.raw;
      used.add(fuzzy.raw);
    }
  }
  return result;
}

export function isSpreadsheetXlsxFile(fileOrName: { name: string; type?: string | null } | string): boolean {
  if (typeof fileOrName === "string") {
    return fileOrName.trim().toLowerCase().endsWith(".xlsx");
  }
  const lowerName = (fileOrName.name ?? "").trim().toLowerCase();
  const mime = (fileOrName.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    lowerName.endsWith(".xlsx") ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}

export function isLegacyXlsFile(name: string): boolean {
  return name.trim().toLowerCase().endsWith(".xls");
}

export function bytesToBase64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return "";
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export async function fileToRawBase64(file: Blob): Promise<string> {
  if (typeof file.arrayBuffer === "function") {
    const buf = await file.arrayBuffer();
    return bytesToBase64(buf);
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export type XlsxFileValidation =
  | { ok: true }
  | { ok: false; kind: "not_xlsx" | "empty_file" | "too_large"; error: string };

/** 校验 .xlsx 工作簿基础合法性（扩展名、非空、<= 16 MiB）。 */
export function validateXlsxFile(file: { name: string; size: number; type?: string | null }): XlsxFileValidation {
  const lowerName = (file.name ?? "").trim().toLowerCase();
  if (isLegacyXlsFile(lowerName)) {
    return {
      ok: false,
      kind: "not_xlsx",
      error: "暂不支持旧版 .xls 二进制格式，请在 Excel 或 WPS 中另存为 .xlsx 或 .csv 后导入。",
    };
  }
  if (!isSpreadsheetXlsxFile(file)) {
    const ext = lowerName.includes(".") ? `.${lowerName.split(".").pop()}` : "无扩展名";
    return {
      ok: false,
      kind: "not_xlsx",
      error: `不支持的表格格式（${ext}），请选择 .csv 或 .xlsx 账单文件。`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      kind: "empty_file",
      error: "文件为空（0 字节），没有可导入的账单数据。",
    };
  }
  if (file.size > MAX_XLSX_BYTES) {
    return {
      ok: false,
      kind: "too_large",
      error: "文件超过 16 MiB 上限，请拆分后分批导入。",
    };
  }
  return { ok: true };
}

/** 校验文件格式、体积、非空、非二进制、必需表头与重复列名。 */
export async function validateCsvFile(file: File): Promise<CsvFileValidation> {
  const lowerName = file.name.toLowerCase();
  if (isLegacyXlsFile(lowerName)) {
    return {
      ok: false,
      kind: "not_csv",
      error: "暂不支持旧版 .xls 二进制格式，请在 Excel 或 WPS 中另存为 .xlsx 或 .csv 后导入。",
    };
  }
  if (!lowerName.endsWith(".csv")) {
    const ext = lowerName.includes(".") ? `.${lowerName.split(".").pop()}` : "无扩展名";
    return {
      ok: false,
      kind: "not_csv",
      error: `不支持的文件格式（${ext}），请选择 .csv 或 .xlsx 账单文件。`,
    };
  }
  if (file.size === 0) {
    return {
      ok: false,
      kind: "empty_file",
      error: "文件为空（0 字节），没有可导入的账单数据。",
    };
  }
  if (file.size > MAX_CSV_BYTES) {
    return {
      ok: false,
      kind: "too_large",
      error: "文件超过 16 MiB 上限，请拆分后分批导入。",
    };
  }
  const text = await file.text();
  return validateCsvText(text, file.name);
}

/** 直接对 CSV 文本做结构合法性校验（便于示例 CSV 与纯文本测试复用）。 */
export function validateCsvText(rawText: string, fileName = "import.csv"): CsvFileValidation {
  const trimmed = rawText.replace(/^\uFEFF/, "").trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      kind: "empty_file",
      error: `文件「${fileName}」内容为空，请确认导出时包含表头与账目行。`,
    };
  }
  if (rawText.includes("\u0000") || /^<(!doctype|html|xml|\?xml)/i.test(trimmed) || /^[\[{]/.test(trimmed)) {
    return {
      ok: false,
      kind: "not_csv",
      error: "文件内容不是纯文本 CSV（检测到二进制、HTML 或 JSON 结构），请重新导出标准 CSV。",
    };
  }

  const table = parseCsvTable(rawText);
  if (table.headers.length < 3 || table.headers.every((h) => h.length === 0)) {
    return {
      ok: false,
      kind: "missing_columns",
      error: `未检测到有效的 CSV 多列表头（至少需要日期、金额、商户 3 列，当前仅识别到 ${table.headers.length} 列）。`,
    };
  }

  const seen = new Set<string>();
  for (const h of table.headers) {
    if (!h) {
      return {
        ok: false,
        kind: "invalid_header",
        error: "CSV 表头存在空白列名，请先补全或删除空列。",
      };
    }
    if (seen.has(h)) {
      return {
        ok: false,
        kind: "invalid_header",
        error: `CSV 表头存在重复列名「${h}」，请修改列名后再导入。`,
      };
    }
    seen.add(h);
  }

  if (table.rows.length === 0) {
    return {
      ok: false,
      kind: "no_data_rows",
      error: "CSV 仅包含表头，没有账目数据行。",
    };
  }

  return {
    ok: true,
    text: rawText,
    table,
    guessedMapping: guessImportMapping(table.headers),
  };
}

/** 校验用户当前的列映射配置（必需列完整 + 同一 CSV 列不重复映射）。 */
export function validateMappingSelection(mapping: ImportMapping): string | null {
  const missing = MAPPING_FIELDS.filter((f) => f.required && !mapping[f.key]);
  if (missing.length > 0) {
    return `缺少必需列映射：${missing.map((f) => f.label).join("、")}。`;
  }
  const usedBy = new Map<string, string>();
  for (const field of MAPPING_FIELDS) {
    const col = mapping[field.key];
    if (!col) continue;
    const prev = usedBy.get(col);
    if (prev) {
      return `列「${col}」不能同时映射到「${prev}」和「${field.label}」。`;
    }
    usedBy.set(col, field.label);
  }
  return null;
}

export function formatImporterError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/^YUNSHU_[A-Z_]+:\s*/, "")
    .trim();
  if (/size|16 MiB|20 MiB|exceeds/i.test(message)) return "文件超过大小上限，请拆分后分批导入。";
  if (/duplicate.*column|more than once/i.test(message)) return "存在重复列名或重复映射，请检查列映射配置。";
  if (/invalid xlsx|zip archive|workbook|worksheet|sharedStrings/i.test(message)) {
    return `Excel (.xlsx) 文件无法解析，请确认未加密且为标准 .xlsx 工作簿（${message}）。`;
  }
  if (/CSV requires|header|empty/i.test(message)) return "账单缺少有效表头或必需列（日期、金额、商户）。";
  if (/CSV|column|mapping/i.test(message)) return `账单格式或列映射有误：${message}`;
  return message || "导入处理失败，请检查文件后重试。";
}

function splitCsvHeaderLine(line: string): string[] {
  const parsed = parseCsvTable(line);
  return parsed.headers;
}

function csvEscapeCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function serializeCsvRows(headers: string[], rows: string[][]): string {
  return [
    headers.map(csvEscapeCell).join(","),
    ...rows.map((r) => headers.map((_, idx) => csvEscapeCell(r[idx] ?? "")).join(",")),
  ].join("\n");
}

function hasExactColFold(cols: string[], ...candidates: string[]): boolean {
  const set = new Set(cols.map((c) => c.toLowerCase()));
  return candidates.some((cand) => set.has(cand.toLowerCase()));
}

function hasAnyColFold(cols: string[], ...substrings: string[]): boolean {
  return cols.some((c) => {
    const low = c.toLowerCase();
    return substrings.some((sub) => low.includes(sub.toLowerCase()));
  });
}

function pickColOrdered(cols: string[], used: Set<string>, exclude: string[], ...aliases: string[]): string {
  for (const a of aliases) {
    const lowAlias = a.toLowerCase();
    const exact = cols.find(
      (c) =>
        c &&
        !used.has(c) &&
        !exclude.some((ex) => c.toLowerCase().includes(ex.toLowerCase())) &&
        c.toLowerCase() === lowAlias,
    );
    if (exact) {
      used.add(exact);
      return exact;
    }
    const partial = cols.find(
      (c) =>
        c &&
        !used.has(c) &&
        !exclude.some((ex) => c.toLowerCase().includes(ex.toLowerCase())) &&
        c.toLowerCase().includes(lowAlias),
    );
    if (partial) {
      used.add(partial);
      return partial;
    }
  }
  return "";
}

function detectAppleCardCurrency(cols: string[]): string {
  for (const col of cols) {
    const m = col.match(/Amount\s*\(([A-Za-z]{3})\)/i);
    if (m?.[1]) return m[1].toUpperCase();
  }
  return "USD";
}

function normalizeInternationalCSVLocal(
  cleaned: string,
  template: string,
  matchedCols: string[],
  mapping: ImportMapping,
): string {
  const table = parseCsvTable(cleaned);
  if (table.headers.length === 0) return cleaned;

  const headers = [...table.headers];
  const colIndex = new Map<string, number>();
  headers.forEach((h, idx) => {
    if (!colIndex.has(h)) colIndex.set(h, idx);
  });

  let appendCurrency = "";
  if (template === "apple_card" && !colIndex.has("Currency") && !hasExactColFold(matchedCols, "Currency")) {
    appendCurrency = detectAppleCardCurrency(matchedCols);
    headers.push("Currency");
  }

  const merchantIdx = mapping.merchant ? colIndex.get(mapping.merchant) : undefined;
  const descIdx = colIndex.get("Description");
  const payeeIdx = colIndex.get("Payee Name");
  const typeIdx = colIndex.get("Type");

  const nextRows = table.rows.map((row) => {
    const out = table.headers.map((_, idx) => row[idx] ?? "");
    if (merchantIdx != null && !out[merchantIdx]?.trim()) {
      if (template === "wise" && descIdx != null && out[descIdx]?.trim()) {
        out[merchantIdx] = out[descIdx]!.trim();
      } else if (template === "wise" && payeeIdx != null && out[payeeIdx]?.trim()) {
        out[merchantIdx] = out[payeeIdx]!.trim();
      } else if (template === "stripe" && typeIdx != null && out[typeIdx]?.trim()) {
        out[merchantIdx] = out[typeIdx]!.trim();
      }
    }
    if (appendCurrency) {
      out.push(appendCurrency);
    }
    return out;
  });

  return serializeCsvRows(headers, nextRows);
}

/**
 * 浏览器本地 CSV 模板与列映射识别（对齐 Go `DetectCSVFormat`）：
 * 支持微信、支付宝、工行/建行/中行/招行，以及 Apple Card / Wise / Stripe 多币种账单。
 */
export function detectCsvTemplateLocal(rawContent: string): CSVDetectionResult {
  const text = String(rawContent ?? "").replace(/^\uFEFF/, "");
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const emptyMap: ImportMapping = {
    date: "",
    amount: "",
    merchant: "",
    note: "",
    currency: "",
    direction: "",
    status: "",
    account: "",
    external_ref: "",
  };

  let headerIdx = -1;
  let template = "generic";
  let label = "通用 CSV 账单";
  let confidence = 0.5;
  let preambleHint = "";
  let matchedCols: string[] = [];
  let suggestedMapping: ImportMapping | null = null;

  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    const lower = line.normalize("NFKC").toLowerCase();
    if (!preambleHint) {
      if (lower.includes("中国工商银行") || lower.includes("工商银行") || lower.includes("icbc")) preambleHint = "icbc";
      else if (lower.includes("中国建设银行") || lower.includes("建设银行") || lower.includes("龙卡") || lower.includes("ccb")) preambleHint = "ccb";
      else if (lower.includes("招商银行") || lower.includes("一卡通") || lower.includes("cmb")) preambleHint = "cmb";
      else if (lower.includes("中国银行") || lower.includes("长城信用卡") || /\bboc\b/.test(lower)) preambleHint = "boc";
    }
    const cols = splitCsvHeaderLine(line);
    if (cols.length < 3) continue;

    const isWeChat =
      !hasExactColFold(cols, "交易分类", "收/付款方式", "商品说明", "交易订单号") &&
      hasExactColFold(cols, "交易时间") &&
      hasExactColFold(cols, "交易对方") &&
      (hasExactColFold(cols, "金额(元)", "支付方式") ||
        (hasExactColFold(cols, "金额") && hasExactColFold(cols, "收/支")));

    const isAlipay =
      hasExactColFold(cols, "交易时间") &&
      hasExactColFold(cols, "交易分类") &&
      hasExactColFold(cols, "交易对方") &&
      hasExactColFold(cols, "金额", "金额(元)", "收/付款方式", "商品说明", "交易订单号");

    const isAppleCard =
      hasExactColFold(cols, "Transaction Date") &&
      hasExactColFold(cols, "Type") &&
      (hasAnyColFold(cols, "Amount (") || hasExactColFold(cols, "Amount")) &&
      (hasExactColFold(cols, "Merchant") || hasExactColFold(cols, "Description")) &&
      (hasExactColFold(cols, "Clearing Date", "Category") || hasAnyColFold(cols, "Amount ("));

    const isStripe =
      hasExactColFold(cols, "id", "Balance Transaction ID") &&
      hasExactColFold(cols, "Created (UTC)", "Created date (UTC)", "Created") &&
      hasExactColFold(cols, "Amount", "Gross") &&
      hasExactColFold(cols, "Currency") &&
      hasExactColFold(cols, "Description", "Type", "Fee", "Net", "Customer Email");

    const isWise =
      !isStripe &&
      (hasExactColFold(cols, "TransferWise ID") ||
        (hasExactColFold(cols, "ID") && hasExactColFold(cols, "Date", "Created on", "Finished on"))) &&
      hasExactColFold(cols, "Amount", "Target amount (after fees)", "Source amount (after fees)") &&
      hasExactColFold(cols, "Currency", "Target currency", "Source currency") &&
      hasExactColFold(cols, "Description", "Merchant", "Payee Name", "Payer Name", "Payment Reference", "Target name");

    const hasDate = cols.some((c) => ["交易日期", "交易时间", "记账日期", "记账日", "交易日"].some((k) => c.includes(k)));
    const hasAmt = cols.some((c) => !c.includes("余额") && (c.includes("金额") || c.includes("支出") || c.includes("收入")));
    const hasDesc = cols.some((c) => ["摘要", "交易对方", "对方户名", "对方账户", "对方账号", "交易场所", "交易描述", "商户"].some((k) => c.includes(k)));

    if (isWeChat) {
      headerIdx = i;
      template = "wechat";
      label = "微信支付账单";
      confidence = 0.98;
      matchedCols = cols;
      break;
    }
    if (isAlipay) {
      headerIdx = i;
      template = "alipay";
      label = "支付宝交易流水";
      confidence = 0.98;
      matchedCols = cols;
      break;
    }
    if (isAppleCard) {
      headerIdx = i;
      template = "apple_card";
      label = "Apple Card 账单 CSV";
      confidence = 0.97;
      matchedCols = cols;
      const used = new Set<string>();
      const hasCurCol = hasExactColFold(cols, "Currency");
      suggestedMapping = {
        ...emptyMap,
        date: pickColOrdered(cols, used, [], "Transaction Date"),
        merchant: pickColOrdered(cols, used, [], "Merchant", "Description"),
        amount: pickColOrdered(cols, used, [], "Amount (USD)", "Amount (", "Amount"),
        direction: pickColOrdered(cols, used, [], "Type"),
        currency: hasCurCol ? pickColOrdered(cols, used, [], "Currency") : "Currency",
        note: pickColOrdered(cols, used, [], "Description", "Category"),
      };
      break;
    }
    if (isStripe) {
      headerIdx = i;
      template = "stripe";
      label = "Stripe 收支明细 CSV";
      confidence = 0.97;
      matchedCols = cols;
      const used = new Set<string>();
      suggestedMapping = {
        ...emptyMap,
        date: pickColOrdered(cols, used, [], "Created (UTC)", "Created date (UTC)", "Created"),
        amount: pickColOrdered(cols, used, ["fee", "net", "refunded"], "Amount", "Gross"),
        currency: pickColOrdered(cols, used, [], "Currency"),
        merchant: pickColOrdered(cols, used, [], "Description", "Customer Description", "Customer Email", "Statement Descriptor", "Type"),
        direction: pickColOrdered(cols, used, [], "Type", "Direction"),
        status: pickColOrdered(cols, used, [], "Status"),
        external_ref: pickColOrdered(cols, used, [], "Balance Transaction ID", "id"),
        note: pickColOrdered(cols, used, [], "Description", "Note"),
      };
      break;
    }
    if (isWise) {
      headerIdx = i;
      template = "wise";
      label = "Wise 多币种账单 CSV";
      confidence = 0.97;
      matchedCols = cols;
      const used = new Set<string>();
      suggestedMapping = {
        ...emptyMap,
        date: pickColOrdered(cols, used, [], "Date", "Created on", "Finished on"),
        amount: pickColOrdered(cols, used, ["balance", "fee"], "Amount", "Target amount (after fees)", "Source amount (after fees)"),
        currency: pickColOrdered(cols, used, ["fee"], "Currency", "Target currency", "Source currency"),
        merchant: pickColOrdered(cols, used, ["card", "balance"], "Merchant", "Payee Name", "Payer Name", "Target name", "Description"),
        direction: pickColOrdered(cols, used, [], "Direction"),
        account: pickColOrdered(cols, used, ["balance"], "Card Last Four Digits", "Account"),
        external_ref: pickColOrdered(cols, used, [], "TransferWise ID", "ID"),
        note: pickColOrdered(cols, used, [], "Note", "Payment Reference", "Description"),
      };
      break;
    }
    if (
      hasDate &&
      ((cols.some((c) => c.includes("交易场所")) && cols.some((c) => c.includes("摘要"))) ||
        (cols.some((c) => c.includes("交易金额(收入)") || c.includes("记账金额(收入)")) &&
          cols.some((c) => c.includes("交易金额(支出)") || c.includes("记账金额(支出)"))) ||
        (preambleHint === "icbc" && hasAmt && hasDesc))
    ) {
      headerIdx = i;
      template = "icbc";
      label = "中国工商银行账单";
      confidence = 0.96;
      matchedCols = cols;
      break;
    }
    if (
      hasDate &&
      (cols.some((c) => c.includes("交易地点/附言") || c.includes("对方账号与户名")) ||
        (cols.includes("币别") && cols.includes("钞汇") && hasAmt) ||
        (preambleHint === "ccb" && hasAmt && hasDesc))
    ) {
      headerIdx = i;
      template = "ccb";
      label = "中国建设银行账单";
      confidence = 0.96;
      matchedCols = cols;
      break;
    }
    if (
      hasDate &&
      (cols.some((c) => c.includes("业务摘要") || c.includes("对方账户名称") || c.includes("交易渠道/场所")) ||
        (cols.includes("收入金额") && cols.includes("支出金额") && cols.includes("余额")) ||
        (preambleHint === "boc" && hasAmt && hasDesc))
    ) {
      headerIdx = i;
      template = "boc";
      label = "中国银行账单";
      confidence = 0.96;
      matchedCols = cols;
      break;
    }
    if (
      ((line.includes("记账日期") || line.includes("交易日") || line.includes("记账日")) &&
        (line.includes("交易摘要") || line.includes("交易描述"))) ||
      (preambleHint === "cmb" && hasDate && hasAmt && hasDesc)
    ) {
      headerIdx = i;
      template = "cmb";
      label = "招商银行账单";
      confidence = 0.95;
      matchedCols = cols;
      break;
    }
  }

  if (headerIdx < 0) {
    headerIdx = lines.findIndex((l) => l.trim().includes(","));
    if (headerIdx < 0) headerIdx = 0;
    matchedCols = splitCsvHeaderLine(lines[headerIdx] ?? "");
  }

  if (!suggestedMapping) {
    const usedCols = new Set<string>();
    suggestedMapping = {
      ...emptyMap,
      date: pickColOrdered(matchedCols, usedCols, [], "交易日期", "交易时间", "交易日", "记账日期", "记账日", "日期", "date", "时间"),
      amount: pickColOrdered(matchedCols, usedCols, ["余额", "收入"], "金额(元)", "人民币金额", "交易金额(支出)", "记账金额(支出)", "交易金额", "记账金额", "支出金额", "金额", "amount", "支出"),
      merchant: pickColOrdered(matchedCols, usedCols, ["卡号", "余额"], "交易对方", "对方账户名称", "对方账号与户名", "对方户名", "商户名称", "商户", "merchant", "交易描述", "交易场所", "交易摘要", "业务摘要", "摘要"),
      direction: pickColOrdered(matchedCols, usedCols, [], "收/支", "借/贷", "方向", "direction", "交易类型"),
      currency: pickColOrdered(matchedCols, usedCols, [], "交易币种", "记账币种", "币种", "币别", "currency"),
      account: pickColOrdered(matchedCols, usedCols, ["余额", "对方"], "支付方式", "收/付款方式", "卡号末四位", "卡号后四位", "交易卡号", "账户", "卡号", "account"),
      external_ref: pickColOrdered(matchedCols, usedCols, [], "交易单号", "交易订单号", "交易流水号", "流水号", "external_ref"),
      status: pickColOrdered(matchedCols, usedCols, [], "当前状态", "交易状态", "状态", "status"),
      note: pickColOrdered(matchedCols, usedCols, [], "商品说明", "商品", "交易地点/附言", "附言", "备注", "说明", "交易渠道/场所", "交易场所", "交易摘要", "业务摘要", "摘要", "note"),
    };
  }

  let cleaned_csv = lines.slice(headerIdx).join("\n");
  if (template === "apple_card" || template === "wise" || template === "stripe") {
    cleaned_csv = normalizeInternationalCSVLocal(cleaned_csv, template, matchedCols, suggestedMapping);
  }

  return {
    template,
    label,
    confidence,
    header_row_index: headerIdx,
    skipped_lines: headerIdx,
    suggested_mapping: suggestedMapping,
    cleaned_csv,
  };
}

// ---- 浏览器预览镜像计算与会话态待确认缓存 ----

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function parseAmountMinorPreview(raw: string): { ok: true; minor: number } | { ok: false; reason: string } {
  let s = raw.trim();
  if (!s) return { ok: false, reason: "金额为空" };
  let sign = "";
  if (s.startsWith("-") || s.startsWith("+")) {
    sign = s[0]!;
    s = s.slice(1).trim();
  }
  for (const sym of ["¥", "￥", "$", "€", "£"]) {
    if (s.startsWith(sym)) {
      s = s.slice(sym.length).trim();
      break;
    }
  }
  if (s.startsWith("-") || s.startsWith("+")) {
    return { ok: false, reason: `金额包含多个正负号「${raw}」` };
  }
  const full = `${sign}${s}`;
  if (/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{3,}$/.test(full)) {
    return { ok: false, reason: `金额「${raw}」超过两位小数，请先保留到分` };
  }
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(full)) {
    return { ok: false, reason: `金额格式无效「${raw}」` };
  }
  const cleaned = full.replace(/,/g, "");
  const neg = cleaned.startsWith("-");
  const unsigned = cleaned.replace(/^[+-]/, "");
  const [intPart = "0", fracRaw = ""] = unsigned.split(".");
  const frac = fracRaw.padEnd(2, "0").slice(0, 2);
  const absMinor = Number(intPart) * 100 + Number(frac);
  if (!Number.isSafeInteger(absMinor)) {
    return { ok: false, reason: `金额数值过大「${raw}」` };
  }
  return { ok: true, minor: neg ? -absMinor : absMinor };
}

function formatValidatedDateParts(
  y: number,
  mo: number,
  d: number,
  hh: number,
  mm: number,
  ss: number,
  raw: string,
): { ok: true; businessDate: string; occurredAt: string } | { ok: false; reason: string } {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, reason: `日期不存在「${raw}」（如月份或日超出范围）` };
  }
  if (hh > 23 || mm > 59 || ss > 59) {
    return { ok: false, reason: `时间格式无效「${raw}」` };
  }
  const ymd = `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const hms = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  return { ok: true, businessDate: ymd, occurredAt: `${ymd}T${hms}+08:00` };
}

function parseDatePreview(raw: string): { ok: true; businessDate: string; occurredAt: string } | { ok: false; reason: string } {
  const s = raw.trim();
  if (!s) return { ok: false, reason: "交易日期为空" };
  const ymdMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (ymdMatch) {
    return formatValidatedDateParts(
      Number(ymdMatch[1]),
      Number(ymdMatch[2]),
      Number(ymdMatch[3]),
      Number(ymdMatch[4] ?? "12"),
      Number(ymdMatch[5] ?? "0"),
      Number(ymdMatch[6] ?? "0"),
      raw,
    );
  }
  const mdyMatch = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (mdyMatch) {
    return formatValidatedDateParts(
      Number(mdyMatch[3]),
      Number(mdyMatch[1]),
      Number(mdyMatch[2]),
      Number(mdyMatch[4] ?? "12"),
      Number(mdyMatch[5] ?? "0"),
      Number(mdyMatch[6] ?? "0"),
      raw,
    );
  }
  const dmyMatch = s.match(/^(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmyMatch) {
    return formatValidatedDateParts(
      Number(dmyMatch[3]),
      Number(dmyMatch[2]),
      Number(dmyMatch[1]),
      Number(dmyMatch[4] ?? "12"),
      Number(dmyMatch[5] ?? "0"),
      Number(dmyMatch[6] ?? "0"),
      raw,
    );
  }
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const ymd = new Date(parsed + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return { ok: true, businessDate: ymd, occurredAt: new Date(parsed).toISOString() };
  }
  return { ok: false, reason: `日期格式无效「${raw}」（支持 YYYY-MM-DD / YYYY/MM/DD / MM/DD/YYYY）` };
}

function normalizeDirection(raw: string, signedMinor: number): { ok: true; direction: string } | { ok: false; reason: string } {
  const s = raw.normalize("NFKC").trim().toLowerCase();
  if (!s || s === "adjustment") {
    return { ok: true, direction: signedMinor < 0 ? "refund" : "expense" };
  }
  if (
    s === "expense" ||
    s === "支出" ||
    s === "消费" ||
    s === "purchase" ||
    s === "debit" ||
    s === "out" ||
    s === "fee" ||
    s === "stripe_fee"
  ) {
    return { ok: true, direction: "expense" };
  }
  if (s === "income" || s === "收入" || s === "入账" || s === "in" || s === "charge" || s === "deposit") {
    return { ok: true, direction: "income" };
  }
  if (s === "refund" || s === "退款" || s === "credit") {
    return { ok: true, direction: "refund" };
  }
  if (
    s === "transfer" ||
    s === "转账" ||
    s === "不计收支" ||
    s === "中性交易" ||
    s === "/" ||
    s === "payment" ||
    s === "payout"
  ) {
    return { ok: true, direction: "transfer" };
  }
  return { ok: false, reason: `无法识别的收支方向「${raw}」` };
}

function normalizeMerchantPreview(s: string): string {
  return s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function entryFingerprint(businessDate: string, amountMinor: number, merchant: string, currency: string, direction: string): string {
  return `${businessDate}|${amountMinor}|${normalizeMerchantPreview(merchant)}|${currency}|${direction}`;
}

function previewDraftToEntryRow(draft: ImportDraft): EntryRow {
  const e = draft.entry;
  return {
    entry_id: e.entry_id,
    business_date: e.business_date,
    occurred_at: e.occurred_at,
    merchant_name: e.merchant_name,
    category_id: e.category_id,
    category_name: "待归类",
    account_name: e.account_id.startsWith("acct_csv_")
      ? e.currency && e.currency !== "CNY"
        ? `CSV 导入 (${e.currency})`
        : "CSV 导入"
      : e.account_id,
    amount_minor: e.amount_minor,
    currency: e.currency,
    direction: e.direction,
    status: "pending",
    pending_reason: e.pending_reason ?? "missing_evidence",
    source_ref_count: e.source_refs.length || 1,
    revision: e.revision || 1,
  };
}

// 浏览器预览模式会话态已提交记录（按 dataset 隔离），刷新页面自动清零
type DatasetKey = "demo" | "real";
interface SessionImportStore {
  demo: { rows: EntryRow[]; refs: Set<string>; fingerprints: Set<string> };
  real: { rows: EntryRow[]; refs: Set<string>; fingerprints: Set<string> };
}

const sessionStore: SessionImportStore = {
  demo: { rows: [], refs: new Set(), fingerprints: new Set() },
  real: { rows: [], refs: new Set(), fingerprints: new Set() },
};
let sessionCacheSnapshot: { demo: EntryRow[]; real: EntryRow[] } = { demo: [], real: [] };
const sessionListeners = new Set<() => void>();

function emitSession() {
  sessionCacheSnapshot = {
    demo: [...sessionStore.demo.rows],
    real: [...sessionStore.real.rows],
  };
  for (const fn of sessionListeners) fn();
}

function subscribeSession(listener: () => void) {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function getSessionSnapshot() {
  return sessionCacheSnapshot;
}

export function sessionImportedRows(dataset: "real" | "demo"): EntryRow[] {
  return sessionCacheSnapshot[dataset];
}

/** 订阅当前数据集在浏览器预览会话中新导入的待确认账目。 */
export function useSessionImportedEntries(dataset: string | undefined): EntryRow[] {
  const snap = useSyncExternalStore(subscribeSession, getSessionSnapshot, getSessionSnapshot);
  if (!isPreview()) return [];
  return dataset === "real" ? snap.real : snap.demo;
}

export function resetSessionImportedEntries(dataset?: DatasetKey) {
  if (!dataset || dataset === "demo") {
    sessionStore.demo = { rows: [], refs: new Set(), fingerprints: new Set() };
  }
  if (!dataset || dataset === "real") {
    sessionStore.real = { rows: [], refs: new Set(), fingerprints: new Set() };
  }
  emitSession();
}

export function previewCSVLocally(
  csvText: string,
  mapping: ImportMapping,
  existingEntries: EntryRow[],
  dataset: DatasetKey,
): ImportPreview {
  const table = parseCsvTable(csvText);
  const fileHash = fnv1aHex(csvText);
  const previewId = `prv_${fileHash}`;
  const batchId = `imp_${fnv1aHex(`${IMPORT_SOURCE_ID}:${fileHash}`)}`;

  const existingFingerprints = new Set<string>(
    existingEntries.map((r) =>
      entryFingerprint(r.business_date, r.amount_minor, r.merchant_name ?? "", r.currency, r.direction),
    ),
  );
  const sessionBucket = sessionStore[dataset];
  for (const fp of sessionBucket.fingerprints) existingFingerprints.add(fp);

  const seenRefs = new Set<string>(sessionBucket.refs);
  const seenBatchIdentities = new Set<string>();
  const drafts: ImportDraft[] = [];
  const failures: ImportFailure[] = [...table.parseErrors];
  let duplicateCount = 0;

  const colIndex = new Map<string, number>();
  table.headers.forEach((h, idx) => colIndex.set(h, idx));
  const getCol = (row: string[], colName: string) => {
    if (!colName) return "";
    const idx = colIndex.get(colName);
    return idx != null && idx < row.length ? (row[idx] ?? "").trim() : "";
  };

  table.rows.forEach((row, idx) => {
    const lineNo = table.rowLineNumbers[idx] ?? idx + 2;
    if (row.length !== table.headers.length) {
      failures.push({
        row: lineNo,
        reason: `列数不匹配（当前行 ${row.length} 列，表头 ${table.headers.length} 列）`,
      });
      return;
    }

    const dateRes = parseDatePreview(getCol(row, mapping.date));
    if (!dateRes.ok) {
      failures.push({ row: lineNo, reason: dateRes.reason });
      return;
    }

    const amtRes = parseAmountMinorPreview(getCol(row, mapping.amount));
    if (!amtRes.ok) {
      failures.push({ row: lineNo, reason: amtRes.reason });
      return;
    }

    const rawDir = getCol(row, mapping.direction);
    const dirRes = normalizeDirection(rawDir, amtRes.minor);
    if (!dirRes.ok) {
      failures.push({ row: lineNo, reason: dirRes.reason });
      return;
    }

    const merchant = getCol(row, mapping.merchant);
    if (!merchant) {
      failures.push({ row: lineNo, reason: "商户名称不能为空" });
      return;
    }

    const rawCurrency = getCol(row, mapping.currency).toUpperCase();
    const currency = rawCurrency || "CNY";
    if (!/^[A-Z]{3}$/.test(currency)) {
      failures.push({ row: lineNo, reason: `币种代码无效「${rawCurrency}」（需 3 位字母如 CNY）` });
      return;
    }

    const negative = amtRes.minor < 0;
    const absMinor = Math.abs(amtRes.minor);
    const rawAccount = getCol(row, mapping.account);
    const accountId =
      rawAccount && rawAccount.startsWith("acct_")
        ? rawAccount
        : `acct_csv_${currency.toLowerCase()}`;
    const note = getCol(row, mapping.note) || null;
    const extRef = getCol(row, mapping.external_ref) || null;

    // 全部导入账目强制进 pending，并按口径标注具体 pending_reason
    let pendingReason = "missing_evidence";
    if (negative && rawDir && dirRes.direction !== "refund") {
      pendingReason = "source_conflict";
    } else if (negative && !rawDir) {
      pendingReason = "amount_inferred";
    } else if (rawAccount && !rawAccount.startsWith("acct_")) {
      pendingReason = "invalid_mapping";
    }

    const fp = entryFingerprint(dateRes.businessDate, absMinor, merchant, currency, dirRes.direction);
    const batchKey = extRef ? `ref:${extRef}` : `fp:${fp}`;
    const isDuplicate =
      (extRef != null && seenRefs.has(extRef)) ||
      existingFingerprints.has(fp) ||
      seenBatchIdentities.has(batchKey);

    if (isDuplicate) {
      duplicateCount++;
    }
    seenBatchIdentities.add(batchKey);

    const rawJson = JSON.stringify(row);
    const lineageHex = fnv1aHex(`${IMPORT_SOURCE_ID}:${lineNo}:${rawJson}`);
    const entryId = `led_imp_${lineageHex}`;

    drafts.push({
      row: lineNo,
      raw_row: rawJson,
      entry: {
        entry_id: entryId,
        occurred_at: dateRes.occurredAt,
        business_date: dateRes.businessDate,
        amount_minor: absMinor,
        currency,
        direction: dirRes.direction,
        account_id: accountId,
        category_id: null,
        merchant_name: merchant,
        note,
        status: "pending",
        pending_reason: isDuplicate ? "duplicate_candidate" : pendingReason,
        confirmed_at: null,
        excluded_reason: null,
        dedupe_key: fnv1aHex(`${IMPORT_SOURCE_ID}|${fp}|${extRef ?? ""}`),
        import_batch_id: batchId,
        lineage_id: `lin_${lineageHex}`,
        external_ref: extRef,
        revision: 1,
        source_refs: [IMPORT_SOURCE_ID],
      },
    });
  });

  return {
    preview_id: previewId,
    batch_id: batchId,
    source_id: IMPORT_SOURCE_ID,
    file_hash: fileHash,
    mapping,
    drafts,
    failures,
    duplicate_count: duplicateCount,
  };
}

function commitImportLocally(preview: ImportPreview, dataset: DatasetKey): ImportResult {
  const bucket = sessionStore[dataset];
  const existingIds = new Set(bucket.rows.map((r) => r.entry_id));
  let imported = 0;
  let duplicates = 0;
  const entryIds: string[] = [];

  for (const draft of preview.drafts) {
    const e = draft.entry;
    const fp = entryFingerprint(e.business_date, e.amount_minor, e.merchant_name ?? "", e.currency, e.direction);
    const alreadyDuplicate =
      e.pending_reason === "duplicate_candidate" ||
      existingIds.has(e.entry_id) ||
      (e.external_ref != null && bucket.refs.has(e.external_ref)) ||
      bucket.fingerprints.has(fp);

    if (alreadyDuplicate) {
      duplicates++;
      continue;
    }

    bucket.rows.unshift(previewDraftToEntryRow(draft));
    existingIds.add(e.entry_id);
    bucket.fingerprints.add(fp);
    if (e.external_ref) bucket.refs.add(e.external_ref);
    imported++;
    entryIds.push(e.entry_id);
  }

  if (imported > 0) emitSession();

  return {
    imported,
    duplicates,
    failure_report: preview.failures,
    entry_ids: entryIds,
  };
}

/**
 * 执行 CSV 预览（Step 2 → Step 3）：
 * - MyGo 桌面环境直接走 Go `Importer.ConfigureSource / ConfigureMapping / PreviewCSV`
 * - 浏览器预览模式走精确镜像引擎，依据现有账本流水识别重复与失败行
 */
export async function executeImportPreview(params: {
  csvText: string;
  mapping: ImportMapping;
  existingEntries: EntryRow[];
  dataset: string | undefined;
}): Promise<ImportPreview> {
  const mappingErr = validateMappingSelection(params.mapping);
  if (mappingErr) {
    throw new Error(mappingErr);
  }

  if (!isPreview()) {
    await Importer.configureSource(IMPORT_SOURCE_ID);
    await Importer.configureMapping(params.mapping);
    return Importer.previewCSV(params.csvText);
  }

  const ds: DatasetKey = params.dataset === "real" ? "real" : "demo";
  return previewCSVLocally(params.csvText, params.mapping, params.existingEntries, ds);
}

/**
 * 提交已预览的导入批次（Step 3 → Step 4）：
 * 所有成功行均以 `pending` 状态入队，不直接计入合计。
 */
export async function executeImportCommit(params: {
  preview: ImportPreview;
  dataset: string | undefined;
}): Promise<ImportResult> {
  if (!isPreview()) {
    return Importer.commitImport(params.preview);
  }
  const ds: DatasetKey = params.dataset === "real" ? "real" : "demo";
  return commitImportLocally(params.preview, ds);
}

/** 计算预览阶段的清晰三分类统计：可新导入 / 失败行 / 重复跳过 */
export function summarizePreviewCounts(preview: ImportPreview): {
  importableCount: number;
  failureCount: number;
  duplicateCount: number;
} {
  const duplicateCount = Math.min(preview.duplicate_count, preview.drafts.length);
  const importableCount = Math.max(0, preview.drafts.length - duplicateCount);
  return {
    importableCount,
    failureCount: preview.failures.length,
    duplicateCount,
  };
}
