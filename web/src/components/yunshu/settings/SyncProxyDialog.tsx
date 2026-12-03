import { useEffect, useId, useState, type FormEvent } from "react";
import { Globe, Lock, Server, Shield } from "lucide-react";
import {
  SyncProxy,
  type ProxyConfigView,
  type ProxyProfileView,
  type ProxyType,
  type SaveProxyProfileRequest,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";

export type ProxyProfileKind = "socks5" | "http" | "https" | "direct";

export interface ProxyProfileDraft {
  name: string;
  type: ProxyProfileKind;
  host: string;
  port: string;
  username: string;
  password: string;
  clearPassword: boolean;
  setActive: boolean;
}

export const PROXY_TYPE_OPTIONS: readonly {
  value: ProxyProfileKind;
  label: string;
  hint: string;
  defaultPort: string;
}[] = [
  { value: "socks5", label: "SOCKS5", hint: "Telegram 同款本地/远程代理", defaultPort: "7890" },
  { value: "http", label: "HTTP", hint: "常规 HTTP CONNECT 代理", defaultPort: "8080" },
  { value: "https", label: "HTTPS", hint: "TLS 加密代理通道", defaultPort: "8443" },
  { value: "direct", label: "直连", hint: "显式直连配置（不走代理）", defaultPort: "" },
] as const;

export function normalizeProxyProfileType(raw: ProxyType | string | undefined): ProxyProfileKind {
  const val = String(raw ?? "").trim().toLowerCase();
  if (val === "http" || val === "https" || val === "direct") return val;
  return "socks5";
}

export function createInitialProxyDraft(
  editing: ProxyProfileView | null,
  isActive: boolean,
): ProxyProfileDraft {
  if (!editing) {
    return {
      name: "",
      type: "socks5",
      host: "127.0.0.1",
      port: "7890",
      username: "",
      password: "",
      clearPassword: false,
      setActive: true,
    };
  }
  const type = normalizeProxyProfileType(editing.type);
  return {
    name: editing.name,
    type,
    host: editing.host,
    port: editing.port > 0 ? String(editing.port) : "",
    username: editing.username ?? "",
    password: "",
    clearPassword: false,
    setActive: isActive,
  };
}

export function validateProxyProfileDraft(draft: ProxyProfileDraft): {
  error: string | null;
  portNum: number;
  trimmedHost: string;
  trimmedName: string;
} {
  const trimmedName = draft.name.trim();
  if (!trimmedName) {
    return { error: "请填写代理名称（例如：本机 Clash / 办公室代理）", portNum: 0, trimmedHost: "", trimmedName };
  }
  if (Array.from(trimmedName).length > 64) {
    return { error: "代理名称不能超过 64 个字符", portNum: 0, trimmedHost: "", trimmedName };
  }

  if (draft.type === "direct") {
    return { error: null, portNum: 0, trimmedHost: "", trimmedName };
  }

  const trimmedHost = draft.host.trim();
  if (!trimmedHost) {
    return { error: "请填写服务器主机或 IP（不含 http:// 或端口）", portNum: 0, trimmedHost, trimmedName };
  }
  if (trimmedHost.includes("://") || /\s/.test(trimmedHost) || /[/?#@\\]/.test(trimmedHost)) {
    return { error: "服务器地址只能填写主机名或 IP，不能包含协议头、空格或路径", portNum: 0, trimmedHost, trimmedName };
  }

  const portText = draft.port.trim();
  if (!/^\d+$/.test(portText)) {
    return { error: "端口号必须为 1–65535 之间的整数", portNum: 0, trimmedHost, trimmedName };
  }
  const portNum = Number.parseInt(portText, 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { error: "端口号必须在 1–65535 之间", portNum: 0, trimmedHost, trimmedName };
  }

  return { error: null, portNum, trimmedHost, trimmedName };
}

export interface SyncProxyDialogProps {
  open: boolean;
  editingProfile: ProxyProfileView | null;
  activeProfileId: string;
  onClose: () => void;
  onSaved: (config: ProxyConfigView, message: string) => void;
}

export function SyncProxyDialog({
  open,
  editingProfile,
  activeProfileId,
  onClose,
  onSaved,
}: SyncProxyDialogProps) {
  const nameId = useId();
  const hostId = useId();
  const portId = useId();
  const userId = useId();
  const passId = useId();
  const clearPassId = useId();
  const activeId = useId();

  const isEditing = editingProfile !== null;
  const isCurrentActive = Boolean(editingProfile && editingProfile.id === activeProfileId);

  const [draft, setDraft] = useState<ProxyProfileDraft>(() =>
    createInitialProxyDraft(editingProfile, isCurrentActive),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(createInitialProxyDraft(editingProfile, isCurrentActive));
      setError(null);
      setSubmitting(false);
    }
  }, [open, editingProfile, isCurrentActive]);

  const handleTypeSelect = (nextType: ProxyProfileKind) => {
    setDraft((prev) => {
      const prevOpt = PROXY_TYPE_OPTIONS.find((o) => o.value === prev.type);
      const nextOpt = PROXY_TYPE_OPTIONS.find((o) => o.value === nextType);
      const shouldReplacePort =
        nextType !== "direct" && (!prev.port.trim() || prev.port.trim() === prevOpt?.defaultPort);
      return {
        ...prev,
        type: nextType,
        port: nextType === "direct" ? "" : shouldReplacePort ? (nextOpt?.defaultPort ?? prev.port) : prev.port,
      };
    });
    if (error) setError(null);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    const checked = validateProxyProfileDraft(draft);
    if (checked.error) {
      setError(checked.error);
      return;
    }

    const req: SaveProxyProfileRequest = {
      ...(editingProfile ? { id: editingProfile.id } : {}),
      name: checked.trimmedName,
      type: draft.type,
      host: draft.type === "direct" ? "" : checked.trimmedHost,
      port: draft.type === "direct" ? 0 : checked.portNum,
      ...(draft.type !== "direct" && draft.username.trim() ? { username: draft.username.trim() } : {}),
      ...(draft.type !== "direct" && !draft.clearPassword && draft.password ? { password: draft.password } : {}),
      ...(draft.type !== "direct" && draft.clearPassword ? { clear_password: true } : {}),
      set_active: draft.setActive,
    };

    setSubmitting(true);
    setError(null);
    try {
      const nextConfig = await SyncProxy.saveProfile(req);
      const actionText = isEditing ? "已更新代理配置" : "已添加代理配置";
      onSaved(nextConfig, `${actionText}「${checked.trimmedName}」`);
      onClose();
    } catch (err) {
      setError(formatUserError(err, "保存代理配置").description);
    } finally {
      setSubmitting(false);
    }
  };

  const needsEndpoint = draft.type !== "direct";

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !submitting) onClose(); }}>
      <DialogContent size="md" data-testid="sync-proxy-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
            {isEditing ? "编辑网络代理" : "添加网络代理"}
          </DialogTitle>
          <DialogDescription>
            支持 SOCKS5 / HTTP / HTTPS 代理。凭据仅以 0600 权限保存在本机配置文件中，绝不回传明文密码。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          {error && (
            <div
              role="alert"
              data-testid="sync-proxy-dialog-error"
              className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              {error}
            </div>
          )}

          {/* 代理类型 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">代理协议</span>
            <div role="radiogroup" aria-label="代理协议" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {PROXY_TYPE_OPTIONS.map((opt) => {
                const selected = draft.type === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`proxy-type-${opt.value}`}
                    onClick={() => handleTypeSelect(opt.value)}
                    className={cn(
                      "flex min-h-9 items-center justify-center rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      selected
                        ? "border-primary/60 bg-primary/10 text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 名称 */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-xs font-medium text-foreground">
              配置名称
            </label>
            <Input
              id={nameId}
              type="text"
              value={draft.name}
              maxLength={64}
              placeholder="例如：本机 SOCKS5 · Clash / 公司网络"
              data-testid="proxy-name-input"
              className="max-md:text-base"
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, name: e.target.value }));
                if (error) setError(null);
              }}
            />
          </div>

          {/* 主机与端口 */}
          {needsEndpoint && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_7.5rem]">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={hostId} className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Server className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    服务器地址
                  </label>
                  <Input
                    id={hostId}
                    type="text"
                    value={draft.host}
                    placeholder="127.0.0.1 或 proxy.example.com"
                    data-testid="proxy-host-input"
                    className="font-mono text-xs max-md:text-base"
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, host: e.target.value }));
                      if (error) setError(null);
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={portId} className="text-xs font-medium text-foreground">
                    端口
                  </label>
                  <Input
                    id={portId}
                    type="text"
                    inputMode="numeric"
                    value={draft.port}
                    placeholder="7890"
                    data-testid="proxy-port-input"
                    className="num font-mono text-xs max-md:text-base"
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, port: e.target.value }));
                      if (error) setError(null);
                    }}
                  />
                </div>
              </div>

              {/* 认证信息（可选） */}
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/25 p-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={userId} className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Shield className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    用户名（可选）
                  </label>
                  <Input
                    id={userId}
                    type="text"
                    value={draft.username}
                    autoComplete="off"
                    placeholder="无认证可留空"
                    data-testid="proxy-username-input"
                    className="text-xs max-md:text-base"
                    onChange={(e) => setDraft((prev) => ({ ...prev, username: e.target.value }))}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor={passId} className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Lock className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    密码（可选）
                  </label>
                  <Input
                    id={passId}
                    type="password"
                    value={draft.password}
                    disabled={draft.clearPassword}
                    autoComplete="new-password"
                    placeholder={
                      editingProfile?.has_password
                        ? "已保存密码（留空保持不变）"
                        : "无认证可留空"
                    }
                    data-testid="proxy-password-input"
                    className="text-xs max-md:text-base"
                    onChange={(e) => setDraft((prev) => ({ ...prev, password: e.target.value }))}
                  />
                </div>

                {editingProfile?.has_password && (
                  <div className="flex items-center justify-between gap-2 sm:col-span-2">
                    <label htmlFor={clearPassId} className="text-xs text-muted-foreground">
                      清除已保存密码（保存后生效）
                    </label>
                    <Switch
                      id={clearPassId}
                      size="sm"
                      checked={draft.clearPassword}
                      data-testid="proxy-clear-password-switch"
                      onCheckedChange={(checked) =>
                        setDraft((prev) => ({
                          ...prev,
                          clearPassword: checked,
                          password: checked ? "" : prev.password,
                        }))
                      }
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {/* 保存后设为当前启用 */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
            <label htmlFor={activeId} className="flex flex-col gap-0.5 text-xs">
              <span className="font-medium text-foreground">保存后作为当前使用配置</span>
              <span className="text-muted-foreground">开启全局代理开关时将优先使用此节点</span>
            </label>
            <Switch
              id={activeId}
              size="sm"
              checked={draft.setActive}
              data-testid="proxy-set-active-switch"
              onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, setActive: checked }))}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting}
              aria-busy={submitting}
              data-testid="proxy-save-btn"
            >
              {submitting ? "正在保存…" : isEditing ? "保存修改" : "添加代理"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
