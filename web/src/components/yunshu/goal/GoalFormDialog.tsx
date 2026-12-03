import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Clock, PenLine, Target } from "lucide-react";
import type { GoalSnapshot, GoalWriteRequest, GoalWriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { money } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  CURRENCY_OPTIONS,
  formatMinorForInput,
  formatYuanTyping,
  generateDomainIdempotencyKey,
  isValidCurrencyCode,
  isValidYmd,
  parseDomainApiError,
  parseOptionalYuanToMinor,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import {
  AuditEditNotice,
  DomainApiErrorAlert,
  EditDiffPreview,
  type DiffRow,
} from "@/components/yunshu/shared/FormFeedback";
import {
  createGoal,
  goalStatusLabel,
  updateGoal,
  type GoalStatusValue,
} from "./goal-service";
import { GoalVisionFormField } from "./GoalVisionCover";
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
  isEmptyGoalVision,
  loadGoalVision,
  normalizeGoalVision,
  readCachedRealGoalVision,
  rehydrateRealGoalVision,
  saveGoalVision,
  syncFullRealGoalVision,
  type GoalVision,
} from "@/lib/goal-vision-presets";

export interface GoalVisionPersistDeps {
  syncReal?: (goalId: string, vision: GoalVision) => Promise<GoalVision>;
  saveLocal?: (dataset: string | null | undefined, goalId: string, vision: GoalVision) => GoalVision;
}

/**
 * 持久化目标愿景封面与宣言：
 * - 真实账本（dataset === "real"）必须 await SQLite 仓库同步，失败向上抛出以便表单提示用户；
 * - 演示模式仅写入本地 localStorage 镜像。
 */
export async function persistGoalVision(
  dataset: string | null | undefined,
  goalId: string,
  vision: GoalVision,
  deps?: GoalVisionPersistDeps,
): Promise<GoalVision> {
  if (dataset === "real") {
    const syncReal = deps?.syncReal ?? syncFullRealGoalVision;
    return await syncReal(goalId, vision);
  }
  const saveLocal = deps?.saveLocal ?? saveGoalVision;
  return saveLocal(dataset, goalId, vision);
}

export interface GoalFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  goal?: GoalSnapshot | null;
  existingGoals: GoalSnapshot[];
  onClose: () => void;
  onSuccess: (result: GoalWriteResult, summaryText: string) => void;
  onVisionUpdated?: (summaryText: string) => void;
  onRefreshRequested?: () => void;
}

interface FieldErrors {
  name?: string;
  targetAmount?: string;
  targetDate?: string;
  fundsNeededBy?: string;
  fundsNeededReason?: string;
  priorityRank?: string;
  currency?: string;
  general?: string;
}

interface FormBaseline {
  name: string;
  amountInput: string;
  currency: string;
  targetDate: string;
  fundsNeededBy: string;
  fundsNeededReason: string;
  priorityInput: string;
  status: GoalStatusValue;
  reason: string;
}

function nextAvailableRank(goals: GoalSnapshot[]): number {
  const used = new Set(
    goals
      .filter((g) => g.status === "active" || g.status === "overdue")
      .map((g) => g.priority_rank),
  );
  let r = 1;
  while (used.has(r)) r += 1;
  return r;
}

/**
 * 新建 / 编辑目标居中弹窗（遵循 LAYOUT-SYSTEM-V1：size="md" 448px）。
 * - 字段覆盖：名称、目标金额（int64 分，留空 = 未知显示 `—` 不填 0）、死线、资金到位日、优先级、状态、审计备注
 * - 编辑已确认/进行中目标顶部明确提示「会留下审计记录」+ 实时修改前后对比
 * - 校验错误行内展示，文案具体；提交中 disabled 防重复；Enter 提交、Esc 取消
 */
export function GoalFormDialog({
  mode,
  open,
  goal,
  existingGoals,
  onClose,
  onSuccess,
  onVisionUpdated,
  onRefreshRequested,
}: GoalFormDialogProps) {
  const { info } = useWorkspace();
  const idPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const visionTouchedRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [name, setName] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const [targetDate, setTargetDate] = useState("");
  const [fundsNeededBy, setFundsNeededBy] = useState("");
  const [fundsNeededReason, setFundsNeededReason] = useState("");
  const [priorityInput, setPriorityInput] = useState("1");
  const [status, setStatus] = useState<GoalStatusValue>("active");
  const [reason, setReason] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftVision, setDraftVision] = useState<GoalVision>({});
  const [baselineVision, setBaselineVision] = useState<GoalVision>({});
  const [appearance, setAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [baselineAppearance, setBaselineAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [baseline, setBaseline] = useState<FormBaseline>({
    name: "",
    amountInput: "",
    currency: "CNY",
    targetDate: "",
    fundsNeededBy: "",
    fundsNeededReason: "",
    priorityInput: "1",
    status: "active",
    reason: "",
  });

  const isEdit = mode === "edit";
  const showAuditNotice = isEdit && goal != null && goal.status !== "draft";

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", isEdit ? "edit" : "create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateDomainIdempotencyKey("goal", mode === "edit" ? "edit" : "create");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
      visionTouchedRef.current = false;

      if (mode === "edit" && goal) {
        const nextStatus = (
          ["draft", "active", "paused", "achieved", "converted", "overdue", "cancelled"].includes(goal.status)
            ? goal.status
            : "active"
        ) as GoalStatusValue;
        const snap: FormBaseline = {
          name: goal.name,
          amountInput: goal.target_amount_minor != null ? formatMinorForInput(goal.target_amount_minor) : "",
          currency: goal.currency || "CNY",
          targetDate: goal.target_date,
          fundsNeededBy: goal.funds_needed_by || goal.target_date,
          fundsNeededReason: goal.funds_needed_reason ?? "",
          priorityInput: String(goal.priority_rank),
          status: nextStatus,
          reason: "",
        };
        setName(snap.name);
        setAmountInput(snap.amountInput);
        setCurrency(snap.currency);
        setTargetDate(snap.targetDate);
        setFundsNeededBy(snap.fundsNeededBy);
        setFundsNeededReason(snap.fundsNeededReason);
        setPriorityInput(snap.priorityInput);
        setStatus(snap.status);
        setReason("");
        setBaseline(snap);
        const loadedVision =
          info?.dataset === "real" ? readCachedRealGoalVision(goal.goal_id) : loadGoalVision(info?.dataset, goal.goal_id);
        setDraftVision(loadedVision);
        setBaselineVision(loadedVision);
        const cachedApp = appearanceToDraft(getCachedAppearance("goal", goal.goal_id));
        setAppearance(cachedApp);
        setBaselineAppearance(cachedApp);
        void getAppearance("goal", goal.goal_id)
          .then((loaded) => {
            if (!loaded) return;
            const draft = appearanceToDraft(loaded);
            setAppearance(draft);
            setBaselineAppearance(draft);
          })
          .catch(() => {});
        if (info?.dataset === "real") {
          let active = true;
          void rehydrateRealGoalVision(goal.goal_id).then((hydrated) => {
            if (!active || visionTouchedRef.current) return;
            setDraftVision(hydrated);
            setBaselineVision(hydrated);
          });
          return () => {
            active = false;
          };
        }
      } else {
        const suggestedRank = String(nextAvailableRank(existingGoals));
        const snap: FormBaseline = {
          name: "",
          amountInput: "",
          currency: "CNY",
          targetDate: "",
          fundsNeededBy: "",
          fundsNeededReason: "",
          priorityInput: suggestedRank,
          status: "active",
          reason: "",
        };
        setName("");
        setAmountInput("");
        setCurrency("CNY");
        setTargetDate("");
        setFundsNeededBy("");
        setFundsNeededReason("");
        setPriorityInput(suggestedRank);
        setStatus("active");
        setReason("");
        setBaseline(snap);
        setDraftVision({});
        setBaselineVision({});
        setAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
        setBaselineAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
      }
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, goal, existingGoals, info?.dataset]);

  const parsedAmount = useMemo(
    () => parseOptionalYuanToMinor(amountInput, { fieldLabel: "目标金额" }),
    [amountInput],
  );
  const effectiveFundsBy = fundsNeededBy.trim() || targetDate.trim();
  const needsLeadReason =
    Boolean(targetDate.trim()) && Boolean(effectiveFundsBy) && effectiveFundsBy > targetDate.trim();

  const normalizedDraftVision = useMemo(() => normalizeGoalVision(draftVision), [draftVision]);
  const normalizedBaseVision = useMemo(() => normalizeGoalVision(baselineVision), [baselineVision]);
  const visionDirty =
    normalizedDraftVision.coverPresetId !== normalizedBaseVision.coverPresetId ||
    normalizedDraftVision.customCoverDataUrl !== normalizedBaseVision.customCoverDataUrl ||
    normalizedDraftVision.motto !== normalizedBaseVision.motto;

  const appearanceDirty =
    appearance.icon_mode !== baselineAppearance.icon_mode ||
    appearance.icon_value !== baselineAppearance.icon_value ||
    appearance.card_style !== baselineAppearance.card_style;

  const isDirty =
    name !== baseline.name ||
    amountInput !== baseline.amountInput ||
    currency !== baseline.currency ||
    targetDate !== baseline.targetDate ||
    fundsNeededBy !== baseline.fundsNeededBy ||
    fundsNeededReason !== baseline.fundsNeededReason ||
    priorityInput !== baseline.priorityInput ||
    status !== baseline.status ||
    reason !== baseline.reason ||
    visionDirty ||
    appearanceDirty;

  const diffs = useMemo<DiffRow[]>(() => {
    if (!isEdit || !goal) return [];
    const out: DiffRow[] = [];
    if (name.trim() !== goal.name) {
      out.push({ label: "目标名称", before: goal.name, after: name.trim() || "—" });
    }
    if (parsedAmount.ok && parsedAmount.minor !== goal.target_amount_minor) {
      out.push({
        label: "目标金额",
        before: goal.target_amount_minor != null ? money(goal.target_amount_minor, goal.currency) : "—（未知）",
        after: parsedAmount.minor != null ? money(parsedAmount.minor, currency) : "—（未知）",
      });
    }
    if (targetDate.trim() !== goal.target_date) {
      out.push({ label: "目标死线", before: goal.target_date, after: targetDate.trim() || "—" });
    }
    if (effectiveFundsBy !== goal.funds_needed_by) {
      out.push({ label: "资金到位日", before: goal.funds_needed_by, after: effectiveFundsBy || "—" });
    }
    if (fundsNeededReason.trim() !== (goal.funds_needed_reason ?? "")) {
      out.push({
        label: "到位说明",
        before: goal.funds_needed_reason ?? "—",
        after: fundsNeededReason.trim() || "—",
      });
    }
    const parsedRank = Number(priorityInput.trim());
    if (priorityInput.trim() !== "" && Number.isInteger(parsedRank) && parsedRank !== goal.priority_rank) {
      out.push({ label: "优先级", before: `#${goal.priority_rank}`, after: `#${parsedRank}` });
    }
    if (status !== goal.status) {
      out.push({ label: "状态", before: goalStatusLabel(goal.status), after: goalStatusLabel(status) });
    }
    if (currency.trim().toUpperCase() !== goal.currency) {
      out.push({ label: "币种", before: goal.currency, after: currency.trim().toUpperCase() });
    }
    return out;
  }, [
    isEdit,
    goal,
    name,
    parsedAmount,
    currency,
    targetDate,
    effectiveFundsBy,
    fundsNeededReason,
    priorityInput,
    status,
  ]);

  const validate = (): { ok: true; amountMinor: number | null; rank: number } | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName) {
      errors.name = "请填写目标名称，例如「36 个月购房首付」「欧洲旅行」";
    } else if (Array.from(trimmedName).length > 120) {
      errors.name = "目标名称不能超过 120 个字符";
    }

    const amtCheck = parseOptionalYuanToMinor(amountInput, { fieldLabel: "目标金额" });
    if (!amtCheck.ok) {
      errors.targetAmount = amtCheck.error;
    }

    const trimmedTarget = targetDate.trim();
    if (!trimmedTarget) {
      errors.targetDate = "请选择目标死线日期（YYYY-MM-DD）";
    } else if (!isValidYmd(trimmedTarget)) {
      errors.targetDate = "目标死线日期格式须为 YYYY-MM-DD";
    }

    const trimmedFundsBy = fundsNeededBy.trim();
    if (trimmedFundsBy && !isValidYmd(trimmedFundsBy)) {
      errors.fundsNeededBy = "资金到位日格式须为 YYYY-MM-DD";
    }

    if (trimmedTarget && (trimmedFundsBy || trimmedTarget) > trimmedTarget && !fundsNeededReason.trim()) {
      errors.fundsNeededReason = "资金到位日晚于目标死线时，必须填写原因说明";
    }

    const rankRaw = priorityInput.trim();
    const rankNum = rankRaw === "" ? Number.NaN : Number(rankRaw);
    if (!Number.isInteger(rankNum) || rankNum < 1) {
      errors.priorityRank = "优先级必须为大于等于 1 的整数（数字越小优先级越高）";
    } else if (status === "active" || status === "overdue") {
      const conflict = existingGoals.find(
        (g) =>
          (g.status === "active" || g.status === "overdue") &&
          g.priority_rank === rankNum &&
          (!isEdit || g.goal_id !== goal?.goal_id),
      );
      if (conflict) {
        errors.priorityRank = `优先级 #${rankNum} 已被进行中目标「${conflict.name}」占用，请换一个顺位`;
      }
    }

    const upperCur = currency.trim().toUpperCase();
    if (!isValidCurrencyCode(upperCur)) {
      errors.currency = "请选择有效的 3 位币种代码";
    }

    if (isEdit && goal && diffs.length === 0 && !visionDirty && !appearanceDirty && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }

    if (Object.keys(errors).length > 0 || !amtCheck.ok || !Number.isInteger(rankNum)) {
      return { ok: false, errors };
    }
    return { ok: true, amountMinor: amtCheck.minor, rank: rankNum };
  };

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const submit = async () => {
    if (busyRef.current || busy) return;
    setApiError(null);
    const check = validate();
    if (!check.ok) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    busyRef.current = true;

    if (!idempotencyKeyRef.current) {
      resetIdempotency();
    }

    try {
      const trimmedName = name.trim();
      const trimmedTarget = targetDate.trim();
      const resolvedFundsBy = fundsNeededBy.trim() || trimmedTarget;
      const trimmedFundsReason = fundsNeededReason.trim();
      const trimmedReason = reason.trim();
      const upperCur = currency.trim().toUpperCase();

      if (!isEdit) {
        const req: GoalWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          name: trimmedName,
          currency: upperCur,
          target_date: trimmedTarget,
          funds_needed_by: resolvedFundsBy,
          priority_rank: check.rank,
          status: status === "draft" || status === "paused" ? status : "active",
          ...(check.amountMinor != null ? { target_amount_minor: check.amountMinor } : {}),
          ...(trimmedFundsReason ? { funds_needed_reason: trimmedFundsReason } : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await createGoal(req, { dataset: info?.dataset, allSnapshots: existingGoals });
        if (!isEmptyGoalVision(normalizedDraftVision)) {
          await persistGoalVision(info?.dataset, res.goal.goal_id, normalizedDraftVision);
        }
        if (appearance.icon_mode !== "auto" || appearance.icon_value) {
          await upsertAppearance({
            entity_type: "goal",
            entity_id: res.goal.goal_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        const amtLabel = res.goal.target_amount_minor != null ? money(res.goal.target_amount_minor, res.goal.currency) : "金额未知（—）";
        onSuccess(
          res,
          `已新增目标「${res.goal.name}」（${amtLabel} · 优先级 #${res.goal.priority_rank} · 审计 ${res.audit_id}）`,
        );
        onClose();
      } else if (goal) {
        if (diffs.length === 0 && (visionDirty || appearanceDirty)) {
          if (visionDirty) {
            await persistGoalVision(info?.dataset, goal.goal_id, normalizedDraftVision);
          }
          if (appearanceDirty) {
            await upsertAppearance({
              entity_type: "goal",
              entity_id: goal.goal_id,
              icon_mode: appearance.icon_mode,
              icon_value: appearance.icon_value,
              card_style: appearance.card_style,
            });
          }
          onVisionUpdated?.(`已更新目标「${goal.name}」的愿景封面与图标外观`);
          onClose();
          return;
        }
        const req: GoalWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: goal.revision,
          ...(trimmedName !== goal.name ? { name: trimmedName } : {}),
          ...(upperCur !== goal.currency ? { currency: upperCur } : {}),
          ...(trimmedTarget !== goal.target_date ? { target_date: trimmedTarget } : {}),
          ...(resolvedFundsBy !== goal.funds_needed_by ? { funds_needed_by: resolvedFundsBy } : {}),
          ...(trimmedFundsReason !== (goal.funds_needed_reason ?? "")
            ? trimmedFundsReason
              ? { funds_needed_reason: trimmedFundsReason }
              : { clear_funds_needed_reason: true }
            : {}),
          ...(check.amountMinor !== goal.target_amount_minor
            ? check.amountMinor != null
              ? { target_amount_minor: check.amountMinor }
              : { clear_target_amount: true }
            : {}),
          ...(check.rank !== goal.priority_rank ? { priority_rank: check.rank } : {}),
          ...(status !== goal.status ? { status } : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await updateGoal(goal.goal_id, req, {
          dataset: info?.dataset,
          currentSnapshot: goal,
          allSnapshots: existingGoals,
        });
        if (visionDirty) {
          await persistGoalVision(info?.dataset, goal.goal_id, normalizedDraftVision);
        }
        if (appearanceDirty) {
          await upsertAppearance({
            entity_type: "goal",
            entity_id: goal.goal_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        onSuccess(
          res,
          `已更新目标「${res.goal.name}」（第 ${res.revision} 版 · 审计 ${res.audit_id}）`,
        );
        onClose();
      }
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  };

  const nameId = `${idPrefix}-name`;
  const nameErrId = `${idPrefix}-name-err`;
  const amtId = `${idPrefix}-amount`;
  const amtErrId = `${idPrefix}-amount-err`;
  const currencyId = `${idPrefix}-currency`;
  const targetId = `${idPrefix}-target`;
  const targetErrId = `${idPrefix}-target-err`;
  const fundsId = `${idPrefix}-funds`;
  const fundsErrId = `${idPrefix}-funds-err`;
  const fundsReasonId = `${idPrefix}-funds-reason`;
  const fundsReasonErrId = `${idPrefix}-funds-reason-err`;
  const rankId = `${idPrefix}-rank`;
  const rankErrId = `${idPrefix}-rank-err`;
  const statusId = `${idPrefix}-status`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "goal-edit-dialog" : "goal-create-dialog"}
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-[env(safe-area-inset-bottom)]"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) target.focus();
            else document.getElementById("main")?.focus();
          }, 0);
        }}
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Target className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑目标 · ${goal?.name ?? ""}` : "新建目标"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "调整目标名称、金额、死线或优先级顺位；未知金额请留空（显示 —，不填 0）。"
              : "设置目标名称、目标金额、死线与优先级，纳入统筹资金池按顺序分配。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
            {showAuditNotice && goal && (
              <AuditEditNotice
                entityLabel="目标"
                revision={goal.revision}
                testId="goal-edit-audit-notice"
              />
            )}

            <DomainApiErrorAlert
              error={apiError}
              testId="goal-form-api-error"
              onRefresh={
                onRefreshRequested
                  ? () => {
                      onRefreshRequested();
                      onClose();
                    }
                  : undefined
              }
            />

            {fieldErrors.general && (
              <p
                role="alert"
                data-testid="goal-form-general-error"
                className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {fieldErrors.general}
              </p>
            )}

            {/* 目标名称 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={nameId} className="text-xs font-medium text-foreground">
                目标名称<span className="text-negative" aria-hidden="true"> *</span>
              </label>
              <Input
                ref={nameInputRef}
                id={nameId}
                value={name}
                maxLength={120}
                disabled={busy}
                placeholder="例如：应急储备金、家庭旅行基金、换车首付"
                aria-required="true"
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? nameErrId : undefined}
                data-testid="goal-name-input"
                className={cn("h-9 max-sm:h-11 md:text-sm max-md:text-base", fieldErrors.name && "border-negative")}
                onChange={(e) => {
                  setName(e.target.value);
                  resetIdempotency();
                  if (fieldErrors.name || fieldErrors.general) {
                    setFieldErrors((p) => ({ ...p, name: undefined, general: undefined }));
                  }
                }}
              />
              {fieldErrors.name && (
                <p id={nameErrId} role="alert" data-testid="goal-name-error" className="text-xs text-negative">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            {/* 目标金额（int64 分）+ 币种 */}
            <div className="grid grid-cols-[1.35fr_1fr] gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <label htmlFor={amtId} className="text-xs font-medium text-foreground">
                    目标金额（元，留空为未知）
                  </label>
                  <span className="num text-[11px] whitespace-nowrap text-muted-foreground">
                    {amountInput.trim() === ""
                      ? "显示 —"
                      : parsedAmount.ok && parsedAmount.minor != null
                        ? `${parsedAmount.minor} 分`
                        : "精确到分"}
                  </span>
                </div>
                <Input
                  id={amtId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amountInput}
                  disabled={busy}
                  placeholder="留空表示未知（—）"
                  aria-invalid={Boolean(fieldErrors.targetAmount)}
                  aria-describedby={fieldErrors.targetAmount ? amtErrId : undefined}
                  data-testid="goal-amount-input"
                  className={cn("num h-9 max-sm:h-11 text-right md:text-sm max-md:text-base", fieldErrors.targetAmount && "border-negative")}
                  onChange={(e) => {
                    setAmountInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.targetAmount || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, targetAmount: undefined, general: undefined }));
                    }
                  }}
                  onBlur={() => {
                    if (parsedAmount.ok && parsedAmount.minor != null) {
                      setAmountInput(formatMinorForInput(parsedAmount.minor));
                    }
                  }}
                />
                {fieldErrors.targetAmount && (
                  <p id={amtErrId} role="alert" data-testid="goal-amount-error" className="text-xs text-negative">
                    {fieldErrors.targetAmount}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
                  币种
                </label>
                <Select
                  value={currency}
                  disabled={busy}
                  onValueChange={(v) => {
                    setCurrency(v);
                    resetIdempotency();
                    if (fieldErrors.currency || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, currency: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id={currencyId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="goal-currency-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CURRENCY_OPTIONS.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 死线日期 + 资金到位日 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={targetId} className="text-xs font-medium text-foreground">
                  目标死线<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={targetId}
                  type="date"
                  value={targetDate}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.targetDate)}
                  aria-describedby={fieldErrors.targetDate ? targetErrId : undefined}
                  data-testid="goal-target-date-input"
                  className={cn("num h-9 max-sm:h-11 md:text-sm max-md:text-base", fieldErrors.targetDate && "border-negative")}
                  onChange={(e) => {
                    const next = e.target.value;
                    setTargetDate(next);
                    if (!fundsNeededBy || fundsNeededBy === targetDate) {
                      setFundsNeededBy(next);
                    }
                    resetIdempotency();
                    if (fieldErrors.targetDate || fieldErrors.fundsNeededReason || fieldErrors.general) {
                      setFieldErrors((p) => ({
                        ...p,
                        targetDate: undefined,
                        fundsNeededReason: undefined,
                        general: undefined,
                      }));
                    }
                  }}
                />
                {fieldErrors.targetDate && (
                  <p id={targetErrId} role="alert" data-testid="goal-target-date-error" className="text-xs text-negative">
                    {fieldErrors.targetDate}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={fundsId} className="text-xs font-medium text-foreground">
                  资金到位日（默认同死线）
                </label>
                <Input
                  id={fundsId}
                  type="date"
                  value={fundsNeededBy}
                  disabled={busy}
                  aria-invalid={Boolean(fieldErrors.fundsNeededBy)}
                  aria-describedby={fieldErrors.fundsNeededBy ? fundsErrId : undefined}
                  data-testid="goal-funds-date-input"
                  className={cn("num h-9 max-sm:h-11 md:text-sm max-md:text-base", fieldErrors.fundsNeededBy && "border-negative")}
                  onChange={(e) => {
                    setFundsNeededBy(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.fundsNeededBy || fieldErrors.fundsNeededReason || fieldErrors.general) {
                      setFieldErrors((p) => ({
                        ...p,
                        fundsNeededBy: undefined,
                        fundsNeededReason: undefined,
                        general: undefined,
                      }));
                    }
                  }}
                />
                {fieldErrors.fundsNeededBy && (
                  <p id={fundsErrId} role="alert" className="text-xs text-negative">
                    {fieldErrors.fundsNeededBy}
                  </p>
                )}
              </div>
            </div>

            {(needsLeadReason || fundsNeededReason.trim().length > 0) && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={fundsReasonId} className="text-xs font-medium text-foreground">
                  到位日说明{needsLeadReason ? <span className="text-negative" aria-hidden="true"> *</span> : "（可选）"}
                </label>
                <Input
                  id={fundsReasonId}
                  value={fundsNeededReason}
                  disabled={busy}
                  placeholder="例如：需提前 1 个月冻结定金或办理过户"
                  aria-required={needsLeadReason}
                  aria-invalid={Boolean(fieldErrors.fundsNeededReason)}
                  aria-describedby={fieldErrors.fundsNeededReason ? fundsReasonErrId : undefined}
                  data-testid="goal-funds-reason-input"
                  className={cn("h-9 max-sm:h-11 md:text-sm max-md:text-base", fieldErrors.fundsNeededReason && "border-negative")}
                  onChange={(e) => {
                    setFundsNeededReason(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.fundsNeededReason || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, fundsNeededReason: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.fundsNeededReason && (
                  <p id={fundsReasonErrId} role="alert" className="text-xs text-negative">
                    {fieldErrors.fundsNeededReason}
                  </p>
                )}
              </div>
            )}

            {/* 优先级 + 状态 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={rankId} className="text-xs font-medium text-foreground">
                  优先级顺位<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={rankId}
                  type="number"
                  min={1}
                  step={1}
                  value={priorityInput}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.priorityRank)}
                  aria-describedby={fieldErrors.priorityRank ? rankErrId : undefined}
                  data-testid="goal-priority-input"
                  className={cn("num h-9 max-sm:h-11 md:text-sm max-md:text-base", fieldErrors.priorityRank && "border-negative")}
                  onChange={(e) => {
                    setPriorityInput(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.priorityRank || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, priorityRank: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.priorityRank ? (
                  <p id={rankErrId} role="alert" data-testid="goal-priority-error" className="text-xs text-negative">
                    {fieldErrors.priorityRank}
                  </p>
                ) : (
                  <span className="text-[11px] text-muted-foreground">数字越小优先级越高（1 最高）</span>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={statusId} className="text-xs font-medium text-foreground">
                  目标状态
                </label>
                <Select
                  value={status}
                  disabled={busy}
                  onValueChange={(v) => {
                    setStatus(v as GoalStatusValue);
                    resetIdempotency();
                    if (fieldErrors.priorityRank || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, priorityRank: undefined, general: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id={statusId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="goal-status-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">进行中</SelectItem>
                    <SelectItem value="draft">草稿</SelectItem>
                    <SelectItem value="paused">已暂停</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <GoalVisionFormField
              goalName={name}
              goalId={goal?.goal_id}
              value={draftVision}
              disabled={busy}
              onChange={(next) => {
                visionTouchedRef.current = true;
                setDraftVision(next);
                if (fieldErrors.general) {
                  setFieldErrors((p) => ({ ...p, general: undefined }));
                }
              }}
            />

            <EntityIconPicker
              entityType="goal"
              entityId={goal?.goal_id}
              value={appearance}
              previewName={name}
              fallbackIcon={Target}
              collapsible
              disabled={busy}
              onChange={(next) => {
                setAppearance(next);
                if (fieldErrors.general) {
                  setFieldErrors((p) => ({ ...p, general: undefined }));
                }
              }}
            />

            {/* 审计备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                审计备注（可选）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder={isEdit ? "例如：结合收入变化顺延半年" : "例如：2027 年暑期家庭出行预算"}
                data-testid="goal-reason-input"
                className="h-9 max-sm:h-11 md:text-sm max-md:text-base"
                onChange={(e) => {
                  setReason(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {isEdit && goal && <EditDiffPreview diffs={diffs} testId="goal-edit-diff" />}
          </div>

          <DialogFooter className="shrink-0 border-t bg-popover px-6 py-3">
            <Button type="button" variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={handleClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              aria-busy={busy}
              data-testid="goal-form-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在保存…" : isEdit ? "保存修改" : "创建目标"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
