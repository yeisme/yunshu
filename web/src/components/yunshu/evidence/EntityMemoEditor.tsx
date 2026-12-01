import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { CheckCircle2, ExternalLink, Plus, Save, Tag, X } from "lucide-react";
import type { EntityMemo } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  formatEvidenceError,
  getEntityMemo,
  isRealDataset,
  normalizeEntityMemoInput,
  normalizeMemoTags,
  upsertEntityMemo,
} from "./evidence-service";

export interface EntityMemoDraft {
  tags: string[];
  order_no: string;
  warranty_until: string;
  companion: string;
  location: string;
  external_url: string;
  memo_markdown: string;
}

export const EMPTY_MEMO_DRAFT: EntityMemoDraft = {
  tags: [],
  order_no: "",
  warranty_until: "",
  companion: "",
  location: "",
  external_url: "",
  memo_markdown: "",
};

export function memoToDraft(memo: EntityMemo | null | undefined): EntityMemoDraft {
  if (!memo) return { ...EMPTY_MEMO_DRAFT, tags: [] };
  return {
    tags: [...(memo.tags ?? [])],
    order_no: memo.order_no ?? "",
    warranty_until: memo.warranty_until ?? "",
    companion: memo.companion ?? "",
    location: memo.location ?? "",
    external_url: memo.external_url ?? "",
    memo_markdown: memo.memo_markdown ?? "",
  };
}

export function isMemoDraftEmpty(draft: EntityMemoDraft): boolean {
  return (
    draft.tags.length === 0 &&
    !draft.order_no.trim() &&
    !draft.warranty_until.trim() &&
    !draft.companion.trim() &&
    !draft.location.trim() &&
    !draft.external_url.trim() &&
    !draft.memo_markdown.trim()
  );
}

export interface EntityMemoFieldsProps {
  value: EntityMemoDraft;
  onChange: (next: EntityMemoDraft) => void;
  disabled?: boolean;
  compact?: boolean;
}

/**
 * 纯受控的结构化实体备注表单字段（供独立编辑器与 EntryFormDialog 新建模式复用）。
 */
export function EntityMemoFields({
  value,
  onChange,
  disabled = false,
  compact = false,
}: EntityMemoFieldsProps) {
  const tagInputId = useId();
  const orderId = useId();
  const warrantyId = useId();
  const companionId = useId();
  const locationId = useId();
  const urlId = useId();
  const markdownId = useId();

  const [tagInput, setTagInput] = useState("");

  const addTagFromDraft = () => {
    const cleaned = tagInput.trim().replace(/^#+/, "").trim();
    if (!cleaned) return;
    const nextTags = normalizeMemoTags([...value.tags, cleaned]);
    onChange({ ...value, tags: nextTags });
    setTagInput("");
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addTagFromDraft();
    }
  };

  const removeTag = (tag: string) => {
    onChange({ ...value, tags: value.tags.filter((t) => t !== tag) });
  };

  return (
    <div className="flex flex-col gap-2.5">
      {/* 标签 */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={tagInputId} className="flex items-center gap-1 text-xs font-medium text-foreground">
          <Tag className="size-3 text-muted-foreground" aria-hidden="true" />
          标签
        </label>
        {value.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5" data-testid="memo-tags-list">
            {value.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex min-h-6 items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground"
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => removeTag(tag)}
                  aria-label={`移除标签 ${tag}`}
                  className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <Input
            id={tagInputId}
            type="text"
            value={tagInput}
            disabled={disabled}
            placeholder="输入标签后按回车，如 差旅、质保"
            data-testid="memo-tag-input"
            className="h-8 flex-1 text-base sm:text-xs max-md:h-9"
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={handleTagKeyDown}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !tagInput.trim()}
            data-testid="memo-tag-add-btn"
            onClick={addTagFromDraft}
            className="h-8 shrink-0 text-xs max-md:h-9"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            添加
          </Button>
        </div>
      </div>

      {/* 2列结构化字段 */}
      <div className={cn("grid gap-2.5", compact ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2")}>
        <div className="flex flex-col gap-1">
          <label htmlFor={orderId} className="text-[11px] font-medium text-muted-foreground">
            订单号
          </label>
          <Input
            id={orderId}
            type="text"
            value={value.order_no}
            disabled={disabled}
            placeholder="如 TB2026112700891"
            data-testid="memo-order-no-input"
            className="h-8 text-base sm:text-xs max-md:h-9"
            onChange={(e) => onChange({ ...value, order_no: e.target.value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={warrantyId} className="text-[11px] font-medium text-muted-foreground">
            质保到期
          </label>
          <Input
            id={warrantyId}
            type="date"
            value={value.warranty_until}
            disabled={disabled}
            data-testid="memo-warranty-input"
            className="num h-8 text-base sm:text-xs max-md:h-9"
            onChange={(e) => onChange({ ...value, warranty_until: e.target.value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={companionId} className="text-[11px] font-medium text-muted-foreground">
            同行人
          </label>
          <Input
            id={companionId}
            type="text"
            value={value.companion}
            disabled={disabled}
            placeholder="如 家人、同事"
            data-testid="memo-companion-input"
            className="h-8 text-base sm:text-xs max-md:h-9"
            onChange={(e) => onChange({ ...value, companion: e.target.value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={locationId} className="text-[11px] font-medium text-muted-foreground">
            地点
          </label>
          <Input
            id={locationId}
            type="text"
            value={value.location}
            disabled={disabled}
            placeholder="如 上海静安"
            data-testid="memo-location-input"
            className="h-8 text-base sm:text-xs max-md:h-9"
            onChange={(e) => onChange({ ...value, location: e.target.value })}
          />
        </div>
      </div>

      {/* 参考链接 */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={urlId} className="text-[11px] font-medium text-muted-foreground">
            参考链接
          </label>
          {value.external_url.trim() && /^https?:\/\//i.test(value.external_url.trim()) && (
            <a
              href={value.external_url.trim()}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-6 items-center gap-1 rounded px-1 text-[11px] text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              打开链接
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          )}
        </div>
        <Input
          id={urlId}
          type="url"
          value={value.external_url}
          disabled={disabled}
          placeholder="https://..."
          data-testid="memo-external-url-input"
          className="h-8 text-base sm:text-xs max-md:h-9"
          onChange={(e) => onChange({ ...value, external_url: e.target.value })}
        />
      </div>

      {/* 备注正文 */}
      <div className="flex flex-col gap-1">
        <label htmlFor={markdownId} className="text-[11px] font-medium text-muted-foreground">
          备注正文
        </label>
        <textarea
          id={markdownId}
          rows={compact ? 2 : 3}
          value={value.memo_markdown}
          disabled={disabled}
          placeholder="记录售后条款、分摊说明或消费背景…"
          data-testid="memo-markdown-input"
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:text-xs"
          onChange={(e) => onChange({ ...value, memo_markdown: e.target.value })}
        />
      </div>
    </div>
  );
}

export interface EntityMemoEditorProps {
  entityType: string;
  entityID: string;
  dataset?: string | null;
  initialMemo?: EntityMemo | null;
  onSaved?: (memo: EntityMemo) => void;
  compact?: boolean;
  className?: string;
  testId?: string;
}

/**
 * 持久化实体结构化备注编辑器：
 * - 自动从 Attachments.GetMemo（或演示内存）水合已有标签、订单号、质保、同行人、地点、链接与备注正文
 * - 保存状态通过 aria-live 实时播报
 */
export function EntityMemoEditor({
  entityType,
  entityID,
  dataset,
  initialMemo,
  onSaved,
  compact = false,
  className,
  testId = "entity-memo-editor",
}: EntityMemoEditorProps) {
  const [draft, setDraft] = useState<EntityMemoDraft>(() => memoToDraft(initialMemo));
  const [baseline, setBaseline] = useState<EntityMemoDraft>(() => memoToDraft(initialMemo));
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!entityType || !entityID) return;
    let alive = true;
    setLoading(true);
    setSaveMessage(null);
    setErrorMessage(null);
    getEntityMemo(entityType, entityID, dataset).then(
      (memo) => {
        if (!alive) return;
        const next = memoToDraft(memo);
        setDraft(next);
        setBaseline(next);
        setLoading(false);
      },
      () => {
        if (alive) setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [entityType, entityID, dataset]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const handleSave = async () => {
    if (saving || !entityType || !entityID) return;
    setErrorMessage(null);
    setSaveMessage(null);
    const checked = normalizeEntityMemoInput({
      entity_type: entityType,
      entity_id: entityID,
      tags: draft.tags,
      order_no: draft.order_no,
      warranty_until: draft.warranty_until || undefined,
      companion: draft.companion,
      location: draft.location,
      external_url: draft.external_url,
      memo_markdown: draft.memo_markdown,
    });
    if (!checked.ok) {
      setErrorMessage(checked.error);
      return;
    }

    setSaving(true);
    try {
      const saved = await upsertEntityMemo(checked.value, dataset);
      const next = memoToDraft(saved);
      setDraft(next);
      setBaseline(next);
      setSaveMessage(isRealDataset(dataset) ? "结构化备注已保存" : "已保存至演示内存预览");
      onSaved?.(saved);
    } catch (err) {
      setErrorMessage(formatEvidenceError(err, "保存备注"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid={testId}
      className={cn("flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3", className)}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">结构化标签与备注</span>
        <span className="text-[11px] text-muted-foreground">
          {loading ? "加载中…" : isRealDataset(dataset) ? "可全局检索" : "演示内存预览"}
        </span>
      </div>

      <EntityMemoFields
        value={draft}
        onChange={(next) => {
          setDraft(next);
          if (saveMessage) setSaveMessage(null);
          if (errorMessage) setErrorMessage(null);
        }}
        disabled={loading || saving}
        compact={compact}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div aria-live="polite" aria-atomic="true" className="min-w-0 flex-1 text-xs">
          {errorMessage ? (
            <span role="alert" data-testid={`${testId}-error`} className="text-negative">
              {errorMessage}
            </span>
          ) : saveMessage ? (
            <span data-testid={`${testId}-status`} className="inline-flex items-center gap-1 text-positive">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              {saveMessage}
            </span>
          ) : dirty ? (
            <span className="text-muted-foreground">有未保存的备注修改</span>
          ) : null}
        </div>

        <Button
          type="button"
          size="sm"
          variant={dirty ? "default" : "outline"}
          disabled={loading || saving || !dirty}
          data-testid={`${testId}-save`}
          onClick={() => void handleSave()}
          className="h-8 shrink-0 text-xs max-md:h-9"
        >
          <Save className="size-3.5" aria-hidden="true" />
          {saving ? "保存中…" : "保存备注"}
        </Button>
      </div>
    </div>
  );
}
