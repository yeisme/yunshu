import { describe, expect, test } from "bun:test";
import {
  GOAL_VISION_GALLERY_MAX,
  GOAL_VISION_MOTTO_MAX,
  GOAL_VISION_PRESETS,
  GoalVisionError,
  addInspirationPhoto,
  clearGoalVision,
  createLocalGoalVisionRepository,
  estimateDataUrlBytes,
  fitWithin,
  getGoalVisionPreset,
  goalVisionKey,
  isAcceptedDataUrl,
  isAcceptedImageType,
  isGoalVisionPresetId,
  loadGoalVision,
  normalizeGoalVision,
  removeInspirationPhoto,
  resolveGoalCover,
  saveGoalVision,
  suggestGoalVisionPreset,
  updateGoalVision,
  type GoalVisionStorage,
} from "./goal-vision-presets";

function memStorage(): GoalVisionStorage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TINY_WEBP = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

describe("goal-vision-presets", () => {
  test("provides 6 offline SVG data URL presets without external fetches", () => {
    expect(GOAL_VISION_PRESETS.length).toBe(6);
    const ids = GOAL_VISION_PRESETS.map((p) => p.id);
    expect(ids).toEqual([
      "kyoto-autumn",
      "hokkaido-snow",
      "iceland-coast",
      "warm-home",
      "open-road",
      "craft-desk",
    ]);

    for (const preset of GOAL_VISION_PRESETS) {
      expect(preset.title.length > 0).toBe(true);
      expect(preset.theme.length > 0).toBe(true);
      expect(preset.alt.length > 0).toBe(true);
      expect(preset.dataUrl.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
      const svg = decodeURIComponent(preset.dataUrl.slice("data:image/svg+xml;charset=utf-8,".length));
      expect(svg.includes("<svg")).toBe(true);
      expect(svg.includes("</svg>")).toBe(true);
      expect(/https?:\/\//i.test(svg.replace('xmlns="http://www.w3.org/2000/svg"', ""))).toBe(false);
      expect(getGoalVisionPreset(preset.id)?.id).toBe(preset.id);
      expect(isGoalVisionPresetId(preset.id)).toBe(true);
    }
    expect(isGoalVisionPresetId("unknown-scene")).toBe(false);
    expect(getGoalVisionPreset("unknown-scene")).toBe(undefined);
  });

  test("suggests appropriate default preset from goal name or category", () => {
    expect(suggestGoalVisionPreset({ name: "春节前出游 · 2 人 7 天", category: "travel" })).toBe("kyoto-autumn");
    expect(suggestGoalVisionPreset({ name: "冬天去北海道看流冰", category: "travel" })).toBe("hokkaido-snow");
    expect(suggestGoalVisionPreset({ name: "冰岛环岛极光", category: "travel" })).toBe("iceland-coast");
    expect(suggestGoalVisionPreset({ name: "首套房首付", category: "housing" })).toBe("warm-home");
    expect(suggestGoalVisionPreset({ name: "换新能源车", category: "vehicle" })).toBe("open-road");
    expect(suggestGoalVisionPreset({ name: "升级工作台显示器", category: "gadget" })).toBe("craft-desk");
    expect(suggestGoalVisionPreset({ category: "car" })).toBe("open-road");
    expect(suggestGoalVisionPreset({ category: "home" })).toBe("warm-home");
    const a = suggestGoalVisionPreset({ goalId: "g_custom_1" });
    const b = suggestGoalVisionPreset({ goalId: "g_custom_1" });
    expect(a).toBe(b);
  });

  test("resolves custom cover first, then chosen preset, then suggested preset", () => {
    const goal = { name: "春节前出游", category: "travel", goalId: "g_travel" };
    const suggested = resolveGoalCover(undefined, goal);
    expect(suggested.isCustom).toBe(false);
    expect(suggested.isSuggested).toBe(true);
    expect(suggested.presetId).toBe("kyoto-autumn");

    const chosen = resolveGoalCover({ coverPresetId: "iceland-coast" }, goal);
    expect(chosen.isCustom).toBe(false);
    expect(chosen.isSuggested).toBe(false);
    expect(chosen.presetId).toBe("iceland-coast");

    const custom = resolveGoalCover(
      { coverPresetId: "iceland-coast", customCoverDataUrl: TINY_PNG },
      goal,
    );
    expect(custom.isCustom).toBe(true);
    expect(custom.isSuggested).toBe(false);
    expect(custom.presetId).toBe(null);
    expect(custom.src).toBe(TINY_PNG);
  });

  test("persists, updates, and isolates goal vision by dataset and goalId", () => {
    const storage = memStorage();
    expect(goalVisionKey("demo", "g1") === goalVisionKey("real", "g1")).toBe(false);

    saveGoalVision(
      "demo",
      "g1",
      {
        coverPresetId: "hokkaido-snow",
        motto: "  冬天去北海道看一次流冰  ",
      },
      storage,
    );

    const loadedDemo = loadGoalVision("demo", "g1", storage);
    expect(loadedDemo.coverPresetId).toBe("hokkaido-snow");
    expect(loadedDemo.motto).toBe("冬天去北海道看一次流冰");
    expect(loadGoalVision("real", "g1", storage)).toEqual({});

    updateGoalVision("demo", "g1", { motto: "换一个宣言" }, storage);
    expect(loadGoalVision("demo", "g1", storage)).toEqual({
      coverPresetId: "hokkaido-snow",
      motto: "换一个宣言",
    });

    clearGoalVision("demo", "g1", storage);
    expect(loadGoalVision("demo", "g1", storage)).toEqual({});
  });

  test("manages inspiration gallery add/remove and enforces limits", () => {
    const storage = memStorage();
    const afterAdd = addInspirationPhoto(
      "demo",
      "g_travel",
      { dataUrl: TINY_PNG, note: "岚山清晨的竹林" },
      { storage, id: "p1", now: () => new Date("2026-12-01T08:00:00Z") },
    );
    expect(afterAdd.gallery?.length).toBe(1);
    expect(afterAdd.gallery![0]).toEqual({
      id: "p1",
      dataUrl: TINY_PNG,
      note: "岚山清晨的竹林",
      addedAt: "2026-12-01T08:00:00.000Z",
    });

    addInspirationPhoto("demo", "g_travel", { dataUrl: TINY_WEBP }, { storage, id: "p2" });
    expect(loadGoalVision("demo", "g_travel", storage).gallery?.length).toBe(2);

    const afterRemove = removeInspirationPhoto("demo", "g_travel", "p1", storage);
    expect(afterRemove.gallery?.map((p) => p.id)).toEqual(["p2"]);

    const badImgErr = captureError(() =>
      addInspirationPhoto("demo", "g_travel", { dataUrl: "https://evil.example/a.png" }, { storage }),
    );
    expect(badImgErr instanceof GoalVisionError).toBe(true);
    expect((badImgErr as GoalVisionError).code).toBe("invalid_image");

    for (let i = 2; i <= GOAL_VISION_GALLERY_MAX; i++) {
      addInspirationPhoto("demo", "g_travel", { dataUrl: TINY_PNG }, { storage, id: `extra_${i}` });
    }
    expect(loadGoalVision("demo", "g_travel", storage).gallery?.length).toBe(GOAL_VISION_GALLERY_MAX);
    const fullErr = captureError(() =>
      addInspirationPhoto("demo", "g_travel", { dataUrl: TINY_PNG }, { storage, id: "overflow" }),
    );
    expect(fullErr instanceof GoalVisionError).toBe(true);
    expect((fullErr as GoalVisionError).code).toBe("gallery_full");
  });

  test("normalizes corrupt payloads and truncates overly long motto", () => {
    const longMotto = "愿".repeat(GOAL_VISION_MOTTO_MAX + 15);
    const normalized = normalizeGoalVision({
      coverPresetId: "not-a-preset",
      customCoverDataUrl: "javascript:alert(1)",
      motto: longMotto,
      gallery: [
        { id: "ok", dataUrl: TINY_PNG, note: "有效" },
        { id: "bad", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
      ],
    });
    expect(normalized.coverPresetId).toBe(undefined);
    expect(normalized.customCoverDataUrl).toBe(undefined);
    expect(Array.from(normalized.motto ?? "").length).toBe(GOAL_VISION_MOTTO_MAX);
    expect(normalized.gallery?.length).toBe(1);
    expect(normalized.gallery![0]!.id).toBe("ok");
  });

  test("wraps QuotaExceededError into GoalVisionError('quota')", () => {
    const fullStorage: GoalVisionStorage = {
      getItem: () => null,
      setItem: () => {
        const err = new Error("quota exceeded");
        err.name = "QuotaExceededError";
        throw err;
      },
      removeItem: () => {},
    };
    const e = captureError(() => saveGoalVision("demo", "g1", { motto: "test" }, fullStorage));
    expect(e instanceof GoalVisionError).toBe(true);
    expect((e as GoalVisionError).code).toBe("quota");
  });

  test("async repository adapter delegates cleanly for future Phase B SQLite backend", async () => {
    const storage = memStorage();
    const repo = createLocalGoalVisionRepository("demo", storage);
    await repo.save("g1", { coverPresetId: "warm-home", motto: "清晨能照进客厅" });
    const added = await repo.addPhoto("g1", { dataUrl: TINY_PNG, note: "飘窗" });
    expect(added.gallery?.length).toBe(1);
    const photoId = added.gallery![0]!.id;
    const loaded = await repo.load("g1");
    expect(loaded.coverPresetId).toBe("warm-home");
    const removed = await repo.removePhoto("g1", photoId);
    expect(removed.gallery).toBe(undefined);
    await repo.clear("g1");
    expect(await repo.load("g1")).toEqual({});
  });

  test("image validation and proportional scaling helpers behave safely", () => {
    expect(isAcceptedImageType("image/png")).toBe(true);
    expect(isAcceptedImageType("IMAGE/WEBP")).toBe(true);
    expect(isAcceptedImageType("image/svg+xml")).toBe(false);
    expect(isAcceptedDataUrl(TINY_PNG)).toBe(true);
    expect(isAcceptedDataUrl("data:text/html;base64,PGgxPg==")).toBe(false);
    expect(estimateDataUrlBytes(TINY_PNG) > 50).toBe(true);

    expect(fitWithin(3200, 2000, 1600)).toEqual({ width: 1600, height: 1000 });
    expect(fitWithin(800, 500, 1600)).toEqual({ width: 800, height: 500 });
    expect(fitWithin(0, 100, 1600)).toEqual({ width: 0, height: 0 });
  });
});
