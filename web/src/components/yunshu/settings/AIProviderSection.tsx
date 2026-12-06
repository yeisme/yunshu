import { useEffect, useState, type FormEvent } from "react";
import { Bot, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SpatialCard } from "@/components/yunshu/spatial";

/**
 * M3 设置页「AI 解析增强（可选）」分区（对齐 spec/CONTRACT-V2.md §3.3 QuickEntry.GetAIConfig / SaveAIConfig）
 * - 默认完全关闭，自然语言快记走 0ms 纯本地中文解析器；
 * - 用户可显式配置本地 Ollama 或 OpenAI-compatible Endpoint，绝不静默联网。
 */
export function AIProviderSection() {
  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<"none" | "ollama" | "openai_compatible">("none");
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:11434");
  const [model, setModel] = useState("qwen2.5:7b");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const mod = (await import("@/mygo")) as unknown as {
          QuickEntry?: {
            getAIConfig?: () => Promise<{
              enabled: boolean;
              provider: "none" | "ollama" | "openai_compatible";
              base_url: string;
              model: string;
              has_api_key: boolean;
            }>;
          };
        };
        const cfg = await mod.QuickEntry?.getAIConfig?.();
        if (!active || !cfg) return;
        setEnabled(Boolean(cfg.enabled));
        setProvider(cfg.provider || "none");
        if (cfg.base_url) setBaseUrl(cfg.base_url);
        if (cfg.model) setModel(cfg.model);
        setHasKey(Boolean(cfg.has_api_key));
      } catch {
        // 预览模式或未挂载时保持默认关闭
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const mod = (await import("@/mygo")) as unknown as {
        QuickEntry?: {
          saveAIConfig?: (req: Record<string, unknown>) => Promise<{ has_api_key?: boolean }>;
        };
      };
      if (mod.QuickEntry?.saveAIConfig) {
        const res = await mod.QuickEntry.saveAIConfig({
          enabled,
          provider: enabled ? (provider === "none" ? "ollama" : provider) : "none",
          base_url: baseUrl.trim(),
          model: model.trim(),
          api_key: apiKey.trim() || undefined,
        });
        setHasKey(Boolean(res?.has_api_key || apiKey.trim()));
        setApiKey("");
        setStatus("AI 解析配置已安全保存至本地偏好（绝不静默联网）");
      } else {
        setStatus("当前为本地预览模式，默认使用 0ms 纯本地中文规则解析器");
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SpatialCard variant="default" padding="default" data-testid="settings-ai-provider-section">
      <form onSubmit={handleSave} className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Bot className="size-4" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-foreground">自然语言快记 AI 增强（可选）</h3>
              <p className="text-xs text-muted-foreground">
                默认使用 0ms 纯本地中文解析器（零外网）。仅在你主动开启并点击 AI 解析时调用所配模型。
              </p>
            </div>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={(v) => {
              setEnabled(v);
              if (v && provider === "none") setProvider("ollama");
            }}
            aria-label="启用可选 AI 解析增强"
          />
        </div>

        {enabled && (
          <div className="grid gap-3 border-t border-border-hairline pt-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">模型提供方</label>
              <Select
                value={provider === "none" ? "ollama" : provider}
                onValueChange={(v) => {
                  const next = v as "ollama" | "openai_compatible";
                  setProvider(next);
                  if (next === "ollama" && baseUrl.includes("openai")) {
                    setBaseUrl("http://127.0.0.1:11434");
                  }
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ollama">本地 Ollama（推荐，完全离网）</SelectItem>
                  <SelectItem value="openai_compatible">自定义 OpenAI-Compatible API</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">模型名称</label>
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="如 qwen2.5:7b / gpt-4o-mini"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">接口地址 (Base URL)</label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:11434"
              />
            </div>

            {provider === "openai_compatible" && (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">
                  API Key {hasKey ? "（已保存，留空不修改）" : ""}
                </label>
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={hasKey ? "••••••••••••••••" : "sk-..."}
                />
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-hairline pt-3">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5 text-positive" aria-hidden="true" />
            {status ?? "严格遵循本地优先原则：关闭状态下零外部请求"}
          </span>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? "保存中…" : "保存配置"}
          </Button>
        </div>
      </form>
    </SpatialCard>
  );
}
