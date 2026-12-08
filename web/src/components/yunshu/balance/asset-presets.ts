import { SUPPORTED_FX_CURRENCIES } from "@/lib/fx";

export const ASSET_QUICK_PRESETS = [
  {
    id: "bank", label: "银行活期",
    asset_class: "cash", asset_type: "cash",
    liquidity: "T+0", stale_after_days: "7",
    placeholder: "如 招行活期、工行工资卡",
  },
  {
    id: "wallet", label: "微信/支付宝",
    asset_class: "cash", asset_type: "cash",
    liquidity: "T+0", stale_after_days: "7",
    placeholder: "如 余额宝、微信零钱通",
  },
  {
    id: "etf", label: "券商/ETF",
    asset_class: "equity", asset_type: "security",
    liquidity: "T+1", stale_after_days: "7",
    placeholder: "如 沪深300 ETF、纳指ETF",
  },
  {
    id: "fixed-deposit", label: "定期存款",
    asset_class: "cash", asset_type: "cash",
    liquidity: "定期/锁定", stale_after_days: "30",
    placeholder: "如 招行3年期大额存单",
  },
  {
    id: "retirement", label: "公积金/养老",
    asset_class: "locked", asset_type: "other",
    liquidity: "长期自用", stale_after_days: "90",
    placeholder: "如 住房公积金、个人养老金",
  },
  {
    id: "property", label: "房产/车辆",
    asset_class: "self_use", asset_type: "property",
    liquidity: "长期自用", stale_after_days: "180",
    placeholder: "如 自住房产、家庭车辆",
  },
] as const;

export function formatChineseMagnitudeHint(rawValue: string, currency = "CNY"): string | null {
  const match = /^\+?(\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$/.exec(rawValue.trim());
  if (!match?.[1]) return null;
  const whole = BigInt(match[1].replaceAll(",", ""));
  if (whole < 10_000n) return null;

  // Both scales round at a whole-unit boundary, so fractional currency cannot affect the result.
  const inYi = whole >= 100_000_000n;
  const step = inYi ? 1_000_000n : 100n;
  const hundredths = (whole + step / 2n) / step;
  const formatted = `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, "0")}`;
  const code = currency.trim().toUpperCase() || "CNY";
  const currencyLabel = SUPPORTED_FX_CURRENCIES.find((option) => option.code === code)?.label;
  const unit = code === "CNY" ? "元" : (currencyLabel?.split(" ")[0] ?? code);
  return `≈ ${formatted} ${inYi ? "亿" : "万"}${unit}`;
}
