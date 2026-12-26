import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { BookOpen, ChevronLeft, ChevronRight, Sun } from "@/lib/ink-icons";
import { Maximize2, ScrollText, Tablet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SubNav, type SubNavOption } from "@/components/yunshu/kit/SubNav";
import { readMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";
import {
  EditorialBlocks,
  EditorialColophonPage,
  EditorialTitlePage,
} from "./EditorialMarkdown";
import {
  parseEditorialMarkdown,
  type EditorialBlock,
  type FolioDocumentMeta,
  type ParsedFolioDocument,
} from "./editorial-markdown";
import {
  extractFolioToc,
  findPageIndexForBlock,
  paginateEditorialBlocks,
  type FolioPage,
} from "./folio-paginator";
import {
  createFolioTurnController,
  shouldCommitTurn,
  type FolioTurnController,
  type TurnDirection,
  type TurnFrame,
} from "./folio-turn-channel";

export type FolioMedium = "book" | "eink" | "scroll";
export type FolioPaperTone = "xuan" | "eink-cool" | "night-ink";
export type FolioEditorialFont = "serif" | "kai";
export type FolioCoverTone = "indigo" | "pine" | "hemp";

/** Structured pages can use the same leaf, spine, gestures and reading modes
 * as Markdown documents without converting interactive rows to Markdown. */
export interface FolioSheet {
  id: string;
  section?: string;
  chapter: string;
  body: ReactNode;
}

export interface FolioNavigation {
  index: number;
  labels: string[];
  medium: FolioMedium;
  go: (index: number) => void;
  step: (direction: -1 | 1) => void;
  testId?: string;
}

export interface FolioEdition {
  paginate: (size: { width: number; height: number; medium: FolioMedium }) => FolioSheet[];
  controls: (navigation: FolioNavigation) => ReactNode;
  showTools: boolean;
}

export interface FolioBookProps {
  edition?: FolioEdition;
  content: string;
  meta?: Partial<FolioDocumentMeta>;
  defaultMedium?: FolioMedium;
  defaultPaperTone?: FolioPaperTone;
  defaultFont?: FolioEditorialFont;
  defaultCover?: FolioCoverTone;
  compact?: boolean;
  allowFullscreen?: boolean;
  onRequestFullscreen?: () => void;
  className?: string;
  testId?: string;
}

interface TurnSession {
  dir: TurnDirection;
  fromSpread: number;
  targetSpread: number;
  peeking: boolean;
}

interface EdgeDragState {
  pointerId: number;
  dir: TurnDirection;
  targetSpread: number;
  startX: number;
  initialProgress: number;
  reduced: boolean;
  lastX: number;
  lastT: number;
  vel: number;
  progress: number;
  span: number;
  moved: boolean;
}

const MEDIUM_OPTIONS: readonly SubNavOption<FolioMedium>[] = [
  { value: "book", label: "精装书", icon: BookOpen },
  { value: "eink", label: "电纸书", icon: Tablet },
  { value: "scroll", label: "长卷", icon: ScrollText },
];

const FONT_OPTIONS: readonly SubNavOption<FolioEditorialFont>[] = [
  { value: "serif", label: "宋体" },
  { value: "kai", label: "文楷" },
];

const PAPER_TONE_OPTIONS: readonly { value: FolioPaperTone; label: string }[] = [
  { value: "xuan", label: "宣纸" },
  { value: "eink-cool", label: "冷纸" },
  { value: "night-ink", label: "松烟墨" },
];

const COVER_TONE_OPTIONS: readonly { value: FolioCoverTone; label: string }[] = [
  { value: "indigo", label: "青黛" },
  { value: "pine", label: "松墨" },
  { value: "hemp", label: "原麻" },
];

const NARROW_VIEWPORT_PX = 900;
const FALLBACK_BOOK_GEOMETRY = { colW: 400, colH: 440 };
const FALLBACK_EINK_GEOMETRY = { colW: 360, colH: 430 };
const PEEK_PROGRESS = 0.045;

function resolveInitialMedium(
  defaultMedium: FolioMedium | undefined,
  compact: boolean,
): FolioMedium {
  const isNarrow =
    typeof window !== "undefined" && window.innerWidth < NARROW_VIEWPORT_PX;
  if (defaultMedium) {
    if ((compact || isNarrow) && defaultMedium === "book") {
      return "eink";
    }
    return defaultMedium;
  }
  if (compact || isNarrow) return "eink";
  return "book";
}

function resolveInitialPaperTone(
  defaultPaperTone: FolioPaperTone | undefined,
): FolioPaperTone {
  if (defaultPaperTone) return defaultPaperTone;
  if (
    typeof document !== "undefined" &&
    document.documentElement?.classList.contains("dark")
  ) {
    return "night-ink";
  }
  return "xuan";
}

function supportsFinePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: fine)").matches;
}

function isEditableOrInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest(
      "[contenteditable=''], [contenteditable='true'], [role='textbox'], [role='tab'], [role='slider']",
    ),
  );
}

/**
 * Deterministic fallback block height estimator used during SSR (`renderToStaticMarkup`),
 * jsdom unit tests, or hidden-container renders where `getBoundingClientRect().height === 0`.
 */
export function estimateBlocksHeight(
  blocks: readonly EditorialBlock[],
  colWidth = 380,
): number {
  if (blocks.length === 0) return 0;
  const charsPerLine = Math.max(18, Math.floor(colWidth / 14));
  let total = 0;

  for (const block of blocks) {
    switch (block.type) {
      case "h2": {
        const lines = Math.max(
          1,
          Math.ceil(block.text.length / Math.max(12, charsPerLine - 4)),
        );
        total += 44 + (lines - 1) * 24;
        break;
      }
      case "h3":
      case "h4": {
        const lines = Math.max(1, Math.ceil(block.text.length / charsPerLine));
        total += 30 + (lines - 1) * 20;
        break;
      }
      case "p": {
        const lines = Math.max(1, Math.ceil(block.text.length / charsPerLine));
        total += lines * 24 + (block.dropcap ? 12 : 0);
        break;
      }
      case "blockquote": {
        const lines = Math.max(
          1,
          Math.ceil(block.text.length / Math.max(14, charsPerLine - 3)),
        );
        total += 18 + lines * 22;
        break;
      }
      case "code": {
        const lines = Math.max(1, block.text.split("\n").length);
        total += 26 + lines * 18;
        break;
      }
      case "list": {
        let h = 0;
        for (const item of block.items) {
          const lines = Math.max(
            1,
            Math.ceil(item.length / Math.max(14, charsPerLine - 3)),
          );
          h += lines * 23 + 4;
        }
        total += h;
        break;
      }
      case "checklist": {
        let h = 0;
        for (const item of block.items) {
          const lines = Math.max(
            1,
            Math.ceil(item.text.length / Math.max(14, charsPerLine - 4)),
          );
          h += lines * 23 + 4;
        }
        total += h;
        break;
      }
      case "table": {
        total += 34 + (block.continued ? 20 : 0) + block.rows.length * 30;
        break;
      }
      case "figure": {
        total += 156 + (block.caption ? 22 : 0);
        break;
      }
      case "kpi": {
        total += 82;
        break;
      }
      case "pullquote": {
        const lines = Math.max(
          1,
          Math.ceil(block.text.length / Math.max(14, charsPerLine - 4)),
        );
        total += 26 + lines * 24;
        break;
      }
      case "callout": {
        const lines = Math.max(
          1,
          Math.ceil(block.text.length / Math.max(14, charsPerLine - 3)),
        );
        total += 40 + lines * 21;
        break;
      }
      case "stamp": {
        total += 76;
        break;
      }
      case "hr": {
        total += 20;
        break;
      }
      case "pagebreak": {
        break;
      }
    }
  }

  const gapCount = Math.max(0, blocks.length - 1);
  return Math.ceil(total + gapCount * 11);
}

function buildPagesSignature(pages: readonly FolioPage[]): string {
  return pages
    .map(
      (page) =>
        `${page.kind}:${page.blocks
          .map((b) =>
            b.type === "table"
              ? `${b.id}[${b.rows.length}:${b.continued ? 1 : 0}]`
              : b.id,
          )
          .join(",")}`,
    )
    .join("|");
}

function cloneMeasuredBlockNode(
  block: EditorialBlock,
  poolById: Map<string, HTMLElement>,
  tablePoolByHeader: Map<string, HTMLElement>,
): HTMLElement | null {
  const direct = poolById.get(block.id);
  const baseId = block.id.replace(/(?:--cont-\d+|__part_\d+|-part-\d+)$/, "");
  const sourceSlot =
    direct ??
    poolById.get(baseId) ??
    (block.type === "table"
      ? tablePoolByHeader.get(block.headers.join("\u001f"))
      : undefined);

  if (!sourceSlot) return null;
  const targetNode =
    sourceSlot.querySelector<HTMLElement>(".ys-ed-block") ??
    (sourceSlot.firstElementChild as HTMLElement | null);
  if (!targetNode) return null;

  const clone = targetNode.cloneNode(true) as HTMLElement;

  // Support accurate measurement of sliced continuation tables generated by paginateEditorialBlocks
  if (block.type === "table") {
    const tbody = clone.querySelector("tbody");
    if (tbody && tbody.children.length > block.rows.length) {
      const allRows = Array.from(tbody.children);
      const wantedKeys = new Set(
        block.rows.map((row) => row.join("\u001f")),
      );
      const matched: Element[] = [];
      for (const tr of allRows) {
        if (matched.length >= block.rows.length) break;
        const cells = Array.from(tr.querySelectorAll("td")).map((td) =>
          (td.textContent ?? "").trim(),
        );
        if (wantedKeys.has(cells.join("\u001f"))) {
          matched.push(tr);
        }
      }
      const chosen =
        matched.length === block.rows.length
          ? matched
          : allRows.slice(0, block.rows.length);
      tbody.replaceChildren(...chosen);
    }

    if (block.continued && !clone.querySelector(".ys-ed-table-continued")) {
      const cont = document.createElement("div");
      cont.className = "ys-ed-table-continued";
      cont.textContent = "续表";
      clone.insertBefore(cont, clone.firstChild);
    }
  }

  return clone;
}

function FolioPageContent({
  sheet,
  page,
  pageNum,
  totalPages,
  meta,
}: {
  sheet?: FolioSheet;
  page: FolioPage | undefined;
  pageNum: number;
  totalPages: number;
  meta: FolioDocumentMeta;
}) {
  if (sheet) return <div className="ys-print-sheet" data-sheet={sheet.id}>{sheet.body}</div>;
  if (!page) return null;
  if (page.kind === "title") {
    return <EditorialTitlePage meta={meta} />;
  }
  if (page.kind === "colophon") {
    return <EditorialColophonPage totalPages={totalPages} meta={meta} />;
  }

  const runningLeft =
    pageNum % 2 === 1 ? meta.title.slice(0, 18) : meta.kind;
  const footerLeft =
    pageNum % 2 === 1 ? "云枢 · 器物书斋" : (meta.issue ?? meta.kind);

  return (
    <>
      <div className="ys-folio-page-header">
        <span className="truncate">{runningLeft}</span>
        <span className="ys-folio-rh-chapter truncate">{page.chapter}</span>
      </div>
      <div className="ys-folio-page-flow">
        <EditorialBlocks blocks={page.blocks} />
      </div>
      <div className="ys-folio-page-footer">
        <span className="truncate">{footerLeft}</span>
        <span className="num shrink-0">
          第 {String(pageNum).padStart(2, "0")} /{" "}
          {String(totalPages).padStart(2, "0")} 页
        </span>
      </div>
    </>
  );
}

/**
 * FolioBook — UI-SYSTEM-V4 三介质交互书册与电纸书器物引擎。
 *
 * - 精装对开书（book）：麻布外封 + 真实动态页叠厚度 + 朱砂丝带目录 + 52px 外缘真跟手 3D 脊折翻页 + 底部页叠标尺
 * - 墨水屏电纸书（eink）：哑光机壳 + 内陷微颗粒屏面 + 前光暖度滑杆 + expressive 档克制换页微闪
 * - 长卷滚动（scroll）：完整书刊排版长卷，便于全文查找与跨段复制
 * - 真实离屏累积 DOM 测量自动分页 + ResizeObserver (80ms) + 阅读锚点保位（SSR/jsdom 自动退化为确定性高度估算）
 */
export function FolioBook({
  edition,
  content,
  meta,
  defaultMedium,
  defaultPaperTone,
  defaultFont = "serif",
  defaultCover = "indigo",
  compact = false,
  allowFullscreen = false,
  onRequestFullscreen,
  className,
  testId,
}: FolioBookProps) {
  const tocId = useId();
  const refsKey = meta?.refs?.join("\u001f") ?? "";
  const normalizedMeta = useMemo<Partial<FolioDocumentMeta> | undefined>(() => {
    if (!meta) return undefined;
    return {
      title: meta.title,
      kind: meta.kind,
      issue: meta.issue,
      summary: meta.summary,
      updatedAt: meta.updatedAt,
      refs: meta.refs ? [...meta.refs] : undefined,
    };
  }, [
    meta?.title,
    meta?.kind,
    meta?.issue,
    meta?.summary,
    meta?.updatedAt,
    refsKey,
  ]);

  const doc = useMemo<ParsedFolioDocument>(
    () => parseEditorialMarkdown(content, normalizedMeta),
    [content, normalizedMeta],
  );

  const [medium, setMedium] = useState<FolioMedium>(() =>
    resolveInitialMedium(defaultMedium, compact),
  );
  const [paperTone, setPaperTone] = useState<FolioPaperTone>(() =>
    resolveInitialPaperTone(defaultPaperTone),
  );
  const [font, setFont] = useState<FolioEditorialFont>(defaultFont);
  const [cover, setCover] = useState<FolioCoverTone>(defaultCover);
  const [einkWarmth, setEinkWarmth] = useState(22);
  const [einkFlashing, setEinkFlashing] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);

  const userPickedMediumRef = useRef(false);
  const scrollAnchor = useRef(0);
  const handleSelectMedium = useCallback((next: FolioMedium) => {
    const scroll = rootRef.current?.querySelector<HTMLElement>(".ys-folio-scroll-sheet");
    if (scroll && next !== "scroll") {
      // Capture once on a mode change, without measuring every scroll frame.
      const line = scroll.scrollTop + scroll.clientHeight / 3;
      const index = Array.from(scroll.children).findIndex(node =>
        node instanceof HTMLElement && node.offsetTop + node.offsetHeight > line);
      scrollAnchor.current = Math.max(0, index);
    }
    userPickedMediumRef.current = true;
    setMedium(next);
  }, []);

  // Deterministic SSR & initial paint pagination (immediately refined in useLayoutEffect via DOM sandbox)
  const fallbackPages = useMemo<FolioPage[]>(() => {
    const fallbackGeom =
      medium === "eink" ? FALLBACK_EINK_GEOMETRY : FALLBACK_BOOK_GEOMETRY;
    return paginateEditorialBlocks(doc, {
      includeTitlePage: true,
      ensureEvenPages: true,
      pageHeight: fallbackGeom.colH,
      measureBlocksHeight: (blocks) =>
        estimateBlocksHeight(blocks, fallbackGeom.colW),
    });
  }, [doc, medium]);

  const [measuredState, setMeasuredState] = useState<{
    docRef: ParsedFolioDocument;
    pages: FolioPage[];
    signature: string;
  } | null>(null);

  const [sheetSize, setSheetSize] = useState({ width: 480, height: 560 });
  const paginate = edition?.paginate;
  const sheets = useMemo(() => paginate?.({ ...sheetSize, medium }), [paginate, sheetSize, medium]);
  const printedPages = useMemo(() => sheets?.map((sheet, index): FolioPage => ({
    index, chapter: sheet.chapter, kind: index === 0 ? "title" : "body", blocks: [],
  })), [sheets]);
  const pages = printedPages ?? (
    measuredState && measuredState.docRef === doc
      ? measuredState.pages
      : fallbackPages);

  const totalPages = Math.max(1, pages.length);
  const totalSpreads = Math.max(1, Math.ceil(totalPages / 2));

  const [spreadIdx, setSpreadIdx] = useState(0);
  const [einkPageIdx, setEinkPageIdx] = useState(0);
  const [turnSession, setTurnSession] = useState<TurnSession | null>(null);

  const clampedSpreadIdx = Math.min(spreadIdx, totalSpreads - 1);
  const clampedEinkIdx = Math.min(einkPageIdx, totalPages - 1);

  // Refs for zero-re-render 3D turn painting and DOM measurement
  const rootRef = useRef<HTMLDivElement>(null);
  const bookSpreadRef = useRef<HTMLDivElement>(null);
  const einkScreenRef = useRef<HTMLDivElement>(null);
  const measureSandboxRef = useRef<HTMLDivElement>(null);
  const measurePoolRef = useRef<HTMLDivElement>(null);
  const measureStageRef = useRef<HTMLDivElement>(null);
  const turningLeafRef = useRef<HTMLDivElement>(null);
  const leafLightFrontRef = useRef<HTMLDivElement>(null);
  const leafLightBackRef = useRef<HTMLDivElement>(null);
  const underShadeLeftRef = useRef<HTMLDivElement>(null);
  const underShadeRightRef = useRef<HTMLDivElement>(null);
  const scrubTrackRef = useRef<HTMLDivElement>(null);
  const ribbonAnchorRef = useRef<HTMLDivElement>(null);
  const ribbonBtnRef = useRef<HTMLButtonElement>(null);

  const dragRef = useRef<EdgeDragState | null>(null);
  const scrubbingRef = useRef(false);
  const einkSwipeRef = useRef<{ id: number; x: number; y: number; dx: number } | null>(null);
  const swallowSwipeClick = useRef(false);
  const isAnimatingRef = useRef(false);
  const queuedSpread = useRef<number | null>(null);
  const peekFrame = useRef(0);
  const narrow = typeof window !== "undefined" && window.innerWidth < NARROW_VIEWPORT_PX;
  const turnSessionRef = useRef<TurnSession | null>(turnSession);
  turnSessionRef.current = turnSession;

  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const spreadIdxRef = useRef(clampedSpreadIdx);
  spreadIdxRef.current = clampedSpreadIdx;
  const einkIdxRef = useRef(clampedEinkIdx);
  einkIdxRef.current = clampedEinkIdx;
  const mediumRef = useRef(medium);
  mediumRef.current = medium;
  const totalSpreadsRef = useRef(totalSpreads);
  totalSpreadsRef.current = totalSpreads;
  const totalPagesRef = useRef(totalPages);
  totalPagesRef.current = totalPages;

  const einkFlashTimerRef = useRef<number | null>(null);

  // Paint a TurnFrame directly to compositor DOM nodes with zero React re-renders
  const paintTurnFrame = useCallback((frame: TurnFrame) => {
    const leaf = turningLeafRef.current;
    const lightFront = leafLightFrontRef.current;
    const lightBack = leafLightBackRef.current;
    const shadeLeft = underShadeLeftRef.current;
    const shadeRight = underShadeRightRef.current;

    if (!frame.active) {
      if (leaf) {
        leaf.style.transform = "";
        leaf.dataset.half = "first";
      }
      if (lightFront) lightFront.style.opacity = "0";
      if (lightBack) lightBack.style.opacity = "0";
      if (shadeLeft) shadeLeft.style.opacity = "0";
      if (shadeRight) shadeRight.style.opacity = "0";
      return;
    }

    if (leaf) {
      leaf.style.transform = `rotateY(${frame.angleDeg.toFixed(2)}deg)`;
      leaf.dataset.half = frame.half;
    }
    if (lightFront) lightFront.style.opacity = String(frame.lightFront);
    if (lightBack) lightBack.style.opacity = String(frame.lightBack);
    if (shadeRight) shadeRight.style.opacity = String(frame.underShadeNext);
    if (shadeLeft) shadeLeft.style.opacity = String(frame.underShadePrev);
  }, []);

  const controllerRef = useRef<FolioTurnController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createFolioTurnController({
      onFrame: paintTurnFrame,
      onFinish: (commit, targetSpread) => {
        isAnimatingRef.current = false;
        dragRef.current = null;
        if (commit) {
          const maxSpread = Math.max(0, totalSpreadsRef.current - 1);
          const bounded = Math.max(0, Math.min(maxSpread, targetSpread));
          setSpreadIdx(bounded);
          setEinkPageIdx(Math.min(totalPagesRef.current - 1, bounded * 2));
        }
        setTurnSession(null);
      },
    });
  }

  // Cleanup active rAF & flash timers on unmount
  useEffect(() => {
    const controller = controllerRef.current;
    return () => {
      controller?.cancel();
      if (peekFrame.current) cancelAnimationFrame(peekFrame.current);
      if (einkFlashTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(einkFlashTimerRef.current);
      }
    };
  }, []);

  // Re-apply frame synchronously on session start, and clear inline transforms when turn finishes
  useLayoutEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (turnSession) {
      const current = controller.getFrame();
      if (current.active) {
        paintTurnFrame(current);
      }
    } else {
      paintTurnFrame({
        active: false,
        dir: "next",
        progress: 0,
        half: "first",
        angleDeg: 0,
        lightFront: 0,
        lightBack: 0,
        underShadeNext: 0,
        underShadePrev: 0,
        targetSpread: spreadIdxRef.current,
      });
    }
  }, [turnSession, clampedSpreadIdx, paintTurnFrame]);

  // Cancel any in-flight turn when leaving book mode or switching document
  useEffect(() => {
    if (turnSessionRef.current || isAnimatingRef.current) {
      if (peekFrame.current) cancelAnimationFrame(peekFrame.current);
      queuedSpread.current = null;
      controllerRef.current?.cancel();
      isAnimatingRef.current = false;
      dragRef.current = null;
      setTurnSession(null);
    }
  }, [medium, doc, sheetSize]);

  // Responsive viewport auto-switch (< 900px -> eink) unless user explicitly chose a medium
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      if (compact || (userPickedMediumRef.current && !edition)) return;
      if (window.innerWidth < NARROW_VIEWPORT_PX && mediumRef.current === "book") {
        setMedium("eink");
      } else if (edition && !userPickedMediumRef.current && window.innerWidth >= NARROW_VIEWPORT_PX && mediumRef.current === "eink") {
        setMedium("book");
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [compact, edition]);

  // Close Ribbon TOC on outside click
  useEffect(() => {
    if (!tocOpen || typeof document === "undefined") return;
    const onPointerDown = (e: PointerEvent) => {
      const anchor = ribbonAnchorRef.current;
      if (anchor && e.target instanceof Node && !anchor.contains(e.target)) {
        setTocOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [tocOpen]);

  // Read the anchor blockId currently visible to the reader before re-paginating
  const getCurrentAnchorBlockId = useCallback((): string | null => {
    const curPages = pagesRef.current;
    if (mediumRef.current === "eink") {
      return curPages[einkIdxRef.current]?.blocks[0]?.id ?? null;
    }
    const leftIdx = spreadIdxRef.current * 2;
    return (
      curPages[leftIdx]?.blocks[0]?.id ??
      curPages[leftIdx + 1]?.blocks[0]?.id ??
      null
    );
  }, []);

  // Real off-screen cumulative DOM measurement + ResizeObserver (debounced 80ms) + reading anchor preservation
  const runDomMeasurement = useCallback(() => {
    if (typeof window === "undefined") return;
    const activeMedium = mediumRef.current;
    if (activeMedium === "scroll") return;
    if (paginate) {
      const area = activeMedium === "book" ? bookSpreadRef.current : einkScreenRef.current;
      if (area && area.clientHeight > 0) {
        const width = Math.floor(area.clientWidth / (activeMedium === "book" ? 2 : 1));
        const height = area.clientHeight;
        setSheetSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
      }
      return;
    }

    const sandbox = measureSandboxRef.current;
    const pool = measurePoolRef.current;
    const stage = measureStageRef.current;
    if (!sandbox || !pool || !stage) return;

    let colW =
      activeMedium === "eink"
        ? FALLBACK_EINK_GEOMETRY.colW
        : FALLBACK_BOOK_GEOMETRY.colW;
    let colH =
      activeMedium === "eink"
        ? FALLBACK_EINK_GEOMETRY.colH
        : FALLBACK_BOOK_GEOMETRY.colH;

    if (activeMedium === "book" && bookSpreadRef.current) {
      const rect = bookSpreadRef.current.getBoundingClientRect();
      if (rect.width > 200 && rect.height > 200) {
        colW = Math.max(240, Math.floor(rect.width / 2 - 70));
        colH = Math.max(280, Math.floor(rect.height - 134));
      }
    } else if (activeMedium === "eink" && einkScreenRef.current) {
      const rect = einkScreenRef.current.getBoundingClientRect();
      if (rect.width > 180 && rect.height > 200) {
        colW = Math.max(220, Math.floor(rect.width - 52));
        colH = Math.max(280, Math.floor(rect.height - 124));
      }
    }

    sandbox.style.width = `${colW}px`;

    const poolById = new Map<string, HTMLElement>();
    const tablePoolByHeader = new Map<string, HTMLElement>();
    const slots = pool.querySelectorAll<HTMLElement>("[data-measure-block-id]");
    slots.forEach((slot) => {
      const id = slot.dataset.measureBlockId;
      if (id) poolById.set(id, slot);
    });
    for (const block of doc.blocks) {
      if (block.type === "table") {
        const slot = poolById.get(block.id);
        if (slot) tablePoolByHeader.set(block.headers.join("\u001f"), slot);
      }
    }

    const anchorBlockId = getCurrentAnchorBlockId();

    let nextPages: FolioPage[];
    try {
      nextPages = paginateEditorialBlocks(doc, {
        includeTitlePage: true,
        ensureEvenPages: true,
        pageHeight: colH,
        measureBlocksHeight: (candidateBlocks) => {
          if (candidateBlocks.length === 0) return 0;
          stage.replaceChildren();
          let attached = 0;
          for (const block of candidateBlocks) {
            const cloned = cloneMeasuredBlockNode(
              block,
              poolById,
              tablePoolByHeader,
            );
            if (cloned) {
              stage.appendChild(cloned);
              attached += 1;
            }
          }
          if (attached === 0) {
            return estimateBlocksHeight(candidateBlocks, colW);
          }
          const measured = Math.ceil(stage.getBoundingClientRect().height);
          // SSR / jsdom / hidden container fallback when layout height is 0
          return measured > 0
            ? measured
            : estimateBlocksHeight(candidateBlocks, colW);
        },
      });
    } finally {
      stage.replaceChildren();
    }

    const nextSig = buildPagesSignature(nextPages);
    setMeasuredState((prev) => {
      if (prev && prev.docRef === doc && prev.signature === nextSig) {
        return prev;
      }
      return { docRef: doc, pages: nextPages, signature: nextSig };
    });

    const maxPage = Math.max(0, nextPages.length - 1);
    const maxSpread = Math.max(0, Math.ceil(nextPages.length / 2) - 1);
    if (anchorBlockId) {
      const anchoredIdx = findPageIndexForBlock(nextPages, anchorBlockId);
      if (anchoredIdx >= 0) {
        setEinkPageIdx(Math.min(maxPage, anchoredIdx));
        setSpreadIdx(Math.min(maxSpread, Math.floor(anchoredIdx / 2)));
        return;
      }
    }
    setEinkPageIdx((prev) => Math.min(maxPage, prev));
    setSpreadIdx((prev) => Math.min(maxSpread, prev));
  }, [doc, getCurrentAnchorBlockId, paginate]);

  useLayoutEffect(() => {
    runDomMeasurement();
  }, [runDomMeasurement, font, medium, compact]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    let timer: number | null = null;
    const observer = new ResizeObserver(() => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        runDomMeasurement();
      }, 80);
    });
    observer.observe(root);
    if (bookSpreadRef.current) observer.observe(bookSpreadRef.current);
    if (einkScreenRef.current) observer.observe(einkScreenRef.current);
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [runDomMeasurement, medium]);

  // Row counts can change even when the total page count stays the same.
  // Only a different issue resets reading progress to the cover.
  const priorEdition = useRef({ sheets, medium, issue: meta?.issue });
  useLayoutEffect(() => {
    const old = priorEdition.current;
    priorEdition.current = { sheets, medium, issue: meta?.issue };
    if (!old.sheets || !sheets) return;
    const scroll = rootRef.current?.querySelector<HTMLElement>(".ys-folio-scroll-sheet");
    if (meta?.issue !== old.issue) {
      setSpreadIdx(0);
      setEinkPageIdx(0);
      scroll?.scrollTo(0, 0);
      return;
    }
    if (old.medium === medium && (sheets === old.sheets || medium === "scroll" ||
      (sheets.length === old.sheets.length && sheets.every((p, i) => p.id === old.sheets?.[i]?.id)))) return;
    const index = old.medium === "scroll" ? scrollAnchor.current : old.medium === "eink" ? einkPageIdx : spreadIdx * 2;
    const sheet = old.sheets[index];
    if (!sheet) return;
    let next = sheets.findIndex(item => item.id === sheet.id);
    if (next < 0 && sheet.section) next = sheets.findIndex(item => item.section === sheet.section);
    if (next < 0) next = sheets.findIndex(item => item.chapter === sheet.chapter);
    if (next >= 0) {
      setSpreadIdx(Math.floor(next / 2));
      setEinkPageIdx(next);
      const anchor = scroll?.children[next];
      if (scroll && anchor instanceof HTMLElement) scroll.scrollTop = anchor.offsetTop;
    }
  }, [sheets, medium, spreadIdx, einkPageIdx, meta?.issue]);

  const jumpToSpread = useCallback((target: number) => {
    if (dragRef.current) return;
    const clamped = Math.max(0, Math.min(totalSpreadsRef.current - 1, target));
    if (isAnimatingRef.current) {
      queuedSpread.current = clamped;
      return;
    }
    const cur = spreadIdxRef.current;
    if (clamped === cur) return;
    if (peekFrame.current) cancelAnimationFrame(peekFrame.current);
    if (readMotionMode() === "reduced") {
      controllerRef.current?.cancel();
      setTurnSession(null);
      spreadIdxRef.current = clamped;
      setSpreadIdx(clamped);
      setEinkPageIdx(Math.min(totalPagesRef.current - 1, clamped * 2));
      return;
    }
    const dir: TurnDirection = clamped > cur ? "next" : "prev";
    const frame = controllerRef.current?.getFrame();
    isAnimatingRef.current = true;
    setTurnSession({ dir, fromSpread: cur, targetSpread: clamped, peeking: false });
    controllerRef.current?.animate({
      dir, targetSpread: clamped, commit: true, durationMs: Math.abs(clamped - cur) === 1 ? 420 : 360,
      fromProgress: frame?.active && frame.dir === dir ? frame.progress : 0,
    });
  }, []);

  const triggerTurn = useCallback((dir: TurnDirection) => {
    const origin = queuedSpread.current ?? (isAnimatingRef.current
      ? turnSessionRef.current?.targetSpread : undefined) ?? spreadIdxRef.current;
    jumpToSpread(origin + (dir === "next" ? 1 : -1));
  }, [jumpToSpread]);

  useLayoutEffect(() => {
    if (turnSession || queuedSpread.current == null) return;
    const next = queuedSpread.current;
    queuedSpread.current = null;
    jumpToSpread(next);
  }, [turnSession, jumpToSpread]);

  // E-Ink page navigation (flash ONLY when readMotionMode() === "expressive")
  const jumpToEinkPage = useCallback((targetPage: number, allowFlash: boolean) => {
    const maxPage = totalPagesRef.current - 1;
    const next = Math.max(0, Math.min(maxPage, targetPage));
    if (next === einkIdxRef.current) return;
    if (einkScreenRef.current) einkScreenRef.current.dataset.direction = next > einkIdxRef.current ? "next" : "prev";
    einkIdxRef.current = next;
    setEinkPageIdx(next);
    setSpreadIdx(Math.floor(next / 2));

    if (allowFlash && readMotionMode() === "expressive") {
      setEinkFlashing(false);
      if (einkFlashTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(einkFlashTimerRef.current);
      }
      if (typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          setEinkFlashing(true);
          einkFlashTimerRef.current = window.setTimeout(() => {
            setEinkFlashing(false);
            einkFlashTimerRef.current = null;
          }, 140);
        });
      }
    }
  }, []);

  const stepEink = useCallback(
    (delta: number) => {
      jumpToEinkPage(einkIdxRef.current + delta, true);
    },
    [jumpToEinkPage],
  );

  // Outer 52px edge drag + hover corner peek handlers
  const canTurnInDir = (dir: TurnDirection): boolean =>
    dir === "next"
      ? clampedSpreadIdx < totalSpreads - 1
      : clampedSpreadIdx > 0;

  const handleEdgePointerEnter = (
    dir: TurnDirection,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.pointerType !== "mouse" || !supportsFinePointer()) return;
    if (readMotionMode() === "reduced") return;
    if (isAnimatingRef.current || dragRef.current || !canTurnInDir(dir)) return;

    const target = dir === "next" ? clampedSpreadIdx + 1 : clampedSpreadIdx - 1;
    setTurnSession({
      dir,
      fromSpread: clampedSpreadIdx,
      targetSpread: target,
      peeking: true,
    });
    if (peekFrame.current) cancelAnimationFrame(peekFrame.current);
    const start = performance.now();
    const lift = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 120));
      controllerRef.current?.setManual(dir, PEEK_PROGRESS * (1 - (1 - t) ** 3), target);
      peekFrame.current = t < 1 ? requestAnimationFrame(lift) : 0;
    };
    peekFrame.current = requestAnimationFrame(lift);
  };

  const handleEdgePointerLeave = (dir: TurnDirection) => {
    if (dragRef.current || isAnimatingRef.current) return;
    if (peekFrame.current) cancelAnimationFrame(peekFrame.current);
    if (turnSessionRef.current?.peeking && turnSessionRef.current.dir === dir) {
      controllerRef.current?.cancel();
      setTurnSession(null);
    }
  };

  const handleEdgePointerDown = (
    dir: TurnDirection,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0 || !e.isPrimary) return;
    if (isAnimatingRef.current || !canTurnInDir(dir)) return;

    e.preventDefault();
    const target = dir === "next" ? clampedSpreadIdx + 1 : clampedSpreadIdx - 1;

    if (peekFrame.current) cancelAnimationFrame(peekFrame.current);
    const reduced = readMotionMode() === "reduced";
    e.currentTarget.setPointerCapture(e.pointerId);
    const spreadWidth =
      bookSpreadRef.current?.getBoundingClientRect().width ?? 820;

    if (!reduced) setTurnSession({
      dir,
      fromSpread: clampedSpreadIdx,
      targetSpread: target,
      peeking: false,
    });

    const initialProgress =
      turnSessionRef.current?.peeking && turnSessionRef.current.dir === dir
        ? controllerRef.current?.getFrame().progress ?? 0
        : 0;

    dragRef.current = {
      pointerId: e.pointerId,
      dir,
      targetSpread: target,
      startX: e.clientX, initialProgress, reduced,
      lastX: e.clientX,
      lastT: performance.now(),
      vel: 0,
      progress: initialProgress,
      span: Math.max(240, spreadWidth * 0.68),
      moved: false,
    };
    if (!reduced) controllerRef.current?.setManual(dir, initialProgress, target);
  };

  const handleEdgePointerMove = (
    dir: TurnDirection,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.dir !== dir || drag.pointerId !== e.pointerId) return;

    const dx =
      dir === "next" ? drag.startX - e.clientX : e.clientX - drag.startX;
    if (Math.abs(dx) > 5) drag.moved = true;

    const now = performance.now();
    const dt = Math.max(8, now - drag.lastT);
    const step =
      dir === "next" ? drag.lastX - e.clientX : e.clientX - drag.lastX;
    drag.vel = step / dt;
    drag.lastX = e.clientX;
    drag.lastT = now;
    drag.progress = Math.max(0, Math.min(1, drag.initialProgress + dx / drag.span));

    if (!drag.reduced) controllerRef.current?.setManual(dir, drag.progress, drag.targetSpread);
  };

  const finishEdgeDrag = (
    dir: TurnDirection,
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.dir !== dir || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (performance.now() - drag.lastT > 90) drag.vel = 0;
    if (drag.reduced) {
      if (!cancelled && (!drag.moved || shouldCommitTurn(drag.progress, drag.vel))) jumpToSpread(drag.targetSpread);
      return;
    }
    isAnimatingRef.current = true;
    if (cancelled) {
      controllerRef.current?.animate({
        dir: drag.dir,
        fromProgress: drag.progress,
        commit: false,
        targetSpread: drag.targetSpread,
      });
      return;
    }

    if (!drag.moved) {
      // Pure click on the edge zone triggers a full smooth turn
      controllerRef.current?.animate({
        dir: drag.dir,
        fromProgress: drag.progress,
        commit: true,
        targetSpread: drag.targetSpread,
        durationMs: 420,
      });
      return;
    }

    const commit = shouldCommitTurn(drag.progress, drag.vel);
    const toProgress = commit ? 1 : 0;
    const durationMs = Math.max(
      220,
      Math.round(Math.abs(toProgress - drag.progress) * 440),
    );
    controllerRef.current?.animate({
      dir: drag.dir,
      fromProgress: drag.progress,
      commit,
      targetSpread: drag.targetSpread,
      durationMs,
    });
  };

  // Bottom edge scrubber pointer dragging
  const scrubFromClientX = useCallback((clientX: number) => {
    const track = scrubTrackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (totalSpreadsRef.current - 1));
    if (idx !== spreadIdxRef.current) {
      controllerRef.current?.cancel();
      isAnimatingRef.current = false;
      dragRef.current = null;
      setTurnSession(null);
      setSpreadIdx(idx);
      setEinkPageIdx(Math.min(totalPagesRef.current - 1, idx * 2));
    }
  }, []);

  const handleScrubPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    scrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubFromClientX(e.clientX);
  };

  const handleScrubPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubFromClientX(e.clientX);
  };

  const handleScrubPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleScrubKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      triggerTurn("next");
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      triggerTurn("prev");
    } else if (e.key === "Home") {
      e.preventDefault();
      jumpToSpread(0);
    } else if (e.key === "End") {
      e.preventDefault();
      jumpToSpread(totalSpreads - 1);
    }
  };

  // Only the visual sheet follows the finger. Vertical scrolling and pinch
  // zoom stay native, and a cancelled swipe must never open a day detail.
  const handleEinkPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    swallowSwipeClick.current = false;
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    einkSwipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0 };
  };

  const handleEinkPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const swipe = einkSwipeRef.current;
    if (!edition || !swipe || swipe.id !== e.pointerId) return;
    const dx = e.clientX - swipe.x;
    if (Math.abs(dx) < 6 || Math.abs(dx) < 1.3 * Math.abs(e.clientY - swipe.y)) return;
    swipe.dx = dx;
    if (readMotionMode() === "reduced") return;
    const sheet = e.currentTarget.querySelector<HTMLElement>(".ys-print-sheet");
    if (sheet) sheet.style.translate = Math.round(44 * Math.tanh(dx / 165)) + "px 0";
  };

  const finishEinkSwipe = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const swipe = einkSwipeRef.current;
    if (!swipe || swipe.id !== e.pointerId) return;
    einkSwipeRef.current = null;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    const horizontal = !cancelled && Math.abs(dx) >= 48 && Math.abs(dx) > 1.3 * Math.abs(dy);
    const sheet = e.currentTarget.querySelector<HTMLElement>(".ys-print-sheet");
    swallowSwipeClick.current = horizontal || Math.abs(swipe.dx) > 8;
    if (sheet && sheet.style.translate) {
      const from = sheet.style.translate;
      sheet.style.removeProperty("translate");
      if (readMotionMode() !== "reduced") {
        sheet.animate([{ translate: from }, { translate: "0px 0" }], { duration: 230, easing: "cubic-bezier(.16,1,.3,1)" });
      }
    }
    if (horizontal) stepEink(dx < 0 ? 1 : -1);
  };

  // Keyboard navigation when focused/active inside FolioBook
  const handleRootKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      if (tocOpen) {
        e.preventDefault();
        e.stopPropagation();
        setTocOpen(false);
        ribbonBtnRef.current?.focus();
      }
      return;
    }

    if (e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey || isEditableOrInteractiveTarget(e.target)) return;

    if (e.key === "ArrowRight" || e.key === "PageDown") {
      if (medium === "book") {
        e.preventDefault();
        triggerTurn("next");
      } else if (medium === "eink") {
        e.preventDefault();
        stepEink(1);
      }
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      if (medium === "book") {
        e.preventDefault();
        triggerTurn("prev");
      } else if (medium === "eink") {
        e.preventDefault();
        stepEink(-1);
      }
    } else if (e.key === "Home") {
      if (medium === "book") {
        e.preventDefault();
        jumpToSpread(0);
      } else if (medium === "eink") {
        e.preventDefault();
        jumpToEinkPage(0, false);
      }
    } else if (e.key === "End") {
      if (medium === "book") {
        e.preventDefault();
        jumpToSpread(totalSpreads - 1);
      } else if (medium === "eink") {
        e.preventDefault();
        jumpToEinkPage(totalPages - 1, false);
      }
    }
  };

  // Compute pages displayed on base left/right spread AND on turning leaf faces (zero-flicker handoff)
  const displayLeftPageIdx =
    turnSession && turnSession.dir === "prev"
      ? turnSession.targetSpread * 2
      : clampedSpreadIdx * 2;
  const displayRightPageIdx =
    turnSession && turnSession.dir === "next"
      ? turnSession.targetSpread * 2 + 1
      : clampedSpreadIdx * 2 + 1;

  const leafFrontPageIdx = turnSession
    ? turnSession.dir === "next"
      ? turnSession.fromSpread * 2 + 1
      : turnSession.fromSpread * 2
    : -1;
  const leafBackPageIdx = turnSession
    ? turnSession.dir === "next"
      ? turnSession.targetSpread * 2
      : turnSession.targetSpread * 2 + 1
    : -1;

  const spreadRatio =
    totalSpreads <= 1 ? 0.5 : clampedSpreadIdx / (totalSpreads - 1);
  const leftStackWidth = Math.round(3 + spreadRatio * 13);
  const rightStackWidth = Math.round(3 + (1 - spreadRatio) * 13);
  const needlePct = spreadRatio * 100;

  const tocEntries = useMemo(() => sheets ? sheets.map(({ id, chapter }, i) => ({
    id, label: chapter, pageNumber: i + 1, spreadIndex: Math.floor(i / 2),
  })) : extractFolioToc(pages), [pages, sheets]);
  const controls = edition && sheets ? edition.controls({
    medium, testId,
    index: medium === "book" ? clampedSpreadIdx : clampedEinkIdx,
    labels: medium === "book"
      ? Array.from({ length: totalSpreads }, (_, i) => sheets.slice(i * 2, i * 2 + 2).map(p => p.chapter).join(" · "))
      : sheets.map(p => p.chapter),
    go: index => medium === "book" ? jumpToSpread(index) : jumpToEinkPage(index, true),
    step: direction => medium === "book" ? triggerTurn(direction === 1 ? "next" : "prev") : stepEink(direction),
  }) : null;

  const einkPage = pages[clampedEinkIdx];
  const einkWarmthUnit = (einkWarmth / 100).toFixed(2);

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={handleRootKeyDown}
      data-testid={testId ?? "folio-book"}
      data-editorial="true"
      data-edition={edition ? "print" : undefined}
      data-tools={edition?.showTools || undefined}
      data-medium={medium}
      data-paper-tone={paperTone}
      data-editorial-font={font}
      data-cover={cover}
      data-compact={compact ? "true" : undefined}
      className={cn(
        "ys-folio-root min-w-0 max-w-full overflow-x-clip focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        className,
      )}
    >
      {/* Compact Top Control Ribbon */}
      <div
        className="ys-folio-toolbar"
        hidden={!!edition && !edition.showTools}
        data-testid={testId ? `${testId}-toolbar` : "folio-toolbar"}
      >
        <div className="flex flex-wrap items-center gap-2">
          <SubNav
            size="sm"
            ariaLabel="阅读介质切换"
            testId={testId ? `${testId}-medium` : "folio-medium"}
            value={medium}
            onChange={handleSelectMedium}
            options={edition && narrow ? MEDIUM_OPTIONS.filter(option => option.value !== "book") : MEDIUM_OPTIONS}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {edition && medium === "eink" && <label className="ys-folio-eink-warmth-ctrl">
            暖度 <input type="range" min={0} max={100} value={einkWarmth} aria-label="前光暖度"
              onChange={event => setEinkWarmth(Number(event.target.value))} />
          </label>}
          {/* Three paper tones */}
          <div
            role="group"
            aria-label="书纸色调"
            className="inline-flex items-center gap-1.5"
          >
            <span className="text-2xs text-muted-foreground">纸色</span>
            {PAPER_TONE_OPTIONS.map((opt) => {
              const active = paperTone === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-label={opt.label}
                  title={opt.label}
                  aria-pressed={active}
                  data-paper-tone={opt.value}
                  data-swatch={opt.value}
                  data-active={active ? "true" : "false"}
                  data-testid={
                    testId
                      ? `${testId}-tone-${opt.value}`
                      : `folio-tone-${opt.value}`
                  }
                  onClick={() => setPaperTone(opt.value)}
                  style={{ backgroundColor: "var(--folio-paper)" }}
                  className={cn(
                    "ys-folio-swatch focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                    active && "is-active",
                  )}
                />
              );
            })}
          </div>

          {/* Two editorial fonts */}
          <SubNav
            size="sm"
            ariaLabel="书刊字体"
            testId={testId ? `${testId}-font` : "folio-font"}
            value={font}
            onChange={setFont}
            options={FONT_OPTIONS}
          />

          {/* Three linen covers (Book mode only) */}
          {medium === "book" && (
            <div
              role="group"
              aria-label="布封配色"
              className="inline-flex items-center gap-1.5"
            >
              <span className="text-2xs text-muted-foreground">布封</span>
              {COVER_TONE_OPTIONS.map((opt) => {
                const active = cover === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-label={opt.label}
                    title={opt.label}
                    aria-pressed={active}
                    data-cover={opt.value}
                    data-swatch={opt.value}
                    data-active={active ? "true" : "false"}
                    data-testid={
                      testId
                        ? `${testId}-cover-${opt.value}`
                        : `folio-cover-${opt.value}`
                    }
                    onClick={() => setCover(opt.value)}
                    style={{ backgroundColor: "var(--linen-bg)" }}
                    className={cn(
                      "ys-folio-swatch focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                      active && "is-active",
                    )}
                  />
                );
              })}
            </div>
          )}

          {/* Optional Fullscreen Study trigger */}
          {allowFullscreen && onRequestFullscreen && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onRequestFullscreen}
              data-testid={
                testId ? `${testId}-fullscreen` : "folio-fullscreen-btn"
              }
            >
              <Maximize2
                className="size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>全屏精读</span>
            </Button>
          )}
        </div>
      </div>

      {/* 1. Hardcover Book Spread View */}
      {medium === "book" && (
        <div
          className="ys-folio-book-arena"
          data-testid={testId ? `${testId}-book-arena` : "folio-book-arena"}
        >
          <div className="ys-folio-stage-wrap">
            <div className="ys-folio-hardcover">
              {/* Top Cinnabar Bookmark Ribbon TOC */}
              <div ref={ribbonAnchorRef} className="ys-folio-ribbon-anchor">
                <button
                  ref={ribbonBtnRef}
                  type="button"
                  className="ys-folio-ribbon-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-expanded={tocOpen}
                  aria-controls={tocId}
                  aria-label="展开或收起章节目录"
                  title="朱砂书签 · 章节目录"
                  data-testid={
                    testId ? `${testId}-ribbon-btn` : "folio-ribbon-btn"
                  }
                  onClick={() => setTocOpen((prev) => !prev)}
                />
                <div
                  id={tocId}
                  className={cn("ys-folio-ribbon-toc", tocOpen && "is-open")}
                  role="region"
                  aria-label="章节目录"
                  aria-hidden={!tocOpen}
                  inert={!tocOpen}
                  data-testid={
                    testId ? `${testId}-ribbon-toc` : "folio-ribbon-toc"
                  }
                >
                  <div className="ys-folio-ribbon-head">
                    <span>朱砂书签 · 目录</span>
                    <span className="num text-2xs opacity-65">TOC</span>
                  </div>
                  <ul className="ys-folio-ribbon-list">
                    {tocEntries.map((entry) => {
                      const isCurrent = entry.spreadIndex === clampedSpreadIdx;
                      return (
                        <li key={entry.id}>
                          <button
                            type="button"
                            className={cn(
                              "ys-folio-ribbon-item flex w-full items-center justify-between gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isCurrent && "is-current",
                            )}
                            aria-current={isCurrent ? "page" : undefined}
                            onClick={() => {
                              setTocOpen(false);
                              jumpToSpread(entry.spreadIndex);
                            }}
                          >
                            <span className="truncate">{entry.label}</span>
                            <span className="num shrink-0 text-2xs opacity-65">
                              P.{String(entry.pageNumber).padStart(2, "0")}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>

              {/* Book Block: Left Page Stack + Spread + Right Page Stack */}
              <div className="ys-folio-block">
                <div
                  className="ys-folio-stack-edge is-left"
                  style={
                    { "--stack-w": `${leftStackWidth}px` } as CSSProperties
                  }
                  aria-hidden="true"
                />

                <div ref={bookSpreadRef} className="ys-folio-spread">
                  {/* Left Static Page */}
                  <article
                    className="ys-folio-page is-left"
                    data-testid={
                      testId ? `${testId}-page-left` : "folio-page-left"
                    }
                  >
                    <div
                      ref={underShadeLeftRef}
                      className="ys-folio-under-shade"
                      aria-hidden="true"
                    />
                    <FolioPageContent
                      sheet={sheets?.[displayLeftPageIdx]}
                      page={pages[displayLeftPageIdx]}
                      pageNum={displayLeftPageIdx + 1}
                      totalPages={totalPages}
                      meta={doc.meta}
                    />
                  </article>

                  {/* Right Static Page */}
                  <article
                    className="ys-folio-page is-right"
                    data-testid={
                      testId ? `${testId}-page-right` : "folio-page-right"
                    }
                  >
                    <div
                      ref={underShadeRightRef}
                      className="ys-folio-under-shade"
                      aria-hidden="true"
                    />
                    <FolioPageContent
                      sheet={sheets?.[displayRightPageIdx]}
                      page={pages[displayRightPageIdx]}
                      pageNum={displayRightPageIdx + 1}
                      totalPages={totalPages}
                      meta={doc.meta}
                    />
                  </article>

                  {/* 3D Spine-Fold Turning Leaf (WebKit Zero Bleed-Through) */}
                  <div
                    ref={turningLeafRef}
                    className={cn(
                      "ys-folio-turning-leaf",
                      turnSession && "is-active",
                      turnSession?.dir === "next" && "dir-next",
                      turnSession?.dir === "prev" && "dir-prev",
                    )}
                    inert
                    data-half="first"
                    aria-hidden="true"
                  >
                    <div className="ys-folio-leaf-face ys-folio-leaf-front">
                      {turnSession && leafFrontPageIdx >= 0 && (
                        <article
                          className={cn(
                            "ys-folio-page",
                            turnSession.dir === "next"
                              ? "is-right"
                              : "is-left",
                          )}
                        >
                          <FolioPageContent
                            sheet={sheets?.[leafFrontPageIdx]}
                            page={pages[leafFrontPageIdx]}
                            pageNum={leafFrontPageIdx + 1}
                            totalPages={totalPages}
                            meta={doc.meta}
                          />
                        </article>
                      )}
                      <div
                        ref={leafLightFrontRef}
                        className="ys-folio-leaf-lighting"
                      />
                    </div>
                    <div className="ys-folio-leaf-face ys-folio-leaf-back">
                      {turnSession && leafBackPageIdx >= 0 && (
                        <article
                          className={cn(
                            "ys-folio-page",
                            turnSession.dir === "next"
                              ? "is-left"
                              : "is-right",
                          )}
                        >
                          <FolioPageContent
                            sheet={sheets?.[leafBackPageIdx]}
                            page={pages[leafBackPageIdx]}
                            pageNum={leafBackPageIdx + 1}
                            totalPages={totalPages}
                            meta={doc.meta}
                          />
                        </article>
                      )}
                      <div
                        ref={leafLightBackRef}
                        className="ys-folio-leaf-lighting"
                      />
                    </div>
                  </div>

                  {/* Outer 52px Edge Drag & Hover Peek Zones (inner text remains 100% natively selectable) */}
                  <div
                    className={cn(
                      "ys-folio-edge-zone is-left",
                      clampedSpreadIdx <= 0 && "is-disabled",
                    )}
                    title="拖拽或点击翻到上一跨页"
                    aria-hidden="true"
                    data-testid={
                      testId ? `${testId}-edge-left` : "folio-edge-left"
                    }
                    onPointerEnter={(e) => handleEdgePointerEnter("prev", e)}
                    onPointerLeave={() => handleEdgePointerLeave("prev")}
                    onPointerDown={(e) => handleEdgePointerDown("prev", e)}
                    onPointerMove={(e) => handleEdgePointerMove("prev", e)}
                    onPointerUp={(e) => finishEdgeDrag("prev", e, false)}
                    onPointerCancel={(e) => finishEdgeDrag("prev", e, true)}
                    onLostPointerCapture={(e) => finishEdgeDrag("prev", e, true)}
                  >
                    <div className="ys-folio-corner-ear" />
                  </div>

                  <div
                    className={cn(
                      "ys-folio-edge-zone is-right",
                      clampedSpreadIdx >= totalSpreads - 1 && "is-disabled",
                    )}
                    title="拖拽或点击翻到下一跨页"
                    aria-hidden="true"
                    data-testid={
                      testId ? `${testId}-edge-right` : "folio-edge-right"
                    }
                    onPointerEnter={(e) => handleEdgePointerEnter("next", e)}
                    onPointerLeave={() => handleEdgePointerLeave("next")}
                    onPointerDown={(e) => handleEdgePointerDown("next", e)}
                    onPointerMove={(e) => handleEdgePointerMove("next", e)}
                    onPointerUp={(e) => finishEdgeDrag("next", e, false)}
                    onPointerCancel={(e) => finishEdgeDrag("next", e, true)}
                    onLostPointerCapture={(e) => finishEdgeDrag("next", e, true)}
                  >
                    <div className="ys-folio-corner-ear" />
                  </div>
                </div>

                <div
                  className="ys-folio-stack-edge is-right"
                  style={
                    { "--stack-w": `${rightStackWidth}px` } as CSSProperties
                  }
                  aria-hidden="true"
                />
              </div>
            </div>
          </div>

          {/* Bottom Page-Stack Thickness Scrubber */}
          {!edition && <div
            className="ys-folio-scrubber"
            data-testid={testId ? `${testId}-scrubber` : "folio-scrubber"}
          >
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              disabled={clampedSpreadIdx <= 0}
              aria-label="上一跨页"
              data-testid={
                testId ? `${testId}-prev-spread` : "folio-prev-spread"
              }
              onClick={() => triggerTurn("prev")}
            >
              <ChevronLeft
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Button>

            <div
              ref={scrubTrackRef}
              role="slider"
              tabIndex={0}
              aria-label="跨页进度标尺"
              aria-valuemin={1}
              aria-valuemax={totalSpreads}
              aria-valuenow={clampedSpreadIdx + 1}
              aria-valuetext={`跨页 ${clampedSpreadIdx + 1} / ${totalSpreads}`}
              title="拖动标尺快速翻阅"
              className="ys-folio-scrub-track focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              onPointerDown={handleScrubPointerDown}
              onPointerMove={handleScrubPointerMove}
              onPointerUp={handleScrubPointerEnd}
              onPointerCancel={handleScrubPointerEnd}
              onKeyDown={handleScrubKeyDown}
            >
              <div className="ys-folio-scrub-ticks" aria-hidden="true">
                {Array.from({ length: totalSpreads }, (_, idx) => (
                  <span
                    key={idx}
                    className={cn(
                      "ys-folio-scrub-tick",
                      (idx === 0 || idx === totalSpreads - 1) && "is-major",
                      idx === clampedSpreadIdx && "is-active",
                    )}
                  />
                ))}
              </div>
              <div
                className="ys-folio-scrub-needle"
                style={{ left: `${needlePct}%` }}
                aria-hidden="true"
              />
            </div>

            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              disabled={clampedSpreadIdx >= totalSpreads - 1}
              aria-label="下一跨页"
              data-testid={
                testId ? `${testId}-next-spread` : "folio-next-spread"
              }
              onClick={() => triggerTurn("next")}
            >
              <ChevronRight
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Button>

            <span
              className="ys-folio-scrub-meta num"
              data-testid={
                testId ? `${testId}-spread-counter` : "folio-spread-counter"
              }
            >
              跨页 {clampedSpreadIdx + 1} / {totalSpreads}
            </span>
          </div>}
        </div>
      )}

      {/* 2. E-Ink Reader View */}
      {medium === "eink" && (
        <div
          className="ys-folio-eink-arena"
          data-testid={testId ? `${testId}-eink-arena` : "folio-eink-arena"}
        >
          <div className="ys-folio-eink-device">
            {!edition && <div className="ys-folio-eink-bezel-top">
              <span>YUNSHU FOLIO · E-INK</span>
              <span
                className="num"
                data-testid={
                  testId ? `${testId}-eink-counter` : "folio-eink-counter"
                }
              >
                P.{String(clampedEinkIdx + 1).padStart(2, "0")} /{" "}
                {String(totalPages).padStart(2, "0")}
              </span>
            </div>}

            <div
              ref={einkScreenRef}
              className={cn(
                "ys-folio-eink-screen",
                einkFlashing && "is-flashing",
              )}
              style={{ "--eink-warmth": einkWarmthUnit } as CSSProperties}
              onPointerDown={handleEinkPointerDown}
              onPointerMove={handleEinkPointerMove}
              onPointerUp={e => finishEinkSwipe(e, false)}
              onPointerCancel={e => finishEinkSwipe(e, true)}
              onClickCapture={e => {
                if (swallowSwipeClick.current && e.detail !== 0) {
                  e.stopPropagation();
                  e.preventDefault();
                  swallowSwipeClick.current = false;
                }
              }}
            >
              <div
                className="ys-folio-eink-warmth"
                style={{ "--eink-warmth": einkWarmthUnit } as CSSProperties}
                aria-hidden="true"
              />

              {!edition && <><button
                type="button"
                className="ys-folio-eink-tap is-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="上一页"
                disabled={clampedEinkIdx <= 0}
                onClick={() => stepEink(-1)}
              />
              <button
                type="button"
                className="ys-folio-eink-tap is-right focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="下一页"
                disabled={clampedEinkIdx >= totalPages - 1}
                onClick={() => stepEink(1)}
              /></>}
              <div key={sheets?.[clampedEinkIdx]?.id} className="ys-folio-page relative z-2 flex h-full flex-col">
                <FolioPageContent
                  sheet={sheets?.[clampedEinkIdx]}
                  page={einkPage}
                  pageNum={clampedEinkIdx + 1}
                  totalPages={totalPages}
                  meta={doc.meta}
                />
              </div>
            </div>

            {!edition && <div className="ys-folio-eink-controls">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={clampedEinkIdx <= 0}
                  data-testid={
                    testId ? `${testId}-eink-prev` : "folio-eink-prev"
                  }
                  onClick={() => stepEink(-1)}
                >
                  <ChevronLeft
                    className="size-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>上页</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={clampedEinkIdx >= totalPages - 1}
                  data-testid={
                    testId ? `${testId}-eink-next` : "folio-eink-next"
                  }
                  onClick={() => stepEink(1)}
                >
                  <span>下页</span>
                  <ChevronRight
                    className="size-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </Button>
              </div>

              <label className="ys-folio-eink-warmth-ctrl">
                <Sun
                  className="size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>前光暖度</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={einkWarmth}
                  aria-label="前光暖度"
                  data-testid={
                    testId ? `${testId}-eink-warmth` : "folio-eink-warmth"
                  }
                  onChange={(e) => setEinkWarmth(Number(e.target.value))}
                />
              </label>
            </div>}
          </div>
        </div>
      )}

      {/* 3. Continuous Scroll Sheet View */}
      {medium === "scroll" && (
        <div
          className="ys-folio-scroll-sheet"
          data-testid={testId ? `${testId}-scroll-sheet` : "folio-scroll-sheet"}
        >
          {sheets ? sheets.map(sheet =>
            <div className="ys-print-sheet" data-sheet={sheet.id} key={sheet.id}>{sheet.body}</div>
          ) : <div className="ys-folio-scroll-inner">
            <header className="mb-5 border-b border-border pb-4">
              <div className="ys-ed-issue-row">
                <span className="num">
                  {doc.meta.issue ?? doc.meta.updatedAt ?? "FOLIO"}
                </span>
                <span className="ys-ed-seal-square">{doc.meta.kind}</span>
              </div>
              <h2 className="ys-ed-cover-title">{doc.meta.title}</h2>
              {doc.meta.summary && (
                <p className="ys-ed-cover-summary">{doc.meta.summary}</p>
              )}
              {doc.meta.refs && doc.meta.refs.length > 0 && (
                <div className="ys-ed-ref-pills mt-3">
                  {doc.meta.refs.map((ref) => (
                    <span key={ref} className="ys-ed-ref-pill">
                      {ref}
                    </span>
                  ))}
                </div>
              )}
            </header>

            <EditorialBlocks blocks={doc.blocks} />
          </div>}
        </div>
      )}
      {controls}

      {/* Off-Screen Cumulative DOM Measurement Sandbox (inherits exact editorial font & tokens) */}
      {!edition && <div
        ref={measureSandboxRef}
        className="ys-folio-measure-sandbox"
        data-folio-measure-sandbox="true"
        aria-hidden="true"
      >
        <div
          ref={measurePoolRef}
          className="ys-folio-page-flow"
          style={{ overflow: "visible", height: "auto" }}
        >
          {doc.blocks.map((block) => (
            <div key={block.id} data-measure-block-id={block.id}>
              <EditorialBlocks blocks={[block]} />
            </div>
          ))}
        </div>
        <div
          ref={measureStageRef}
          className="ys-folio-page-flow"
          style={{ overflow: "visible", height: "auto" }}
        />
      </div>}
    </div>
  );
}
