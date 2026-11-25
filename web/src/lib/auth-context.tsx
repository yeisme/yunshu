import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AuthClientError,
  consumeResetPasswordToken,
  fetchSyncStateWithToken,
  loadSyncServerBaseUrl,
  loginWithPassword,
  logoutSession,
  registerAndLogin,
  saveSyncServerBaseUrl,
  type AuthenticatedSessionReceipt,
} from "./auth-client";
import {
  clearMemoryAccessToken,
  clearSessionTokens,
  type RefreshCustodyMode,
} from "./auth-vault";

export type AuthStatus = "logged_out" | "authenticated" | "offline_degraded";

export interface AuthSessionState {
  status: AuthStatus;
  userId: string | null;
  email: string | null;
  deviceId: string | null;
  deviceName: string | null;
  devicePlatform: string | null;
  sessionId: string | null;
  /** 不透明的 Keychain / 内存托管引用（绝非明文 refresh_token） */
  refreshRef: string | null;
  refreshCustody: RefreshCustodyMode | null;
  accessExpiresAt: string | null;
  lastSyncedAt: string | null;
  serverSeq: number | null;
  activeEntities: number | null;
  deviceCount: number | null;
  degradedReason: string | null;
  isOnline: boolean;
}

export interface AuthContextValue {
  session: AuthSessionState;
  serverBaseUrl: string;
  setServerBaseUrl: (next: string) => void;
  login: (input: {
    email: string;
    password: string;
    deviceName?: string;
  }) => Promise<AuthenticatedSessionReceipt>;
  register: (input: {
    email: string;
    password: string;
    deviceName?: string;
  }) => Promise<{
    autoLoggedIn: boolean;
    autoLoginError?: string;
    email: string;
  }>;
  consumeResetToken: (token: string) => Promise<{ ok: boolean; user_id: string }>;
  checkSyncState: () => Promise<{ ok: boolean; message: string }>;
  logout: () => Promise<{ serverRevoked: boolean }>;
  clearDegradedState: () => Promise<void>;
}

const INITIAL_SESSION: AuthSessionState = {
  status: "logged_out",
  userId: null,
  email: null,
  deviceId: null,
  deviceName: null,
  devicePlatform: null,
  sessionId: null,
  refreshRef: null,
  refreshCustody: null,
  accessExpiresAt: null,
  lastSyncedAt: null,
  serverSeq: null,
  activeEntities: null,
  deviceCount: null,
  degradedReason: null,
  isOnline: typeof navigator === "undefined" ? true : navigator.onLine !== false,
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [serverBaseUrl, setServerBaseUrlState] = useState<string>(() => loadSyncServerBaseUrl());
  const [session, setSession] = useState<AuthSessionState>(INITIAL_SESSION);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const setServerBaseUrl = useCallback((next: string) => {
    const cleaned = saveSyncServerBaseUrl(next);
    setServerBaseUrlState(cleaned);
  }, []);

  const applyReceipt = useCallback((receipt: AuthenticatedSessionReceipt) => {
    setSession({
      status: "authenticated",
      userId: receipt.userId,
      email: receipt.email,
      deviceId: receipt.deviceId,
      deviceName: receipt.deviceName,
      devicePlatform: receipt.devicePlatform,
      sessionId: receipt.sessionId,
      refreshRef: receipt.refreshRef,
      refreshCustody: receipt.refreshCustody,
      accessExpiresAt: receipt.accessExpiresAt,
      lastSyncedAt: receipt.lastSyncedAt,
      serverSeq: receipt.serverSeq,
      activeEntities: receipt.activeEntities,
      deviceCount: receipt.deviceCount,
      degradedReason: null,
      isOnline: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    });
  }, []);

  const degradeToLocalReadOnly = useCallback((reason: string, onlineFlag: boolean) => {
    clearMemoryAccessToken();
    setSession((prev) => {
      if (prev.status === "logged_out") {
        return { ...prev, isOnline: onlineFlag };
      }
      return {
        ...prev,
        status: "offline_degraded",
        degradedReason: reason,
        isOnline: onlineFlag,
      };
    });
  }, []);

  // 监听浏览器/WebView 断网与恢复事件：已登录时立即降级为只读本地并提示重新登录，绝不阻塞本地记账
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOffline = () => {
      degradeToLocalReadOnly(
        "检测到网络断开，云端同步已暂停并降级为本地只读；本机 SQLite 记账不受阻塞，恢复网络后请重新登录。",
        false,
      );
    };
    const onOnline = () => {
      setSession((prev) => {
        if (prev.status === "offline_degraded") {
          return {
            ...prev,
            isOnline: true,
            degradedReason: "网络已恢复；为确保会话安全，请重新登录后恢复云端同步（本地记账始终可用）。",
          };
        }
        return { ...prev, isOnline: true };
      });
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [degradeToLocalReadOnly]);

  const login = useCallback(
    async (input: { email: string; password: string; deviceName?: string }) => {
      const receipt = await loginWithPassword({
        baseUrl: serverBaseUrl,
        email: input.email,
        password: input.password,
        deviceName: input.deviceName,
      });
      applyReceipt(receipt);
      return receipt;
    },
    [serverBaseUrl, applyReceipt],
  );

  const register = useCallback(
    async (input: { email: string; password: string; deviceName?: string }) => {
      const res = await registerAndLogin({
        baseUrl: serverBaseUrl,
        email: input.email,
        password: input.password,
        deviceName: input.deviceName,
      });
      if (res.session) {
        applyReceipt(res.session);
        return { autoLoggedIn: true, email: res.registered.email };
      }
      return {
        autoLoggedIn: false,
        autoLoginError: res.autoLoginError,
        email: res.registered.email,
      };
    },
    [serverBaseUrl, applyReceipt],
  );

  const consumeResetToken = useCallback(
    async (token: string) => consumeResetPasswordToken(serverBaseUrl, token),
    [serverBaseUrl],
  );

  const checkSyncState = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const cur = sessionRef.current;
    if (cur.status !== "authenticated") {
      return { ok: false, message: "当前未处于有效云端会话，请先登录" };
    }
    try {
      const state = await fetchSyncStateWithToken(serverBaseUrl, cur.refreshRef, (rotated) => {
        setSession((prev) => ({
          ...prev,
          refreshRef: rotated.refreshRef,
          refreshCustody: rotated.refreshCustody,
          sessionId: rotated.sessionId,
          accessExpiresAt: rotated.accessExpiresAt,
        }));
      });
      setSession((prev) => ({
        ...prev,
        lastSyncedAt: state.last_pushed_at ?? prev.lastSyncedAt,
        serverSeq: state.server_seq,
        activeEntities: state.active_entities,
        deviceCount: state.device_count,
        degradedReason: null,
        isOnline: true,
      }));
      return {
        ok: true,
        message: `已刷新同步状态（服务端序列 #${state.server_seq}，共 ${state.active_entities} 条有效云端记录）`,
      };
    } catch (err) {
      if (err instanceof AuthClientError && err.isNetworkError) {
        const reason = "无法连接同步服务，已降级为本地只读同步态；本地记账不受阻塞，恢复连接后请重新登录。";
        degradeToLocalReadOnly(reason, typeof navigator === "undefined" ? false : navigator.onLine !== false);
        return { ok: false, message: reason };
      }
      if (err instanceof AuthClientError && err.status === 401) {
        const reason = "云端登录会话已失效或被撤销，已降级为本地只读同步态；请重新登录（本地记账不受影响）。";
        degradeToLocalReadOnly(reason, true);
        return { ok: false, message: reason };
      }
      const message =
        err instanceof AuthClientError
          ? err.message
          : "暂时无法读取同步状态，本地账本仍可正常使用，请稍后重试";
      return { ok: false, message };
    }
  }, [serverBaseUrl, degradeToLocalReadOnly]);

  const logout = useCallback(async () => {
    const ref = sessionRef.current.refreshRef;
    const res = await logoutSession(serverBaseUrl, ref);
    setSession({
      ...INITIAL_SESSION,
      isOnline: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    });
    return res;
  }, [serverBaseUrl]);

  const clearDegradedState = useCallback(async () => {
    const ref = sessionRef.current.refreshRef;
    await clearSessionTokens(ref);
    setSession({
      ...INITIAL_SESSION,
      isOnline: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    });
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      serverBaseUrl,
      setServerBaseUrl,
      login,
      register,
      consumeResetToken,
      checkSyncState,
      logout,
      clearDegradedState,
    }),
    [
      session,
      serverBaseUrl,
      setServerBaseUrl,
      login,
      register,
      consumeResetToken,
      checkSyncState,
      logout,
      clearDegradedState,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
