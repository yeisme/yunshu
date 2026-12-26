import { useMemo, useState } from "react";
import { Check, Plus, X } from "@/lib/ink-icons";
import { Building2, ChevronsUpDown } from "lucide-react";
import { Popover } from "radix-ui";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { BRANDS, normalizeMerchant, recognizeBrand, type BrandKey } from "@/lib/brands";
import { cn } from "@/lib/utils";

export interface InstitutionOption {
  brandKey: BrandKey;
  name: string;
  aliases: string[];
}

export interface InstitutionGroup {
  id: string;
  label: string;
  items: InstitutionOption[];
}

function makeOption(brandKey: BrandKey): InstitutionOption {
  const b = BRANDS[brandKey];
  return {
    brandKey,
    name: b.name,
    aliases: [b.name, brandKey, ...b.aliases],
  };
}

export const INSTITUTION_GROUPS: readonly InstitutionGroup[] = [
  {
    id: "cn-banks",
    label: "国内主流银行",
    items: [
      "cmb",
      "icbc",
      "ccb",
      "abc",
      "boc",
      "bocom",
      "citic",
      "spdb",
      "cib",
      "cmbc",
      "pab",
      "ceb",
      "psbc",
      "huaxia",
      "cgb",
      "bankofbeijing",
      "bankofshanghai",
      "ningbobank",
    ].map((k) => makeOption(k as BrandKey)),
  },
  {
    id: "intl-banks",
    label: "国际银行与跨境",
    items: ["hsbc", "standardchartered", "dbs", "wise"].map((k) => makeOption(k as BrandKey)),
  },
  {
    id: "wallets",
    label: "电子钱包与支付",
    items: ["alipay", "wechat", "unionpay", "applepay", "paypal", "huabei"].map((k) =>
      makeOption(k as BrandKey),
    ),
  },
  {
    id: "brokers",
    label: "券商与理财",
    items: ["futu", "tiger", "ibkr", "schwab", "antfortune", "tiantian"].map((k) =>
      makeOption(k as BrandKey),
    ),
  },
] as const;

/** 按关键词过滤机构分组，支持中文简称、英文缩写、拼音/别名（如 招行 / cmb / 招商）。 */
export function filterInstitutionGroups(query: string): InstitutionGroup[] {
  const raw = query.trim().toLowerCase();
  const norm = normalizeMerchant(raw);
  if (!raw) {
    return INSTITUTION_GROUPS.map((g) => ({ ...g, items: [...g.items] }));
  }
  const out: InstitutionGroup[] = [];
  for (const group of INSTITUTION_GROUPS) {
    const matched = group.items.filter((opt) =>
      opt.aliases.some((alias) => {
        const lower = alias.toLowerCase();
        if (lower.includes(raw)) return true;
        if (norm && normalizeMerchant(alias).includes(norm)) return true;
        return false;
      }),
    );
    if (matched.length > 0) {
      out.push({ ...group, items: matched });
    }
  }
  return out;
}

export interface InstitutionComboboxProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  placeholder?: string;
  portal?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function InstitutionCombobox({
  id,
  value,
  onChange,
  disabled = false,
  placeholder = "选择或输入所属机构",
  portal = true,
  className,
  "data-testid": testId = "account-institution-input",
}: InstitutionComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filteredGroups = useMemo(() => filterInstitutionGroups(query), [query]);
  const trimmedQuery = query.trim();
  const hasExactOption = useMemo(
    () =>
      INSTITUTION_GROUPS.some((g) =>
        g.items.some((i) => i.name.toLowerCase() === trimmedQuery.toLowerCase()),
      ),
    [trimmedQuery],
  );
  const currentMatch = useMemo(() => recognizeBrand(value), [value]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };

  const popoverBody = (
    <Popover.Content
      align="start"
      sideOffset={6}
      collisionPadding={12}
      onWheel={(e) => e.stopPropagation()}
      data-testid={`${testId}-popover`}
      className="z-50 w-[max(var(--radix-popover-trigger-width),17.5rem)] max-w-[22rem] overflow-hidden rounded-xl border border-border bg-popover p-0 text-popover-foreground shadow-lg"
    >
      <Command shouldFilter={false} className="rounded-xl bg-transparent p-0">
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="搜索机构（如 招行、cmb、汇丰、富途）…"
          aria-label="搜索所属机构"
          data-testid={`${testId}-search`}
        />
        <CommandList className="max-h-60 p-1">
          <CommandEmpty className="py-4 text-center text-xs text-muted-foreground">
            未在内置机构库中匹配到结果
          </CommandEmpty>

          {trimmedQuery && !hasExactOption && (
            <CommandGroup heading="自定义机构">
              <CommandItem
                value={`__custom__:${trimmedQuery}`}
                onSelect={() => {
                  onChange(trimmedQuery);
                  handleOpenChange(false);
                }}
                className="min-h-8 gap-2"
                data-testid={`${testId}-custom-option`}
              >
                <span className="grid size-5 shrink-0 place-items-center rounded bg-primary/10 text-primary">
                  <Plus className="size-3" strokeWidth={2} aria-hidden="true" />
                </span>
                <span className="truncate text-xs font-medium">
                  使用自定义机构「{trimmedQuery}」
                </span>
              </CommandItem>
            </CommandGroup>
          )}

          {filteredGroups.map((group) => (
            <CommandGroup key={group.id} heading={group.label}>
              {group.items.map((opt) => {
                const selected = value.trim() === opt.name;
                const brand = BRANDS[opt.brandKey];
                return (
                  <CommandItem
                    key={opt.brandKey}
                    value={`${opt.brandKey}:${opt.name}`}
                    onSelect={() => {
                      onChange(opt.name);
                      handleOpenChange(false);
                    }}
                    className="min-h-8 gap-2"
                    data-testid={`institution-option-${opt.brandKey}`}
                  >
                    <BrandIcon
                      merchant={opt.name}
                      match={{ brand: { key: opt.brandKey, ...brand }, via: "exact", matched: opt.name }}
                      size="xs"
                      decorative
                    />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                      {opt.name}
                    </span>
                    {selected && (
                      <Check className="size-3.5 shrink-0 text-primary" strokeWidth={2.25} aria-hidden="true" />
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
        </CommandList>
        {value.trim() && (
          <div className="border-t border-border bg-muted/20 p-1">
            <button
              type="button"
              onClick={() => {
                onChange("");
                handleOpenChange(false);
              }}
              data-testid={`${testId}-clear-btn`}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
              <span>清除已选机构</span>
            </button>
          </div>
        )}
      </Command>
    </Popover.Content>
  );

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          data-testid={testId}
          className={cn(
            "ys-btn-tactile inline-flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 text-left text-sm text-foreground transition-colors hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11",
            className,
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {value.trim() ? (
              <>
                {currentMatch.brand ? (
                  <BrandIcon merchant={value} match={currentMatch} size="xs" decorative />
                ) : (
                  <span className="grid size-5 shrink-0 place-items-center rounded bg-muted text-muted-foreground">
                    <Building2 className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                )}
                <span className="truncate text-xs font-medium">{value}</span>
              </>
            ) : (
              <span className="truncate text-xs text-muted-foreground">{placeholder}</span>
            )}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      {portal ? <Popover.Portal>{popoverBody}</Popover.Portal> : popoverBody}
    </Popover.Root>
  );
}
