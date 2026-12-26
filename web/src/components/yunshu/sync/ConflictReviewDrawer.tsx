import { useMemo, useState } from "react";
import { Check, CheckCircle2, AlertTriangle } from "@/lib/ink-icons";
import { GitMerge } from "lucide-react";
import { Sync, type SyncConflict } from "@/mygo";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

const ENTITY_LABELS: Record<string, string> = {
  entry: "账目流水",
  account: "资金账户",
  category: "分类",
  subscription: "周期订阅",
  goal: "储蓄目标",
  asset: "资产",
  liability: "负债",
  budget: "预算",
  rule: "归类规则",
  tag: "标签",
  planning_task: "规划任务",
  entity_memo: "结构化备注",
};

const FIELD_LABELS: Record<string, string> = {
  amount_minor: "金额",
  merchant_name: "商户",
  category_id: "分类",
  account_id: "账户",
  note: "备注",
  status: "状态",
  business_date: "记账日期",
  direction: "收支方向",
  currency: "币种",
  name: "名称",
  balance_minor: "余额",
  market_value_minor: "估值",
  price_minor: "单期金额",
  target_amount_minor: "目标金额",
  limit_minor: "预算上限",
  next_renewal_at: "下次续费日",
  lifecycle_status: "周期状态",
  title: "标题",
};

export function entityTypeLabel(entityType: string): string {
  return ENTITY_LABELS[entityType] ?? entityType;
}

export function fieldDisplayLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

export function extractObjectRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * 格式化冲突字段展示值：金额字段（*_minor）严格按 int64 分格式化，绝不做浮点运算。
 */
export function formatConflictFieldValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") {
    if (field.endsWith("_minor") && Number.isFinite(value)) {
      return money(Math.trunc(value));
    }
    return String(value);
  }
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface ConflictReviewDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conflicts: SyncConflict[];
  onResolved: () => Promise<void> | void;
}

/**
 * 3-way 合并冲突逐字段审阅抽屉：
 * 所有解决动作严格写回后端 SQLite（Sync.AcceptConflict / Sync.OverrideConflict），
 * 不在前端 localStorage 伪造已读或忽略状态。
 */
export function ConflictReviewDrawer({
  open,
  onOpenChange,
  conflicts,
  onResolved,
}: ConflictReviewDrawerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, Record<string, "local" | "remote">>>({});

  const openConflicts = useMemo(
    () => conflicts.filter((c) => c.status === "open"),
    [conflicts],
  );

  const pickField = (conflictId: string, field: string, side: "local" | "remote") => {
    setChoices((prev) => ({
      ...prev,
      [conflictId]: {
        ...(prev[conflictId] ?? {}),
        [field]: side,
      },
    }));
  };

  const resolveConflict = async (
    conflict: SyncConflict,
    strategy: "accept" | "keep_local" | "keep_remote" | "custom",
  ) => {
    setError(null);
    setBusyId(conflict.conflict_id);
    try {
      if (strategy === "accept") {
        await Sync.acceptConflict(conflict.conflict_id);
      } else if (strategy === "keep_local" || strategy === "keep_remote") {
        await Sync.overrideConflict({
          conflict_id: conflict.conflict_id,
          strategy,
        });
      } else {
        const localMap = extractObjectRecord(conflict.local_json);
        const remoteMap = extractObjectRecord(conflict.remote_json);
        const picked = choices[conflict.conflict_id] ?? {};
        const chosenFields: Record<string, unknown> = {};
        for (const field of conflict.conflict_fields) {
          const side = picked[field] ?? "local";
          chosenFields[field] = side === "remote" ? remoteMap[field] : localMap[field];
        }
        await Sync.overrideConflict({
          conflict_id: conflict.conflict_id,
          strategy: "custom",
          chosen_fields: chosenFields,
        });
      }
      await onResolved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent data-testid="sync-conflict-drawer" className="max-h-[88svh]">
        <DrawerHeader className="px-4 pt-3 pb-2 text-left sm:px-6">
          <DrawerTitle className="flex items-center gap-2 text-base font-semibold">
            <GitMerge className="size-4 text-warning" aria-hidden="true" />
            多端同步冲突审阅
          </DrawerTitle>
          <DrawerDescription className="text-xs">
            同一条记录在离线期间被多台设备修改了相同字段；选择保留本机、采用远端或逐字段组合后将持久化写回账本并同步。
          </DrawerDescription>
        </DrawerHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:px-6">
          {error && (
            <div
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {openConflicts.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-border-hairline bg-muted/25 px-4 py-8 text-center">
              <CheckCircle2 className="size-6 text-positive" aria-hidden="true" />
              <div className="text-sm font-medium text-foreground">当前没有待处理冲突</div>
              <p className="text-xs text-muted-foreground">所有多端记录均已合并完成。</p>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              {openConflicts.map((conflict) => {
                const localMap = extractObjectRecord(conflict.local_json);
                const remoteMap = extractObjectRecord(conflict.remote_json);
                const mergedMap = extractObjectRecord(conflict.merged_json);
                const fieldChoices = choices[conflict.conflict_id] ?? {};
                const hasCustomChoices = Object.keys(fieldChoices).length > 0;
                const isBusy = busyId === conflict.conflict_id;

                return (
                  <article
                    key={conflict.conflict_id}
                    data-testid={`sync-conflict-item-${conflict.conflict_id}`}
                    className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="rounded-md bg-warning-bg px-2 py-0.5 text-xs font-medium text-warning">
                          {entityTypeLabel(conflict.entity_type)}
                        </span>
                        <span className="num truncate font-mono text-xs text-muted-foreground">
                          {conflict.entity_id}
                        </span>
                      </div>
                      <span className="num text-2xs text-muted-foreground">
                        本机 rev {conflict.local_rev} / 远端 rev {conflict.remote_rev}
                      </span>
                    </div>

                    <div className="flex flex-col gap-2">
                      {conflict.conflict_fields.map((field) => {
                        const localVal = formatConflictFieldValue(field, localMap[field]);
                        const remoteVal = formatConflictFieldValue(field, remoteMap[field]);
                        const mergedVal = formatConflictFieldValue(field, mergedMap[field]);
                        const picked = fieldChoices[field];
                        return (
                          <div
                            key={field}
                            className="flex flex-col gap-1.5 rounded-xl border border-border-hairline bg-muted/25 p-2.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-foreground">{fieldDisplayLabel(field)}</span>
                              <span className="num truncate text-2xs text-muted-foreground">
                                自动合并值：{mergedVal}
                              </span>
                            </div>
                            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => pickField(conflict.conflict_id, field, "local")}
                                className={cn(
                                  "flex min-h-10 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                                  picked === "local"
                                    ? "border-primary bg-primary/10 text-foreground"
                                    : "border-border bg-background text-foreground hover:bg-muted/50",
                                )}
                              >
                                <span className="min-w-0">
                                  <span className="block text-2xs text-muted-foreground">本机修改</span>
                                  <span className="num block truncate font-medium">{localVal}</span>
                                </span>
                                {picked === "local" && (
                                  <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => pickField(conflict.conflict_id, field, "remote")}
                                className={cn(
                                  "flex min-h-10 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                                  picked === "remote"
                                    ? "border-primary bg-primary/10 text-foreground"
                                    : "border-border bg-background text-foreground hover:bg-muted/50",
                                )}
                              >
                                <span className="min-w-0">
                                  <span className="block text-2xs text-muted-foreground">远端修改</span>
                                  <span className="num block truncate font-medium">{remoteVal}</span>
                                </span>
                                {picked === "remote" && (
                                  <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void resolveConflict(conflict, "keep_local")}
                        className="min-h-9 flex-1 sm:flex-none"
                      >
                        保留本机
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void resolveConflict(conflict, "keep_remote")}
                        className="min-h-9 flex-1 sm:flex-none"
                      >
                        采用远端
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={hasCustomChoices ? "outline" : "default"}
                        disabled={isBusy}
                        onClick={() => void resolveConflict(conflict, "accept")}
                        className="min-h-9 flex-1 sm:flex-none"
                      >
                        接受合并
                      </Button>
                      {hasCustomChoices && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void resolveConflict(conflict, "custom")}
                          className="min-h-9 w-full sm:w-auto"
                        >
                          应用所选
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
