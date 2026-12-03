import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Briefcase, Clock, PenLine } from "lucide-react";
import type { VentureWriteRequest, VentureWriteResult } from "@/mygo";
import {
  appearanceToDraft,
  DEFAULT_APPEARANCE_DRAFT,
  getCachedAppearance,
  upsertAppearance,
  type AppearanceDraft,
} from "@/lib/appearance-service";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import {
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  type Venture,
  type VentureKind,
  type VentureStatus,
} from "@/lib/ventures";
import { EntityIconPicker } from "@/components/yunshu/EntityIconPicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
  formatMinorForInput,
  formatYuanTyping,
  generateDomainIdempotencyKey,
  isValidYmd,
  parseDomainApiError,
  parseOptionalYuanToMinor,
  todayInShanghai,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import {
  AuditEditNotice,
  DomainApiErrorAlert,
  EditDiffPreview,
  type DiffRow,
} from "@/components/yunshu/shared/FormFeedback";
import {
  createVentureRecord,
  updateVentureRecord,
  VENTURE_KIND_OPTIONS,
} from "./venture-service";

export interface VenturePreset {
  name: string;
  kind: VentureKind;
  outputUnit: string;
  notes: string;
}

export interface VentureFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  isReal: boolean;
  venture?: Venture | null;
  preset?: VenturePreset | null;
  onClose: () => void;
  onSuccess: (result: VentureWriteResult, summaryText: string) => void | Promise<void>;
  onRefreshRequested?: () => void;
}

interface FieldErrors {
  name?: string;
  startedOn?: string;
  revenueTarget?: string;
  general?: string;
}

interface FormBaseline {
  name: string;
  kind: VentureKind;
  startedOn: string;
  status: VentureStatus;
  targetInput: string;
  outputUnit: string;
  notes: string;
  reason: string;
}

/**
 * 新建 / 编辑事业居中弹窗（遵循 LAYOUT-SYSTEM-V1：size="md" 448px）。
 * - 接入 Ventures.createVentureRecord / Ventures.updateVentureRecord（带 idempotency_key 与 expected_revision）
 * - 目标收入使用纯整数分（BigInt 解析，留空 = 未知显示 `—` 不填 0）
 * - 编辑已有事业顶部明确提示「会留下审计记录」+ 实时原值 → 新值对比
 * - 校验错误行内具体展示；提交中 disabled 防重复；Enter 提交、Esc 取消
 */
export function VentureFormDialog({
  mode,
  open,
  isReal,
  venture,
  preset,
  onClose,
  onSuccess,
  onRefreshRequested,
}: VentureFormDialogProps) {
  const idPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef("");

  const [name, setName] = useState("");
  const [kind, setKind] = useState<VentureKind>("content");
  const [startedOn, setStartedOn] = useState(() => todayInShanghai());
  const [status, setStatus] = useState<VentureStatus>("active");
  const [targetInput, setTargetInput] = useState("");
  const [outputUnit, setOutputUnit] = useState("");
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [appearance, setAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [baselineAppearance, setBaselineAppearance] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE_DRAFT });
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);
  const [baseline, setBaseline] = useState<FormBaseline>({
    name: "",
    kind: "content",
    startedOn: todayInShanghai(),
    status: "active",
    targetInput: "",
    outputUnit: "",
    notes: "",
    reason: "",
  });

  const isEdit = mode === "edit";

  const resetIdempotency = () => {
    idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", isEdit ? "edit" : "create");
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", mode === "edit" ? "edit" : "create");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;

      if (mode === "edit" && venture) {
        const snap: FormBaseline = {
          name: venture.name,
          kind: venture.kind,
          startedOn: venture.started_on,
          status: venture.status,
          targetInput:
            venture.revenue_target_minor != null ? formatMinorForInput(venture.revenue_target_minor) : "",
          outputUnit: venture.output_unit ?? "",
          notes: venture.notes ?? "",
          reason: "",
        };
        setName(snap.name);
        setKind(snap.kind);
        setStartedOn(snap.startedOn);
        setStatus(snap.status);
        setTargetInput(snap.targetInput);
        setOutputUnit(snap.outputUnit);
        setNotes(snap.notes);
        setReason("");
        setBaseline(snap);
        const existingApp = appearanceToDraft(getCachedAppearance("venture", venture.venture_id));
        setAppearance(existingApp);
        setBaselineAppearance(existingApp);
      } else {
        const defaultStart = todayInShanghai();
        const snap: FormBaseline = {
          name: preset?.name ?? "",
          kind: preset?.kind ?? "content",
          startedOn: defaultStart,
          status: "active",
          targetInput: "",
          outputUnit: preset?.outputUnit ?? "期视频",
          notes: preset?.notes ?? "",
          reason: "",
        };
        setName(snap.name);
        setKind(snap.kind);
        setStartedOn(snap.startedOn);
        setStatus(snap.status);
        setTargetInput("");
        setOutputUnit(snap.outputUnit);
        setNotes(snap.notes);
        setReason("");
        setBaseline(snap);
        setAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
        setBaselineAppearance({ ...DEFAULT_APPEARANCE_DRAFT });
      }
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, venture, preset]);

  const parsedTarget = useMemo(
    () => parseOptionalYuanToMinor(targetInput, { fieldLabel: "目标收入" }),
    [targetInput],
  );

  const appearanceDirty =
    appearance.icon_mode !== baselineAppearance.icon_mode ||
    appearance.icon_value !== baselineAppearance.icon_value;

  const isDirty =
    name !== baseline.name ||
    kind !== baseline.kind ||
    startedOn !== baseline.startedOn ||
    status !== baseline.status ||
    targetInput !== baseline.targetInput ||
    outputUnit !== baseline.outputUnit ||
    notes !== baseline.notes ||
    reason !== baseline.reason ||
    appearanceDirty;

  const diffs = useMemo<DiffRow[]>(() => {
    if (!isEdit || !venture) return [];
    const out: DiffRow[] = [];
    if (name.trim() !== venture.name) {
      out.push({ label: "事业名称", before: venture.name, after: name.trim() || "—" });
    }
    if (kind !== venture.kind) {
      out.push({ label: "事业类型", before: VENTURE_KIND_LABEL[venture.kind], after: VENTURE_KIND_LABEL[kind] });
    }
    if (startedOn.trim() !== venture.started_on) {
      out.push({ label: "开始日期", before: venture.started_on, after: startedOn.trim() || "—" });
    }
    if (status !== venture.status) {
      out.push({
        label: "状态",
        before: VENTURE_STATUS_META[venture.status].label,
        after: VENTURE_STATUS_META[status].label,
      });
    }
    if (parsedTarget.ok && parsedTarget.minor !== venture.revenue_target_minor) {
      out.push({
        label: "目标收入",
        before: venture.revenue_target_minor != null ? money(venture.revenue_target_minor) : "—（未设）",
        after: parsedTarget.minor != null ? money(parsedTarget.minor) : "—（未设）",
      });
    }
    if (notes.trim() !== (venture.notes ?? "")) {
      out.push({ label: "备注", before: venture.notes ?? "—", after: notes.trim() || "—" });
    }
    if (!isReal && outputUnit.trim() !== (venture.output_unit ?? "")) {
      out.push({ label: "产出单位", before: venture.output_unit ?? "—", after: outputUnit.trim() || "—" });
    }
    return out;
  }, [isEdit, venture, name, kind, startedOn, status, parsedTarget, notes, outputUnit, isReal]);

  const validate = (): { ok: true; targetMinor: number | null } | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName) {
      errors.name = "请填写事业名称，例如「视频创作」「独立开发工具」";
    } else if (Array.from(trimmedName).length > 120) {
      errors.name = "事业名称不能超过 120 个字符";
    }

    const trimmedStart = startedOn.trim();
    if (!trimmedStart) {
      errors.startedOn = "请选择开始日期（YYYY-MM-DD）";
    } else if (!isValidYmd(trimmedStart)) {
      errors.startedOn = "开始日期格式须为 YYYY-MM-DD";
    }

    const targetCheck = parseOptionalYuanToMinor(targetInput, { fieldLabel: "目标收入" });
    if (!targetCheck.ok) {
      errors.revenueTarget = targetCheck.error;
    }

    if (isEdit && venture && diffs.length === 0 && !appearanceDirty && Object.keys(errors).length === 0) {
      errors.general = "尚未修改任何字段，请调整至少一项后再保存";
    }

    if (Object.keys(errors).length > 0 || !targetCheck.ok) {
      return { ok: false, errors };
    }
    return { ok: true, targetMinor: targetCheck.minor };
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
      const trimmedStart = startedOn.trim();
      const trimmedNotes = notes.trim();
      const trimmedReason = reason.trim();
      const trimmedUnit = outputUnit.trim() || null;

      if (!isEdit) {
        const req: VentureWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          name: trimmedName,
          kind,
          started_on: trimmedStart,
          status: status === "paused" ? "paused" : "active",
          ...(check.targetMinor != null ? { revenue_target_minor: check.targetMinor } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await createVentureRecord(req, { isReal, outputUnit: trimmedUnit });
        if (appearance.icon_mode !== "auto" || appearance.icon_value) {
          await upsertAppearance({
            entity_type: "venture",
            entity_id: res.venture_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          }).catch(() => {});
        }
        await onSuccess(
          res,
          `已创建事业「${res.venture.name}」（${VENTURE_KIND_LABEL[kind]} · 审计 ${res.audit_id}）`,
        );
        onClose();
      } else if (venture) {
        if (appearanceDirty) {
          await upsertAppearance({
            entity_type: "venture",
            entity_id: venture.venture_id,
            icon_mode: appearance.icon_mode,
            icon_value: appearance.icon_value,
            card_style: appearance.card_style,
          });
        }
        if (diffs.length === 0 && appearanceDirty) {
          const syntheticRes: VentureWriteResult = {
            venture_id: venture.venture_id,
            status: venture.status,
            revision: venture.revision ?? 1,
            audit_id: "appearance",
            after_hash: "",
            event_hash: "",
            change_id: "",
            change_seq: 0,
            occurred_at: new Date().toISOString(),
            idempotent_replay: false,
            venture: {
              venture_id: venture.venture_id,
              name: venture.name,
              kind: venture.kind,
              started_on: venture.started_on,
              ended_on: venture.ended_on,
              status: venture.status,
              revenue_target_minor: venture.revenue_target_minor,
              notes: venture.notes,
              created_at: venture.created_at,
              revision: venture.revision ?? 1,
              updated_at: new Date().toISOString(),
            },
          };
          await onSuccess(syntheticRes, `已更新事业「${venture.name}」的自定义图标`);
          onClose();
          return;
        }
        const req: VentureWriteRequest = {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: venture.revision ?? 1,
          ...(trimmedName !== venture.name ? { name: trimmedName } : {}),
          ...(kind !== venture.kind ? { kind } : {}),
          ...(trimmedStart !== venture.started_on ? { started_on: trimmedStart } : {}),
          ...(status !== venture.status ? { status } : {}),
          ...(check.targetMinor !== venture.revenue_target_minor
            ? check.targetMinor != null
              ? { revenue_target_minor: check.targetMinor }
              : { clear_revenue_target: true }
            : {}),
          ...(trimmedNotes !== (venture.notes ?? "")
            ? trimmedNotes
              ? { notes: trimmedNotes }
              : { clear_notes: true }
            : {}),
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
        const res = await updateVentureRecord(venture.venture_id, req, {
          isReal,
          outputUnit: trimmedUnit,
        });
        await onSuccess(
          res,
          `已更新事业「${res.venture.name}」（第 ${res.revision} 版 · 审计 ${res.audit_id}）`,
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
  const kindId = `${idPrefix}-kind`;
  const startId = `${idPrefix}-start`;
  const startErrId = `${idPrefix}-start-err`;
  const targetId = `${idPrefix}-target`;
  const targetErrId = `${idPrefix}-target-err`;
  const unitId = `${idPrefix}-unit`;
  const statusId = `${idPrefix}-status`;
  const notesId = `${idPrefix}-notes`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "venture-edit-dialog" : "venture-create-dialog"}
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
              <Briefcase className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑事业 · ${venture?.name ?? ""}` : "新建事业"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "修改事业名称、类型、开始日期、目标收入或备注；未设目标收入请留空（显示 —）。"
              : "事业是独立的横切核算维度，创建后可将账目、订阅与设备按显式比例（share_bp）挂入。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
            {isEdit && venture && (
              <AuditEditNotice
                entityLabel="事业"
                revision={venture.revision ?? 1}
                testId="venture-edit-audit-notice"
              />
            )}

            <DomainApiErrorAlert
              error={apiError}
              testId="venture-form-api-error"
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
                data-testid="venture-form-general-error"
                className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {fieldErrors.general}
              </p>
            )}

            {/* 事业名称 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={nameId} className="text-xs font-medium text-foreground">
                事业名称<span className="text-negative" aria-hidden="true"> *</span>
              </label>
              <Input
                ref={nameInputRef}
                id={nameId}
                value={name}
                maxLength={120}
                disabled={busy}
                placeholder="例如：视频创作、独立开发工具、技术专栏"
                aria-required="true"
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? nameErrId : undefined}
                data-testid="venture-name-input"
                className={cn("h-9 max-sm:h-11 text-sm max-md:text-base", fieldErrors.name && "border-negative")}
                onChange={(e) => {
                  setName(e.target.value);
                  resetIdempotency();
                  if (fieldErrors.name || fieldErrors.general) {
                    setFieldErrors((p) => ({ ...p, name: undefined, general: undefined }));
                  }
                }}
              />
              {fieldErrors.name && (
                <p id={nameErrId} role="alert" data-testid="venture-name-error" className="text-xs text-negative">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            {/* 类型 + 开始日期 */}
            <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={kindId} className="text-xs font-medium text-foreground">
                  事业类型
                </label>
                <Select
                  value={kind}
                  disabled={busy}
                  onValueChange={(v) => {
                    setKind(v as VentureKind);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                >
                  <SelectTrigger id={kindId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="venture-kind-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VENTURE_KIND_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={startId} className="text-xs font-medium text-foreground">
                  开始日期<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={startId}
                  type="date"
                  value={startedOn}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.startedOn)}
                  aria-describedby={fieldErrors.startedOn ? startErrId : undefined}
                  data-testid="venture-started-input"
                  className={cn("num h-9 max-sm:h-11 text-sm max-md:text-base", fieldErrors.startedOn && "border-negative")}
                  onChange={(e) => {
                    setStartedOn(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.startedOn || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, startedOn: undefined, general: undefined }));
                    }
                  }}
                />
                {fieldErrors.startedOn && (
                  <p id={startErrId} role="alert" data-testid="venture-started-error" className="text-xs text-negative">
                    {fieldErrors.startedOn}
                  </p>
                )}
              </div>
            </div>

            {/* 目标收入（int64 分）+ 状态 */}
            <div className="grid grid-cols-[1.35fr_1fr] gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <label htmlFor={targetId} className="text-xs font-medium text-foreground">
                    目标收入（元，可选）
                  </label>
                  <span className="num text-[11px] whitespace-nowrap text-muted-foreground">
                    {targetInput.trim() === ""
                      ? "显示 —"
                      : parsedTarget.ok && parsedTarget.minor != null
                        ? `${parsedTarget.minor} 分`
                        : "精确到分"}
                  </span>
                </div>
                <Input
                  id={targetId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={targetInput}
                  disabled={busy}
                  placeholder="留空表示未设（—）"
                  aria-invalid={Boolean(fieldErrors.revenueTarget)}
                  aria-describedby={fieldErrors.revenueTarget ? targetErrId : undefined}
                  data-testid="venture-target-input"
                  className={cn("num h-9 max-sm:h-11 text-right text-sm max-md:text-base", fieldErrors.revenueTarget && "border-negative")}
                  onChange={(e) => {
                    setTargetInput(formatYuanTyping(e.target.value));
                    resetIdempotency();
                    if (fieldErrors.revenueTarget || fieldErrors.general) {
                      setFieldErrors((p) => ({ ...p, revenueTarget: undefined, general: undefined }));
                    }
                  }}
                  onBlur={() => {
                    if (parsedTarget.ok && parsedTarget.minor != null) {
                      setTargetInput(formatMinorForInput(parsedTarget.minor));
                    }
                  }}
                />
                {fieldErrors.revenueTarget && (
                  <p id={targetErrId} role="alert" data-testid="venture-target-error" className="text-xs text-negative">
                    {fieldErrors.revenueTarget}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={statusId} className="text-xs font-medium text-foreground">
                  运行状态
                </label>
                <Select
                  value={status}
                  disabled={busy}
                  onValueChange={(v) => {
                    setStatus(v as VentureStatus);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                >
                  <SelectTrigger id={statusId} size="sm" className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11" data-testid="venture-status-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">进行中</SelectItem>
                    <SelectItem value="paused">已暂停</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 产出单位（演示/本地辅助）+ 审计备注 */}
            <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={unitId} className="text-xs font-medium text-foreground">
                  产出单位（可选）
                </label>
                <Input
                  id={unitId}
                  value={outputUnit}
                  disabled={busy}
                  placeholder="期视频 / 个版本 / 篇专栏"
                  data-testid="venture-unit-input"
                  className="h-9 max-sm:h-11 text-sm max-md:text-base"
                  onChange={(e) => {
                    setOutputUnit(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                  }}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                  审计备注（可选）
                </label>
                <Input
                  id={reasonId}
                  value={reason}
                  disabled={busy}
                  placeholder="例如：上调年度目标收入"
                  data-testid="venture-reason-input"
                  className="h-9 max-sm:h-11 text-sm max-md:text-base"
                  onChange={(e) => {
                    setReason(e.target.value);
                    resetIdempotency();
                  }}
                />
              </div>
            </div>

            {/* 自定义图标（可折叠） */}
            <EntityIconPicker
              entityType="venture"
              entityId={venture?.venture_id}
              value={appearance}
              onChange={(next) => {
                setAppearance(next);
                if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
              }}
              previewName={name}
              fallbackIcon={ICONS.venture[kind] ?? Briefcase}
              collapsible
              disabled={busy}
            />

            {/* 备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={notesId} className="text-xs font-medium text-foreground">
                事业说明（可选）
              </label>
              <Textarea
                id={notesId}
                rows={2}
                value={notes}
                disabled={busy}
                placeholder="记录定位、成本分摊原则或阶段目标"
                data-testid="venture-notes-input"
                className="text-sm max-md:text-base"
                onChange={(e) => {
                  setNotes(e.target.value);
                  resetIdempotency();
                  if (fieldErrors.general) setFieldErrors((p) => ({ ...p, general: undefined }));
                }}
              />
            </div>

            {isEdit && venture && <EditDiffPreview diffs={diffs} testId="venture-edit-diff" />}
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
              data-testid="venture-form-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在保存…" : isEdit ? "保存修改" : "创建事业"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
