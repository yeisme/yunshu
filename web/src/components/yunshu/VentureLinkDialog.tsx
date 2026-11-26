import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, Clock, FlaskConical, Search, Trash2 } from "lucide-react";
import {
  BalanceSheet,
  Ledger,
  type AssetValuation,
  type EntryRow,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { DEMO_PROFILES, deriveSubscriptions } from "@/lib/derive/subscriptions";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  allocatedMinor,
  formatShareBp,
  shareDisclosureText,
  SUBJECT_KIND_LABEL,
  subscriptionSlug,
  validateCrossVentureShare,
  type VentureCostBucket,
  type VentureLink,
  type VentureLinkRole,
  type VentureSubjectKind,
} from "@/lib/ventures";
import {
  formatYuanTyping,
  generateDomainIdempotencyKey,
  parseDomainApiError,
  parseYuanToMinor,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import {
  linkVentureSubject,
  resolveVentureRevision,
  unlinkVentureSubject,
} from "@/components/yunshu/venture/venture-service";

/** 手机（< md）滑杆：根容器 40px 高（整条都能按住拖），拇指 24px；桌面沿用 16px 拇指 */
const SLIDER_TOUCH = "max-md:h-10 max-md:[&_[data-slot=slider-thumb]]:size-6";

const QUICK_SHARES = [0, 2000, 4000, 5000, 6000, 8000, 10000];

export interface CrossVentureLinkRef {
  link_id?: string;
  venture_id: string;
  subject_kind: string;
  subject_id: string;
  share_bp: number;
}

interface CandidateSubject {
  subject_id: string;
  label: string;
  subtitle: string;
  amount_minor: number | null;
  category_id: string | null;
  business_date: string;
  suggested_role: VentureLinkRole;
}

export interface VentureLinkDialogProps {
  open: boolean;
  onClose: () => void;
  ventureId: string;
  ventureName: string;
  ventureRevision?: number;
  asOfYmd: string;
  isRealMode: boolean;
  /** 全部事业的关联清单（用于前端跨事业 Σ share_bp <= 100% 硬校验） */
  allVentureLinks: CrossVentureLinkRef[];
  onSuccess: () => void | Promise<void>;
  onAnnounce: (msg: string) => void;
  onRefreshRequested?: () => void;
}

/**
 * 挂账到事业对话框：
 * - real 模式：从 Ledger / Subscriptions / BalanceSheet 检索真实对象，前端先做跨事业 share_bp 校验，
 *   提交调用 Ventures.linkVentureSubject（带 idempotency_key 与 expected_revision，写审计链）。
 * - demo 模式：保持本地会话态，支持检索或自定义录入，并明确标注「演示数据」。
 */
export function VentureLinkDialog({
  open,
  onClose,
  ventureId,
  ventureName,
  ventureRevision,
  asOfYmd,
  isRealMode,
  allVentureLinks,
  onSuccess,
  onAnnounce,
  onRefreshRequested,
}: VentureLinkDialogProps) {
  const asOfMonth = asOfYmd.slice(0, 7);
  const kindId = useId();
  const roleId = useId();
  const searchId = useId();
  const customIdInputId = useId();
  const customLabelId = useId();
  const customAmountId = useId();
  const shareInputId = useId();
  const noteId = useId();
  const revSrcId = useId();
  const bucketId = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);

  const [subjectKind, setSubjectKind] = useState<VentureSubjectKind>("entry");
  const [role, setRole] = useState<VentureLinkRole>("cost");
  const [costBucket, setCostBucket] = useState<VentureCostBucket>("one_time");
  const [revenueSource, setRevenueSource] = useState("创作激励");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>("");
  const [manualSubjectId, setManualSubjectId] = useState("");
  const [customLabel, setCustomLabel] = useState("");
  const [customAmountYuan, setCustomAmountYuan] = useState("");
  const [sharePct, setSharePct] = useState<number>(60);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [entries, setEntries] = useState<EntryRow[]>([]);
  const [assets, setAssets] = useState<AssetValuation[]>([]);

  useEffect(() => {
    if (open) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link");
      setError(null);
      setApiError(null);
      busyRef.current = false;
    }
  }, [open, ventureId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingCandidates(true);
    Promise.allSettled([
      Ledger.entries("2000-01-01", asOfYmd, "all", 150),
      BalanceSheet.snapshot(),
    ]).then(([entriesRes, balRes]) => {
      if (cancelled) return;
      if (entriesRes.status === "fulfilled") {
        setEntries(entriesRes.value?.rows ?? []);
      } else {
        setEntries([]);
      }
      if (balRes.status === "fulfilled") {
        setAssets(balRes.value?.assets ?? []);
      } else {
        setAssets([]);
      }
      setLoadingCandidates(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, asOfYmd]);

  const candidates = useMemo<CandidateSubject[]>(() => {
    if (subjectKind === "entry") {
      return entries.map((row) => ({
        subject_id: row.entry_id,
        label: row.merchant_name ?? row.entry_id,
        subtitle: `${row.business_date} · ${money(row.amount_minor, row.currency)} · ${row.direction === "income" ? "收入" : "支出"}`,
        amount_minor: row.amount_minor,
        category_id: row.category_id,
        business_date: row.business_date,
        suggested_role: row.direction === "income" ? "revenue" : "cost",
      }));
    }
    if (subjectKind === "subscription") {
      const derived = deriveSubscriptions(entries, {
        asOf: asOfYmd,
        earliest: null,
        profiles: !isRealMode ? DEMO_PROFILES : [],
      });
      return derived.subs.map((sub) => ({
        subject_id: isRealMode ? sub.subscription_id : subscriptionSlug(sub.merchant_name),
        label: sub.merchant_name,
        subtitle: `${sub.monthly_minor != null ? `${money(sub.monthly_minor)}/月` : "变额订阅"} · ${sub.subscription_id}`,
        amount_minor: sub.monthly_minor ?? sub.price_minor ?? 0,
        category_id: sub.category_id,
        business_date: sub.started_on ?? asOfYmd,
        suggested_role: "cost",
      }));
    }
    return assets.map((asset) => ({
      subject_id: asset.asset_id,
      label: asset.name,
      subtitle: `${asset.asset_class} · 估值 ${money(asset.market_value_minor)} · ${asset.asset_id}`,
      amount_minor: asset.market_value_minor,
      category_id: "cat_shopping",
      business_date: (asset.valuation_at ?? asOfYmd).slice(0, 10),
      suggested_role: "cost",
    }));
  }, [subjectKind, entries, assets, asOfYmd, isRealMode]);

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return candidates.slice(0, 24);
    return candidates
      .filter(
        (c) =>
          c.label.toLowerCase().includes(q) ||
          c.subject_id.toLowerCase().includes(q) ||
          c.subtitle.toLowerCase().includes(q),
      )
      .slice(0, 24);
  }, [candidates, searchQuery]);

  const selectedCandidate = useMemo(
    () => candidates.find((c) => c.subject_id === selectedSubjectId) ?? null,
    [candidates, selectedSubjectId],
  );

  // 解析当前要挂载的 subject_id（用于实时跨事业分摊校验）
  const effectiveSubjectId = useMemo(() => {
    if (selectedCandidate) return selectedCandidate.subject_id;
    if (manualSubjectId.trim()) return manualSubjectId.trim();
    if (!isRealMode && customLabel.trim()) {
      return subjectKind === "subscription" ? customLabel.trim() : `manual_${customLabel.trim()}`;
    }
    return "";
  }, [selectedCandidate, manualSubjectId, isRealMode, customLabel, subjectKind]);

  const shareBp = Math.round(sharePct * 100);

  const shareCheck = useMemo(() => {
    if (!effectiveSubjectId) {
      return {
        ok: shareBp >= 0 && shareBp <= 10000,
        usedElsewhereBp: 0,
        remainingBp: 10000,
        error: shareBp < 0 || shareBp > 10000 ? "分摊比例必须在 0% 到 100% 之间" : undefined,
      };
    }
    return validateCrossVentureShare(allVentureLinks, {
      venture_id: ventureId,
      subject_kind: subjectKind,
      subject_id: effectiveSubjectId,
      share_bp: shareBp,
      upsertSameVenture: isRealMode,
    });
  }, [allVentureLinks, ventureId, subjectKind, effectiveSubjectId, shareBp, isRealMode]);

  const previewAmountMinor = useMemo(() => {
    if (selectedCandidate?.amount_minor != null) return selectedCandidate.amount_minor;
    const parsed = parseYuanToMinor(customAmountYuan);
    return parsed.ok ? parsed.minor : 0;
  }, [selectedCandidate, customAmountYuan]);

  const previewAlloc = allocatedMinor(previewAmountMinor, Math.min(10000, Math.max(0, shareBp)));

  const resetForm = () => {
    setSearchQuery("");
    setSelectedSubjectId("");
    setManualSubjectId("");
    setCustomLabel("");
    setCustomAmountYuan("");
    setSharePct(60);
    setNote("");
    setError(null);
    setApiError(null);
  };

  const handleClose = () => {
    if (submitting) return;
    setError(null);
    setApiError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current || submitting) return;
    setError(null);
    setApiError(null);

    if (!shareCheck.ok) {
      const msg = shareCheck.error ?? "跨事业分摊总和不能超过 100%";
      setError(msg);
      onAnnounce(msg);
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link");
    }

    if (isRealMode) {
      const subjectId = selectedCandidate?.subject_id ?? manualSubjectId.trim();
      if (!subjectId) {
        setError(`请选择或输入一个${SUBJECT_KIND_LABEL[subjectKind]}对象 ID`);
        return;
      }
      setSubmitting(true);
      busyRef.current = true;
      try {
        const expectedRevision = await resolveVentureRevision(ventureId, ventureRevision);
        const trimmedNote = note.trim();
        const res = await linkVentureSubject(
          ventureId,
          {
            idempotency_key: idempotencyKeyRef.current,
            expected_revision: expectedRevision,
            subject_kind: subjectKind,
            subject_id: subjectId,
            role,
            share_bp: shareBp,
            attribution: shareBp === 10000 ? "direct" : "allocated",
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          { isReal: true },
        );
        onAnnounce(
          `已将「${selectedCandidate?.label ?? subjectId}」挂入「${ventureName}」（按 ${formatShareBp(shareBp)} 计入 · 审计 ${res.audit_id}）`,
        );
        resetForm();
        onClose();
        await onSuccess();
      } catch (err) {
        const parsed = parseDomainApiError(err);
        setApiError(parsed);
        onAnnounce(parsed.message);
      } finally {
        busyRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    // demo 模式：保持本地会话态，同时支持选候选对象或手工录入（纯 BigInt 金额解析）
    const label = selectedCandidate?.label ?? customLabel.trim();
    if (!label) {
      setError("请选择一个对象，或填写商户 / 事项名称");
      return;
    }
    let amountMinor: number;
    if (selectedCandidate?.amount_minor != null && selectedCandidate.amount_minor > 0) {
      amountMinor = selectedCandidate.amount_minor;
    } else {
      const parsedAmt = parseYuanToMinor(customAmountYuan);
      if (!parsedAmt.ok) {
        setError(parsedAmt.error);
        return;
      }
      amountMinor = parsedAmt.minor;
    }
    const subjectId =
      selectedCandidate?.subject_id ??
      (subjectKind === "subscription" ? label : `manual_${Date.now()}`);

    setSubmitting(true);
    busyRef.current = true;
    try {
      const expectedRevision = await resolveVentureRevision(ventureId, ventureRevision);
      const trimmedNote = note.trim();
      const res = await linkVentureSubject(
        ventureId,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: expectedRevision,
          subject_kind: subjectKind,
          subject_id: subjectId,
          role,
          share_bp: shareBp,
          attribution: shareBp === 10000 ? "direct" : "allocated",
          ...(trimmedNote ? { note: trimmedNote } : {}),
        },
        {
          isReal: false,
          demoPayload: {
            subject_label: label,
            category_id:
              selectedCandidate?.category_id ??
              (subjectKind === "subscription" ? "cat_subscription" : "cat_other"),
            cost_bucket:
              role === "revenue"
                ? null
                : subjectKind === "subscription"
                  ? "subscription"
                  : subjectKind === "asset"
                    ? "amortization"
                    : costBucket,
            revenue_source: role === "revenue" ? revenueSource : null,
            amount_minor: amountMinor,
            business_date: selectedCandidate?.business_date ?? `${asOfMonth}-24`,
            recurring_months: subjectKind === "subscription" ? [asOfMonth] : undefined,
          },
        },
      );
      onAnnounce(`已将「${label}」按 ${formatShareBp(shareBp)} 挂入「${ventureName}」（审计 ${res.audit_id}）`);
      resetForm();
      onClose();
      await onSuccess();
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setApiError(parsed);
      onAnnounce(parsed.message);
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent size="lg" preventOutsideClose={submitting} className="flex max-h-[88vh] flex-col gap-3 overflow-hidden max-sm:p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]" data-testid="venture-link-dialog">
        <DialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>挂一笔账到「{ventureName}」</DialogTitle>
            {!isRealMode && (
              <Badge
                variant="outline"
                className="h-5 gap-1 rounded-full border-warning/30 bg-[var(--state-warning-bg)] px-1.5 text-[11px] font-normal text-warning"
              >
                <FlaskConical className="size-3" aria-hidden />
                演示数据
              </Badge>
            )}
          </div>
          <DialogDescription>
            {isRealMode
              ? "选择本地账本中的账目、订阅或资产，并显式指定分摊比例（share_bp）。写入 SQLite 前会自动校验跨事业分摊总和 ≤ 100%。"
              : "演示数据模式（仅保存在当前浏览器会话）。必须显式指定分摊比例（share_bp），不会静默按 100% 计入。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
          {/* 1. subject_kind & role */}
          <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
            <div className="flex flex-col gap-1">
              <label htmlFor={kindId} className="text-xs text-muted-foreground">
                关联对象类型（subject_kind）
              </label>
              <Select
                value={subjectKind}
                onValueChange={(v) => {
                  setSubjectKind(v as VentureSubjectKind);
                  setSelectedSubjectId("");
                  setManualSubjectId("");
                  setError(null);
                }}
              >
                <SelectTrigger id={kindId} className="w-full max-sm:data-[size=sm]:h-10" size="sm" aria-label="关联对象类型">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="entry">账目流水（entry）</SelectItem>
                  <SelectItem value="subscription">订阅服务（subscription）</SelectItem>
                  <SelectItem value="asset">设备/资产（asset）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={roleId} className="text-xs text-muted-foreground">
                收支角色（role）
              </label>
              <Select value={role} onValueChange={(v) => setRole(v as VentureLinkRole)}>
                <SelectTrigger id={roleId} className="w-full max-sm:data-[size=sm]:h-10" size="sm" aria-label="收支角色">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cost">成本（cost）</SelectItem>
                  <SelectItem value="revenue">收入（revenue）</SelectItem>
                  <SelectItem value="both">收支共用（both）</SelectItem>
                  <SelectItem value="shared">分摊费用（shared）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 2. 搜索与选择具体对象 */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={searchId} className="text-xs text-muted-foreground">
              搜索并选择{SUBJECT_KIND_LABEL[subjectKind]}
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                id={searchId}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`按名称或编号筛选${SUBJECT_KIND_LABEL[subjectKind]}…`}
                className="h-8 pl-8 text-sm max-sm:h-10"
                aria-label="搜索账目、订阅或资产"
              />
            </div>

            <div
              className="max-h-28 overflow-y-auto rounded-lg border bg-muted/15 p-1 max-sm:max-h-52"
              role="listbox"
              aria-label={`可选${SUBJECT_KIND_LABEL[subjectKind]}列表`}
            >
              {loadingCandidates ? (
                <div className="flex flex-col gap-2 p-2" aria-busy="true">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : filteredCandidates.length === 0 ? (
                <p className="px-2.5 py-3 text-xs text-muted-foreground">
                  {isRealMode
                    ? `未匹配到${SUBJECT_KIND_LABEL[subjectKind]}，可在下方直接填写对象编号（subject_id）。`
                    : `未匹配到候选${SUBJECT_KIND_LABEL[subjectKind]}，可在下方手工填写演示条目。`}
                </p>
              ) : (
                filteredCandidates.map((cand) => {
                  const selected = cand.subject_id === selectedSubjectId;
                  const usedBp = validateCrossVentureShare(allVentureLinks, {
                    venture_id: ventureId,
                    subject_kind: subjectKind,
                    subject_id: cand.subject_id,
                    share_bp: 0,
                    upsertSameVenture: isRealMode,
                  }).usedElsewhereBp;
                  return (
                    <button
                      key={cand.subject_id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-testid={`candidate-${cand.subject_id}`}
                      onClick={() => {
                        setSelectedSubjectId(selected ? "" : cand.subject_id);
                        if (!selected) {
                          setRole(cand.suggested_role);
                          setError(null);
                        }
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-sm:min-h-11 max-sm:py-2",
                        selected
                          ? "bg-primary/10 font-medium text-foreground ring-1 ring-primary/40"
                          : "hover:bg-muted/70 text-foreground",
                      )}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{cand.label}</span>
                        <span className="num truncate text-[11px] text-muted-foreground">{cand.subtitle}</span>
                      </span>
                      {usedBp > 0 && (
                        <Badge variant="outline" className="num shrink-0 text-[11px] text-warning">
                          他事业已占 {formatShareBp(usedBp)}
                        </Badge>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {selectedCandidate && (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs">
                <span className="truncate">
                  已选：<strong className="font-medium text-foreground">{selectedCandidate.label}</strong>
                  <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                    ({selectedCandidate.subject_id})
                  </span>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="max-sm:h-9"
                  onClick={() => setSelectedSubjectId("")}
                >
                  清除
                </Button>
              </div>
            )}

            {/* 未点选列表项时：real 支持直接输 subject_id；demo 支持自定义名称与金额 */}
            {!selectedCandidate && isRealMode && (
              <div className="flex flex-col gap-1">
                <label htmlFor={customIdInputId} className="text-xs text-muted-foreground">
                  或直接输入对象编号（subject_id）
                </label>
                <Input
                  id={customIdInputId}
                  value={manualSubjectId}
                  onChange={(e) => setManualSubjectId(e.target.value)}
                  placeholder="例如：ent_xxx / sub_xxx / ast_xxx"
                  className="h-8 font-mono text-xs max-sm:h-10"
                />
              </div>
            )}

            {!selectedCandidate && !isRealMode && (
              <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                <div className="flex flex-col gap-1">
                  <label htmlFor={customLabelId} className="text-xs text-muted-foreground">
                    自定义名称（未从列表选时）
                  </label>
                  <Input
                    id={customLabelId}
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                    placeholder={role === "revenue" ? "例如：B站充电打赏" : "例如：剪映专业版会员"}
                    className="h-8 text-sm max-sm:h-10"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={customAmountId} className="text-xs text-muted-foreground">
                    原始金额（元）
                  </label>
                  <Input
                    id={customAmountId}
                    type="text"
                    inputMode="decimal"
                    value={customAmountYuan}
                    onChange={(e) => setCustomAmountYuan(formatYuanTyping(e.target.value))}
                    placeholder="例如：48.00"
                    className="num h-8 text-sm max-sm:h-10"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 3. share_bp 滑杆（0–100%，步进 5%，实时显示「按 X% 计入」） */}
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={shareInputId} className="text-xs font-medium text-foreground">
                分摊比例（share_bp · 0%–100%，步进 5%）
              </label>
              <div className="flex items-center gap-1">
                <Input
                  id={shareInputId}
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={sharePct}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setSharePct(Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0);
                  }}
                  className="num h-7 w-16 px-2 text-right text-xs max-sm:h-10 max-sm:w-20"
                  aria-label="分摊比例数值"
                  data-testid="share-bp-number-input"
                />
                <span className="text-xs text-muted-foreground">%</span>
              </div>
            </div>

            <Slider
              value={[sharePct]}
              min={0}
              max={100}
              step={5}
              onValueChange={([v]) => setSharePct(v ?? 0)}
              aria-label="分摊比例滑杆"
              data-testid="share-bp-slider"
              className={SLIDER_TOUCH}
            />

            <div className="flex flex-wrap items-center gap-1 max-sm:gap-1.5">
              {QUICK_SHARES.map((bp) => {
                const pct = bp / 100;
                return (
                  <Button
                    key={bp}
                    type="button"
                    size="xs"
                    className="max-sm:h-9 max-sm:min-w-14"
                    variant={sharePct === pct ? "secondary" : "outline"}
                    onClick={() => setSharePct(pct)}
                    data-testid={`share-quick-${pct}`}
                  >
                    {pct}%
                  </Button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
              <span className="font-medium text-foreground" data-testid="share-disclosure-live">
                {shareDisclosureText(shareBp, role)}
              </span>
              {previewAmountMinor > 0 && (
                <span className="num text-muted-foreground">
                  折算 {money(previewAlloc)}（原额 {money(previewAmountMinor)}）
                </span>
              )}
            </div>

            {shareCheck.usedElsewhereBp > 0 && (
              <p className="num text-[11px] text-muted-foreground">
                跨事业分摊占用：其他事业已占 {formatShareBp(shareCheck.usedElsewhereBp)}，当前剩余可分配上限{" "}
                <strong className="font-medium text-foreground">{formatShareBp(shareCheck.remainingBp)}</strong>
              </p>
            )}
          </div>

          {/* Demo 模式下可选的成本桶 / 收入来源标签 */}
          {!isRealMode && role !== "revenue" && subjectKind === "entry" && (
            <div className="flex flex-col gap-1">
              <label htmlFor={bucketId} className="text-xs text-muted-foreground">
                成本归类
              </label>
              <Select value={costBucket} onValueChange={(v) => setCostBucket(v as VentureCostBucket)}>
                <SelectTrigger id={bucketId} className="w-full max-sm:data-[size=sm]:h-10" size="sm" aria-label="成本归类">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="one_time">一次性支出</SelectItem>
                  <SelectItem value="subscription">订阅</SelectItem>
                  <SelectItem value="amortization">设备摊销</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {!isRealMode && role === "revenue" && (
            <div className="flex flex-col gap-1">
              <label htmlFor={revSrcId} className="text-xs text-muted-foreground">
                收入来源标签
              </label>
              <Input
                id={revSrcId}
                value={revenueSource}
                onChange={(e) => setRevenueSource(e.target.value)}
                placeholder="创作激励 / 充电 / 商单"
                className="h-8 text-sm max-sm:h-10"
              />
            </div>
          )}

          {/* 4. 备注 */}
          <div className="flex flex-col gap-1">
            <label htmlFor={noteId} className="text-xs text-muted-foreground">
              备注（可选）
            </label>
            <Input
              id={noteId}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：60% 用于高清投稿与剪辑，40% 个人使用"
              className="h-8 text-sm max-sm:h-10"
            />
          </div>

          {/* 跨事业分摊超限或提交错误 */}
          {(!shareCheck.ok || error) && (
            <div
              className="flex items-start gap-2 rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              role="alert"
              data-testid="venture-link-error"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{!shareCheck.ok ? shareCheck.error : error}</span>
            </div>
          )}

          <DomainApiErrorAlert
            error={apiError}
            testId="venture-link-api-error"
            onRefresh={
              onRefreshRequested
                ? () => {
                    onRefreshRequested();
                    onClose();
                  }
                : undefined
            }
          />
          </div>

          <DialogFooter className="shrink-0 border-t pt-2.5">
            <Button type="button" size="sm" variant="outline" className="max-sm:h-11" onClick={handleClose} disabled={submitting}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={submitting || !shareCheck.ok}
              aria-busy={submitting}
              data-testid="venture-link-submit-btn"
            >
              {submitting && <Clock className="size-3.5" aria-hidden="true" />}
              {submitting ? "正在提交…" : isRealMode ? "确认挂载到账本" : "确认挂载（演示）"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface UnlinkConfirmDialogProps {
  link: VentureLink | null;
  ventureName: string;
  ventureRevision?: number;
  isRealMode: boolean;
  onClose: () => void;
  onConfirmed: () => void | Promise<void>;
  onAnnounce: (msg: string) => void;
  onRefreshRequested?: () => void;
}

/** 取消挂载二次确认对话框（破坏性操作必须显式确认，Esc 可取消并回收焦点，明示「状态变更，记录保留」） */
export function UnlinkConfirmDialog({
  link,
  ventureName,
  ventureRevision,
  isRealMode,
  onClose,
  onConfirmed,
  onAnnounce,
  onRefreshRequested,
}: UnlinkConfirmDialogProps) {
  const reasonId = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);
  const [reason, setReason] = useState("");
  const [removing, setRemoving] = useState(false);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);

  useEffect(() => {
    if (link) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "unlink");
      setReason("");
      setApiError(null);
      setRemoving(false);
      busyRef.current = false;
    }
  }, [link]);

  const handleConfirm = async () => {
    if (!link || busyRef.current || removing) return;
    setRemoving(true);
    busyRef.current = true;
    setApiError(null);
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "unlink");
    }
    try {
      const expectedRevision = await resolveVentureRevision(link.venture_id, ventureRevision);
      const res = await unlinkVentureSubject(
        link.venture_id,
        link.subject_kind,
        link.subject_id,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: expectedRevision,
          reason: reason.trim() || "手动确认取消挂载",
        },
        { isReal: isRealMode, demoLinkId: link.link_id },
      );
      onAnnounce(`已从「${ventureName}」取消挂载「${link.subject_label}」（状态变更，记录保留 · 审计 ${res.audit_id}）`);
      onClose();
      await onConfirmed();
    } catch (e) {
      const parsed = parseDomainApiError(e);
      setApiError(parsed);
      onAnnounce(parsed.message);
    } finally {
      busyRef.current = false;
      setRemoving(false);
    }
  };

  return (
    <Dialog open={link != null} onOpenChange={(next) => !next && !removing && onClose()}>
      <DialogContent
        size="sm"
        preventOutsideClose
        data-testid="unlink-confirm-dialog"
        onEscapeKeyDown={(e) => {
          if (removing) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-negative">
            <Trash2 className="size-4 shrink-0" aria-hidden="true" />
            确认取消挂载？
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            状态变更，记录保留。此操作仅解除该对象与事业「{ventureName}」的损益归属并留存审计记录，原始账目、订阅与事业记录均完整保留。
          </DialogDescription>
        </DialogHeader>

        {link && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirm();
            }}
            noValidate
            className="flex flex-col gap-3"
          >
            <div className="flex flex-col gap-1 rounded-lg border bg-muted/25 px-3 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{link.subject_label}</span>
                <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                  {SUBJECT_KIND_LABEL[link.subject_kind]}
                </Badge>
              </div>
              <span className="num text-muted-foreground">
                当前分摊：{shareDisclosureText(link.share_bp, link.role)} · 编号 {link.subject_id}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                取消原因（可选，写入审计记录）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={removing}
                placeholder="例如：改归个人消费、误挂账目"
                data-testid="unlink-reason-input"
                className="h-9 text-sm max-sm:h-11"
                onChange={(e) => {
                  setReason(e.target.value);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "unlink");
                }}
              />
            </div>

            <DomainApiErrorAlert
              error={apiError}
              testId="unlink-api-error"
              onRefresh={
                onRefreshRequested
                  ? () => {
                      onRefreshRequested();
                      onClose();
                    }
                  : undefined
              }
            />

            <DialogFooter>
              <Button type="button" size="sm" variant="outline" className="max-sm:h-11" onClick={onClose} disabled={removing}>
                保留挂载
              </Button>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                className="max-sm:h-11"
                disabled={removing}
                aria-busy={removing}
                data-testid="confirm-unlink-btn"
              >
                {removing && <Clock className="size-3.5" aria-hidden="true" />}
                {removing ? "正在移除…" : "确认取消挂载"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
