import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProfileRecord, ProfilesState } from "@/mygo";
import { ProfileList, readProfiles } from "./ProfileManagerDialog";

const base: ProfileRecord = { profile_id: "default", name: "默认账本", icon: "", db_path: "private.sqlite", is_default: true, created_at: "", archived_at: "", share_mode: "private", share_role: "owner" };
const state: ProfilesState = {
  active_profile_id: "family",
  profiles: [base, { ...base, profile_id: "family", name: "家庭账本", is_default: false },
    { ...base, profile_id: "work", name: "副业账本", icon: "briefcase", is_default: false },
    { ...base, profile_id: "past", name: "旧账本", archived_at: "2025-01-01", is_default: false }],
};
function render(readOnly: boolean) {
  return renderToStaticMarkup(<ProfileList state={state} readOnly={readOnly} busy={false} onSwitch={() => {}} onArchive={() => {}} onRename={() => {}} />);
}

describe("local ledger profiles", () => {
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

  test("manager and menu use the shared visual contracts", async () => {
    for (const name of ["ProfileManagerDialog", "WorkspaceAccountMenu"]) {
      const src = await (await fetch(new URL(name + ".tsx", import.meta.url))).text();
      expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
      expect(src.includes("animate-" + "spin") || src.includes("Loader" + "2")).toBe(false);
      expect(src.includes("sm:" + "max-w-")).toBe(false);
      if (name === "ProfileManagerDialog") expect(src.includes('<DialogContent size="md"')).toBe(true);
    }
  });
});
