import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProfileRecord, ProfilesState } from "@/mygo";
import { ProfileList, readProfiles } from "./ProfileManagerDialog";
import { rolePermissionHint } from "./settings/ProfilesSection";

const base: ProfileRecord = { profile_id: "default", name: "默认账本", icon: "", db_path: "private.sqlite", is_default: true, created_at: "", archived_at: "", share_mode: "private", share_role: "owner" };
const state: ProfilesState = {
  active_profile_id: "family",
  profiles: [base, { ...base, profile_id: "family", name: "家庭账本", is_default: false },
    { ...base, profile_id: "work", name: "副业账本", icon: "briefcase", is_default: false },
    { ...base, profile_id: "past", name: "旧账本", archived_at: "2025-01-01", is_default: false }],
};
function render(readOnly: boolean) {
  return renderToStaticMarkup(<ProfileList state={state} readOnly={readOnly} busy={false} onSwitch={() => {}} onArchive={() => {}} onRename={() => {}} onShare={() => {}} />);
}

describe("local ledger profiles", () => {
  test("renders sharing role labels for private, editor and viewer ledgers", () => {
    const shared = { ...state, profiles: [
      base,
      { ...base, profile_id: "owner", name: "所有者", is_default: false, share_mode: "shared_owner", share_role: "owner" },
      { ...base, profile_id: "family", name: "家庭", is_default: false, share_mode: "shared_member", share_role: "editor" },
      { ...base, profile_id: "viewer", name: "只读", is_default: false, share_mode: "shared_member", share_role: "viewer" },
    ] };
    const html = renderToStaticMarkup(<ProfileList state={shared} readOnly busy={false} onSwitch={() => {}} onArchive={() => {}} onRename={() => {}} onShare={() => {}} />);
    for (const label of ["个人私密", "共享·所有者", "共享·读写", "共享·仅查看"]) expect(html.includes(label)).toBe(true);
    expect(html.includes("<select")).toBe(false);
    const rows = render(false).split("</li>");
    expect(rows[1]?.includes("共享成员·仅查看")).toBe(true);
    expect(rows[3]?.includes("<select")).toBe(false);
  });
  test("all records render and only an inactive non-default ledger can be archived", () => {
    const rows = render(false).split("</li>");
    expect(rows[0]?.includes("默认账本")).toBe(true);
    expect(rows[0]?.includes(">归档</button>")).toBe(false);
    expect(rows[1]?.includes("使用中")).toBe(true);
    expect(rows[1]?.includes(">切换</button>")).toBe(false);
    expect(rows[1]?.includes(">归档</button>")).toBe(false);
    expect(rows[2]?.includes(">切换</button>")).toBe(true);
    expect(rows[2]?.includes(">归档</button>")).toBe(true);
    expect(rows[3]?.includes("已归档")).toBe(true);
    expect(rows[3]?.includes("<button")).toBe(false);
    expect(render(true).includes("副业账本")).toBe(true);
    expect(render(true).includes("<button")).toBe(false);
    expect(render(false).includes(base.db_path)).toBe(false);
  });

  test("reads recorded profiles and distinguishes missing preview snapshots from real failures", async () => {
    const root = globalThis as Record<string, unknown>;
    const previous = root.mygo;
    const missing = async () => { throw new Error("preview: Profiles.ListProfiles was not recorded"); };
    try {
      root.mygo = { preview: true, callWith: async (method: string) => { expect(method).toBe("Profiles.ListProfiles"); return state; } };
      expect(await readProfiles()).toEqual(state);
      root.mygo = { preview: true, callWith: missing };
      expect(await readProfiles()).toBe(null);
      root.mygo = { preview: true, callWith: async () => ({}) };
      expect(await readProfiles()).toBe(null);
      root.mygo = { preview: false, callWith: missing };
      expect(await readProfiles().then(() => false, () => true)).toBe(true);
    } finally {
      if (previous === undefined) delete root.mygo;
      else root.mygo = previous;
    }
  });

  test("manager, menu and settings profiles section obey visual and v2 sync contracts", async () => {
    const bareToken = ["outline", "none"].join("-");
    for (const rel of ["./ProfileManagerDialog.tsx", "./WorkspaceAccountMenu.tsx", "./settings/ProfilesSection.tsx"]) {
      const src = await (await fetch(new URL(rel, import.meta.url))).text();
      expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
      expect(src.includes("animate-" + "spin") || src.includes("Loader" + "2")).toBe(false);
      expect(src.includes("sm:" + "max-w-")).toBe(false);
      const bareLines = src
        .split(/\r?\n/)
        .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
      expect(bareLines).toEqual([]);
      if (rel === "./ProfileManagerDialog.tsx") {
        expect(src.includes('<DialogContent size="md"')).toBe(true);
      }
      if (rel === "./WorkspaceAccountMenu.tsx") {
        // Must bind to v2 sync state instead of legacy v1 useAuth or broken general-tab jump
        expect(src.includes("useAuth")).toBe(false);
        expect(src.includes('onNavigateSettings?.("sync")')).toBe(true);
        expect(src.includes('onNavigateSettings?.("profiles")')).toBe(true);
        expect(src.includes("settings-panel-general")).toBe(false);
        // Trigger must use flexible min-h instead of cramped fixed h-10 flex-col
        expect(src.includes("flex h-10 w-full flex-col")).toBe(false);
      }
    }

    expect(rolePermissionHint({ share_mode: "private", share_role: "owner" }).includes("仅自己")).toBe(true);
    expect(rolePermissionHint({ share_mode: "shared_member", share_role: "viewer" }).includes("只读")).toBe(true);
    expect(rolePermissionHint({ share_mode: "unknown", share_role: "unknown" }).includes("仅自己")).toBe(true);
  });
});
