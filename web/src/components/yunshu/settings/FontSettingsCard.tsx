import { ChevronDown } from "@/lib/ink-icons";
import { cn } from "@/lib/utils";
import { AppearanceChoice, appearanceGrid, moveRadio } from "./AppearanceChoice";

export type FontPresetId = "source-sans" | "lxgw-wenkai" | "source-serif" | "system";

export interface FontPresetMeta {
  readonly id: FontPresetId;
  readonly title: string;
  readonly license: string;
  readonly fontFamily: string;
}

export const FONT_PRESETS: readonly FontPresetMeta[] = [
  {
    id: "source-sans",
    title: "思源黑体 + Inter",
    license: "SIL OFL 1.1",
    fontFamily:
      '"Inter", "Yunshu Noto Sans SC", "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif',
  },
  {
    id: "lxgw-wenkai",
    title: "霞鹜文楷 + Inter",
    license: "SIL OFL 1.1",
    fontFamily:
      '"Inter", "Yunshu WenKai", "LXGW WenKai", "霞鹜文楷", "Kaiti SC", "STKaiti", "PingFang SC", "Microsoft YaHei", serif',
  },
  {
    id: "source-serif",
    title: "思源宋体 + Inter",
    license: "SIL OFL 1.1",
    fontFamily:
      '"Inter", "Yunshu Noto Serif SC", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  {
    id: "system",
    title: "系统原生",
    license: "OS 原生",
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

/** 同一份账本样张，便于直接比较字形和数字。 */
export function FontSettingsCard({
  value,
  onChange,
  disabled = false,
  className,
  "data-testid": testId = "font-settings-card",
}: FontSettingsCardProps) {
  const activePreset = FONT_PRESETS.find((p) => p.id === value) ?? FONT_PRESETS[0]!;

  return (
    <section aria-label="字体与排版设置" data-testid={testId} className={cn("min-w-0", className)}>
      <div className="settings-preference">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground">账本字体</h3>
          <details data-testid={`${testId}-info`} className="text-xs text-muted-foreground">
            <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              字体信息
              <ChevronDown className="size-3.5" aria-hidden="true" />
            </summary>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pb-1">
              <dt>当前字体</dt><dd>{activePreset.title}</dd>
              <dt>{activePreset.id === "system" ? "来源" : "许可"}</dt>
              <dd data-testid={`${testId}-license`}>{activePreset.license}</dd>
            </dl>
          </details>
        </div>
        <div className="@container flex min-w-0 flex-col gap-3">
          <p
            data-testid={`${testId}-live-preview`}
            data-active-font={activePreset.id}
            style={{ fontFamily: activePreset.fontFamily }}
            className="flex items-baseline gap-4 text-sm text-muted-foreground"
          >
            <span>示例 · 云枢账本</span>
            <span className="tabular-nums">0123456789</span>
          </p>
          <div
            role="radiogroup"
            aria-label="选择界面字体"
            aria-disabled={disabled || undefined}
            className={cn(appearanceGrid, "@min-[340px]:grid-cols-2")}
          >
            {FONT_PRESETS.map((preset, idx) => (
              <AppearanceChoice
                key={preset.id}
                testId={`font-preset-${preset.id}`}
                label={preset.title}
                fontFamily={preset.fontFamily}
                selected={activePreset.id === preset.id}
                disabled={disabled}
                onSelect={() => onChange(preset.id)}
                onKeyDown={(event) => moveRadio(event, FONT_PRESETS, idx, (next) => onChange(next.id))}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
