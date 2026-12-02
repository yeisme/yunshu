import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Appearance,
  Attachments,
  type CacheIconURLResult,
  type EntityAppearance,
  type EntityAppearanceUpsertRequest,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";

export type EntityAppearanceType =
  | "account"
  | "subscription"
  | "asset"
  | "liability"
  | "goal"
  | "category"
  | "venture";

export type AppearanceIconMode = "auto" | "preset" | "url" | "attachment" | "none";

export type CardStyleId =
  | "auto"
  | "obsidian"
  | "emerald"
  | "crimson"
  | "cobalt"
  | "champagne";

export interface AppearanceDraft {
  icon_mode: AppearanceIconMode;
  icon_value: string;
  card_style: CardStyleId;
}

export const DEFAULT_APPEARANCE_DRAFT: AppearanceDraft = {
  icon_mode: "auto",
  icon_value: "",
  card_style: "auto",
};

export const CARD_STYLE_OPTIONS: readonly {
  id: CardStyleId;
  label: string;
  swatchClass: string;
}[] = [
  { id: "auto", label: "自动", swatchClass: "bg-primary" },
  { id: "obsidian", label: "曜石黑", swatchClass: "bg-foreground" },
  { id: "emerald", label: "松石绿", swatchClass: "bg-positive" },
  { id: "crimson", label: "朱砂红", swatchClass: "bg-negative" },
  { id: "cobalt", label: "钴蓝", swatchClass: "bg-info" },
  { id: "champagne", label: "香槟金", swatchClass: "bg-warning" },
] as const;

export function normalizeIconMode(raw: string | null | undefined): AppearanceIconMode {
  switch (raw) {
    case "preset":
    case "url":
    case "attachment":
    case "none":
      return raw;
    default:
      return "auto";
  }
}

export function normalizeCardStyle(raw: string | null | undefined): CardStyleId {
  switch (raw) {
    case "obsidian":
    case "emerald":
    case "crimson":
    case "cobalt":
    case "champagne":
      return raw;
    default:
      return "auto";
  }
}

export function appearanceToDraft(app: EntityAppearance | null | undefined): AppearanceDraft {
  if (!app) return { ...DEFAULT_APPEARANCE_DRAFT };
  return {
    icon_mode: normalizeIconMode(app.icon_mode),
    icon_value: app.icon_value ?? "",
    card_style: normalizeCardStyle(app.card_style),
  };
}

/**
 * 校验外链图标 URL：严格只允许 https://，拒绝 javascript:、data:、http: 等不安全协议。
 */
export function validateIconURL(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入 https:// 开头的图片地址" };
  }
  if (/^(javascript|vbscript|data|file):/i.test(trimmed)) {
    return { ok: false, error: "出于安全限制，仅允许 https:// 图标地址，禁止脚本或数据协议" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "URL 格式不正确，请输入完整的 https:// 图标地址" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "仅支持 https:// 安全链接，不支持 http:// 或其他协议" };
  }
  if (!parsed.hostname || parsed.hostname.length > 253) {
    return { ok: false, error: "URL 缺少有效域名" };
  }
  return { ok: true, url: parsed.toString() };
}

// ---------------------------------------------------------------------------
// 统一前端外观缓存 + 预览模式 localStorage 持久化
// ---------------------------------------------------------------------------

const STORAGE_KEY = "yunshu:v07:appearances";
const PREVIEW_BLOB_KEY = "yunshu:v07:appearance-blobs";

const memoryCache = new Map<string, EntityAppearance>();
const attachmentDataUrlCache = new Map<string, string>();
const loadedTypes = new Set<string>();
const inflightAttachmentReads = new Map<string, Promise<string | null>>();

let storeVersion = 0;
const listeners = new Set<() => void>();

function emitChange() {
  storeVersion += 1;
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getVersion() {
  return storeVersion;
}

function cacheKey(entityType: string, entityID: string): string {
  return `${entityType}:${entityID}`;
}

function readStorageJSON<T>(key: string): T | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeStorageJSON(key: string, value: unknown): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 忽略配额不足或隐私模式限制
  }
}

let previewHydrated = false;
function ensurePreviewHydrated() {
  if (previewHydrated) return;
  previewHydrated = true;
  const saved = readStorageJSON<Record<string, EntityAppearance>>(STORAGE_KEY);
  if (saved && typeof saved === "object") {
    for (const [k, v] of Object.entries(saved)) {
      if (v && typeof v === "object" && v.entity_type && v.entity_id) {
        memoryCache.set(k, v);
      }
    }
  }
  const savedBlobs = readStorageJSON<Record<string, string>>(PREVIEW_BLOB_KEY);
  if (savedBlobs && typeof savedBlobs === "object") {
    for (const [k, v] of Object.entries(savedBlobs)) {
      if (typeof v === "string" && v.startsWith("data:")) {
        attachmentDataUrlCache.set(k, v);
      }
    }
  }
}

function persistPreviewCache() {
  const obj: Record<string, EntityAppearance> = {};
  for (const [k, v] of memoryCache.entries()) {
    obj[k] = v;
  }
  writeStorageJSON(STORAGE_KEY, obj);
}

function persistPreviewBlobs() {
  const obj: Record<string, string> = {};
  for (const [k, v] of attachmentDataUrlCache.entries()) {
    if (v.length <= 200_000) obj[k] = v;
  }
  writeStorageJSON(PREVIEW_BLOB_KEY, obj);
}

export function getCachedAppearance(
  entityType: string,
  entityID: string | null | undefined,
): EntityAppearance | null {
  if (!entityID) return null;
  if (isPreview()) ensurePreviewHydrated();
  return memoryCache.get(cacheKey(entityType, entityID)) ?? null;
}

export async function listAppearances(entityType: string): Promise<EntityAppearance[]> {
  if (isPreview()) {
    ensurePreviewHydrated();
    loadedTypes.add(entityType);
    const out: EntityAppearance[] = [];
    for (const item of memoryCache.values()) {
      if (!entityType || item.entity_type === entityType) out.push(item);
    }
    return out;
  }
  const rows = await Appearance.list(entityType);
  for (const row of rows ?? []) {
    memoryCache.set(cacheKey(row.entity_type, row.entity_id), row);
  }
  loadedTypes.add(entityType);
  emitChange();
  return rows ?? [];
}

export async function getAppearance(
  entityType: string,
  entityID: string,
): Promise<EntityAppearance | null> {
  if (!entityID) return null;
  if (isPreview()) {
    ensurePreviewHydrated();
    return memoryCache.get(cacheKey(entityType, entityID)) ?? null;
  }
  const row = await Appearance.get(entityType, entityID);
  if (row) {
    memoryCache.set(cacheKey(row.entity_type, row.entity_id), row);
    emitChange();
  }
  return row ?? null;
}

export async function upsertAppearance(
  req: EntityAppearanceUpsertRequest,
): Promise<EntityAppearance> {
  if (isPreview()) {
    ensurePreviewHydrated();
    const now = new Date().toISOString();
    const record: EntityAppearance = {
      appearance_id: `app_preview_${req.entity_type}_${req.entity_id}`,
      entity_type: req.entity_type,
      entity_id: req.entity_id,
      icon_mode: normalizeIconMode(req.icon_mode),
      icon_value: req.icon_value ?? "",
      card_style: normalizeCardStyle(req.card_style),
      updated_at: now,
    };
    memoryCache.set(cacheKey(req.entity_type, req.entity_id), record);
    persistPreviewCache();
    emitChange();
    return record;
  }
  const saved = await Appearance.upsert(req);
  memoryCache.set(cacheKey(saved.entity_type, saved.entity_id), saved);
  emitChange();
  return saved;
}

export async function cacheIconURLToVault(
  url: string,
  entityType: string,
  entityID: string,
): Promise<CacheIconURLResult> {
  const checked = validateIconURL(url);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  if (isPreview()) {
    ensurePreviewHydrated();
    const linkId = `lnk_preview_url_${Date.now().toString(36)}`;
    // 浏览器预览下无法绕过 CORS 抓取外站图片，回退将原 HTTPS URL 记录为可渲染预览
    attachmentDataUrlCache.set(linkId, checked.url);
    emitChange();
    return {
      blob_id: `blob_preview_${Date.now().toString(36)}`,
      link_id: linkId,
      data_url: checked.url,
      mime_type: "image/png",
    };
  }
  const res = await Appearance.cacheIconURL({
    url: checked.url,
    entity_type: entityType,
    entity_id: entityID,
  });
  if (res.link_id && res.data_url) {
    attachmentDataUrlCache.set(res.link_id, res.data_url);
    emitChange();
  }
  return res;
}

const ALLOWED_ICON_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取图片文件"));
    };
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

export async function uploadIconAttachment(
  file: File,
  entityType: string,
  entityID: string,
): Promise<{ link_id: string; data_url: string }> {
  const mime = file.type.toLowerCase();
  if (!ALLOWED_ICON_MIME.has(mime)) {
    throw new Error("仅支持 PNG、JPG、WebP 格式的本地图标文件");
  }
  if (file.size > 2 * 1024 * 1024) {
    throw new Error("图标文件请控制在 2 MB 以内");
  }
  const dataUrl = await readFileAsDataURL(file);
  if (isPreview()) {
    ensurePreviewHydrated();
    const linkId = `lnk_preview_icon_${Date.now().toString(36)}`;
    attachmentDataUrlCache.set(linkId, dataUrl);
    persistPreviewBlobs();
    emitChange();
    return { link_id: linkId, data_url: dataUrl };
  }
  const commaIdx = dataUrl.indexOf(",");
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const item = await Attachments.attach({
    entity_type: entityType,
    entity_id: entityID || `draft_${entityType}`,
    role: "icon",
    orig_filename: file.name,
    mime_type: mime,
    data_base64: base64,
  });
  attachmentDataUrlCache.set(item.link_id, dataUrl);
  emitChange();
  return { link_id: item.link_id, data_url: dataUrl };
}

export function getCachedAttachmentDataUrl(linkId: string | null | undefined): string | null {
  if (!linkId) return null;
  if (isPreview()) ensurePreviewHydrated();
  return attachmentDataUrlCache.get(linkId) ?? null;
}

export async function resolveAttachmentDataUrl(linkId: string): Promise<string | null> {
  if (!linkId) return null;
  const cached = getCachedAttachmentDataUrl(linkId);
  if (cached) return cached;
  if (isPreview()) return null;
  const existing = inflightAttachmentReads.get(linkId);
  if (existing) return existing;
  const promise = Attachments.readDataURL(linkId, true)
    .then((res) => {
      if (res?.data_url) {
        attachmentDataUrlCache.set(linkId, res.data_url);
        emitChange();
        return res.data_url;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflightAttachmentReads.delete(linkId);
    });
  inflightAttachmentReads.set(linkId, promise);
  return promise;
}

export function useEntityAppearances(entityType: EntityAppearanceType, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => {
    loadedTypes.delete(entityType);
    setTick((t) => t + 1);
  }, [entityType]);

  useEffect(() => {
    let alive = true;
    void listAppearances(entityType).catch(() => {
      if (!alive) return;
    });
    return () => {
      alive = false;
    };
  }, [entityType, workspaceVersion, tick]);

  const byId = new Map<string, EntityAppearance>();
  if (isPreview()) ensurePreviewHydrated();
  for (const item of memoryCache.values()) {
    if (item.entity_type === entityType) {
      byId.set(item.entity_id, item);
    }
  }
  // 引用 localVersion 以在变更时触发更新
  void localVersion;
  return { byId, reload };
}

export function useEntityAppearance(
  entityType: EntityAppearanceType,
  entityID: string | null | undefined,
): EntityAppearance | null {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  void localVersion;

  useEffect(() => {
    if (!entityID) return;
    if (isPreview()) {
      ensurePreviewHydrated();
      return;
    }
    if (!loadedTypes.has(entityType) && !memoryCache.has(cacheKey(entityType, entityID))) {
      void getAppearance(entityType, entityID).catch(() => {});
    }
  }, [entityType, entityID]);

  return getCachedAppearance(entityType, entityID);
}

export function useAttachmentDataUrl(linkId: string | null | undefined): string | null {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  void localVersion;
  const cached = getCachedAttachmentDataUrl(linkId);

  useEffect(() => {
    if (!linkId || cached) return;
    void resolveAttachmentDataUrl(linkId);
  }, [linkId, cached]);

  return cached;
}

/** 仅供单元测试重置内存缓存。 */
export function __resetAppearanceCacheForTest() {
  memoryCache.clear();
  attachmentDataUrlCache.clear();
  loadedTypes.clear();
  inflightAttachmentReads.clear();
  previewHydrated = false;
  emitChange();
}
