import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  PenLine,
  Play,
  Plus,
  Power,
  Tags,
  X,
} from "lucide-react";
import {
  Rules,
  type ClassificationRulePreviewResult,
  type ClassificationRuleSnapshot,
  type ClassificationRuleWriteRequest,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import type { ManagedCategory } from "@/lib/categories";
import { mmdd, money } from "@/lib/format";
import {
  buildRuleIdempotencyKey,
  DEMO_READONLY_RULE_HINT,
  formatRuleApplySummary,
  isReadOnlyDemoRulesMode,
  matcherTypeLabel,
  sortClassificationRules,
  summarizeRuleConflicts,
} from "@/lib/rules";
import { parseDomainApiError, type ParsedDomainError } from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { RuleFormDialog } from "./RuleFormDialog";
import { cn } from "@/lib/utils";

let persistedRulesBusVersion = 0;
const persistedRulesBusListeners = new Set<() => void>();

/** 跨页面通知已持久化归类规则列表刷新（如从账本页保存永久规则后同步工作台）。 */
export function notifyPersistedRulesChanged() {
  persistedRulesBusVersion += 1;
  for (const listener of persistedRulesBusListeners) listener();
}

function subscribePersistedRulesBus(listener: () => void) {
  persistedRulesBusListeners.add(listener);
  return () => persistedRulesBusListeners.delete(listener);
}

function getPersistedRulesBusVersion() {
  return persistedRulesBusVersion;
}

export interface PersistedRulesWorkbenchProps {
  categories: ManagedCategory[];
  dataset?: string;
  workspaceVersion?: number;
  /** 是否在顶部渲染标题与「新建规则」按钮（Settings 内嵌隐藏外框标题时开启）。 */
  showHeader?: boolean;
  /** 父层触发打开新建弹窗的递增信号（避免多处重复 data-testid）。 */
  createSignal?: number;
  onRulesLoaded?: (rules: ClassificationRuleSnapshot[]) => void;
  onRuleMutated?: (message: string) => void;
  onEntriesApplied?: () => void;
  onActionError?: (message: string) => void;
}

interface InlineFeedback {
  tone: "success" | "error";
  text: string;
}

/**
 * 已持久化归类规则工作台（对接 SQLite 规则引擎 Rules.* API）：
 * - 列表展示匹配类型、优先级、confirmed_count 命中次数、启用状态与版本号
 * - 支持新建、编辑、启用/停用、以及「先预览再应用到待确认/未归类」
 * - 无嵌套按钮、无嵌套卡片，遵循发丝线列表与紧凑触控规范
 */
export function PersistedRulesWorkbench({
  categories,
  dataset,
  workspaceVersion = 0,
  showHeader = true,
  createSignal = 0,
  onRulesLoaded,
  onRuleMutated,
  onEntriesApplied,
  onActionError,
}: PersistedRulesWorkbenchProps) {
  const busVersion = useSyncExternalStore(
    subscribePersistedRulesBus,
    getPersistedRulesBusVersion,
    getPersistedRulesBusVersion,
  );
  const [rules, setRules] = useState<ClassificationRuleSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ParsedDomainError | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editingRule, setEditingRule] = useState<ClassificationRuleSnapshot | null>(null);

  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);
  const [previewTargetId, setPreviewTargetId] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<ClassificationRulePreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<ParsedDomainError | null>(null);
  const [applyingRuleId, setApplyingRuleId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<InlineFeedback | null>(null);

  const lastCreateSignalRef = useRef(createSignal);
  const readOnlyDemo = isReadOnlyDemoRulesMode(dataset, isPreview());

  const categoryNameMap = useMemo(
    () => new Map(categories.map((c) => [c.category_id, c.name])),
    [categories],
  );

  const openCreateDialog = useCallback(() => {
    setFormMode("create");
    setEditingRule(null);
    setFormOpen(true);
  }, []);

  useEffect(() => {
    if (createSignal !== lastCreateSignalRef.current) {
      lastCreateSignalRef.current = createSignal;
      openCreateDialog();
    }
  }, [createSignal, openCreateDialog]);

  const fetchRules = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await Rules.listRules({ include_disabled: true, limit: 200 });
      const sorted = sortClassificationRules(payload.items ?? []);
      setRules(sorted);
      onRulesLoaded?.(sorted);
    } catch (err) {
      setLoadError(parseDomainApiError(err));
    } finally {
      setLoading(false);
    }
  }, [onRulesLoaded]);

  useEffect(() => {
    void fetchRules();
  }, [fetchRules, dataset, workspaceVersion, busVersion, reloadTick]);

  const triggerReload = () => setReloadTick((t) => t + 1);

  const handleToggleRule = async (rule: ClassificationRuleSnapshot) => {
    if (busyRuleId) return;
    if (readOnlyDemo) {
      setFeedback({ tone: "error", text: DEMO_READONLY_RULE_HINT });
      onActionError?.(DEMO_READONLY_RULE_HINT);
      return;
    }
    setBusyRuleId(rule.rule_id);
    setFeedback(null);
    try {
      const nextEnabled = !rule.enabled;
      const req: ClassificationRuleWriteRequest = {
        idempotency_key: buildRuleIdempotencyKey("toggle", {
          rule_id: rule.rule_id,
          expected_revision: rule.revision,
          enabled: nextEnabled,
        }),
        expected_revision: rule.revision,
        enabled: nextEnabled,
        reason: nextEnabled ? "规则工作台重新启用规则" : "规则工作台停用规则",
      };
      const res = await Rules.updateRule(rule.rule_id, req);
      const msg = `${nextEnabled ? "已启用" : "已停用"}规则「${res.rule.matcher_value}」（第 ${res.revision} 版 · 审计 ${res.audit_id}）`;
      setFeedback({ tone: "success", text: msg });
      onRuleMutated?.(msg);
      if (!nextEnabled && previewTargetId === rule.rule_id) {
        setPreviewTargetId(null);
        setPreviewData(null);
      }
      notifyPersistedRulesChanged();
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setFeedback({ tone: "error", text: parsed.message });
      onActionError?.(parsed.message);
    } finally {
      setBusyRuleId(null);
    }
  };

  const handlePreviewForApply = async (rule: ClassificationRuleSnapshot) => {
    if (previewTargetId === rule.rule_id && !previewLoadingId) {
      setPreviewTargetId(null);
      setPreviewData(null);
      setPreviewError(null);
      return;
    }
    setPreviewTargetId(rule.rule_id);
    setPreviewLoadingId(rule.rule_id);
    setPreviewData(null);
    setPreviewError(null);
    try {
      const res = await Rules.previewRule({ rule_id: rule.rule_id });
      setPreviewData(res);
    } catch (err) {
      setPreviewError(parseDomainApiError(err));
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const handleConfirmApply = async (rule: ClassificationRuleSnapshot) => {
    if (applyingRuleId) return;
    if (readOnlyDemo) {
      setFeedback({ tone: "error", text: DEMO_READONLY_RULE_HINT });
      onActionError?.(DEMO_READONLY_RULE_HINT);
      return;
    }
    setApplyingRuleId(rule.rule_id);
    setFeedback(null);
    try {
      const res = await Rules.applyRule(rule.rule_id, {
        idempotency_key: buildRuleIdempotencyKey("apply", {
          rule_id: rule.rule_id,
          expected_revision: rule.revision,
        }),
        expected_revision: rule.revision,
        reason: `工作台预览后应用规则「${rule.matcher_value}」`,
      });
      const summary = formatRuleApplySummary(res, rule.matcher_value);
      setFeedback({ tone: "success", text: summary });
      setPreviewTargetId(null);
      setPreviewData(null);
      onRuleMutated?.(summary);
      onEntriesApplied?.();
      notifyPersistedRulesChanged();
    } catch (err) {
      const parsed = parseDomainApiError(err);
      setFeedback({ tone: "error", text: parsed.message });
      onActionError?.(parsed.message);
    } finally {
      setApplyingRuleId(null);
    }
  };

  const enabledCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="flex flex-col gap-3" data-testid="persisted-rules-workbench">
      {showHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Tags className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>已持久化规则（SQLite 规则引擎）</span>
              <span className="num font-normal text-muted-foreground">
                · {enabledCount}/{rules.length} 条启用
              </span>
            </h3>
            <p className="text-[11px] text-muted-foreground">
              按启用状态、优先级与匹配特异度依次生效；应用到待确认/未归类前可先试跑预览。
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            className="max-md:h-9"
            data-testid="rules-create-btn"
            onClick={openCreateDialog}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            新建规则
          </Button>
        </div>
      )}

      {readOnlyDemo && (
        <div
          role="status"
          data-testid="rules-demo-readonly-banner"
          className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{DEMO_READONLY_RULE_HINT}</span>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          aria-live={feedback.tone === "error" ? "assertive" : "polite"}
          data-testid="persisted-rules-feedback"
          className={cn(
            "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
            feedback.tone === "success"
              ? "border-positive/35 bg-positive-bg text-positive"
              : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          <span className="flex min-w-0 items-center gap-2 text-foreground">
            {feedback.tone === "success" ? (
              <CheckCircle2 className="size-4 shrink-0 text-positive" aria-hidden="true" />
            ) : (
              <AlertCircle className="size-4 shrink-0 text-negative" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words">{feedback.text}</span>
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="关闭规则提示"
            onClick={() => setFeedback(null)}
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}

      {loading && rules.length === 0 ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : loadError ? (
        <DomainApiErrorAlert
          error={loadError}
          testId="persisted-rules-load-error"
          onRefresh={triggerReload}
        />
      ) : rules.length === 0 ? (
        <EmptyState
          variant="no_data"
          layout="compact"
          title="还没有持久化归类规则"
          description="点击「新建规则」定义商户精确、商户包含或来源精确匹配规则，也可将下方推荐建议存为永久规则。"
          actionLabel="新建规则"
          onAction={openCreateDialog}
        />
      ) : (
        <ul
          className="divide-y divide-border rounded-lg border border-border bg-card"
          data-testid="persisted-rules-list"
        >
          {rules.map((r) => {
            const catName = categoryNameMap.get(r.category_id) ?? r.category_name ?? r.category_id;
            const isPreviewOpen = previewTargetId === r.rule_id;
            const isPreviewLoading = previewLoadingId === r.rule_id;
            const isApplying = applyingRuleId === r.rule_id;
            const isToggling = busyRuleId === r.rule_id;
            const conflictSummary = previewData ? summarizeRuleConflicts(previewData) : null;

            return (
              <li
                key={r.rule_id}
                data-testid={`persisted-rule-row-${r.rule_id}`}
                className={cn("flex flex-col gap-2.5 px-3.5 py-2.5", !r.enabled && "opacity-75")}
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    {r.matcher_type === "source_exact" ? (
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                        <Tags className="size-3.5" aria-hidden="true" />
                      </span>
                    ) : (
                      <BrandIcon merchant={r.matcher_value} categoryId={r.category_id} size="sm" decorative />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {r.matcher_value}
                        </span>
                        <span className="text-xs text-muted-foreground">→</span>
                        <span className="truncate text-sm font-medium text-foreground">
                          {catName}
                        </span>
                        <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
                          {matcherTypeLabel(r.matcher_type)}
                        </Badge>
                        <Badge
                          variant="outline"
                          className={cn(
                            "h-5 px-1.5 text-[11px] font-normal",
                            r.enabled
                              ? "border-positive/35 bg-positive-bg text-positive"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {r.enabled ? "启用中" : "已停用"}
                        </Badge>
                      </div>
                      <p className="num text-xs text-muted-foreground">
                        优先级 {r.priority} · 命中 {r.confirmed_count} 笔 · 第 {r.revision} 版
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 max-md:w-full max-md:justify-end">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="max-md:h-9"
                      disabled={!r.enabled || busyRuleId != null || isApplying}
                      data-testid={`rule-apply-preview-btn-${r.rule_id}`}
                      onClick={() => void handlePreviewForApply(r)}
                    >
                      {isPreviewLoading ? (
                        <Clock className="size-3" aria-hidden="true" />
                      ) : (
                        <Play className="size-3" aria-hidden="true" />
                      )}
                      {isPreviewOpen ? "收起预览" : "应用到待确认/未归类"}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="max-md:h-9"
                      disabled={busyRuleId != null || isApplying}
                      data-testid={`rule-edit-btn-${r.rule_id}`}
                      onClick={() => {
                        setFormMode("edit");
                        setEditingRule(r);
                        setFormOpen(true);
                      }}
                    >
                      <PenLine className="size-3" aria-hidden="true" />
                      编辑
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="max-md:h-9"
                      disabled={readOnlyDemo || busyRuleId != null || isApplying}
                      data-testid={`rule-toggle-btn-${r.rule_id}`}
                      onClick={() => void handleToggleRule(r)}
                    >
                      <Power className="size-3" aria-hidden="true" />
                      {isToggling ? "处理中…" : r.enabled ? "停用" : "启用"}
                    </Button>
                  </div>
                </div>

                {isPreviewOpen && (
                  <div
                    data-testid={`rule-apply-preview-${r.rule_id}`}
                    className="flex flex-col gap-2 rounded-md border border-border bg-muted/25 p-3 text-xs"
                  >
                    {isPreviewLoading ? (
                      <p className="flex items-center gap-1.5 text-muted-foreground">
                        <Clock className="size-3.5" aria-hidden="true" />
                        正在试跑影响范围…
                      </p>
                    ) : previewError ? (
                      <DomainApiErrorAlert error={previewError} />
                    ) : previewData ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="num text-foreground">
                            匹配 <strong>{previewData.matched_total}</strong> 笔 · 将改写{" "}
                            <strong>{previewData.pending_rewrite}</strong> 笔待确认/未归类
                            {previewData.conflict_entry_count > 0
                              ? ` · 跳过冲突 ${previewData.conflict_entry_count} 笔`
                              : ""}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="max-md:h-9"
                              disabled={isApplying}
                              onClick={() => {
                                setPreviewTargetId(null);
                                setPreviewData(null);
                              }}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="default"
                              className="max-md:h-9"
                              disabled={readOnlyDemo || isApplying}
                              data-testid={`rule-apply-confirm-btn-${r.rule_id}`}
                              onClick={() => void handleConfirmApply(r)}
                            >
                              {isApplying ? "正在应用…" : "确认应用"}
                            </Button>
                          </div>
                        </div>

                        {conflictSummary?.hasConflict && (
                          <div className="flex items-start gap-1.5 rounded border border-warning/40 bg-warning-bg px-2.5 py-1.5 text-warning">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <span>{conflictSummary.headline}</span>
                          </div>
                        )}

                        {previewData.samples.length > 0 && (
                          <ul className="divide-y divide-border rounded border border-border bg-card">
                            {previewData.samples.slice(0, 4).map((s) => (
                              <li key={s.entry_id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                                <span className="min-w-0 truncate text-foreground">
                                  <span className="num mr-1.5 text-muted-foreground">{mmdd(s.business_date)}</span>
                                  {s.merchant_name || s.source_id}
                                  <span className="ml-1.5 text-muted-foreground">
                                    ({s.current_category_name || "未归类"} → {catName})
                                  </span>
                                </span>
                                <span className="num shrink-0 font-medium text-foreground">
                                  {money(s.amount_minor, s.currency)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <RuleFormDialog
        mode={formMode}
        open={formOpen}
        rule={editingRule}
        categories={categories}
        dataset={dataset}
        onClose={() => setFormOpen(false)}
        onSaved={(_res, msg) => {
          setFeedback({ tone: "success", text: msg });
          onRuleMutated?.(msg);
          notifyPersistedRulesChanged();
        }}
        onRefreshRequested={triggerReload}
      />
    </div>
  );
}
