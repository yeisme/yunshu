import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceProvider } from "@/lib/go";
import type { HostStatus, SyncStatus } from "@/mygo";
import { WorkspaceAccountMenu, formatWorkspaceTriggerSubline } from "./WorkspaceAccountMenu";

function renderMenu(props: Parameters<typeof WorkspaceAccountMenu>[0] = {}): string {
  return renderToStaticMarkup(
    <WorkspaceProvider>
      <WorkspaceAccountMenu {...props} />
    </WorkspaceProvider>,
  );
}

describe("WorkspaceAccountMenu trigger clarity and resting chrome", () => {
  test("formatWorkspaceTriggerSubline uses honest as-of label for local mode and preserves active sync states", () => {
    expect(
      formatWorkspaceTriggerSubline({
        syncing: false,
        conflictsCount: 0,
        paired: false,
        hosting: false,
        syncCompactLabel: "仅本机",
        asOf: "2026-11-30T12:00:00Z",
      }),
    ).toBe("账本截至 11-30");

    expect(
      formatWorkspaceTriggerSubline({
        syncing: false,
        conflictsCount: 0,
        paired: false,
        hosting: false,
        syncCompactLabel: "仅本机",
        asOf: null,
      }),
    ).toBe("本地档案");

    expect(
      formatWorkspaceTriggerSubline({
        syncing: true,
        conflictsCount: 0,
        paired: true,
        hosting: false,
        syncCompactLabel: "同步中…",
        asOf: "2026-11-30T12:00:00Z",
      }),
    ).toBe("同步中…");

    expect(
      formatWorkspaceTriggerSubline({
        syncing: false,
        conflictsCount: 2,
        paired: true,
        hosting: false,
        syncCompactLabel: "2 条冲突",
        asOf: "2026-11-30T12:00:00Z",
      }),
    ).toBe("2 条同步冲突");

    expect(
      formatWorkspaceTriggerSubline({
        syncing: false,
        conflictsCount: 0,
        paired: false,
        hosting: true,
        syncCompactLabel: "宿主机运行中",
        hostDeviceCount: 3,
        asOf: "2026-11-30T12:00:00Z",
      }),
    ).toBe("宿主机 · 3 台设备");
  });

  test("healthy local resting trigger is a flat transparent row without card border, green box, or static gray dot", () => {
    const html = renderMenu();
    expect(html.includes('data-testid="sidebar-runtime-status"')).toBe(true);
    expect(html.includes("本地档案")).toBe(true);
    expect(html.includes("仅本机")).toBe(false);
    expect(html.includes('data-testid="workspace-status-dot"')).toBe(false);
    expect(html.includes("bg-card/85")).toBe(false);
    expect(html.includes("bg-[var(--ledger-selected)]")).toBe(false);
    expect(html.includes("focus-visible:outline-ring")).toBe(true);
    expect(html.includes("focus-visible:outline-none")).toBe(false);
  });

  test("collapsed local trigger omits static gray dot and nested card chrome", () => {
    const html = renderMenu({ collapsed: true });
    expect(html.includes('data-testid="workspace-status-dot"')).toBe(false);
    expect(html.includes("bg-card/85")).toBe(false);
    expect(html.includes("focus-visible:outline-ring")).toBe(true);
  });

  test("conflict, syncing and hosting states retain visible status indicators", () => {
    const conflictSync = {
      mode: "paired",
      status: "error",
      open_conflicts_count: 3,
    } as SyncStatus;
    const conflictHtml = renderMenu({ syncStatus: conflictSync });
    expect(conflictHtml.includes("3 条同步冲突")).toBe(true);
    expect(conflictHtml.includes('data-testid="workspace-status-dot"')).toBe(true);
    expect(conflictHtml.includes("bg-warning")).toBe(true);

    const syncingHtml = renderMenu({ syncing: true });
    expect(syncingHtml.includes("同步中…")).toBe(true);
    expect(syncingHtml.includes('data-testid="workspace-status-dot"')).toBe(true);

    const hostHtml = renderMenu({ hostStatus: { running: true, device_count: 2 } as HostStatus });
    expect(hostHtml.includes("宿主机 · 2 台设备")).toBe(true);
    expect(hostHtml.includes('data-testid="workspace-status-dot"')).toBe(true);
  });

  test("keeps local-only storage detail inside the popover rather than the resting trigger", () => {
    const src = readFileSync(fileURLToPath(new URL("./WorkspaceAccountMenu.tsx", import.meta.url)), "utf8");
    expect(src.includes("仅保存在本机")).toBe(true);
  });
});
