import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  computeTurnFrame,
  createFolioTurnController,
  IDLE_TURN_FRAME,
  shouldCommitTurn,
  type TurnFrame,
} from "./folio-turn-channel";

const HAS_FOLIO_MARKDOWN =
  existsSync(fileURLToPath(new URL("./editorial-markdown.ts", import.meta.url))) &&
  existsSync(fileURLToPath(new URL("./folio-paginator.ts", import.meta.url))) &&
  existsSync(fileURLToPath(new URL("./EditorialMarkdown.tsx", import.meta.url)));

interface MockWindowEnv {
  restore: () => void;
  stepRaf: (now: number) => boolean;
  pendingCount: () => number;
  cancelledCount: () => number;
}

function installMockMotionEnv(
  motionMode: "expressive" | "subtle" | "reduced",
  systemReduce = false,
): MockWindowEnv {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevRaf = g.requestAnimationFrame;
  const prevCancelRaf = g.cancelAnimationFrame;

  let nextId = 1;
  let cancelled = 0;
  const queue = new Map<number, (now: number) => void>();

  const raf = (cb: (now: number) => void) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cancelRaf = (id: number) => {
    if (queue.delete(id)) cancelled += 1;
  };

  g.window = {
    matchMedia: (query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? systemReduce : false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    requestAnimationFrame: raf,
    cancelAnimationFrame: cancelRaf,
  };
  g.document = {
    documentElement: {
      dataset: { motion: motionMode },
    },
  };
  g.requestAnimationFrame = raf;
  g.cancelAnimationFrame = cancelRaf;

  return {
    stepRaf(now: number) {
      const first = queue.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      queue.delete(id);
      cb(now);
      return true;
    },
    pendingCount: () => queue.size,
    cancelledCount: () => cancelled,
    restore() {
      if (prevWindow === undefined) delete g.window;
      else g.window = prevWindow;
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
      if (prevCancelRaf === undefined) delete g.cancelAnimationFrame;
      else g.cancelAnimationFrame = prevCancelRaf;
    },
  };
}

describe("folio-turn-channel physics & WebKit midpoint culling", () => {
  test("computeTurnFrame maps 0..1 progress cleanly for next and prev turns with deterministic half split", () => {
    const startNext = computeTurnFrame("next", 0, 1);
    expect(startNext.active).toBe(true);
    expect(startNext.dir).toBe("next");
    expect(startNext.progress).toBe(0);
    expect(startNext.angleDeg).toBe(0);
    expect(Object.is(startNext.angleDeg, -0)).toBe(false);
    expect(startNext.half).toBe("first");
    expect(startNext.lightFront).toBe(0);
    expect(startNext.lightBack).toBe(0);
    expect(startNext.underShadeNext > 0).toBe(true);
    expect(startNext.underShadePrev).toBe(0);
    expect(startNext.targetSpread).toBe(1);

    // Just before 90 deg midpoint stays on first half
    const beforeMid = computeTurnFrame("next", 0.499, 1);
    expect(beforeMid.half).toBe("first");
    expect(beforeMid.angleDeg < 0).toBe(true);
    expect(beforeMid.angleDeg > -90).toBe(true);

    // Exactly at 0.5 flips deterministically to second half & hits sin(PI/2) lighting peak
    const atMid = computeTurnFrame("next", 0.5, 1);
    expect(atMid.half).toBe("second");
    expect(atMid.angleDeg).toBe(-90);
    expect(atMid.lightFront).toBe(0.92);
    expect(atMid.lightBack).toBe(0.85);
    expect(atMid.underShadeNext > 0).toBe(true);
    expect(atMid.underShadePrev > 0).toBe(true);

    // At completion (p = 1), lighting & under-shades smoothly settle to 0 for zero finish pop
    const endNext = computeTurnFrame("next", 1, 1);
    expect(endNext.half).toBe("second");
    expect(endNext.angleDeg).toBe(-180);
    expect(endNext.lightFront).toBe(0);
    expect(endNext.lightBack).toBe(0);
    expect(endNext.underShadeNext).toBe(0);
    expect(endNext.underShadePrev).toBe(0);

    // Reverse turn ("prev") rotates positively 0 -> +180 and swaps under-shade sides symmetrically
    const midPrev = computeTurnFrame("prev", 0.5, 0);
    expect(midPrev.half).toBe("second");
    expect(midPrev.angleDeg).toBe(90);
    expect(midPrev.lightFront).toBe(atMid.lightFront);
    expect(midPrev.lightBack).toBe(atMid.lightBack);
    expect(midPrev.underShadePrev).toBe(atMid.underShadeNext);
    expect(midPrev.underShadeNext).toBe(atMid.underShadePrev);

    const endPrev = computeTurnFrame("prev", 1, 0);
    expect(endPrev.angleDeg).toBe(180);
    expect(endPrev.underShadeNext).toBe(0);
    expect(endPrev.underShadePrev).toBe(0);
  });

  test("computeTurnFrame clamps out-of-range and non-finite inputs and preserves sin(PI*p) symmetry", () => {
    const low = computeTurnFrame("next", -0.5, 2);
    expect(low.progress).toBe(0);
    expect(low.angleDeg).toBe(0);
    expect(low.half).toBe("first");

    const high = computeTurnFrame("prev", 1.8, 0);
    expect(high.progress).toBe(1);
    expect(high.angleDeg).toBe(180);
    expect(high.half).toBe("second");

    const nanFrame = computeTurnFrame("next", Number.NaN, 1);
    expect(nanFrame.progress).toBe(0);
    expect(nanFrame.angleDeg).toBe(0);
    expect(nanFrame.half).toBe("first");

    const infFrame = computeTurnFrame("next", Number.POSITIVE_INFINITY, 1);
    expect(infFrame.progress).toBe(0);

    const p20 = computeTurnFrame("next", 0.2, 1);
    const p80 = computeTurnFrame("next", 0.8, 1);
    expect(p20.lightFront).toBe(p80.lightFront);
    expect(p20.lightBack).toBe(p80.lightBack);
  });

  test("shouldCommitTurn enforces progress > 0.30 || velocity > 0.45 px/ms strictly", () => {
    expect(shouldCommitTurn(0.31, 0)).toBe(true);
    expect(shouldCommitTurn(0.05, 0.46)).toBe(true);
    expect(shouldCommitTurn(0.75, 1.1)).toBe(true);

    // Exact boundary values must NOT commit
    expect(shouldCommitTurn(0.3, 0.45)).toBe(false);
    expect(shouldCommitTurn(0.29, 0.44)).toBe(false);
    expect(shouldCommitTurn(0, 0)).toBe(false);
    expect(shouldCommitTurn(-0.2, -0.9)).toBe(false);

    // Non-finite guard
    expect(shouldCommitTurn(Number.NaN, Number.NaN)).toBe(false);
    expect(shouldCommitTurn(Number.NaN, 0.5)).toBe(true);
    expect(shouldCommitTurn(0.4, Number.NaN)).toBe(true);
  });

  test("createFolioTurnController commits immediately in reduced motion mode without scheduling rAF", () => {
    const env = installMockMotionEnv("reduced");
    try {
      const frames: TurnFrame[] = [];
      const finishes: Array<{ commit: boolean; targetSpread: number }> = [];

      const ctrl = createFolioTurnController({
        onFrame: (f) => frames.push(f),
        onFinish: (commit, targetSpread) => finishes.push({ commit, targetSpread }),
      });

      ctrl.trigger("next", 2);
      expect(env.pendingCount()).toBe(0);
      expect(finishes).toEqual([{ commit: true, targetSpread: 2 }]);
      expect(frames.at(-1)?.active).toBe(false);
      expect(ctrl.isActive()).toBe(false);
    } finally {
      env.restore();
    }
  });

  test("createFolioTurnController honors prefers-reduced-motion even when dataset is expressive", () => {
    const env = installMockMotionEnv("expressive", true);
    try {
      const finishes: Array<{ commit: boolean; targetSpread: number }> = [];
      const ctrl = createFolioTurnController({
        onFrame: () => undefined,
        onFinish: (commit, targetSpread) => finishes.push({ commit, targetSpread }),
      });

      ctrl.trigger("prev", 0);
      expect(env.pendingCount()).toBe(0);
      expect(finishes).toEqual([{ commit: true, targetSpread: 0 }]);
    } finally {
      env.restore();
    }
  });

  test("createFolioTurnController drives expressive rAF settle, shorter subtle settle, snapback, and clean cancel", () => {
    const expressiveEnv = installMockMotionEnv("expressive");
    try {
      // 1. Expressive full turn
      const expressiveFrames: TurnFrame[] = [];
      const expressiveFinishes: Array<{ commit: boolean; targetSpread: number }> = [];

      const ctrl = createFolioTurnController({
        onFrame: (f) => expressiveFrames.push(f),
        onFinish: (commit, targetSpread) =>
          expressiveFinishes.push({ commit, targetSpread }),
      });

      ctrl.trigger("next", 1, 400);
      expect(ctrl.isActive()).toBe(true);
      expect(expressiveEnv.pendingCount()).toBe(1);

      expect(expressiveEnv.stepRaf(1000)).toBe(true);
      expect(expressiveEnv.stepRaf(1120)).toBe(true);
      expect(expressiveFinishes.length).toBe(0);
      expect(expressiveEnv.stepRaf(1250)).toBe(true);
      expect(expressiveFrames.at(-1)?.half).toBe("second");
      expect(expressiveEnv.stepRaf(1400)).toBe(true);
      expect(expressiveFinishes).toEqual([{ commit: true, targetSpread: 1 }]);
      expect(expressiveFrames.at(-1)?.progress).toBe(1);
      expect(ctrl.isActive()).toBe(false);

      // 2. Manual drag followed by snapback from 0.25 -> 0
      const snapFrames: TurnFrame[] = [];
      const snapFinishes: Array<{ commit: boolean; targetSpread: number }> = [];
      const snapCtrl = createFolioTurnController({
        onFrame: (f) => snapFrames.push(f),
        onFinish: (commit, targetSpread) =>
          snapFinishes.push({ commit, targetSpread }),
      });
      const manual = snapCtrl.setManual("next", 0.25, 1);
      expect(manual.progress).toBe(0.25);
      expect(manual.half).toBe("first");
      snapCtrl.animate({
        dir: "next",
        fromProgress: 0.25,
        commit: false,
        targetSpread: 1,
        durationMs: 240,
      });
      expressiveEnv.stepRaf(2000);
      expressiveEnv.stepRaf(2120);
      expect((snapFrames.at(-1)?.progress ?? 1) < 0.25).toBe(true);
      expressiveEnv.stepRaf(2240);
      expect(snapFinishes).toEqual([{ commit: false, targetSpread: 1 }]);
      expect(snapFrames.at(-1)?.progress).toBe(0);

      // 3. Cancel stops rAF without calling onFinish
      const cancelFinishes: boolean[] = [];
      const cancelFrames: TurnFrame[] = [];
      const cancelCtrl = createFolioTurnController({
        onFrame: (f) => cancelFrames.push(f),
        onFinish: (commit) => cancelFinishes.push(commit),
      });
      cancelCtrl.trigger("prev", 0, 400);
      expect(cancelCtrl.isActive()).toBe(true);
      cancelCtrl.cancel();
      expect(cancelCtrl.isActive()).toBe(false);
      expect(expressiveEnv.cancelledCount() > 0).toBe(true);
      expect(cancelFinishes).toEqual([]);
      expect(cancelFrames.at(-1)?.active).toBe(false);
    } finally {
      expressiveEnv.restore();
    }

    // 4. Subtle mode completes in shorter duration (400 * 0.65 = 260ms) than expressive (400ms)
    const subtleEnv = installMockMotionEnv("subtle");
    try {
      const subtleFinishes: Array<{ commit: boolean; targetSpread: number }> = [];
      const subtleCtrl = createFolioTurnController({
        onFrame: () => undefined,
        onFinish: (commit, targetSpread) =>
          subtleFinishes.push({ commit, targetSpread }),
      });
      subtleCtrl.trigger("next", 1, 400);
      subtleEnv.stepRaf(3000);
      subtleEnv.stepRaf(3260);
      expect(subtleFinishes).toEqual([{ commit: true, targetSpread: 1 }]);
      expect(IDLE_TURN_FRAME.active).toBe(false);
    } finally {
      subtleEnv.restore();
    }
  });
});

describe("FolioBook & FolioFullscreenDialog static contracts", () => {
  test("source files obey V4 craft gates and expose frozen class names & exports", () => {
    const bookSrc = readFileSync(
      fileURLToPath(new URL("./FolioBook.tsx", import.meta.url)),
      "utf8",
    );
    const dialogSrc = readFileSync(
      fileURLToPath(new URL("./FolioFullscreenDialog.tsx", import.meta.url)),
      "utf8",
    );
    const channelSrc = readFileSync(
      fileURLToPath(new URL("./folio-turn-channel.ts", import.meta.url)),
      "utf8",
    );
    const indexSrc = readFileSync(
      fileURLToPath(new URL("./index.ts", import.meta.url)),
      "utf8",
    );

    const bareOutline = ["outline", "none"].join("-");
    const gradToken = ["linear", "gradient"].join("-");
    const rawHtmlToken = ["dangerously", "SetInnerHTML"].join("");
    const spinToken = ["animate", "spin"].join("-");

    for (const src of [bookSrc, dialogSrc, channelSrc]) {
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      expect(src.includes(gradToken)).toBe(false);
      expect(src.includes(rawHtmlToken)).toBe(false);
      expect(src.includes(spinToken)).toBe(false);
      expect(src.includes("<h1")).toBe(false);
      const badOutlines = src
        .split(/\r?\n/)
        .filter((line) => line.includes(bareOutline) && !line.includes("focus-visible:"));
      expect(badOutlines).toEqual([]);
    }

    // Frozen FolioBook CSS classes
    for (const cls of [
      "ys-folio-root",
      "ys-folio-toolbar",
      "ys-folio-swatch",
      "ys-folio-book-arena",
      "ys-folio-stage-wrap",
      "ys-folio-hardcover",
      "ys-folio-ribbon-anchor",
      "ys-folio-ribbon-btn",
      "ys-folio-ribbon-toc",
      "ys-folio-stack-edge",
      "ys-folio-spread",
      "ys-folio-page",
      "ys-folio-under-shade",
      "ys-folio-turning-leaf",
      "ys-folio-leaf-face",
      "ys-folio-leaf-front",
      "ys-folio-leaf-back",
      "ys-folio-leaf-lighting",
      "ys-folio-edge-zone",
      "ys-folio-corner-ear",
      "ys-folio-scrubber",
      "ys-folio-scrub-track",
      "ys-folio-scrub-ticks",
      "ys-folio-scrub-tick",
      "ys-folio-scrub-needle",
      "ys-folio-eink-arena",
      "ys-folio-eink-device",
      "ys-folio-eink-screen",
      "ys-folio-eink-warmth",
      "ys-folio-eink-tap",
      "ys-folio-eink-controls",
      "ys-folio-scroll-sheet",
      "ys-folio-measure-sandbox",
    ]) {
      expect(bookSrc.includes(cls)).toBe(true);
    }

    // Frozen Fullscreen Dialog classes & no DialogContent max-w-*
    expect(dialogSrc.includes("ys-folio-fullscreen-backdrop")).toBe(true);
    expect(dialogSrc.includes("ys-folio-fullscreen-stage")).toBe(true);
    expect(dialogSrc.includes("ys-folio-fullscreen-topbar")).toBe(true);
    expect(dialogSrc.includes('role="dialog"')).toBe(true);
    expect(dialogSrc.includes('aria-modal="true"')).toBe(true);
    expect(dialogSrc.includes("<DialogContent")).toBe(false);

    // Barrel re-exports
    for (const mod of [
      "./editorial-markdown",
      "./folio-paginator",
      "./EditorialMarkdown",
      "./folio-turn-channel",
      "./FolioBook",
      "./FolioFullscreenDialog",
    ]) {
      expect(indexSrc.includes(mod)).toBe(true);
    }
  });
});

if (HAS_FOLIO_MARKDOWN) {
  describe("FolioBook & FolioFullscreenDialog SSR integration", () => {
    const SAMPLE_MD = [
      "---",
      "title: 十二月家庭财务复盘",
      "kind: 财务报告",
      "issue: VOL.12 · 2026.12.18",
      "summary: 支出稳步收敛，储蓄率回升至 62.9%。",
      "refs: 招行储蓄卡••2381, 中信悦卡••7706",
      "---",
      "",
      "## 卷一 · 本月收支总览",
      "",
      "本月已核支出 **¥8,420.50**，含 `<script>alert(1)</script>` 商户名校验。",
      "",
      "| 支出分类 | 本月实支 |",
      "| --- | --- |",
      "| 居住与水电 | ¥3,200.00 |",
      "| 餐饮与茶歇 | ¥1,735.50 |",
      "",
      "---",
      "",
      "## 卷二 · 下月预算建议",
      "",
      "- [x] 核对全部待确认账目",
      "- [ ] 复核年度订阅续费窗口",
    ].join("\n");

    test("FolioBook renders Book Spread, compact E-Ink, and Scroll mediums safely in SSR", async () => {
      const { FolioBook, estimateBlocksHeight } = await import("./FolioBook");

      // Deterministic estimator handles empty and multi-block inputs
      expect(estimateBlocksHeight([])).toBe(0);

      // 1. Desktop book spread
      const bookHtml = renderToStaticMarkup(
        <FolioBook content={SAMPLE_MD} defaultMedium="book" testId="test-folio" />,
      );
      expect(bookHtml.includes('data-medium="book"')).toBe(true);
      expect(bookHtml.includes("ys-folio-hardcover")).toBe(true);
      expect(bookHtml.includes("ys-folio-turning-leaf")).toBe(true);
      expect(bookHtml.includes("ys-folio-scrubber")).toBe(true);
      expect(bookHtml.includes("十二月家庭财务复盘")).toBe(true);
      expect(bookHtml.includes("<h1")).toBe(false);
      expect(bookHtml.includes("<script>")).toBe(false);

      // 2. Compact defaults to E-Ink and renders fullscreen trigger when enabled
      const compactHtml = renderToStaticMarkup(
        <FolioBook
          content={SAMPLE_MD}
          compact
          allowFullscreen
          onRequestFullscreen={() => undefined}
          testId="compact-folio"
        />,
      );
      expect(compactHtml.includes('data-medium="eink"')).toBe(true);
      expect(compactHtml.includes("ys-folio-eink-device")).toBe(true);
      expect(compactHtml.includes("前光暖度")).toBe(true);
      expect(compactHtml.includes("全屏精读")).toBe(true);

      // 3. Scroll sheet view
      const scrollHtml = renderToStaticMarkup(
        <FolioBook content={SAMPLE_MD} defaultMedium="scroll" />,
      );
      expect(scrollHtml.includes("ys-folio-scroll-sheet")).toBe(true);
      expect(scrollHtml.includes("卷一 · 本月收支总览")).toBe(true);
    });

    test("FolioFullscreenDialog respects open prop and renders accessible modal stage", async () => {
      const { FolioFullscreenDialog } = await import("./FolioFullscreenDialog");

      const closedHtml = renderToStaticMarkup(
        <FolioFullscreenDialog
          open={false}
          onOpenChange={() => undefined}
          content={SAMPLE_MD}
        />,
      );
      expect(closedHtml).toBe("");

      const openHtml = renderToStaticMarkup(
        <FolioFullscreenDialog
          open
          onOpenChange={() => undefined}
          content={SAMPLE_MD}
          meta={{ title: "精读报告", kind: "财务报告" }}
          actions={<button type="button">导出</button>}
          testId="study-dialog"
        />,
      );
      expect(openHtml.includes('role="dialog"')).toBe(true);
      expect(openHtml.includes('aria-modal="true"')).toBe(true);
      expect(openHtml.includes("ys-folio-fullscreen-backdrop")).toBe(true);
      expect(openHtml.includes("ys-folio-fullscreen-stage")).toBe(true);
      expect(openHtml.includes("精读报告")).toBe(true);
      expect(openHtml.includes("导出")).toBe(true);
      expect(openHtml.includes("退出精读")).toBe(true);
    });
  });
}
