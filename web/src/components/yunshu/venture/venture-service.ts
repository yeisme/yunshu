import {
  Ventures,
  type VentureLinkRequest,
  type VentureLinkWriteResult,
  type VentureSnapshot,
  type VentureUnlinkRequest,
  type VentureWriteRequest,
  type VentureWriteResult,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import {
  invalidateRealVenturesCache,
  ventureActions,
  type Venture,
  type VentureCostBucket,
  type VentureKind,
  type VentureLinkRole,
  type VentureStatus,
  type VentureSubjectKind,
} from "@/lib/ventures";
import {
  isValidYmd,
  simplePreviewHash,
  todayInShanghai,
} from "@/components/yunshu/shared/form-utils";

export const VENTURE_KIND_OPTIONS: readonly { value: VentureKind; label: string }[] = [
  { value: "content", label: "内容创作" },
  { value: "service", label: "服务咨询" },
  { value: "product", label: "产品开发" },
  { value: "other", label: "其他事业" },
] as const;

let previewAuditSeq = 0;
let previewLastHash = "";
const previewIdempotency = new Map<string, { fingerprint: string; result: unknown }>();

function toVentureSnapshot(v: Venture): VentureSnapshot {
  return {
    venture_id: v.venture_id,
    name: v.name,
    kind: v.kind,
    started_on: v.started_on,
    ended_on: v.ended_on,
    status: v.status,
    revenue_target_minor: v.revenue_target_minor,
    notes: v.notes,
    created_at: v.created_at,
    revision: v.revision ?? 1,
    updated_at: new Date().toISOString(),
  };
}

function buildPreviewVentureResult(
  action: string,
  before: VentureSnapshot | null,
  after: VentureSnapshot,
  nowIso: string,
): VentureWriteResult {
  previewAuditSeq += 1;
  const seq = previewAuditSeq;
  const auditId = `aud_vn_${seq.toString().padStart(4, "0")}`;
  const changeId = `chg_vn_${seq.toString().padStart(4, "0")}`;
  const beforeHash = before ? simplePreviewHash(JSON.stringify(before)) : "";
  const afterHash = simplePreviewHash(JSON.stringify(after));
  const prevEventHash = previewLastHash;
  const eventHash = simplePreviewHash(`${auditId}|${prevEventHash}|${action}|${beforeHash}|${afterHash}|${nowIso}`);
  previewLastHash = eventHash;

  return {
    venture_id: after.venture_id,
    status: after.status,
    revision: after.revision,
    audit_id: auditId,
    before_hash: beforeHash || undefined,
    after_hash: afterHash,
    prev_event_hash: prevEventHash || undefined,
    event_hash: eventHash,
    change_id: changeId,
    change_seq: seq,
    occurred_at: nowIso,
    idempotent_replay: false,
    venture: after,
  };
}

function buildPreviewLinkResult(
  action: string,
  venture: VentureSnapshot,
  linkId: string,
  link: VentureLinkWriteResult["link"],
  nowIso: string,
): VentureLinkWriteResult {
  previewAuditSeq += 1;
  const seq = previewAuditSeq;
  const auditId = `aud_vln_${seq.toString().padStart(4, "0")}`;
  const changeId = `chg_vln_${seq.toString().padStart(4, "0")}`;
  const afterHash = simplePreviewHash(JSON.stringify({ venture, link }));
  const prevEventHash = previewLastHash;
  const eventHash = simplePreviewHash(`${auditId}|${prevEventHash}|${action}|${afterHash}|${nowIso}`);
  previewLastHash = eventHash;

  return {
    venture_id: venture.venture_id,
    link_id: linkId,
    revision: venture.revision,
    audit_id: auditId,
    after_hash: afterHash,
    prev_event_hash: prevEventHash || undefined,
    event_hash: eventHash,
    change_id: changeId,
    change_seq: seq,
    occurred_at: nowIso,
    idempotent_replay: false,
    link,
    venture,
  };
}

/** 读取持久化事业快照（含乐观锁 revision）；真实桌面走 Ventures.listVentureSnapshots。 */
export async function listVentureSnapshots(): Promise<VentureSnapshot[]> {
  const res = await Ventures.listVentureSnapshots({ status: "all", limit: 200 });
  return res.items ?? [];
}

/** 获取单条事业的最新 revision（供需要预期版本但仅持有 venture_id 的场景使用）。 */
export async function resolveVentureRevision(ventureId: string, fallbackRevision?: number): Promise<number> {
  if (fallbackRevision && fallbackRevision > 0) return fallbackRevision;
  if (!isPreview()) {
    try {
      const snap = await Ventures.getVenture(ventureId);
      if (snap.revision > 0) return snap.revision;
    } catch {
      // 回落到默认版本 1，由后端校验
    }
  }
  return ventureActions.getVentureById(ventureId)?.revision ?? 1;
}

export interface CreateVentureContext {
  isReal: boolean;
  outputUnit?: string | null;
}

export async function createVentureRecord(
  req: VentureWriteRequest,
  ctx: CreateVentureContext,
): Promise<VentureWriteResult> {
  if (ctx.isReal && !isPreview()) {
    const res = await Ventures.createVentureRecord(req);
    invalidateRealVenturesCache();
    return res;
  }

  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  const name = (req.name ?? "").trim();
  if (!name) throw new Error("YUNSHU_INVALID_ARGUMENT: 事业名称 name 必填");
  const kind = (req.kind ?? "other").trim().toLowerCase() as VentureKind;
  if (!VENTURE_KIND_OPTIONS.some((o) => o.value === kind)) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的事业类型 kind: ${req.kind ?? ""}`);
  }
  const startedOn = (req.started_on ?? "").trim();
  if (!startedOn || !isValidYmd(startedOn)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: started_on 必填（YYYY-MM-DD）");
  }
  if (req.revenue_target_minor != null && req.revenue_target_minor < 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 目标收入不能为负数");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "create", req: { ...req, idempotency_key: "" } }));
  const hit = previewIdempotency.get(`create:${key}`);
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...(hit.result as VentureWriteResult), idempotent_replay: true };
  }

  const nowIso = new Date().toISOString();
  const created = ventureActions.createVenture({
    name,
    kind,
    started_on: startedOn,
    status: req.status === "paused" ? "paused" : "active",
    revenue_target_minor: req.revenue_target_minor ?? null,
    output_unit: ctx.outputUnit?.trim() || null,
    notes: req.notes?.trim() || null,
  });
  const res = buildPreviewVentureResult("venture.create", null, toVentureSnapshot(created), nowIso);
  previewIdempotency.set(`create:${key}`, { fingerprint: fp, result: res });
  return res;
}

export interface EditVentureContext {
  isReal: boolean;
  outputUnit?: string | null;
}

export async function updateVentureRecord(
  ventureId: string,
  req: VentureWriteRequest,
  ctx: EditVentureContext,
): Promise<VentureWriteResult> {
  if (ctx.isReal && !isPreview()) {
    const res = await Ventures.updateVentureRecord(ventureId, req);
    invalidateRealVenturesCache();
    return res;
  }

  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 编辑事业必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "edit", ventureId, req: { ...req, idempotency_key: "" } }));
  const hit = previewIdempotency.get(`edit:${key}`);
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...(hit.result as VentureWriteResult), idempotent_replay: true };
  }

  const existing = ventureActions.getVentureById(ventureId);
  if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到事业 ${ventureId}`);
  const curRev = existing.revision ?? 1;
  if (curRev !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${curRev}`);
  }
  if (existing.status === "ended") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 已归档结束的事业不可编辑");
  }

  const before = toVentureSnapshot(existing);
  const updated = ventureActions.updateVenture(ventureId, {
    ...(req.name ? { name: req.name } : {}),
    ...(req.kind ? { kind: req.kind as VentureKind } : {}),
    ...(req.started_on ? { started_on: req.started_on } : {}),
    ...(req.clear_ended_on ? { ended_on: null } : req.ended_on !== undefined ? { ended_on: req.ended_on || null } : {}),
    ...(req.status ? { status: req.status as VentureStatus } : {}),
    ...(req.clear_revenue_target
      ? { revenue_target_minor: null }
      : req.revenue_target_minor !== undefined
        ? { revenue_target_minor: req.revenue_target_minor }
        : {}),
    ...(req.clear_notes ? { notes: null } : req.notes !== undefined ? { notes: req.notes || null } : {}),
    ...(ctx.outputUnit !== undefined ? { output_unit: ctx.outputUnit } : {}),
  });
  if (!updated) throw new Error(`YUNSHU_NOT_FOUND: 找不到事业 ${ventureId}`);
  const nowIso = new Date().toISOString();
  const res = buildPreviewVentureResult("venture.edit", before, toVentureSnapshot(updated), nowIso);
  previewIdempotency.set(`edit:${key}`, { fingerprint: fp, result: res });
  return res;
}

export async function archiveVentureRecord(
  ventureId: string,
  req: VentureWriteRequest,
  ctx: { isReal: boolean },
): Promise<VentureWriteResult> {
  if (ctx.isReal && !isPreview()) {
    const res = await Ventures.archiveVentureRecord(ventureId, req);
    invalidateRealVenturesCache();
    return res;
  }

  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 归档事业必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "archive", ventureId, req: { ...req, idempotency_key: "" } }));
  const hit = previewIdempotency.get(`archive:${key}`);
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...(hit.result as VentureWriteResult), idempotent_replay: true };
  }

  const existing = ventureActions.getVentureById(ventureId);
  if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到事业 ${ventureId}`);
  const curRev = existing.revision ?? 1;
  if (curRev !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${curRev}`);
  }
  if (existing.status === "ended") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 事业已处于结束归档状态");
  }
  const endedOn = req.ended_on?.trim() || todayInShanghai();
  if (endedOn < existing.started_on) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 结束日期不能早于开始日期（${existing.started_on}）`);
  }

  const before = toVentureSnapshot(existing);
  const archived = ventureActions.archiveVenture(ventureId, endedOn);
  if (!archived) throw new Error(`YUNSHU_NOT_FOUND: 找不到事业 ${ventureId}`);
  const nowIso = new Date().toISOString();
  const res = buildPreviewVentureResult("venture.archive", before, toVentureSnapshot(archived), nowIso);
  previewIdempotency.set(`archive:${key}`, { fingerprint: fp, result: res });
  return res;
}

export interface DemoLinkPayload {
  subject_label: string;
  category_id: string | null;
  cost_bucket: VentureCostBucket | null;
  revenue_source?: string | null;
  amount_minor: number;
  business_date: string;
  recurring_months?: string[];
  existingLinkId?: string;
}

export async function linkVentureSubject(
  ventureId: string,
  req: VentureLinkRequest,
  ctx: { isReal: boolean; demoPayload?: DemoLinkPayload },
): Promise<VentureLinkWriteResult> {
  if (ctx.isReal && !isPreview()) {
    const res = await Ventures.linkVentureSubject(ventureId, req);
    invalidateRealVenturesCache();
    return res;
  }

  if (req.share_bp == null || req.share_bp < 0 || req.share_bp > 10000) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: share_bp 必须在 0 到 10000 之间");
  }
  const existing = ventureActions.getVentureById(ventureId);
  if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到事业 ${ventureId}`);
  const curRev = existing.revision ?? 1;
  if (req.expected_revision && curRev !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${curRev}`);
  }

  const nowIso = new Date().toISOString();
  if (ctx.demoPayload?.existingLinkId) {
    const upd = ventureActions.updateLink(ctx.demoPayload.existingLinkId, {
      role: req.role as VentureLinkRole,
      share_bp: req.share_bp,
      note: req.note ?? null,
    });
    if (!upd.ok) {
      throw new Error(`YUNSHU_VENTURE_SHARE_EXCEEDED: ${upd.error}`);
    }
    ventureActions.bumpVentureRevision(ventureId);
    const updatedVenture = ventureActions.getVentureById(ventureId)!;
    return buildPreviewLinkResult(
      "venture.link",
      toVentureSnapshot(updatedVenture),
      ctx.demoPayload.existingLinkId,
      {
        link_id: ctx.demoPayload.existingLinkId,
        venture_id: ventureId,
        subject_kind: req.subject_kind,
        subject_id: req.subject_id,
        role: req.role,
        share_bp: req.share_bp,
        attribution: req.attribution,
        note: req.note ?? null,
      },
      nowIso,
    );
  }

  const added = ventureActions.addLink({
    venture_id: ventureId,
    subject_kind: req.subject_kind as VentureSubjectKind,
    subject_id: req.subject_id,
    subject_label: ctx.demoPayload?.subject_label ?? req.subject_id,
    category_id: ctx.demoPayload?.category_id ?? null,
    role: req.role as VentureLinkRole,
    share_bp: req.share_bp,
    cost_bucket: ctx.demoPayload?.cost_bucket ?? "one_time",
    revenue_source: ctx.demoPayload?.revenue_source ?? null,
    amount_minor: ctx.demoPayload?.amount_minor ?? 0,
    business_date: ctx.demoPayload?.business_date ?? todayInShanghai(),
    recurring_months: ctx.demoPayload?.recurring_months,
    note: req.note ?? null,
  });
  if (!added.ok) {
    throw new Error(`YUNSHU_VENTURE_SHARE_EXCEEDED: ${added.error}`);
  }
  ventureActions.bumpVentureRevision(ventureId);
  const updatedVenture = ventureActions.getVentureById(ventureId)!;
  return buildPreviewLinkResult(
    "venture.link",
    toVentureSnapshot(updatedVenture),
    added.link.link_id,
    {
      link_id: added.link.link_id,
      venture_id: ventureId,
      subject_kind: added.link.subject_kind,
      subject_id: added.link.subject_id,
      role: added.link.role,
      share_bp: added.link.share_bp,
      attribution: added.link.attribution,
      note: added.link.note,
    },
    nowIso,
  );
}

export async function unlinkVentureSubject(
  ventureId: string,
  subjectKind: string,
  subjectId: string,
  req: VentureUnlinkRequest,
  ctx: { isReal: boolean; demoLinkId?: string },
): Promise<VentureLinkWriteResult> {
  if (ctx.isReal && !isPreview()) {
    const res = await Ventures.unlinkVentureSubject(ventureId, subjectKind, subjectId, req);
    invalidateRealVenturesCache();
    return res;
  }

  const existing = ventureActions.getVentureById(ventureId);
  if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到事业 ${ventureId}`);
  const curRev = existing.revision ?? 1;
  if (req.expected_revision && curRev !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${curRev}`);
  }
  if (ctx.demoLinkId) {
    ventureActions.removeLink(ctx.demoLinkId);
  }
  ventureActions.bumpVentureRevision(ventureId);
  const updatedVenture = ventureActions.getVentureById(ventureId)!;
  return buildPreviewLinkResult(
    "venture.unlink",
    toVentureSnapshot(updatedVenture),
    ctx.demoLinkId ?? `${ventureId}:${subjectKind}:${subjectId}`,
    null,
    new Date().toISOString(),
  );
}
