import {
  Attachments,
  type AttachRequest,
  type AttachmentDataURL,
  type AttachmentItem,
  type EntityMemo,
  type EntityMemoUpsertRequest,
} from "@/mygo";
import { formatBackupSize, shortSha256 } from "@/lib/backup";

export const EVIDENCE_MAX_BYTES = 20 * 1024 * 1024; // 20 MiB

export const EVIDENCE_ACCEPT_MIME = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
] as const;

export type EvidenceMimeType = (typeof EVIDENCE_ACCEPT_MIME)[number];

export const EVIDENCE_ACCEPT_ATTR =
  "image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf";

export type EvidenceRole =
  | "receipt"
  | "invoice"
  | "payment_proof"
  | "vision_cover"
  | "vision_gallery"
  | "statement"
  | "contract"
  | "other";

export const DROPZONE_EVIDENCE_ROLES: readonly EvidenceRole[] = [
  "receipt",
  "invoice",
  "payment_proof",
  "contract",
  "other",
] as const;

const ROLE_LABELS: Record<string, string> = {
  receipt: "小票/收据",
  invoice: "电子发票",
  payment_proof: "支付凭证",
  vision_cover: "愿景封面",
  vision_gallery: "灵感图集",
  statement: "对账单",
  contract: "合同协议",
  other: "其他凭证",
};

export function evidenceRoleLabel(role: string | null | undefined): string {
  if (!role) return "其他凭证";
  return ROLE_LABELS[role] ?? "其他凭证";
}

const ACCEPTED_MIME_SET = new Set<string>(EVIDENCE_ACCEPT_MIME);

const EXT_TO_MIME: Record<string, EvidenceMimeType> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  pdf: "application/pdf",
};

export function normalizeMimeType(mime?: string | null, filename?: string | null): string {
  const raw = (mime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (raw === "image/jpg") return "image/jpeg";
  if (ACCEPTED_MIME_SET.has(raw)) return raw;
  const name = (filename ?? "").trim().toLowerCase();
  const dotIdx = name.lastIndexOf(".");
  if (dotIdx >= 0) {
    const ext = name.slice(dotIdx + 1);
    if (ext in EXT_TO_MIME) return EXT_TO_MIME[ext]!;
  }
  return raw;
}

export function isAcceptedEvidenceMime(mime: string): mime is EvidenceMimeType {
  return ACCEPTED_MIME_SET.has(mime);
}

export function validateEvidenceFile(file: {
  size: number;
  type?: string | null;
  name?: string | null;
}): { ok: true; mimeType: EvidenceMimeType } | { ok: false; error: string } {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: "文件内容为空，无法上传" };
  }
  if (file.size > EVIDENCE_MAX_BYTES) {
    return {
      ok: false,
      error: `文件超过 20 MiB 上限（当前 ${formatBackupSize(file.size)}）`,
    };
  }
  const normalized = normalizeMimeType(file.type, file.name);
  if (!isAcceptedEvidenceMime(normalized)) {
    return {
      ok: false,
      error: "仅支持 PNG、JPG、WebP 图片或 PDF 文档",
    };
  }
  return { ok: true, mimeType: normalized };
}

export function extractEvidenceFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<string>();
  const pushIfValid = (file: File | null) => {
    if (!file) return;
    const mime = normalizeMimeType(file.type, file.name);
    if (!isAcceptedEvidenceMime(mime)) return;
    const key = `${file.name}:${file.size}:${file.lastModified}:${mime}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(file);
  };
  if (data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === "file") {
        pushIfValid(item.getAsFile());
      }
    }
  }
  if (data.files) {
    for (const file of Array.from(data.files)) {
      pushIfValid(file);
    }
  }
  return out;
}

export function arrayBufferToBase64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return "";
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export async function fileToBase64(file: Blob): Promise<string> {
  if (typeof file.arrayBuffer === "function") {
    const buf = await file.arrayBuffer();
    return arrayBufferToBase64(buf);
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function formatEvidenceSize(bytes: number | null | undefined): string {
  return formatBackupSize(bytes);
}

export function shortSha256Digest(sha: string | null | undefined, length = 10): string {
  return shortSha256(sha, length);
}

export function normalizeMemoTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = raw.trim().replace(/^#+/, "").trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function normalizeEntityMemoInput(
  input: EntityMemoUpsertRequest,
): { ok: true; value: EntityMemoUpsertRequest } | { ok: false; error: string } {
  const entityType = input.entity_type.trim();
  const entityID = input.entity_id.trim();
  if (!entityType || !entityID) {
    return { ok: false, error: "缺少实体标识，无法保存备注" };
  }
  const warranty = (input.warranty_until ?? "").trim();
  if (warranty) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(warranty)) {
      return { ok: false, error: "质保到期日期须为 YYYY-MM-DD 格式" };
    }
    const [y, m, d] = warranty.split("-").map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    if (
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() + 1 !== m ||
      dt.getUTCDate() !== d
    ) {
      return { ok: false, error: "质保到期日期不是有效公历日期" };
    }
  }
  const extUrl = (input.external_url ?? "").trim();
  if (extUrl) {
    try {
      const parsed = new URL(extUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "参考链接须以 http:// 或 https:// 开头" };
      }
    } catch {
      return { ok: false, error: "参考链接格式无效，请输入完整网址" };
    }
  }
  return {
    ok: true,
    value: {
      ...input,
      entity_type: entityType,
      entity_id: entityID,
      tags: normalizeMemoTags(input.tags ?? []),
      order_no: (input.order_no ?? "").trim(),
      warranty_until: warranty || undefined,
      companion: (input.companion ?? "").trim(),
      location: (input.location ?? "").trim(),
      external_url: extUrl,
      vision_story: (input.vision_story ?? "").trim(),
      memo_markdown: (input.memo_markdown ?? "").trim(),
    },
  };
}

export function formatEvidenceError(err: unknown, action = "操作"): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (!raw) return `${action}失败，请重试`;
  if (raw.includes("YUNSHU_PERMISSION_DENIED") || raw.includes("演示数据模式为只读")) {
    return "当前为演示数据模式，切换至真实账本后将持久化写入本地数据库";
  }
  if (raw.includes("20 MiB")) {
    return "文件超过 20 MiB 上限，请压缩后再试";
  }
  if (raw.includes("unsupported") || raw.includes("invalid")) {
    return raw.replace(/^YUNSHU_[A-Z_]+:\s*/, "");
  }
  return raw.replace(/^YUNSHU_[A-Z_]+:\s*/, "");
}

export interface QueuedEvidenceFile {
  tempId: string;
  file: File;
  mimeType: EvidenceMimeType;
  role: EvidenceRole;
  caption: string;
  previewUrl: string | null;
}

// ---- Demo-mode in-memory preview store (isolated from real SQLite) ----

// 1x1 valid PNG pixel placeholder for browser demo preview
const DEMO_SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const DEMO_SAMPLE_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwo+PgplbmRvY2oKdHJhaWxlcgo8PAovUm9vdCAxIDAgUgo+Pg==";

interface DemoBlobEntry {
  item: AttachmentItem;
  dataUrl: string;
}

const demoStore = {
  seq: 10,
  blobs: new Map<string, DemoBlobEntry>(),
  memos: new Map<string, EntityMemo>(),
  seeded: false,
};

function memoKey(entityType: string, entityID: string): string {
  return `${entityType}:${entityID}`;
}

function simpleHexHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  const part = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return part.repeat(4).slice(0, 64);
}

function ensureDemoSeeded(): void {
  if (demoStore.seeded) return;
  demoStore.seeded = true;

  const sampleImgLink = "att_demo_001";
  demoStore.blobs.set(sampleImgLink, {
    item: {
      link_id: sampleImgLink,
      blob_id: "blb_demo_001",
      entity_type: "entry",
      entity_id: "led_demo_0460",
      role: "receipt",
      caption: "双十一订单截图",
      sort_order: 0,
      created_at: "2026-11-27T18:20:00+08:00",
      sha256: "a4c9f82e1d3b5079c8412f6e9a01b2c3d4e5f60718293a4b5c6d7e8f90123456",
      mime_type: "image/png",
      ext: "png",
      byte_size: 42180,
      width: 1080,
      height: 1920,
      orig_filename: "taobao-order-receipt.png",
      exif_stripped: true,
      has_thumb: true,
      audit_id: "aud_demo_att_1",
    },
    dataUrl: `data:image/png;base64,${DEMO_SAMPLE_PNG_BASE64}`,
  });

  const samplePdfLink = "att_demo_002";
  demoStore.blobs.set(samplePdfLink, {
    item: {
      link_id: samplePdfLink,
      blob_id: "blb_demo_002",
      entity_type: "entry",
      entity_id: "led_demo_0460",
      role: "invoice",
      caption: "增值税电子普通发票",
      sort_order: 1,
      created_at: "2026-11-27T18:22:00+08:00",
      sha256: "f7b2e19c8d04a56b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a01",
      mime_type: "application/pdf",
      ext: "pdf",
      byte_size: 138420,
      width: null,
      height: null,
      orig_filename: "electronic-invoice-20261127.pdf",
      exif_stripped: false,
      has_thumb: false,
      audit_id: "aud_demo_att_2",
    },
    dataUrl: `data:application/pdf;base64,${DEMO_SAMPLE_PDF_BASE64}`,
  });

  demoStore.memos.set(memoKey("entry", "led_demo_0460"), {
    memo_id: "mem_demo_001",
    entity_type: "entry",
    entity_id: "led_demo_0460",
    tags: ["双十一", "家用电器", "可质保"],
    order_no: "TB2026112700891",
    warranty_until: "2027-11-27",
    companion: "家人",
    location: "上海",
    external_url: "https://www.taobao.com",
    vision_story: "",
    memo_markdown: "含一年官方延保凭证，保留电子发票以备售后。",
    updated_at: "2026-11-27T18:25:00+08:00",
    audit_id: "aud_demo_mem_1",
  });
}

export function resetDemoEvidenceStore(): void {
  demoStore.seq = 10;
  demoStore.blobs.clear();
  demoStore.memos.clear();
  demoStore.seeded = false;
}

export function isRealDataset(dataset?: string | null): boolean {
  return dataset === "real";
}

export async function listEntityEvidence(
  entityType: string,
  entityID: string,
  dataset?: string | null,
): Promise<AttachmentItem[]> {
  if (!entityType || !entityID) return [];
  if (isRealDataset(dataset)) {
    return Attachments.list(entityType, entityID);
  }
  ensureDemoSeeded();
  const out: AttachmentItem[] = [];
  for (const entry of demoStore.blobs.values()) {
    if (
      !entry.item.removed_at &&
      entry.item.entity_type === entityType &&
      entry.item.entity_id === entityID
    ) {
      out.push(entry.item);
    }
  }
  return out.sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
}

export async function attachEntityEvidence(
  req: AttachRequest,
  dataset?: string | null,
): Promise<AttachmentItem> {
  if (isRealDataset(dataset)) {
    return Attachments.attach(req);
  }
  ensureDemoSeeded();
  const id = ++demoStore.seq;
  const rawBase64 = req.data_base64.includes(",")
    ? req.data_base64.slice(req.data_base64.indexOf(",") + 1)
    : req.data_base64;
  const mime = normalizeMimeType(req.mime_type, req.orig_filename) || "image/png";
  const ext = mime === "application/pdf" ? "pdf" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
  const linkID = `att_demo_${id}`;
  const approxBytes = Math.max(1, Math.floor((rawBase64.length * 3) / 4));
  if (approxBytes > EVIDENCE_MAX_BYTES) {
    throw new Error("文件超过 20 MiB 上限");
  }
  const item: AttachmentItem = {
    link_id: linkID,
    blob_id: `blb_demo_${id}`,
    entity_type: req.entity_type,
    entity_id: req.entity_id,
    role: req.role || "other",
    caption: (req.caption ?? "").trim(),
    sort_order: req.sort_order ?? 0,
    created_at: new Date().toISOString(),
    sha256: simpleHexHash(`${req.orig_filename ?? linkID}:${rawBase64.slice(0, 64)}`),
    mime_type: mime,
    ext,
    byte_size: approxBytes,
    width: mime === "application/pdf" ? null : 1200,
    height: mime === "application/pdf" ? null : 900,
    orig_filename: req.orig_filename || `evidence-${id}.${ext}`,
    exif_stripped: mime !== "application/pdf",
    has_thumb: mime === "image/png" || mime === "image/jpeg",
    audit_id: `aud_demo_att_${id}`,
  };
  const dataUrl = req.data_base64.startsWith("data:")
    ? req.data_base64
    : `data:${mime};base64,${rawBase64}`;
  demoStore.blobs.set(linkID, { item, dataUrl });
  return item;
}

export async function readEntityEvidenceDataURL(
  linkID: string,
  thumb: boolean,
  dataset?: string | null,
): Promise<AttachmentDataURL> {
  if (isRealDataset(dataset)) {
    return Attachments.readDataURL(linkID, thumb);
  }
  ensureDemoSeeded();
  const entry = demoStore.blobs.get(linkID);
  if (!entry || entry.item.removed_at) {
    throw new Error("YUNSHU_NOT_FOUND: 未找到该演示附件");
  }
  return {
    link_id: entry.item.link_id,
    blob_id: entry.item.blob_id,
    mime_type: entry.item.mime_type,
    orig_filename: entry.item.orig_filename,
    sha256: entry.item.sha256,
    byte_size: entry.item.byte_size,
    exif_stripped: entry.item.exif_stripped,
    is_thumb: thumb && entry.item.has_thumb,
    data_url: entry.dataUrl,
  };
}

export async function removeEntityEvidence(
  linkID: string,
  dataset?: string | null,
): Promise<AttachmentItem> {
  if (isRealDataset(dataset)) {
    return Attachments.remove(linkID);
  }
  ensureDemoSeeded();
  const entry = demoStore.blobs.get(linkID);
  if (!entry || entry.item.removed_at) {
    throw new Error("YUNSHU_NOT_FOUND: 附件不存在或已移除");
  }
  const removed: AttachmentItem = {
    ...entry.item,
    removed_at: new Date().toISOString(),
  };
  demoStore.blobs.set(linkID, { ...entry, item: removed });
  return removed;
}

export async function getEntityMemo(
  entityType: string,
  entityID: string,
  dataset?: string | null,
): Promise<EntityMemo | null> {
  if (!entityType || !entityID) return null;
  if (isRealDataset(dataset)) {
    return Attachments.getMemo(entityType, entityID);
  }
  ensureDemoSeeded();
  return demoStore.memos.get(memoKey(entityType, entityID)) ?? null;
}

export async function upsertEntityMemo(
  req: EntityMemoUpsertRequest,
  dataset?: string | null,
): Promise<EntityMemo> {
  const checked = normalizeEntityMemoInput(req);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  if (isRealDataset(dataset)) {
    return Attachments.upsertMemo(checked.value);
  }
  ensureDemoSeeded();
  const id = ++demoStore.seq;
  const key = memoKey(checked.value.entity_type, checked.value.entity_id);
  const existing = demoStore.memos.get(key);
  const saved: EntityMemo = {
    memo_id: existing?.memo_id ?? `mem_demo_${id}`,
    entity_type: checked.value.entity_type,
    entity_id: checked.value.entity_id,
    tags: checked.value.tags ?? [],
    order_no: checked.value.order_no ?? "",
    warranty_until: checked.value.warranty_until ?? null,
    companion: checked.value.companion ?? "",
    location: checked.value.location ?? "",
    external_url: checked.value.external_url ?? "",
    vision_story: checked.value.vision_story ?? "",
    memo_markdown: checked.value.memo_markdown ?? "",
    updated_at: new Date().toISOString(),
    audit_id: `aud_demo_mem_${id}`,
  };
  demoStore.memos.set(key, saved);
  return saved;
}

export async function searchEntityMemos(
  query: string,
  dataset?: string | null,
): Promise<EntityMemo[]> {
  const q = query.trim();
  if (!q) return [];
  if (isRealDataset(dataset)) {
    return Attachments.searchMemos(q);
  }
  ensureDemoSeeded();
  const lower = q.toLowerCase();
  const hits: EntityMemo[] = [];
  for (const memo of demoStore.memos.values()) {
    const haystack = [
      ...memo.tags,
      memo.order_no,
      memo.warranty_until ?? "",
      memo.companion,
      memo.location,
      memo.external_url,
      memo.vision_story,
      memo.memo_markdown,
    ]
      .join(" ")
      .toLowerCase();
    if (haystack.includes(lower)) {
      hits.push(memo);
    }
  }
  return hits;
}
