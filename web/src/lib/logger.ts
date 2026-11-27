import { useSyncExternalStore } from "react";
import { Diagnostics } from "@/mygo";

export type ClientLogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";

export interface ClientLogEntry {
  id: string;
  ts: string;
  level: ClientLogLevel;
  component: string;
  event: string;
  msg: string;
  duration_ms?: number;
  error_code?: string;
  attrs?: Record<string, unknown>;
}

const MAX_MEMORY_LOGS = 200;
const MAX_PERSISTED_WARN_ERR = 50;
const STORAGE_KEY = "yunshu.client.logs.v1";

const SENSITIVE_KEYS = [
  "password",
  "passphrase",
  "mnemonic",
  "recovery",
  "token",
  "secret",
  "authorization",
  "cookie",
  "apikey",
  "api_key",
  "dek",
  "kek",
  "private_key",
  "card_no",
  "iban",
  "cvv",
];

function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase();
  if (k === "idempotency_key" || k === "icon_key" || k === "dataset_key" || k === "token_count") return false;
  return SENSITIVE_KEYS.some((tok) => k.includes(tok));
}

export function redactText(raw: string): string {
  if (!raw) return raw;
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, "[REDACTED]");
}

export function redactAttrs(attrs?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!attrs) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (isSensitiveKey(k)) {
      out[k] = "[REDACTED]";
    } else if (typeof v === "string") {
      out[k] = redactText(v);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = redactAttrs(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function loadInitialLogs(): ClientLogEntry[] {
  if (typeof sessionStorage === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ClientLogEntry[]).slice(0, MAX_PERSISTED_WARN_ERR) : [];
  } catch {
    return [];
  }
}

let seq = 0;
let entries: ClientLogEntry[] = loadInitialLogs();
let version = 0;
const listeners = new Set<() => void>();

function emit() {
  version += 1;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getVersion() {
  return version;
}

function persistWarnErrors() {
  if (typeof sessionStorage === "undefined") return;
  try {
    const important = entries.filter((e) => e.level === "WARN" || e.level === "ERROR").slice(0, MAX_PERSISTED_WARN_ERR);
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(important));
  } catch {
    // Ignore quota failures.
  }
}

let recentSentTimestamps: number[] = [];
function forwardToGo(entry: ClientLogEntry) {
  const g = globalThis as { mygo?: { preview?: boolean; call?: unknown } };
  if (!g.mygo?.call || g.mygo.preview) return;
  if (entry.level !== "WARN" && entry.level !== "ERROR") return;
  const now = Date.now();
  recentSentTimestamps = recentSentTimestamps.filter((t) => now - t < 60_000);
  if (recentSentTimestamps.length >= 30) return;
  recentSentTimestamps.push(now);

  void Diagnostics.logClientEvent({
    level: entry.level,
    component: entry.component,
    event: entry.event,
    msg: entry.msg,
    error_code: entry.error_code,
    attrs: entry.attrs,
  }).catch(() => undefined);
}

function pushLog(
  level: ClientLogLevel,
  component: string,
  event: string,
  msg: string,
  opts?: { duration_ms?: number; error_code?: string; attrs?: Record<string, unknown> },
) {
  seq += 1;
  const entry: ClientLogEntry = {
    id: `ui_${Date.now().toString(36)}_${seq}`,
    ts: new Date().toISOString(),
    level,
    component: component || "ui",
    event: event || "event",
    msg: redactText(msg),
    duration_ms: opts?.duration_ms,
    error_code: opts?.error_code,
    attrs: redactAttrs(opts?.attrs),
  };
  entries = [entry, ...entries].slice(0, MAX_MEMORY_LOGS);
  if (level === "WARN" || level === "ERROR") {
    persistWarnErrors();
    forwardToGo(entry);
  }
  emit();
  return entry;
}

export const logger = {
  debug: (component: string, event: string, msg: string, attrs?: Record<string, unknown>) =>
    pushLog("DEBUG", component, event, msg, { attrs }),
  info: (component: string, event: string, msg: string, attrs?: Record<string, unknown>) =>
    pushLog("INFO", component, event, msg, { attrs }),
  warn: (component: string, event: string, msg: string, opts?: { duration_ms?: number; error_code?: string; attrs?: Record<string, unknown> }) =>
    pushLog("WARN", component, event, msg, opts),
  error: (component: string, event: string, msg: string, opts?: { duration_ms?: number; error_code?: string; attrs?: Record<string, unknown> }) =>
    pushLog("ERROR", component, event, msg, opts),
  list: () => entries,
  clear: () => {
    entries = [];
    if (typeof sessionStorage !== "undefined") {
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    emit();
  },
};

export function useClientLogs(): ClientLogEntry[] {
  const v = useSyncExternalStore(subscribe, getVersion, getVersion);
  void v;
  return entries;
}
