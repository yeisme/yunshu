import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { AlertTriangle, Clock, PenLine, Play, Plus, Tags } from "lucide-react";
import {
  Rules,
  type ClassificationRulePreviewResult,
  type ClassificationRuleSnapshot,
  type ClassificationRuleWriteRequest,
  type ClassificationRuleWriteResult,
} from "@/mygo";
import { isPreview } from "@/lib/go-rpc";
import type { ManagedCategory } from "@/lib/categories";
import { mmdd, money } from "@/lib/format";
import {
  buildRuleIdempotencyKey,
  DEMO_READONLY_RULE_HINT,
  isReadOnlyDemoRulesMode,
  MATCHER_TYPE_OPTIONS,
  matcherTypeLabel,
  summarizeRuleConflicts,
  validateRuleInput,
  type RuleMatcherType,
  type RuleValidationFieldErrors,
} from "@/lib/rules";
import { parseDomainApiError, type ParsedDomainError } from "@/components/yunshu/shared/form-utils";
import { AuditEditNotice, DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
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

export interface RuleFormPrefill {
  matcher_type?: RuleMatcherType;
  matcher_value?: string;
  category_id?: string;
  priority?: number;
  enabled?: boolean;
}

export interface RuleFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  rule?: ClassificationRuleSnapshot | null;
  prefill?: RuleFormPrefill | null;
  categories: ManagedCategory[];
  dataset?: string;
  onClose: () => void;
  onSaved: (result: ClassificationRuleWriteResult, summaryText: string) => void;
  onRefreshRequested?: () => void;
}

/**
 * 新建 / 编辑持久化归类规则居中弹窗（size="md" 448px，支持内置实时试跑预览）。
 * - 校验 matcher_value 非空、priority 为非负整数，失败行内提示
 * - 内置「试跑影响预览」调用 Rules.previewRule，展示命中总笔数、将改写笔数、同级冲突与最多 8 条样本
 * - 非预览模式的 demo 数据集展示只读提示并禁用写入提交，禁止静默吞错
 */
export function RuleFormDialog({
  mode,
  open,
  rule,
  prefill,
  categories,
  dataset,
  onClose,
  onSaved,
  onRefreshRequested,
}: RuleFormDialogProps) {
  const idPrefix = useId();
  const valueInputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);
  const previewSeqRef = useRef(0);
  const idempotencyKeyRef = useRef("");

  const activeCategories = useMemo(
    () => categories.filter((c) => c.status === "active"),
    [categories],
  );
  const defaultCategoryId = useMemo(
    () => activeCategories.find((c) => c.category_id === "cat_food")?.category_id ?? activeCategories[0]?.category_id ?? "",
    [activeCategories],
  );

  const [matcherType, setMatcherType] = useState<RuleMatcherType>("merchant_exact");
  const [matcherValue, setMatcherValue] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [priorityInput, setPriorityInput] = useState("100");
  const [enabled, setEnabled] = useState(true);
  const [reason, setReason] = useState("");
  const [fieldErrors, setFieldErrors] = useState<RuleValidationFieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<ParsedDomainError | null>(null);
  const [previewResult, setPreviewResult] = useState<ClassificationRulePreviewResult | null>(null);

  const isEdit = mode === "edit";
  const readOnlyDemo = isReadOnlyDemoRulesMode(dataset, isPreview());

  const selectableCategories = useMemo(() => {
    const list = [...activeCategories];
    if (isEdit && rule && rule.category_id && !list.some((c) => c.category_id === rule.category_id)) {
      list.push({
        category_id: rule.category_id,
        name: rule.category_name || rule.category_id,
        kind: (rule.category_kind === "income" || rule.category_kind === "transfer" ? rule.category_kind : "expense"),
        is_system: false,
        sort_order: 999,
        icon_key: "tag",
        group_tag: null,
        monthly_budget_minor: null,
        status: "active",
        revision: 1,
        updated_at: rule.updated_at,
      });
    }
    return list;
  }, [activeCategories, isEdit, rule]);

  const categoryNameMap = useMemo(
    () => new Map(selectableCategories.map((c) => [c.category_id, c.name])),
    [selectableCategories],
  );

  const resetIdempotency = () => {
    idempotencyKeyRef.current = "";
  };

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      idempotencyKeyRef.current = "";
      setFieldErrors({});
      setApiError(null);
      setPreviewError(null);
      setPreviewResult(null);
      setPreviewLoading(false);
      setBusy(false);
      busyRef.current = false;
      setReason("");

      if (mode === "edit" && rule) {
        const nextType: RuleMatcherType =
          rule.matcher_type === "merchant_contains" || rule.matcher_type === "source_exact"
            ? rule.matcher_type
            : "merchant_exact";
        setMatcherType(nextType);
        setMatcherValue(rule.matcher_value);
        setCategoryId(rule.category_id);
        setPriorityInput(String(rule.priority));
        setEnabled(rule.enabled);
      } else {
        setMatcherType(prefill?.matcher_type ?? "merchant_exact");
        setMatcherValue(prefill?.matcher_value ?? "");
        setCategoryId(prefill?.category_id || defaultCategoryId);
        setPriorityInput(String(prefill?.priority ?? 100));
        setEnabled(prefill?.enabled ?? true);
      }
      setTimeout(() => valueInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, rule, prefill, defaultCategoryId]);

  const runPreview = useCallback(
    async (explicit: boolean) => {
      const check = validateRuleInput({
        matcher_type: matcherType,
        matcher_value: matcherValue,
        category_id: categoryId,
        priority: priorityInput,
        enabled,
      });
      if (!check.ok) {
        if (explicit) {
          setFieldErrors(check.errors);
        }
        setPreviewError(null);
        setPreviewResult(null);
        return;
      }

      const seq = ++previewSeqRef.current;
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const res = await Rules.previewRule({
          ...(isEdit && rule ? { rule_id: rule.rule_id } : {}),
          matcher_type: check.normalized.matcher_type,
          matcher_value: check.normalized.matcher_value,
          category_id: check.normalized.category_id,
          priority: check.normalized.priority,
        });
        if (seq !== previewSeqRef.current) return;
        setPreviewResult(res);
      } catch (err) {
        if (seq !== previewSeqRef.current) return;
        setPreviewResult(null);
        setPreviewError(parseDomainApiError(err));
      } finally {
        if (seq === previewSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [matcherType, matcherValue, categoryId, priorityInput, enabled, isEdit, rule],
  );

  useEffect(() => {
    if (!open) return;
    const check = validateRuleInput({
      matcher_type: matcherType,
      matcher_value: matcherValue,
      category_id: categoryId,
      priority: priorityInput,
      enabled,
    });
    if (!check.ok) {
      previewSeqRef.current += 1;
      setPreviewLoading(false);
      setPreviewResult(null);
      setPreviewError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void runPreview(false);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [open, matcherType, matcherValue, categoryId, priorityInput, enabled, runPreview]);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const submit = async () => {
    if (busyRef.current || busy) return;
    setApiError(null);
    const check = validateRuleInput({
      matcher_type: matcherType,
      matcher_value: matcherValue,
      category_id: categoryId,
      priority: priorityInput,
      enabled,
    });
    if (!check.ok) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    if (readOnlyDemo) {
      setApiError({
        code: "YUNSHU_PERMISSION_DENIED",
        message: DEMO_READONLY_RULE_HINT,
        isRevisionConflict: false,
        isPermissionDenied: true,
        isShareExceeded: false,
        retryable: false,
      });
      return;
    }
    setBusy(true);
    busyRef.current = true;

    const action = isEdit ? "update" : "create";
    const trimmedReason = reason.trim();
    const req: ClassificationRuleWriteRequest = {
      idempotency_key: "",
      ...(isEdit && rule ? { expected_revision: rule.revision } : {}),
      matcher_type: check.normalized.matcher_type,
      matcher_value: check.normalized.matcher_value,
      category_id: check.normalized.category_id,
      priority: check.normalized.priority,
      enabled: check.normalized.enabled,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    };
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = buildRuleIdempotencyKey(action, {
        ...req,
        ...(isEdit && rule ? { rule_id: rule.rule_id } : {}),
      });
    }
    req.idempotency_key = idempotencyKeyRef.current;

    try {
      if (!isEdit) {
        const res = await Rules.createRule(req);
        const catLabel = categoryNameMap.get(res.rule.category_id) ?? res.rule.category_name ?? res.rule.category_id;
        onSaved(
          res,
          `已创建规则「${res.rule.matcher_value} → ${catLabel}」（审计 ${res.audit_id}）`,
        );
        onClose();
      } else if (rule) {
        const res = await Rules.updateRule(rule.rule_id, req);
        const catLabel = categoryNameMap.get(res.rule.category_id) ?? res.rule.category_name ?? res.rule.category_id;
        onSaved(
          res,
          `已更新规则「${res.rule.matcher_value} → ${catLabel}」（第 ${res.revision} 版 · 审计 ${res.audit_id}）`,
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

  const currentMatcherMeta = MATCHER_TYPE_OPTIONS.find((o) => o.value === matcherType) ?? MATCHER_TYPE_OPTIONS[0]!;
  const conflictSummary = previewResult ? summarizeRuleConflicts(previewResult) : null;
  const targetCategoryLabel = categoryNameMap.get(categoryId) ?? previewResult?.category_name ?? categoryId;

  const typeId = `${idPrefix}-type`;
  const valueId = `${idPrefix}-value`;
  const valueErrId = `${idPrefix}-value-err`;
  const catId = `${idPrefix}-cat`;
  const catErrId = `${idPrefix}-cat-err`;
  const priorityId = `${idPrefix}-priority`;
  const priorityErrId = `${idPrefix}-priority-err`;
  const enabledId = `${idPrefix}-enabled`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy}
        data-testid={isEdit ? "rule-edit-dialog" : "rule-create-dialog"}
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
        <DialogHeader className="border-b border-border px-6 py-4">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Plus className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑归类规则 · ${rule?.matcher_value ?? ""}` : "新建持久化归类规则"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? "修改匹配条件、目标分类或优先级，保存后写入本地规则并记录变更历史。"
              : "支持商户精确、商户包含与来源精确规则；保存前可先试跑影响预览。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
            {readOnlyDemo && (
              <div
                role="status"
                data-testid="rule-demo-readonly-notice"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs text-warning"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{DEMO_READONLY_RULE_HINT}</span>
              </div>
            )}

            {isEdit && rule && (
              <AuditEditNotice
                entityLabel="归类规则"
                revision={rule.revision}
                testId="rule-edit-audit-notice"
              />
            )}

            <DomainApiErrorAlert
              error={apiError}
              testId="rule-form-api-error"
              onRefresh={
                onRefreshRequested
                  ? () => {
                      onRefreshRequested();
                      onClose();
                    }
                  : undefined
              }
            />

            {/* 匹配类型 + 优先级 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={typeId} className="text-xs font-medium text-foreground">
                  匹配类型<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Select
                  value={matcherType}
                  disabled={busy}
                  onValueChange={(v) => {
                    setMatcherType(v as RuleMatcherType);
                    resetIdempotency();
                    setFieldErrors((p) => ({ ...p, matcher_type: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={typeId}
                    size="sm"
                    className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
                    data-testid="rule-matcher-type-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MATCHER_TYPE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.matcher_type && (
                  <p role="alert" className="text-xs text-negative">
                    {fieldErrors.matcher_type}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={priorityId} className="text-xs font-medium text-foreground">
                  优先级（越小越优先）<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={priorityId}
                  inputMode="numeric"
                  value={priorityInput}
                  disabled={busy}
                  placeholder="例如：100"
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.priority)}
                  aria-describedby={fieldErrors.priority ? priorityErrId : undefined}
                  data-testid="rule-priority-input"
                  className={cn("num h-9 max-sm:h-11 md:text-sm", fieldErrors.priority && "border-negative")}
                  onChange={(e) => {
                    setPriorityInput(e.target.value);
                    resetIdempotency();
                    if (fieldErrors.priority) setFieldErrors((p) => ({ ...p, priority: undefined }));
                  }}
                />
                {fieldErrors.priority && (
                  <p id={priorityErrId} role="alert" data-testid="rule-priority-error" className="text-xs text-negative">
                    {fieldErrors.priority}
                  </p>
                )}
              </div>
            </div>

            {/* 匹配值 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={valueId} className="text-xs font-medium text-foreground">
                匹配值<span className="text-negative" aria-hidden="true"> *</span>
              </label>
              <Input
                ref={valueInputRef}
                id={valueId}
                value={matcherValue}
                maxLength={200}
                disabled={busy}
                placeholder={currentMatcherMeta.placeholder}
                aria-required="true"
                aria-invalid={Boolean(fieldErrors.matcher_value)}
                aria-describedby={fieldErrors.matcher_value ? valueErrId : undefined}
                data-testid="rule-matcher-value-input"
                className={cn("h-9 max-sm:h-11 md:text-sm", fieldErrors.matcher_value && "border-negative")}
                onChange={(e) => {
                  setMatcherValue(e.target.value);
                  resetIdempotency();
                  if (fieldErrors.matcher_value) setFieldErrors((p) => ({ ...p, matcher_value: undefined }));
                }}
              />
              <p className="text-[11px] text-muted-foreground">{currentMatcherMeta.hint}</p>
              {fieldErrors.matcher_value && (
                <p id={valueErrId} role="alert" data-testid="rule-matcher-value-error" className="text-xs text-negative">
                  {fieldErrors.matcher_value}
                </p>
              )}
            </div>

            {/* 目标分类 + 启用开关 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={catId} className="text-xs font-medium text-foreground">
                  目标分类<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Select
                  value={categoryId}
                  disabled={busy || selectableCategories.length === 0}
                  onValueChange={(v) => {
                    setCategoryId(v);
                    resetIdempotency();
                    if (fieldErrors.category_id) setFieldErrors((p) => ({ ...p, category_id: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={catId}
                    size="sm"
                    aria-invalid={Boolean(fieldErrors.category_id)}
                    aria-describedby={fieldErrors.category_id ? catErrId : undefined}
                    className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
                    data-testid="rule-category-select"
                  >
                    <SelectValue placeholder="请选择目标分类" />
                  </SelectTrigger>
                  <SelectContent>
                    {selectableCategories.map((c) => (
                      <SelectItem key={c.category_id} value={c.category_id}>
                        <span className="inline-flex items-center gap-1.5">
                          <CategoryIconBadge categoryId={c.category_id} iconKey={c.icon_key} size="xs" />
                          <span>{c.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.category_id && (
                  <p id={catErrId} role="alert" data-testid="rule-category-error" className="text-xs text-negative">
                    {fieldErrors.category_id}
                  </p>
                )}
              </div>

              <div className="flex items-end pb-1">
                <label
                  htmlFor={enabledId}
                  className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground max-sm:min-h-11"
                >
                  <span>启用规则</span>
                  <Switch
                    id={enabledId}
                    checked={enabled}
                    disabled={busy}
                    data-testid="rule-enabled-switch"
                    onCheckedChange={(checked) => {
                      setEnabled(checked);
                      resetIdempotency();
                    }}
                  />
                </label>
              </div>
            </div>

            {/* 审计备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                审计备注（可选）
              </label>
              <Input
                id={reasonId}
                value={reason}
                disabled={busy}
                placeholder="例如：统一归类日常通勤订单"
                data-testid="rule-reason-input"
                className="h-9 max-sm:h-11 md:text-sm"
                onChange={(e) => {
                  setReason(e.target.value);
                  resetIdempotency();
                }}
              />
            </div>

            {/* 实时试跑预览面板 */}
            <section
              aria-label="规则影响试跑预览"
              data-testid="rule-preview-panel"
              className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Tags className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  实时影响试跑
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="max-md:h-9"
                  disabled={busy || previewLoading}
                  data-testid="rule-preview-btn"
                  onClick={() => void runPreview(true)}
                >
                  {previewLoading ? (
                    <Clock className="size-3" aria-hidden="true" />
                  ) : (
                    <Play className="size-3" aria-hidden="true" />
                  )}
                  {previewLoading ? "正在试跑…" : "试跑影响预览"}
                </Button>
              </div>

              {previewError && (
                <DomainApiErrorAlert error={previewError} testId="rule-preview-error" />
              )}

              {previewLoading && !previewResult ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                  正在试跑规则影响…
                </p>
              ) : previewResult ? (
                <>
                  <div className="grid grid-cols-3 divide-x divide-border rounded-md border border-border bg-card text-center">
                    <div className="flex flex-col gap-0.5 px-2 py-2">
                      <span className="text-[11px] text-muted-foreground">命中流水</span>
                      <span className="num text-sm font-semibold text-foreground" data-testid="rule-preview-matched">
                        {previewResult.matched_total} 笔
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 px-2 py-2">
                      <span className="text-[11px] text-muted-foreground">将改写待确认</span>
                      <span className="num text-sm font-semibold text-foreground" data-testid="rule-preview-rewrite">
                        {previewResult.pending_rewrite} 笔
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 px-2 py-2">
                      <span className="text-[11px] text-muted-foreground">同级冲突</span>
                      <span
                        className={cn(
                          "num text-sm font-semibold",
                          previewResult.conflict_entry_count > 0 ? "text-warning" : "text-foreground",
                        )}
                        data-testid="rule-preview-conflicts"
                      >
                        {previewResult.conflict_entry_count} 笔
                      </span>
                    </div>
                  </div>

                  {conflictSummary?.hasConflict && (
                    <div
                      role="status"
                      data-testid="rule-preview-conflict-alert"
                      className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning"
                    >
                      <span className="flex items-center gap-1.5 font-medium">
                        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                        {conflictSummary.headline}
                      </span>
                      {conflictSummary.peerLabels.length > 0 && (
                        <ul className="flex flex-col gap-0.5 pl-5 text-[11px] text-foreground">
                          {conflictSummary.peerLabels.map((label) => (
                            <li key={label}>{label}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {previewResult.samples.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      当前账本暂无命中该条件的样本流水；保存后仍会对后续导入/记账生效。
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        样本命中明细（最多 8 条）
                      </span>
                      <ul className="divide-y divide-border rounded-md border border-border bg-card">
                        {previewResult.samples.slice(0, 8).map((s) => (
                          <li
                            key={s.entry_id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="num shrink-0 text-[11px] text-muted-foreground">
                                  {mmdd(s.business_date)}
                                </span>
                                <span className="truncate font-medium text-foreground">
                                  {s.merchant_name || s.source_id}
                                </span>
                              </div>
                              <p className="truncate text-[11px] text-muted-foreground">
                                {s.current_category_name || "未归类"} → {targetCategoryLabel}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="num text-xs font-medium text-foreground">
                                {money(s.amount_minor, s.currency)}
                              </span>
                              <Badge
                                variant="outline"
                                className={cn(
                                  "h-5 px-1.5 text-[11px] font-normal",
                                  s.conflict
                                    ? "border-warning/40 bg-warning-bg text-warning"
                                    : s.will_rewrite
                                      ? "border-positive/35 bg-positive-bg text-positive"
                                      : "text-muted-foreground",
                                )}
                              >
                                {s.conflict ? "冲突跳过" : s.will_rewrite ? "将改写" : "保持"}
                              </Badge>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  填写匹配值与目标分类后自动试跑，也可点击右上角「试跑影响预览」立即检查命中笔数与冲突。
                </p>
              )}
            </section>
          </div>

          <DialogFooter className="border-t border-border px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              onClick={handleClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              aria-busy={busy}
              data-testid="rule-form-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在保存…" : isEdit ? "保存修改" : "保存规则"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { matcherTypeLabel };
