import { useState } from "react";
import { Briefcase, FlaskConical, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { EntryRow } from "@/mygo";
import type { Subscription } from "@/lib/derive/subscriptions";
import { money } from "@/lib/format";
import {
  allocatedMinor,
  allocatedShareBpForSubject,
  formatShareBp,
  linksForEntry,
  linksForSubscription,
  shareDisclosureText,
  useVentures,
  ventureActions,
  type VentureLink,
  type VentureLinkRole,
} from "@/lib/ventures";

const PRESET_BPS = [10000, 8000, 6000, 5000, 4000, 2000];

/** 订阅行/卡片上的紧凑归属标签：「视频创作 · 60%」（含悬停显式分摊说明） */
export function VentureSubscriptionTags({ subscriptionIdOrName }: { subscriptionIdOrName: string }) {
  const { ventures, links } = useVentures();
  const matched = linksForSubscription(links, subscriptionIdOrName);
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
            <Briefcase className="size-3 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            {vName} · {formatShareBp(link.share_bp)}
          </Badge>
        );
      })}
    </span>
  );
}

/** 账本流水表里的紧凑归属标签 */
export function VentureEntryTags({ entryId }: { entryId: string }) {
  const { ventures, links } = useVentures();
  const matched = linksForEntry(links, entryId);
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
            <Briefcase className="size-3" strokeWidth={1.75} aria-hidden />
            {vName} · {formatShareBp(link.share_bp)}
          </Badge>
        );
      })}
    </span>
  );
}

/**
 * 账本行详情抽屉内的「归属事业」区块（spec/venture-pnl.md §4.2）：
 * 显示当前归属与 share_bp，支持修改比例、新增归属与取消挂载。
 */
export function EntryVentureSection({ row }: { row: EntryRow }) {
  const { ventures, links } = useVentures();
  const matched = linksForEntry(links, row.entry_id);
  const usedBp = allocatedShareBpForSubject(links, "entry", row.entry_id);
  const remainBp = Math.max(0, 10000 - usedBp);
  const nameOf = new Map(ventures.map((v) => [v.venture_id, v.name]));

  const [adding, setAdding] = useState(false);
  const [ventureId, setVentureId] = useState(ventures[0]?.venture_id ?? "");
  const [role, setRole] = useState<VentureLinkRole>(row.direction === "income" ? "revenue" : "cost");
  const [pct, setPct] = useState(String(Math.min(60, remainBp / 100 || 60)));
  const [error, setError] = useState<string | null>(null);

  const handleAdd = () => {
    const targetVentureId = ventureId || ventures[0]?.venture_id;
    if (!targetVentureId) {
      setError("请先在「事业」页创建一个事业");
      return;
    }
    const bp = Math.round((Number(pct) || 0) * 100);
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
    setAdding(false);
  };

  return (
    <div className="flex flex-col gap-3 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Briefcase className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          归属事业
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] text-warning">
          <FlaskConical className="size-3" aria-hidden />
          演示归属
        </span>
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
              ventureName={nameOf.get(link.venture_id) ?? "事业"}
            />
          ))}
        </ul>
      )}

      {remainBp > 0 && ventures.length > 0 && (
        adding ? (
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
            <div className="grid grid-cols-2 gap-2">
              <Select value={ventureId || ventures[0]?.venture_id} onValueChange={setVentureId}>
                <SelectTrigger className="w-full" size="sm" aria-label="选择归属事业">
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
                <SelectTrigger className="w-full" size="sm" aria-label="选择收支角色">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cost">计入成本</SelectItem>
                  <SelectItem value="revenue">计入收入</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {PRESET_BPS.filter((bp) => bp <= remainBp).map((bp) => (
                <Button
                  key={bp}
                  type="button"
                  size="xs"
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
                  className="num h-6 w-16 px-2 text-xs"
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
            {error && <p className="text-xs text-negative">{error}</p>}
            <div className="flex items-center justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setAdding(false)}>
                取消
              </Button>
              <Button size="xs" onClick={handleAdd}>
                保存归属
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="xs"
            variant="outline"
            className="self-start"
            onClick={() => {
              setVentureId(ventures[0]?.venture_id ?? "");
              setPct(String(Math.min(60, remainBp / 100)));
              setError(null);
              setAdding(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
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
  const { ventures, links } = useVentures();
  const matched = linksForSubscription(links, subscription.subscription_id);
  const usedBp = allocatedShareBpForSubject(links, "subscription", subscription.subscription_id);
  const remainBp = Math.max(0, 10000 - usedBp);
  const nameOf = new Map(ventures.map((v) => [v.venture_id, v.name]));

  const [adding, setAdding] = useState(false);
  const [ventureId, setVentureId] = useState(ventures[0]?.venture_id ?? "");
  const [pct, setPct] = useState("60");
  const [error, setError] = useState<string | null>(null);

  const handleAdd = (overrideBp?: number) => {
    const targetVentureId = ventureId || ventures[0]?.venture_id;
    if (!targetVentureId) {
      setError("请先在「事业」页创建一个事业");
      return;
    }
    const bp = overrideBp ?? Math.round((Number(pct) || 0) * 100);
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
    setAdding(false);
  };

  return (
    <div className="mt-2 flex flex-col gap-2.5 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Briefcase className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          归属事业（演示分摊）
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
              ventureName={nameOf.get(link.venture_id) ?? "事业"}
            />
          ))}
        </ul>
      )}

      {remainBp > 0 && ventures.length > 0 && (
        adding ? (
          <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2.5">
            <Select value={ventureId || ventures[0]?.venture_id} onValueChange={setVentureId}>
              <SelectTrigger className="w-full" size="sm" aria-label="选择归属事业">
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
                <Button size="xs" variant="outline" onClick={() => handleAdd(10000)}>
                  全额归事业（100%）
                </Button>
              )}
              {[6000, 5000, 4000, 2000]
                .filter((bp) => bp <= remainBp)
                .map((bp) => (
                  <Button
                    key={bp}
                    size="xs"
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
                  className="num h-6 w-14 px-1.5 text-xs"
                  aria-label="自定义分摊百分比"
                />
                <span className="text-xs text-muted-foreground">%</span>
              </div>
            </div>
            {error && <p className="text-xs text-negative">{error}</p>}
            <div className="flex items-center justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setAdding(false)}>
                取消
              </Button>
              <Button size="xs" onClick={() => handleAdd()}>
                按 {pct || 0}% 计入事业成本
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="xs"
            variant="outline"
            className="self-start"
            onClick={() => {
              setVentureId(ventures[0]?.venture_id ?? "");
              setPct(String(Math.min(60, remainBp / 100)));
              setError(null);
              setAdding(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            {matched.length > 0 ? "添加其他事业分摊" : "挂到事业（全额或按比例）"}
          </Button>
        )
      )}
    </div>
  );
}

function EditableLinkRow({ link, ventureName }: { link: VentureLink; ventureName: string }) {
  const [editing, setEditing] = useState(false);
  const [pct, setPct] = useState(String(link.share_bp / 100));
  const [err, setErr] = useState<string | null>(null);

  const save = () => {
    const bp = Math.round((Number(pct) || 0) * 100);
    const res = ventureActions.updateLinkShare(link.link_id, bp);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    setErr(null);
    setEditing(false);
  };

  return (
    <li className="flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="font-medium text-foreground">{ventureName}</span>
          <span className="num ml-1.5 text-muted-foreground">
            · {shareDisclosureText(link.share_bp, link.role)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!editing && (
            <Button size="xs" variant="ghost" onClick={() => { setPct(String(link.share_bp / 100)); setErr(null); setEditing(true); }}>
              改比例
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            className="text-negative hover:text-negative"
            onClick={() => ventureActions.removeLink(link.link_id)}
            aria-label={`取消归属到 ${ventureName}`}
          >
            <Trash2 className="size-3" aria-hidden />
          </Button>
        </div>
      </div>
      {editing && (
        <div className="flex flex-col gap-1.5 pt-1">
          <div className="flex items-center gap-1.5">
            <Input
              type="number"
              min={1}
              max={100}
              value={pct}
              onChange={(e) => setPct(e.target.value)}
              className="num h-6 w-16 px-2 text-xs"
              aria-label="修改分摊百分比"
            />
            <span className="text-muted-foreground">%</span>
            <Button size="xs" onClick={save}>
              确定
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
              取消
            </Button>
          </div>
          {err && <p className="text-xs text-negative">{err}</p>}
        </div>
      )}
    </li>
  );
}
