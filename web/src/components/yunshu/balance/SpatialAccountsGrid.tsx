import { ArrowRightLeft, CreditCard, Landmark, Plus, Scale, TrendingUp, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { CardNetworkBadge } from "@/components/yunshu/CardNetworkBadge";
import { money } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";

export interface SpatialAccountBalanceItem {
  account_id: string;
  name: string;
  account_type: string;
  institution?: string | null;
  currency: string;
  last4?: string | null;
  card_network?: string | null;
  status: string;
  balance_mode?: string;
  anchor_source?: string;
  computed_balance_minor: number | null;
  credit_limit_minor?: number | null;
  statement_day?: number | null;
  due_day?: number | null;
  billed_minor?: number | null;
  unbilled_minor?: number | null;
  available_credit_minor?: number | null;
  days_until_due?: number | null;
}

const GROUP_META = [
  {
    key: "cash",
    title: "日常资金账户",
    types: new Set(["bank", "wallet", "cash"]),
    icon: Wallet,
  },
  {
    key: "credit",
    title: "信用卡与借贷",
    types: new Set(["card"]),
    icon: CreditCard,
  },
  {
    key: "other",
    title: "投资与其他账户",
    types: new Set(["investment", "service", "other"]),
    icon: TrendingUp,
  },
] as const;

/**
 * UI-SPATIAL-V2 真实账户空间卡槽网格：
 * - 彻底取代生硬塑料平涂色块与「未关联资产 · 不知道 ≠ 0」尴尬空卡；
 * - 展示实时流水驱动余额、信用卡额度使用率、账单日/还款日倒计时；
 * - 提供直达「一键还款」「转账」「校准余额」的零阻力闭环入口。
 */
export function SpatialAccountsGrid({
  items,
  onTransferFrom,
  onRepayCard,
  onReconcile,
  onAddAccount,
}: {
  items: readonly SpatialAccountBalanceItem[];
  onTransferFrom: (account: SpatialAccountBalanceItem) => void;
  onRepayCard: (card: SpatialAccountBalanceItem) => void;
  onReconcile: (account: SpatialAccountBalanceItem) => void;
  onAddAccount: () => void;
}) {
  const { masked } = usePrivacy();
  const activeItems = items.filter((i) => i.status !== "archived");

  if (activeItems.length === 0) return null;

  return (
    <div className="flex flex-col gap-5" data-testid="spatial-accounts-grid">
      {GROUP_META.map((group) => {
        const list = activeItems.filter((a) => group.types.has(a.account_type));
        if (list.length === 0) return null;
        const GroupIcon = group.icon;

        return (
          <section key={group.key} className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <GroupIcon className="size-4 text-primary" aria-hidden="true" />
                {group.title}
                <span className="num text-xs font-normal text-muted-foreground">{list.length}</span>
              </h3>
              {group.key === "cash" && (
                <Button type="button" variant="ghost" size="xs" onClick={onAddAccount}>
                  <Plus className="size-3" aria-hidden="true" />
                  新增
                </Button>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4" data-bento-grid="true">
              {list.map((acct) => {
                const isCard = acct.account_type === "card";
                const cur = (acct.currency || "CNY").toUpperCase();
                const issuer = [acct.institution, acct.name].filter(Boolean).join(" ");
                const usedMinor =
                  isCard && acct.billed_minor != null
                    ? Math.max(0, acct.billed_minor + (acct.unbilled_minor ?? 0))
                    : null;
                const utilRatio =
                  isCard &&
                  usedMinor != null &&
                  acct.credit_limit_minor != null &&
                  acct.credit_limit_minor > 0
                    ? Math.min(1, usedMinor / acct.credit_limit_minor)
                    : null;

                return (
                  <div
                    key={acct.account_id}
                    data-testid={`spatial-account-card-${acct.account_id}`}
                    className="ys-account-tile flex flex-col justify-between gap-4 p-4"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <EntityAvatar
                          entityType="account"
                          entityId={acct.account_id}
                          fallbackQuery={issuer}
                          fallbackIcon={isCard ? CreditCard : Landmark}
                          size="md"
                          decorative
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-foreground">
                              {acct.name}
                            </span>
                            {acct.last4 && (
                              <span className="num shrink-0 font-mono text-[11px] text-muted-foreground">
                                ···· {acct.last4}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs text-muted-foreground">
                              {acct.institution || (isCard ? "信用卡" : "资金账户")}
                            </span>
                            {acct.card_network && (
                              <CardNetworkBadge network={acct.card_network} variant="compact" />
                            )}
                          </div>
                        </div>
                      </div>
                      <Badge variant="outline" className="h-5 shrink-0 px-1.5 font-mono text-[11px]">
                        {cur}
                      </Badge>
                    </div>

                    {/* 核心余额焦点 */}
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {isCard ? "当前应还 / 账面" : "实时余额"}
                        </span>
                        {isCard && acct.days_until_due != null && (
                          <span
                            className={cn(
                              "num text-[11px] font-medium",
                              acct.days_until_due <= 5 ? "text-warning" : "text-muted-foreground",
                            )}
                          >
                            距还款日 {acct.days_until_due} 天
                          </span>
                        )}
                      </div>

                      {acct.computed_balance_minor != null ? (
                        <span className="num text-xl leading-tight font-semibold tracking-tight text-foreground">
                          {masked
                            ? PRIVACY_MASK_TEXT
                            : money(acct.computed_balance_minor, cur)}
                        </span>
                      ) : (
                        <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5">
                          <span className="text-xs text-muted-foreground">尚未设置期初余额</span>
                          <button
                            type="button"
                            onClick={() => onReconcile(acct)}
                            className="cursor-pointer text-xs font-semibold text-primary hover:underline"
                          >
                            立即校准
                          </button>
                        </div>
                      )}

                      {isCard && utilRatio != null && (
                        <div className="flex flex-col gap-1 pt-0.5">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className={cn(
                                "h-full rounded-full",
                                utilRatio >= 0.8
                                  ? "bg-negative"
                                  : utilRatio >= 0.5
                                    ? "bg-warning"
                                    : "bg-primary",
                              )}
                              style={{ width: `${Math.max(4, Math.round(utilRatio * 100))}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                            <span className="num">
                              已用 {masked ? PRIVACY_MASK_TEXT : money(usedMinor, cur, { whole: true })}
                            </span>
                            <span className="num">
                              额度 {masked ? PRIVACY_MASK_TEXT : money(acct.credit_limit_minor, cur, { whole: true })}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 快捷动作条 */}
                    <div className="flex items-center justify-between gap-1.5 border-t border-border-hairline pt-2.5">
                      {isCard ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          onClick={() => onRepayCard(acct)}
                          data-testid={`repay-card-${acct.account_id}`}
                        >
                          <ArrowRightLeft className="size-3" aria-hidden="true" />
                          一键还款
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => onTransferFrom(acct)}
                          data-testid={`transfer-from-${acct.account_id}`}
                        >
                          <ArrowRightLeft className="size-3" aria-hidden="true" />
                          转账
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => onReconcile(acct)}
                        data-testid={`reconcile-${acct.account_id}`}
                      >
                        <Scale className="size-3" aria-hidden="true" />
                        校准余额
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
