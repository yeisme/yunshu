import { useEffect, useState } from "react";
import { Check, Monitor, RotateCcw, AlertTriangle } from "@/lib/ink-icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  bindingFromKeyboardEvent,
  findBindingConflict,
  formatKeyBinding,
  formatKeyTokens,
  KEYMAP_ACTIONS,
  KEYMAP_PRESET_META,
  useKeymapConfig,
  type KeymapActionId,
  type KeymapPlatform,
} from "@/lib/keymap";
import { useWorkspaceLayoutPrefs } from "@/lib/workspace-layout";

const PLATFORM_LABEL: Record<KeymapPlatform, string> = {
  macos: "macOS（⌘ / ⌥ / ⇧）",
  windows: "Windows（Ctrl / Alt / Shift）",
  linux: "Linux（Ctrl / Alt / Shift）",
};

const EDITABLE_ACTION_IDS: readonly KeymapActionId[] = [
  "open-search",
  "toggle-sidebar",
  "quick-entry",
  "paste-quick-entry",
  "import-csv",
  "toggle-privacy",
  "open-account-switcher",
  "cycle-theme",
  "open-shortcuts",
];

export interface KeymapSectionProps {
  onAnnounce?: (msg: string) => void;
}

export function KeymapSection({ onAnnounce }: KeymapSectionProps) {
  const {
    platform,
    config,
    bindings,
    setPreset,
    setActionBinding,
    clearActionOverride,
    resetAll,
  } = useKeymapConfig();
  const [layoutPrefs, updateLayoutPrefs] = useWorkspaceLayoutPrefs();

  const [recordingId, setRecordingId] = useState<KeymapActionId | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [savedActionId, setSavedActionId] = useState<KeymapActionId | null>(null);

  useEffect(() => {
    if (!recordingId) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const captured = bindingFromKeyboardEvent(e, platform);
      if (captured === "cancel") {
        setRecordingId(null);
        setConflictMsg(null);
        onAnnounce?.("已取消快捷键录制");
        return;
      }
      if (!captured) {
        setConflictMsg("请按下包含修饰键（⌘ / Ctrl / Alt）的组合键，或按 Esc 取消");
        return;
      }
      const conflict = findBindingConflict(bindings, recordingId, captured);
      if (conflict) {
        setConflictMsg(
          `按键 ${formatKeyBinding(captured, platform)} 已被「${conflict.label}」占用，请换一个组合键`,
        );
        return;
      }
      setActionBinding(recordingId, captured);
      setRecordingId(null);
      setConflictMsg(null);
      setSavedActionId(recordingId);
      const spec = KEYMAP_ACTIONS.find((a) => a.id === recordingId);
      onAnnounce?.(`已将「${spec?.label ?? recordingId}」快捷键更新为 ${formatKeyBinding(captured, platform)}`);
      window.setTimeout(() => setSavedActionId((cur) => (cur === recordingId ? null : cur)), 1800);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingId, platform, bindings, setActionBinding, onAnnounce]);

  const overrideCount = Object.keys(config.overrides).length;
  const editableActions = KEYMAP_ACTIONS.filter((a) => EDITABLE_ACTION_IDS.includes(a.id));

  return (
    <section
      id="settings-keymap"
      data-testid="settings-keymap-section"
      className="settings-section flex flex-col gap-5"
      aria-labelledby="settings-keymap-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 id="settings-keymap-heading" className="text-base font-semibold">工作区布局</h3>
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="settings-keymap-platform" className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <Monitor className="size-3.5" aria-hidden />
            {PLATFORM_LABEL[platform]}
          </span>
          {overrideCount > 0 && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="settings-keymap-reset-all"
              onClick={() => {
                resetAll();
                setRecordingId(null);
                setConflictMsg(null);
                onAnnounce?.("已恢复全部默认快捷键配置");
              }}
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              恢复默认（{overrideCount}）
            </Button>
          )}
        </div>
      </div>

      {/* 1. 宽屏画布与悬浮检视器偏好 */}
      <div className="divide-y divide-border-hairline">
        <div className="settings-control-row">
          <span className="text-sm font-medium">页面宽度</span>
          <div
            role="radiogroup"
            aria-label="宽屏画布宽度模式"
            data-testid="settings-wide-canvas-mode"
            className="ys-spatial-segment grid grid-cols-2"
          >
            {(
              [
                { value: "balanced", label: "最大 1880px" },
                { value: "full", label: "铺满窗口" },
              ] as const
            ).map((opt) => {
              const active = layoutPrefs.wideCanvasMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-active={active ? "true" : "false"}
                  data-testid={`settings-wide-canvas-${opt.value}`}
                  onClick={() => {
                    updateLayoutPrefs({ wideCanvasMode: opt.value });
                    onAnnounce?.(`已切换画布宽度为「${opt.label}」`);
                  }}
                  className="ys-spatial-segment-btn cursor-pointer text-xs"
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <label
          htmlFor="settings-inspector-side-by-side"
          className="settings-control-row"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">在右侧查看详情</span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">
              窗口足够宽时，列表和详情可并排操作。
            </span>
          </span>
          <Switch
            id="settings-inspector-side-by-side"
            data-testid="settings-inspector-side-by-side-switch"
            checked={layoutPrefs.inspectorSideBySide}
            onCheckedChange={(checked) => {
              updateLayoutPrefs({ inspectorSideBySide: checked });
              onAnnounce?.(checked ? "已开启在右侧查看详情" : "已关闭宽屏并排检视，恢复遮罩浮层模式");
            }}
          />
        </label>

        <label
          htmlFor="settings-sidebar-collapsed"
          className="settings-control-row"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">侧栏只显示图标</span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">
              使用 {formatKeyBinding(bindings["toggle-sidebar"], platform)} 切换
            </span>
          </span>
          <Switch
            id="settings-sidebar-collapsed"
            data-testid="settings-sidebar-collapsed-switch"
            checked={layoutPrefs.sidebarCollapsed}
            onCheckedChange={(checked) => {
              updateLayoutPrefs({ sidebarCollapsed: checked });
              onAnnounce?.(checked ? "已收起侧栏" : "已展开侧栏");
            }}
          />
        </label>
      </div>

      {/* 2. Keymap 方案预设选择 */}
      <div className="flex flex-col gap-2">
        <h3 className="mb-2 text-base font-semibold">快捷键方案</h3>
        <div
          role="radiogroup"
          aria-label="快捷键方案"
          data-testid="settings-keymap-presets"
          className="grid gap-2.5 sm:grid-cols-3"
        >
          {KEYMAP_PRESET_META.map((preset) => {
            const active = config.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`settings-keymap-preset-${preset.id}`}
                onClick={() => {
                  setPreset(preset.id);
                  onAnnounce?.(`已切换到「${preset.label}」快捷键方案`);
                }}
                className="settings-choice flex flex-col items-start gap-1 rounded-xl border px-3.5 py-3 text-left"
              >
                <span className="flex w-full items-center justify-between gap-2 text-xs font-semibold text-foreground">
                  <span>{preset.label}</span>
                  {active && <Check className="size-3.5" aria-hidden="true" />}
                </span>
                <span className="text-2xs leading-4 text-muted-foreground">{preset.description}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. 冲突提示条 */}
      {conflictMsg && (
        <div
          role="alert"
          data-testid="settings-keymap-conflict"
          className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning-bg px-3.5 py-2.5 text-xs text-warning"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{conflictMsg}</span>
        </div>
      )}

      {/* 4. 可视化键位录制列表 */}
      <ul
        data-testid="settings-keymap-list"
        className="divide-y divide-border"
      >
        {editableActions.map((action) => {
          const binding = bindings[action.id];
          const tokens = formatKeyTokens(binding, platform);
          const isRecording = recordingId === action.id;
          const isCustom = Boolean(config.overrides[action.id]);
          const isSaved = savedActionId === action.id;

          return (
            <li
              key={action.id}
              data-testid={`keymap-row-${action.id}`}
              className="flex flex-wrap items-center justify-between gap-3 py-3.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{action.label}</span>
                  {isCustom && (
                    <Badge variant="outline" className="h-5 px-1.5 text-2xs font-normal text-muted-foreground">
                      已自定义
                    </Badge>
                  )}
                  {isSaved && (
                    <span className="text-2xs font-medium text-positive">已保存</span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">{action.description}</p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {isRecording ? (
                  <span
                    data-testid={`keymap-recording-${action.id}`}
                    className="inline-flex h-8 items-center rounded-lg border border-border bg-muted px-3 text-xs font-medium text-foreground"
                  >
                    按下组合键，Esc 取消
                  </span>
                ) : (
                  <div className="flex items-center gap-1" data-testid={`keymap-keys-${action.id}`}>
                    {tokens.map((tok, i) => (
                      <kbd
                        key={`${action.id}-${tok}-${i}`}
                        className="ys-kbd num inline-flex min-h-6 min-w-6 items-center justify-center rounded px-1.5 font-mono text-2xs font-medium"
                      >
                        {tok}
                      </kbd>
                    ))}
                  </div>
                )}

                <Button
                  type="button"
                  size="xs"
                  variant={isRecording ? "secondary" : "outline"}
                  data-testid={`keymap-record-btn-${action.id}`}
                  onClick={() => {
                    setConflictMsg(null);
                    setRecordingId((cur) => (cur === action.id ? null : action.id));
                  }}
                >
                  {isRecording ? "取消" : "录制"}
                </Button>

                {isCustom && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-testid={`keymap-reset-btn-${action.id}`}
                    aria-label={`恢复「${action.label}」默认快捷键`}
                    onClick={() => {
                      clearActionOverride(action.id);
                      setConflictMsg(null);
                      onAnnounce?.(`已恢复「${action.label}」默认快捷键`);
                    }}
                  >
                    还原
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
