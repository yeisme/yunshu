import { type KeyboardEvent } from "react";
import { Check } from "@/lib/ink-icons";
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
    subtitle: "现代无衬线 · 报表数字清晰干练",
    tag: "推荐",
    license: "SIL OFL 1.1",
    previewChinese: "云枢账本 · 本月结余",
    previewAmount: "¥12,480.50",
    fontFamily:
      '"Inter", "Yunshu Noto Sans SC", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif',
  },
  {
    id: "lxgw-wenkai",
    title: "霞鹜文楷 + Inter",
    subtitle: "温润楷意 · 兼顾手账质感与等宽数字",
    tag: "手账",
    license: "SIL OFL 1.1",
    previewChinese: "云枢账本 · 本月结余",
    previewAmount: "¥12,480.50",
    fontFamily:
      '"Inter", "Yunshu WenKai", "LXGW WenKai", "霞鹜文楷", "Kaiti SC", "STKaiti", "PingFang SC", "Microsoft YaHei", serif',
  },
  {
    id: "source-serif",
    title: "思源宋体 + Inter",
    subtitle: "典雅衬线 · 适合年度复盘与长文阅读",
    tag: "悦读",
    license: "SIL OFL 1.1",
    previewChinese: "云枢账本 · 本月结余",
    previewAmount: "¥12,480.50",
    fontFamily:
      '"Inter", "Yunshu Noto Serif SC", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  {
    id: "system",
    title: "系统原生",
    subtitle: "零额外字库开销 · 遵循系统默认字体",
    tag: "原生",
    license: "OS 原生",
    previewChinese: "云枢账本 · 本月结余",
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
 * 离线商用字体切换卡（Settings -> 外观与字体）：
 * - 顶部淡蓝纸面字体标本预览（.settings-type-sample），直接展示中文与等宽金额 ¥12,480.50
 * - 下方 2 列圆角单选卡，100% 离线内置 SIL OFL 1.1 字库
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
      className={cn("flex min-w-0 flex-col gap-4", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">账本字体</h3>
        <span
          data-testid={`${testId}-license-badge`}
          className="text-xs text-muted-foreground"
        >
          内置字体 · {activePreset.license === "OS 原生" ? "SIL OFL 1.1" : activePreset.license}
        </span>
      </div>

      {/* 真开孔齿孔试印账票：单次题签、中文样字、金额与 0123456789 等宽对照同屏可见 */}
      <div
        data-testid={`${testId}-live-preview`}
        data-active-font={activePreset.id}
        style={{ fontFamily: activePreset.fontFamily }}
        className="settings-type-sample ys-notched-ticket flex-col! items-stretch! gap-2.5! border border-border-hairline px-5! py-3.5!"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <span className="text-base font-medium tracking-tight text-foreground">
            {activePreset.previewChinese}
          </span>
          <span className="num text-2xl leading-none font-semibold tracking-tight text-foreground">
            {activePreset.previewAmount}
          </span>
        </div>
        <div className="ys-ticket-tear flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-2 text-xs text-muted-foreground">
          <span className="num flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-mono">2026-11-30</span>
            <span>·</span>
            <span className="font-mono text-foreground">0123456789</span>
          </span>
          <span>齿孔试印票 · {activePreset.license}</span>
        </div>
      </div>

      {/* 2 列圆角字体单选卡 */}
      <div
        role="radiogroup"
        aria-label="选择界面字体"
        aria-disabled={disabled || undefined}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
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
              style={{ fontFamily: preset.fontFamily }}
              className="settings-choice flex min-h-12 cursor-pointer items-center justify-between gap-3 border px-4 py-3 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="truncate text-foreground">{preset.title}</span>
              {selected && (
                <Check className="size-4 shrink-0 text-foreground" strokeWidth={2} aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
