import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, CheckCheck, ChevronDown, GitMerge, Info, RotateCcw, TriangleAlert } from "lucide-react";
import type { FieldConflict } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";
import {
  buildConflictView,
  overwriteSentence,
  type ConflictView,
  type DeviceDirectory,
  type DeviceLabel,
  type FormattedValue,
  type Side,
} from "./conflict-model";
import { formatInstant } from "./conflict-store";
import { useSyncConflicts } from "./conflict-context";

type Filter = "unread" | "accepted" | "all";
type Outcome = "base" | "kept" | "overwritten";

/**
 * 同步冲突审阅抽屉（桌面 640px / 窄屏满宽）：
 * 列表逐条可展开；展开后是逐字段三方对比（共同基线 | 本机 | 对方设备，按 FieldConflict 的 base/local/remote/winner），
 * 胜出一侧标「现值」（已写入账本），另一侧标「被覆盖」。「接受现状」只记录在本机，不改账本。
 */
export default function ConflictReviewSheet() {
  const c = useSyncConflicts();
  const [filter, setFilter] = useState<Filter>("unread");
  // 本次打开期间改过状态的卡片先钉住，不从当前筛选里跳走（焦点与位置不丢，可立刻撤销）
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [live, setLive] = useState("");
  const touchedRef = useRef(false);
  const wasOpenRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  const directory = useMemo<DeviceDirectory>(() => ({ selfId: c.self.id, selfName: c.self.name }), [c.self.id, c.self.name]);
  const views = useMemo(() => c.records.map((r) => buildConflictView(r, directory, c.timeZone)), [c.records, directory, c.timeZone]);
  const isAccepted = (id: string) => Boolean(c.acks[id]);
  const isOverridden = (v: ConflictView) => v.record.status === "overridden";
  const isHandled = (v: ConflictView) => isAccepted(v.id) || isOverridden(v);
  const matches = (v: ConflictView, f: Filter) => f === "all" || (f === "unread" ? !isHandled(v) : isHandled(v));
  const visible = views.filter((v) => pinned.has(v.id) || matches(v, filter));
  const acceptedCount = c.totalCount - c.unreadCount;

  // 每次打开：有未读就看未读，否则看全部；重置钉住与展开
  useEffect(() => {
    if (c.reviewOpen && !wasOpenRef.current) {
      setFilter(c.unreadCount > 0 ? "unread" : "all");
      setPinned(new Set());
      setExpandedId(null);
      setLive("");
      touchedRef.current = false;
    }
    wasOpenRef.current = c.reviewOpen;
  }, [c.reviewOpen, c.unreadCount]);

  // 默认展开当前筛选下的第一条（记录晚于抽屉到达时也补上）；用户自己收起后不再自动展开
  const firstVisibleId = visible[0]?.id ?? null;
  useEffect(() => {
    if (!c.reviewOpen || touchedRef.current) return;
    if (expandedId && visible.some((v) => v.id === expandedId)) return;
    setExpandedId(firstVisibleId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.reviewOpen, firstVisibleId]);

  const changeFilter = (next: Filter) => {
    setFilter(next);
    setPinned(new Set());
    const nextVisible = views.filter((v) => matches(v, next));
    if (!expandedId || !nextVisible.some((v) => v.id === expandedId)) setExpandedId(nextVisible[0]?.id ?? null);
  };

  const toggleExpanded = (id: string) => {
    touchedRef.current = true;
    setExpandedId((cur) => (cur === id ? null : id));
  };

  const toggleAccept = (v: ConflictView) => {
    if (isOverridden(v)) return;
    setPinned((p) => new Set(p).add(v.id));
    if (isAccepted(v.id)) {
      c.markUnread(v.id);
      setLive(`已把「${v.title}」标回未读，未读 ${c.unreadCount + 1} 条`);
    } else {
      c.accept([v.id]);
      setLive(`已接受「${v.title}」的现状，未读剩 ${Math.max(0, c.unreadCount - 1)} 条`);
    }
  };

  const acceptAll = () => {
    const ids = views.filter((v) => !isHandled(v)).map((v) => v.id);
    if (ids.length === 0) return;
    setPinned((p) => {
      const next = new Set(p);
      for (const id of ids) next.add(id);
      return next;
    });
    c.accept(ids);
    setLive(`已接受全部 ${ids.length} 条冲突的现状`);
    // 「全部接受」按钮随即消失：把焦点交给列表，键盘用户不掉到页面顶部
    requestAnimationFrame(() => listRef.current?.focus());
  };

  const handleOverrideField = async (v: ConflictView, field: string, side: Side) => {
    setPinned((p) => new Set(p).add(v.id));
    await c.overrideField(v.id, field, side);
    const label = v.fields.find((f) => f.field === field)?.label ?? field;
    setLive(`已将「${v.title}」的「${label}」覆盖为${side === "local" ? "本地" : "远端"}值`);
  };

  const checkedAt = c.lastCheckedAt ? formatInstant(c.lastCheckedAt, c.timeZone).time : null;
  const subtitle =
    c.phase === "ready"
      ? `共 ${c.totalCount} 条 · ${c.unreadCount} 条未读${checkedAt ? ` · 巡检于 ${checkedAt}` : ""}`
      : c.phase === "demo"
        ? "演示数据集不参与同步"
        : c.phase === "error"
          ? "冲突记录读取失败"
          : "正在读取本机冲突记录";

  return (
    <ChartDetailSheet
      open={c.reviewOpen}
      onClose={c.closeReview}
      size="lg"
      title="同步冲突审阅"
      subtitle={subtitle}
      headerLeading={
        <span className="grid size-8 place-items-center rounded-lg bg-warning-bg text-warning" aria-hidden="true">
          <GitMerge className="size-4" strokeWidth={1.75} />
        </span>
      }
      hideEvidenceSection
      actions={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground" data-testid="conflict-persist-note">
            {c.persistent ? "接受状态保存在本机，不改账本数据" : "本机存储不可用：接受状态仅本次打开有效"}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={c.closeReview}>
              关闭
            </Button>
            {c.unreadCount > 0 && (
              <Button type="button" size="sm" onClick={acceptAll} data-testid="conflict-accept-all">
                <CheckCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                全部接受现状（{c.unreadCount}）
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-testid="conflict-review" data-phase={c.phase}>
        <p className="text-xs leading-5 text-muted-foreground">
          多台设备离线时改了同一条记录的同一个字段，同步时按「后写入者胜」逐字段合并：胜出的值已写入账本，被覆盖的值留在这里供你核对。「接受现状」只记下你已看过，不会改动数据。
        </p>

        {c.phase === "ready" && c.totalCount > 0 && (
          <ToggleGroup
            type="single"
            variant="segmented"
            value={filter}
            onValueChange={(v) => v && changeFilter(v as Filter)}
            aria-label="按审阅状态筛选冲突"
            data-testid="conflict-filter"
            className="w-full sm:w-fit"
          >
            <ToggleGroupItem value="unread" data-testid="conflict-filter-unread" className="flex-1 px-3 sm:flex-none">
              未读 {c.unreadCount}
            </ToggleGroupItem>
            <ToggleGroupItem value="accepted" data-testid="conflict-filter-accepted" className="flex-1 px-3 sm:flex-none">
              已接受 {acceptedCount}
            </ToggleGroupItem>
            <ToggleGroupItem value="all" data-testid="conflict-filter-all" className="flex-1 px-3 sm:flex-none">
              全部 {c.totalCount}
            </ToggleGroupItem>
          </ToggleGroup>
        )}

        {c.phase === "ready" && c.self.unknown && (
          <p className="flex items-start gap-1.5 text-xs leading-5 text-warning">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            读不到本机设备标识（Sync.Status 失败），下面的设备只显示编号
          </p>
        )}

        <div
          ref={listRef}
          tabIndex={-1}
          aria-label="冲突列表"
          data-testid="conflict-list"
          className="flex flex-col gap-3 rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {(c.phase === "idle" || c.phase === "loading") && (
            <>
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </>
          )}
          {c.phase === "error" && (
            <EmptyState
              variant="sync_failed"
              layout="compact"
              title="读不到冲突记录"
              description={`Sync.Conflicts 返回错误：${c.error ?? "未知错误"}。为避免误导，不显示上一次的结果。`}
              onAction={c.refresh}
            />
          )}
          {c.phase === "demo" && (
            <EmptyState
              variant="unavailable"
              layout="compact"
              icon={GitMerge}
              title="演示数据集不参与同步"
              description="切到真实数据集后，这里会列出多台设备同改一个字段时被覆盖的值。"
            />
          )}
          {c.phase === "ready" && c.totalCount === 0 && (
            <EmptyState
              variant="zero"
              layout="compact"
              icon={GitMerge}
              title="没有同步冲突"
              description="多台设备改了同一条记录的同一个字段时，合并结果和被覆盖的值会记在这里。"
            />
          )}
          {c.phase === "ready" && c.totalCount > 0 && visible.length === 0 && (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground" data-testid="conflict-filter-empty">
              {filter === "unread" ? "未读冲突都已接受现状 · 在「已接受」里可随时标回未读" : "还没有接受过任何冲突"}
            </p>
          )}
          {c.phase === "ready" &&
            visible.map((v) => (
              <ConflictCard
                key={v.id}
                view={v}
                acceptedAt={c.acks[v.id] ?? null}
                expanded={expandedId === v.id}
                timeZone={c.timeZone}
                onToggle={() => toggleExpanded(v.id)}
                onToggleAccept={() => toggleAccept(v)}
                onOverrideField={(field, side) => handleOverrideField(v, field, side)}
              />
            ))}
        </div>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {live}
        </div>
      </div>
    </ChartDetailSheet>
  );
}

function StatusPill({ accepted, overridden }: { accepted: boolean; overridden: boolean }) {
  if (overridden) {
    return (
      <span
        data-testid="conflict-status-overridden"
        className="inline-flex h-6 items-center gap-1 rounded-full border border-positive/35 bg-positive-bg px-2 text-[11px] font-medium whitespace-nowrap text-positive"
      >
        <Check className="size-3" strokeWidth={2} aria-hidden="true" />
        已覆盖
      </span>
    );
  }
  return accepted ? (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-positive/35 bg-positive-bg px-2 text-[11px] font-medium whitespace-nowrap text-positive">
      <Check className="size-3" strokeWidth={2} aria-hidden="true" />
      已接受
    </span>
  ) : (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-warning/40 bg-warning-bg px-2 text-[11px] font-medium whitespace-nowrap text-warning">
      <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
      未读
    </span>
  );
}

export function ConflictCard({
  view,
  acceptedAt,
  expanded,
  timeZone,
  onToggle,
  onToggleAccept,
  onOverrideField,
}: {
  view: ConflictView;
  acceptedAt: string | null;
  expanded: boolean;
  timeZone: string;
  onToggle: () => void;
  onToggleAccept: () => void;
  onOverrideField: (field: string, side: Side) => Promise<void>;
}) {
  const bodyId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [overridingKey, setOverridingKey] = useState<string | null>(null);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const overridden = view.record.status === "overridden";
  const accepted = !overridden && acceptedAt != null;
  const fieldCount = view.record.conflicting_fields.length;
  const meta = [view.subtitle, `${fieldCount} 个字段冲突`, `冲突于 ${view.createdShort}`].filter(Boolean).join(" · ");

  const triggerOverride = async (field: string, side: Side) => {
    if (overridingKey) return;
    setOverridingKey(`${field}:${side}`);
    setOverrideError(null);
    try {
      await onOverrideField(field, side);
    } catch (err) {
      setOverrideError(formatUserError(err, "覆盖冲突字段").description);
    } finally {
      setOverridingKey(null);
    }
  };

  return (
    <article
      data-testid={`conflict-card-${view.id}`}
      data-state={overridden ? "overridden" : accepted ? "accepted" : "unread"}
      data-expanded={expanded ? "true" : "false"}
      className={cn("@container rounded-lg border bg-card", accepted || overridden ? "border-border" : "border-warning/40")}
    >
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={onToggle}
          data-testid="conflict-card-toggle"
          className="flex w-full min-w-0 items-start gap-3 rounded-lg px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:px-3"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[11px] leading-4 font-medium text-muted-foreground">
                {view.typeLabel}
              </span>
              <span className="min-w-0 truncate text-sm font-semibold text-foreground">{view.title}</span>
            </span>
            <span className="num text-xs leading-5 text-muted-foreground">{meta}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 pt-0.5">
            <StatusPill accepted={accepted} overridden={overridden} />
            <ChevronDown
              className={cn("size-4 text-muted-foreground transition-transform duration-150", expanded && "rotate-180")}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
        </button>
      </h3>

      {expanded && (
        <div id={bodyId} className="flex flex-col gap-3 border-t border-border px-4 pt-3 pb-3.5 max-md:px-3">
          <p className="text-xs leading-5 text-foreground" data-testid="conflict-overwrite-sentence">
            {overwriteSentence(view)}
          </p>
          <FieldCompareTable
            view={view}
            overridingKey={overridingKey}
            onOverride={(field, side) => void triggerOverride(field, side)}
          />
          {overrideError && (
            <div
              role="alert"
              data-testid="conflict-override-error"
              className="rounded-md border border-negative/35 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              {overrideError}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((o) => !o)}
              className="inline-flex min-h-8 items-center gap-1 rounded-md px-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Info className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              技术细节
              <ChevronDown
                className={cn("size-3.5 shrink-0 transition-transform duration-150", detailsOpen && "rotate-180")}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
            <div className="flex flex-wrap items-center gap-2">
              {overridden ? (
                <span
                  data-testid="conflict-overridden-note"
                  className="inline-flex items-center gap-1 text-xs font-medium text-positive"
                >
                  <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  已手动覆盖（修订 r{view.record.resolved_revision}）
                </span>
              ) : (
                <>
                  {accepted && acceptedAt && Number.isFinite(Date.parse(acceptedAt)) && (
                    <span className="num text-xs text-muted-foreground" data-testid="conflict-accepted-at">
                      已于 {formatInstant(acceptedAt, timeZone).short} 接受
                    </span>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant={accepted ? "outline" : "default"}
                    onClick={onToggleAccept}
                    data-testid="conflict-accept-toggle"
                  >
                    {accepted ? (
                      <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    )}
                    {accepted ? "标为未读" : "接受现状"}
                  </Button>
                </>
              )}
            </div>
          </div>
          {detailsOpen && <TechDetails view={view} timeZone={timeZone} />}
        </div>
      )}
    </article>
  );
}

function DeviceHeader({ device }: { device: DeviceLabel }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate text-foreground">{device.label}</span>
      {device.isSelf && device.name && <span className="truncate font-normal">{device.name}</span>}
    </span>
  );
}

/** 逐字段三方对比：容器 ≥ 32rem 四列表格；更窄时每个字段一块、三行「标签 | 值」，不横向溢出。 */
export function FieldCompareTable({
  view,
  overridingKey,
  onOverride,
}: {
  view: ConflictView;
  overridingKey: string | null;
  onOverride: (field: string, side: Side) => void;
}) {
  const [first, second] = view.order;
  const device = (s: Side) => (s === "local" ? view.local : view.remote);
  const outcomeOf = (s: Side, f: { winner: Side }): Outcome => (f.winner === s ? "kept" : "overwritten");
  return (
    <div role="table" aria-label={`${view.title}：逐字段三方对比`} className="flex flex-col" data-testid="conflict-field-table">
      <div
        role="row"
        className="hidden gap-2 border-b border-border px-2 pb-1.5 text-[11px] font-medium text-muted-foreground @lg:grid @lg:grid-cols-[6.5rem_repeat(3,minmax(0,1fr))]"
      >
        <span role="columnheader" className="-ml-2">字段</span>
        <span role="columnheader">共同基线</span>
        <span role="columnheader">
          <DeviceHeader device={device(first)} />
        </span>
        <span role="columnheader">
          <DeviceHeader device={device(second)} />
        </span>
      </div>
      {view.fields.map((f) => (
        <div
          role="row"
          key={f.field}
          data-testid={`conflict-field-${f.field}`}
          className="grid grid-cols-1 gap-1 border-b border-border py-2 last:border-b-0 @lg:grid-cols-[6.5rem_repeat(3,minmax(0,1fr))] @lg:items-start @lg:gap-2"
        >
          <span role="rowheader" className={cn("text-xs font-medium text-foreground @lg:pt-1.5", !f.labelKnown && "font-mono")}>
            {f.label}
          </span>
          <ValueCell side="base" label="共同基线" value={f.base} outcome="base" />
          <ValueCell
            side={first}
            label={device(first).label}
            value={f[first]}
            outcome={outcomeOf(first, f)}
            field={f.field}
            overriding={overridingKey === `${f.field}:${first}`}
            overrideBusy={overridingKey !== null}
            onOverride={onOverride}
          />
          <ValueCell
            side={second}
            label={device(second).label}
            value={f[second]}
            outcome={outcomeOf(second, f)}
            field={f.field}
            overriding={overridingKey === `${f.field}:${second}`}
            overrideBusy={overridingKey !== null}
            onOverride={onOverride}
          />
        </div>
      ))}
    </div>
  );
}

function ValueCell({
  side,
  label,
  value,
  outcome,
  field,
  overriding = false,
  overrideBusy = false,
  onOverride,
}: {
  side: "base" | Side;
  label: string;
  value: FormattedValue;
  outcome: Outcome;
  field?: string;
  overriding?: boolean;
  overrideBusy?: boolean;
  onOverride?: (field: string, side: Side) => void;
}) {
  return (
    <div
      role="cell"
      data-side={side}
      data-outcome={outcome}
      className={cn(
        "grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-start gap-2 rounded-md px-2 py-1.5 @lg:block",
        outcome === "kept" && "bg-positive-bg",
        outcome === "overwritten" && "bg-warning-bg",
      )}
    >
      <span className="pt-px text-xs text-muted-foreground @lg:hidden">{label}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span
          title={value.title}
          className={cn(
            "min-w-0 text-sm text-foreground [overflow-wrap:anywhere]",
            value.empty && "text-muted-foreground",
            value.mono && "font-mono text-xs",
          )}
        >
          {value.text}
        </span>
        {outcome === "kept" && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-positive">
            <Check className="size-3" strokeWidth={2} aria-hidden="true" />
            现值
          </span>
        )}
        {outcome === "overwritten" && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
            <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden="true" />
            被覆盖
          </span>
        )}
        {(side === "local" || side === "remote") && field && onOverride && (
          <Button
            type="button"
            size="xs"
            variant={outcome === "kept" ? "secondary" : "outline"}
            disabled={outcome === "kept" || overrideBusy}
            aria-busy={overriding}
            data-testid={`conflict-override-${field}-${side}`}
            onClick={() => onOverride(field, side)}
            className="mt-1 w-fit"
          >
            {overriding ? "覆盖中…" : side === "local" ? "选用本地" : "选用远端"}
          </Button>
        )}
      </span>
    </div>
  );
}

function TechDetails({ view, timeZone }: { view: ConflictView; timeZone: string }) {
  const r = view.record;
  const rows: [string, string][] = [
    ["冲突编号", r.conflict_id],
    ["实体", `${r.entity_type} · ${r.entity_id}`],
    ["修订号", `基线 r${r.base_revision} → 服务端 r${r.server_revision} → 合并后 r${r.resolved_revision}`],
    ["解决方设备", r.local_device_id],
    ["对方设备", r.remote_device_id],
    ["胜出设备", r.winner_device_id],
    ["审计记录", r.audit_id],
    ["规则", `${r.resolution} · ${r.status}`],
    ["冲突时间", `${view.createdFull}（${timeZone}）`],
  ];
  // FieldConflict.winning_value / losing_value 与上表「现值 / 被覆盖」同源，这里只补字段原名供核对
  const rawFields = r.conflicting_fields.map((fc: FieldConflict) => fc.field).join(", ");
  return (
    <dl
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md bg-muted/40 px-3 py-2.5 text-xs"
      data-testid="conflict-tech-details"
    >
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="font-mono [overflow-wrap:anywhere] text-foreground">{v}</dd>
        </div>
      ))}
      <dt className="text-muted-foreground">字段原名</dt>
      <dd className="font-mono [overflow-wrap:anywhere] text-foreground">{rawFields}</dd>
    </dl>
  );
}
