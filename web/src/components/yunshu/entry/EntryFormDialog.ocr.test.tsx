import { describe, expect, test } from "bun:test";
import { Importer, type ReceiptOCRResult } from "@/mygo";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import {
  applyReceiptOcrBlankOnly,
  formatReceiptMinorForInput,
  isOcrRecognizableImage,
  receiptFileToDataUrl,
  type ReceiptOcrFormState,
} from "./EntryFormDialog";

function makeBlankFormState(overrides: Partial<ReceiptOcrFormState> = {}): ReceiptOcrFormState {
  return {
    amountInput: "",
    currency: "CNY",
    currencyManualOverride: false,
    merchant: "",
    businessDate: "2026-12-02",
    dateManuallyEdited: false,
    defaultUntouchedDate: "2026-12-02",
    ...overrides,
  };
}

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

describe("EntryFormDialog offline Apple Vision receipt OCR prefill", () => {
  test("identifies PNG/JPEG/WebP images as OCR-eligible and skips PDFs", () => {
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], "receipt.png", { type: "image/png" });
    const webpFile = new File([new Uint8Array([82, 73, 70, 70])], "receipt.webp", { type: "image/webp" });
    const pdfFile = new File([new Uint8Array([37, 80, 68, 70])], "invoice.pdf", { type: "application/pdf" });

    expect(isOcrRecognizableImage({ file: pngFile, mimeType: "image/png" })).toBe(true);
    expect(isOcrRecognizableImage({ file: webpFile, mimeType: "image/webp" })).toBe(true);
    expect(isOcrRecognizableImage({ file: pdfFile, mimeType: "application/pdf" })).toBe(false);
  });

  test("converts receipt image File to base64 DataURL and invokes Importer.recognizeReceiptBase64", async () => {
    const sampleBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const file = new File([sampleBytes], "starbucks.png", { type: "image/png" });
    const mockRes: ReceiptOCRResult = {
      supported: true,
      engine: "apple-vision",
      raw_text: "星巴克\n合计 ¥38.50\n2026-11-28",
      lines: ["星巴克", "合计 ¥38.50", "2026-11-28"],
      amount_minor: 3850,
      currency: "CNY",
      merchant_name: "星巴克",
      occurred_date: "2026-11-28",
      confidence: 0.94,
      warnings: [],
    };
    const calls: Array<{ method: string; args: unknown[] }> = [];

    await withMockMygo(
      async (method, args) => {
        calls.push({ method, args });
        return mockRes;
      },
      async () => {
        const dataUrl = await receiptFileToDataUrl(file);
        expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);

        const res = await Importer.recognizeReceiptBase64(dataUrl);
        expect(calls.length).toBe(1);
        expect(calls[0]?.method).toBe("Importer.RecognizeReceiptBase64");
        expect(calls[0]?.args[0]).toBe(dataUrl);
        expect(res.supported).toBe(true);

        const patch = applyReceiptOcrBlankOnly(makeBlankFormState(), res);
        expect(patch.nextAmountInput).toBe("38.50");
        expect(patch.nextMerchant).toBe("星巴克");
        expect(patch.nextBusinessDate).toBe("2026-11-28");
        expect(patch.nextCurrency).toBe(undefined);
        expect(patch.filledFields).toEqual(["金额", "商户", "日期"]);
        expect(patch.skippedFields).toEqual([]);
      },
    );
  });

  test("formats minor units accurately without float bugs for 2-decimal and JPY 0-decimal currencies", () => {
    expect(formatReceiptMinorForInput(8885, "CNY")).toBe("88.85");
    expect(formatReceiptMinorForInput(123450, "USD")).toBe("1,234.50");
    expect(formatReceiptMinorForInput(1, "CNY")).toBe("0.01");
    expect(formatReceiptMinorForInput(1280, "JPY")).toBe("1,280");

    const jpyPatch = applyReceiptOcrBlankOnly(makeBlankFormState(), {
      supported: true,
      engine: "apple-vision",
      raw_text: "Lawson\n¥1,280\n2026-11-27",
      lines: ["Lawson", "¥1,280", "2026-11-27"],
      amount_minor: 1280,
      currency: "JPY",
      merchant_name: "Lawson",
      occurred_date: "2026-11-27",
      confidence: 0.9,
      warnings: [],
    });
    expect(jpyPatch.nextCurrency).toBe("JPY");
    expect(jpyPatch.nextAmountInput).toBe("1,280");
    expect(jpyPatch.nextMerchant).toBe("Lawson");
    expect(jpyPatch.nextBusinessDate).toBe("2026-11-27");
  });

  test("NEVER overwrites existing non-blank amount, merchant, manually overridden currency, or edited date", () => {
    const ocr: ReceiptOCRResult = {
      supported: true,
      engine: "apple-vision",
      raw_text: "Blue Bottle\n$14.25\n2026-11-20",
      lines: ["Blue Bottle", "$14.25", "2026-11-20"],
      amount_minor: 1425,
      currency: "USD",
      merchant_name: "Blue Bottle",
      occurred_date: "2026-11-20",
      confidence: 0.91,
      warnings: [],
    };

    const editedState = makeBlankFormState({
      amountInput: "99.00",
      currency: "CNY",
      currencyManualOverride: true,
      merchant: "手工商户",
      businessDate: "2026-12-01",
      dateManuallyEdited: true,
    });

    const patch = applyReceiptOcrBlankOnly(editedState, ocr);
    expect(patch.nextAmountInput).toBe(undefined);
    expect(patch.nextCurrency).toBe(undefined);
    expect(patch.nextMerchant).toBe(undefined);
    expect(patch.nextBusinessDate).toBe(undefined);
    expect(patch.filledFields).toEqual([]);
    expect(patch.skippedFields).toEqual(["币种", "金额", "商户", "日期"]);

    const partialState = makeBlankFormState({
      amountInput: "50.00",
      merchant: "",
    });
    const partialPatch = applyReceiptOcrBlankOnly(partialState, ocr);
    expect(partialPatch.nextAmountInput).toBe(undefined);
    expect(partialPatch.nextMerchant).toBe("Blue Bottle");
    expect(partialPatch.nextCurrency).toBe("USD");
    expect(partialPatch.nextBusinessDate).toBe("2026-11-20");
    expect(partialPatch.filledFields).toEqual(["币种", "商户", "日期"]);
    expect(partialPatch.skippedFields).toEqual(["金额"]);
  });

  test("degrades gracefully when supported is false or browser preview fallback runs", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevMygo = g.mygo;
    const prevLocation = g.location;
    try {
      delete g.mygo;
      g.location = { search: "" };
      await installPreviewRuntime();

      const previewRes = await Importer.recognizeReceiptBase64("data:image/png;base64,iVBORw0KGgo=");
      expect(previewRes.supported).toBe(false);
      expect(previewRes.engine).toBe("unsupported");
      expect(previewRes.amount_minor).toBe(null);
      expect((previewRes.warnings[0] ?? "").includes("Apple Vision OCR")).toBe(true);

      const patch = applyReceiptOcrBlankOnly(makeBlankFormState(), previewRes);
      expect(patch.filledFields).toEqual([]);
      expect(patch.nextAmountInput).toBe(undefined);
      expect(patch.nextMerchant).toBe(undefined);
      expect(patch.nextBusinessDate).toBe(undefined);
    } finally {
      if (prevMygo === undefined) delete g.mygo;
      else g.mygo = prevMygo;
      if (prevLocation === undefined) delete g.location;
      else g.location = prevLocation;
    }
  });

  test("ignores invalid OCR dates and unsupported currencies cleanly", () => {
    const patch = applyReceiptOcrBlankOnly(makeBlankFormState(), {
      supported: true,
      engine: "apple-vision",
      raw_text: "Test",
      lines: ["Test"],
      amount_minor: null,
      currency: "XYZ",
      merchant_name: "测试商户",
      occurred_date: "2026-02-30",
      confidence: 0.5,
      warnings: ["未识别到明确金额"],
    });
    expect(patch.nextCurrency).toBe(undefined);
    expect(patch.nextAmountInput).toBe(undefined);
    expect(patch.nextBusinessDate).toBe(undefined);
    expect(patch.nextMerchant).toBe("测试商户");
    expect(patch.filledFields).toEqual(["商户"]);
  });

  test("EntryFormDialog source satisfies anti-spinner, token, and copy invariants", async () => {
    const res = await fetch(new URL("./EntryFormDialog.tsx", import.meta.url));
    const src = await res.text();
    expect(src.includes("animate-" + "spin")).toBe(false);
    expect(src.includes("Loader" + "2")).toBe(false);
    expect(src.includes("本地 Vision 识别")).toBe(true);
    expect(src.includes("纯本地 Apple Vision 识别 · 仅填充空白字段")).toBe(true);
  });
});
