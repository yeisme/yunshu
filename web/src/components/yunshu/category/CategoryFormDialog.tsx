import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Clock, PenLine, Plus, ShieldCheck } from "lucide-react";
import {
  CATEGORY_ICON_CHOICES,
  CATEGORY_KIND_LABEL,
  createCategory,
  generateCategoryIdempotencyKey,
  updateCategory,
  type CategoryKind,
  type CategoryWriteReceipt,
  type ManagedCategory,
} from "@/lib/categories";
import { parseEntryApiError } from "@/components/yunshu/entry/entry-service";
import { cn } from "@/lib/utils";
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

export interface CategoryFormDialogProps {
  mode: "create" | "edit";
  open: boolean;
  category?: ManagedCategory | null;
  initialKind?: CategoryKind;
  existingCategories: ManagedCategory[];
  dataset?: string;
  onClose: () => void;
  onSaved: (receipt: CategoryWriteReceipt, message: string) => void;
}

const KIND_OPTIONS: readonly { value: CategoryKind; label: string; icon: typeof ArrowUpRight }[] = [
  { value: "expense", label: "支出", icon: ArrowUpRight },
  { value: "income", label: "收入", icon: ArrowDownLeft },
  { value: "transfer", label: "转账", icon: ArrowLeftRight },
] as const;

/**
 * 新建 / 编辑分类居中弹窗（严格遵循 LAYOUT-SYSTEM-V1 size="md" = 448px）。
 * - 携带固定幂等键 idempotency_key 与 expected_revision（编辑模式）
 * - 图标严格使用 Lucide 线性图标，零 Emoji
 * - 静态忙碌态（禁止转圈动画），表单校验行内提示
 */
export function CategoryFormDialog({
  mode,
  open,
  category,
  initialKind = "expense",
  existingCategories,
  dataset,
  onClose,
  onSaved,
}: CategoryFormDialogProps) {
  const idPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef("");
  const wasOpenRef = useRef(false);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<CategoryKind>("expense");
  const [iconKey, setIconKey] = useState("tag");
  const [sortOrderInput, setSortOrderInput] = useState("");
  const [reason, setReason] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isEdit = mode === "edit";

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      idempotencyKeyRef.current = generateCategoryIdempotencyKey(mode === "edit" ? "update" : "create");
      setNameError(null);
      setApiError(null);
      setBusy(false);
      setReason("");
      if (mode === "edit" && category) {
        setName(category.name);
        setKind(category.kind);
        setIconKey(category.icon_key || "tag");
        setSortOrderInput(String(category.sort_order));
      } else {
        const nextOrder =
          existingCategories
            .filter((c) => c.kind === initialKind)
            .reduce((m, c) => Math.max(m, c.sort_order), 0) + 1;
        setName("");
        setKind(initialKind);
        setIconKey(initialKind === "income" ? "salary" : initialKind === "transfer" ? "bank" : "coffee");
        setSortOrderInput(String(nextOrder));
      }
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, category, initialKind, existingCategories]);

  const trimmedName = name.trim();
  const parsedSort = sortOrderInput.trim() === "" ? undefined : Number(sortOrderInput.trim());
  const isDirty = isEdit && category
    ? trimmedName !== category.name ||
      iconKey !== category.icon_key ||
      (parsedSort != null && Number.isInteger(parsedSort) && parsedSort !== category.sort_order)
    : trimmedName.length > 0;

  const iconChoices = useMemo(() => CATEGORY_ICON_CHOICES.slice(0, 24), []);

  const resetKey = () => {
    idempotencyKeyRef.current = generateCategoryIdempotencyKey(mode === "edit" ? "update" : "create");
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setNameError(null);
    setApiError(null);

    if (!trimmedName) {
      setNameError("请输入分类名称（1–64 字）");
      return;
    }
    if (Array.from(trimmedName).length > 64) {
      setNameError("分类名称不能超过 64 个字符");
      return;
    }
    const dup = existingCategories.find(
      (c) =>
        c.name.trim().toLowerCase() === trimmedName.toLowerCase() &&
        (!isEdit || c.category_id !== category?.category_id),
    );
    if (dup) {
      setNameError(`已存在同名分类「${dup.name}」`);
      return;
    }
    if (parsedSort !== undefined && (!Number.isInteger(parsedSort) || parsedSort < 0)) {
      setApiError("排序序号必须为大于等于 0 的整数");
      return;
    }
    if (isEdit && category && !isDirty) {
      setApiError("尚未修改任何属性，请调整名称、排序或图标后再保存");
      return;
    }

    setBusy(true);
    try {
      if (!idempotencyKeyRef.current) resetKey();
      if (isEdit && category) {
        const receipt = await updateCategory(
          category.category_id,
          {
            idempotency_key: idempotencyKeyRef.current,
            expected_revision: category.revision,
            name: trimmedName,
            sort_order: parsedSort,
            icon_key: iconKey,
            reason: reason.trim() || undefined,
          },
          { dataset },
        );
        onSaved(receipt, `已更新分类「${receipt.category.name}」（第 ${receipt.revision} 版 · 审计 ${receipt.audit_id}）`);
        onClose();
      } else {
        const receipt = await createCategory(
          {
            idempotency_key: idempotencyKeyRef.current,
            name: trimmedName,
            kind,
            sort_order: parsedSort,
            icon_key: iconKey,
            reason: reason.trim() || undefined,
          },
          { dataset },
        );
        onSaved(
          receipt,
          `已新建${CATEGORY_KIND_LABEL[receipt.category.kind]}分类「${receipt.category.name}」（审计 ${receipt.audit_id}）`,
        );
        onClose();
      }
    } catch (err) {
      setApiError(parseEntryApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const nameId = `${idPrefix}-name`;
  const nameErrId = `${idPrefix}-name-err`;
  const sortId = `${idPrefix}-sort`;
  const reasonId = `${idPrefix}-reason`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "category-edit-dialog" : "category-create-dialog"}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {isEdit ? (
              <PenLine className="size-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Plus className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {isEdit ? `编辑分类 · ${category?.name ?? ""}` : "新建分类"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? `修改将同步更新所有关联账目与图表显示，并写入哈希链审计日志（当前第 ${category?.revision ?? 1} 版）。`
              : "新建分类立即生效于记账表单、批量归类与全部统计图表，并留存审计记录。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-4">
          {apiError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg p-3 text-xs text-negative"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{apiError}</span>
            </div>
          )}

          {/* 1. 名称 */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-xs font-medium text-foreground">
              分类名称
            </label>
            <Input
              ref={nameInputRef}
              id={nameId}
              value={name}
              maxLength={64}
              placeholder="例如：咖啡茶饮、宠物护理、兼职稿费"
              aria-invalid={nameError != null}
              aria-describedby={nameError ? nameErrId : undefined}
              data-testid="category-name-input"
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
                resetKey();
              }}
            />
            {nameError && (
              <p id={nameErrId} role="alert" className="text-xs text-negative">
                {nameError}
              </p>
            )}
          </div>

          {/* 2. 适用方向 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">适用交易方向</span>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="适用交易方向">
              {KIND_OPTIONS.map((opt) => {
                const active = kind === opt.value;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={isEdit || busy}
                    data-testid={`category-kind-${opt.value}`}
                    onClick={() => {
                      setKind(opt.value);
                      resetKey();
                      const nextOrder =
                        existingCategories
                          .filter((c) => c.kind === opt.value)
                          .reduce((m, c) => Math.max(m, c.sort_order), 0) + 1;
                      setSortOrderInput(String(nextOrder));
                    }}
                    className={cn(
                      "flex min-h-9 items-center justify-center gap-1.5 rounded-lg border text-xs transition-colors",
                      active
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      isEdit && "cursor-not-allowed opacity-60",
                    )}
                  >
                    <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {isEdit && (
              <p className="text-[11px] text-muted-foreground">
                已有分类不可更改收支方向，以免与历史账目方向约束冲突。
              </p>
            )}
          </div>

          {/* 3. 语义图标选择器（纯 Lucide 线性图标，零 Emoji） */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">分类图标</span>
            <div
              role="radiogroup"
              aria-label="选择分类图标"
              className="grid grid-cols-6 gap-1.5 rounded-lg border border-border bg-muted/20 p-2"
            >
              {iconChoices.map((choice) => {
                const Icon = choice.icon;
                const active = iconKey === choice.key;
                return (
                  <button
                    key={choice.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={choice.label}
                    title={choice.label}
                    onClick={() => {
                      setIconKey(choice.key);
                      resetKey();
                    }}
                    className={cn(
                      "flex min-h-9 items-center justify-center rounded-md border transition-colors",
                      active
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-transparent bg-card text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. 排序与变更说明 */}
          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={sortId} className="text-xs font-medium text-foreground">
                显示排序
              </label>
              <Input
                id={sortId}
                type="number"
                min={0}
                value={sortOrderInput}
                onChange={(e) => {
                  setSortOrderInput(e.target.value);
                  resetKey();
                }}
                className="num"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reasonId} className="text-xs font-medium text-foreground">
                审计备注（选填）
              </label>
              <Input
                id={reasonId}
                value={reason}
                placeholder="例如：拆分咖啡支出便于统计"
                onChange={(e) => {
                  setReason(e.target.value);
                  resetKey();
                }}
              />
            </div>
          </div>

          {/* 编辑模式修改对照 */}
          {isEdit && category && isDirty && (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 shrink-0 text-info-text" aria-hidden="true" />
              <span className="truncate">
                {trimmedName !== category.name ? `「${category.name}」→「${trimmedName}」` : `分类「${category.name}」`}
                {parsedSort != null && parsedSort !== category.sort_order ? ` · 排序 #${category.sort_order}→#${parsedSort}` : ""}
                {" · 提交后升至第 "}
                {category.revision + 1} 版
              </span>
            </div>
          )}

          <DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy}
              aria-busy={busy}
              data-testid="category-form-submit"
            >
              {busy ? (
                <>
                  <Clock className="size-3.5" aria-hidden="true" />
                  正在保存…
                </>
              ) : isEdit ? (
                "保存修改"
              ) : (
                "创建分类"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
