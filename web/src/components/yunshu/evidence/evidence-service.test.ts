import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  EVIDENCE_MAX_BYTES,
  arrayBufferToBase64,
  attachEntityEvidence,
  attachRemoteEntityEvidence,
  evidenceRoleLabel,
  extractEvidenceFiles,
  extractRemoteEvidenceURL,
  fileToBase64,
  getAttachmentRemoteProvider,
  getAttachmentSourceURL,
  getEntityMemo,
  inferRemoteProvider,
  isRemoteLinkAttachment,
  listEntityEvidence,
  normalizeEntityMemoInput,
  normalizeMimeType,
  promoteRemoteEntityEvidence,
  readEntityEvidenceDataURL,
  remoteProviderLabel,
  removeEntityEvidence,
  resetDemoEvidenceStore,
  searchEntityMemos,
  shortSha256Digest,
  upsertEntityMemo,
  validateEvidenceFile,
  validateRemoteEvidenceURL,
  type AttachRemoteURLRequest,
  type HybridAttachmentItem,
} from "./evidence-service";
import { EvidencePasteDropzone } from "./EvidencePasteDropzone";
import { EvidenceGallery } from "./EvidenceGallery";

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

  test("infers remote providers and validates http(s) URLs strictly", () => {
    expect(inferRemoteProvider("https://open.feishu.cn/drive/file/abc.png")).toBe("feishu");
    expect(inferRemoteProvider("https://img.larkoffice.com/invoice.pdf")).toBe("feishu");
    expect(inferRemoteProvider("https://my-bucket.s3.us-east-1.amazonaws.com/bill.jpg")).toBe("s3");
    expect(inferRemoteProvider("https://assets.r2.cloudflarestorage.com/bill.png")).toBe("s3");
    expect(inferRemoteProvider("https://bills.oss-cn-hangzhou.aliyuncs.com/inv.pdf")).toBe("oss");
    expect(inferRemoteProvider("https://cvws.icloud-content.com/receipt.png")).toBe("icloud");
    expect(inferRemoteProvider("https://dav.example.com/receipts/a.jpg")).toBe("webdav");
    expect(inferRemoteProvider("https://cdn.example.org/order.png")).toBe("url");

    expect(remoteProviderLabel("feishu")).toBe("飞书");
    expect(remoteProviderLabel("s3")).toBe("S3");
    expect(remoteProviderLabel("oss")).toBe("OSS");
    expect(remoteProviderLabel("url")).toBe("外链");

    expect(validateRemoteEvidenceURL("").ok).toBe(false);
    expect(validateRemoteEvidenceURL("javascript:alert(1)").ok).toBe(false);
    expect(validateRemoteEvidenceURL("file:///etc/passwd").ok).toBe(false);
    expect(validateRemoteEvidenceURL("data:image/png;base64,abc").ok).toBe(false);
    expect(validateRemoteEvidenceURL("https://open.feishu.cn/with space.png").ok).toBe(false);

    const valid = validateRemoteEvidenceURL("https://open.feishu.cn/drive/receipt-01.png");
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.provider).toBe("feishu");
      expect(valid.filename).toBe("receipt-01.png");
    }
  });

  test("extractRemoteEvidenceURL detects single http(s) clipboard URLs and ignores prose", () => {
    const makeDT = (map: Record<string, string>) =>
      ({
        getData: (type: string) => map[type] ?? "",
      }) as unknown as DataTransfer;

    expect(
      extractRemoteEvidenceURL(
        makeDT({ "text/uri-list": "# comment\nhttps://bills.oss-cn-shanghai.aliyuncs.com/a.pdf\n" }),
      ),
    ).toBe("https://bills.oss-cn-shanghai.aliyuncs.com/a.pdf");

    expect(
      extractRemoteEvidenceURL(makeDT({ "text/plain": "  https://open.feishu.cn/file/123  " })),
    ).toBe("https://open.feishu.cn/file/123");

    expect(extractRemoteEvidenceURL(makeDT({ "text/plain": "今天在星巴克花了 42 元" }))).toBe(null);
    expect(
      extractRemoteEvidenceURL(
        makeDT({ "text/plain": "https://example.com/a.png\nhttps://example.com/b.png" }),
      ),
    ).toBe(null);
    expect(extractRemoteEvidenceURL(makeDT({ "text/plain": "javascript:alert(1)" }))).toBe(null);
  });

  test("attachRemoteEntityEvidence & promoteRemoteEntityEvidence wire real RPC adapter and demo vault lifecycle", async () => {
    // 1) Real mode -> generated Attachments.attachRemoteURL & promoteRemoteAttachment
    let capturedAttach: AttachRemoteURLRequest | null = null;
    let capturedPromote: string | null = null;
    const mockItem: HybridAttachmentItem = {
      link_id: "att_real_remote_1",
      blob_id: "",
      entity_type: "entry",
      entity_id: "led_real_1",
      role: "invoice",
      caption: "飞书发票",
      sort_order: 0,
      created_at: "2026-12-07T10:00:00+08:00",
      source_url: "https://open.feishu.cn/drive/inv.pdf",
      storage_mode: "remote_link",
      remote_provider: "feishu",
      sha256: "",
      mime_type: "application/pdf",
      ext: "pdf",
      byte_size: 0,
      width: null,
      height: null,
      orig_filename: "inv.pdf",
      exif_stripped: false,
      has_thumb: false,
    };

    const attachedReal = await attachRemoteEntityEvidence(
      {
        entity_type: "entry",
        entity_id: "led_real_1",
        role: "invoice",
        url: "https://open.feishu.cn/drive/inv.pdf",
        mode: "link",
        caption: "飞书发票",
      },
      "real",
      {
        attachments: {
          attachRemoteURL: async (req: AttachRemoteURLRequest) => {
            capturedAttach = req;
            return mockItem;
          },
          promoteRemoteAttachment: async (linkID: string) => {
            capturedPromote = linkID;
            return { ...mockItem, storage_mode: "local", blob_id: "blb_promoted_1", byte_size: 4096 };
          },
        } as never,
      },
    );
    expect(capturedAttach).toEqual({
      entity_type: "entry",
      entity_id: "led_real_1",
      role: "invoice",
      url: "https://open.feishu.cn/drive/inv.pdf",
      mode: "link",
      provider: "feishu",
      caption: "飞书发票",
      sort_order: undefined,
      orig_filename: undefined,
    });
    expect(isRemoteLinkAttachment(attachedReal)).toBe(true);
    expect(getAttachmentRemoteProvider(attachedReal)).toBe("feishu");
    expect(getAttachmentSourceURL(attachedReal)).toBe("https://open.feishu.cn/drive/inv.pdf");

    const promotedReal = await promoteRemoteEntityEvidence("att_real_remote_1", "real", {
      attachments: {
        promoteRemoteAttachment: async (linkID: string) => {
          capturedPromote = linkID;
          return { ...mockItem, storage_mode: "local", blob_id: "blb_promoted_1", byte_size: 4096 };
        },
      } as never,
    });
    expect(capturedPromote === "att_real_remote_1").toBe(true);
    expect(isRemoteLinkAttachment(promotedReal)).toBe(false);

    // 2) Real mode calls Attachments.attachRemoteURL directly for archive mode too
    const archiveCalls: AttachRemoteURLRequest[] = [];
    const archivedReal = await attachRemoteEntityEvidence(
      {
        entity_type: "entry",
        entity_id: "led_real_2",
        role: "receipt",
        url: "https://bucket.s3.amazonaws.com/receipt.png",
        mode: "archive",
      },
      "real",
      {
        attachments: {
          attachRemoteURL: async (req: AttachRemoteURLRequest) => {
            archiveCalls.push(req);
            return { ...mockItem, storage_mode: "local", remote_provider: "s3" };
          },
          promoteRemoteAttachment: async () => mockItem,
        } as never,
      },
    );
    expect(archiveCalls[0]?.mode).toBe("archive");
    expect(archiveCalls[0]?.provider).toBe("s3");
    expect(archivedReal.storage_mode).toBe("local");

    // 3) Demo mode lifecycle: link -> promote -> readable local dataURL
    resetDemoEvidenceStore();
    const demoLink = await attachRemoteEntityEvidence(
      {
        entity_type: "entry",
        entity_id: "led_demo_remote",
        role: "receipt",
        url: "https://bills.oss-cn-hangzhou.aliyuncs.com/receipt.png",
        mode: "link",
        caption: "OSS 外链小票",
      },
      "demo",
    );
    expect(isRemoteLinkAttachment(demoLink)).toBe(true);
    expect(demoLink.remote_provider).toBe("oss");
    expect(demoLink.byte_size).toBe(0);

    const demoPromoted = await promoteRemoteEntityEvidence(demoLink.link_id, "demo");
    expect(isRemoteLinkAttachment(demoPromoted)).toBe(false);
    expect(demoPromoted.exif_stripped).toBe(true);
    expect(demoPromoted.byte_size > 0).toBe(true);

    const data = await readEntityEvidenceDataURL(demoPromoted.link_id, true, "demo");
    expect(data.data_url.startsWith("data:image/png;base64,")).toBe(true);

    // Demo seeded receipt ("双十一订单截图") must be a real miniature receipt PNG (>= 160x120), never a 4x4 blank square
    const seededReceipt = await readEntityEvidenceDataURL("att_demo_001", true, "demo");
    expect(seededReceipt.data_url.startsWith("data:image/png;base64,")).toBe(true);
    const pngBytes = Buffer.from(seededReceipt.data_url.slice("data:image/png;base64,".length), "base64");
    expect(pngBytes.readUInt32BE(0)).toBe(0x89504e47);
    const pngWidth = pngBytes.readUInt32BE(16);
    const pngHeight = pngBytes.readUInt32BE(20);
    expect(pngWidth >= 160).toBe(true);
    expect(pngHeight >= 120).toBe(true);
  });

  test("EvidencePasteDropzone & EvidenceGallery render dual-mode remote controls and safe external link actions", () => {
    const localHtml = renderToStaticMarkup(
      createElement(EvidencePasteDropzone, {
        entityType: "entry",
        entityID: "led_1",
        dataset: "demo",
      }),
    );
    expect(localHtml.includes("本地文件")).toBe(true);
    expect(localHtml.includes("远程链接")).toBe(true);
    expect(localHtml.includes("支持 ⌘V 截图粘贴与远程链接")).toBe(true);
    expect(localHtml.includes("演示内存预览 · 支持 ⌘V 粘贴")).toBe(false);
    expect(localHtml.includes("evidence-paste-dropzone-mode-local")).toBe(true);
    expect(localHtml.includes("evidence-paste-dropzone-mode-remote")).toBe(true);

    const remoteHtml = renderToStaticMarkup(
      createElement(EvidencePasteDropzone, {
        entityType: "entry",
        entityID: "led_1",
        dataset: "demo",
        initialMode: "remote",
      }),
    );
    expect(remoteHtml.includes("evidence-paste-dropzone-remote-url")).toBe(true);
    expect(remoteHtml.includes("抓取并本地落盘（推荐，防失效）")).toBe(true);
    expect(remoteHtml.includes("仅存远程外链引用")).toBe(true);
    expect(remoteHtml.includes("evidence-paste-dropzone-remote-mode-archive")).toBe(true);
    expect(remoteHtml.includes("evidence-paste-dropzone-remote-mode-link")).toBe(true);

    const remoteItem: HybridAttachmentItem = {
      link_id: "att_feishu_1",
      blob_id: "",
      entity_type: "entry",
      entity_id: "led_1",
      role: "receipt",
      caption: "飞书报销单截图",
      sort_order: 0,
      created_at: "2026-12-07T10:00:00+08:00",
      source_url: "https://open.feishu.cn/drive/file/demo-receipt.png",
      storage_mode: "remote_link",
      remote_provider: "feishu",
      sha256: "",
      mime_type: "image/png",
      ext: "png",
      byte_size: 0,
      width: null,
      height: null,
      orig_filename: "demo-receipt.png",
      exif_stripped: false,
      has_thumb: false,
    };
    const unsafeItem: HybridAttachmentItem = {
      ...remoteItem,
      link_id: "att_xss_1",
      source_url: "javascript:alert(1)",
      remote_provider: "url",
    };

    const galleryHtml = renderToStaticMarkup(
      createElement(EvidenceGallery, {
        items: [remoteItem, unsafeItem],
        dataset: "demo",
      }),
    );
    expect(galleryHtml.includes('data-storage-mode="remote_link"')).toBe(true);
    expect(galleryHtml.includes("飞书 · 外链")).toBe(true);
    expect(galleryHtml.includes('rel="noopener noreferrer"')).toBe(true);
    expect(galleryHtml.includes("转存本地档案")).toBe(true);
    expect(galleryHtml.includes("evidence-promote-btn-att_feishu_1")).toBe(true);
    expect(galleryHtml.includes("evidence-remote-open-att_feishu_1")).toBe(true);
    // Unsafe javascript: URL must NOT render an anchor link
    expect(galleryHtml.includes("evidence-remote-open-att_xss_1")).toBe(false);
    expect(galleryHtml.includes("javascript:")).toBe(false);

    // Local image attachment with missing blob renders refined receipt/image fallback instead of blank box
    const missingThumbReceipt: HybridAttachmentItem = {
      link_id: "att_missing_receipt",
      blob_id: "",
      entity_type: "entry",
      entity_id: "led_1",
      role: "receipt",
      caption: "双十一订单截图",
      sort_order: 0,
      created_at: "2026-12-07T10:00:00+08:00",
      storage_mode: "local",
      sha256: "",
      mime_type: "image/png",
      ext: "png",
      byte_size: 0,
      width: null,
      height: null,
      orig_filename: "order.png",
      exif_stripped: true,
      has_thumb: false,
    };
    const missingThumbOther: HybridAttachmentItem = {
      ...missingThumbReceipt,
      link_id: "att_missing_photo",
      role: "other",
      caption: "补充附图",
    };
    const fallbackHtml = renderToStaticMarkup(
      createElement(EvidenceGallery, {
        items: [missingThumbReceipt, missingThumbOther],
        dataset: "demo",
      }),
    );
    expect(fallbackHtml.includes('data-testid="evidence-thumb-fallback-att_missing_receipt"')).toBe(true);
    expect(fallbackHtml.includes("票据凭证")).toBe(true);
    expect(fallbackHtml.includes('data-testid="evidence-thumb-fallback-att_missing_photo"')).toBe(true);
    expect(fallbackHtml.includes("图片凭证")).toBe(true);
  });
});
