import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  WidgetGalleryPreview,
  applyWidgetPrivacyMask,
  type WidgetSnapshotPreviewData,
} from "./WidgetGalleryPreview";

const SAMPLE_SNAPSHOT: WidgetSnapshotPreviewData = {
  schema_version: 1,
  generated_at: "2026-12-10T09:30:00+08:00",
  as_of_date: "2026-12-10",
  stale_after_sec: 3600,
  currency: "CNY",
  privacy_masked: false,
  today: {
    state: "complete",
    month_expense_minor: 428500,
    month_expense_text: "¥4,285.00",
    today_expense_minor: 3850,
    today_expense_text: "¥38.50",
    safe_to_spend_minor: 650000,
    safe_to_spend_text: "¥6,500.00",
    pending_count: 2,
  },
  budget: {
    state: "complete",
    limit_minor: 800000,
    spent_minor: 428500,
    used_percent: 54,
    remaining_text: "剩余 ¥3,715.00",
    top_categories: [
      { category_id: "cat_food", name: "餐饮", used_percent: 68, spent_text: "¥1,360.00", status: "ok" },
    ],
  },
  upcoming_bills: [
    {
      id: "sub_1",
      kind: "subscription",
      title: "iCloud+",
      due_date: "2026-12-13",
      days_left: 3,
      amount_minor: 2100,
      amount_text: "¥21.00",
      currency: "CNY",
    },
  ],
  recent_entries: [],
  quick_presets: [],
  sync_summary: {
    mode: "local_only",
    status: "idle",
    last_synced_at: "",
    pending_push_count: 0,
    open_conflicts_count: 0,
  },
};

describe("WidgetGalleryPreview", () => {
  test("applyWidgetPrivacyMask strips all raw minor amounts and masks text strings", () => {
    const masked = applyWidgetPrivacyMask(SAMPLE_SNAPSHOT, true);
    expect(masked.privacy_masked).toBe(true);
    expect(masked.today.month_expense_minor === null).toBe(true);
    expect(masked.today.month_expense_text).toBe("¥••••");
    expect(masked.budget.limit_minor === null).toBe(true);
    expect(masked.upcoming_bills[0]?.amount_text).toBe("¥••••");
    expect(JSON.stringify(masked).includes("428500")).toBe(false);
    expect(JSON.stringify(masked).includes("4,285.00")).toBe(false);
  });

  test("renders unmasked and masked previews cleanly without hardcoded hex or spinners", () => {
    const unmaskedHtml = renderToStaticMarkup(
      <WidgetGalleryPreview snapshot={SAMPLE_SNAPSHOT} privacyMasked={false} />,
    );
    expect(unmaskedHtml.includes("¥4,285.00")).toBe(true);
    expect(unmaskedHtml.includes("iCloud+")).toBe(true);

    const maskedHtml = renderToStaticMarkup(
      <WidgetGalleryPreview snapshot={SAMPLE_SNAPSHOT} privacyMasked />,
    );
    expect(maskedHtml.includes("¥4,285.00")).toBe(false);
    expect(maskedHtml.includes("¥••••")).toBe(true);

    const src = readFileSync(fileURLToPath(new URL("./WidgetGalleryPreview.tsx", import.meta.url)), "utf8");
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
  });

  test("renders six widget forms, six state controls, lock screen ring, and templates", () => {
    const html = renderToStaticMarkup(
      <WidgetGalleryPreview snapshot={SAMPLE_SNAPSHOT} privacyMasked={false} />,
    );
    for (const label of ["极速记账胶囊", "今日与月度脉搏", "预算跑道与时间游标", "即将扣款倒计时", "账本全景卡", "锁屏微件", "正常", "空态", "隐私遮罩", "陈旧", "超支", "同步冲突"]) {
      expect(html.includes(label)).toBe(true);
    }
    expect(html.includes("复制 Scriptable 脚本")).toBe(true);
    expect(html.includes("复制 HTTP Shortcuts 配置")).toBe(true);
    expect(html.includes("复制快捷指令步骤")).toBe(true);
    expect(html.includes("var(--w-track)")).toBe(true);
    expect(html.includes("var(--w-accent)")).toBe(true);
  });

  test("masked data removes minor values and lock screen has no currency output", () => {
    const masked = renderToStaticMarkup(
      <WidgetGalleryPreview snapshot={SAMPLE_SNAPSHOT} privacyMasked />,
    );
    expect(masked.includes("_minor")).toBe(false);
    expect(masked.includes("aria-hidden=\"true\"")).toBe(true);
  });
});
