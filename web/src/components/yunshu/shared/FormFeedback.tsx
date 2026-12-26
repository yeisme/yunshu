import { RefreshCw, AlertCircle, ArrowRight, ShieldAlert } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import type { ParsedDomainError } from "./form-utils";

export interface DiffRow {
  label: string;
  before: string;
  after: string;
}

/**
 * 编辑已确认记录时的顶部审计提示横幅：明确提示「会留下审计记录」。
 */
export function AuditEditNotice({
  entityLabel,
  revision,
  testId = "audit-edit-warning",
}: {
  entityLabel: string;
  revision?: number;
  testId?: string;
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs text-warning"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        这条{entityLabel}为已确认数据，保存修改后会留下审计记录
        {revision != null ? `（当前第 ${revision} 版）` : ""}。
      </span>
    </div>
  );
}

/**
 * 后端写操作错误提示：始终保留原始 YUNSHU_* 错误码；遇到版本冲突提供「刷新最新数据」入口。
 */
export function DomainApiErrorAlert({
  error,
  onRefresh,
  testId = "domain-form-api-error",
}: {
  error: ParsedDomainError | null;
  onRefresh?: () => void;
  testId?: string;
}) {
  if (!error) return null;
  return (
    <div
      role="alert"
      data-testid={testId}
      className="ys-alert-in flex flex-col gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span className="leading-relaxed">{error.message}</span>
      </div>
      {error.isRevisionConflict && onRefresh && (
        <div className="flex justify-end">
          <Button type="button" size="sm" variant="outline" onClick={onRefresh}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新最新数据
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * 编辑模式实时「修改前后对比」面板，与账目表单保持一致。
 */
export function EditDiffPreview({
  diffs,
  testId = "domain-edit-diff",
}: {
  diffs: DiffRow[];
  testId?: string;
}) {
  return (
    <section
      aria-label="修改前后对比"
      data-testid={testId}
      className="rounded-lg border border-border bg-muted/25 p-3"
    >
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="font-medium text-foreground">修改前后对比</span>
        <span className="num text-2xs text-muted-foreground">
          {diffs.length > 0 ? `共 ${diffs.length} 项变更` : "暂无变更"}
        </span>
      </div>
      {diffs.length === 0 ? (
        <p className="text-xs text-muted-foreground">调整上方任意字段后，这里会实时展示修改前后对比。</p>
      ) : (
        <ul className="divide-y divide-border/70 text-xs">
          {diffs.map((d) => (
            <li key={d.label} className="flex items-center justify-between gap-2 py-1.5">
              <span className="shrink-0 text-muted-foreground">{d.label}</span>
              <span className="num flex min-w-0 items-center gap-1.5 text-right">
                <span className="truncate text-muted-foreground line-through">{d.before}</span>
                <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate font-medium text-foreground">{d.after}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
