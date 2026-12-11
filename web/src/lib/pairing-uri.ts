/**
 * `yunshu-sync://v2?data=<base64url>` 配对 URI 解析与严格安全校验。
 * 与 CONTRACT.md §1.2 保持逐字段一致：只包含公开连接元数据，严禁携带密码、凭据或密钥。
 */

export interface PairingPayloadV2 {
  v: 2;
  hub_id: string;
  hub_name?: string;
  urls: string[];
  cert_fp?: string;
  web_enabled?: boolean;
  issued_at?: string;
}

const CERT_FP_RE = /^sha256:[0-9a-f]{64}$/;

function decodeBase64UrlToUtf8(raw: string): string {
  const clean = raw.trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!clean || !/^[A-Za-z0-9+/=]+$/.test(clean)) {
    throw new Error("配对码格式无效（非合法 base64url）");
  }
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  const binary = atob(clean + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function validateHubUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("同步服务地址不能为空");
  }
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error(`同步服务地址格式无效：${trimmed}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("同步服务地址必须使用 http:// 或 https://");
  }
  if (!u.hostname) {
    throw new Error("同步服务地址缺少主机名");
  }
  if (u.username || u.password) {
    throw new Error("出于安全要求，同步地址不允许内嵌用户名或密码");
  }
  if (u.search || u.hash) {
    throw new Error("出于安全要求，同步地址不允许携带查询参数或片段");
  }
  return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")}`;
}

export function decodePairingURI(raw: string): PairingPayloadV2 {
  const input = raw.trim();
  if (!input.startsWith("yunshu-sync://v2?")) {
    throw new Error("不支持的配对码协议，请确认使用的是云枢 v2 配对二维码");
  }
  const query = input.slice("yunshu-sync://v2?".length);
  const params = new URLSearchParams(query);
  const data = params.get("data");
  if (!data) {
    throw new Error("配对码缺少 data 参数");
  }
  let obj: unknown;
  try {
    obj = JSON.parse(decodeBase64UrlToUtf8(data));
  } catch (err) {
    throw new Error(`无法解析配对码内容：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!obj || typeof obj !== "object") {
    throw new Error("配对码内容不是有效的 JSON 对象");
  }
  const p = obj as Record<string, unknown>;
  if (p.v !== 2) {
    throw new Error(`不支持的配对协议版本：${String(p.v)}`);
  }
  if (typeof p.hub_id !== "string" || !p.hub_id.trim()) {
    throw new Error("配对码缺少有效的 hub_id");
  }
  if (!Array.isArray(p.urls) || p.urls.length === 0) {
    throw new Error("配对码缺少可用的连接地址列表");
  }
  const normalizedUrls: string[] = [];
  for (const item of p.urls) {
    if (typeof item !== "string") {
      throw new Error("配对码地址列表包含非法项");
    }
    normalizedUrls.push(validateHubUrl(item));
  }
  let certFp: string | undefined;
  if (p.cert_fp !== undefined && p.cert_fp !== "") {
    if (typeof p.cert_fp !== "string" || !CERT_FP_RE.test(p.cert_fp)) {
      throw new Error("证书指纹格式无效（应为 sha256:<64位小写十六进制>）");
    }
    certFp = p.cert_fp;
  }
  return {
    v: 2,
    hub_id: p.hub_id.trim(),
    hub_name: typeof p.hub_name === "string" ? p.hub_name.trim() || undefined : undefined,
    urls: normalizedUrls,
    cert_fp: certFp,
    web_enabled: typeof p.web_enabled === "boolean" ? p.web_enabled : undefined,
    issued_at: typeof p.issued_at === "string" ? p.issued_at : undefined,
  };
}
