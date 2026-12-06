import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Building2, CreditCard, Landmark, Sparkles, TrendingUp, Wallet } from "lucide-react";
import { Accounts, BalanceSheet } from "@/mygo";
import { SUPPORTED_FX_CURRENCIES } from "@/lib/fx";
import { isPreview } from "@/lib/mygo-preview";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SpatialAmountInput,
  SpatialCollapsibleSection,
} from "@/components/yunshu/spatial";
import {
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { cn } from "@/lib/utils";
import {
  defaultAssetTypeForClass,
  defaultLiquidityForClass,
  getBalanceWriteNotice,
  parseDisplayAmountToMinor,
  parsePercentToBps,
} from "./balance-service";

export type UnifiedAccountKind = "cash_account" | "credit_debt" | "investment_physical";

export interface UnifiedPreset {
  id: string;
  label: string;
  kind: UnifiedAccountKind;
  name: string;
  institution: string;
  currency: string;
  accountType: string;
  assetClass?: string;
  liabilityType?: string;
  statementDay?: string;
  dueDay?: string;
}

export const UNIFIED_STARTER_PRESETS: readonly UnifiedPreset[] = [
  {
    id: "cmb-debit",
    label: "招行储蓄卡",
    kind: "cash_account",
    name: "招行储蓄卡",
    institution: "招商银行",
    currency: "CNY",
    accountType: "bank",
    assetClass: "cash",
  },
  {
    id: "wechat",
    label: "微信零钱",
    kind: "cash_account",
    name: "微信零钱",
    institution: "微信支付",
    currency: "CNY",
    accountType: "wallet",
    assetClass: "cash",
  },
  {
    id: "alipay",
    label: "支付宝",
    kind: "cash_account",
    name: "支付宝余额宝",
    institution: "支付宝",
    currency: "CNY",
    accountType: "wallet",
    assetClass: "cash",
  },
  {
    id: "cmb-credit",
    label: "招行信用卡",
    kind: "credit_debt",
    name: "招行信用卡",
    institution: "招商银行",
    currency: "CNY",
    accountType: "card",
    liabilityType: "credit_card",
    statementDay: "5",
    dueDay: "23",
  },
  {
    id: "huabei",
    label: "花呗 / 白条",
    kind: "credit_debt",
    name: "支付宝花呗",
    institution: "支付宝",
    currency: "CNY",
    accountType: "card",
    liabilityType: "bnpl",
    statementDay: "1",
    dueDay: "9",
  },
  {
    id: "mortgage",
    label: "房贷",
    kind: "credit_debt",
    name: "住房按揭贷款",
    institution: "商业银行",
    currency: "CNY",
    accountType: "other",
    liabilityType: "mortgage",
  },
  {
    id: "hs300",
    label: "证券 / ETF",
    kind: "investment_physical",
    name: "A股证券账户",
    institution: "华泰证券",
    currency: "CNY",
    accountType: "investment",
    assetClass: "equity",
  },
  {
    id: "housing-fund",
    label: "住房公积金",
    kind: "investment_physical",
    name: "住房公积金",
    institution: "公积金中心",
    currency: "CNY",
    accountType: "other",
    assetClass: "locked",
  },
];

const KIND_META: readonly {
  kind: UnifiedAccountKind;
  title: string;
  desc: string;
  icon: typeof Wallet;
}[] = [
  {
    kind: "cash_account",
    title: "日常资金账户",
    desc: "储蓄卡、微信、支付宝、现金",
    icon: Wallet,
  },
  {
    kind: "credit_debt",
    title: "信用与借贷",
    desc: "信用卡、花呗、房贷、分期",
    icon: CreditCard,
  },
  {
    kind: "investment_physical",
    title: "投资与实物",
    desc: "证券基金、定期、公积金、房产",
    icon: TrendingUp,
  },
];

export interface UnifiedAccountWizardProps {
  open: boolean;
  dataset?: string | null;
  asOfDate?: string;
  initialKind?: UnifiedAccountKind;
  initialPresetId?: string | null;
  onClose: () => void;
  onSuccess: (summaryText: string) => void;
}

/**
 * UI-SPATIAL-V2 统一「添加账户 / 资产 / 负债」三步渐进式向导：
 * - 终结“先建账户再建资产再手动关联”的心智割裂；
 * - 首屏核心字段严格 <= 4 项（大号金额框 + 名称 + 币种 + 必要类型/账单日）；
 * - 低频选项全部折叠于「更多设置」；
 * - 若 M2 后端 `Accounts.createUnifiedAccount` 可用则单事务原子写入，否则优雅降级组合创建。
 */
export function UnifiedAccountWizard({
  open,
  dataset,
  asOfDate,
  initialKind = "cash_account",
  initialPresetId,
  onClose,
  onSuccess,
}: UnifiedAccountWizardProps) {
  const idPrefix = useId();
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const previewMode = isPreview();
  const writeNotice = getBalanceWriteNotice(dataset, previewMode);
  const writeBlocked = Boolean(writeNotice?.readOnly);

  const [kind, setKind] = useState<UnifiedAccountKind>(initialKind);
  const [name, setName] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const [accountType, setAccountType] = useState("bank");
  const [assetClass, setAssetClass] = useState("cash");
  const [liabilityType, setLiabilityType] = useState("credit_card");

  // 信用卡 / 贷款轻字段
  const [creditLimitStr, setCreditLimitStr] = useState("");
  const [statementDay, setStatementDay] = useState("5");
  const [dueDay, setDueDay] = useState("23");
  const [aprStr, setAprStr] = useState("");

  // 折叠的高级字段
  const [institution, setInstitution] = useState("");
  const [last4, setLast4] = useState("");
  const [costStr, setCostStr] = useState("");
  const [note, setNote] = useState("");

  const [nameErr, setNameErr] = useState<string | null>(null);
  const [amountErr, setAmountErr] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  const applyPreset = (p: UnifiedPreset) => {
    setKind(p.kind);
    setName(p.name);
    setInstitution(p.institution);
    setCurrency(p.currency);
    setAccountType(p.accountType);
    if (p.assetClass) setAssetClass(p.assetClass);
    if (p.liabilityType) setLiabilityType(p.liabilityType);
    if (p.statementDay) setStatementDay(p.statementDay);
    if (p.dueDay) setDueDay(p.dueDay);
    setNameErr(null);
  };

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "unified_create");
    setNameErr(null);
    setAmountErr(null);
    setApiError(null);
    setBusy(false);
    busyRef.current = false;
    setAmountStr("");
    setCreditLimitStr("");
    setAprStr("");
    setLast4("");
    setCostStr("");
    setNote("");

    if (initialPresetId) {
      const found = UNIFIED_STARTER_PRESETS.find((p) => p.id === initialPresetId);
      if (found) {
        applyPreset(found);
        return;
      }
    }
    setKind(initialKind);
    setName("");
    setInstitution("");
    setCurrency("CNY");
    setAccountType(
      initialKind === "credit_debt"
        ? "card"
        : initialKind === "investment_physical"
          ? "investment"
          : "bank",
    );
    setAssetClass(initialKind === "investment_physical" ? "equity" : "cash");
    setLiabilityType("credit_card");
    setStatementDay("5");
    setDueDay("23");
  }, [open, initialKind, initialPresetId]);

  const handleSelectKind = (next: UnifiedAccountKind) => {
    setKind(next);
    if (next === "cash_account") {
      setAccountType("bank");
      setAssetClass("cash");
    } else if (next === "credit_debt") {
      setAccountType("card");
      setLiabilityType("credit_card");
    } else {
      setAccountType("investment");
      setAssetClass("equity");
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current || writeBlocked) return;

    const trimmedName = name.trim();
    if (!trimmedName || [...trimmedName].length > 120) {
      setNameErr("请输入账户或资产名称");
      return;
    }
    setNameErr(null);

    const parsedAmount = parseDisplayAmountToMinor(amountStr, currency, {
      allowZero: true,
      optional: amountStr.trim() === "",
      fieldLabel: kind === "credit_debt" ? "当前欠款" : "当前余额",
    });
    if (!parsedAmount.ok) {
      setAmountErr(parsedAmount.error);
      return;
    }
    setAmountErr(null);

    const parsedLimit = creditLimitStr.trim()
      ? parseDisplayAmountToMinor(creditLimitStr, currency, {
          allowZero: true,
          optional: true,
          fieldLabel: "信用额度",
        })
      : { ok: true as const, minor: null };
    if (!parsedLimit.ok) {
      setAmountErr(parsedLimit.error);
      return;
    }

    const parsedCost = costStr.trim()
      ? parseDisplayAmountToMinor(costStr, currency, {
          allowZero: true,
          optional: true,
          fieldLabel: "投入成本",
        })
      : { ok: true as const, minor: null };
    if (!parsedCost.ok) {
      setAmountErr(parsedCost.error);
      return;
    }

    const parsedApr = aprStr.trim()
      ? parsePercentToBps(aprStr, { fieldLabel: "年化利率" })
      : { ok: true as const, bps: null };
    if (!parsedApr.ok) {
      setAmountErr(parsedApr.error);
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setApiError(null);

    const todayDate = asOfDate || new Date().toISOString().slice(0, 10);
    const stmtNum = Number.parseInt(statementDay, 10);
    const dueNum = Number.parseInt(dueDay, 10);
    const cleanLast4 = /^\d{4}$/.test(last4.trim()) ? last4.trim() : undefined;

    try {
      // M2 原子统一建卡接口可用时优先使用
      const accountsSvc = Accounts as unknown as {
        createUnifiedAccount?: (req: Record<string, unknown>) => Promise<unknown>;
      };
      if (typeof accountsSvc.createUnifiedAccount === "function") {
        await accountsSvc.createUnifiedAccount({
          idempotency_key: idempotencyKeyRef.current,
          kind,
          name: trimmedName,
          account_type: accountType,
          institution: institution.trim() || undefined,
          currency,
          last4: cleanLast4,
          opening_balance_minor: parsedAmount.minor ?? undefined,
          opening_balance_date: todayDate,
          balance_mode: kind === "investment_physical" ? "manual" : "computed_from_ledger",
          include_in_net_worth: true,
          asset_class: kind !== "credit_debt" ? assetClass : undefined,
          asset_type: kind !== "credit_debt" ? defaultAssetTypeForClass(assetClass) : undefined,
          liquidity: kind !== "credit_debt" ? defaultLiquidityForClass(assetClass) : undefined,
          cost_minor: parsedCost.minor ?? undefined,
          liability_type: kind === "credit_debt" ? liabilityType : undefined,
          credit_limit_minor: parsedLimit.minor ?? undefined,
          statement_day:
            kind === "credit_debt" && liabilityType === "credit_card" && stmtNum >= 1 && stmtNum <= 28
              ? stmtNum
              : undefined,
          due_day:
            kind === "credit_debt" && liabilityType === "credit_card" && dueNum >= 1 && dueNum <= 28
              ? dueNum
              : undefined,
          apr_bps: parsedApr.bps ?? undefined,
          note: note.trim() || undefined,
        });
      } else {
        // M1 兼容路径：先创建账户并自动关联资产/负债，零概念割裂
        let createdAccountId = "";
        try {
          const acctRes = await Accounts.createAccount({
            idempotency_key: `${idempotencyKeyRef.current}:acct`,
            name: trimmedName,
            account_type: accountType,
            institution: institution.trim() || undefined,
            currency,
            last4: cleanLast4,
          });
          createdAccountId = acctRes.account_id;
        } catch {
          // 演示模式或同名账户时继续写资产/负债投影
        }

        if (kind === "credit_debt") {
          const debtMinor = parsedAmount.minor ?? 0;
          await BalanceSheet.createLiability({
            idempotency_key: `${idempotencyKeyRef.current}:lia`,
            name: trimmedName,
            type: liabilityType,
            currency,
            account_id: createdAccountId || undefined,
            link_status: createdAccountId ? "linked" : "manual",
            principal_minor: liabilityType === "credit_card" ? undefined : debtMinor,
            billed_minor: liabilityType === "credit_card" ? debtMinor : undefined,
            unbilled_known: liabilityType === "credit_card",
            unbilled_minor: liabilityType === "credit_card" ? 0 : undefined,
            apr_bps: parsedApr.bps ?? undefined,
            note: note.trim() || undefined,
          });
        } else {
          await BalanceSheet.createAsset({
            idempotency_key: `${idempotencyKeyRef.current}:ast`,
            name: trimmedName,
            asset_class: assetClass,
            asset_type: defaultAssetTypeForClass(assetClass),
            currency,
            market_value_minor: parsedAmount.minor ?? 0,
            cost_minor: parsedCost.minor ?? undefined,
            liquidity: defaultLiquidityForClass(assetClass),
            valuation_source: "statement",
            valuation_at: todayDate,
            stale_after_days: kind === "cash_account" ? 30 : 7,
            account_id: createdAccountId || undefined,
            note: note.trim() || undefined,
          });
        }
      }

      onSuccess(`已添加「${trimmedName}」`);
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const amountLabel =
    kind === "credit_debt"
      ? liabilityType === "credit_card"
        ? "当前待还账单（留空表示待校准）"
        : "当前剩余本金（留空表示待校准）"
      : kind === "investment_physical"
        ? "当前估值（留空表示待录入）"
        : "当前真实余额（记账后自动实时联动）";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="md" data-testid="unified-account-wizard">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Landmark className="size-4 text-primary" aria-hidden="true" />
            添加账户或资产
          </DialogTitle>
          <DialogDescription className="text-xs">
            账户与净值自动合一，日常消费与转账将实时驱动余额变化。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* 1. 三类清晰心智入口 */}
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="账户类别">
            {KIND_META.map((item) => {
              const Icon = item.icon;
              const selected = kind === item.kind;
              return (
                <button
                  key={item.kind}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`wizard-kind-${item.kind}`}
                  onClick={() => handleSelectKind(item.kind)}
                  className={cn(
                    "flex cursor-pointer flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all",
                    selected
                      ? "border-primary bg-primary/8 text-foreground shadow-xs"
                      : "border-border bg-card/50 text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn("size-4", selected ? "text-primary" : "text-muted-foreground")}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold">{item.title}</span>
                  <span className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                    {item.desc}
                  </span>
                </button>
              );
            })}
          </div>

          {/* 快捷本土模板 */}
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Sparkles className="size-3 text-primary" aria-hidden="true" />
              常用快捷预设
            </span>
            <div className="flex flex-wrap gap-1.5">
              {UNIFIED_STARTER_PRESETS.filter((p) => p.kind === kind).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="inline-flex h-7 cursor-pointer items-center rounded-full border border-border bg-secondary/70 px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Hero 金额框 */}
          <SpatialAmountInput
            id={`${idPrefix}-amount`}
            label={amountLabel}
            value={amountStr}
            onChange={(v) => {
              setAmountStr(v);
              if (amountErr) setAmountErr(null);
            }}
            currency={currency}
            error={amountErr ?? undefined}
            disabled={busy || writeBlocked}
            data-testid="wizard-amount-input"
          />

          {/* 3. 核心 2 字段：名称 + 币种 */}
          <div className="grid grid-cols-[1fr_7.5rem] gap-2.5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-name`} className="text-xs font-medium text-muted-foreground">
                名称 <span className="text-destructive">*</span>
              </label>
              <Input
                id={`${idPrefix}-name`}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameErr) setNameErr(null);
                }}
                placeholder={
                  kind === "credit_debt"
                    ? "如 招行信用卡、住房按揭"
                    : kind === "investment_physical"
                      ? "如 华泰证券、住房公积金"
                      : "如 招行储蓄卡、微信零钱"
                }
                disabled={busy || writeBlocked}
                data-testid="wizard-name-input"
                aria-invalid={Boolean(nameErr)}
              />
              {nameErr && <p className="text-xs text-destructive">{nameErr}</p>}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-currency`} className="text-xs font-medium text-muted-foreground">
                币种
              </label>
              <Select value={currency} onValueChange={setCurrency} disabled={busy || writeBlocked}>
                <SelectTrigger id={`${idPrefix}-currency`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUPPORTED_FX_CURRENCIES.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 4. 仅针对信用/借贷或投资的单个核心细分字段 */}
          {kind === "credit_debt" && (
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">债务类型</label>
                <Select value={liabilityType} onValueChange={setLiabilityType} disabled={busy || writeBlocked}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="credit_card">信用卡</SelectItem>
                    <SelectItem value="bnpl">花呗 / 白条</SelectItem>
                    <SelectItem value="mortgage">住房贷款</SelectItem>
                    <SelectItem value="auto_loan">车贷</SelectItem>
                    <SelectItem value="consumer_loan">消费分期</SelectItem>
                    <SelectItem value="other">其他借款</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {liabilityType === "credit_card" ? (
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={`${idPrefix}-stmt`} className="text-xs font-medium text-muted-foreground">
                      账单日
                    </label>
                    <Input
                      id={`${idPrefix}-stmt`}
                      type="text"
                      inputMode="numeric"
                      value={statementDay}
                      onChange={(e) => setStatementDay(e.target.value.replace(/[^\d]/g, "").slice(0, 2))}
                      placeholder="5"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={`${idPrefix}-due`} className="text-xs font-medium text-muted-foreground">
                      还款日
                    </label>
                    <Input
                      id={`${idPrefix}-due`}
                      type="text"
                      inputMode="numeric"
                      value={dueDay}
                      onChange={(e) => setDueDay(e.target.value.replace(/[^\d]/g, "").slice(0, 2))}
                      placeholder="23"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${idPrefix}-apr`} className="text-xs font-medium text-muted-foreground">
                    年化利率（%，可选）
                  </label>
                  <Input
                    id={`${idPrefix}-apr`}
                    type="text"
                    inputMode="decimal"
                    value={aprStr}
                    onChange={(e) => setAprStr(e.target.value)}
                    placeholder="如 3.45"
                  />
                </div>
              )}
            </div>
          )}

          {kind === "investment_physical" && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">资产分类</label>
              <Select value={assetClass} onValueChange={setAssetClass} disabled={busy || writeBlocked}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="equity">权益投资（股票 / ETF / 基金）</SelectItem>
                  <SelectItem value="fixed_income">固收理财（定期 / 债券 / 存单）</SelectItem>
                  <SelectItem value="mixed">混合配置</SelectItem>
                  <SelectItem value="locked">长期锁定（公积金 / 养老金）</SelectItem>
                  <SelectItem value="self_use">自用实物（房产 / 车辆）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {/* 5. 渐进折叠高级设置 */}
          <SpatialCollapsibleSection
            title="更多设置"
            summary={
              kind === "credit_debt"
                ? "信用额度 · 机构 · 卡尾号 · 备注"
                : "开户机构 · 卡尾号 · 投入成本 · 备注"
            }
            data-testid="wizard-advanced-toggle"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-inst`} className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Building2 className="size-3" aria-hidden="true" />
                  机构 / 平台
                </label>
                <Input
                  id={`${idPrefix}-inst`}
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                  placeholder="如 招商银行"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-last4`} className="text-xs text-muted-foreground">
                  卡尾号（4 位数字）
                </label>
                <Input
                  id={`${idPrefix}-last4`}
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={last4}
                  onChange={(e) => setLast4(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
                  placeholder="8888"
                />
              </div>
            </div>

            {kind === "credit_debt" ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-limit`} className="text-xs text-muted-foreground">
                  总额度（可选，用于计算可用额度）
                </label>
                <Input
                  id={`${idPrefix}-limit`}
                  type="text"
                  inputMode="decimal"
                  value={creditLimitStr}
                  onChange={(e) => setCreditLimitStr(e.target.value)}
                  placeholder="如 50000"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${idPrefix}-cost`} className="text-xs text-muted-foreground">
                  累计投入成本（可选，用于计算浮盈亏）
                </label>
                <Input
                  id={`${idPrefix}-cost`}
                  type="text"
                  inputMode="decimal"
                  value={costStr}
                  onChange={(e) => setCostStr(e.target.value)}
                  placeholder="留空表示不单独记录成本"
                />
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-note`} className="text-xs text-muted-foreground">
                备注
              </label>
              <Input
                id={`${idPrefix}-note`}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="补充用途、年费规则或到期说明…"
              />
            </div>
          </SpatialCollapsibleSection>

          {writeNotice && (
            <p className="rounded-xl border border-warning/35 bg-warning-bg px-3 py-2 text-xs text-warning">
              {writeNotice.message}
            </p>
          )}
          {apiError && <DomainApiErrorAlert error={apiError} />}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy || writeBlocked} data-testid="wizard-submit-btn">
              {busy ? "保存中…" : "确认添加"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
