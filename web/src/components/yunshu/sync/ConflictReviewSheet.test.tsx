import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConflictRecord, Status } from "@/mygo";
import fixture from "@/lib/sync-conflicts-preview.json";
import { buildConflictView, type DeviceDirectory } from "./conflict-model";
import { ConflictCard, FieldCompareTable } from "./ConflictReviewSheet";

const records = fixture["Sync.Conflicts"] as unknown as ConflictRecord[];
const status = fixture["Sync.Status"] as unknown as Status;
const dir: DeviceDirectory = { selfId: status.device_id, selfName: status.device_name };

function makeSampleRecord(statusOverride?: string): ConflictRecord {
  const base = structuredClone(records.find((r) => r.conflict_id === "conf_req_4954753fccf3")!);
  if (statusOverride) {
    base.status = statusOverride;
    if (statusOverride === "overridden") {
      base.resolved_revision = base.resolved_revision + 1;
      const amt = base.conflicting_fields.find((f) => f.field === "amount_minor");
      if (amt) amt.winner = "remote";
    }
  }
  return base;
}

describe("ConflictReviewSheet field override & status rendering", () => {
  test("preserves 3-cell row contract and embeds 选用本地 / 选用远端 buttons inside local/remote cells", () => {
    const view = buildConflictView(makeSampleRecord("recorded"), dir);
    const html = renderToStaticMarkup(
      <FieldCompareTable view={view} overridingKey={null} onOverride={() => undefined} />,
    );

    // Every field row must have exactly 3 role="cell" elements (base, local, remote)
    const rowMatch = html.match(/data-testid="conflict-field-amount_minor"[\s\S]*?(?=data-testid="conflict-field-note"|$)/);
    expect(Boolean(rowMatch)).toBe(true);
    const amountRowHtml = rowMatch![0];
    const cellCount = (amountRowHtml.match(/role="cell"/g) ?? []).length;
    expect(cellCount).toBe(3);

    expect(amountRowHtml.includes('data-side="base"')).toBe(true);
    expect(amountRowHtml.includes('data-side="local"')).toBe(true);
    expect(amountRowHtml.includes('data-side="remote"')).toBe(true);
    expect(amountRowHtml.includes('data-testid="conflict-override-amount_minor-local"')).toBe(true);
    expect(amountRowHtml.includes('data-testid="conflict-override-amount_minor-remote"')).toBe(true);
    expect(amountRowHtml.includes("选用本地")).toBe(true);
    expect(amountRowHtml.includes("选用远端")).toBe(true);

    // Ensure 选用本地 is inside local cell and 选用远端 is inside remote cell (not base)
    const baseSlice = amountRowHtml.slice(
      amountRowHtml.indexOf('data-side="base"'),
      amountRowHtml.indexOf('data-side="remote"'),
    );
    expect(baseSlice.includes("选用本地")).toBe(false);
    expect(baseSlice.includes("选用远端")).toBe(false);
  });

  test("renders status === 'overridden' badge and note cleanly alongside recorded/accepted states", () => {
    const recordedView = buildConflictView(makeSampleRecord("recorded"), dir);
    const recordedHtml = renderToStaticMarkup(
      <ConflictCard
        view={recordedView}
        acceptedAt={null}
        expanded={true}
        timeZone="Asia/Shanghai"
        onToggle={() => undefined}
        onToggleAccept={() => undefined}
        onOverrideField={async () => undefined}
      />,
    );
    expect(recordedHtml.includes('data-state="unread"')).toBe(true);
    expect(recordedHtml.includes('data-testid="conflict-accept-toggle"')).toBe(true);
    expect(recordedHtml.includes("接受现状")).toBe(true);

    const acceptedView = buildConflictView(makeSampleRecord("accepted"), dir);
    const acceptedHtml = renderToStaticMarkup(
      <ConflictCard
        view={acceptedView}
        acceptedAt="2026-12-04T08:00:00Z"
        expanded={true}
        timeZone="Asia/Shanghai"
        onToggle={() => undefined}
        onToggleAccept={() => undefined}
        onOverrideField={async () => undefined}
      />,
    );
    expect(acceptedHtml.includes('data-state="accepted"')).toBe(true);
    expect(acceptedHtml.includes("标为未读")).toBe(true);

    const overriddenRec = makeSampleRecord("overridden");
    const overriddenView = buildConflictView(overriddenRec, dir);
    const overriddenHtml = renderToStaticMarkup(
      <ConflictCard
        view={overriddenView}
        acceptedAt={null}
        expanded={true}
        timeZone="Asia/Shanghai"
        onToggle={() => undefined}
        onToggleAccept={() => undefined}
        onOverrideField={async () => undefined}
      />,
    );
    expect(overriddenHtml.includes('data-state="overridden"')).toBe(true);
    expect(overriddenHtml.includes('data-testid="conflict-status-overridden"')).toBe(true);
    expect(overriddenHtml.includes("已覆盖")).toBe(true);
    expect(overriddenHtml.includes('data-testid="conflict-overridden-note"')).toBe(true);
    expect(overriddenHtml.includes(`修订 r${overriddenRec.resolved_revision}`)).toBe(true);
    expect(overriddenHtml.includes('data-testid="conflict-accept-toggle"')).toBe(false);
  });

  test("ConflictReviewSheet.tsx and conflict-context.tsx obey static visual/a11y hygiene rules", async () => {
    const bunGlobal = (
      globalThis as unknown as {
        Bun?: { file: (path: URL) => { text: () => Promise<string> } };
      }
    ).Bun;
    expect(Boolean(bunGlobal)).toBe(true);

    const hexPattern = /#[0-9a-fA-F]{3,8}\b/;
    const palettePattern =
      /\b(?:bg|text|border)-(?:zinc|gray|slate|neutral|stone|amber|red|blue|green|emerald|yellow)-\d{2,3}\b/;
    const rgbaPattern = /\brgba?\(/;
    const spinPattern = new RegExp("animate-" + "spin|Loader" + "2");
    const rawWidthPattern = new RegExp("sm:" + "max-w-");

    for (const rel of ["./ConflictReviewSheet.tsx", "./conflict-context.tsx"]) {
      const src = await bunGlobal!.file(new URL(rel, import.meta.url)).text();
      expect(hexPattern.test(src)).toBe(false);
      expect(palettePattern.test(src)).toBe(false);
      expect(rgbaPattern.test(src)).toBe(false);
      expect(spinPattern.test(src)).toBe(false);
      expect(rawWidthPattern.test(src)).toBe(false);
    }
  });
});
