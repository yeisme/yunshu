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
  if (raw.includes("YUNSHU_PERMISSION_DENIED")) {
    return "当前操作缺少写入权限。";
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


export async function listEntityEvidence(
  entityType: string,
  entityID: string,
  _dataset?: string | null,
): Promise<AttachmentItem[]> {
  if (!entityType || !entityID) return [];
  return Attachments.list(entityType, entityID);
}

export async function attachEntityEvidence(
  req: AttachRequest,
  _dataset?: string | null,
): Promise<AttachmentItem> {
  return Attachments.attach(req);
}

/**
 * 附加远程 URL 凭证（支持 archive 抓取本地落盘 与 link 仅存外链引用两种模式）。
 * 优先走 `Attachments.attachRemoteURL`（#282），次选 `mygo-runtime` 直接调用 `Attachments.AttachRemoteURL`，
 */
export async function attachRemoteEntityEvidence(
  req: AttachRemoteURLRequest,
  _dataset?: string | null,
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

  const api = deps.attachments ?? Attachments;
  const item: StoreAttachmentItem = await api.attachRemoteURL(payload);
  return item as HybridAttachmentItem;
}

/**
 * 一键将 `storage_mode === "remote_link"` 的外链凭证转存为本地档案（#282 `Attachments.PromoteRemoteAttachment`）。
 */
export async function promoteRemoteEntityEvidence(
  linkID: string,
  _dataset?: string | null,
  deps: RemoteEvidenceAdapterDeps = {},
): Promise<HybridAttachmentItem> {
  const cleanId = linkID.trim();
  if (!cleanId) {
    throw new Error("缺少凭证标识，无法转存本地档案");
  }

  const api = deps.attachments ?? Attachments;
  const item: StoreAttachmentItem = await api.promoteRemoteAttachment(cleanId);
  return item as HybridAttachmentItem;
}

export async function readEntityEvidenceDataURL(
  linkID: string,
  thumb: boolean,
  _dataset?: string | null,
): Promise<AttachmentDataURL> {
  return Attachments.readDataURL(linkID, thumb);
}

export async function removeEntityEvidence(
  linkID: string,
  _dataset?: string | null,
): Promise<AttachmentItem> {
  return Attachments.remove(linkID);
}

export async function getEntityMemo(
  entityType: string,
  entityID: string,
  _dataset?: string | null,
): Promise<EntityMemo | null> {
  if (!entityType || !entityID) return null;
  return Attachments.getMemo(entityType, entityID);
}

export async function upsertEntityMemo(
  req: EntityMemoUpsertRequest,
  _dataset?: string | null,
): Promise<EntityMemo> {
  const checked = normalizeEntityMemoInput(req);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return Attachments.upsertMemo(checked.value);
}

export async function searchEntityMemos(
  query: string,
  _dataset?: string | null,
): Promise<EntityMemo[]> {
  const q = query.trim();
  if (!q) return [];
  return Attachments.searchMemos(q);
}
