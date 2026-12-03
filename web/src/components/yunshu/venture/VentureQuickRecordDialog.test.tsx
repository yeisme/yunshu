import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { VentureLinkWriteResult, WriteRequest, WriteResult } from "@/mygo";
import { SEED_SYSTEM_CATEGORIES, type ManagedCategory } from "@/lib/categories";
import { WorkspaceProvider } from "@/lib/go";
import { parseDomainApiError } from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { VentureMonthlyReportPanel } from "@/components/yunshu/VentureMonthlyReportPanel";
import {
  buildVentureRevenueMatrix,
} from "@/components/yunshu/charts/VentureAnalyticsCharts";
import {
  deriveDemoVenturePortfolioAnalytics,
  deriveVenturePnl,
  ventureActions,
  type Venture,
  type VentureLink,
} from "@/lib/ventures";
import {
  computeAllocatedPreviewMinor,
  computeShareAttribution,
  executeVentureQuickRecord,
  EXPENSE_QUICK_PRESETS,
  INCOME_QUICK_PRESETS,
  resolveCompatibleCategoryId,
  VentureQuickRecordForm,
} from "./VentureQuickRecordDialog";

async function readLocalText(relFromThisFile: string): Promise<string> {
  const url = new URL(relFromThisFile, import.meta.url);
  const bunRuntime = (globalThis as { Bun?: { file: (u: URL) => { text: () => Promise<string> } } }).Bun;
  if (bunRuntime) {
    return bunRuntime.file(url).text();
  }
  const res = await fetch(url);
  return res.text();
}

function makeVenture(overrides: Partial<Venture> = {}): Venture {
  return {
    venture_id: overrides.venture_id ?? "vn_test_01",
    name: overrides.name ?? "独立开发工具",
    kind: overrides.kind ?? "product",
    started_on: overrides.started_on ?? "2026-08-01",
    ended_on: overrides.ended_on ?? null,
    status: overrides.status ?? "active",
    revenue_target_minor: overrides.revenue_target_minor ?? 800000,
    notes: overrides.notes ?? null,
    created_at: overrides.created_at ?? "2026-08-01T00:00:00+08:00",
    revision: overrides.revision ?? 3,
    output_unit: overrides.output_unit ?? "个版本",
    monthly_outputs: overrides.monthly_outputs ?? {},
  };
}

function makeEntryWriteResult(entryId = "ent_real_001", status = "pending", revision = 1): WriteResult {
  return {
    entry_id: entryId,
    status,
    revision,
    audit_id: "aud_test_01",
    after_hash: "sha256:abc",
    event_hash: "sha256:def",
    change_id: "chg_test_01",
    change_seq: 1,
    occurred_at: "2026-11-30T12:00:00+08:00",
    idempotent_replay: false,
    entry: {
      entry_id: entryId,
      occurred_at: "2026-11-30T12:00:00+08:00",
      business_date: "2026-11-30",
      amount_minor: 10000,
      currency: "CNY",
      direction: "expense",
      account_id: "acct_manual_cny",
      category_id: "cat_cloud",
      merchant_name: "云服务器 / 算力",
      note: null,
      status,
      pending_reason: null,
      confirmed_at: null,
      excluded_reason: null,
      voided_at: null,
      void_reason: null,
      dedupe_key: "dedupe_1",
      import_batch_id: null,
      lineage_id: "lin_1",
      external_ref: null,
      source_id: "src_manual",
      revision,
      source_refs: ["src_manual"],
      updated_at: "2026-11-30T12:00:00+08:00",
    },
  };
}

describe("VentureQuickRecordDialog expense symmetry, category compatibility, attribution & error handling", () => {
  test("renders defaultDirection=expense with expense presets, compatible categories, and share preview", () => {
    const html = renderToStaticMarkup(
      <WorkspaceProvider>
        <VentureQuickRecordForm
          open={true}
          isReal={false}
          ventures={[makeVenture()]}
          defaultVentureId="vn_test_01"
          defaultDate="2026-11-30"
          defaultDirection="expense"
          onClose={() => undefined}
          onSuccess={() => undefined}
        />
      </WorkspaceProvider>,
    );

    expect(html.includes('data-testid="venture-quick-dir-expense"')).toBe(true);
    expect(html.includes('aria-pressed="true" data-testid="venture-quick-dir-expense"')).toBe(true);
    expect(html.includes("支出商户 / 用途")).toBe(true);
    expect(html.includes("确认记支出")).toBe(true);
    for (const preset of EXPENSE_QUICK_PRESETS) {
      expect(html.includes(`data-testid="venture-quick-preset-${preset.id}"`)).toBe(true);
      expect(html.includes(preset.label)).toBe(true);
    }
    expect(html.includes('data-testid="venture-quick-allocated-preview"')).toBe(true);
    expect(html.includes("全额直归项目（direct · 100%）")).toBe(true);
    expect(html.includes("已过滤 10 个支出分类")).toBe(true);
  });

  test("renders defaultDirection=income cleanly and warns when no active income category exists", () => {
    const html = renderToStaticMarkup(
      <WorkspaceProvider>
        <VentureQuickRecordForm
          open={true}
          isReal={true}
          ventures={[makeVenture()]}
          defaultDirection="income"
          onClose={() => undefined}
          onSuccess={() => undefined}
        />
      </WorkspaceProvider>,
    );

    expect(html.includes('aria-pressed="true" data-testid="venture-quick-dir-income"')).toBe(true);
    expect(html.includes("收入来源 / 客户")).toBe(true);
    expect(html.includes("确认记收入")).toBe(true);
    expect(html.includes("当前无启用中的收入分类，将不指定分类入账")).toBe(true);
    for (const preset of INCOME_QUICK_PRESETS) {
      expect(html.includes(`data-testid="venture-quick-preset-${preset.id}"`)).toBe(true);
    }
  });

  test("resolveCompatibleCategoryId strictly filters by active status and direction compatibility", () => {
    const categories: ManagedCategory[] = [
      ...SEED_SYSTEM_CATEGORIES,
      {
        category_id: "cat_cloud_archived",
        name: "旧云服务",
        kind: "expense",
        is_system: false,
        sort_order: 20,
        status: "archived",
        revision: 1,
        icon_key: "cloud",
      },
      {
        category_id: "cat_usr_side_income",
        name: "副业收入",
        kind: "income",
        is_system: false,
        sort_order: 1,
        status: "active",
        revision: 1,
        icon_key: "business",
      },
    ];

    expect(resolveCompatibleCategoryId("cat_cloud", "expense", categories)).toBe("cat_cloud");
    expect(resolveCompatibleCategoryId("cat_cloud_archived", "expense", categories)).toBe(undefined);
    expect(resolveCompatibleCategoryId("cat_other", "income", categories)).toBe(undefined);
    expect(resolveCompatibleCategoryId("cat_nonexistent", "expense", categories)).toBe(undefined);
    expect(resolveCompatibleCategoryId("cat_usr_side_income", "income", categories)).toBe("cat_usr_side_income");
    expect(resolveCompatibleCategoryId("cat_usr_side_income", "expense", categories)).toBe(undefined);
  });

  test("attribution and minor allocation calculation never emit 'shared' and round integer minors accurately", () => {
    expect(computeShareAttribution(10000)).toBe("direct");
    expect(computeShareAttribution(5000)).toBe("allocated");
    expect(computeShareAttribution(100)).toBe("allocated");
    expect(computeAllocatedPreviewMinor(10000, 5000)).toBe(5000);
    expect(computeAllocatedPreviewMinor(19999, 5000)).toBe(10000);
    expect(computeAllocatedPreviewMinor(2500, 6000)).toBe(1500);
  });

  test("real mode expense with active preset category and 50% share sends compatible category_id and attribution='allocated'", async () => {
    const createReqs: WriteRequest[] = [];
    const confirmCalls: Array<{ ids: string[]; req: WriteRequest }> = [];
    const linkCalls: Array<{ ventureId: string; shareBp: number; attribution: string; role: string }> = [];
    let invalidated = 0;

    const venture = makeVenture();
    const res = await executeVentureQuickRecord(
      {
        isReal: true,
        isPreviewMode: false,
        venture,
        direction: "expense",
        amountMinor: 20000,
        currency: "CNY",
        date: "2026-11-30",
        accountId: "acct_cmb_card",
        categoryId: "cat_cloud",
        activeCategories: SEED_SYSTEM_CATEGORIES,
        source: "腾讯云服务器",
        sharePct: 50,
        note: "50% 归项目",
      },
      {
        createEntry: async (req) => {
          createReqs.push(req);
          return makeEntryWriteResult("ent_exp_50");
        },
        confirmEntries: async (ids, req) => {
          confirmCalls.push({ ids, req });
          return [makeEntryWriteResult("ent_exp_50", "confirmed", 2)];
        },
        resolveRevision: async () => 3,
        linkSubject: async (vId, req) => {
          linkCalls.push({
            ventureId: vId,
            shareBp: req.share_bp ?? -1,
            attribution: req.attribution,
            role: req.role,
          });
          return {
            venture_id: vId,
            link_id: "vln_real_01",
            revision: 4,
            audit_id: "aud_link_01",
            after_hash: "sha256:1",
            event_hash: "sha256:2",
            change_id: "chg_1",
            change_seq: 1,
            occurred_at: "2026-11-30T12:00:00+08:00",
            idempotent_replay: false,
            link: null,
            venture: {
              venture_id: vId,
              name: venture.name,
              kind: venture.kind,
              started_on: venture.started_on,
              ended_on: null,
              status: venture.status,
              revenue_target_minor: venture.revenue_target_minor,
              notes: null,
              created_at: venture.created_at,
              revision: 4,
              updated_at: "2026-11-30T12:00:00+08:00",
            },
          } satisfies VentureLinkWriteResult;
        },
        invalidateCache: () => {
          invalidated += 1;
        },
      },
    );

    expect(createReqs.length).toBe(1);
    expect(createReqs[0]?.direction).toBe("expense");
    expect(createReqs[0]?.category_id).toBe("cat_cloud");
    expect(createReqs[0]?.account_id).toBe("acct_cmb_card");
    expect(confirmCalls.length).toBe(1);
    expect(confirmCalls[0]?.ids).toEqual(["ent_exp_50"]);
    expect(linkCalls).toEqual([
      {
        ventureId: "vn_test_01",
        shareBp: 5000,
        attribution: "allocated",
        role: "cost",
      },
    ]);
    expect(invalidated).toBe(1);
    expect(res.summary.includes("支出 ¥200.00")).toBe(true);
    expect(res.summary.includes("50% 归属，计入 ¥100.00")).toBe(true);
  });

  test("real mode income omits category_id when no compatible active income category exists", async () => {
    const createReqs: WriteRequest[] = [];
    const linkCalls: Array<{ role: string; attribution: string }> = [];

    const venture = makeVenture();
    const res = await executeVentureQuickRecord(
      {
        isReal: true,
        isPreviewMode: false,
        venture,
        direction: "income",
        amountMinor: 50000,
        currency: "CNY",
        date: "2026-11-30",
        categoryId: "cat_other", // expense-only seed — MUST be omitted for income!
        activeCategories: SEED_SYSTEM_CATEGORIES,
        source: "品牌商单",
        sharePct: 100,
      },
      {
        createEntry: async (req) => {
          createReqs.push(req);
          return makeEntryWriteResult("ent_inc_01");
        },
        confirmEntries: async () => [makeEntryWriteResult("ent_inc_01", "confirmed", 2)],
        resolveRevision: async () => 3,
        linkSubject: async (vId, req) => {
          linkCalls.push({ role: req.role, attribution: req.attribution });
          return {
            venture_id: vId,
            link_id: "vln_real_02",
            revision: 4,
            audit_id: "aud_link_02",
            after_hash: "sha256:1",
            event_hash: "sha256:2",
            change_id: "chg_2",
            change_seq: 2,
            occurred_at: "2026-11-30T12:00:00+08:00",
            idempotent_replay: false,
            link: null,
            venture: {
              venture_id: vId,
              name: venture.name,
              kind: venture.kind,
              started_on: venture.started_on,
              ended_on: null,
              status: venture.status,
              revenue_target_minor: venture.revenue_target_minor,
              notes: null,
              created_at: venture.created_at,
              revision: 4,
              updated_at: "2026-11-30T12:00:00+08:00",
            },
          };
        },
        invalidateCache: () => undefined,
      },
    );

    expect(createReqs.length).toBe(1);
    expect(createReqs[0]?.direction).toBe("income");
    expect("category_id" in (createReqs[0] ?? {})).toBe(false);
    expect(createReqs[0]?.category_id).toBe(undefined);
    expect(linkCalls).toEqual([{ role: "revenue", attribution: "direct" }]);
    expect(res.resolvedCategoryId).toBe(undefined);
  });

  test("confirmEntries failure propagates cleanly instead of swallowing error, prevents linking, and renders role=alert", async () => {
    let linkCalled = false;
    let cacheInvalidated = false;
    let caught: unknown = null;

    try {
      await executeVentureQuickRecord(
        {
          isReal: true,
          isPreviewMode: false,
          venture: makeVenture(),
          direction: "expense",
          amountMinor: 8800,
          currency: "CNY",
          date: "2026-11-30",
          categoryId: "cat_software",
          activeCategories: SEED_SYSTEM_CATEGORIES,
          source: "JetBrains 续费",
          sharePct: 100,
        },
        {
          createEntry: async () => makeEntryWriteResult("ent_fail_confirm"),
          confirmEntries: async () => {
            throw new Error("YUNSHU_STORAGE_BUSY: 数据库锁忙，确认失败");
          },
          resolveRevision: async () => 3,
          linkSubject: async () => {
            linkCalled = true;
            throw new Error("should not run");
          },
          invalidateCache: () => {
            cacheInvalidated = true;
          },
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught !== null).toBe(true);
    expect(linkCalled).toBe(false);
    expect(cacheInvalidated).toBe(false);

    const parsed = parseDomainApiError(caught);
    expect(parsed.code).toBe("YUNSHU_STORAGE_BUSY");
    const alertHtml = renderToStaticMarkup(
      <DomainApiErrorAlert error={parsed} testId="venture-quick-api-error" />,
    );
    expect(alertHtml.includes('role="alert"')).toBe(true);
    expect(alertHtml.includes('data-testid="venture-quick-api-error"')).toBe(true);
    expect(alertHtml.includes("YUNSHU_STORAGE_BUSY")).toBe(true);
  });

  test("demo mode records venture expense with allocated attribution and updates venture store", async () => {
    ventureActions.resetDemoData();
    try {
      const before = ventureActions.getVentureById("vn_indie")!;
      const res = await executeVentureQuickRecord({
        isReal: false,
        isPreviewMode: true,
        venture: before,
        direction: "expense",
        amountMinor: 10000,
        currency: "CNY",
        date: "2026-11-30",
        categoryId: "cat_cloud",
        activeCategories: SEED_SYSTEM_CATEGORIES,
        source: "对象存储测试费用",
        sharePct: 50,
        note: "分摊测试",
      });

      expect(res.linkResult.link?.role).toBe("cost");
      expect(res.linkResult.link?.share_bp).toBe(5000);
      expect(res.linkResult.link?.attribution).toBe("allocated");
      expect(res.resolvedCategoryId).toBe("cat_cloud");
    } finally {
      ventureActions.resetDemoData();
    }
  });
});

describe("Venture report & analytics symmetry across revenue, cost, and net", () => {
  test("VentureMonthlyReportPanel renders symmetrical revenue, cost, net summary and metric switcher", () => {
    const v = makeVenture({ venture_id: "vn_sym", name: "对称核算项目" });
    const links: VentureLink[] = [
      {
        link_id: "l_rev",
        venture_id: "vn_sym",
        subject_kind: "entry",
        subject_id: "e_1",
        subject_label: "客户款项",
        category_id: null,
        role: "revenue",
        share_bp: 10000,
        attribution: "direct",
        cost_bucket: null,
        revenue_source: "客户款项",
        amount_minor: 50000,
        business_date: "2026-11-10",
        note: null,
      },
      {
        link_id: "l_cost",
        venture_id: "vn_sym",
        subject_kind: "entry",
        subject_id: "e_2",
        subject_label: "云服务器",
        category_id: "cat_cloud",
        role: "cost",
        share_bp: 5000,
        attribution: "allocated",
        cost_bucket: "one_time",
        revenue_source: null,
        amount_minor: 20000,
        business_date: "2026-11-12",
        note: "50% 归属",
      },
    ];
    const pnl = deriveVenturePnl(v, links, "2026-11");
    const html = renderToStaticMarkup(
      <VentureMonthlyReportPanel
        pnl={pnl}
        isRealMode={false}
        onRecordOutput={() => undefined}
        onAnnounce={() => undefined}
      />,
    );

    expect(html.includes('data-testid="venture-report-metric-switcher"')).toBe(true);
    expect(html.includes('data-testid="venture-report-metric-net"')).toBe(true);
    expect(html.includes('data-testid="venture-report-metric-revenue"')).toBe(true);
    expect(html.includes('data-testid="venture-report-metric-cost"')).toBe(true);
    expect(html.includes("本月收入")).toBe(true);
    expect(html.includes("本月支出")).toBe(true);
    expect(html.includes("本月净盈亏")).toBe(true);
    expect(html.includes("¥500.00")).toBe(true);
    expect(html.includes("¥100.00")).toBe(true);
    expect(html.includes("+¥400.00")).toBe(true);
  });

  test("buildVentureRevenueMatrix supports net, revenue, and cost metrics with exact row/col reconciliation", () => {
    const analytics = deriveDemoVenturePortfolioAnalytics(6, "2026-11");

    for (const metric of ["net", "revenue", "cost"] as const) {
      const matrix = buildVentureRevenueMatrix(analytics, metric);
      expect(matrix.metric).toBe(metric);

      let rowTotalSum = 0;
      for (const row of matrix.rows) {
        const expectedRow = row.cells.reduce(
          (s, c) => s + (metric === "cost" ? c.cost_minor : metric === "net" ? c.net_minor : c.revenue_minor),
          0,
        );
        expect(row.row_total_minor).toBe(expectedRow);
        rowTotalSum += row.row_total_minor;
      }
      const colTotalSum = matrix.month_totals.reduce((s, v) => s + v, 0);
      expect(rowTotalSum).toBe(matrix.grand_total_minor);
      expect(colTotalSum).toBe(matrix.grand_total_minor);
    }
  });

  test("M2 venture files comply with event wiring, visual token, and a11y/layout gate invariants", async () => {
    const ownedFiles = [
      "./VentureQuickRecordDialog.tsx",
      "../VentureDetailSheet.tsx",
      "../VentureMonthlyReportPanel.tsx",
      "../charts/VentureAnalyticsCharts.tsx",
      "../charts/VenturePnlChart.tsx",
      "../../../pages/Ventures.tsx",
    ];

    const hexPattern = new RegExp("#[0-9a-fA-F]{3,8}\\b");
    const tailwindPalettePattern = new RegExp(
      "\\b(?:bg|text|border|ring)-(?:red|green|blue|zinc|slate|gray|neutral|emerald|amber|rose|indigo|violet|purple|sky|cyan|teal|orange|yellow|lime|pink|fuchsia)-[0-9]{2,3}\\b",
    );
    const rgbaPattern = new RegExp("rgba\\(");
    const gradientPattern = new RegExp(
      [
        ["bg", "gradient-"].join("-"),
        ["linear", "gradient"].join("-"),
        ["shadow", "glow"].join("-"),
      ].join("|"),
    );
    const spinPattern = new RegExp("animate" + "-spin|Loader" + "2");
    const rawWidthPattern = new RegExp("sm:" + "max-w-");

    for (const rel of ownedFiles) {
      const src = await readLocalText(rel);
      expect(hexPattern.test(src)).toBe(false);
      expect(tailwindPalettePattern.test(src)).toBe(false);
      expect(rgbaPattern.test(src)).toBe(false);
      expect(gradientPattern.test(src)).toBe(false);
      expect(spinPattern.test(src)).toBe(false);
      expect(rawWidthPattern.test(src)).toBe(false);
    }

    const venturesSrc = await readLocalText("../../../pages/Ventures.tsx");
    expect(venturesSrc.includes('"yunshu:open-venture-quick-record"')).toBe(true);
    expect(venturesSrc.includes('"yunshu:open-create-venture"')).toBe(true);
    expect(venturesSrc.includes("FloatingQuickDock")).toBe(false);
    expect(venturesSrc.includes("记事业收支")).toBe(true);
    expect(venturesSrc.includes("记支出")).toBe(true);
    expect(venturesSrc.includes("记收入")).toBe(true);

    const detailSrc = await readLocalText("../VentureDetailSheet.tsx");
    expect(detailSrc.includes("记支出")).toBe(true);
    expect(detailSrc.includes("记收入")).toBe(true);
    expect(detailSrc.includes("总收入")).toBe(true);
    expect(detailSrc.includes("总支出")).toBe(true);
    expect(detailSrc.includes("净盈亏")).toBe(true);
  });
});
