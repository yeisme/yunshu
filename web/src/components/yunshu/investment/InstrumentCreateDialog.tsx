import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Sparkles, TrendingUp } from "lucide-react";
import { Investments } from "@/mygo";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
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
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { useWorkspace } from "@/lib/go";

export type InstrumentMarket = "CN_A" | "CN_FUND" | "HK" | "US" | "CRYPTO" | "OTHER";
export type InstrumentAssetClass = "equity" | "fixed_income" | "mixed" | "cash" | "other";

interface InstrumentPreset {
  label: string;
  symbol: string;
  market: InstrumentMarket;
  name: string;
  assetClass: InstrumentAssetClass;
  currency: string;
}

const PRESETS: readonly InstrumentPreset[] = [
  { label: "沪深300 ETF", symbol: "510300.SH", market: "CN_A", name: "沪深300 ETF", assetClass: "equity", currency: "CNY" },
  { label: "中证红利 ETF", symbol: "515080.SH", market: "CN_A", name: "中证红利 ETF", assetClass: "equity", currency: "CNY" },
  { label: "国债 ETF", symbol: "511010.SH", market: "CN_A", name: "国债 ETF", assetClass: "fixed_income", currency: "CNY" },
  { label: "纳指 QQQ", symbol: "QQQ", market: "US", name: "Invesco QQQ Trust", assetClass: "equity", currency: "USD" },
  { label: "标普 VOO", symbol: "VOO", market: "US", name: "Vanguard S&P 500 ETF", assetClass: "equity", currency: "USD" },
  { label: "腾讯控股", symbol: "00700.HK", market: "HK", name: "腾讯控股", assetClass: "equity", currency: "HKD" },
];

export interface InstrumentCreateDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (summary: string, instrumentId?: string) => void;
}

/**
 * M3 新建投资标的弹窗（对齐 spec/CONTRACT-V2.md §3.3 Investments.CreateInstrument）
 * - 支持一键套用常用 A 股 ETF / 美股 ETF / 港股预设；
 * - 创建后自动归入所选证券/理财账户，立即可录入买入/卖出/分红交易与手动刷新公开行情。
 */
export function InstrumentCreateDialog({
  open,
  onClose,
  onSuccess,
}: InstrumentCreateDialogProps) {
  const idPrefix = useId();
  const { info, version } = useWorkspace();
  const { items: accounts } = useAccounts(info?.dataset, version);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [symbol, setSymbol] = useState("");
  const [name, setName] = useState("");
  const [market, setMarket] = useState<InstrumentMarket>("CN_A");
  const [assetClass, setAssetClass] = useState<InstrumentAssetClass>("equity");
  const [currency, setCurrency] = useState("CNY");
  const [accountId, setAccountId] = useState("");
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", "invest_instrument_create");
    setSymbol("");
    setName("");
    setMarket("CN_A");
    setAssetClass("equity");
    setCurrency("CNY");
    const defaultAcct =
      accounts.find((a) => a.status === "active" && a.account_type === "investment") ??
      accounts.find((a) => a.status === "active");
    setAccountId(defaultAcct?.account_id ?? "");
    setErrMsg(null);
    setApiError(null);
    setBusy(false);
    busyRef.current = false;
  }, [open, accounts]);

  const applyPreset = (p: InstrumentPreset) => {
    setSymbol(p.symbol);
    setName(p.name);
    setMarket(p.market);
    setAssetClass(p.assetClass);
    setCurrency(p.currency);
    setErrMsg(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;

    const cleanSymbol = symbol.trim().toUpperCase();
    const cleanName = name.trim();
    if (!cleanSymbol) {
      setErrMsg("请输入标的代码（如 510300.SH、QQQ、00700.HK）");
      return;
    }
    if (!cleanName) {
      setErrMsg("请输入标的名称");
      return;
    }
    if (!accountId) {
      setErrMsg("请选择所属证券或资金账户");
      return;
    }

    setErrMsg(null);
    setApiError(null);
    busyRef.current = true;
    setBusy(true);
    try {
      const created = await Investments.createInstrument({
        idempotency_key: idempotencyKeyRef.current,
        symbol: cleanSymbol,
        market,
        name: cleanName,
        asset_class: assetClass,
        currency: currency.toUpperCase(),
        account_id: accountId,
      });
      onSuccess(`已添加投资标的「${cleanName} (${cleanSymbol})」`, created.instrument_id);
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm" data-testid="instrument-create-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <TrendingUp className="size-4 text-primary" aria-hidden="true" />
            添加投资标的
          </DialogTitle>
          <DialogDescription>
            登记股票、ETF 或基金标的，随后可精确记录买入 / 卖出 / 分红并按需拉取公开行情。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <Sparkles className="size-3 text-primary" aria-hidden="true" />
              常用标的快选
            </span>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.symbol}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="cursor-pointer rounded-full border border-border-hairline bg-muted/60 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-symbol`} className="text-xs font-medium text-muted-foreground">
                代码 / Symbol
              </label>
              <Input
                id={`${idPrefix}-symbol`}
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                placeholder="如 510300.SH / QQQ"
                disabled={busy}
                className="font-mono"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idPrefix}-name`} className="text-xs font-medium text-muted-foreground">
                标的名称
              </label>
              <Input
                id={`${idPrefix}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 沪深300 ETF"
                disabled={busy}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">市场</label>
              <Select value={market} onValueChange={(v) => setMarket(v as InstrumentMarket)} disabled={busy}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="CN_A">A 股 / ETF</SelectItem>
                  <SelectItem value="CN_FUND">公募基金</SelectItem>
                  <SelectItem value="HK">港股</SelectItem>
                  <SelectItem value="US">美股</SelectItem>
                  <SelectItem value="CRYPTO">加密资产</SelectItem>
                  <SelectItem value="OTHER">其他</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">大类</label>
              <Select value={assetClass} onValueChange={(v) => setAssetClass(v as InstrumentAssetClass)} disabled={busy}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="equity">权益</SelectItem>
                  <SelectItem value="fixed_income">固收</SelectItem>
                  <SelectItem value="mixed">混合</SelectItem>
                  <SelectItem value="cash">现金/货基</SelectItem>
                  <SelectItem value="other">其他</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">币种</label>
              <Select value={currency} onValueChange={setCurrency} disabled={busy}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="CNY">CNY</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                  <SelectItem value="HKD">HKD</SelectItem>
                  <SelectItem value="EUR">EUR</SelectItem>
                  <SelectItem value="JPY">JPY</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">所属账户</label>
            <AccountSelect
              value={accountId}
              onValueChange={setAccountId}
              placeholder="选择证券或理财账户"
              disabled={busy}
            />
          </div>

          {errMsg && (
            <p className="rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative">
              {errMsg}
            </p>
          )}
          <DomainApiErrorAlert error={apiError} />

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "创建中…" : "确认添加"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
