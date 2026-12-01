import { useMemo, useState } from "react";
import { ArrowRightLeft, CircleCheck, Plus, RefreshCw } from "lucide-react";
import { FX, type FXRateSnapshot } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { formatRate, formatStaleWindow, isSnapshotStale } from "@/lib/fx";
import { mmdd, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { FxSnapshotDialog } from "@/components/yunshu/FxSnapshotDialog";
import { cn } from "@/lib/utils";

export interface FxSnapshotsSectionProps {
  asOf?: string;
  onAnnounce?: (msg: string) => void;
}

/**
 * 设置页「汇率快照」区块：展示已确认的不可变汇率快照清单，支持按币种筛选、手动刷新与录入新快照。
 */
export function FxSnapshotsSection({ asOf, onAnnounce }: FxSnapshotsSectionProps) {
  const { info, version } = useWorkspace();
  const [reloadTick, setReloadTick] = useState(0);
  const [currencyFilter, setCurrencyFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [feedback, setFeedback] = useState("");

  const snapshotsState = useGo<FXRateSnapshot[]>(
    () => FX.listSnapshots("", ""),
    [info?.dataset, version, reloadTick],
  );

  const snapshots = snapshotsState.data ?? [];
  const referenceMs = useMemo(() => {
    const parsed = asOf ? Date.parse(asOf) : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  }, [asOf]);

  const currencyOptions = useMemo(() => {
    const codes = new Set<string>();
    for (const s of snapshots) {
      codes.add(s.base_currency);
      codes.add(s.quote_currency);
    }
    return [...codes].sort();
  }, [snapshots]);

  const visible = useMemo(() => {
    if (currencyFilter === "all") return snapshots;
    return snapshots.filter(
      (s) => s.base_currency === currencyFilter || s.quote_currency === currencyFilter,
    );
  }, [snapshots, currencyFilter]);

  const handleRefresh = () => {
    setReloadTick((n) => n + 1);
    snapshotsState.reload();
    const msg = "已刷新汇率快照列表";
    setFeedback(msg);
    onAnnounce?.(msg);
  };

  return (
    <section id="settings-fx" className="pt-6" data-testid="settings-fx-section">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <ArrowRightLeft className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            汇率快照
          </h2>
          <p className="text-xs text-muted-foreground">
            记录经人工确认的不可变汇率，仅用于多币种折算展示；原账目币种与金额保持不变
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={handleRefresh}
            data-testid="fx-snapshots-refresh-btn"
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            className="max-md:h-10"
            onClick={() => setDialogOpen(true)}
            data-testid="fx-snapshots-create-btn"
          >
            <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
            录入汇率快照
          </Button>
        </div>
      </div>

      <div aria-live="polite" aria-atomic="true" className={feedback ? "mb-3" : "sr-only"}>
        {feedback && (
          <div
            role="status"
            data-testid="fx-snapshots-feedback"
            className="flex items-center gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
          >
            <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>{feedback}</span>
          </div>
        )}
      </div>

      {snapshots.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="按币种筛选汇率快照">
            <button
              type="button"
              aria-pressed={currencyFilter === "all"}
              onClick={() => setCurrencyFilter("all")}
              className={cn(
                "num rounded-sm px-2.5 py-1 text-xs font-medium transition-colors max-md:min-h-9",
                currencyFilter === "all"
                  ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                  : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
            >
              全部 {snapshots.length}
            </button>
            {currencyOptions.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={currencyFilter === code}
                onClick={() => setCurrencyFilter(code)}
                className={cn(
                  "num rounded-sm px-2.5 py-1 text-xs font-medium transition-colors max-md:min-h-9",
                  currencyFilter === code
                    ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                    : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                )}
              >
                {code}
              </button>
            ))}
          </div>
          <span className="num text-xs text-muted-foreground">共 {visible.length} 条快照</span>
        </div>
      )}

      {snapshotsState.loading && !snapshotsState.data ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : snapshotsState.error ? (
        <EmptyState
          variant="sync_failed"
          layout="banner"
          title={formatUserError(snapshotsState.error, "读取汇率快照").title}
          description={formatUserError(snapshotsState.error, "读取汇率快照").description}
          onAction={handleRefresh}
        />
      ) : visible.length === 0 ? (
        <div
          data-testid="fx-snapshots-empty"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-3.5 text-xs text-muted-foreground"
        >
          <span>
            {snapshots.length === 0
              ? "暂无已确认汇率快照。账本出现多种币种时，可在此录入参考汇率用于折算视图。"
              : `当前筛选（${currencyFilter}）下暂无汇率快照。`}
          </span>
          {snapshots.length > 0 && (
            <Button type="button" size="xs" variant="outline" onClick={() => setCurrencyFilter("all")}>
              查看全部
            </Button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-border border-t border-border" data-testid="fx-snapshots-list">
          {visible.map((s) => {
            const stale = isSnapshotStale(s, referenceMs);
            const datePart = s.rate_timestamp ? mmdd(s.rate_timestamp) : "—";
            const timePart = s.rate_timestamp ? timeHM(s.rate_timestamp) : "";
            return (
              <li
                key={s.snapshot_id}
                data-testid={`fx-snapshot-row-${s.snapshot_id}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="num text-sm font-semibold text-foreground">
                      {formatRate(s.base_currency, s.quote_currency, s.rate_num, s.rate_den)}
                    </span>
                    <span className="num text-xs text-muted-foreground">
                      ({s.rate_num}/{s.rate_den})
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                        stale
                          ? "border-warning/40 bg-warning-bg text-warning"
                          : "border-positive/35 bg-positive-bg text-positive",
                      )}
                    >
                      {stale ? "已超过有效期" : "有效"}
                    </span>
                  </div>
                  <p className="num mt-1 truncate text-xs text-muted-foreground">
                    来源：{s.rate_ref} · 确认于 {datePart} {timePart} · 有效期 {formatStaleWindow(s.stale_after_seconds)}
                    {s.confirmed_by ? ` · 确认人 ${s.confirmed_by}` : ""}
                  </p>
                </div>
                <div className="num flex shrink-0 flex-col items-end gap-0.5 text-right text-xs text-muted-foreground">
                  <span>{s.snapshot_id}</span>
                  {s.audit_id && <span className="text-[11px]">审计 {s.audit_id}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <FxSnapshotDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSuccess={(_res, summary) => {
          setFeedback(summary);
          onAnnounce?.(summary);
          setReloadTick((n) => n + 1);
          snapshotsState.reload();
        }}
      />
    </section>
  );
}
