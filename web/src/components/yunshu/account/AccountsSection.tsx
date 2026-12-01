import { useMemo, useState } from "react";
import { Ban, CircleCheck, Ellipsis, Landmark, PenLine, Plus } from "lucide-react";
import { Ledger, type AccountSnapshot } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { resolveAccountIdFromName } from "@/components/yunshu/entry/entry-service";
import { recognizeBrand } from "@/lib/brands";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ACCOUNT_STATUS_LABEL, accountTypeLabel, useAccounts } from "./account-service";
import { AccountFormDialog } from "./AccountFormDialog";
import { AccountDisableDialog } from "./AccountDisableDialog";

const TYPE_SEGMENT_CLS: Record<string, string> = {
  bank: "bg-primary",
  card: "bg-chart-2",
  wallet: "bg-chart-3",
  investment: "bg-chart-4",
  cash: "bg-chart-5",
  service: "bg-info",
  other: "bg-muted-foreground",
};

export interface AccountsSectionProps {
  onAnnounce?: (msg: string) => void;
}

/**
 * 设置页「账户管理」区块：1px 发丝线列表布局（无卡片墙、无嵌套卡片），
 * 提供「新建账户」与行内键盘可达操作菜单（编辑账户 / 停用账户）。
 */
export function AccountsSection({ onAnnounce }: AccountsSectionProps) {
  const { info, version } = useWorkspace();
  const { items, loading, error, reload } = useAccounts(info?.dataset, version);
  const entries = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const [filter, setFilter] = useState<"all" | "active" | "archived">("all");
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editingAccount, setEditingAccount] = useState<AccountSnapshot | null>(null);
  const [disablingAccount, setDisablingAccount] = useState<AccountSnapshot | null>(null);
  const [feedback, setFeedback] = useState("");

  const activeCount = items.filter((a) => a.status === "active").length;
  const archivedCount = items.filter((a) => a.status === "archived").length;
  const visible = filter === "all" ? items : items.filter((a) => a.status === filter);

  const summary = useMemo(() => {
    const active = items.filter((a) => a.status === "active");
    const byCurrency = new Map<string, number>();
    const byType = new Map<string, number>();
    for (const a of active) {
      byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + 1);
      byType.set(a.account_type, (byType.get(a.account_type) ?? 0) + 1);
    }
    const currencies = [...byCurrency.entries()].sort((a, b) => b[1] - a[1]);
    const types = [...byType.entries()].sort((a, b) => b[1] - a[1]);
    return { totalActive: active.length, currencies, types };
  }, [items]);

  const spendStats = useMemo(() => {
    const rows = entries.data?.rows ?? [];
    const perAccount = new Map<string, { minor: number; count: number; currency: string }>();
    let totalMatchedMinor = 0;
    for (const r of rows) {
      if (r.status !== "confirmed" || r.direction !== "expense") continue;
      const acct = items.find(
        (a) => r.account_name === a.name || resolveAccountIdFromName(r.account_name) === a.account_id,
      );
      if (!acct) continue;
      const prev = perAccount.get(acct.account_id) ?? { minor: 0, count: 0, currency: acct.currency };
      prev.minor += r.amount_minor;
      prev.count += 1;
      perAccount.set(acct.account_id, prev);
      totalMatchedMinor += r.amount_minor;
    }
    return { perAccount, totalMatchedMinor };
  }, [entries.data?.rows, items]);

  const announce = (msg: string) => {
    setFeedback(msg);
    onAnnounce?.(msg);
  };

  return (
    <section id="settings-accounts" className="pt-6" data-testid="settings-accounts-section">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Landmark className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            账户管理
          </h2>
          <p className="text-xs text-muted-foreground">
            管理记账与订阅扣费账户；停用仅变更状态，历史账目与审计日志完整保留
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            className="max-md:h-10"
            onClick={() => {
              setFormMode("create");
              setEditingAccount(null);
              setFormOpen(true);
            }}
            data-testid="accounts-create-btn"
          >
            <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
            新建账户
          </Button>
        </div>
      </div>

      {/* 常驻 aria-live 行内反馈 */}
      <div aria-live="polite" aria-atomic="true" className={feedback ? "mb-3" : "sr-only"}>
        {feedback && (
          <div
            role="status"
            data-testid="accounts-live-feedback"
            className="flex items-center gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
          >
            <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>{feedback}</span>
          </div>
        )}
      </div>

      {/* 币种与账户类型结构条 */}
      {summary.totalActive > 0 && (
        <div
          data-testid="accounts-summary-bar"
          className="mb-3 flex flex-col gap-2 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">启用构成</span>
              {summary.types.map(([type, count]) => (
                <span key={type} className="inline-flex items-center gap-1 text-foreground">
                  <span className={cn("size-2 rounded-full", TYPE_SEGMENT_CLS[type] ?? "bg-muted-foreground")} aria-hidden="true" />
                  <span>{accountTypeLabel(type)}</span>
                  <span className="num text-muted-foreground">{count}</span>
                </span>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {summary.currencies.map(([cur, count]) => (
                <Badge key={cur} variant="outline" className="num h-5 px-1.5 font-mono text-[11px] font-normal">
                  {cur} · {count}
                </Badge>
              ))}
            </div>
          </div>
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {summary.types.map(([type, count]) => (
              <div
                key={type}
                className={cn("h-full", TYPE_SEGMENT_CLS[type] ?? "bg-muted-foreground")}
                style={{ width: `${Math.max(4, Math.round((count / summary.totalActive) * 100))}%` }}
              />
            ))}
          </div>
        </div>
      )}

      {/* 紧凑状态过滤条 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="按账户状态筛选">
          {(
            [
              { key: "all", label: `全部 ${items.length}` },
              { key: "active", label: `启用中 ${activeCount}` },
              { key: "archived", label: `已停用 ${archivedCount}` },
            ] as const
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={filter === opt.key}
              onClick={() => setFilter(opt.key)}
              className={cn(
                "num rounded-sm px-2.5 py-1 text-xs font-medium transition-colors max-md:min-h-9",
                filter === opt.key
                  ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                  : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="num text-xs text-muted-foreground">共 {visible.length} 个账户</span>
      </div>

      {loading && items.length === 0 ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative" role="alert">
          {formatUserError(error, "读取账户列表").inlineText}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          variant="no_data"
          layout="compact"
          title="还没有账户 · 新建第一个账户"
          description="创建银行卡、信用卡或电子钱包后，可在记账与订阅表单中选择。"
          actionLabel="新建账户"
          onAction={() => {
            setFormMode("create");
            setEditingAccount(null);
            setFormOpen(true);
          }}
        />
      ) : (
        <ul
          className="divide-y divide-border rounded-lg border border-border"
          data-testid="accounts-list"
        >
          {visible.map((acct) => {
            const isArchived = acct.status === "archived";
            const brandQuery = acct.institution ? `${acct.institution} ${acct.name}` : acct.name;
            const brandMatch = recognizeBrand(brandQuery);
            return (
              <li
                key={acct.account_id}
                data-testid={`account-row-${acct.account_id}`}
                className={cn(
                  "group flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/40",
                  isArchived && "opacity-75",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  {brandMatch.brand ? (
                    <BrandIcon merchant={brandQuery} match={brandMatch} size="md" decorative />
                  ) : (
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                      <Landmark className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </span>
                  )}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={cn("truncate text-sm font-medium text-foreground", isArchived && "line-through text-muted-foreground")}>
                        {acct.name}
                      </span>
                      <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
                        {accountTypeLabel(acct.account_type)}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-5 px-1.5 text-[11px] font-normal",
                          isArchived
                            ? "bg-muted text-muted-foreground"
                            // 窄屏：「启用中」是常态，视觉上收起（读屏仍会读到），只让「已停用」这类例外亮出来；名称与类型标签才不会被挤到换行
                            : "border-positive/30 bg-positive-bg text-positive max-md:sr-only",
                        )}
                      >
                        {ACCOUNT_STATUS_LABEL[acct.status] ?? acct.status}
                      </Badge>
                    </div>
                    <span className="num truncate text-xs text-muted-foreground max-md:overflow-visible max-md:whitespace-normal">
                      {acct.institution ?? "未填机构"}
                      {acct.last4 ? ` · •••• ${acct.last4}` : ""}
                      {` · ${acct.currency}`}
                      {acct.opened_on ? ` · 开户 ${acct.opened_on}` : ""}
                      {acct.closed_on ? ` · 停用 ${acct.closed_on}` : ""}
                      {` · 第 ${acct.revision} 版`}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  {(() => {
                    const st = spendStats.perAccount.get(acct.account_id);
                    if (!st || spendStats.totalMatchedMinor <= 0) return null;
                    const pct = Math.max(1, Math.round((st.minor / spendStats.totalMatchedMinor) * 100));
                    return (
                      <div
                        className="hidden w-28 flex-col items-end gap-1 sm:flex"
                        data-testid={`account-spend-share-${acct.account_id}`}
                      >
                        <div className="flex items-baseline gap-1.5 text-[11px]">
                          <span className="num font-medium text-foreground">{money(st.minor, st.currency, { whole: true })}</span>
                          <span className="num text-muted-foreground">{pct}%</span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                          <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })()}
                  {isArchived ? (
                    <span className="text-xs text-muted-foreground">已停用</span>
                  ) : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="max-md:size-10 max-md:px-0"
                          aria-label={`操作账户 ${acct.name}`}
                          data-testid={`account-row-actions-${acct.account_id}`}
                        >
                          <Ellipsis className="size-4" aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          className="max-md:min-h-11"
                          data-testid={`account-row-edit-${acct.account_id}`}
                          onSelect={() => {
                            setFormMode("edit");
                            setEditingAccount(acct);
                            setFormOpen(true);
                          }}
                        >
                          <PenLine className="size-3.5" aria-hidden="true" />
                          编辑账户
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="max-md:min-h-11"
                          variant="destructive"
                          data-testid={`account-row-disable-${acct.account_id}`}
                          onSelect={() => setDisablingAccount(acct)}
                        >
                          <Ban className="size-3.5" aria-hidden="true" />
                          停用账户
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <AccountFormDialog
        mode={formMode}
        open={formOpen}
        account={editingAccount}
        existingAccounts={items}
        onClose={() => setFormOpen(false)}
        onSuccess={(_res, summary) => {
          announce(summary);
          reload();
        }}
        onRefreshRequested={reload}
      />

      <AccountDisableDialog
        open={disablingAccount != null}
        account={disablingAccount}
        onClose={() => setDisablingAccount(null)}
        onDisabled={(_res, summary) => {
          announce(summary);
          reload();
        }}
        onRefreshRequested={reload}
      />
    </section>
  );
}
