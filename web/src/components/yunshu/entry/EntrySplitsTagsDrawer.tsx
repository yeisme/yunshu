import { useEffect, useState, type FormEvent } from "react";
import { Hash, Plus, Split, Trash2, Users } from "lucide-react";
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
import { useCategories } from "@/lib/categories";
import { useWorkspace } from "@/lib/go";
import { money } from "@/lib/format";
import { parseDisplayAmountToMinor } from "@/components/yunshu/balance/balance-service";
import { generateDomainIdempotencyKey, parseDomainApiError, type ParsedDomainError } from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { cn } from "@/lib/utils";

interface SplitDraftRow {
  key: string;
  categoryId: string;
  amountStr: string;
  note: string;
  isAA: boolean;
  counterparty: string;
}

export interface EntrySplitsTagsDrawerProps {
  open: boolean;
  entryId: string;
  entryTitle: string;
  totalAmountMinor: number;
  currency: string;
  direction: string;
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

/**
 * M3 单笔多分类拆分、AA 代付应收标记与自由标签编辑弹窗（对齐 spec/CONTRACT-V2.md §3.3）
 * - 强校验各子项金额之和严格等于主流水金额（整数分）；
 * - 支持一键「均分 2 人 AA」自动把另一半标记为应收待回款；
 * - 支持多标签勾选与随手新建自由标签。
 */
export function EntrySplitsTagsDrawer({
  open,
  entryId,
  entryTitle,
  totalAmountMinor,
  currency,
  direction,
  onClose,
  onSuccess,
}: EntrySplitsTagsDrawerProps) {
  const { info } = useWorkspace();
  const { activeCategories } = useCategories(info?.dataset);
  const eligibleCategories = activeCategories.filter(
    (c) => (direction === "income" ? c.kind === "income" : c.kind === "expense"),
  );

  const [splits, setSplits] = useState<SplitDraftRow[]>([]);
  const [allTags, setAllTags] = useState<Array<{ tag_id: string; name: string }>>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [newTagName, setNewTagName] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormErr(null);
    setApiError(null);
    setBusy(false);

    let active = true;
    void (async () => {
      try {
        const mod = (await import("@/mygo")) as unknown as {
          Ledger?: {
            listEntrySplits?: (id: string) => Promise<
              Array<{
                split_id: string;
                category_id?: string | null;
                amount_minor: number;
                note: string;
                is_aa_receivable: boolean;
                counterparty?: string | null;
              }>
            >;
          };
          Tags?: {
            listTags?: (includeArchived: boolean) => Promise<Array<{ tag_id: string; name: string }>>;
          };
        };
        const [loadedSplits, loadedTags] = await Promise.all([
          mod.Ledger?.listEntrySplits?.(entryId).catch(() => []) ?? Promise.resolve([]),
          mod.Tags?.listTags?.(false).catch(() => []) ?? Promise.resolve([]),
        ]);
        if (!active) return;
        setAllTags(loadedTags ?? []);
        if (loadedSplits && loadedSplits.length > 0) {
          setSplits(
            loadedSplits.map((s, idx) => ({
              key: s.split_id || `s-${idx}`,
              categoryId: s.category_id ?? "",
              amountStr: (s.amount_minor / 100).toFixed(2),
              note: s.note || "",
              isAA: Boolean(s.is_aa_receivable),
              counterparty: s.counterparty || "",
            })),
          );
        } else {
          setSplits([
            {
              key: "s-0",
              categoryId: eligibleCategories[0]?.category_id ?? "",
              amountStr: (totalAmountMinor / 100).toFixed(2),
              note: "",
              isAA: false,
              counterparty: "",
            },
          ]);
        }
      } catch {
        // fallback single row
      }
    })();

    return () => {
      active = false;
    };
  }, [open, entryId, totalAmountMinor]);

  const sumMinor = splits.reduce((acc, row) => {
    const p = parseDisplayAmountToMinor(row.amountStr, currency, {
      allowZero: true,
      optional: true,
      fieldLabel: "金额",
    });
    return acc + (p.ok && p.minor != null ? p.minor : 0);
  }, 0);
  const diffMinor = totalAmountMinor - sumMinor;

  const splitEqualAA = () => {
    const myShare = Math.floor(totalAmountMinor / 2);
    const otherShare = totalAmountMinor - myShare;
    setSplits([
      {
        key: `me-${Date.now()}`,
        categoryId: splits[0]?.categoryId || eligibleCategories[0]?.category_id || "",
        amountStr: (myShare / 100).toFixed(2),
        note: "本人承担",
        isAA: false,
        counterparty: "",
      },
      {
        key: `aa-${Date.now()}`,
        categoryId: splits[0]?.categoryId || eligibleCategories[0]?.category_id || "",
        amountStr: (otherShare / 100).toFixed(2),
        note: "AA 代付待回款",
        isAA: true,
        counterparty: "朋友 AA",
      },
    ]);
  };

  const handleAddTag = async () => {
    const clean = newTagName.trim().replace(/^#/, "");
    if (!clean) return;
    try {
      const mod = (await import("@/mygo")) as unknown as {
        Tags?: {
          upsertTag?: (req: Record<string, unknown>) => Promise<{ tag_id: string; name: string }>;
        };
      };
      if (mod.Tags?.upsertTag) {
        const created = await mod.Tags.upsertTag({
          idempotency_key: generateDomainIdempotencyKey("account", "tag_upsert"),
          name: clean,
          color_token: "blue",
        });
        setAllTags((prev) =>
          prev.some((t) => t.tag_id === created.tag_id) ? prev : [...prev, created],
        );
        setSelectedTagIds((prev) =>
          prev.includes(created.tag_id) ? prev : [...prev, created.tag_id],
        );
      }
      setNewTagName("");
    } catch (err) {
      setApiError(parseDomainApiError(err));
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (diffMinor !== 0) {
      setFormErr(`拆分总额与主账目相差 ${money(diffMinor, currency, { sign: true })}，请配平后再保存`);
      return;
    }
    setFormErr(null);
    setApiError(null);
    setBusy(true);
    try {
      const mod = (await import("@/mygo")) as unknown as {
        Ledger?: {
          saveEntrySplits?: (id: string, req: Record<string, unknown>) => Promise<unknown>;
        };
        Tags?: {
          setEntryTags?: (id: string, tagIds: string[], idemKey: string) => Promise<unknown>;
        };
      };
      if (mod.Ledger?.saveEntrySplits && splits.length > 0) {
        const payloadSplits = splits.map((row) => {
          const p = parseDisplayAmountToMinor(row.amountStr, currency, {
            allowZero: false,
            optional: false,
            fieldLabel: "拆分金额",
          });
          return {
            category_id: row.categoryId || undefined,
            amount_minor: p.ok ? p.minor : 0,
            note: row.note.trim(),
            is_aa_receivable: row.isAA,
            counterparty: row.isAA ? row.counterparty.trim() || "待回款人" : undefined,
          };
        });
        await mod.Ledger.saveEntrySplits(entryId, {
          idempotency_key: generateDomainIdempotencyKey("account", "entry_splits"),
          splits: payloadSplits,
        });
      }
      if (mod.Tags?.setEntryTags) {
        await mod.Tags.setEntryTags(
          entryId,
          selectedTagIds,
          generateDomainIdempotencyKey("account", "entry_tags"),
        );
      }
      onSuccess(`已更新「${entryTitle}」的拆分明细与标签`);
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="lg" data-testid="entry-splits-tags-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Split className="size-4 text-primary" aria-hidden="true" />
            拆分、AA 代付与标签 · {entryTitle}
          </DialogTitle>
          <DialogDescription className="text-xs">
            主账目总额 <span className="num font-semibold text-foreground">{money(totalAmountMinor, currency)}</span>
            {diffMinor === 0 ? " · 已配平" : ` · 剩余未分配 ${money(diffMinor, currency, { sign: true })}`}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSave} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">多分类拆分与 AA 应收</span>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="outline" onClick={splitEqualAA}>
                <Users className="size-3" aria-hidden="true" />
                一键均分 2 人 AA
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  setSplits((prev) => [
                    ...prev,
                    {
                      key: `s-${Date.now()}`,
                      categoryId: eligibleCategories[0]?.category_id ?? "",
                      amountStr: diffMinor > 0 ? (diffMinor / 100).toFixed(2) : "",
                      note: "",
                      isAA: false,
                      counterparty: "",
                    },
                  ])
                }
              >
                <Plus className="size-3" aria-hidden="true" />
                加一行
              </Button>
            </div>
          </div>

          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
            {splits.map((row, idx) => (
              <div
                key={row.key}
                className="ys-spatial-well grid grid-cols-1 gap-2 rounded-xl p-2.5 sm:grid-cols-[1fr_7.5rem_1fr_auto]"
              >
                <Select
                  value={row.categoryId}
                  onValueChange={(v) =>
                    setSplits((prev) => prev.map((r, i) => (i === idx ? { ...r, categoryId: v } : r)))
                  }
                >
                  <SelectTrigger className="w-full" size="sm">
                    <SelectValue placeholder="选择分类" />
                  </SelectTrigger>
                  <SelectContent>
                    {eligibleCategories.map((c) => (
                      <SelectItem key={c.category_id} value={c.category_id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Input
                  type="text"
                  inputMode="decimal"
                  value={row.amountStr}
                  onChange={(e) =>
                    setSplits((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, amountStr: e.target.value } : r)),
                    )
                  }
                  placeholder="0.00"
                  className="num h-8 text-right text-xs"
                />

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setSplits((prev) => prev.map((r, i) => (i === idx ? { ...r, isAA: !r.isAA } : r)))
                    }
                    className={cn(
                      "h-8 shrink-0 cursor-pointer rounded-lg border px-2 text-xs font-medium transition-colors",
                      row.isAA
                        ? "border-warning/40 bg-warning-bg text-warning"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {row.isAA ? "AA待回款" : "自付"}
                  </button>
                  <Input
                    value={row.isAA ? row.counterparty : row.note}
                    onChange={(e) =>
                      setSplits((prev) =>
                        prev.map((r, i) =>
                          i === idx
                            ? row.isAA
                              ? { ...r, counterparty: e.target.value }
                              : { ...r, note: e.target.value }
                            : r,
                        ),
                      )
                    }
                    placeholder={row.isAA ? "应收对象（如小明）" : "子项备注"}
                    className="h-8 text-xs"
                  />
                </div>

                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  disabled={splits.length <= 1}
                  aria-label="删除此拆分行"
                  onClick={() => setSplits((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>

          {/* 自由标签 */}
          <div className="flex flex-col gap-2 border-t border-border-hairline pt-3">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Hash className="size-3.5 text-primary" aria-hidden="true" />
              自由标签
            </span>
            <div className="flex flex-wrap gap-1.5">
              {allTags.map((t) => {
                const selected = selectedTagIds.includes(t.tag_id);
                return (
                  <button
                    key={t.tag_id}
                    type="button"
                    onClick={() =>
                      setSelectedTagIds((prev) =>
                        selected ? prev.filter((id) => id !== t.tag_id) : [...prev, t.tag_id],
                      )
                    }
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors",
                      selected
                        ? "border-primary bg-primary/12 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    #{t.name}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <Input
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="新建标签（如 日本旅行、可报销）…"
                className="h-8 max-w-xs text-xs"
              />
              <Button type="button" size="xs" variant="outline" onClick={handleAddTag}>
                <Plus className="size-3" aria-hidden="true" />
                添加标签
              </Button>
            </div>
          </div>

          {formErr && (
            <p className="text-xs font-medium text-destructive" role="alert">
              {formErr}
            </p>
          )}
          {apiError && <DomainApiErrorAlert error={apiError} />}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy || diffMinor !== 0}>
              {busy ? "保存中…" : "保存拆分与标签"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
