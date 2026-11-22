import { useMemo, useState, type ChangeEvent } from "react";
import { AlertCircle, Check, ChevronLeft, ChevronRight, FileUp, Loader2, Upload, X } from "lucide-react";
import { Importer, type ImportFailure, type ImportMapping, type ImportPreview, type ImportResult } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

type Step = 1 | 2 | 3 | 4;
type MappingKey = keyof ImportMapping;
const REQUIRED: MappingKey[] = ["date", "amount", "merchant"];
const OPTIONAL: MappingKey[] = ["note", "currency", "direction", "status", "account", "external_ref"];
const LABELS: Record<MappingKey, string> = { date: "日期", amount: "金额", merchant: "商户", note: "备注", currency: "币种", direction: "方向", status: "状态", account: "账户", external_ref: "流水号" };
const HEADER_ALIASES: Record<MappingKey, string[]> = {
  date: ["date", "occurred_at", "日期", "交易日期", "时间"], amount: ["amount", "金额", "交易金额"], merchant: ["merchant", "merchant_name", "商户", "商户名称", "交易对方"], note: ["note", "备注"], currency: ["currency", "币种"], direction: ["direction", "方向"], status: ["status", "状态"], account: ["account_id", "账户"], external_ref: ["external_ref", "流水号"],
};

export interface ImportWizardProps { open: boolean; onClose: () => void; onImported?: () => void; }

function guessMapping(headers: string[]): ImportMapping {
  const result = Object.fromEntries(Object.keys(LABELS).map((key) => [key, ""])) as unknown as ImportMapping;
  for (const key of Object.keys(LABELS) as MappingKey[]) result[key] = headers.find((header) => HEADER_ALIASES[key].includes(header.trim().toLowerCase())) ?? "";
  return result;
}

function parseRows(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim().length > 0);
  const split = (line: string) => line.split(",").map((cell) => cell.trim().replace(/^"|"$/g, ""));
  return { headers: lines.length ? split(lines[0] ?? "") : [], rows: lines.slice(1, 6).map(split) };
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/size|16 MiB|exceeds/i.test(message)) return "文件超过 16 MiB，无法导入。";
  if (/empty|header|CSV requires/i.test(message)) return "CSV 为空或缺少表头。";
  if (/CSV|column|mapping/i.test(message)) return "CSV 格式或列映射不正确。";
  return message || "导入失败，请重试。";
}

export function ImportWizard({ open, onClose, onImported }: ImportWizardProps) {
  const [step, setStep] = useState<Step>(1);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [mapping, setMapping] = useState<ImportMapping>(() => guessMapping([]));
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parsed = useMemo(() => parseRows(text), [text]);
  const missingRequired = REQUIRED.filter((key) => !mapping[key]);
  if (!open) return null;

  const chooseFile = async (candidate: File | null) => {
    setError("");
    if (!candidate) return;
    if (!candidate.name.toLowerCase().endsWith(".csv")) { setError("请选择 CSV 文件。"); return; }
    if (candidate.size === 0) { setError("文件为空，无法导入。"); return; }
    if (candidate.size > 16 * 1024 * 1024) { setError("文件超过 16 MiB，无法导入。"); return; }
    const contents = await candidate.text(); setFile(candidate); setText(contents); setMapping(guessMapping(parseRows(contents).headers)); setStep(2);
  };
  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => { void chooseFile(event.target.files?.[0] ?? null); };
  const previewCSV = async () => {
    if (missingRequired.length) { setError("请先映射必需列：" + missingRequired.map((key) => LABELS[key]).join("、")); return; }
    setBusy(true); setError("");
    try { await Importer.configureSource("src_csv_ui"); await Importer.configureMapping(mapping); const next = await Importer.previewCSV(text); setPreview(next); setStep(3); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  };
  const commit = async () => {
    if (!preview) return;
    setBusy(true); setError("");
    try { setResult(await Importer.commitImport(preview)); setStep(4); onImported?.(); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  };
  const close = () => { if (!busy) { setStep(1); setFile(null); setText(""); setPreview(null); setResult(null); setError(""); onClose(); } };
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-labelledby="import-wizard-title">
    <div className="flex max-h-[min(760px,calc(100vh-2rem))] w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-background shadow-lg">
      <header className="flex items-start justify-between border-b px-5 py-4"><div><h2 id="import-wizard-title" className="text-base font-semibold">导入账单</h2><p className="mt-1 text-xs text-muted-foreground">选文件 → 列映射 → 预览 → 提交</p></div><Button size="icon-sm" variant="ghost" onClick={close} aria-label="关闭"><X className="size-4" /></Button></header>
      <div className="flex items-center gap-1 border-b px-5 py-3 text-xs">{["选文件", "列映射", "预览结果", "提交"].map((label, index) => <span key={label} className={cn("flex items-center gap-1", step === index + 1 ? "font-medium text-foreground" : "text-muted-foreground")}><span className="grid size-5 place-items-center rounded-full border">{index + 1}</span>{label}{index < 3 && <ChevronRight className="size-3" />}</span>)}</div>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {error && <div className="mb-4 flex items-start gap-2 rounded-md border border-negative/30 bg-negative/5 px-3 py-2 text-sm text-negative" role="alert"><AlertCircle className="mt-0.5 size-4 shrink-0" />{error}</div>}
        {step === 1 && <div className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center"><FileUp className="size-8 text-muted-foreground" /><p className="text-sm font-medium">拖入或选择 CSV</p><p className="text-xs text-muted-foreground">支持单个文件，最大 16 MiB。原始内容只在本次预览中处理。</p><label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"><Upload className="size-3.5" />选择文件<input type="file" accept=".csv,text/csv" className="sr-only" onChange={onFileChange} /></label></div>}
        {step === 2 && <div className="grid gap-5"><div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"><span className="truncate">{file?.name}</span><span className="num shrink-0 text-xs text-muted-foreground">{file ? Math.ceil(file.size / 1024) + " KiB" : ""} · 约 {Math.max(0, text.split(/\r?\n/).length - 1)} 行</span></div><div><h3 className="text-sm font-medium">列映射</h3><p className="mt-1 text-xs text-muted-foreground">系统已按表头自动猜测。日期、金额、商户为必需列。</p><div className="mt-3 grid gap-2 sm:grid-cols-2">{[...REQUIRED, ...OPTIONAL].map((key) => <label key={key} className="grid gap-1 text-xs"><span>{LABELS[key]}{REQUIRED.includes(key) && <span className="text-negative"> *</span>}</span><Select value={mapping[key] || "__none"} onValueChange={(value) => setMapping((current) => ({ ...current, [key]: value === "__none" ? "" : value }))}><SelectTrigger size="sm" className="w-full"><SelectValue placeholder="未映射" /></SelectTrigger><SelectContent><SelectItem value="__none">未映射</SelectItem>{parsed.headers.map((header) => <SelectItem key={header} value={header}>{header}</SelectItem>)}</SelectContent></Select></label>)}</div></div><div><h3 className="text-sm font-medium">前 5 行预览</h3><div className="mt-2 overflow-x-auto rounded-md border"><table className="w-full text-xs"><thead><tr>{parsed.headers.map((header) => <th key={header} className="border-b px-2 py-2 text-left font-medium">{header}</th>)}</tr></thead><tbody>{parsed.rows.map((row, index) => <tr key={index}>{parsed.headers.map((_, column) => <td key={column} className="border-b px-2 py-2">{row[column] ?? ""}</td>)}</tr>)}</tbody></table></div></div></div>}
        {step === 3 && preview && <div className="grid gap-4"><div className="grid gap-3 sm:grid-cols-3"><Summary label="可导入" value={preview.drafts.length} /><Summary label="失败行" value={preview.failures.length} tone={preview.failures.length ? "negative" : undefined} /><Summary label="重复候选" value={preview.duplicate_count} tone={preview.duplicate_count ? "warning" : undefined} /></div><p className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-sm text-warning">导入的账会先进入待确认，不会直接计入合计。重复候选不会重复导入。</p>{preview.failures.length > 0 && <FailureList failures={preview.failures} />}</div>}
        {step === 4 && result && <div className="grid gap-4 py-6 text-center"><Check className="mx-auto size-9 text-positive" /><h3 className="text-base font-semibold">导入预览已提交</h3><div className="grid grid-cols-3 gap-3 text-sm"><Summary label="导入" value={result.imported} /><Summary label="跳过重复" value={result.duplicates} /><Summary label="失败行" value={result.failure_report.length} /></div><p className="text-sm text-muted-foreground">新账目会在待确认队列中等待处理，确认后才计入合计。</p><Button onClick={close}>去处理待确认</Button></div>}
      </div>
      {step !== 4 && <footer className="flex items-center justify-between border-t px-5 py-3"><Button variant="ghost" size="sm" disabled={busy || step === 1} onClick={() => setStep((current) => Math.max(1, current - 1) as Step)}><ChevronLeft className="size-4" />上一步</Button>{step === 1 ? <span /> : step === 2 ? <Button size="sm" disabled={busy || missingRequired.length > 0} onClick={() => void previewCSV()}>{busy && <Loader2 className="size-3.5 animate-spin" />}生成预览</Button> : <Button size="sm" disabled={busy || !preview} onClick={() => void commit()}>{busy && <Loader2 className="size-3.5 animate-spin" />}提交导入</Button>}</footer>}
    </div>
  </div>;
}

function Summary({ label, value, tone }: { label: string; value: number; tone?: "negative" | "warning" }) { return <div className="rounded-md border px-3 py-3 text-center"><div className={cn("num text-xl font-semibold", tone === "negative" ? "text-negative" : tone === "warning" ? "text-warning" : "text-foreground")}>{value}</div><div className="mt-1 text-xs text-muted-foreground">{label}</div></div>; }
function FailureList({ failures }: { failures: ImportFailure[] }) { return <div><h3 className="text-sm font-medium">失败行（不会静默丢弃）</h3><ul className="mt-2 max-h-48 overflow-y-auto rounded-md border text-xs"><li className="grid grid-cols-[4rem_1fr] gap-2 border-b bg-muted/40 px-3 py-2 font-medium"><span>行</span><span>原因</span></li>{failures.map((failure, index) => <li key={index} className="grid grid-cols-[4rem_1fr] gap-2 border-b px-3 py-2"><span className="num">{failure.row || "—"}</span><span>{failure.reason}</span></li>)}</ul></div>; }
