import {
  Attachments,
  type AttachRemoteURLRequest as GeneratedAttachRemoteURLRequest,
  type AttachRequest,
  type AttachmentDataURL,
  type AttachmentItem,
  type EntityMemo,
  type EntityMemoUpsertRequest,
  type StoreAttachmentItem,
} from "@/mygo";
import { formatBackupSize, shortSha256 } from "@/lib/backup";

export type EvidenceStorageMode = "local" | "remote_link";
export type RemoteEvidenceAttachMode = "archive" | "link";
export type RemoteEvidenceProvider = "feishu" | "s3" | "oss" | "icloud" | "webdav" | "url";

export interface RemoteAttachmentFields {
  source_url?: string;
  storage_mode?: EvidenceStorageMode | string;
  remote_provider?: RemoteEvidenceProvider | string;
}

export type HybridAttachmentItem = AttachmentItem & RemoteAttachmentFields;

/** Matches backend `desktop.AttachRemoteURLRequest` (#282). */
export type AttachRemoteURLRequest = GeneratedAttachRemoteURLRequest;

export interface RemoteEvidenceAdapterDeps {
  attachments?: Pick<typeof Attachments, "attachRemoteURL" | "promoteRemoteAttachment">;
}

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

const REMOTE_PROVIDER_LABELS: Record<RemoteEvidenceProvider, string> = {
  feishu: "飞书",
  s3: "S3",
  oss: "OSS",
  icloud: "iCloud",
  webdav: "WebDAV",
  url: "外链",
};

/** 推断远程凭证来源提供商（与 Go store.InferRemoteProvider 规则保持一致） */
export function inferRemoteProvider(rawUrl: string): RemoteEvidenceProvider {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "url";
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    const path = parsed.pathname.toLowerCase();
    if (
      host === "feishu.cn" ||
      host.endsWith(".feishu.cn") ||
      host === "larksuite.com" ||
      host.endsWith(".larksuite.com") ||
      host === "larkoffice.com" ||
      host.endsWith(".larkoffice.com") ||
      host.endsWith(".feishucdn.com")
    ) {
      return "feishu";
    }
    if (
      host.includes(".oss-") ||
      host.endsWith(".aliyuncs.com") ||
      host.includes("oss.aliyuncs.com")
    ) {
      return "oss";
    }
    if (
      host.endsWith(".amazonaws.com") ||
      host.startsWith("s3.") ||
      host.includes(".s3.") ||
      host.endsWith(".r2.cloudflarestorage.com")
    ) {
      return "s3";
    }
    if (
      host === "icloud.com" ||
      host.endsWith(".icloud.com") ||
      host.endsWith(".icloud-content.com") ||
      host.endsWith(".apple-cloudkit.com")
    ) {
      return "icloud";
    }
    if (
      host.startsWith("dav.") ||
      host.startsWith("webdav.") ||
      host.includes(".webdav.") ||
      path === "/dav" ||
      path.startsWith("/dav/") ||
      path.startsWith("/webdav/") ||
      path.includes("/remote.php/dav")
    ) {
      return "webdav";
    }
    return "url";
  } catch {
    return "url";
  }
}

export function remoteProviderLabel(
  provider?: string | null,
  sourceUrl?: string | null,
): string {
  const normalized = (provider ?? "").trim().toLowerCase() as RemoteEvidenceProvider;
  if (normalized && normalized in REMOTE_PROVIDER_LABELS) {
    return REMOTE_PROVIDER_LABELS[normalized];
  }
  if (sourceUrl) {
    return REMOTE_PROVIDER_LABELS[inferRemoteProvider(sourceUrl)];
  }
  return REMOTE_PROVIDER_LABELS.url;
}

export function validateRemoteEvidenceURL(raw: string):
  | {
      ok: true;
      url: string;
      provider: RemoteEvidenceProvider;
      host: string;
      filename: string;
    }
  | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入远程凭证链接（支持 https:// 或 http://）" };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: "链接中不能包含空格或换行，请检查后重试" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "远程链接格式无效，请输入完整的 http:// 或 https:// 地址" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "仅支持 http:// 或 https:// 协议的远程凭证链接" };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "远程链接缺少有效主机名" };
  }
  const provider = inferRemoteProvider(parsed.toString());
  const rawSeg = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
  let filename = rawSeg;
  try {
    filename = decodeURIComponent(rawSeg);
  } catch {
    filename = rawSeg;
  }
  return {
    ok: true,
    url: parsed.toString(),
    provider,
    host: parsed.hostname,
    filename: filename || parsed.hostname,
  };
}

/** 从剪贴板 DataTransfer 中提取单个合法的 http(s) 远程凭证 URL（纯文本多行或非 URL 不误判） */
export function extractRemoteEvidenceURL(data: DataTransfer | null | undefined): string | null {
  if (!data || typeof data.getData !== "function") return null;
  const uriList = (data.getData("text/uri-list") || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));
  const plain = (data.getData("text/plain") || "").trim();
  const candidate = uriList || plain;
  if (!candidate || /[\r\n\s]/.test(candidate)) return null;
  if (!/^https?:\/\//i.test(candidate)) return null;
  const checked = validateRemoteEvidenceURL(candidate);
  return checked.ok ? checked.url : null;
}

export function isRemoteLinkAttachment(item: AttachmentItem): boolean {
  return (item as HybridAttachmentItem).storage_mode === "remote_link";
}

export function getAttachmentSourceURL(item: AttachmentItem): string | null {
  const raw = (item as HybridAttachmentItem).source_url;
  if (!raw || typeof raw !== "string") return null;
  const checked = validateRemoteEvidenceURL(raw);
  return checked.ok ? checked.url : null;
}

export function getAttachmentRemoteProvider(item: AttachmentItem): RemoteEvidenceProvider {
  const ext = item as HybridAttachmentItem;
  const raw = (ext.remote_provider ?? "").trim().toLowerCase() as RemoteEvidenceProvider;
  if (raw && raw in REMOTE_PROVIDER_LABELS) return raw;
  const sourceUrl = getAttachmentSourceURL(item);
  return sourceUrl ? inferRemoteProvider(sourceUrl) : "url";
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

// Crisp 240×180 miniature Taobao order receipt PNG for demo preview (replaces 4×4 blank pixel)
const DEMO_SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAAC0CAYAAACqnKHoAAAFAElEQVR42u3cv2oUXRzH4VyDVyAWlt6EnYVJ7T2INgGxsLax00LBTmwEe3sLKwsLOzGIRQKyRiUqaLKygrC77vzbf+f8znm+8Gk0vsq+eZjJ7szsfP70cSwpZjteBAlgSQBLAlgCWBLAkgCWBLAEsCSA/+vD+7dS9gHcAPZo97yUfTmB3kmN1zeESsBcFWBwVSLkKgDDK4iDAnbaLKfTwQH7Hy1HYYAlgCMBPh0dteabRwBnhrcLLcyqHXG2gJfFOxTx2cnXogII4KwBL/t1NeAtEfFof2+rARwEcKl4S0C8bbTrxlw94CGnxqucRsML7yYQA7wERqfRZeM9+3ESBjHAWwSsvAFP4M636OtOv4xWCmCAlQjwqni7EAMMsJYAvAjvIsQAAyyn0ABHBPzz1YukgbsewN7EqhBwarwQ938nOtW70D5GWtOFHOv+eoB9FuxCjgKuhYYXZpdSBgYsuZnB7YQSwG7oF8CFApYABlgCGGAJYAlggCWAAZYABlgqFvD45FgqPoAlgAGWAAZYAhhgAVwx4HO3L/vmEMDRAE/gzuebRAAHALwIbx/EV/auVVXEb/KrD29kHcCJANeGNyLi3PGuihjgDrxtiAEGGGCn0PA6hQY4FWDJm1jehZYA9jmwAAZYAhhgCWCAJYAlgGMBNqtgAJsBDLAZwACbAQywAQywGcAAmwEMsBnA3ft1eNCaGcAZAu6CC7IBnCngoXiHIL5w8ZKmMoDDAAYWYoA3DLgJ57en92YaihjU+IgjvCYA98DbhtgRGN6Urw3APfE2IXYaDW/K1wjgDQO2mHMEBtgg9jMwwGYAJ3kT6/6jJyEygH2MFBQvxAC7kMMR2AAu81JKM4DdzGAGsNsJDWA39JsBDLAZwAAbwACbAQywGcAAmwFsBnB9gA+Pf7dmBnCGgLvggmwAZwp4KN4hiD0qxwAOCtjzrgzgDQNuBPrs8WwDEXto3dgjdjxSJxHgebwtiB2B4fVQu5wAN+FtQOw0Gl6PlS0YsEHsCAyw+RkYYIDNu9DexOoN2MPrDOCgHyN5AqUBHPxCDngN4OCXUpoB7GYGM4DdTmgAu6HfDGCAzQAG2AAG2AxggM0ABtgMYDOAK/wc+PuoNTOAc7wSqwMuyAZwrtdCD8Q7BHGtD7fzpEqAwwOuHS/EAG/+fuAmoM8fzDYQMbjlIM75NQK4D94WxI7A8HqoXU6Am/A2IHYaDa/HyhYM2MYQOwIDbH4GBhhg8y60N7H6As71yZQefgewj5E6AEfFCzHALuRwBDaAy7iU0gxgNzOYAex2QgPYDf1mAANsBjDABjDAZgADbAYwwGYAd+zN65cz+T2/F+X3ADZzBAbYDGCAzQAG2AAG2AxggG3bO9o9HzqAVwR8687dpFmdcFeFDHAGeCEGGOAlAeeCF2J4l0HsCOwIDLEjsJ+B4QUYYO9Cm3ehAQbYfA4MsBnAAJsBDLAZwGYAAzy36zf3/7bo1xb9+qI/3/bf7vq1pr+r7c+3/Zv7/Nva/rur/F19/762rwUYYIABBhhggAEGGGCAAa4J8LYRAwxwKrwH7wAGGGBHX4ABBhjgtQL2ebCVjLdowC7oMD//BgcMscEbHLDTaSvttHmCtyrA04hhtohoU+NNDni6yQsw/8JIOfYP7HSp3GQDeBqyFKXUXrIDDLSALQiwJIAlgCUBLAlgSQBLAEsCWBLAEsCSsu8Ph8MMPjsHn3oAAAAASUVORK5CYII=";
const DEMO_SAMPLE_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwo+PgplbmRvY2oKdHJhaWxlcgo8PAovUm9vdCAxIDAgUgo+Pg==";

interface DemoBlobEntry {
  item: HybridAttachmentItem;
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
      storage_mode: "local",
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
      storage_mode: "local",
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
    storage_mode: "local",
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

/**
 * 附加远程 URL 凭证（支持 archive 抓取本地落盘 与 link 仅存外链引用两种模式）。
 * 优先走 `Attachments.attachRemoteURL`（#282），次选 `mygo-runtime` 直接调用 `Attachments.AttachRemoteURL`，
 * 演示模式写入隔离内存库。
 */
export async function attachRemoteEntityEvidence(
  req: AttachRemoteURLRequest,
  dataset?: string | null,
  deps: RemoteEvidenceAdapterDeps = {},
): Promise<HybridAttachmentItem> {
  const checked = validateRemoteEvidenceURL(req.url);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  const mode: RemoteEvidenceAttachMode = req.mode === "link" ? "link" : "archive";
  const provider = (req.provider ?? "").trim().toLowerCase() || checked.provider;
  const payload: AttachRemoteURLRequest = {
    entity_type: req.entity_type.trim(),
    entity_id: req.entity_id.trim(),
    role: req.role || "receipt",
    url: checked.url,
    mode,
    provider,
    caption: (req.caption ?? "").trim() || undefined,
    sort_order: req.sort_order,
    orig_filename: (req.orig_filename ?? "").trim() || undefined,
  };
  if (!payload.entity_type || !payload.entity_id) {
    throw new Error("缺少实体标识，无法附加远程凭证");
  }

  if (isRealDataset(dataset)) {
    const api = deps.attachments ?? Attachments;
    const item: StoreAttachmentItem = await api.attachRemoteURL(payload);
    return item as HybridAttachmentItem;
  }

  ensureDemoSeeded();
  const id = ++demoStore.seq;
  const linkID = `att_demo_remote_${id}`;
  const isLinkOnly = mode === "link";
  const isPdfUrl = /\.pdf(?:$|\?)/i.test(checked.url);
  const mime = isLinkOnly
    ? isPdfUrl
      ? "application/pdf"
      : "image/png"
    : isPdfUrl
      ? "application/pdf"
      : "image/png";
  const ext = isPdfUrl ? "pdf" : "png";
  const item: HybridAttachmentItem = {
    link_id: linkID,
    blob_id: isLinkOnly ? "" : `blb_demo_remote_${id}`,
    entity_type: payload.entity_type,
    entity_id: payload.entity_id,
    role: payload.role,
    caption: payload.caption ?? "",
    sort_order: payload.sort_order ?? 0,
    created_at: new Date().toISOString(),
    source_url: checked.url,
    storage_mode: isLinkOnly ? "remote_link" : "local",
    remote_provider: provider,
    sha256: isLinkOnly ? "" : simpleHexHash(`remote:${checked.url}:${id}`),
    mime_type: mime,
    ext,
    byte_size: isLinkOnly ? 0 : 64512,
    width: isLinkOnly || isPdfUrl ? null : 1200,
    height: isLinkOnly || isPdfUrl ? null : 900,
    orig_filename: payload.orig_filename || checked.filename,
    exif_stripped: !isLinkOnly && !isPdfUrl,
    has_thumb: !isLinkOnly && !isPdfUrl,
    audit_id: `aud_demo_remote_${id}`,
  };
  const dataUrl = isLinkOnly
    ? ""
    : isPdfUrl
      ? `data:application/pdf;base64,${DEMO_SAMPLE_PDF_BASE64}`
      : `data:image/png;base64,${DEMO_SAMPLE_PNG_BASE64}`;
  demoStore.blobs.set(linkID, { item, dataUrl });
  return item;
}

/**
 * 一键将 `storage_mode === "remote_link"` 的外链凭证转存为本地档案（#282 `Attachments.PromoteRemoteAttachment`）。
 */
export async function promoteRemoteEntityEvidence(
  linkID: string,
  dataset?: string | null,
  deps: RemoteEvidenceAdapterDeps = {},
): Promise<HybridAttachmentItem> {
  const cleanId = linkID.trim();
  if (!cleanId) {
    throw new Error("缺少凭证标识，无法转存本地档案");
  }

  if (isRealDataset(dataset)) {
    const api = deps.attachments ?? Attachments;
    const item: StoreAttachmentItem = await api.promoteRemoteAttachment(cleanId);
    return item as HybridAttachmentItem;
  }

  ensureDemoSeeded();
  const existing = demoStore.blobs.get(cleanId);
  if (!existing || existing.item.removed_at) {
    throw new Error("YUNSHU_NOT_FOUND: 远程凭证不存在或已移除");
  }
  if (existing.item.storage_mode !== "remote_link") {
    return existing.item;
  }
  const sourceUrl = existing.item.source_url ?? "";
  const isPdf = existing.item.mime_type === "application/pdf" || /\.pdf(?:$|\?)/i.test(sourceUrl);
  const promoted: HybridAttachmentItem = {
    ...existing.item,
    blob_id: `blb_demo_promoted_${++demoStore.seq}`,
    storage_mode: "local",
    sha256: simpleHexHash(`promoted:${cleanId}:${sourceUrl}`),
    mime_type: isPdf ? "application/pdf" : "image/png",
    ext: isPdf ? "pdf" : "png",
    byte_size: isPdf ? 112640 : 64512,
    width: isPdf ? null : 1200,
    height: isPdf ? null : 900,
    exif_stripped: !isPdf,
    has_thumb: !isPdf,
  };
  const dataUrl = isPdf
    ? `data:application/pdf;base64,${DEMO_SAMPLE_PDF_BASE64}`
    : `data:image/png;base64,${DEMO_SAMPLE_PNG_BASE64}`;
  demoStore.blobs.set(cleanId, { item: promoted, dataUrl });
  return promoted;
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
  if (entry && !entry.item.removed_at) {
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
  try {
    return await Attachments.readDataURL(linkID, thumb);
  } catch {
    throw new Error("YUNSHU_NOT_FOUND: 未找到该演示附件");
  }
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
