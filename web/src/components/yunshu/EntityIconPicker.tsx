import { useId, useMemo, useRef, useState } from "react";
import {
  Ban,
  Check,
  ChevronDown,
  Download,
  Globe,
  Grid2x2,
  ImageUp,
  Info,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import {
  cacheIconURLToVault,
  uploadIconAttachment,
  validateIconURL,
  type AppearanceDraft,
  type AppearanceIconMode,
  type EntityAppearanceType,
} from "@/lib/appearance-service";
import { BRAND_LIST } from "@/lib/brands";
import { DAILY_SCENE_ICONS, DAILY_SCENE_TONE_STYLES } from "@/lib/daily-scene-icons";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { EntityAvatar, SCENE_ICON_PRESETS } from "@/components/yunshu/EntityAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const MODE_TABS: readonly {
  mode: AppearanceIconMode;
  label: string;
  icon: LucideIcon;
}[] = [
  { mode: "auto", label: "自动", icon: SlidersHorizontal },
  { mode: "preset", label: "预设库", icon: Grid2x2 },
  { mode: "url", label: "链接", icon: Globe },
  { mode: "attachment", label: "本地上传", icon: ImageUp },
  { mode: "none", label: "留空", icon: Ban },
] as const;

export interface EntityIconPickerProps {
  entityType: EntityAppearanceType;
  entityId?: string;
  value: AppearanceDraft;
  onChange: (next: AppearanceDraft) => void;
  /** 用于 auto 模式预览的实体名称 / 机构名 */
  previewName?: string;
  fallbackIcon?: LucideIcon;
  /** 可折叠模式（适用于账户/资产/负债/目标表单，保持表单主区域清爽） */
  collapsible?: boolean;
  defaultOpen?: boolean;
  disabled?: boolean;
  /** 预设库默认优先筛选的品牌分组（如 finance / subscription） */
  preferredCategory?: "finance" | "subscription" | "all";
  className?: string;
}

export function EntityIconPicker({
  entityType,
  entityId = "",
  value,
  onChange,
  previewName = "",
  fallbackIcon,
  collapsible = false,
  defaultOpen = false,
  disabled = false,
  preferredCategory = "all",
  className,
}: EntityIconPickerProps) {
  const idPrefix = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [expanded, setExpanded] = useState(!collapsible || defaultOpen);
  const [presetQuery, setPresetQuery] = useState("");
  const [presetTab, setPresetTab] = useState<"brands" | "daily" | "scenes">(() => {
    if (value.icon_mode === "preset" && value.icon_value.startsWith("scene:")) return "daily";
    if (value.icon_mode === "preset" && value.icon_value.startsWith("lucide:")) return "scenes";
    return "brands";
  });
  const [urlBusy, setUrlBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  const urlCheck = useMemo(() => {
    if (value.icon_mode !== "url" || !value.icon_value.trim()) return null;
    return validateIconURL(value.icon_value);
  }, [value.icon_mode, value.icon_value]);

  const filteredBrands = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    let list = BRAND_LIST;
    if (!q && preferredCategory !== "all") {
      const preferred = list.filter((b) => b.category === preferredCategory);
      const rest = list.filter((b) => b.category !== preferredCategory);
      list = [...preferred, ...rest];
    }
    if (!q && value.icon_mode === "preset" && value.icon_value) {
      const selectedKey = value.icon_value.startsWith("brand:")
        ? value.icon_value.slice("brand:".length)
        : value.icon_value;
      const idx = list.findIndex((b) => b.key === selectedKey);
      if (idx > 0) {
        list = [list[idx]!, ...list.slice(0, idx), ...list.slice(idx + 1)];
      }
    }
    if (q) {
      list = list.filter((b) => {
        const hay = [b.name, b.key, ...b.aliases].join(" ").toLowerCase();
        return hay.includes(q);
      });
    }
    return list.slice(0, 36);
  }, [presetQuery, preferredCategory, value.icon_mode, value.icon_value]);

  const filteredDailyScenes = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    if (!q) return DAILY_SCENE_ICONS;
    return DAILY_SCENE_ICONS.filter((s) =>
      [s.label, s.key, ...s.keywords].join(" ").toLowerCase().includes(q),
    );
  }, [presetQuery]);

  const filteredScenes = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    if (!q) return SCENE_ICON_PRESETS;
    return SCENE_ICON_PRESETS.filter((s) =>
      [s.label, s.key, ...s.keywords].join(" ").toLowerCase().includes(q),
    );
  }, [presetQuery]);

  const handleModeChange = (nextMode: AppearanceIconMode) => {
    setActionError("");
    setActionNotice("");
    if (nextMode === "auto" || nextMode === "none") {
      onChange({ ...value, icon_mode: nextMode, icon_value: "" });
      return;
    }
    onChange({
      ...value,
      icon_mode: nextMode,
      icon_value: value.icon_mode === nextMode ? value.icon_value : "",
    });
  };

  const handleCacheURL = async () => {
    if (disabled || urlBusy) return;
    const checked = validateIconURL(value.icon_value);
    if (!checked.ok) {
      setActionError(checked.error);
      return;
    }
    setActionError("");
    setActionNotice("");
    setUrlBusy(true);
    try {
      const res = await cacheIconURLToVault(checked.url, entityType, entityId || `draft_${entityType}`);
      onChange({
        ...value,
        icon_mode: "attachment",
        icon_value: res.link_id,
      });
      setActionNotice("已缓存到本地离线图标库，不再依赖外链访问");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "缓存图标失败");
    } finally {
      setUrlBusy(false);
    }
  };

  const handleFileChange = async (file: File | null | undefined) => {
    if (!file || disabled || uploadBusy) return;
    setActionError("");
    setActionNotice("");
    setUploadBusy(true);
    try {
      const res = await uploadIconAttachment(file, entityType, entityId || `draft_${entityType}`);
      onChange({
        ...value,
        icon_mode: "attachment",
        icon_value: res.link_id,
      });
      setActionNotice(`已上传「${file.name}」至本地证据库`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "上传图标失败");
    } finally {
      setUploadBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const modeSummary =
    value.icon_mode === "auto"
      ? "自动识别"
      : value.icon_mode === "none"
        ? "留空（极简无图标）"
        : value.icon_mode === "preset"
          ? "自定义预设图标"
          : value.icon_mode === "url"
            ? "外链图标"
            : "本地上传图标";

  const body = (
    <div className="flex flex-col gap-3" data-testid="entity-icon-picker-body">
      {/* 5 模式切换条 */}
      <div
        role="tablist"
        aria-label="图标来源模式"
        className="grid grid-cols-5 gap-1 rounded-lg bg-muted p-1"
      >
        {MODE_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = value.icon_mode === tab.mode;
          return (
            <button
              key={tab.mode}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              data-testid={`entity-icon-mode-${tab.mode}`}
              onClick={() => handleModeChange(tab.mode)}
              className={cn(
                "flex h-8 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* 自动模式 */}
      {value.icon_mode === "auto" && (
        <div
          data-testid="entity-icon-panel-auto"
          className="flex items-center gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5"
        >
          <EntityAvatar
            appearance={value}
            fallbackQuery={previewName}
            fallbackIcon={fallbackIcon}
            size="md"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-foreground">自动匹配本地品牌库</p>
            <p className="text-[11px] text-muted-foreground">
              根据名称或所属机构离线识别内置矢量徽记，未命中时回退为分类图标。
            </p>
          </div>
        </div>
      )}

      {/* 预设库模式 */}
      {value.icon_mode === "preset" && (
        <div data-testid="entity-icon-panel-preset" className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Input
              id={`${idPrefix}-preset-search`}
              type="text"
              value={presetQuery}
              disabled={disabled}
              placeholder="搜索银行、品牌或场景（如 招行、Netflix、房产）"
              data-testid="entity-icon-preset-search"
              className="h-8 flex-1 text-xs"
              onChange={(e) => setPresetQuery(e.target.value)}
            />
            <div className="inline-flex shrink-0 rounded-md bg-muted p-0.5">
              <button
                type="button"
                disabled={disabled}
                data-testid="entity-icon-preset-tab-brands"
                onClick={() => setPresetTab("brands")}
                className={cn(
                  "h-6 rounded-sm px-2 text-[11px] font-medium transition-colors",
                  presetTab === "brands" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                )}
              >
                品牌
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="entity-icon-preset-tab-daily"
                onClick={() => setPresetTab("daily")}
                className={cn(
                  "h-6 rounded-sm px-2 text-[11px] font-medium transition-colors",
                  presetTab === "daily" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                )}
              >
                日常场景
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="entity-icon-preset-tab-scenes"
                onClick={() => setPresetTab("scenes")}
                className={cn(
                  "h-6 rounded-sm px-2 text-[11px] font-medium transition-colors",
                  presetTab === "scenes" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                )}
              >
                通用
              </button>
            </div>
          </div>

          {presetTab === "brands" ? (
            <div className="grid max-h-40 grid-cols-4 gap-1.5 overflow-y-auto rounded-lg border border-border p-2 sm:grid-cols-6">
              {filteredBrands.map((b) => {
                const presetVal = `brand:${b.key}`;
                const selected = value.icon_value === presetVal || value.icon_value === b.key;
                return (
                  <button
                    key={b.key}
                    type="button"
                    disabled={disabled}
                    title={b.name}
                    data-testid={`entity-icon-preset-brand-${b.key}`}
                    onClick={() => onChange({ ...value, icon_mode: "preset", icon_value: presetVal })}
                    className={cn(
                      "relative flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg border px-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-transparent bg-muted/30 text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <BrandIcon
                      merchant={b.name}
                      match={{ brand: b, via: "exact", matched: b.name }}
                      size="xs"
                      decorative
                    />
                    <span className="max-w-full truncate leading-none">{b.name}</span>
                    {selected && (
                      <Check className="absolute top-0.5 right-0.5 size-3 text-primary" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
              {filteredBrands.length === 0 && (
                <p className="col-span-full py-4 text-center text-xs text-muted-foreground">
                  没有匹配的品牌，可切换「日常场景」或使用「链接 / 本地上传」
                </p>
              )}
            </div>
          ) : presetTab === "daily" ? (
            <div
              data-testid="entity-icon-preset-group-daily"
              className="grid max-h-40 grid-cols-4 gap-1.5 overflow-y-auto rounded-lg border border-border p-2 sm:grid-cols-6"
            >
              {filteredDailyScenes.map((s) => {
                const Icon = s.icon;
                const tone = DAILY_SCENE_TONE_STYLES[s.tone];
                const presetVal = `scene:${s.key}`;
                const selected = value.icon_value === presetVal;
                return (
                  <button
                    key={s.key}
                    type="button"
                    disabled={disabled}
                    title={s.label}
                    data-testid={`entity-icon-preset-daily-${s.key}`}
                    onClick={() => onChange({ ...value, icon_mode: "preset", icon_value: presetVal })}
                    className={cn(
                      "relative flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg border px-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-transparent bg-muted/30 text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <span
                      data-brand-registered="true"
                      className="grid size-5 shrink-0 place-items-center rounded-[6px] ring-1 ring-inset ring-foreground/[0.08]"
                      style={{ background: tone.bg, color: tone.fg }}
                      aria-hidden="true"
                    >
                      <Icon className="size-3" strokeWidth={1.85} aria-hidden="true" />
                    </span>
                    <span className="max-w-full truncate leading-none">{s.label}</span>
                    {selected && (
                      <Check className="absolute top-0.5 right-0.5 size-3 text-primary" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
              {filteredDailyScenes.length === 0 && (
                <p className="col-span-full py-4 text-center text-xs text-muted-foreground">
                  没有匹配的日常场景图标
                </p>
              )}
            </div>
          ) : (
            <div className="grid max-h-40 grid-cols-5 gap-1.5 overflow-y-auto rounded-lg border border-border p-2">
              {filteredScenes.map((s) => {
                const Icon = s.icon;
                const presetVal = `lucide:${s.key}`;
                const selected = value.icon_value === presetVal;
                return (
                  <button
                    key={s.key}
                    type="button"
                    disabled={disabled}
                    title={s.label}
                    data-testid={`entity-icon-preset-scene-${s.key}`}
                    onClick={() => onChange({ ...value, icon_mode: "preset", icon_value: presetVal })}
                    className={cn(
                      "relative flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg border px-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-transparent bg-muted/30 text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="max-w-full truncate leading-none">{s.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 外链 URL 模式 */}
      {value.icon_mode === "url" && (
        <div data-testid="entity-icon-panel-url" className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <EntityAvatar
              appearance={value}
              fallbackQuery={previewName}
              fallbackIcon={fallbackIcon}
              size="md"
            />
            <Input
              id={`${idPrefix}-url-input`}
              type="url"
              value={value.icon_value}
              disabled={disabled || urlBusy}
              placeholder="https://example.com/icon.png"
              aria-invalid={Boolean(urlCheck && !urlCheck.ok)}
              data-testid="entity-icon-url-input"
              className={cn("h-8 flex-1 text-xs", urlCheck && !urlCheck.ok && "border-negative")}
              onChange={(e) => {
                setActionError("");
                setActionNotice("");
                onChange({ ...value, icon_mode: "url", icon_value: e.target.value });
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || urlBusy || !urlCheck?.ok}
              data-testid="entity-icon-url-cache-btn"
              onClick={() => void handleCacheURL()}
              className="h-8 shrink-0 text-xs"
            >
              <Download className="size-3.5" aria-hidden="true" />
              {urlBusy ? "缓存中…" : "缓存到本地"}
            </Button>
          </div>
          {urlCheck && !urlCheck.ok && (
            <p role="alert" data-testid="entity-icon-url-error" className="text-xs text-negative">
              {urlCheck.error}
            </p>
          )}
          <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              隐私提示：直接使用外链会在渲染时向目标站点发起图片请求；点击「缓存到本地」可一次性下载至本地加密证据库离线使用。
            </span>
          </p>
        </div>
      )}

      {/* 本地上传模式 */}
      {value.icon_mode === "attachment" && (
        <div
          data-testid="entity-icon-panel-attachment"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <EntityAvatar
              appearance={value}
              fallbackQuery={previewName}
              fallbackIcon={fallbackIcon}
              size="md"
            />
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">
                {value.icon_value ? "已绑定本地图标" : "尚未上传本地图标"}
              </p>
              <p className="text-[11px] text-muted-foreground">
                支持 PNG / JPG / WebP（≤ 2 MB），自动剥离 EXIF 后存入本地证据库
              </p>
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            disabled={disabled || uploadBusy}
            data-testid="entity-icon-file-input"
            onChange={(e) => void handleFileChange(e.target.files?.[0])}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || uploadBusy}
            onClick={() => fileInputRef.current?.click()}
            className="h-8 text-xs"
          >
            <ImageUp className="size-3.5" aria-hidden="true" />
            {uploadBusy ? "上传中…" : value.icon_value ? "更换图片" : "选择图片"}
          </Button>
        </div>
      )}

      {/* 留空极简模式 */}
      {value.icon_mode === "none" && (
        <div
          data-testid="entity-icon-panel-none"
          className="rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground"
        >
          极简无图标模式：列表与选择器中将隐藏该条目的前置图标，仅显示文字与数值。
        </div>
      )}

      {actionError && (
        <p role="alert" className="text-xs text-negative">
          {actionError}
        </p>
      )}
      {actionNotice && (
        <p role="status" className="text-xs text-positive">
          {actionNotice}
        </p>
      )}
    </div>
  );

  if (!collapsible) {
    return (
      <div className={cn("flex flex-col gap-2", className)} data-testid="entity-icon-picker">
        {body}
      </div>
    );
  }

  return (
    <div
      className={cn("rounded-lg border border-border bg-muted/15", className)}
      data-testid="entity-icon-picker"
    >
      <button
        type="button"
        disabled={disabled}
        aria-expanded={expanded}
        data-testid="entity-icon-picker-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <EntityAvatar
            appearance={value}
            fallbackQuery={previewName}
            fallbackIcon={fallbackIcon}
            size="xs"
          />
          <span>自定义图标</span>
          <span className="truncate font-normal text-muted-foreground">· {modeSummary}</span>
        </span>
        <ChevronDown
          className={cn("size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
          aria-hidden="true"
        />
      </button>
      {expanded && <div className="border-t border-border p-3">{body}</div>}
    </div>
  );
}
