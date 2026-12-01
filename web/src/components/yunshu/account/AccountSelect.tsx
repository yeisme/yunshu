import { useMemo, useState } from "react";
import { Check, ChevronsUpDown, Landmark, Plus } from "lucide-react";
import { Popover } from "radix-ui";
import type { AccountSnapshot } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { recognizeBrand } from "@/lib/brands";
import { useWorkspace } from "@/lib/go";
import { cn } from "@/lib/utils";
import { AccountFormDialog } from "./AccountFormDialog";
import { useAccounts } from "./account-service";

const GROUP_ORDER = ["bank", "card", "wallet", "investment", "cash", "service", "other"] as const;

const GROUP_LABEL: Record<string, string> = {
  bank: "银行卡",
  card: "信用卡",
  wallet: "电子钱包",
  investment: "投资",
  cash: "现金",
  service: "服务与云账户",
  other: "其他账户",
};

export interface AccountSelectProps {
  value: string;
  onValueChange: (nextValue: string) => void;
  accounts?: AccountSnapshot[];
  noneValue?: string;
  noneLabel?: string;
  placeholder?: string;
  includeArchived?: boolean;
  disabled?: boolean;
  size?: "sm" | "default";
  portal?: boolean;
  onCreateSuccess?: (created: AccountSnapshot) => void;
  id?: string;
  className?: string;
  "data-testid"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

function accountBrandQuery(acct: AccountSnapshot): string {
  return acct.institution ? `${acct.institution} ${acct.name}` : acct.name;
}

function AccountAvatar({ acct, size = "xs" }: { acct: AccountSnapshot; size?: "xs" | "sm" }) {
  const q = accountBrandQuery(acct);
  const m = recognizeBrand(q);
  if (m.brand) {
    return <BrandIcon merchant={q} match={m} size={size} decorative />;
  }
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center bg-muted text-muted-foreground",
        size === "xs" ? "size-5 rounded" : "size-6 rounded-md",
      )}
      aria-hidden="true"
    >
      <Landmark className={size === "xs" ? "size-3" : "size-3.5"} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

/**
 * 可检索富账户下拉选择器（Popover + Command）：
 * - 按账户类型分组（银行卡 / 信用卡 / 电子钱包 / 投资 / 现金 / 服务与云账户 / 其他）
 * - 展示 BrandIcon、账户名、···· 尾号、币种徽标与已停用徽标
 * - 底部内建「+ 新建账户」快捷入口，创建后自动选中
 */
export function AccountSelect({
  value,
  onValueChange,
  accounts: providedAccounts,
  noneValue = "",
  noneLabel,
  placeholder = "选择账户",
  includeArchived = false,
  disabled = false,
  size = "default",
  portal = true,
  onCreateSuccess,
  id,
  className,
  "data-testid": testId,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  "aria-label": ariaLabel,
}: AccountSelectProps) {
  const { info, version } = useWorkspace();
  const { items: fetchedAccounts, reload } = useAccounts(info?.dataset, version);
  const allAccounts = providedAccounts ?? fetchedAccounts;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);

  const visibleAccounts = useMemo(() => {
    const base = includeArchived
      ? allAccounts
      : allAccounts.filter((a) => a.status === "active" || a.account_id === value);
    const q = query.trim().toLowerCase();
    if (!q) return base;
    const terms = q.split(/\s+/).filter(Boolean);
    return base.filter((a) => {
      const hay = [
        a.name,
        a.institution ?? "",
        a.last4 ?? "",
        a.currency,
        GROUP_LABEL[a.account_type] ?? a.account_type,
        a.status === "archived" ? "已停用 archived" : "启用中 active",
      ]
        .join(" ")
        .toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [allAccounts, includeArchived, query, value]);

  const grouped = useMemo(() => {
    const map = new Map<string, AccountSnapshot[]>();
    for (const type of GROUP_ORDER) map.set(type, []);
    for (const acct of visibleAccounts) {
      const key = GROUP_LABEL[acct.account_type] ? acct.account_type : "other";
      map.get(key)!.push(acct);
    }
    return GROUP_ORDER.map((type) => ({
      type,
      label: GROUP_LABEL[type]!,
      items: map.get(type)!,
    })).filter((g) => g.items.length > 0);
  }, [visibleAccounts]);

  const selectedAccount = useMemo(
    () => (value && value !== noneValue ? allAccounts.find((a) => a.account_id === value) ?? null : null),
    [allAccounts, value, noneValue],
  );

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  const popoverBody = (
    <Popover.Content
      align="start"
      sideOffset={6}
      collisionPadding={12}
      data-slot="account-select-popover"
      data-testid={testId ? `${testId}-popover` : "account-select-popover"}
      onWheel={(e) => e.stopPropagation()}
      className="z-50 w-[max(var(--radix-popover-trigger-width),17.5rem)] max-w-[24rem] overflow-hidden rounded-xl border border-border bg-popover p-0 text-popover-foreground shadow-lg"
    >
      <Command shouldFilter={false} className="rounded-xl bg-transparent p-0">
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="搜索账户、机构、尾号或币种…"
          aria-label="筛选账户"
          data-testid={testId ? `${testId}-search` : "account-select-search"}
        />
        <CommandList className="max-h-64 p-1">
          <CommandEmpty className="py-5 text-center text-xs text-muted-foreground">
            没有匹配的账户
          </CommandEmpty>

          {noneLabel && (!query.trim() || noneLabel.toLowerCase().includes(query.trim().toLowerCase())) && (
            <>
              <CommandGroup>
                <CommandItem
                  value={`__none__:${noneValue}`}
                  onSelect={() => {
                    onValueChange(noneValue);
                    handleOpenChange(false);
                  }}
                  className="min-h-8 gap-2"
                  data-testid={testId ? `${testId}-option-none` : "account-select-option-none"}
                >
                  <span className="grid size-5 shrink-0 place-items-center rounded bg-muted text-muted-foreground">
                    <Landmark className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="flex-1 truncate text-xs font-medium text-foreground">{noneLabel}</span>
                  {value === noneValue && (
                    <Check className="size-3.5 shrink-0 text-primary" strokeWidth={2.25} aria-hidden="true" />
                  )}
                </CommandItem>
              </CommandGroup>
              {grouped.length > 0 && <CommandSeparator className="my-1" />}
            </>
          )}

          {grouped.map((group) => (
            <CommandGroup key={group.type} heading={group.label}>
              {group.items.map((acct) => {
                const selected = acct.account_id === value;
                const isArchived = acct.status === "archived";
                return (
                  <CommandItem
                    key={acct.account_id}
                    value={`${acct.account_id}:${acct.name}`}
                    onSelect={() => {
                      onValueChange(acct.account_id);
                      handleOpenChange(false);
                    }}
                    className={cn("min-h-9 gap-2", isArchived && "opacity-75")}
                    data-testid={`account-select-option-${acct.account_id}`}
                  >
                    <AccountAvatar acct={acct} size="sm" />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex items-center gap-1.5">
                        <span className={cn("truncate text-xs font-medium", isArchived && "line-through text-muted-foreground")}>
                          {acct.name}
                        </span>
                        {acct.last4 && (
                          <span className="num shrink-0 text-[11px] text-muted-foreground">
                            ···· {acct.last4}
                          </span>
                        )}
                      </div>
                      {acct.institution && (
                        <span className="truncate text-[11px] text-muted-foreground">{acct.institution}</span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge variant="outline" className="num h-5 px-1.5 font-mono text-[11px] font-normal">
                        {acct.currency}
                      </Badge>
                      {isArchived && (
                        <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">
                          已停用
                        </Badge>
                      )}
                      {selected && (
                        <Check className="size-3.5 shrink-0 text-primary" strokeWidth={2.25} aria-hidden="true" />
                      )}
                    </div>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
        </CommandList>
        <div className="border-t border-border bg-muted/20 p-1">
          <button
            type="button"
            onClick={() => {
              handleOpenChange(false);
              setCreateOpen(true);
            }}
            data-testid={testId ? `${testId}-create-btn` : "account-select-create-btn"}
            className="ys-btn-tactile flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-primary transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>新建账户</span>
          </button>
        </div>
      </Command>
    </Popover.Content>
  );

  return (
    <>
      <Popover.Root open={open} onOpenChange={handleOpenChange}>
        <Popover.Trigger asChild>
          <button
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-invalid={ariaInvalid}
            aria-describedby={ariaDescribedBy}
            aria-label={ariaLabel}
            disabled={disabled}
            data-slot="account-select-trigger"
            data-testid={testId}
            className={cn(
              "ys-btn-tactile inline-flex w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 text-left text-xs text-foreground transition-colors hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring",
              size === "sm" ? "h-8 max-md:h-10" : "h-9 max-sm:h-11 text-sm",
              ariaInvalid && "border-negative",
              className,
            )}
          >
            <span className="flex min-w-0 flex-1 items-center gap-2">
              {selectedAccount ? (
                <>
                  <AccountAvatar acct={selectedAccount} size="xs" />
                  <span className="truncate font-medium">{selectedAccount.name}</span>
                  {selectedAccount.last4 && (
                    <span className="num hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
                      ···· {selectedAccount.last4}
                    </span>
                  )}
                  <Badge variant="outline" className="num ml-auto h-5 shrink-0 px-1.5 font-mono text-[11px] font-normal">
                    {selectedAccount.currency}
                  </Badge>
                </>
              ) : (
                <span className="truncate text-muted-foreground">
                  {value === noneValue && noneLabel ? noneLabel : placeholder}
                </span>
              )}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </Popover.Trigger>
        {portal ? <Popover.Portal>{popoverBody}</Popover.Portal> : popoverBody}
      </Popover.Root>

      <AccountFormDialog
        mode="create"
        open={createOpen}
        existingAccounts={allAccounts}
        onClose={() => setCreateOpen(false)}
        onSuccess={(res) => {
          reload();
          if (res.account) {
            onValueChange(res.account.account_id);
            onCreateSuccess?.(res.account);
          }
        }}
        onRefreshRequested={reload}
      />
    </>
  );
}
