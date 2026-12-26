import { useEffect, useState } from "react";
import { Check, KeyRound, Plug, Trash2 } from "@/lib/ink-icons";
import { Cpu } from "lucide-react";
import {
  AgentRuntime,
  type ProviderPreset,
  type ProviderProfile,
  type ProviderTestResult,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";

interface ProviderConfigDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providers: ProviderProfile[];
  presets: ProviderPreset[];
  onSaved: () => Promise<void> | void;
}

export function ProviderConfigDialog({
  open,
  onOpenChange,
  providers,
  presets,
  onSaved,
}: ProviderConfigDialogProps) {
  const [editingId, setEditingId] = useState("");
  const [name, setName] = useState("DeepSeek · deepseek-chat");
  const [nameEdited, setNameEdited] = useState(false);
  const [provider, setProvider] = useState("deepseek");
  const [baseURL, setBaseURL] = useState("https://api.deepseek.com/v1");
  const [model, setModel] = useState("deepseek-chat");
  const [apiKey, setApiKey] = useState("");
  const [useEnvKey, setUseEnvKey] = useState(false);
  const [isDefault, setIsDefault] = useState(true);
  const [maxSteps, setMaxSteps] = useState(12);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activePreset = presets.find((p) => p.provider === provider);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTestResult(null);
    if (providers.length > 0 && !editingId) {
      const def = providers.find((p) => p.is_default) ?? providers[0]!;
      loadIntoForm(def);
    } else if (providers.length === 0) {
      const preferred = presets.find((p) => p.env_key_available) ?? presets[0];
      if (preferred) {
        applyPreset(preferred);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function loadIntoForm(p: ProviderProfile) {
    setEditingId(p.profile_id);
    setName(p.name);
    setNameEdited(true);
    setProvider(p.provider);
    setBaseURL(p.base_url);
    setModel(p.model);
    setApiKey("");
    setUseEnvKey(false);
    setIsDefault(p.is_default);
    setMaxSteps(p.max_steps || 12);
    setAvailableModels([]);
    setTestResult(null);
    setError(null);
  }

  function applyPreset(preset: ProviderPreset) {
    setEditingId("");
    setProvider(preset.provider);
    setBaseURL(preset.default_base_url);
    setModel(preset.default_model);
    setName(`${preset.label} · ${preset.default_model}`);
    setNameEdited(false);
    setApiKey("");
    setUseEnvKey(preset.env_key_available);
    setIsDefault(true);
    setMaxSteps(12);
    setAvailableModels([]);
    setTestResult(null);
    setError(null);
  }

  function updateModelName(nextModel: string) {
    setModel(nextModel);
    if (!nameEdited) {
      const label = activePreset?.label ?? provider.toUpperCase();
      setName(nextModel.trim() ? `${label} · ${nextModel.trim()}` : label);
    }
  }

  async function handleFetchModels() {
    setFetchingModels(true);
    setError(null);
    try {
      const list = (await AgentRuntime.listProviderModels({
        profile_id: editingId || undefined,
        provider,
        base_url: baseURL.trim(),
        api_key: apiKey.trim() || undefined,
        use_env_key: useEnvKey,
      })) ?? [];
      setAvailableModels(list);
      if (list.length === 0) {
        setError("接口未返回可用模型列表，可手动填写模型名称");
      }
    } catch (err) {
      setError(formatUserError(err, "获取模型列表").inlineText);
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const res = await AgentRuntime.testProvider({
        profile_id: editingId || undefined,
        provider,
        base_url: baseURL.trim(),
        model: model.trim(),
        api_key: apiKey.trim() || undefined,
        use_env_key: useEnvKey,
      });
      setTestResult(res);
    } catch (err) {
      setError(formatUserError(err, "测试模型连接").inlineText);
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const saved = await AgentRuntime.saveProvider({
        profile_id: editingId || undefined,
        name: name.trim(),
        provider,
        base_url: baseURL.trim(),
        model: model.trim(),
        api_key: apiKey.trim() || undefined,
        use_env_key: useEnvKey,
        is_default: isDefault,
        enabled: true,
        max_steps: maxSteps,
        temperature_bp: 200,
      });
      setEditingId(saved.profile_id);
      setApiKey("");
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(formatUserError(err, "保存模型配置").inlineText);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(profileId: string) {
    setError(null);
    try {
      await AgentRuntime.deleteProvider(profileId);
      if (editingId === profileId) {
        setEditingId("");
      }
      await onSaved();
    } catch (err) {
      setError(formatUserError(err, "删除模型配置").inlineText);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-h-[88svh] overflow-y-auto" data-testid="agent-provider-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Cpu className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
            模型服务配置
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            API Key 使用本机独立密钥文件 AES-256-GCM 加密保存，不以明文存入账本，也不会回传到前端。
          </DialogDescription>
        </DialogHeader>

        {/* Saved profiles */}
        {providers.length > 0 && (
          <div className="space-y-2 border-b border-border/60 pb-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">已保存配置</span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  const p = presets[0];
                  if (p) applyPreset(p);
                }}
              >
                新建配置
              </Button>
            </div>
            <div className="grid gap-1.5">
              {providers.map((p) => (
                <div
                  key={p.profile_id}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
                    editingId === p.profile_id
                      ? "border-primary/50 bg-primary/5"
                      : "border-border/70 bg-muted/20",
                  )}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => loadIntoForm(p)}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{p.name}</span>
                      {p.is_default && (
                        <Badge variant="secondary" className="text-2xs">
                          默认
                        </Badge>
                      )}
                      {p.has_api_key && (
                        <span className="font-mono text-2xs text-muted-foreground">{p.key_hint}</span>
                      )}
                    </div>
                    <p className="truncate text-2xs text-muted-foreground">
                      {p.model} · {p.base_url}
                    </p>
                  </button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`删除 ${p.name}`}
                    onClick={() => void handleDelete(p.profile_id)}
                  >
                    <Trash2 className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Presets */}
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">快速预设</span>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => (
              <Button
                key={preset.provider}
                type="button"
                size="xs"
                variant={provider === preset.provider ? "default" : "outline"}
                data-testid={`agent-preset-${preset.provider}`}
                onClick={() => applyPreset(preset)}
              >
                {preset.label}
                {preset.env_key_available && (
                  <span className="ml-1 text-2xs opacity-80">· 本机可用</span>
                )}
              </Button>
            ))}
          </div>
        </div>

        {/* Form */}
        <div className="grid gap-3">
          <label className="grid gap-1 text-xs text-muted-foreground">
            配置名称
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameEdited(true);
              }}
              placeholder="例如：DeepSeek 财务分析"
              data-testid="agent-provider-name"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-muted-foreground">
              接口地址（Base URL）
              <Input
                value={baseURL}
                onChange={(e) => setBaseURL(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                data-testid="agent-provider-baseurl"
              />
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              <span className="flex items-center justify-between gap-2">
                <span>模型名称（Model）</span>
                <button
                  type="button"
                  disabled={fetchingModels}
                  data-testid="agent-provider-fetch-models-btn"
                  onClick={() => void handleFetchModels()}
                  className="text-2xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {fetchingModels ? "拉取中…" : "拉取可用模型"}
                </button>
              </span>
              <Input
                value={model}
                onChange={(e) => updateModelName(e.target.value)}
                placeholder="deepseek-chat"
                data-testid="agent-provider-model"
              />
            </label>
          </div>

          {availableModels.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-border/60 bg-muted/20 p-2.5" data-testid="agent-provider-model-list">
              <p className="text-2xs text-muted-foreground">点击选择接口返回的可用模型：</p>
              <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                {availableModels.map((m) => (
                  <Button
                    key={m}
                    type="button"
                    size="xs"
                    variant={model === m ? "default" : "outline"}
                    onClick={() => updateModelName(m)}
                  >
                    {m}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {activePreset?.env_key_available && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground">
                  使用本机环境凭据（{activePreset.env_key_label}）
                </p>
                <p className="text-2xs text-muted-foreground">
                  由本机 Go 后端直接读取并加密入库，无需在界面输入明文密钥。
                </p>
              </div>
              <Switch
                checked={useEnvKey}
                onCheckedChange={(checked) => {
                  setUseEnvKey(checked);
                  if (checked) setApiKey("");
                }}
                data-testid="agent-provider-use-env-switch"
              />
            </div>
          )}

          {!useEnvKey && (
            <label className="grid gap-1 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <KeyRound className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                API Key {editingId ? "（留空则保留当前已加密密钥）" : provider === "ollama" ? "（本机 Ollama 可留空）" : ""}
              </span>
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={provider === "ollama" ? "可留空" : "sk-..."}
                autoComplete="off"
                data-testid="agent-provider-apikey"
              />
            </label>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-muted-foreground">
              单次任务最大工具轮次（1-32）
              <Input
                type="number"
                min={1}
                max={32}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Math.max(1, Math.min(32, Number(e.target.value) || 12)))}
              />
            </label>
            <div className="flex items-center justify-between rounded-lg border border-border/70 px-3 py-2">
              <span className="text-xs text-foreground">设为默认模型</span>
              <Switch checked={isDefault} onCheckedChange={setIsDefault} />
            </div>
          </div>
        </div>

        {testResult && (
          <div
            role="status"
            data-testid="agent-provider-test-result"
            className={cn(
              "rounded-lg border px-3 py-2 text-xs",
              testResult.ok
                ? "border-positive/35 bg-positive/10 text-positive"
                : "border-negative/35 bg-negative-bg text-negative",
            )}
          >
            {testResult.ok ? (
              <p className="flex flex-wrap items-center gap-1.5 font-medium">
                <Check className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                连接正常 · {testResult.model}
                {testResult.latency_ms > 0 && (
                  <span className="num">· {testResult.latency_ms} ms</span>
                )}
                {testResult.sample_reply ? `（回复：${testResult.sample_reply}）` : ""}
              </p>
            ) : (
              <p>连接失败：{testResult.error || "模型无响应"}</p>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="text-xs text-negative">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={testing || saving}
            aria-busy={testing}
            data-testid="agent-provider-test-btn"
            onClick={() => void handleTest()}
          >
            <Plug className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {testing ? "检测连接中…" : "测试连接"}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              aria-busy={saving}
              data-testid="agent-provider-save-btn"
              onClick={() => void handleSave()}
            >
              {saving ? "加密保存中…" : "保存配置"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
