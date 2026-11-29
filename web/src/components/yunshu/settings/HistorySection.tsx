import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  ClockAlert,
  Copy,
  History,
  PieChart,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  Audit,
  type AuditChainReport,
  type AuditEntry,
  type CategoryShare,
  type Comparison,
  type EntryRow,
  type Source,
} from "@/mygo";
import { deriveHistory } from "@/lib/derive/settings";
import { money, mmdd, percent, timeHM, PENDING_REASON } from "@/lib/format";
import { isPreview } from "@/lib/mygo-preview";
import { useWorkspace } from "@/lib/go";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section } from "@/components/yunshu/Section";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";

const KIND = {
  sync: { icon: RefreshCw, cls: "bg-[color-mix(in_oklab,var(--state-info)_14%,transparent)] text-info" },
  confirmed: { icon: CircleCheck, cls: "bg-positive-bg text-positive" },
  pending: { icon: ClockAlert, cls: "bg-[var(--state-warning-bg)] text-warning" },
  excluded: { icon: Ban, cls: "bg-muted text-muted-foreground" },
} as const;

const ENTRYPOINT_LABEL: Record<string, string> = {
  all: "全部入口",
  webview: "桌面",
  cli: "CLI",
  mcp: "MCP",
  import: "导入",
  sync: "同步",
};

const ACTION_DOMAIN_OPTIONS = [
  { id: "all", label: "全部域" },
  { id: "entry.", label: "账目" },
  { id: "category.", label: "分类" },
  { id: "subscription.", label: "订阅" },
  { id: "venture.", label: "事业" },
  { id: "goal.", label: "目标" },
  { id: "account.", label: "账户" },
] as const;

const ACTION_LABEL: Record<string, string> = {
  "entry.record": "新增账目草稿",
  "entry.edit": "编辑账目",
  "entry.void": "作废账目",
  "entry.confirm": "确认入账",
  "category.create": "新建分类",
  "category.update": "更新分类",
  "category.archive": "归档分类",
  "category.restore": "恢复分类",
  "category.merge": "合并分类",
  "subscription.create": "新建订阅",
  "subscription.edit": "编辑订阅",
  "subscription.pause": "暂停订阅",
  "subscription.cancel": "退订订阅",
  "goal.create": "新建目标",
  "goal.edit": "更新目标",
  "goal.archive": "归档目标",
  "venture.create": "新建事业",
  "venture.edit": "更新事业",
  "venture.archive": "归档事业",
  "venture.link": "关联分摊",
  "venture.unlink": "解除分摊",
  "account.create": "新建账户",
  "account.edit": "更新账户",
  "account.disable": "停用账户",
};

function shortHash(hash: string | undefined): string {
  if (!hash) return "—";
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 14)}…${hash.slice(-4)}`;
}

/**
 * 确认与审计历史：
 * - 真实模式下直连 SQLite `audit_events` 表并支持全链 SHA-256 校验；
 * - 预览模式无缝降级为预览审计链 + 账目推导时间线；
 * - 默认折叠为紧凑单行摘要，按需展开筛查与单条详情展开。
 */
export function HistorySection({ rows, sources, comparison }: { rows: EntryRow[]; sources: Source[]; comparison: Comparison | null }) {
  const { info, version } = useWorkspace();
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<"audit" | "timeline">("audit");
  const [entrypoint, setEntrypoint] = useState<string>("all");
  const [actionPrefix, setActionPrefix] = useState<string>("all");
  const [keyword, setKeyword] = useState("");
  const [auditItems, setAuditItems] = useState<AuditEntry[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [chainReport, setChainReport] = useState<AuditChainReport | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const { events, older } = deriveHistory(rows, sources, PENDING_REASON, 12);
  const latest = events[0];

  const loadAudit = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const [listRes, rep] = await Promise.all([
        Audit.listEvents({ entrypoint, action_prefix: actionPrefix, keyword: keyword.trim(), limit: 40 }),
        Audit.verifyChain(),
      ]);
      setAuditItems(listRes.items ?? []);
      setAuditTotal(listRes.total ?? 0);
      setChainReport(rep);
    } catch {
      setAuditItems([]);
      setAuditTotal(0);
      setChainReport(null);
    } finally {
      setLoadingAudit(false);
    }
  }, [entrypoint, actionPrefix, keyword]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit, info?.dataset, version]);

  const handleVerifyChain = async () => {
    setVerifying(true);
    try {
      const rep = await Audit.verifyChain();
      setChainReport(rep);
    } catch {
      // Keep prior state if transient failure.
    } finally {
      setVerifying(false);
    }
  };

  const handleCopyAudit = async (ev: AuditEntry) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(ev, null, 2));
      setCopiedId(ev.audit_id);
      window.setTimeout(() => setCopiedId((cur) => (cur === ev.audit_id ? null : cur)), 2000);
    } catch {
      // Ignore clipboard restriction.
    }
  };

  const countLabel = useMemo(() => {
    if (auditTotal > 0) return `${auditTotal} 条审计`;
    return `${events.length} 条`;
  }, [auditTotal, events.length]);

  const latestSummary = useMemo(() => {
    if (auditItems[0]) {
      const ev = auditItems[0];
      const ep = ENTRYPOINT_LABEL[ev.entrypoint] ?? ev.entrypoint;
      const act = ACTION_LABEL[ev.action] ?? ev.action;
      return `最近审计：${act}（${ep} · ${mmdd(ev.occurred_at)} ${timeHM(ev.occurred_at)}）`;
    }
    if (latest) {
      return `最近：${latest.merchant ? `${latest.merchant} · ${latest.title}` : latest.title}（${mmdd(latest.at)} ${timeHM(latest.at)}）${older > 0 ? ` · 更早 ${older} 笔在账本` : ""}`;
    }
    return "暂无同步或审计记录";
  }, [auditItems, latest, older]);

  return (
    <Section
      title="确认历史与审计链"
      icon={History}
      size={!expanded ? "sm" : "default"}
      description="每次同步与确认均写入不可变哈希链，撤销也是一条新记录；时间按北京时间"
      action={
        <div className="flex items-center gap-2">
          {chainReport && (
            <span
              data-testid="audit-chain-badge"
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                chainReport.valid
                  ? "border-positive/35 bg-positive-bg text-positive"
                  : "border-negative/35 bg-negative-bg text-negative",
              )}
            >
              {chainReport.valid ? (
                <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
              )}
              <span className="num">
                {chainReport.valid ? `哈希链完整 · ${chainReport.count} 条` : "哈希链异常"}
              </span>
            </span>
          )}
          <Button
            size="sm"
            variant="outline"
            aria-expanded={expanded}
            aria-controls="settings-history-list"
            data-testid="toggle-history-section"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? (
              <>
                <ChevronUp className="size-3.5" aria-hidden />
                收起
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" aria-hidden />
                展开（{countLabel}）
              </>
            )}
          </Button>
        </div>
      }
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {expanded ? `已展开审计与确认历史，共 ${countLabel}` : `审计与确认历史已收起，${latestSummary}`}
      </div>
      {!expanded ? (
        <p className="num text-xs text-muted-foreground" data-testid="history-collapsed-summary">
          {latestSummary}
        </p>
      ) : (
        <div id="settings-history-list" className="flex flex-col gap-3">
          {/* 视图切换 + 校验操作条 */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
            <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="历史视图切换">
              <button
                type="button"
                aria-pressed={mode === "audit"}
                onClick={() => setMode("audit")}
                className={cn(
                  "rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                  mode === "audit" ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
                )}
              >
                真实审计链（{auditTotal}）
              </button>
              <button
                type="button"
                aria-pressed={mode === "timeline"}
                onClick={() => setMode("timeline")}
                className={cn(
                  "rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                  mode === "timeline" ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
                )}
              >
                账目同步流（{events.length}）
              </button>
            </div>
            <div className="flex items-center gap-2">
              {chainReport?.head_hash && (
                <span className="num hidden font-mono text-[11px] text-muted-foreground sm:inline" title={chainReport.head_hash}>
                  链头 {shortHash(chainReport.head_hash)}
                </span>
              )}
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={verifying}
                onClick={() => void handleVerifyChain()}
                data-testid="audit-reverify-btn"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                {verifying ? "校验中…" : "重验哈希链"}
              </Button>
            </div>
          </div>

          {mode === "audit" ? (
            <>
              {isPreview() && (
                <p className="text-[11px] text-muted-foreground">
                  当前为浏览器预览快照；真实桌面模式下直读本地 SQLite 不可变 `audit_events` 表。
                </p>
              )}
              {/* 筛选栏 */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-40 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                  <Input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="按 audit_id / trace_id / 动作 / 资源 ID 搜索…"
                    aria-label="筛选审计记录"
                    className="h-8 pl-8 text-xs"
                  />
                </div>
                <select
                  aria-label="按入口筛选"
                  value={entrypoint}
                  onChange={(e) => setEntrypoint(e.target.value)}
                  className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                >
                  {Object.entries(ENTRYPOINT_LABEL).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="按业务域筛选"
                  value={actionPrefix}
                  onChange={(e) => setActionPrefix(e.target.value)}
                  className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                >
                  {ACTION_DOMAIN_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {loadingAudit && auditItems.length === 0 ? (
                <p className="py-4 text-xs text-muted-foreground">正在读取审计链…</p>
              ) : auditItems.length === 0 ? (
                <EmptyState
                  variant="no_data"
                  layout="compact"
                  title="没有匹配的审计事件"
                  description="产生记账、确认、分类变更或切换筛选条件后，这里展示每条带哈希链的持久化事件。"
                />
              ) : (
                <ul className="divide-y divide-border/80 rounded-lg border border-border" data-testid="audit-events-list">
                  {auditItems.map((ev) => {
                    const isOpen = expandedAuditId === ev.audit_id;
                    const epLabel = ENTRYPOINT_LABEL[ev.entrypoint] ?? ev.entrypoint;
                    const actionLabel = ACTION_LABEL[ev.action] ?? ev.action;
                    return (
                      <li key={ev.audit_id} className="flex flex-col">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setExpandedAuditId(isOpen ? null : ev.audit_id)}
                          className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/40"
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                              <span>{actionLabel}</span>
                              <span className="rounded border border-border bg-muted/60 px-1.5 py-0 text-[11px] font-normal text-muted-foreground">
                                {epLabel}
                              </span>
                              <span className="rounded border border-border px-1.5 py-0 font-mono text-[11px] font-normal text-muted-foreground">
                                {ev.permission_used}
                              </span>
                            </span>
                            <span className="num truncate font-mono text-[11px] text-muted-foreground">
                              {ev.audit_id} · {ev.resource_refs.slice(0, 2).join(", ") || "—"}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                            <span className="num">{mmdd(ev.occurred_at)} {timeHM(ev.occurred_at)}</span>
                            <ChevronDown className={cn("size-3.5 transition-transform duration-150", isOpen && "rotate-180")} aria-hidden="true" />
                          </span>
                        </button>
                        {isOpen && (
                          <div className="flex flex-col gap-2 border-t border-border/60 bg-muted/20 px-3 py-2.5 text-xs">
                            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-[11px]">
                              <dt className="text-muted-foreground">action</dt>
                              <dd className="text-right text-foreground">{ev.action}</dd>
                              <dt className="text-muted-foreground">trace_id</dt>
                              <dd className="truncate text-right text-foreground">{ev.trace_id}</dd>
                              <dt className="text-muted-foreground">actor</dt>
                              <dd className="text-right text-foreground">{ev.actor_type}:{ev.actor_id}</dd>
                              {ev.expected_revision != null && ev.expected_revision > 0 && (
                                <>
                                  <dt className="text-muted-foreground">expected_rev</dt>
                                  <dd className="num text-right text-foreground">v{ev.expected_revision}</dd>
                                </>
                              )}
                              <dt className="text-muted-foreground">before → after</dt>
                              <dd className="truncate text-right text-foreground">
                                {shortHash(ev.before_hash)} → {shortHash(ev.after_hash)}
                              </dd>
                              <dt className="text-muted-foreground">event_hash</dt>
                              <dd className="truncate text-right text-foreground">{shortHash(ev.event_hash)}</dd>
                            </dl>
                            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                              <span className="truncate text-[11px] text-muted-foreground">
                                资源：{ev.resource_refs.join(", ") || "无"}
                              </span>
                              <Button type="button" size="xs" variant="ghost" onClick={() => void handleCopyAudit(ev)}>
                                {copiedId === ev.audit_id ? (
                                  <>
                                    <Check className="size-3 text-positive" aria-hidden="true" />
                                    已复制
                                  </>
                                ) : (
                                  <>
                                    <Copy className="size-3" aria-hidden="true" />
                                    复制 JSON
                                  </>
                                )}
                              </Button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : events.length === 0 ? (
            <EmptyState variant="no_data" layout="compact" title="还没有任何同步" description="导入第一份账单后，这里按时间记下每一次同步和确认。" />
          ) : (
            <ol className="relative flex flex-col">
              <span className="absolute top-2 bottom-2 left-[15px] w-px bg-border" aria-hidden />
              {events.map((e) => {
                const k = KIND[e.kind];
                return (
                  <li key={e.key} className="relative flex gap-3 py-2">
                    <span className={cn("relative z-10 grid size-8 shrink-0 place-items-center rounded-full ring-4 ring-card", k.cls)}>
                      <k.icon className="size-4" strokeWidth={1.75} aria-hidden />
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-sm font-medium">
                          {e.merchant ? `${e.merchant} · ${e.title}` : e.title}
                          {e.kind === "sync" && <span className={cn("ml-2 text-xs font-normal", e.status === "正常" ? "text-positive" : "text-warning")}>{e.status}</span>}
                        </span>
                        {e.amount_minor != null && <MoneyCell minor={e.amount_minor} direction="expense" muted={e.kind === "pending"} struck={e.kind === "excluded"} className="shrink-0 text-sm" />}
                      </div>
                      <span className="num text-xs text-muted-foreground">{mmdd(e.at)} {timeHM(e.at)} · {e.detail}</span>
                    </div>
                  </li>
                );
              })}
              <li className="relative flex gap-3 py-2 text-xs text-muted-foreground">
                <span className="relative z-10 grid size-8 shrink-0 place-items-center rounded-full border border-dashed bg-card ring-4 ring-card">…</span>
                <span className="self-center">
                  {older > 0
                    ? `更早的 ${older} 笔在账本里查`
                    : comparison?.state === "not_comparable"
                      ? `${comparison.previous_label.slice(0, 5)} 以前没有任何记录：${comparison.reason}`
                      : "没有更早的记录"}
                </span>
              </li>
            </ol>
          )}
        </div>
      )}
    </Section>
  );
}

/** 本月归类覆盖：已确认支出按分类切成一条横条，未归类标琥珀——规则越全，琥珀越短。 */
export function CoverageSection({ categories }: { categories: CategoryShare[] }) {
  const total = categories.reduce((s, c) => s + c.amount_minor, 0);
  const unc = categories.find((c) => c.category_id === "uncategorized")?.amount_minor ?? 0;
  const rows = [...categories].filter((c) => c.amount_minor > 0).sort((a, b) => (a.category_id === "uncategorized" ? 1 : b.category_id === "uncategorized" ? -1 : b.amount_minor - a.amount_minor));
  const shade = (i: number) => `color-mix(in oklab, var(--series-1) ${Math.max(18, 88 - i * 12)}%, transparent)`;
  return (
    <Section title="本月归类覆盖" icon={PieChart} description="本月已确认支出里，有多少已经归到分类；未归类不影响合计，只影响分类图">
      {total === 0 ? (
        <EmptyState variant="zero" layout="compact" title="本月还没有已确认支出" description="有了已确认账目才谈得上归类覆盖。" />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <span className="num text-xl font-semibold tracking-tight">{percent((total - unc) / total, 1)}</span>
            <span className="text-sm text-muted-foreground">已归类 · 未归类 <span className={cn("num", unc > 0 && "text-warning")}>{money(unc)}</span></span>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`已归类 ${percent((total - unc) / total, 1)}，未归类 ${money(unc)}`}>
            {rows.map((c, i) => (
              <span
                key={c.category_id}
                className="h-full border-r border-card last:border-r-0"
                style={{ width: `${(c.amount_minor / total) * 100}%`, background: c.category_id === "uncategorized" ? "var(--state-warning)" : shade(i) }}
                title={`${c.name} ${money(c.amount_minor)}（${percent(c.share)}）`}
              />
            ))}
          </div>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
            {rows.map((c, i) => (
              <li key={c.category_id} className="flex items-center gap-1.5">
                <i className="inline-block size-2.5 shrink-0 rounded-[2px]" style={{ background: c.category_id === "uncategorized" ? "var(--state-warning)" : shade(i) }} aria-hidden />
                <span className="truncate">{c.name}</span>
                <span className="num ml-auto text-muted-foreground">{percent(c.share, 0)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}
