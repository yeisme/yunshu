import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Car,
  Clock,
  House,
  Laptop,
  Search,
  ShieldCheck,
  ShoppingBag,
  Wallet,
  AlertCircle,
  ArrowDownLeft,
  ArrowLeftRight,
} from "@/lib/ink-icons";
import { Gamepad2 } from "lucide-react";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryTokens } from "@/lib/category-palette";
import {
  CATEGORY_GROUP_LABEL,
  CATEGORY_ICON_CHOICES,
  CATEGORY_ICON_GROUP_LABELS,
  CATEGORY_KIND_LABEL,
  createCategory,
  generateCategoryIdempotencyKey,
  updateCategory,
  type CategoryGroupTag,
  type CategoryIconGroup,
  type CategoryKind,
  type CategoryQuickPreset,
  type CategoryWriteReceipt,
  type ManagedCategory,
} from "@/lib/categories";
import { parseEntryApiError } from "@/components/yunshu/entry/entry-service";
import { money } from "@/lib/format";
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
  preset?: CategoryQuickPreset | null;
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

const GROUP_OPTIONS: readonly { value: CategoryGroupTag; label: string }[] = [
  { value: "fixed", label: CATEGORY_GROUP_LABEL.fixed },
  { value: "daily", label: CATEGORY_GROUP_LABEL.daily },
  { value: "flexible", label: CATEGORY_GROUP_LABEL.flexible },
  { value: "tools", label: CATEGORY_GROUP_LABEL.tools },
  { value: "income", label: CATEGORY_GROUP_LABEL.income },
] as const;

const ICON_GROUP_GLYPHS: Record<CategoryIconGroup, typeof House> = {
  life: House,
  food_shop: ShoppingBag,
  transport: Car,
  work: Laptop,
  finance: Wallet,
  leisure: Gamepad2,
};

/** 将元字符串严格解析为正整数分（空串返回 null，非法返回 "invalid"） */
function parseBudgetYuanToMinor(raw: string): number | null | "invalid" {
  const s = raw.trim();
  if (!s) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return "invalid";
  const [wholePart, fracPart = ""] = s.split(".");
  const minor = Number(wholePart) * 100 + Number(fracPart.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor <= 0) return "invalid";
  return minor;
}

/**
 * 新建 / 编辑分类居中弹窗（严格遵循 LAYOUT-SYSTEM-V1 size="md" = 448px）。
 * - 支持名称、交易方向、全部 43 枚 Lucide 图标、属性分组、月度参考上限（整数分）与审计备注
 * - 携带固定幂等键 idempotency_key 与 expected_revision（编辑模式）
 * - 静态忙碌态（零转圈），表单校验行内提示
 */
export function CategoryFormDialog({
  mode,
  open,
  category,
  initialKind = "expense",
  preset = null,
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
  const [showAllIcons, setShowAllIcons] = useState(false);
  const [iconGroup, setIconGroup] = useState<CategoryIconGroup | "all">("all");
  const [iconSearch, setIconSearch] = useState("");
  const [groupTag, setGroupTag] = useState<CategoryGroupTag | null>(null);
  const [budgetYuanInput, setBudgetYuanInput] = useState("");
  const [sortOrderInput, setSortOrderInput] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isEdit = mode === "edit";

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      idempotencyKeyRef.current = generateCategoryIdempotencyKey(mode === "edit" ? "update" : "create");
      setNameError(null);
      setBudgetError(null);
      setApiError(null);
      setBusy(false);
      setReason("");
      setShowAllIcons(false);
      setIconGroup("all");
      setIconSearch("");

      if (mode === "edit" && category) {
        setName(category.name);
        setKind(category.kind);
        setIconKey(category.icon_key || "tag");
        setGroupTag(category.group_tag ?? null);
        setBudgetYuanInput(
          category.monthly_budget_minor != null && category.monthly_budget_minor > 0
            ? (category.monthly_budget_minor / 100).toFixed(category.monthly_budget_minor % 100 === 0 ? 0 : 2)
            : "",
        );
        setSortOrderInput(String(category.sort_order));
        setNote(category.note ?? "");
        if (CATEGORY_ICON_CHOICES.findIndex((c) => c.key === category.icon_key) >= 18) {
          setShowAllIcons(true);
        }
      } else {
        const effectiveKind = preset?.kind ?? initialKind;
        const nextOrder =
          existingCategories
            .filter((c) => c.kind === effectiveKind)
            .reduce((m, c) => Math.max(m, c.sort_order), 0) + 1;
        setName(preset?.name ?? "");
        setKind(effectiveKind);
        setIconKey(
          preset?.icon_key ?? (effectiveKind === "income" ? "salary" : effectiveKind === "transfer" ? "bank" : "coffee"),
        );
        setGroupTag(preset?.group_tag ?? (effectiveKind === "income" ? "income" : "flexible"));
        setBudgetYuanInput("");
        setSortOrderInput(String(nextOrder));
        setNote(preset?.note ?? "");
        if (preset && CATEGORY_ICON_CHOICES.findIndex((c) => c.key === preset.icon_key) >= 18) {
          setShowAllIcons(true);
        }
      }
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, mode, category, initialKind, preset, existingCategories]);

  const trimmedName = name.trim();
  const parsedSort = sortOrderInput.trim() === "" ? undefined : Number(sortOrderInput.trim());
  const parsedBudget = parseBudgetYuanToMinor(budgetYuanInput);
  const trimmedNote = note.trim();

  const isDirty = isEdit && category
    ? trimmedName !== category.name ||
      iconKey !== category.icon_key ||
      groupTag !== (category.group_tag ?? null) ||
      (parsedBudget !== "invalid" && parsedBudget !== (category.monthly_budget_minor ?? null)) ||
      (parsedSort != null && Number.isInteger(parsedSort) && parsedSort !== category.sort_order) ||
      trimmedNote !== (category.note ?? "")
    : trimmedName.length > 0;

  const filteredIcons = useMemo(() => {
    const q = iconSearch.trim().toLowerCase();
    return CATEGORY_ICON_CHOICES.filter((c) => {
      if (iconGroup !== "all" && c.group !== iconGroup) return false;
      if (q && !c.label.toLowerCase().includes(q) && !c.key.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [iconGroup, iconSearch]);

  const iconChoices = useMemo(
    () => (showAllIcons || iconGroup !== "all" || iconSearch.trim().length > 0 ? filteredIcons : filteredIcons.slice(0, 18)),
    [showAllIcons, iconGroup, iconSearch, filteredIcons],
  );

  const resetKey = () => {
    idempotencyKeyRef.current = generateCategoryIdempotencyKey(mode === "edit" ? "update" : "create");
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setNameError(null);
    setBudgetError(null);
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
    if (parsedBudget === "invalid") {
      setBudgetError("请输入大于 0 的金额（最多两位小数），留空表示不设上限");
      return;
    }
    if (parsedSort !== undefined && (!Number.isInteger(parsedSort) || parsedSort < 0)) {
      setApiError("排序序号必须为大于等于 0 的整数");
      return;
    }
    if (isEdit && category && !isDirty) {
      setApiError("尚未修改任何属性，请调整后再保存");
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
            monthly_budget_minor: parsedBudget,
            group_tag: groupTag,
            note: trimmedNote,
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
            monthly_budget_minor: parsedBudget,
            group_tag: groupTag,
            note: trimmedNote,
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
  const budgetId = `${idPrefix}-budget`;
  const budgetErrId = `${idPrefix}-budget-err`;
  const sortId = `${idPrefix}-sort`;
  const noteId = `${idPrefix}-note`;
  const reasonId = `${idPrefix}-reason`;

  const availableGroups =
    kind === "income"
      ? GROUP_OPTIONS.filter((g) => g.value === "income")
      : GROUP_OPTIONS.filter((g) => g.value !== "income");

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid={isEdit ? "category-edit-dialog" : "category-create-dialog"}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <CategoryIconBadge categoryId={category?.category_id} iconKey={iconKey} size="sm" />
            {isEdit ? `编辑分类 · ${category?.name ?? ""}` : "新建分类"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isEdit
              ? `修改后会同步更新关联账目与统计图表（第 ${category?.revision ?? 1} 版）。`
              : "新建后即可用于记账表单、批量归类与各类收支图表。"}
          </DialogDescription>
        </DialogHeader>

        {/* 窄屏（底部面板）：表单区撑满面板剩余高度（面板顶部留 1rem、头部与内边距约 10rem），字段在内部滚动，底部操作条吸底 */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
          className="flex max-h-[72vh] flex-col gap-3.5 overflow-y-auto pr-0.5 max-sm:max-h-[calc(100svh-10rem)]"
        >
          {/* 实时图标与色板预览条 */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <CategoryIconBadge categoryId={category?.category_id} iconKey={iconKey} size="md" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {name.trim() || (isEdit ? category?.name : "未命名分类")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {CATEGORY_KIND_LABEL[kind]}
                  {groupTag ? ` · ${CATEGORY_GROUP_LABEL[groupTag]}` : ""}
                </p>
              </div>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">图标与图表色预览</span>
          </div>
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
              placeholder="例如：咖啡茶饮、宠物护理、工资薪金"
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

          {/* 2. 适用方向 + 属性分组 */}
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
                      setGroupTag(opt.value === "income" ? "income" : "flexible");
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
              <p className="text-2xs text-muted-foreground">
                已有分类不可更改收支方向，以免与历史账目方向约束冲突。
              </p>
            )}
          </div>

          {/* 2.5 属性分组 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">消费性质（用于消费结构与弹性拆解）</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="选择分类属性分组">
              {availableGroups.map((opt) => {
                const active = groupTag === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setGroupTag(opt.value);
                      resetKey();
                    }}
                    className={cn(
                      "min-h-8 rounded-md border px-2.5 text-xs transition-colors",
                      active
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. 语义图标选择器（分组过滤 + 搜索 + 展开全部 Lucide 线性图标，零 Emoji） */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">分类图标</span>
              {iconGroup === "all" && iconSearch.trim() === "" && (
                <button
                  type="button"
                  onClick={() => setShowAllIcons((v) => !v)}
                  className="text-2xs font-medium text-info-text hover:underline"
                >
                  {showAllIcons ? "收起图标" : `展开全部 ${CATEGORY_ICON_CHOICES.length} 枚`}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setIconGroup("all")}
                className={cn(
                  "rounded-md px-2 py-0.5 text-2xs transition-colors",
                  iconGroup === "all" ? "bg-primary/12 font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                全部
              </button>
              {(Object.entries(CATEGORY_ICON_GROUP_LABELS) as [CategoryIconGroup, string][]).map(([gk, gl]) => {
                const GroupIcon = ICON_GROUP_GLYPHS[gk];
                return (
                  <button
                    key={gk}
                    type="button"
                    onClick={() => setIconGroup(gk)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-2xs transition-colors",
                      iconGroup === gk ? "bg-primary/12 font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <GroupIcon className="size-3" strokeWidth={1.75} aria-hidden="true" />
                    {gl}
                  </button>
                );
              })}
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                value={iconSearch}
                onChange={(e) => setIconSearch(e.target.value)}
                placeholder="按用途或关键词搜索图标（如：咖啡、药、服务器）…"
                aria-label="搜索分类图标"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div
              role="radiogroup"
              aria-label="选择分类图标"
              className="grid max-h-44 grid-cols-6 gap-1.5 overflow-y-auto rounded-lg border border-border bg-muted/20 p-2"
            >
              {iconChoices.length === 0 ? (
                <span className="col-span-6 py-4 text-center text-xs text-muted-foreground">未找到匹配图标</span>
              ) : (
                iconChoices.map((choice) => {
                  const Icon = choice.icon;
                  const active = iconKey === choice.key;
                  const tone = resolveCategoryTokens(category?.category_id, choice.key);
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
                      style={
                        active
                          ? {
                              backgroundColor: tone.bg,
                              borderColor: tone.color,
                              color: tone.color,
                            }
                          : undefined
                      }
                      className={cn(
                        "flex min-h-9 items-center justify-center rounded-md border transition-colors",
                        active
                          ? "font-medium"
                          : "border-transparent bg-card text-muted-foreground hover:border-border hover:text-foreground",
                      )}
                    >
                      <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* 4. 月度参考上限（元，整数分存储）与排序 */}
          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={budgetId} className="text-xs font-medium text-foreground">
                月度参考上限（元 · 选填）
              </label>
              <Input
                id={budgetId}
                inputMode="decimal"
                value={budgetYuanInput}
                placeholder="留空表示不设上限（显示 —）"
                aria-invalid={budgetError != null}
                aria-describedby={budgetError ? budgetErrId : undefined}
                data-testid="category-budget-input"
                onChange={(e) => {
                  setBudgetYuanInput(e.target.value);
                  setBudgetError(null);
                  resetKey();
                }}
                className="num"
              />
              {budgetError && (
                <p id={budgetErrId} role="alert" className="text-xs text-negative">
                  {budgetError}
                </p>
              )}
            </div>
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
          </div>

          {/* 5. 口径说明与审计备注 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                归类范围说明（选填）
              </label>
              <Input
                id={noteId}
                value={note}
                placeholder="例如：外卖、聚餐与咖啡"
                onChange={(e) => {
                  setNote(e.target.value);
                  resetKey();
                }}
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
                {parsedBudget !== "invalid" && parsedBudget !== (category.monthly_budget_minor ?? null)
                  ? ` · 上限 ${parsedBudget != null ? money(parsedBudget) : "清除"}`
                  : ""}
                {parsedSort != null && parsedSort !== category.sort_order ? ` · 排序 #${category.sort_order}→#${parsedSort}` : ""}
                {" · 提交后升至第 "}
                {category.revision + 1} 版
              </span>
            </div>
          )}

          {/* 窄屏：操作条吸在表单滚动区底部（取消在左、确认在右，拇指区一眼可见），不用滚到最底才找得到提交按钮 */}
          <DialogFooter className="pt-1 max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:flex-row max-sm:border-t max-sm:border-border max-sm:bg-popover max-sm:pt-3 max-sm:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onClose}
              className="max-sm:h-10 max-sm:flex-1"
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy}
              aria-busy={busy}
              data-testid="category-form-submit"
              className="max-sm:h-10 max-sm:flex-1"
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
