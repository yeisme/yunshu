import { describe, expect, test } from "bun:test";
import {
  EVIDENCE_MAX_BYTES,
  arrayBufferToBase64,
  attachEntityEvidence,
  evidenceRoleLabel,
  extractEvidenceFiles,
  fileToBase64,
  getEntityMemo,
  listEntityEvidence,
  normalizeEntityMemoInput,
  normalizeMimeType,
  readEntityEvidenceDataURL,
  removeEntityEvidence,
  resetDemoEvidenceStore,
  searchEntityMemos,
  shortSha256Digest,
  upsertEntityMemo,
  validateEvidenceFile,
} from "./evidence-service";

describe("evidence-service", () => {
  test("validates MIME types and 20 MiB client size limit", () => {
    resetDemoEvidenceStore();
    expect(validateEvidenceFile({ size: 0, type: "image/png", name: "a.png" }).ok).toBe(false);
    const tooLarge = validateEvidenceFile({ size: EVIDENCE_MAX_BYTES + 1, type: "image/png", name: "big.png" });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.error.includes("20 MiB")).toBe(true);
    }
    expect(validateEvidenceFile({ size: 1024, type: "image/svg+xml", name: "x.svg" }).ok).toBe(false);
    expect(validateEvidenceFile({ size: 1024, type: "application/zip", name: "x.zip" }).ok).toBe(false);

    expect(validateEvidenceFile({ size: 1024, type: "image/png", name: "a.png" })).toEqual({
      ok: true,
      mimeType: "image/png",
    });
    expect(validateEvidenceFile({ size: 1024, type: "image/jpg", name: "a.jpg" })).toEqual({
      ok: true,
      mimeType: "image/jpeg",
    });
    expect(validateEvidenceFile({ size: 1024, type: "", name: "receipt.webp" })).toEqual({
      ok: true,
      mimeType: "image/webp",
    });
    expect(validateEvidenceFile({ size: 2048, type: "application/pdf", name: "inv.pdf" })).toEqual({
      ok: true,
      mimeType: "application/pdf",
    });
    expect(normalizeMimeType("image/jpeg; charset=utf-8", "x.jpg")).toBe("image/jpeg");
  });

  test("encodes bytes and Blob to base64 accurately", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(arrayBufferToBase64(bytes)).toBe("iVBORw0KGgo=");

    const blob = new Blob([bytes], { type: "image/png" });
    expect(await fileToBase64(blob)).toBe("iVBORw0KGgo=");
  });

  test("extracts only supported image/pdf files from DataTransfer", () => {
    const png = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    const pdf = new File([new Uint8Array([4, 5, 6])], "inv.pdf", { type: "application/pdf" });
    const txt = new File(["hello"], "note.txt", { type: "text/plain" });
    const fakeDataTransfer = {
      items: [
        { kind: "file", getAsFile: () => png },
        { kind: "file", getAsFile: () => txt },
        { kind: "string", getAsFile: () => null },
      ],
      files: [png, pdf, txt],
    } as unknown as DataTransfer;

    const extracted = extractEvidenceFiles(fakeDataTransfer);
    expect(extracted.map((f) => f.name)).toEqual(["shot.png", "inv.pdf"]);
  });

  test("validates structured memo warranty_until and external_url", () => {
    expect(
      normalizeEntityMemoInput({
        entity_type: "entry",
        entity_id: "led_1",
        warranty_until: "2027-02-30",
      }).ok,
    ).toBe(false);

    expect(
      normalizeEntityMemoInput({
        entity_type: "entry",
        entity_id: "led_1",
        external_url: "javascript:alert(1)",
      }).ok,
    ).toBe(false);

    const valid = normalizeEntityMemoInput({
      entity_type: "entry",
      entity_id: "led_1",
      tags: ["#餐饮", "餐饮", "  出差 "],
      order_no: " ORD-99 ",
      warranty_until: "2027-11-30",
      companion: " 小王 ",
      location: " 北京 ",
      external_url: "https://example.com/order",
      memo_markdown: " 保留电子发票 ",
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.tags).toEqual(["餐饮", "出差"]);
      expect(valid.value.order_no).toBe("ORD-99");
      expect(valid.value.warranty_until).toBe("2027-11-30");
    }
  });

  test("demo mode memory vault supports attach, list, readDataURL, remove, memo upsert & search", async () => {
    resetDemoEvidenceStore();
    const seeded = await listEntityEvidence("entry", "led_demo_0460", "demo");
    expect(seeded.length).toBe(2);

    const attached = await attachEntityEvidence(
      {
        entity_type: "entry",
        entity_id: "led_demo_0459",
        role: "receipt",
        caption: "午饭小票",
        orig_filename: "lunch.png",
        mime_type: "image/png",
        data_base64: "iVBORw0KGgo=",
      },
      "demo",
    );
    expect(attached.entity_id).toBe("led_demo_0459");
    expect(attached.exif_stripped).toBe(true);
    expect(evidenceRoleLabel(attached.role)).toBe("小票/收据");
    expect(shortSha256Digest(attached.sha256, 8).length).toBe(8);

    const listed = await listEntityEvidence("entry", "led_demo_0459", "demo");
    expect(listed.length).toBe(1);

    const urlPayload = await readEntityEvidenceDataURL(attached.link_id, true, "demo");
    expect(urlPayload.data_url.startsWith("data:image/png;base64,")).toBe(true);

    await removeEntityEvidence(attached.link_id, "demo");
    expect((await listEntityEvidence("entry", "led_demo_0459", "demo")).length).toBe(0);

    await upsertEntityMemo(
      {
        entity_type: "entry",
        entity_id: "led_demo_0459",
        tags: ["面馆", "工作餐"],
        order_no: "ORD20261127",
        location: "静安寺",
        memo_markdown: "加班工作餐",
      },
      "demo",
    );
    const memo = await getEntityMemo("entry", "led_demo_0459", "demo");
    expect(memo?.order_no).toBe("ORD20261127");

    const hits = await searchEntityMemos("ORD20261127", "demo");
    expect(hits.length).toBe(1);
    expect(hits[0]?.entity_id).toBe("led_demo_0459");
  });
});
