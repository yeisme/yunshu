import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Archive, ChevronDown, Info, Landmark, PenLine, TriangleAlert } from "@/lib/ink-icons";
import {
  BalanceSheet,
  Goals,
  Planner,
  type AssetCreateRequest,
  type AssetUpdateRequest,
  type AssetValuation,
} from "@/mygo";
import { useGo } from "@/lib/go";
import { SUPPORTED_FX_CURRENCIES, formatCurrencyAmount } from "@/lib/fx";
import { isPreview } from "@/lib/go-rpc";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AccountSelect } from "@/components/yunshu/account";
import { EntityIconPicker } from "@/components/yunshu/EntityIconPicker";
import {
  appearanceToDraft,
  DEFAULT_APPEARANCE_DRAFT,
  getAppearance,
  getCachedAppearance,
  upsertAppearance,
  type AppearanceDraft,
} from "@/lib/appearance-service";
import {
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { AuditEditNotice, DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { cn } from "@/lib/utils";
import {
  ASSET_CLASS_OPTIONS,
  ASSET_TYPE_OPTIONS,
  LIQUIDITY_PRESETS,
  VALUATION_SOURCE_OPTIONS,
  defaultAssetTypeForClass,
  defaultLiquidityForClass,
  formatMinorForBalanceInput,
  getBalanceWriteNotice,
  parseDisplayAmountToMinor,
} from "./balance-service";
import { ASSET_QUICK_PRESETS, formatChineseMagnitudeHint } from "./asset-presets";

export interface AssetFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  asset?: AssetValuation | null;
  initialFocus?: "name" | "cost";
  /** 可选覆盖初始展开状态（供单测验证折叠与展开两种状态）。 */
  initialAdvancedOpen?: boolean;
  dataset?: string | null;
  asOfDate?: string;
  onClose: () => void;
  onSuccess: (summaryText: string) => void;
}

interface AssetFieldErrors {
  name?: string;
  marketValue?: string;
  cost?: string;
  staleAfterDays?: string;
  liquidity?: string;
}

const CURRENCY_SHORT_NAME: Record<string, string> = {
  CNY: "人民币",
  USD: "美元",
  HKD: "港币",
  EUR: "欧元",
  GBP: "英镑",
  JPY: "日元",
  SGD: "新币",
  AUD: "澳元",
  CAD: "加元",
};

function currencyShortName(code: string) {
  return CURRENCY_SHORT_NAME[code.toUpperCase()] ?? code.toUpperCase();
}

// 编辑表单始终按原币回填，判断是否修改估值时也使用同一口径。
// 严格区分「未估值（unavailable -> null）」与「真实零估值（fresh/stale -> 0）」。
export function assetInputAmounts(asset: AssetValuation) {
  const currency = (asset.currency || "CNY").toUpperCase();
  const unavailable = asset.valuation_status === "unavailable";
  return {
    currency,
    unavailable,
    marketValueMinor: unavailable
      ? null
      : currency !== "CNY" && asset.original_value_minor != null
        ? asset.original_value_minor
        : asset.market_value_minor,
    costMinor: currency !== "CNY" && asset.original_cost_minor != null
      ? asset.original_cost_minor
      : asset.cost_minor,
  };
}

export interface AssetValuationEditState {
  kind: "keep_unavailable" | "unchanged" | "updated" | "missing_required" | "invalid";
  willUpdateValuation: boolean;
  canSubmit: boolean;
  marketValueMinor: number | null;
  summaryValue: string;
  hint: string;
  submitLabel: string;
  inlineError: string | null;
}

/**
 * 单一真相：统一计算补成本/编辑模式下的估值状态、摘要展示、按钮文案、就地错误与是否写入估值。
 * - 区分「未估值」「真实零估值」「主动输入」；
 * - 未估值仅补成本时省略 market_value_minor；
 * - 换币后估值留空或格式无效时进入独立无效状态，绝不回退展示旧币种市值或提交 0。
 */
export function evaluateAssetValuationState({
  focusCost,
  asset,
  currency,
  marketValueStr,
  masked,
  valuationMaskedHidden = false,
}: {
  focusCost: boolean;
  asset: AssetValuation;
  currency: string;
  marketValueStr: string;
  masked: boolean;
  valuationMaskedHidden?: boolean;
}): AssetValuationEditState {
  const original = assetInputAmounts(asset);
  const targetCurrency = currency.toUpperCase();
  const targetName = currencyShortName(targetCurrency);
  const currencyChanged = targetCurrency !== original.currency;
  const trimmed = marketValueStr.trim();

  if (valuationMaskedHidden && !currencyChanged) {
    if (original.unavailable) {
      return {
        kind: "keep_unavailable",
        willUpdateValuation: false,
        canSubmit: true,
        marketValueMinor: null,
        summaryValue: "待估值",
        hint: "保存时保留当前估值不变",
        submitLabel: "保存成本",
        inlineError: null,
      };
    }
    return {
      kind: "unchanged",
      willUpdateValuation: false,
      canSubmit: true,
      marketValueMinor: original.marketValueMinor,
      summaryValue: PRIVACY_MASK_TEXT,
      hint: "保存时保留当前估值不变",
      submitLabel: "保存成本",
      inlineError: null,
    };
  }

  if (trimmed === "") {
    if (original.unavailable && !currencyChanged) {
      return {
        kind: "keep_unavailable",
        willUpdateValuation: false,
        canSubmit: true,
        marketValueMinor: null,
        summaryValue: "待估值",
        hint: "保存时保留当前估值不变",
        submitLabel: "保存成本",
        inlineError: null,
      };
    }
    return {
      kind: "missing_required",
      willUpdateValuation: true,
      canSubmit: false,
      marketValueMinor: null,
      summaryValue: `待填写${targetName}估值`,
      hint: currencyChanged ? `切换为${targetName}后请先填写当前估值` : "请填写当前估值后保存",
      submitLabel: "保存成本与估值",
      inlineError: currencyChanged ? `切换为${targetName}后请填写当前估值` : "请输入当前估值",
    };
  }

  const parsed = parseDisplayAmountToMinor(marketValueStr, targetCurrency, {
    allowZero: true,
    optional: false,
    fieldLabel: "当前估值",
  });
  if (!parsed.ok || parsed.minor == null) {
    return {
      kind: "invalid",
      willUpdateValuation: true,
      canSubmit: false,
      marketValueMinor: null,
      summaryValue: `待填写${targetName}估值`,
      hint: "当前估值格式无效，请修正后再保存",
      submitLabel: "保存成本与估值",
      inlineError: parsed.ok ? "请输入有效的当前估值" : parsed.error,
    };
  }

  const changed = !focusCost || currencyChanged || original.unavailable || parsed.minor !== original.marketValueMinor;
  if (!changed) {
    return {
      kind: "unchanged",
      willUpdateValuation: false,
      canSubmit: true,
      marketValueMinor: parsed.minor,
      summaryValue: masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(parsed.minor, targetCurrency),
      hint: "保存时保留当前估值不变",
      submitLabel: "保存成本",
      inlineError: null,
    };
  }

  return {
    kind: "updated",
    willUpdateValuation: true,
    canSubmit: true,
    marketValueMinor: parsed.minor,
    summaryValue: masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(parsed.minor, targetCurrency),
    hint: "保存时将同时更新当前估值",
    submitLabel: "保存成本与估值",
    inlineError: null,
  };
}

/** 单一真相：补成本模式下是否会同时更新当前估值（修改原币种或主动填写新估值时为 true）。 */
export function shouldUpdateAssetValuation({
  focusCost,
  asset,
  currency,
  marketValueMinor,
}: {
  focusCost: boolean;
  asset: AssetValuation;
  currency: string;
  marketValueMinor: number | null;
}): boolean {
  const original = assetInputAmounts(asset);
  const currencyChanged = currency.toUpperCase() !== original.currency;
  if (original.unavailable) {
    return currencyChanged || marketValueMinor != null;
  }
  if (!focusCost) return true;
  return currencyChanged || (marketValueMinor != null && marketValueMinor !== original.marketValueMinor);
}

/** 构造资产更新请求载荷，确保未估值且未主动输入时不写入占位 0。 */
export function buildAssetUpdateRequest({
  asset,
  idempotencyKey,
  name,
  assetClass,
  assetType,
  liquidity,
  currency,
  valuationSource,
  note,
  updateValue,
  marketValueMinor,
  costMinor,
  staleAfterDays,
  accountId,
  goalId,
  clearFields,
}: {
  asset: AssetValuation;
  idempotencyKey: string;
  name: string;
  assetClass: string;
  assetType: string;
  liquidity: string;
  currency: string;
  valuationSource: string;
  note: string;
  updateValue: boolean;
  marketValueMinor: number | null;
  costMinor: number | null | undefined;
  staleAfterDays: number | null | undefined;
  accountId: string;
  goalId: string;
  clearFields: string[];
}): AssetUpdateRequest {
  return {
    asset_id: asset.asset_id,
    idempotency_key: idempotencyKey,
    name: name.trim(),
    asset_class: assetClass,
    asset_type: assetType,
    liquidity: liquidity.trim(),
    currency,
    ...(updateValue && marketValueMinor != null ? { market_value_minor: marketValueMinor } : {}),
    valuation_source: valuationSource,
    note: note.trim(),
    ...(costMinor != null ? { cost_minor: costMinor } : {}),
    ...(staleAfterDays != null
      ? { stale_after_days: staleAfterDays }
      : asset.stale_after_days != null
        ? { clear_stale_days: true }
        : {}),
    ...(accountId ? { account_id: accountId } : {}),
    ...(goalId ? { goal_id: goalId } : asset.goal_id ? { clear_goal_id: true } : {}),
    ...(clearFields.length > 0 ? { clear_fields: clearFields } : {}),
  };
}

/** 补成本快捷摘要市值展示：未估值显示「待估值」，全局隐私遮罩开启时绝不泄露明文市值。 */
export function formatQuickCostSummaryValue(
  asset: Pick<AssetValuation, "valuation_status" | "currency" | "original_value_minor" | "market_value_minor">,
  masked: boolean,
  override?: { currency: string; marketValueMinor: number | null } | null,
): string {
  if (override) {
    if (override.marketValueMinor == null) return `待填写${currencyShortName(override.currency)}估值`;
    if (masked) return PRIVACY_MASK_TEXT;
    return formatCurrencyAmount(override.marketValueMinor, override.currency);
  }
  if (asset.valuation_status === "unavailable") return "待估值";
  if (masked) return PRIVACY_MASK_TEXT;
  const { currency, marketValueMinor } = assetInputAmounts(asset as AssetValuation);
  return marketValueMinor == null ? "待估值" : formatCurrencyAmount(marketValueMinor, currency);
}

export function AssetFormDialog({
  mode,
  open,
  asset,
  initialFocus = "name",
  initialAdvancedOpen,
  dataset,
  asOfDate,
  onClose,
  onSuccess,
}: AssetFormDialogProps) {
  const idPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const costInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const isEdit = mode === "edit";
  const focusCost = isEdit && initialFocus === "cost" && !!asset;
  const needsCost = focusCost && asset.cost_minor == null && asset.original_cost_minor == null;
  const { masked } = usePrivacy();
  const previewMode = isPreview();
  const writeNotice = getBalanceWriteNotice(dataset, previewMode);
  const writeBlocked = Boolean(writeNotice?.readOnly);

  const goalsQuery = useGo<Array<{ goal_id: string; name: string }>>(
    async () => {
      if (!open) return [];
      if (dataset === "real") {
        const res = await Goals.listGoals({ status: "active", limit: 200 });
        return (res.items ?? []).map((g) => ({ goal_id: g.goal_id, name: g.name }));
      }
      const res = await Planner.goals();
      return (res.goals ?? []).map((g) => ({ goal_id: g.goal_id, name: g.name }));
    },
    [open, dataset],
  );
  const goalsList = goalsQuery.data ?? [];

  const initialAmounts = isEdit && asset ? assetInputAmounts(asset) : null;
  const [preset, setPreset] = useState<(typeof ASSET_QUICK_PRESETS)[number] | null>(null);
  const [advancedOverride, setAdvancedOverride] = useState<boolean | null>(() => initialAdvancedOpen ?? null);
  const [revealMaskedValuation, setRevealMaskedValuation] = useState(false);
  const [name, setName] = useState(() => (isEdit && asset ? asset.name : ""));
  const [assetClass, setAssetClass] = useState(() => (isEdit && asset ? asset.asset_class || "cash" : "cash"));
  const [assetType, setAssetType] = useState(() =>
    isEdit && asset ? asset.asset_type || defaultAssetTypeForClass(asset.asset_class || "cash") : "cash",
  );
  const [liquidity, setLiquidity] = useState(() =>
    isEdit && asset ? asset.liquidity || defaultLiquidityForClass(asset.asset_class || "cash") : "T+0",
  );
  const [liquidityTouched, setLiquidityTouched] = useState(() => Boolean(isEdit && asset));
  const [assetTypeTouched, setAssetTypeTouched] = useState(() => Boolean(isEdit && asset));
  const [currency, setCurrency] = useState(() => initialAmounts?.currency ?? "CNY");
  const [marketValueStr, setMarketValueStr] = useState(() =>
    initialAmounts ? formatMinorForBalanceInput(initialAmounts.marketValueMinor, initialAmounts.currency) : "",
  );
  const [costStr, setCostStr] = useState(() =>
    initialAmounts ? formatMinorForBalanceInput(initialAmounts.costMinor, initialAmounts.currency) : "",
  );
  const [valuationSource, setValuationSource] = useState(() => (isEdit && asset ? asset.valuation_source || "statement" : "statement"));
  const [staleAfterDaysStr, setStaleAfterDaysStr] = useState(() =>
    isEdit && asset ? (asset.stale_after_days != null ? String(asset.stale_after_days) : "") : "7",
  );
  const [accountId, setAccountId] = useState(() => (isEdit && asset ? asset.account_id ?? "" : ""));
  const [goalId, setGoalId] = useState(() => (isEdit && asset ? asset.goal_id ?? "" : ""));
  const [note, setNote] = useState(() => (isEdit && asset ? asset.note ?? "" : ""));
  const [appearance, setAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [appearanceTouched, setAppearanceTouched] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<AssetFieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const advancedOpen = advancedOverride ?? (
    needsCost
      ? false
      : Boolean(isEdit && asset && (
          focusCost || asset.cost_minor != null || asset.original_cost_minor != null || asset.account_id || asset.goal_id || asset.note ||
          appearance.icon_mode !== "auto" || appearance.icon_value || appearance.card_style !== "auto"
        ))
  );
  const activePreset = preset && preset.asset_class === assetClass && preset.asset_type === assetType &&
    preset.liquidity === liquidity && preset.stale_after_days === staleAfterDaysStr ? preset : null;
  const costSummaryOriginal = isEdit && asset ? assetInputAmounts(asset) : null;
  const currencyChangedFromOriginal = Boolean(costSummaryOriginal && currency.toUpperCase() !== costSummaryOriginal.currency);
  const valuationInputMasked = Boolean(
    isEdit &&
      asset &&
      masked &&
      !revealMaskedValuation &&
      !costSummaryOriginal?.unavailable &&
      !currencyChangedFromOriginal,
  );
  const magnitudeHint = valuationInputMasked ? null : formatChineseMagnitudeHint(marketValueStr, currency);
  const costMagnitudeHint = formatChineseMagnitudeHint(costStr, currency);
  const valuationState = isEdit && asset
    ? evaluateAssetValuationState({
        focusCost,
        asset,
        currency,
        marketValueStr,
        masked,
        valuationMaskedHidden: valuationInputMasked,
      })
    : null;
  const valuationPaused = Boolean(valuationState && !valuationState.canSubmit);

  useEffect(() => {
    setRevealMaskedValuation(false);
  }, [masked, open, asset?.asset_id]);

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("account", isEdit ? "asset_edit" : "asset_create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      resetIdempotency();
      setFieldErrors({});
      setApiError(null);
      setLiveStatus("");
      setBusy(false);
      busyRef.current = false;
      setConfirmArchive(false);
      setAdvancedOverride(initialAdvancedOpen ?? null);
      setRevealMaskedValuation(false);
      setPreset(null);

      if (mode === "edit" && asset) {
        const { currency: cur, marketValueMinor, costMinor } = assetInputAmounts(asset);
        setName(asset.name);
        setAssetClass(asset.asset_class || "cash");
        setAssetType(asset.asset_type || defaultAssetTypeForClass(asset.asset_class || "cash"));
        setLiquidity(asset.liquidity || defaultLiquidityForClass(asset.asset_class || "cash"));
        setLiquidityTouched(true);
        setAssetTypeTouched(true);
        setCurrency(cur);
        setMarketValueStr(formatMinorForBalanceInput(marketValueMinor, cur));
        setCostStr(formatMinorForBalanceInput(costMinor, cur));
        setValuationSource(asset.valuation_source || "statement");
        setStaleAfterDaysStr(asset.stale_after_days != null ? String(asset.stale_after_days) : "");
        setAccountId(asset.account_id ?? "");
        setGoalId(asset.goal_id ?? "");
        setNote(asset.note ?? "");
        const cachedApp = appearanceToDraft(getCachedAppearance("asset", asset.asset_id));
        setAppearance(cachedApp);
        setAppearanceTouched(false);
      } else {
        setName("");
        setAssetClass("cash");
        setAssetType("cash");
        setLiquidity("T+0");
        setLiquidityTouched(false);
        setAssetTypeTouched(false);
        setCurrency("CNY");
        setMarketValueStr("");
        setCostStr("");
        setValuationSource("statement");
        setStaleAfterDaysStr("7");
        setAccountId("");
        setGoalId("");
        setNote("");
        setAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
        setAppearanceTouched(false);
      }
    }
    wasOpenRef.current = open;
  }, [open, mode, asset]);

  const editingAssetId = open && isEdit ? asset?.asset_id : undefined;
  useEffect(() => {
    if (!editingAssetId || appearanceTouched) return;
    let current = true;
    void getAppearance("asset", editingAssetId).then((loaded) => {
      if (current && loaded) setAppearance(appearanceToDraft(loaded));
    }).catch(() => {});
    return () => { current = false; };
  }, [editingAssetId, appearanceTouched]);

  const handleClassChange = (nextClass: string) => {
    setAssetClass(nextClass);
    resetIdempotency();
    if (!isEdit && !assetTypeTouched) {
      setAssetType(defaultAssetTypeForClass(nextClass));
    }
    if (!isEdit && !liquidityTouched) {
      setLiquidity(defaultLiquidityForClass(nextClass));
    }
  };

  const validate = (): {
    ok: boolean;
    marketValueMinor?: number | null;
    updateValue?: boolean;
    costMinor?: number | null;
    staleAfterDays?: number | null;
  } => {
    const errs: AssetFieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName || [...trimmedName].length > 120) {
      errs.name = "请输入 1 到 120 个字符的资产名称";
    }
    if (!liquidity.trim()) {
      errs.liquidity = "请填写或选择流动性说明（如 T+0、T+1）";
    }

    let resolvedMarketValueMinor: number | null = null;
    let resolvedUpdateValue = true;
    if (isEdit && asset && valuationState) {
      resolvedUpdateValue = valuationState.willUpdateValuation;
      if (!valuationState.canSubmit) {
        errs.marketValue = valuationState.inlineError ?? "请输入当前估值";
      } else {
        resolvedMarketValueMinor = valuationState.marketValueMinor;
      }
    } else {
      const mvRes = parseDisplayAmountToMinor(marketValueStr, currency, {
        allowZero: true,
        optional: false,
        fieldLabel: "当前估值",
      });
      if (!mvRes.ok || mvRes.minor == null) {
        errs.marketValue = mvRes.ok ? "请输入当前估值" : mvRes.error;
      } else {
        resolvedMarketValueMinor = mvRes.minor;
      }
    }

    const costRes = parseDisplayAmountToMinor(costStr, currency, {
      allowZero: true,
      optional: !needsCost,
      fieldLabel: "投入成本",
    });
    if (!costRes.ok) {
      errs.cost = costRes.error;
    }

    let staleDays: number | null = null;
    const staleTrimmed = staleAfterDaysStr.trim();
    if (staleTrimmed) {
      if (!/^\d+$/.test(staleTrimmed)) {
        errs.staleAfterDays = "过期天数必须为非负整数";
      } else {
        staleDays = Number(staleTrimmed);
        if (!Number.isSafeInteger(staleDays) || staleDays < 0 || staleDays > 3650) {
          errs.staleAfterDays = "过期天数应在 0 到 3650 之间";
        }
      }
    }

    setFieldErrors(errs);
    if (needsCost) {
      if (errs.name || errs.marketValue || errs.liquidity || errs.staleAfterDays) setAdvancedOverride(true);
    } else if (errs.cost || errs.staleAfterDays) {
      setAdvancedOverride(true);
    }
    if (Object.keys(errs).length > 0 || !costRes.ok) {
      setLiveStatus("表单有未通过校验的字段，请修正后重试");
      return { ok: false };
    }
    return {
      ok: true,
      marketValueMinor: resolvedMarketValueMinor,
      updateValue: resolvedUpdateValue,
      costMinor: costRes.minor,
      staleAfterDays: staleDays,
    };
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current || writeBlocked) return;
    setApiError(null);
    const v = validate();
    if (!v.ok) return;

    busyRef.current = true;
    setBusy(true);
    setLiveStatus(isEdit ? "正在保存资产修改…" : "正在创建资产…");
    try {
      if (isEdit && asset) {
        const clearFields: string[] = [];
        if (costStr.trim() === "" && (asset.cost_minor != null || asset.original_cost_minor != null)) {
          clearFields.push("cost_minor");
        }
        const updateValue = Boolean(v.updateValue);
        const req = buildAssetUpdateRequest({
          asset,
          idempotencyKey: idempotencyKeyRef.current,
          name,
          assetClass,
          assetType,
          liquidity,
          currency,
          valuationSource,
          note,
          updateValue,
          marketValueMinor: v.marketValueMinor ?? null,
          costMinor: v.costMinor,
          staleAfterDays: v.staleAfterDays,
          accountId,
          goalId,
          clearFields,
        });
        const res = await BalanceSheet.updateAsset(req);
        if (appearanceTouched) {
          await upsertAppearance({
            entity_type: "asset",
            entity_id: res.asset.asset_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        const msg = needsCost
          ? (updateValue ? `已保存「${res.asset.name}」的投入成本与当前估值` : `已录入「${res.asset.name}」的投入成本`)
          : `已更新资产「${res.asset.name}」`;
        setLiveStatus(msg);
        onSuccess(msg);
        onClose();
      } else {
        if (v.marketValueMinor == null) return;
        const req: AssetCreateRequest = {
          idempotency_key: idempotencyKeyRef.current,
          name: name.trim(),
          asset_class: assetClass,
          asset_type: assetType,
          liquidity: liquidity.trim(),
          currency,
          market_value_minor: v.marketValueMinor,
          valuation_source: valuationSource,
          valuation_at: asOfDate,
          note: note.trim(),
          ...(v.costMinor != null ? { cost_minor: v.costMinor } : {}),
          ...(v.staleAfterDays != null ? { stale_after_days: v.staleAfterDays } : {}),
          ...(accountId ? { account_id: accountId } : {}),
          ...(goalId ? { goal_id: goalId } : {}),
        };
        const res = await BalanceSheet.createAsset(req);
        if (appearanceTouched && (appearance.icon_mode !== "auto" || appearance.icon_value)) {
          await upsertAppearance({
            entity_type: "asset",
            entity_id: res.asset.asset_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        const msg = `已新建资产「${res.asset.name}」`;
        setLiveStatus(msg);
        onSuccess(msg);
        onClose();
      }
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setApiError(parsed);
      setLiveStatus(parsed.message);
      if (!parsed.retryable) resetIdempotency();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    if (!isEdit || !asset || busyRef.current || writeBlocked) return;
    busyRef.current = true;
    setBusy(true);
    setApiError(null);
    setLiveStatus("正在归档资产…");
    try {
      await BalanceSheet.archiveAsset(asset.asset_id);
      const msg = `已归档资产「${asset.name}」`;
      setLiveStatus(msg);
      onSuccess(msg);
      onClose();
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setApiError(parsed);
      setLiveStatus(parsed.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const nameId = `${idPrefix}-asset-name`;
  const classId = `${idPrefix}-asset-class`;
  const typeId = `${idPrefix}-asset-type`;
  const currencyId = `${idPrefix}-asset-currency`;
  const valueId = `${idPrefix}-asset-value`;
  const costId = `${idPrefix}-asset-cost`;
  const sourceId = `${idPrefix}-asset-source`;
  const staleId = `${idPrefix}-asset-stale`;
  const liquidityId = `${idPrefix}-asset-liquidity`;
  const accountFieldId = `${idPrefix}-asset-account`;
  const goalFieldId = `${idPrefix}-asset-goal`;
  const noteId = `${idPrefix}-asset-note`;

  const baseAssetFields = (
    <>
      {/* 资产名称 */}
      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className="text-xs font-medium text-foreground">
          资产名称 <span className="text-negative">*</span>
        </label>
        <Input
          ref={nameInputRef}
          id={nameId}
          type="text"
          value={name}
          disabled={busy || writeBlocked}
          placeholder={activePreset?.placeholder ?? "如 招行活期、沪深300 ETF、美元现金账户"}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? `${nameId}-err` : undefined}
          data-testid="asset-form-name"
          className="h-11 text-base sm:h-9 sm:text-xs"
          onChange={(e) => {
            setName(e.target.value);
            resetIdempotency();
          }}
        />
        {fieldErrors.name && (
          <p id={`${nameId}-err`} className="text-xs text-negative">
            {fieldErrors.name}
          </p>
        )}
      </div>

      {/* 类别 + 资产形态 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={classId} className="text-xs font-medium text-foreground">
            资产类别
          </label>
          <Select
            value={assetClass}
            onValueChange={handleClassChange}
            disabled={busy || writeBlocked}
          >
            <SelectTrigger
              id={classId}
              data-testid="asset-form-class"
              className="h-11 w-full text-base sm:h-9 sm:text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ASSET_CLASS_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                  {opt.label}
                  {opt.note ? ` · ${opt.note}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={typeId} className="text-xs font-medium text-foreground">
            资产类型
          </label>
          <Select
            value={assetType}
            onValueChange={(val) => {
              setAssetType(val);
              setAssetTypeTouched(true);
              resetIdempotency();
            }}
            disabled={busy || writeBlocked}
          >
            <SelectTrigger
              id={typeId}
              data-testid="asset-form-type"
              className="h-11 w-full text-base sm:h-9 sm:text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ASSET_TYPE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* 币种 + 当前估值 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
            原币种
          </label>
          <Select
            value={currency}
            onValueChange={(val) => {
              const nextCurrency = val.toUpperCase();
              setCurrency(nextCurrency);
              if (costSummaryOriginal) {
                if (nextCurrency !== costSummaryOriginal.currency && valuationInputMasked) {
                  setMarketValueStr("");
                  setRevealMaskedValuation(true);
                } else if (nextCurrency === costSummaryOriginal.currency && costSummaryOriginal.unavailable && marketValueStr.trim() === "") {
                  setFieldErrors((prev) => ({ ...prev, marketValue: undefined }));
                }
              }
              resetIdempotency();
            }}
            disabled={busy || writeBlocked}
          >
            <SelectTrigger
              id={currencyId}
              data-testid="asset-form-currency"
              className="h-11 w-full text-base sm:h-9 sm:text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_FX_CURRENCIES.map((c) => (
                <SelectItem key={c.code} value={c.code} className="text-xs">
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={valuationInputMasked ? undefined : valueId} className="text-xs font-medium text-foreground">
            当前估值（{currency}）{(!costSummaryOriginal?.unavailable || currencyChangedFromOriginal) && <span className="text-negative"> *</span>}
          </label>
          {valuationInputMasked ? (
            <div
              data-testid="asset-form-market-value-masked"
              className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-input bg-muted/35 px-2.5 sm:min-h-9"
            >
              <span className="num text-xs font-medium text-muted-foreground" aria-label="当前估值已隐藏">
                {PRIVACY_MASK_TEXT}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy || writeBlocked}
                data-testid="asset-form-reveal-valuation-btn"
                onClick={() => setRevealMaskedValuation(true)}
              >
                显示并编辑估值
              </Button>
            </div>
          ) : (
            <>
              <Input
                id={valueId}
                type="text"
                inputMode="decimal"
                value={marketValueStr}
                disabled={busy || writeBlocked}
                placeholder={
                  costSummaryOriginal?.unavailable && !currencyChangedFromOriginal
                    ? "暂未估值（留空保持未估值）"
                    : currency === "JPY" || currency === "KRW"
                      ? "如 50000"
                      : "如 12500.50"
                }
                aria-invalid={Boolean(fieldErrors.marketValue || valuationState?.inlineError)}
                aria-describedby={
                  fieldErrors.marketValue || valuationState?.inlineError
                    ? `${valueId}-err`
                    : magnitudeHint
                      ? `${valueId}-hint`
                      : undefined
                }
                data-testid="asset-form-market-value"
                className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                onChange={(e) => {
                  setMarketValueStr(e.target.value);
                  resetIdempotency();
                }}
              />
              {magnitudeHint && (
                <p id={`${valueId}-hint`} data-testid="asset-amount-magnitude-hint" className="num text-xs text-muted-foreground">
                  {magnitudeHint}
                </p>
              )}
              {(fieldErrors.marketValue || valuationState?.inlineError) && (
                <p id={`${valueId}-err`} data-testid="asset-form-market-value-error" className="text-xs text-negative">
                  {fieldErrors.marketValue ?? valuationState?.inlineError}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={liquidityId} className="text-xs font-medium text-foreground">
          流动性说明 <span className="text-negative">*</span>
        </label>
        <Input
          id={liquidityId}
          type="text"
          value={liquidity}
          disabled={busy || writeBlocked}
          placeholder="如 T+0、T+1、定期/锁定"
          aria-invalid={Boolean(fieldErrors.liquidity)}
          aria-describedby={fieldErrors.liquidity ? `${liquidityId}-err` : undefined}
          data-testid="asset-form-liquidity"
          className="h-11 text-base sm:h-9 sm:text-xs"
          onChange={(e) => {
            setLiquidity(e.target.value);
            setLiquidityTouched(true);
            resetIdempotency();
          }}
        />
        {fieldErrors.liquidity && (
          <p id={`${liquidityId}-err`} className="text-xs text-negative">
            {fieldErrors.liquidity}
          </p>
        )}
      </div>

      {/* 流动性快捷预设 */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="流动性快捷选择">
        {LIQUIDITY_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={busy || writeBlocked}
            onClick={() => {
              setLiquidity(preset);
              setLiquidityTouched(true);
              resetIdempotency();
            }}
            className={cn(
              "min-h-11 rounded-md border px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7",
              liquidity === preset
                ? "border-primary bg-primary/10 font-medium text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            {preset}
          </button>
        ))}
      </div>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy}
        data-testid="asset-form-dialog"
        onOpenAutoFocus={(event) => {
          const field = focusCost ? costInputRef.current : nameInputRef.current;
          if (!field || field.disabled) return;
          event.preventDefault();
          field.focus();
          // 手机的表单比可视区长，给软键盘留出下半屏。桌面保留可见的资产与估值信息。
          if (focusCost && window.matchMedia("(width < 40rem)").matches) {
            field.scrollIntoView({ block: "center" });
          }
        }}
        className="max-sm:max-h-[92svh]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Landmark className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {needsCost ? `录入成本 · ${asset.name}` : isEdit ? `编辑资产 · ${asset?.name ?? ""}` : "新建资产"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {needsCost ? "按持仓原币填写投入成本，保存后更新投资汇总。" : isEdit
              ? "修改资产分类、币种、最新估值与新鲜度阈值；所有变更均记入审计轨迹。"
              : "录入一项资产及其初始估值，多币种资产将按最新汇率快照自动折算为人民币净值。"}
          </DialogDescription>
        </DialogHeader>

        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {liveStatus}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
          <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto pr-1 max-sm:max-h-none max-sm:overflow-visible max-sm:pr-0">
            {writeNotice && (
              <div
                role="status"
                data-testid="asset-form-mode-notice"
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
                  writeNotice.readOnly
                    ? "border-warning/50 bg-warning-bg text-warning"
                    : "border-border bg-muted/40 text-muted-foreground",
                )}
              >
                {writeNotice.readOnly ? (
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                )}
                <span>{writeNotice.message}</span>
              </div>
            )}

            {isEdit && !needsCost && !writeNotice?.readOnly && <AuditEditNotice entityLabel="资产" />}
            <DomainApiErrorAlert error={apiError} />

            {needsCost && asset && valuationState && (
              <>
                <div
                  data-testid="asset-cost-summary"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-hairline bg-muted/35 px-3 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-medium text-foreground">{asset.name}</span>
                    <span
                      className={cn(valuationPaused ? "text-negative" : "text-muted-foreground")}
                      data-testid="asset-cost-valuation-hint"
                    >
                      原币 {currency} · {valuationState.hint}
                    </span>
                  </div>
                  <div className="num text-right">
                    <span className="block text-2xs text-muted-foreground">当前市值</span>
                    <span
                      className={cn("font-semibold", valuationPaused ? "text-negative" : "text-foreground")}
                      data-testid="asset-cost-summary-value"
                    >
                      {valuationState.summaryValue}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={costId} className="text-xs font-medium text-foreground">
                    投入成本（{currency}）<span className="text-negative" aria-hidden="true"> *</span>
                  </label>
                  <Input
                    ref={costInputRef}
                    id={costId}
                    aria-required={true}
                    type="text"
                    inputMode="decimal"
                    value={costStr}
                    disabled={busy || writeBlocked}
                    placeholder="请输入投入成本"
                    aria-invalid={Boolean(fieldErrors.cost)}
                    aria-describedby={fieldErrors.cost ? `${costId}-err` : costMagnitudeHint ? `${costId}-hint` : undefined}
                    data-testid="asset-form-cost"
                    className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                    onChange={(e) => {
                      setCostStr(e.target.value);
                      resetIdempotency();
                    }}
                  />
                  {costMagnitudeHint && (
                    <p id={`${costId}-hint`} className="num text-xs text-muted-foreground">
                      {costMagnitudeHint}
                    </p>
                  )}
                  {fieldErrors.cost && (
                    <p id={`${costId}-err`} className="text-xs text-negative">
                      {fieldErrors.cost}
                    </p>
                  )}
                </div>
              </>
            )}

            {!isEdit && (
              <div role="group" aria-label="常用资产预设" className="flex flex-wrap gap-1.5">
                {ASSET_QUICK_PRESETS.map((option) => (
                  <Button
                    key={option.id}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="min-h-7 rounded-full aria-pressed:border-primary aria-pressed:text-primary"
                    data-testid={`asset-preset-${option.id}`}
                    aria-pressed={activePreset === option}
                    disabled={busy || writeBlocked}
                    onClick={() => {
                      setPreset(option);
                      setAssetClass(option.asset_class);
                      setAssetType(option.asset_type);
                      setAssetTypeTouched(false);
                      setLiquidity(option.liquidity);
                      setLiquidityTouched(false);
                      setStaleAfterDaysStr(option.stale_after_days);
                      resetIdempotency();
                    }}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            )}

            {!needsCost && baseAssetFields}

            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-auto min-h-8 w-full justify-start whitespace-normal py-1.5 text-left text-xs"
              aria-expanded={advancedOpen}
              aria-controls={`${idPrefix}-advanced`}
              data-testid="asset-form-advanced-toggle"
              onClick={() => setAdvancedOverride(!advancedOpen)}
            >
              <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0", advancedOpen && "rotate-180")} />
              {needsCost
                ? "编辑资产基础信息与更多选项"
                : "更多选项（投入成本 / 估值提醒 / 关联账户 / 目标划拨 / 图标 / 备注）"}
            </Button>
            {advancedOpen && (
              <div id={`${idPrefix}-advanced`} className="flex min-w-0 flex-col gap-3">
                {needsCost && baseAssetFields}
                {/* 成本 + 过期阈值 */}
                <div className={cn("grid grid-cols-1 gap-3", !needsCost && "sm:grid-cols-2")}>
                  {!needsCost && (
                    <div className="flex flex-col gap-1">
                      <label htmlFor={costId} className="text-xs font-medium text-foreground">
                        投入成本（可选 · {currency}）
                      </label>
                      <Input
                        ref={costInputRef}
                        id={costId}
                        type="text"
                        inputMode="decimal"
                        value={costStr}
                        disabled={busy || writeBlocked}
                        placeholder="留空表示不记录成本"
                        aria-invalid={Boolean(fieldErrors.cost)}
                        aria-describedby={fieldErrors.cost ? `${costId}-err` : undefined}
                        data-testid="asset-form-cost"
                        className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                        onChange={(e) => {
                          setCostStr(e.target.value);
                          resetIdempotency();
                        }}
                      />
                      {fieldErrors.cost && (
                        <p id={`${costId}-err`} className="text-xs text-negative">
                          {fieldErrors.cost}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col gap-1">
                    <label htmlFor={staleId} className="text-xs font-medium text-foreground">
                      估值过期提醒天数（可选）
                    </label>
                    <Input
                      id={staleId}
                      type="number"
                      min={0}
                      max={3650}
                      step={1}
                      value={staleAfterDaysStr}
                      disabled={busy || writeBlocked}
                      placeholder="如 7 或 30"
                      aria-invalid={Boolean(fieldErrors.staleAfterDays)}
                      aria-describedby={fieldErrors.staleAfterDays ? `${staleId}-err` : undefined}
                      data-testid="asset-form-stale-days"
                      className="num h-11 text-left text-base sm:h-9 sm:text-xs"
                      onChange={(e) => {
                        setStaleAfterDaysStr(e.target.value);
                        resetIdempotency();
                      }}
                    />
                    {fieldErrors.staleAfterDays && (
                      <p id={`${staleId}-err`} className="text-xs text-negative">
                        {fieldErrors.staleAfterDays}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={sourceId} className="text-xs font-medium text-foreground">
                    估值来源
                  </label>
                  <Select
                    value={valuationSource}
                    onValueChange={(val) => {
                      setValuationSource(val);
                      resetIdempotency();
                    }}
                    disabled={busy || writeBlocked}
                  >
                    <SelectTrigger
                      id={sourceId}
                      data-testid="asset-form-source"
                      className="h-11 w-full text-base sm:h-9 sm:text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VALUATION_SOURCE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* 关联账户 + 关联目标 */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor={accountFieldId} className="text-xs font-medium text-foreground">
                      关联账户（可选）
                    </label>
                    <AccountSelect
                      id={accountFieldId}
                      value={accountId}
                      onValueChange={(next) => {
                        setAccountId(next);
                        resetIdempotency();
                      }}
                      noneValue=""
                      noneLabel="默认资产账户"
                      disabled={busy || writeBlocked}
                      data-testid="asset-form-account"
                      className="h-11 text-base sm:h-9 sm:text-xs"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={goalFieldId} className="text-xs font-medium text-foreground">
                      划拨目标（可选）
                    </label>
                    <Select
                      value={goalId || "__none__"}
                      onValueChange={(val) => {
                        setGoalId(val === "__none__" ? "" : val);
                        resetIdempotency();
                      }}
                      disabled={busy || writeBlocked}
                    >
                      <SelectTrigger
                        id={goalFieldId}
                        data-testid="asset-form-goal"
                        className="h-11 w-full text-base sm:h-9 sm:text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs">
                          未划拨（自由流动）
                        </SelectItem>
                        {goalsList.map((g) => (
                          <SelectItem key={g.goal_id} value={g.goal_id} className="text-xs">
                            {g.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* 自定义资产图标 */}
                <EntityIconPicker
                  entityType="asset"
                  entityId={asset?.asset_id}
                  value={appearance}
                  previewName={name}
                  fallbackIcon={Landmark}
                  preferredCategory="finance"
                  collapsible
                  disabled={busy || writeBlocked}
                  onChange={(next) => {
                    setAppearance(next);
                    setAppearanceTouched(true);
                  }}
                />

                {/* 备注 */}
                <div className="flex flex-col gap-1">
                  <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                    备注说明（可选）
                  </label>
                  <textarea
                    id={noteId}
                    rows={2}
                    value={note}
                    disabled={busy || writeBlocked}
                    placeholder="补充托管机构、赎回规则或估值依据…"
                    data-testid="asset-form-note"
                    className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:text-xs"
                    onChange={(e) => {
                      setNote(e.target.value);
                      resetIdempotency();
                    }}
                  />
                </div>
              </div>
            )}

            {/* 编辑模式软归档区（补成本模式不干扰） */}
            {isEdit && !needsCost && asset && (
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                {!confirmArchive ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">归档该资产</p>
                      <p className="text-xs text-muted-foreground">
                        软归档后从资产清单隐藏，保留历史估值记录与审计链。
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || writeBlocked}
                      onClick={() => setConfirmArchive(true)}
                      data-testid="asset-form-archive-btn"
                      className="min-h-11 text-negative hover:bg-negative-bg hover:text-negative sm:min-h-8"
                    >
                      <Archive className="size-3.5" aria-hidden="true" />
                      归档资产
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <p className="text-xs font-medium text-negative">
                      确认归档「{asset.name}」？归档操作会记录审计日志，且资产不再计入当前净值。
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setConfirmArchive(false)}
                        className="min-h-11 sm:min-h-8"
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={busy || writeBlocked}
                        onClick={() => void handleArchive()}
                        data-testid="asset-form-archive-confirm"
                        className="min-h-11 sm:min-h-8"
                      >
                        {busy ? "归档中…" : "确认归档"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 pt-2 sm:justify-between">
            <Button
              type="button"
              size="default"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
              className="min-h-11 sm:min-h-9"
            >
              取消
            </Button>
            <Button
              size="default"
              type="submit"
              disabled={busy || writeBlocked || valuationPaused}
              data-testid="asset-form-submit"
              className="min-h-11 sm:min-h-9"
            >
              {busy ? "保存中…" : needsCost ? (valuationState?.submitLabel ?? "保存成本") : isEdit ? "保存修改" : "确认新建资产"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
