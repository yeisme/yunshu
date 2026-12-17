import { useCallback, useEffect, useState } from "react";
import {
  Updates,
  type AndroidDownloadResult,
  type UpdateCheckResult,
  type UpdateInstallResult,
  type UpdatePrefsRequest,
  type UpdateStatusSnapshot,
} from "@/mygo";
import { isNativeMyGo } from "@/lib/go-rpc";
import { YUNSHU_COMMERCIAL_VERSION } from "@/components/yunshu/settings/AboutLicenseCard";

export const EVENT_UPDATE_STATUS = "yunshu:update-status";
export const EVENT_UPDATE_PROGRESS = "yunshu:update-progress";

export interface UpdateProgressDetail {
  stage: "backing_up" | "downloading" | "relaunching" | "error" | string;
  downloaded: number;
  total: number;
  message: string;
}

export const FALLBACK_BROWSER_UPDATE_STATUS: UpdateStatusSnapshot = {
  engine_version: YUNSHU_COMMERCIAL_VERSION,
  web_version: YUNSHU_COMMERCIAL_VERSION,
  built_in_web_version: YUNSHU_COMMERCIAL_VERSION,
  rpc_contract_hash: "web",
  build_commit: "browser",
  platform: "web",
  channel: "stable",
  auto_apply_web: true,
  hub_proxy_active: false,
  active_source: "Web 浏览器模式",
  updater_enabled: false,
  web_ota_enabled: false,
  web_ota_active: false,
  web_ota_trial: false,
  quarantined_count: 0,
  checking: false,
  installing: false,
};

export function hasActionableUpdate(status: UpdateStatusSnapshot | null | undefined): boolean {
  if (!status) return false;
  return Boolean(
    status.available_engine ||
      status.available_android ||
      (status.available_web && status.available_web.compatible),
  );
}

export function formatUpdateBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function formatCheckedTime(iso?: string | null): string {
  if (!iso) return "尚未检查";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "刚刚";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${hh}:${mm}`;
}

/**
 * Confirms to the Go runtime that the active Web UI (including any OTA trial bundle)
 * booted cleanly, cancelling the 10-second crash rollback watchdog.
 */
export async function ackWebBootSafely(): Promise<void> {
  if (!isNativeMyGo()) return;
  try {
    await Updates.ackWebBoot("");
  } catch {
    // Non-fatal in dev or older engine builds
  }
}

export interface UpdatesApiAdapter {
  isNative: () => boolean;
  status: () => Promise<UpdateStatusSnapshot>;
  check: () => Promise<UpdateCheckResult>;
  applyWebUpdate: () => Promise<UpdateStatusSnapshot>;
  installEngineUpdate: () => Promise<UpdateInstallResult>;
  rollbackWeb: () => Promise<UpdateStatusSnapshot>;
  downloadAndroidAPK: () => Promise<AndroidDownloadResult>;
  setPreferences: (req: UpdatePrefsRequest) => Promise<UpdateStatusSnapshot>;
}

const DEFAULT_ADAPTER: UpdatesApiAdapter = {
  isNative: isNativeMyGo,
  status: () => Updates.status(),
  check: () => Updates.check(),
  applyWebUpdate: () => Updates.applyWebUpdate(),
  installEngineUpdate: () => Updates.installEngineUpdate(),
  rollbackWeb: () => Updates.rollbackWeb(),
  downloadAndroidAPK: () => Updates.downloadAndroidAPK(),
  setPreferences: (req) => Updates.setPreferences(req),
};

export interface UseUpdatesControllerResult {
  status: UpdateStatusSnapshot;
  isNative: boolean;
  loading: boolean;
  busyAction: "check" | "web" | "engine" | "rollback" | "prefs" | "android" | null;
  progress: UpdateProgressDetail | null;
  feedback: { tone: "info" | "positive" | "warning" | "negative"; text: string } | null;
  refreshStatus: () => Promise<void>;
  checkForUpdates: () => Promise<UpdateCheckResult | null>;
  applyWebUpdate: () => Promise<void>;
  installEngineUpdate: () => Promise<void>;
  rollbackWeb: () => Promise<void>;
  downloadAndroidAPK: () => Promise<AndroidDownloadResult | null>;
  updatePreferences: (req: UpdatePrefsRequest) => Promise<void>;
}

export function useUpdatesController(
  adapter: UpdatesApiAdapter = DEFAULT_ADAPTER,
  initialStatus?: UpdateStatusSnapshot,
): UseUpdatesControllerResult {
  const native = adapter.isNative();
  const [status, setStatus] = useState<UpdateStatusSnapshot>(initialStatus ?? FALLBACK_BROWSER_UPDATE_STATUS);
  const [loading, setLoading] = useState<boolean>(native && !initialStatus);
  const [busyAction, setBusyAction] = useState<UseUpdatesControllerResult["busyAction"]>(null);
  const [progress, setProgress] = useState<UpdateProgressDetail | null>(null);
  const [feedback, setFeedback] = useState<UseUpdatesControllerResult["feedback"]>(null);

  const refreshStatus = useCallback(async () => {
    if (!adapter.isNative()) {
      setStatus(FALLBACK_BROWSER_UPDATE_STATUS);
      setLoading(false);
      return;
    }
    try {
      const snap = await adapter.status();
      setStatus(snap);
    } catch {
      // Keep fallback status if bridge is unavailable
    } finally {
      setLoading(false);
    }
  }, [adapter]);

  useEffect(() => {
    void refreshStatus();
    if (typeof window === "undefined") return;
    const onStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateStatusSnapshot> | undefined)?.detail;
      if (detail && typeof detail.engine_version === "string") {
        setStatus(detail);
      }
    };
    const onProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateProgressDetail> | undefined)?.detail;
      if (detail && typeof detail.stage === "string") {
        setProgress(detail);
      }
    };
    window.addEventListener(EVENT_UPDATE_STATUS, onStatus);
    window.addEventListener(EVENT_UPDATE_PROGRESS, onProgress);
    return () => {
      window.removeEventListener(EVENT_UPDATE_STATUS, onStatus);
      window.removeEventListener(EVENT_UPDATE_PROGRESS, onProgress);
    };
  }, [refreshStatus]);

  const checkForUpdates = useCallback(async () => {
    if (!adapter.isNative()) {
      setFeedback({ tone: "info", text: "浏览器模式下刷新页面即可获取最新界面" });
      return null;
    }
    setBusyAction("check");
    setFeedback(null);
    setProgress(null);
    try {
      const res = await adapter.check();
      setStatus(res.status);
      if (res.error_message) {
        setFeedback({ tone: "warning", text: res.error_message });
      } else if (res.has_update) {
        setFeedback({ tone: "info", text: res.summary });
      } else {
        setFeedback({ tone: "positive", text: res.summary || "当前已是最新版本" });
      }
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "检查更新失败";
      setFeedback({ tone: "negative", text: msg });
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [adapter]);

  const applyWebUpdate = useCallback(async () => {
    if (!adapter.isNative()) return;
    setBusyAction("web");
    setFeedback({ tone: "info", text: "正在校验签名并应用界面热更新…" });
    try {
      const snap = await adapter.applyWebUpdate();
      setStatus(snap);
      setFeedback({ tone: "positive", text: "界面热更新已就绪，正在刷新视图" });
    } catch (err) {
      setFeedback({ tone: "negative", text: err instanceof Error ? err.message : "应用界面热更新失败" });
    } finally {
      setBusyAction(null);
    }
  }, [adapter]);

  const installEngineUpdate = useCallback(async () => {
    if (!adapter.isNative()) return;
    setBusyAction("engine");
    setFeedback({ tone: "info", text: "正在创建升级前数据库快照并下载签名更新包…" });
    try {
      const res = await adapter.installEngineUpdate();
      setFeedback({ tone: "positive", text: res.status_message || `正在重启至 v${res.target_version}` });
    } catch (err) {
      setFeedback({ tone: "negative", text: err instanceof Error ? err.message : "引擎升级失败，账本数据未受影响" });
    } finally {
      setBusyAction(null);
    }
  }, [adapter]);

  const rollbackWeb = useCallback(async () => {
    if (!adapter.isNative()) return;
    setBusyAction("rollback");
    setFeedback({ tone: "info", text: "正在回退至内置界面并重启…" });
    try {
      const snap = await adapter.rollbackWeb();
      setStatus(snap);
      setFeedback({ tone: "positive", text: "已切换回应用内置界面" });
    } catch (err) {
      setFeedback({ tone: "negative", text: err instanceof Error ? err.message : "回退内置界面失败" });
    } finally {
      setBusyAction(null);
    }
  }, [adapter]);

  const downloadAndroidAPK = useCallback(async () => {
    if (!adapter.isNative()) return null;
    setBusyAction("android");
    setFeedback({ tone: "info", text: "正在下载并校验 Android 安装包签名…" });
    try {
      const res = await adapter.downloadAndroidAPK();
      setFeedback({
        tone: res.needs_permission ? "warning" : "positive",
        text: res.message || `v${res.version} 已完成签名校验，可交由系统安装器升级`,
      });
      return res;
    } catch (err) {
      setFeedback({ tone: "negative", text: err instanceof Error ? err.message : "APK 下载或验签失败" });
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [adapter]);

  const updatePreferences = useCallback(
    async (req: UpdatePrefsRequest) => {
      if (!adapter.isNative()) return;
      setBusyAction("prefs");
      try {
        const snap = await adapter.setPreferences(req);
        setStatus(snap);
        setFeedback({ tone: "positive", text: "更新通道偏好已保存" });
      } catch (err) {
        setFeedback({ tone: "negative", text: err instanceof Error ? err.message : "保存更新偏好失败" });
      } finally {
        setBusyAction(null);
      }
    },
    [adapter],
  );

  return {
    status,
    isNative: native,
    loading,
    busyAction,
    progress,
    feedback,
    refreshStatus,
    checkForUpdates,
    applyWebUpdate,
    installEngineUpdate,
    rollbackWeb,
    downloadAndroidAPK,
    updatePreferences,
  };
}
