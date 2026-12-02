import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Importer, type CSVDetectionResult } from "@/mygo";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import {
  detectCsvTemplateLocal,
  MAX_XLSX_BYTES,
  previewCSVLocally,
  validateMappingSelection,
} from "@/lib/import-preview";
import {
  findDroppedImportFile,
  readDroppedImportPayload,
} from "@/components/yunshu/GlobalDropImportOverlay";
import { ImportStepFile } from "./ImportStepFile";
import { resolveSpreadsheetImportInput } from "./ImportWizardDialog";

async function withMockMygo<T>(
  handler: (method: string, args: unknown[]) => Promise<unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const prevMygo = g.mygo;
  g.mygo = {
    preview: false,
    callWith: handler,
    call: (method: string, ...args: unknown[]) => handler(method, args),
    on: () => () => {},
    once: () => () => {},
  };
  try {
    return await fn();
  } finally {
    if (prevMygo === undefined) delete g.mygo;
    else g.mygo = prevMygo;
  }
}

describe("ImportWizard v06 (.xlsx & Apple Card / Wise / Stripe multi-currency)", () => {
  test("GlobalDropImportOverlay accepts .xlsx files and stashes spreadsheetBase64", async () => {
    const xlsxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const xlsxFile = new File([xlsxBytes], "微信支付账单(202611).xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const picked = findDroppedImportFile([
      new File(["hello"], "notes.txt", { type: "text/plain" }),
      xlsxFile,
    ]);
    expect(picked).toBe(xlsxFile);

    const payload = await readDroppedImportPayload(xlsxFile);
    expect(payload.fileName).toBe("微信支付账单(202611).xlsx");
    expect(payload.fileSize).toBe(xlsxBytes.byteLength);
    expect(payload.content).toBe("");
    expect(typeof payload.spreadsheetBase64).toBe("string");
    expect((payload.spreadsheetBase64 ?? "").length > 0).toBe(true);
  });

  test("resolves .xlsx via Importer.detectBase64Spreadsheet into cleaned CSV & suggested mapping", async () => {
    const wechatCleanedCsv = [
      "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注",
      "2026-11-28 12:30:00,商户消费,瑞幸咖啡,拿铁,支出,¥18.50,零钱,支付成功,wx_1001,m_1001,工作日咖啡",
      "2026-11-29 19:00:00,商户消费,盒马鲜生,生鲜采购,支出,¥96.00,招商银行储蓄卡,支付成功,wx_1002,m_1002,/",
    ].join("\n");

    const mockDetection: CSVDetectionResult = {
      template: "wechat",
      label: "微信支付账单",
      confidence: 0.98,
      header_row_index: 16,
      skipped_lines: 16,
      suggested_mapping: {
        date: "交易时间",
        amount: "金额(元)",
        merchant: "交易对方",
        direction: "收/支",
        account: "支付方式",
        note: "商品",
        external_ref: "交易单号",
        currency: "",
        status: "",
      },
      cleaned_csv: wechatCleanedCsv,
    };

    const calls: Array<{ method: string; args: unknown[] }> = [];
    await withMockMygo(
      async (method, args) => {
        calls.push({ method, args });
        return mockDetection;
      },
      async () => {
        const res = await resolveSpreadsheetImportInput({
          fileName: "微信支付账单.xlsx",
          fileSize: 2048,
          spreadsheetBase64: "UEsDBAoAAAAAAA==",
        });
        expect(calls.length).toBe(1);
        expect(calls[0]?.method).toBe("Importer.DetectBase64Spreadsheet");
        expect(calls[0]?.args).toEqual(["微信支付账单.xlsx", "UEsDBAoAAAAAAA=="]);
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.detection?.template).toBe("wechat");
          expect(res.validation.table.rows.length).toBe(2);
          expect(res.mapping.date).toBe("交易时间");
          expect(res.mapping.amount).toBe("金额(元)");
          expect(res.mapping.merchant).toBe("交易对方");
          expect(validateMappingSelection(res.mapping)).toBe(null);
        }
      },
    );
  });

  test("rejects corrupt, oversized, empty, and legacy .xls spreadsheet inputs cleanly", async () => {
    const emptyRes = await resolveSpreadsheetImportInput({
      fileName: "empty.xlsx",
      fileSize: 0,
      spreadsheetBase64: "",
    });
    expect(emptyRes.ok).toBe(false);

    const oversizedRes = await resolveSpreadsheetImportInput({
      fileName: "huge.xlsx",
      fileSize: MAX_XLSX_BYTES + 1,
      spreadsheetBase64: "UEsDBAo=",
    });
    expect(oversizedRes.ok).toBe(false);
    if (!oversizedRes.ok) {
      expect(oversizedRes.error.includes("16 MiB")).toBe(true);
    }

    const legacyRes = await resolveSpreadsheetImportInput({
      fileName: "legacy.xls",
      fileSize: 1024,
    });
    expect(legacyRes.ok).toBe(false);
    if (!legacyRes.ok) {
      expect(legacyRes.error.includes(".xls")).toBe(true);
    }

    await withMockMygo(
      async () => {
        throw new Error("YUNSHU_INVALID_ARGUMENT: invalid xlsx zip archive: zip: not a valid zip file");
      },
      async () => {
        const corruptRes = await resolveSpreadsheetImportInput({
          fileName: "corrupt.xlsx",
          fileSize: 512,
          spreadsheetBase64: "bm90LXppcA==",
        });
        expect(corruptRes.ok).toBe(false);
        if (!corruptRes.ok) {
          expect(corruptRes.error.includes(".xlsx")).toBe(true);
        }
      },
    );
  });

  test("browser preview fallback throws descriptive guidance for native .xlsx parsing", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevMygo = g.mygo;
    const prevLocation = g.location;
    try {
      delete g.mygo;
      g.location = { search: "" };
      await installPreviewRuntime();

      let detectErr = "";
      try {
        await Importer.detectBase64Spreadsheet("微信账单.xlsx", "UEsDBAo=");
      } catch (e) {
        detectErr = e instanceof Error ? e.message : String(e);
      }
      expect(detectErr.includes("macOS 桌面端")).toBe(true);

      let parseErr = "";
      try {
        await Importer.parseXLSXToCSVBase64("UEsDBAo=");
      } catch (e) {
        parseErr = e instanceof Error ? e.message : String(e);
      }
      expect(parseErr.includes("macOS 桌面端")).toBe(true);
    } finally {
      if (prevMygo === undefined) delete g.mygo;
      else g.mygo = prevMygo;
      if (prevLocation === undefined) delete g.location;
      else g.location = prevLocation;
    }
  });

  test("detects Apple Card, Wise, and Stripe CSVs and preserves multi-currency columns", () => {
    const appleCsv = [
      "Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD)",
      "11/28/2026,11/29/2026,APPLE STORE #R01,Apple Store,Shopping,Purchase,199.00",
      "11/29/2026,11/30/2026,REFUND,Apple Store,Shopping,Credit,-19.00",
    ].join("\n");
    const appleDet = detectCsvTemplateLocal(appleCsv);
    expect(appleDet.template).toBe("apple_card");
    expect(appleDet.label).toBe("Apple Card 账单 CSV");
    expect(validateMappingSelection(appleDet.suggested_mapping)).toBe(null);
    const applePreview = previewCSVLocally(appleDet.cleaned_csv, appleDet.suggested_mapping, [], "demo");
    expect(applePreview.failures).toEqual([]);
    expect(applePreview.drafts.length).toBe(2);
    expect(applePreview.drafts[0]!.entry.currency).toBe("USD");
    expect(applePreview.drafts[0]!.entry.amount_minor).toBe(19900);
    expect(applePreview.drafts[0]!.entry.business_date).toBe("2026-11-28");
    expect(applePreview.drafts[0]!.entry.status).toBe("pending");
    expect(applePreview.drafts[1]!.entry.direction).toBe("refund");

    const wiseCsv = [
      "TransferWise ID,Date,Amount,Currency,Description,Merchant,Direction",
      "CARD-101,28-11-2026,24.50,EUR,Coffee in Berlin,The Barn,DEBIT",
      "CARD-102,29-11-2026,120.00,USD,Cloud hosting,DigitalOcean,DEBIT",
    ].join("\n");
    const wiseDet = detectCsvTemplateLocal(wiseCsv);
    expect(wiseDet.template).toBe("wise");
    expect(wiseDet.label).toBe("Wise 多币种账单 CSV");
    expect(validateMappingSelection(wiseDet.suggested_mapping)).toBe(null);
    const wisePreview = previewCSVLocally(wiseDet.cleaned_csv, wiseDet.suggested_mapping, [], "demo");
    expect(wisePreview.failures).toEqual([]);
    expect(wisePreview.drafts.map((d) => d.entry.currency)).toEqual(["EUR", "USD"]);
    expect(wisePreview.drafts.map((d) => d.entry.amount_minor)).toEqual([2450, 12000]);

    const stripeCsv = [
      "id,Created (UTC),Amount,Currency,Description,Type,Status",
      "txn_1,2026-11-28 08:15:00,49.00,GBP,Pro Plan Subscription,charge,available",
      "txn_2,2026-11-28 08:15:00,1.75,GBP,,stripe_fee,available",
    ].join("\n");
    const stripeDet = detectCsvTemplateLocal(stripeCsv);
    expect(stripeDet.template).toBe("stripe");
    expect(stripeDet.label).toBe("Stripe 收支明细 CSV");
    expect(validateMappingSelection(stripeDet.suggested_mapping)).toBe(null);
    const stripePreview = previewCSVLocally(stripeDet.cleaned_csv, stripeDet.suggested_mapping, [], "demo");
    expect(stripePreview.failures).toEqual([]);
    expect(stripePreview.drafts[0]!.entry.currency).toBe("GBP");
    expect(stripePreview.drafts[0]!.entry.direction).toBe("income");
    expect(stripePreview.drafts[1]!.entry.merchant_name).toBe("stripe_fee");
    expect(stripePreview.drafts[1]!.entry.direction).toBe("expense");
  });

  test("ImportStepFile renders .xlsx accept attribute and multi-source guidance", () => {
    const html = renderToStaticMarkup(
      createElement(ImportStepFile, {
        busy: false,
        onSelectFile: () => {},
        onUseSampleCsv: () => {},
      }),
    );
    expect(html.includes(".xlsx")).toBe(true);
    expect(html.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe(true);
    expect(html.includes("Apple Card")).toBe(true);
    expect(html.includes("Wise")).toBe(true);
    expect(html.includes("Stripe")).toBe(true);
  });
});
