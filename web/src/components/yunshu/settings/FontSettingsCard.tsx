import { type KeyboardEvent } from "react";
import { Check, ShieldCheck, Type } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type FontPresetId = "source-sans" | "lxgw-wenkai" | "source-serif" | "system";

export interface FontPresetMeta {
  readonly id: FontPresetId;
  readonly title: string;
  readonly subtitle: string;
  readonly tag: string;
  readonly license: string;
  readonly previewChinese: string;
  readonly previewAmount: string;
  readonly fontFamily: string;
}

export const FONT_PRESETS: readonly FontPresetMeta[] = [
  {
    id: "source-sans",
    title: "思源黑体 + Inter",
    subtitle: "现代无衬线 · 报表数字清晰干练，默认推荐",
    tag: "推荐",
    license: "SIL OFL 1.1",
    previewChinese: "云书本地账本 · 净值清晰",
    previewAmount: "¥12,480.50",
    fontFamily:
      '"Inter", "Yunshu Noto Sans SC", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif',
  },
  {
    id: "lxgw-wenkai",
    title: "霞鹜文楷 + Inter",
    subtitle: "温润楷意 · 兼顾手账质感与等宽数字对齐",
    tag: "手账",
    license: "SIL OFL 1.1",
    previewChinese: "云书本地账本 · 岁月记账",
    previewAmount: "¥12,480.50",
    fontFamily:
      '"Inter", "Yunshu WenKai", "LXGW WenKai", "霞鹜文楷", "Kaiti SC", "STKaiti", "PingFang SC", "Microsoft YaHei", serif',
  },
  {
    id: "source-serif",
    title: "思源宋体 + Inter",
    subtitle: "典雅衬线 · 适合年度复盘与长文财务阅读",
    tag: "悦读",
    license: "SIL OFL 1.1",
    previewChinese: "云书本地账本 · 稳健长青",
    previewAmount: "¥12,480.50",
    fontFamily:
      '"Inter", "Yunshu Noto Serif SC", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  {
    id: "system",
    title: "系统原生",
    subtitle: "零额外字库开销 · 遵循 macOS / Windows 系统默认",
    tag: "原生",
    license: "OS 原生",
    previewChinese: "云书本地账本 · 轻盈极速",
    previewAmount: "¥12,480.50",
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif',
  },
] as const;

export function isFontPresetId(raw: unknown): raw is FontPresetId {
  return (
    raw === "source-sans" ||
    raw === "lxgw-wenkai" ||
    raw === "source-serif" ||
    raw === "system"
  );
}

export interface FontSettingsCardProps {
  value: FontPresetId;
  onChange: (next: FontPresetId) => void;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

/**
 * 离线商用字体切换卡（Settings -> 外观）：
 * - 提供 4 套 100% 离线打包的商用安全字体预设（思源黑体 / 霞鹜文楷 / 思源宋体 / 系统原生）
 * - 实时预览中文排版与等宽财务金额（¥12,480.50）
 * - 标注 SIL OFL 1.1 免费商用合规徽章，零外部 CDN 请求
 */
export function FontSettingsCard({
  value,
  onChange,
  disabled = false,
  className,
  "data-testid": testId = "font-settings-card",
}: FontSettingsCardProps) {
  const activePreset = FONT_PRESETS.find((p) => p.id === value) ?? FONT_PRESETS[0]!;

  const handleRadioKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (disabled) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = (idx + 1) % FONT_PRESETS.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = (idx - 1 + FONT_PRESETS.length) % FONT_PRESETS.length;
    }
    if (nextIdx != null) {
      e.preventDefault();
      onChange(FONT_PRESETS[nextIdx]!.id);
    }
  };

  return (
    <section
      aria-label="字体与排版设置"
      data-testid={testId}
      className={cn(
        "flex flex-col gap-3.5 rounded-2xl border border-border bg-card p-4",
        className,
      )}
    >
      {/* 卡片头部 + SIL OFL 1.1 免费商用徽章 */}
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/50 text-foreground">
            <Type className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">界面与账本字体</h3>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
              全量离线内置 WOFF2 字体包，零外链 CDN，默认启用等宽数字（tabular-nums）对齐金额列
            </p>
          </div>
        </div>
        <Badge
          variant="outline"
          data-testid={`${testId}-license-badge`}
          className="inline-flex shrink-0 items-center gap-1 border-positive/35 bg-positive/10 text-[11px] text-positive"
        >
          <ShieldCheck className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          SIL OFL 1.1 商用安全 · 离线内置
        </Badge>
      </div>

      {/* 当前选中字体实时排版标本预览 */}
      <div
        data-testid={`${testId}-live-preview`}
        data-active-font={activePreset.id}
        style={{ fontFamily: activePreset.fontFamily }}
        className="ys-inspector-section flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[11px] text-muted-foreground">
            当前效果预览 · {activePreset.title}
          </span>
          <span className="text-sm font-medium text-foreground">
            {activePreset.previewChinese}
          </span>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          <span className="num text-xl leading-tight font-semibold tracking-tight text-foreground">
            {activePreset.previewAmount}
          </span>
          <span className="num text-[11px] text-muted-foreground">
            月度结余 · 2026-12-07
          </span>
        </div>
      </div>

      {/* 4 宫格 macOS 风格字体单选卡 */}
      <div
        role="radiogroup"
        aria-label="选择界面字体"
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
      >
        {FONT_PRESETS.map((preset, idx) => {
          const selected = preset.id === activePreset.id;
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              data-testid={`font-preset-${preset.id}`}
              data-selected={selected ? "true" : "false"}
              onClick={() => onChange(preset.id)}
              onKeyDown={(e) => handleRadioKeyDown(e, idx)}
              className={cn(
                "group flex cursor-pointer flex-col gap-2 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                selected
                  ? "border-primary bg-primary/[0.06]"
                  : "border-border bg-background hover:border-foreground/30 hover:bg-muted/30",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-[13px] font-semibold text-foreground">
                    {preset.title}
                  </span>
                  <span className="rounded-md border border-border-hairline bg-muted/70 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {preset.tag}
                  </span>
                </div>
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-transparent text-transparent",
                  )}
                >
                  <Check className="size-3" strokeWidth={2.25} />
                </span>
              </div>

              <div
                style={{ fontFamily: preset.fontFamily }}
                className="flex items-baseline justify-between gap-2 rounded-lg border border-border-hairline bg-muted/30 px-2.5 py-2"
              >
                <span className="truncate text-xs text-foreground">云书账本 · 餐饮交通</span>
                <span className="num shrink-0 text-sm font-semibold tracking-tight text-foreground">
                  {preset.previewAmount}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                  {preset.subtitle}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {preset.license}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
