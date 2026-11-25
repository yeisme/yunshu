import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, Briefcase, FlaskConical, Pencil, Plus, Trash2 } from "lucide-react";
import { Ventures as VenturesApi } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { useWorkspace } from "@/lib/go";
import type { EntryRow } from "@/mygo";
import type { Subscription } from "@/lib/derive/subscriptions";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  allocatedMinor,
  allocatedShareBpForSubject,
  formatShareBp,
  invalidateRealVenturesCache,
  LINK_ROLE_LABEL,
  linksForEntry,
  linksForSubscription,
  shareDisclosureText,
  subscriptionSlug,
  useRealVentures,
  useVentures,
  validateCrossVentureShare,
  ventureActions,
  type VentureLink,
  type VentureLinkRole,
  type VentureSubjectKind,
} from "@/lib/ventures";

const PRESET_BPS = [10000, 8000, 6000, 5000, 4000, 2000];

interface SharedAttributionLink {
  link_id: string;
  venture_id: string;
  subject_kind: VentureSubjectKind;
  subject_id: string;
  role: VentureLinkRole;
  share_bp: number;
  note: string | null;
}

function useActiveVentureData() {
  const { info, version } = useWorkspace();
  const isReal = info?.dataset === "real";
  const demo = useVentures();
  const real = useRealVentures(isReal, version);

  return useMemo(() => {
    if (!isReal) {
      return {
        isReal: false,
        ventures: demo.ventures.map((v) => ({ venture_id: v.venture_id, name: v.name })),
        links: demo.links.map((l): SharedAttributionLink => ({
          link_id: l.link_id,
          venture_id: l.venture_id,
          subject_kind: l.subject_kind,
          subject_id: l.subject_id,
          role: l.role,
          share_bp: l.share_bp,
          note: l.note,
        })),
      };
    }
    return {
      isReal: true,
      ventures: real.ventures.map((v) => ({ venture_id: v.venture_id, name: v.name })),
      links: real.links.map((l): SharedAttributionLink => ({
        link_id: l.link_id,
        venture_id: l.venture_id,
        subject_kind: (["entry", "subscription", "asset"].includes(l.subject_kind)
          ? l.subject_kind
          : "entry") as VentureSubjectKind,
        subject_id: l.subject_id,
        role: (["cost", "revenue", "both", "shared"].includes(l.role)
          ? l.role
          : "cost") as VentureLinkRole,
        share_bp: l.share_bp,
        note: l.note,
      })),
    };
  }, [isReal, demo.ventures, demo.links, real.ventures, real.links]);
}

function matchEntryLinks(links: SharedAttributionLink[], entryId: string): SharedAttributionLink[] {
  return links.filter((l) => l.subject_kind === "entry" && l.subject_id === entryId);
}

function matchSubscriptionLinks(links: SharedAttributionLink[], subIdOrName: string, altName?: string): SharedAttributionLink[] {
  const n1 = subscriptionSlug(subIdOrName);
  const n2 = altName ? subscriptionSlug(altName) : null;
  return links.filter((l) => {
    if (l.subject_kind !== "subscription") return false;
    const cur = subscriptionSlug(l.subject_id);
    return cur === n1 || (n2 != null && cur === n2);
  });
}

/** 订阅行/卡片上的紧凑归属标签：「视频创作 · 60%」（含悬停显式分摊说明） */
export function VentureSubscriptionTags({ subscriptionIdOrName }: { subscriptionIdOrName: string }) {
  const { isReal, ventures, links } = useActiveVentureData();
  const matched = isReal
    ? matchSubscriptionLinks(links, subscriptionIdOrName)
    : linksForSubscription(links as VentureLink[], subscriptionIdOrName);
  if (matched.length === 0) return null;
  const nameOf = new Map(ventures.map((v) => [v.venture_id, v.name]));
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {matched.map((link) => {
        const vName = nameOf.get(link.venture_id) ?? "已归档事业";
        return (
          <Badge
            key={link.link_id}
            variant="outline"
            className="num h-5 gap-1 px-1.5 text-[11px] font-normal text-foreground"
            title={`${vName} · ${shareDisclosureText(link.share_bp, link.role)}`}
          >
            <Briefcase className="size-3 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            {vName} · {formatShareBp(link.share_bp)}
          </Badge>
        );
      })}
    </span>
  );
}

/** 账本流水表里的紧凑归属标签 */
export function VentureEntryTags({ entryId }: { entryId: string }) {
  const { isReal, ventures, links } = useActiveVentureData();
  const matched = isReal ? matchEntryLinks(links, entryId) : linksForEntry(links as VentureLink[], entryId);
  if (matched.length === 0) return null;
  const nameOf = new Map(ventures.map((v) => [v.venture_id, v.name]));
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {matched.map((link) => {
        const vName = nameOf.get(link.venture_id) ?? "事业";
        return (
          <Badge
            key={link.link_id}
            variant="outline"
            className="num h-5 gap-1 px-1.5 text-[11px] font-normal text-muted-foreground"
            title={`${vName} · ${shareDisclosureText(link.share_bp, link.role)}`}
          >
            <Briefcase className="size-3" strokeWidth={1.75} aria-hidden="true" />
            {vName} · {formatShareBp(link.share_bp)}
          </Badge>
        );
      })}
    </span>
  );
}

/**
 * 账本行详情抽屉内的「归属事业」区块（spec/venture-pnl.md §4.2）：
 * 显示当前归属与 share_bp，支持「编辑」弹窗修改 role 与 share_bp、新增归属与取消挂载。
 */
export function EntryVentureSection({ row }: { row: EntryRow }) {
  const { isReal, ventures, links } = useActiveVentureData();
  const matched = matchEntryLinks(links, row.entry_id);
  const usedBp = allocatedShareBpForSubject(links, "entry", row.entry_id);
  const remainBp = Math.max(0, 10000 - usedBp);
  const nameOf = new Map(ventures.map((v) => [v.venture_id, v.name]));

  const [adding, setAdding] = useState(false);
  const [ventureId, setVentureId] = useState(ventures[0]?.venture_id ?? "");
  const [role, setRole] = useState<VentureLinkRole>(row.direction === "income" ? "revenue" : "cost");
  const [pct, setPct] = useState(String(Math.min(60, remainBp / 100 || 60)));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");

  const handleAdd = async () => {
    const targetVentureId = ventureId || ventures[0]?.venture_id;
    if (!targetVentureId) {
      setError("请先在「事业」页创建一个事业");
      return;
    }
    const bp = Math.round((Number(pct) || 0) * 100);
    const check = validateCrossVentureShare(links, {
      venture_id: targetVentureId,
      subject_kind: "entry",
      subject_id: row.entry_id,
      share_bp: bp,
      upsertSameVenture: isReal,
    });
    if (!check.ok) {
      setError(check.error ?? "跨事业分摊超过 100%");
      return;
    }

    if (isReal) {
      setSaving(true);
      setError(null);
      try {
        await VenturesApi.linkSubjectDetail({
          venture_id: targetVentureId,
          subject_kind: "entry",
          subject_id: row.entry_id,
          role,
          share_bp: bp,
          attribution: bp === 10000 ? "direct" : "allocated",
          note: "从账本行详情反向挂载",
        });
        invalidateRealVenturesCache();
        setLiveMsg(`已归属到「${nameOf.get(targetVentureId) ?? "事业"}」（${formatShareBp(bp)}）`);
        setAdding(false);
      } catch (e) {
        setError(formatUserError(e, "保存账目归属").inlineText);
      } finally {
        setSaving(false);
      }
      return;
    }

    const res = ventureActions.addLink({
      venture_id: targetVentureId,
      subject_kind: "entry",
      subject_id: row.entry_id,
      subject_label: row.merchant_name ?? "未知商户",
      category_id: row.category_id,
      role,
      share_bp: bp,
      cost_bucket: role === "revenue" ? null : row.category_id === "cat_subscription" ? "subscription" : "one_time",
      revenue_source: role === "revenue" ? "账本挂入" : null,
      amount_minor: row.amount_minor,
      business_date: row.business_date,
      note: "从账本行详情反向挂载",
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setLiveMsg(`已归属到「${nameOf.get(targetVentureId) ?? "事业"}」（${formatShareBp(bp)}）`);
    setAdding(false);
  };

  return (
    <div className="flex flex-col gap-3 border-t pt-4">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveMsg}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Briefcase className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          归属事业
        </span>
        {!isReal && (
          <span className="inline-flex items-center gap-1 text-[11px] text-warning">
            <FlaskConical className="size-3" aria-hidden="true" />
            演示归属
          </span>
        )}
      </div>

      {matched.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          未归属任何事业（0% 计入事业成本）。不会自动猜归属，可手动挂到事业并指定比例。
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {matched.map((link) => (
            <EditableLinkRow
              key={link.link_id}
              link={link}
              subjectLabel={row.merchant_name ?? row.entry_id}
              ventureName={nameOf.get(link.venture_id) ?? "事业"}
              isReal={isReal}
              allLinks={links}
              onAnnounce={setLiveMsg}
            />
          ))}
        </ul>
      )}

      {remainBp > 0 && ventures.length > 0 && (
        adding ? (
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
            <div className="grid grid-cols-2 gap-2">
              <Select value={ventureId || ventures[0]?.venture_id} onValueChange={setVentureId}>
                <SelectTrigger className="w-full max-md:data-[size=sm]:h-10" size="sm" aria-label="选择归属事业">
                  <SelectValue placeholder="选择事业" />
                </SelectTrigger>
                <SelectContent>
                  {ventures.map((v) => (
                    <SelectItem key={v.venture_id} value={v.venture_id}>
                      {v.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={role} onValueChange={(v) => setRole(v as VentureLinkRole)}>
                <SelectTrigger className="w-full max-md:data-[size=sm]:h-10" size="sm" aria-label="选择收支角色">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cost">成本（cost）</SelectItem>
                  <SelectItem value="revenue">收入（revenue）</SelectItem>
                  <SelectItem value="both">收支共用（both）</SelectItem>
                  <SelectItem value="shared">分摊费用（shared）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {PRESET_BPS.filter((bp) => bp <= remainBp).map((bp) => (
                <Button
                  key={bp}
                  type="button"
                  size="xs"
                  className="max-md:h-9 max-md:px-3"
                  variant={Number(pct) * 100 === bp ? "secondary" : "outline"}
                  onClick={() => setPct(String(bp / 100))}
                >
                  {formatShareBp(bp)}
                </Button>
              ))}
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  min={1}
                  max={remainBp / 100}
                  value={pct}
                  onChange={(e) => setPct(e.target.value)}
                  className="num h-6 w-16 px-2 text-xs max-md:h-10 max-md:w-20"
                  aria-label="分摊比例百分比"
                />
                <span className="text-xs text-muted-foreground">%</span>
              </div>
            </div>
            <p className="num text-[11px] text-muted-foreground">
              按 {pct || 0}% 计入：
              {money(allocatedMinor(row.amount_minor, Math.round((Number(pct) || 0) * 100)), row.currency)}
              （剩余可分配 {formatShareBp(remainBp)}）
            </p>
            {error && (
              <p className="text-xs text-negative" role="alert">
                {error}
              </p>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <Button type="button" size="xs" className="max-md:h-9 max-md:px-3" variant="ghost" onClick={() => setAdding(false)} disabled={saving}>
                取消
              </Button>
              <Button type="button" size="xs" className="max-md:h-9 max-md:px-3" onClick={() => void handleAdd()} disabled={saving}>
                {saving ? "保存中…" : "保存归属"}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="self-start max-md:h-9 max-md:px-3"
            onClick={() => {
              setVentureId(ventures[0]?.venture_id ?? "");
              setPct(String(Math.min(60, remainBp / 100)));
              setError(null);
              setAdding(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {matched.length > 0 ? "再分摊到其他事业" : "挂到事业"}
          </Button>
        )
      )}
    </div>
  );
}

/**
 * 订阅详情里的「事业归属」区块（spec/venture-pnl.md §3.2 三种处理方式）：
 * 全额归事业（100%） / 按比例分摊（如 60%） / 不归事业（0%）。
 */
export function SubscriptionVentureSection({ subscription }: { subscription: Subscription }) {
  const { isReal, ventures, links } = useActiveVentureData();
  const subjectId = isReal ? subscription.subscription_id : subscriptionSlug(subscription.merchant_name);
  const matched = matchSubscriptionLinks(links, subjectId, subscription.merchant_name);
  const usedBp = allocatedShareBpForSubject(links, "subscription", subjectId);
  const remainBp = Math.max(0, 10000 - usedBp);
  const nameOf = new Map(ventures.map((v) => [v.venture_id, v.name]));

  const [adding, setAdding] = useState(false);
  const [ventureId, setVentureId] = useState(ventures[0]?.venture_id ?? "");
  const [pct, setPct] = useState("60");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");

  const handleAdd = async (overrideBp?: number) => {
    const targetVentureId = ventureId || ventures[0]?.venture_id;
    if (!targetVentureId) {
      setError("请先在「事业」页创建一个事业");
      return;
    }
    const bp = overrideBp ?? Math.round((Number(pct) || 0) * 100);
    const check = validateCrossVentureShare(links, {
      venture_id: targetVentureId,
      subject_kind: "subscription",
      subject_id: subjectId,
      share_bp: bp,
      upsertSameVenture: isReal,
    });
    if (!check.ok) {
      setError(check.error ?? "跨事业分摊超过 100%");
      return;
    }

    if (isReal) {
      setSaving(true);
      setError(null);
      try {
        await VenturesApi.linkSubjectDetail({
          venture_id: targetVentureId,
          subject_kind: "subscription",
          subject_id: subjectId,
          role: "cost",
          share_bp: bp,
          attribution: bp === 10000 ? "direct" : "allocated",
          note: bp === 10000 ? "全额归事业" : `按 ${formatShareBp(bp)} 分摊给事业`,
        });
        invalidateRealVenturesCache();
        setLiveMsg(`已将「${subscription.merchant_name}」按 ${formatShareBp(bp)} 归属事业`);
        setAdding(false);
      } catch (e) {
        setError(formatUserError(e, "保存账目归属").inlineText);
      } finally {
        setSaving(false);
      }
      return;
    }

    const res = ventureActions.addLink({
      venture_id: targetVentureId,
      subject_kind: "subscription",
      subject_id: subscription.subscription_id,
      subject_label: subscription.merchant_name,
      category_id: subscription.category_id,
      role: "cost",
      share_bp: bp,
      cost_bucket: "subscription",
      amount_minor: subscription.monthly_minor ?? subscription.price_minor ?? 0,
      business_date: subscription.started_on ?? "2026-11-23",
      recurring_months: ["2026-11"],
      note: bp === 10000 ? "全额归事业" : `按 ${formatShareBp(bp)} 分摊给事业`,
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setLiveMsg(`已将「${subscription.merchant_name}」按 ${formatShareBp(bp)} 归属事业`);
    setAdding(false);
  };

  return (
    <div className="mt-2 flex flex-col gap-2.5 border-t pt-3">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveMsg}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Briefcase className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          归属事业{isReal ? "" : "（演示分摊）"}
        </span>
        <span className="num text-[11px] text-muted-foreground">
          {usedBp === 0
            ? "不归事业 · 0% 计入"
            : usedBp === 10000
              ? "全额归事业 · 100% 计入"
              : `已分摊 ${formatShareBp(usedBp)} · 其余 ${formatShareBp(remainBp)} 为个人消费`}
        </span>
      </div>

      {matched.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {matched.map((link) => (
            <EditableLinkRow
              key={link.link_id}
              link={link}
              subjectLabel={subscription.merchant_name}
              ventureName={nameOf.get(link.venture_id) ?? "事业"}
              isReal={isReal}
              allLinks={links}
              onAnnounce={setLiveMsg}
            />
          ))}
        </ul>
      )}

      {remainBp > 0 && ventures.length > 0 && (
        adding ? (
          <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2.5">
            <Select value={ventureId || ventures[0]?.venture_id} onValueChange={setVentureId}>
              <SelectTrigger className="w-full max-md:data-[size=sm]:h-10" size="sm" aria-label="选择归属事业">
                <SelectValue placeholder="选择事业" />
              </SelectTrigger>
              <SelectContent>
                {ventures.map((v) => (
                  <SelectItem key={v.venture_id} value={v.venture_id}>
                    {v.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex flex-wrap items-center gap-1.5">
              {remainBp === 10000 && (
                <Button type="button" size="xs" className="max-md:h-9 max-md:px-3" variant="outline" onClick={() => void handleAdd(10000)} disabled={saving}>
                  全额归事业（100%）
                </Button>
              )}
              {[6000, 5000, 4000, 2000]
                .filter((bp) => bp <= remainBp)
                .map((bp) => (
                  <Button
                    key={bp}
                    type="button"
                    size="xs"
                    className="max-md:h-9 max-md:px-3"
                    variant={Number(pct) * 100 === bp ? "secondary" : "outline"}
                    onClick={() => setPct(String(bp / 100))}
                  >
                    按 {formatShareBp(bp)} 分摊
                  </Button>
                ))}
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  min={1}
                  max={remainBp / 100}
                  value={pct}
                  onChange={(e) => setPct(e.target.value)}
                  className="num h-6 w-14 px-1.5 text-xs max-md:h-10 max-md:w-16"
                  aria-label="自定义分摊百分比"
                />
                <span className="text-xs text-muted-foreground">%</span>
              </div>
            </div>
            {error && (
              <p className="text-xs text-negative" role="alert">
                {error}
              </p>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <Button type="button" size="xs" className="max-md:h-9 max-md:px-3" variant="ghost" onClick={() => setAdding(false)} disabled={saving}>
                取消
              </Button>
              <Button type="button" size="xs" className="max-md:h-9 max-md:px-3" onClick={() => void handleAdd()} disabled={saving}>
                {saving ? "保存中…" : `按 ${pct || 0}% 计入事业成本`}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="self-start max-md:h-9 max-md:px-3"
            onClick={() => {
              setVentureId(ventures[0]?.venture_id ?? "");
              setPct(String(Math.min(60, remainBp / 100)));
              setError(null);
              setAdding(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {matched.length > 0 ? "添加其他事业分摊" : "挂到事业（全额或按比例）"}
          </Button>
        )
      )}
    </div>
  );
}

function EditableLinkRow({
  link,
  subjectLabel,
  ventureName,
  isReal,
  allLinks,
  onAnnounce,
}: {
  link: SharedAttributionLink;
  subjectLabel: string;
  ventureName: string;
  isReal: boolean;
  allLinks: SharedAttributionLink[];
  onAnnounce: (msg: string) => void;
}) {
  const roleId = useId();
  const pctId = useId();
  const errId = useId();
  const [editOpen, setEditOpen] = useState(false);
  const [role, setRole] = useState<VentureLinkRole>(link.role);
  const [pct, setPct] = useState(String(link.share_bp / 100));
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editOpen) return;
    setRole(link.role);
    setPct(String(link.share_bp / 100));
    setErr(null);
  }, [editOpen, link]);

  const parsedPct = pct.trim() === "" ? Number.NaN : Number(pct);
  const nextBp = Number.isFinite(parsedPct) ? Math.round(parsedPct * 100) : Number.NaN;
  const check = useMemo(() => {
    if (!Number.isFinite(nextBp)) {
      return { ok: false, usedElsewhereBp: 0, remainingBp: 10000, error: "请输入 0 到 100 之间的比例" };
    }
    return validateCrossVentureShare(allLinks, {
      venture_id: link.venture_id,
      subject_kind: link.subject_kind,
      subject_id: link.subject_id,
      share_bp: nextBp,
      exclude_link_id: link.link_id,
      upsertSameVenture: isReal,
    });
  }, [allLinks, link, nextBp, isReal]);

  const activeError = !check.ok ? (check.error ?? "跨事业分摊超过 100%") : err;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!check.ok) {
      setErr(check.error ?? "跨事业分摊超过 100%");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      if (isReal) {
        await VenturesApi.linkSubjectDetail({
          venture_id: link.venture_id,
          subject_kind: link.subject_kind,
          subject_id: link.subject_id,
          role,
          share_bp: nextBp,
          attribution: nextBp === 10000 ? "direct" : "allocated",
          note: link.note,
        });
        invalidateRealVenturesCache();
      } else {
        const res = ventureActions.updateLink(link.link_id, { role, share_bp: nextBp });
        if (!res.ok) {
          setErr(res.error);
          return;
        }
      }
      onAnnounce(`已更新「${subjectLabel}」在「${ventureName}」的归因：${LINK_ROLE_LABEL[role]} · ${formatShareBp(nextBp)}`);
      setEditOpen(false);
    } catch (ex) {
      setErr(formatUserError(ex, "更新事业归因").inlineText);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (isReal) {
      await VenturesApi.unlinkSubject(link.venture_id, link.subject_kind, link.subject_id);
      invalidateRealVenturesCache();
    } else {
      ventureActions.removeLink(link.link_id);
    }
    onAnnounce(`已从「${ventureName}」取消归属「${subjectLabel}」`);
  };

  return (
    <li className="flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="font-medium text-foreground">{ventureName}</span>
          <span className="num ml-1.5 text-muted-foreground">
            · {LINK_ROLE_LABEL[link.role]} · {shareDisclosureText(link.share_bp, link.role)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            className="max-md:h-9 max-md:px-3"
            variant="ghost"
            aria-label={`编辑「${ventureName}」归因角色与分摊比例`}
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="size-3" aria-hidden="true" />
            编辑
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-negative hover:text-negative max-md:size-10 max-md:px-0"
            onClick={() => void remove()}
            aria-label={`取消归属到 ${ventureName}`}
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <Dialog open={editOpen} onOpenChange={(next) => !next && !saving && setEditOpen(false)}>
        <DialogContent size="sm" preventOutsideClose={saving}>
          <DialogHeader>
            <DialogTitle>编辑归因 · {ventureName}</DialogTitle>
            <DialogDescription>
              调整「{subjectLabel}」在该事业中的角色与分摊比例（同一对象 Σshare_bp ≤ 100%）。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void save(e)} noValidate className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={roleId} className="text-xs font-medium text-foreground">
                收支角色（role）
              </label>
              <Select value={role} onValueChange={(v) => setRole(v as VentureLinkRole)}>
                <SelectTrigger id={roleId} size="sm" className="w-full max-sm:data-[size=sm]:h-11" aria-label="收支角色">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cost">成本（cost）</SelectItem>
                  <SelectItem value="revenue">收入（revenue）</SelectItem>
                  <SelectItem value="both">收支共用（both）</SelectItem>
                  <SelectItem value="shared">分摊费用（shared）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={pctId} className="text-xs font-medium text-foreground">
                分摊比例（%）
              </label>
              <div className="flex items-center gap-1.5">
                <Input
                  id={pctId}
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={pct}
                  onChange={(e) => {
                    setPct(e.target.value);
                    setErr(null);
                  }}
                  aria-invalid={activeError != null}
                  aria-describedby={activeError ? errId : undefined}
                  className="num h-8 w-24 px-2 text-xs max-sm:h-11"
                />
                <span className="text-xs text-muted-foreground">
                  %（剩余上限 {formatShareBp(check.remainingBp)}）
                </span>
              </div>
            </div>
            {activeError && (
              <p
                id={errId}
                role="alert"
                className="flex items-start gap-1.5 rounded-md border border-negative/40 bg-negative-bg px-2.5 py-2 text-xs text-negative"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{activeError}</span>
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={() => setEditOpen(false)} disabled={saving}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={saving || !check.ok} className={cn("max-sm:h-11", saving && "opacity-75")}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </li>
  );
}
