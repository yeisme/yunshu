import { ClockAlert, AlertTriangle } from "@/lib/ink-icons";
import { CopyCheck, FileWarning, GitCompareArrows } from "lucide-react";
import type { ImportFailure, ImportPairSuggestion, ImportPreview } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { money } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import { summarizePreviewCounts } from "@/lib/import-preview";

export interface ImportStepPreviewProps {
  preview: ImportPreview;
  pairSuggestions?: ImportPairSuggestion[];
}

const DIRECTION_LABEL: Record<string, string> = {
  expense: "支出",
  income: "收入",
  refund: "退款",
  transfer: "转账",
};

const PENDING_REASON_LABEL: Record<string, string> = {
  missing_evidence: "缺凭据",
  amount_inferred: "金额推断",
  source_conflict: "来源冲突",
  duplicate_candidate: "疑似重复",
  invalid_mapping: "账户待映射",
};

/** Step 3：预览结果（可导入 / 失败行 / 重复行三类计数 + 失败原因明细 + pending 口径声明） */
export function ImportStepPreview({ preview, pairSuggestions = [] }: ImportStepPreviewProps) {
  const { importableCount, failureCount, duplicateCount } = summarizePreviewCounts(preview);
  const sampleDrafts = preview.drafts.slice(0, 8);
  // 手机：六列样本表换成堆叠行（商户 + 金额一行，业务日 · 方向 · 行号一行，入库状态徽章一行）
  const isMobile = useIsMobile();

  return (
    <div className="flex flex-col gap-4" data-testid="import-step-3">
      {/* 三类计数 KPI */}
      <div className="grid gap-3 sm:grid-cols-3">
        <PreviewCountCard
          label="可导入（待确认）"
          value={importableCount}
          tone="positive"
          hint="全部先入待确认队列"
          testId="preview-count-importable"
        />
        <PreviewCountCard
          label="失败行（不会静默丢弃）"
          value={failureCount}
          tone={failureCount > 0 ? "negative" : "neutral"}
          hint={failureCount > 0 ? "已列出具体行号与原因" : "全部数据行格式合法"}
          testId="preview-count-failures"
        />
        <PreviewCountCard
          label="重复行（将跳过）"
          value={duplicateCount}
          tone={duplicateCount > 0 ? "warning" : "neutral"}
          hint={duplicateCount > 0 ? `将跳过 ${duplicateCount} 条重复` : "未检测到重复"}
          testId="preview-count-duplicates"
        />
      </div>

      {/* 明确声明：导入的账不会直接计入合计 */}
      <div
        className="flex items-start gap-2.5 rounded-lg border border-warning/35 bg-warning-bg px-3.5 py-2.5 text-xs text-foreground"
        role="status"
        data-testid="import-pending-notice"
      >
        <ClockAlert className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">导入的账不会直接计入合计</span>
          <span className="text-muted-foreground">
            可导入的 {importableCount} 笔账目会全部进入「待确认队列」，人工核对确认后才会影响本月或近 30 天合计。
            {duplicateCount > 0 ? ` 已识别 ${duplicateCount} 条重复，提交时将自动跳过。` : ""}
          </span>
        </div>
      </div>

      {duplicateCount > 0 && (
        <div className="flex items-center gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          <CopyCheck className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="num">已跳过 {duplicateCount} 条重复候选（按流水号或日期+金额+商户去重，不重复写入）。</span>
        </div>
      )}

      {pairSuggestions.length > 0 && (
        <details className="rounded-lg border bg-muted/20 px-3.5 py-2.5 text-xs" data-testid="import-pair-suggestions">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-foreground">
            <span className="flex items-center gap-1.5">
              <GitCompareArrows className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              疑似内部转账 / 退款配对建议（{pairSuggestions.length} 组）
            </span>
            <span className="text-2xs font-normal text-muted-foreground">展开核对</span>
          </summary>
          <ul className="mt-2.5 flex flex-col divide-y divide-border/70 border-t border-border/70 pt-2">
            {pairSuggestions.map((pair) => (
              <li key={`${pair.kind}-${pair.first_row}-${pair.second_row}`} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline" className="h-5 px-1.5 text-2xs">
                      {pair.kind === "refund_pair" ? "疑似退款配对" : "疑似内部转账"}
                    </Badge>
                    <span className="truncate font-medium text-foreground">{pair.merchant}</span>
                    <span className="num text-2xs text-muted-foreground">
                      第 {pair.first_row} 行 ↔ 第 {pair.second_row} 行
                    </span>
                  </div>
                  <p className="text-2xs text-muted-foreground">{pair.reason}</p>
                </div>
                <span className="num shrink-0 font-medium text-foreground">{money(pair.amount_minor)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* 失败行详细原因列表（永不静默丢弃） */}
      <section aria-label="失败行明细" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <FileWarning className="size-4 text-negative" strokeWidth={1.75} aria-hidden="true" />
            失败行与原因（不会静默丢弃）
          </h3>
          <span className="num text-xs text-muted-foreground">{failureCount} 条</span>
        </div>
        {failureCount === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
            未发现格式错误或无效行。
          </p>
        ) : (
          <FailureReasonTable failures={preview.failures} />
        )}
      </section>

      {/* 待导入行预览样本 */}
      <section aria-label="待导入账目样本" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-x-2 gap-y-0.5 max-md:flex-wrap">
          <h3 className="text-sm font-semibold text-foreground">
            解析样本预览（前 {sampleDrafts.length} 条 · 全部进入待确认）
          </h3>
          <span className="num text-xs whitespace-nowrap text-muted-foreground">共 {preview.drafts.length} 条有效记录</span>
        </div>
        {preview.drafts.length === 0 ? (
          <div className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3 py-2.5 text-xs text-negative" role="alert">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>没有可导入的有效数据行，请修正上方失败行后重新选择 CSV。</span>
          </div>
        ) : isMobile ? (
          <ul className="divide-y overflow-hidden rounded-lg border" data-testid="import-preview-mobile-list">
            {sampleDrafts.map((draft) => {
              const e = draft.entry;
              const isDup = e.pending_reason === "duplicate_candidate";
              return (
                <li key={`${draft.row}-${e.entry_id}`} className={cn("flex min-h-14 items-start gap-3 px-3 py-2.5", isDup && "opacity-60")}>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate text-sm font-medium text-foreground">{e.merchant_name ?? "—"}</span>
                    <span className="num text-xs text-muted-foreground">
                      {e.business_date} · {DIRECTION_LABEL[e.direction] ?? e.direction} · 第 {draft.row} 行
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "h-5 px-1.5 text-2xs",
                        isDup ? "border-warning/35 bg-warning-bg text-warning" : "border-border text-muted-foreground",
                      )}
                    >
                      {isDup
                        ? "重复跳过"
                        : `待确认 · ${PENDING_REASON_LABEL[e.pending_reason ?? "missing_evidence"] ?? "待核对"}`}
                    </Badge>
                  </div>
                  <span className="num shrink-0 text-sm font-medium whitespace-nowrap">{money(e.amount_minor, e.currency)}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b bg-muted/40 text-left text-muted-foreground">
                  <th className="px-2.5 py-2 font-medium">行</th>
                  <th className="px-2.5 py-2 font-medium">业务日</th>
                  <th className="px-2.5 py-2 font-medium">商户</th>
                  <th className="px-2.5 py-2 font-medium">方向</th>
                  <th className="px-2.5 py-2 text-right font-medium">金额</th>
                  <th className="px-2.5 py-2 font-medium">入库状态</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {sampleDrafts.map((draft) => {
                  const e = draft.entry;
                  const isDup = e.pending_reason === "duplicate_candidate";
                  return (
                    <tr key={`${draft.row}-${e.entry_id}`} className={cn(isDup && "opacity-60")}>
                      <td className="num px-2.5 py-2 text-muted-foreground">{draft.row}</td>
                      <td className="num px-2.5 py-2">{e.business_date}</td>
                      <td className="max-w-40 truncate px-2.5 py-2 font-medium text-foreground">
                        {e.merchant_name ?? "—"}
                      </td>
                      <td className="px-2.5 py-2 text-muted-foreground">
                        {DIRECTION_LABEL[e.direction] ?? e.direction}
                      </td>
                      <td className="num px-2.5 py-2 text-right font-medium">
                        {money(e.amount_minor, e.currency)}
                      </td>
                      <td className="px-2.5 py-2">
                        <Badge
                          variant="outline"
                          className={cn(
                            "h-5 px-1.5 text-2xs",
                            isDup
                              ? "border-warning/35 bg-warning-bg text-warning"
                              : "border-border text-muted-foreground",
                          )}
                        >
                          {isDup
                            ? "重复跳过"
                            : `待确认 · ${PENDING_REASON_LABEL[e.pending_reason ?? "missing_evidence"] ?? "待核对"}`}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function PreviewCountCard({
  label,
  value,
  hint,
  tone,
  testId,
}: {
  label: string;
  value: number;
  hint: string;
  tone: "positive" | "negative" | "warning" | "neutral";
  testId?: string;
}) {
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border bg-card p-3 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:gap-x-3 max-md:gap-y-0.5"
      data-testid={testId}
    >
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={cn(
          "num text-xl leading-none font-semibold tracking-tight max-md:row-span-2 max-md:self-center",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-negative",
          tone === "warning" && "text-warning",
          tone === "neutral" && "text-foreground",
        )}
      >
        {value}
      </span>
      <span className="text-2xs text-muted-foreground">{hint}</span>
    </div>
  );
}

export function FailureReasonTable({ failures }: { failures: ImportFailure[] }) {
  return (
    <div className="max-h-48 overflow-y-auto rounded-lg border" data-testid="import-failure-list">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b bg-muted/40 text-left text-muted-foreground">
            <th className="w-20 px-3 py-2 font-medium">CSV 行号</th>
            <th className="px-3 py-2 font-medium">失败原因</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {failures.map((failure, index) => (
            <tr key={`${failure.row}-${index}`}>
              <td className="num px-3 py-2 font-medium text-foreground">
                {failure.row > 0 ? `第 ${failure.row} 行` : "—"}
              </td>
              <td className="px-3 py-2 text-negative">{failure.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
