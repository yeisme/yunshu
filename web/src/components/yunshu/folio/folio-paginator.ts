import type { EditorialBlock, ParsedFolioDocument } from "./editorial-markdown";

export interface FolioPage {
  index: number;
  kind: "title" | "body" | "colophon";
  chapter: string;
  blocks: EditorialBlock[];
}

export interface PaginateOptions {
  includeTitlePage?: boolean;
  ensureEvenPages?: boolean;
  pageHeight: number;
  measureBlocksHeight: (blocks: EditorialBlock[]) => number;
}

export interface FolioTocEntry {
  id: string;
  label: string;
  pageNumber: number;
  spreadIndex: number;
}

type TableBlock = Extract<EditorialBlock, { type: "table" }>;

const TABLE_CONTINUATION_SUFFIX_RE = /--cont-\d+$/;
const CHAPTER_PREFIX_RE = /^卷[一二三四五六七八九十百千零〇\d]+\s*·\s*/;

function isHeadingBlock(block: EditorialBlock): boolean {
  return block.type === "h2" || block.type === "h3" || block.type === "h4";
}

function safeMeasure(
  measureBlocksHeight: (blocks: EditorialBlock[]) => number,
  blocks: EditorialBlock[],
): number {
  if (blocks.length === 0) return 0;
  const h = measureBlocksHeight(blocks);
  return Number.isFinite(h) && h > 0 ? h : 0;
}

function makeTableChunk(
  table: TableBlock,
  rowStart: number,
  rowCount: number,
  partIndex: number,
): TableBlock {
  const continued = partIndex > 0;
  return {
    ...table,
    id: continued ? `${table.id}--cont-${partIndex}` : table.id,
    rows: table.rows.slice(rowStart, rowStart + rowCount),
    ...(continued ? { continued: true } : {}),
  };
}

/**
 * Collect a heading plus any immediately consecutive subheadings and the first
 * following non-pagebreak block so a heading is never stranded alone at the
 * bottom of a page (widow/orphan keep-with-next protection).
 */
function buildHeadingKeepGroup(
  blocks: readonly EditorialBlock[],
  startIndex: number,
  pageHeight: number,
  measure: (list: EditorialBlock[]) => number,
): EditorialBlock[] {
  const group: EditorialBlock[] = [];
  let j = startIndex;

  while (j < blocks.length) {
    const candidate = blocks[j]!;
    if (candidate.type === "pagebreak") break;
    group.push(candidate);
    if (!isHeadingBlock(candidate)) {
      // If the block immediately following the heading is an oversized table,
      // keep the heading with at least the table header + first row.
      if (
        candidate.type === "table" &&
        candidate.rows.length > 1 &&
        measure([candidate]) > pageHeight
      ) {
        group[group.length - 1] = makeTableChunk(candidate, 0, 1, 0);
      }
      break;
    }
    j += 1;
  }

  return group;
}

/**
 * Paginate parsed Song Editorial blocks using real cumulative height measurement.
 * Enforces:
 * - Widow/orphan keep-with-next protection for h2/h3/h4 headings
 * - Explicit pagebreak boundaries
 * - Atomic block preservation for kpi/pullquote/callout/figure/code/stamp & normal blocks
 * - Oversized table automatic row-splitting with repeated headers and `continued: true`
 * - Optional title page and even-page colophon padding
 */
export function paginateEditorialBlocks(
  doc: ParsedFolioDocument,
  options: PaginateOptions,
): FolioPage[] {
  const includeTitlePage = options.includeTitlePage !== false;
  const ensureEvenPages = options.ensureEvenPages !== false;
  const pageHeight = Math.max(1, options.pageHeight);
  const measure = (list: EditorialBlock[]) => safeMeasure(options.measureBlocksHeight, list);

  const pages: FolioPage[] = [];
  const defaultChapter = doc.meta.kind || doc.meta.title || "正文";

  if (includeTitlePage) {
    pages.push({
      index: 0,
      kind: "title",
      chapter: defaultChapter,
      blocks: [],
    });
  }

  let curBlocks: EditorialBlock[] = [];
  let curChapter = defaultChapter;

  const flushCurrent = () => {
    if (curBlocks.length === 0) return;
    pages.push({
      index: pages.length,
      kind: "body",
      chapter: curChapter,
      blocks: curBlocks,
    });
    curBlocks = [];
  };

  const appendBlockToCurrent = (block: EditorialBlock) => {
    if (curBlocks.length === 0) {
      curChapter = block.chapter || defaultChapter;
    }
    curBlocks.push(block);
  };

  for (let i = 0; i < doc.blocks.length; i += 1) {
    const block = doc.blocks[i]!;

    if (block.type === "pagebreak") {
      flushCurrent();
      continue;
    }

    // Oversized table automatic row-splitting into continuation pages
    if (block.type === "table") {
      const fitsWholeOnCurrent = measure([...curBlocks, block]) <= pageHeight;
      if (fitsWholeOnCurrent) {
        appendBlockToCurrent(block);
        continue;
      }

      const fitsWholeOnFreshPage = measure([block]) <= pageHeight;
      if (fitsWholeOnFreshPage || block.rows.length <= 1) {
        if (curBlocks.length > 0) flushCurrent();
        appendBlockToCurrent(block);
        continue;
      }

      // Table exceeds single-page height and has multiple rows -> split by rows
      let rowOffset = 0;
      let partIndex = 0;

      while (rowOffset < block.rows.length) {
        const remaining = block.rows.length - rowOffset;
        const oneRowChunk = makeTableChunk(block, rowOffset, 1, partIndex);

        if (curBlocks.length > 0 && measure([...curBlocks, oneRowChunk]) > pageHeight) {
          flushCurrent();
        }

        // Binary search max row count that fits on the current page
        let lo = 1;
        let hi = remaining;
        let best = 1;

        if (measure([...curBlocks, oneRowChunk]) <= pageHeight) {
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const candidateChunk = makeTableChunk(block, rowOffset, mid, partIndex);
            if (measure([...curBlocks, candidateChunk]) <= pageHeight) {
              best = mid;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
        }

        const finalChunk = makeTableChunk(block, rowOffset, best, partIndex);
        appendBlockToCurrent(finalChunk);
        rowOffset += best;
        partIndex += 1;

        if (rowOffset < block.rows.length) {
          flushCurrent();
        }
      }
      continue;
    }

    // Heading widow/orphan protection: keep heading with its next non-pagebreak block
    if (isHeadingBlock(block)) {
      const keepGroup = buildHeadingKeepGroup(doc.blocks, i, pageHeight, measure);
      if (curBlocks.length > 0 && measure([...curBlocks, ...keepGroup]) > pageHeight) {
        flushCurrent();
      }
      appendBlockToCurrent(block);
      continue;
    }

    // Atomic blocks (kpi, pullquote, callout, figure, code, stamp, p, list, checklist, blockquote, hr)
    if (curBlocks.length > 0 && measure([...curBlocks, block]) > pageHeight) {
      flushCurrent();
    }
    appendBlockToCurrent(block);
  }

  flushCurrent();

  // Guarantee at least one page even for empty documents when title page is disabled
  if (pages.length === 0) {
    pages.push({
      index: 0,
      kind: "body",
      chapter: defaultChapter,
      blocks: [],
    });
  }

  if (ensureEvenPages && pages.length % 2 === 1) {
    pages.push({
      index: pages.length,
      kind: "colophon",
      chapter: "版权页",
      blocks: [],
    });
  }

  return pages.map((page, idx) => ({
    ...page,
    index: idx,
  }));
}

/**
 * Resolve the stable 0-based page index containing a given block ID after re-pagination
 * (e.g., viewport resize, editorial font switch, or medium switch).
 */
export function findPageIndexForBlock(
  pages: readonly FolioPage[],
  blockId: string | null | undefined,
): number {
  if (!blockId || pages.length === 0) return 0;

  for (let i = 0; i < pages.length; i += 1) {
    if (pages[i]!.blocks.some((b) => b.id === blockId)) {
      return i;
    }
  }

  // Fallback for split table continuation anchors when reflow merges or shifts chunks
  const baseId = blockId.replace(TABLE_CONTINUATION_SUFFIX_RE, "");
  for (let i = 0; i < pages.length; i += 1) {
    if (
      pages[i]!.blocks.some(
        (b) => b.id === baseId || b.id.startsWith(`${baseId}--cont-`),
      )
    ) {
      return i;
    }
  }

  return 0;
}

/**
 * Extract Ribbon Bookmark Table of Contents entries (with 1-based pageNumber and
 * 0-based spreadIndex) from paginated Folio pages.
 */
export function extractFolioToc(pages: readonly FolioPage[]): FolioTocEntry[] {
  const entries: FolioTocEntry[] = [];
  const seenIds = new Set<string>();

  if (pages[0]?.kind === "title") {
    entries.push({
      id: "folio-title",
      label: "扉页 · 封面摘要",
      pageNumber: 1,
      spreadIndex: 0,
    });
  }

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
    const page = pages[pageIdx]!;
    if (page.kind !== "body") continue;
    for (const block of page.blocks) {
      if (block.type !== "h2" || seenIds.has(block.id)) continue;
      seenIds.add(block.id);
      const cleanTitle = block.text.replace(CHAPTER_PREFIX_RE, "").trim() || block.text;
      entries.push({
        id: block.id,
        label: `${block.num} · ${cleanTitle}`,
        pageNumber: pageIdx + 1,
        spreadIndex: Math.floor(pageIdx / 2),
      });
    }
  }

  return entries;
}
