/**
 * Song Editorial safe Markdown AST parser & URL sanitizer for FolioBook (UI-SYSTEM-V4).
 * Pure TypeScript, zero DOM dependency, zero HTML injection.
 */

export interface FolioDocumentMeta {
  title: string;
  kind: string;
  issue?: string;
  summary?: string;
  refs?: string[];
  updatedAt?: string;
}

export interface EditorialBlockBase {
  id: string;
  chapter: string;
}

export type EditorialKpiTone = "pos" | "warn" | "neutral";

export interface EditorialKpiItem {
  label: string;
  value: string;
  delta?: string;
  tone?: EditorialKpiTone;
}

export interface EditorialChecklistItem {
  checked: boolean;
  text: string;
}

export type EditorialBlock =
  | (EditorialBlockBase & { type: "h2"; num: string; text: string })
  | (EditorialBlockBase & { type: "h3" | "h4"; text: string })
  | (EditorialBlockBase & { type: "p"; text: string; dropcap?: boolean })
  | (EditorialBlockBase & { type: "blockquote"; text: string })
  | (EditorialBlockBase & { type: "code"; lang?: string; text: string })
  | (EditorialBlockBase & { type: "list"; ordered: boolean; items: string[] })
  | (EditorialBlockBase & { type: "checklist"; items: EditorialChecklistItem[] })
  | (EditorialBlockBase & {
      type: "table";
      headers: string[];
      rows: string[][];
      numericCols: boolean[];
      continued?: boolean;
    })
  | (EditorialBlockBase & { type: "figure"; src?: string; alt: string; caption?: string })
  | (EditorialBlockBase & { type: "hr" })
  | (EditorialBlockBase & { type: "pagebreak" })
  | (EditorialBlockBase & { type: "kpi"; items: EditorialKpiItem[] })
  | (EditorialBlockBase & { type: "pullquote"; text: string })
  | (EditorialBlockBase & { type: "callout"; tag: string; text: string })
  | (EditorialBlockBase & { type: "stamp"; label: string; arc?: string; note?: string });

export interface ParsedFolioChapter {
  id: string;
  num: string;
  title: string;
}

export interface ParsedFolioDocument {
  meta: FolioDocumentMeta;
  blocks: EditorialBlock[];
  chapters: ParsedFolioChapter[];
}

const DEFAULT_TITLE = "未命名云枢书册";
const DEFAULT_KIND = "成果文档";

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const WHITESPACE_RE = /\s/;

/**
 * Strictly validate and sanitize editorial link/image URLs.
 * Allows ONLY `https://` URLs with a valid hostname or safe root-relative `/...` asset paths.
 * Rejects `javascript:`, `vbscript:`, `data:`, `file:`, `http:`, protocol-relative `//`,
 * backslashes, control characters, and `..` path traversal segments.
 */
export function sanitizeEditorialUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (CONTROL_CHAR_RE.test(trimmed) || WHITESPACE_RE.test(trimmed)) return null;

  // Root-relative safe asset path: starts with single "/" (never "//" or "/\")
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    if (trimmed.includes("\\")) return null;

    const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? "";
    const segments = pathOnly.split("/");
    for (const seg of segments) {
      if (seg === "..") return null;
      try {
        const decoded = decodeURIComponent(seg);
        if (decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
          return null;
        }
      } catch {
        return null;
      }
    }
    return trimmed;
  }

  // Only allow explicit https:// URLs
  if (!/^https:\/\//i.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return trimmed.replace(/^https:\/\//i, "https://");
  } catch {
    return null;
  }
}

function unquoteYamlScalar(value: string): string {
  const v = value.trim();
  if (
    (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
    (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
  ) {
    return v.slice(1, -1).trim();
  }
  return v;
}

interface ParsedFrontmatter {
  meta: Partial<FolioDocumentMeta>;
  body: string;
}

function parseFrontmatter(normalized: string): ParsedFrontmatter {
  const match = normalized.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!match) return { meta: {}, body: normalized };

  const rawBlock = match[1] ?? "";
  const lines = rawBlock.split("\n");
  const parsed: Partial<FolioDocumentMeta> = {};
  let validKeyCount = 0;
  let collectingRefsList = false;
  const listRefs: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (collectingRefsList && /^[-*]\s+(.+)$/.test(line)) {
      const item = unquoteYamlScalar(line.replace(/^[-*]\s+/, ""));
      if (item) listRefs.push(item);
      continue;
    }
    collectingRefsList = false;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      // Not valid key: value frontmatter — treat original document as plain markdown
      return { meta: {}, body: normalized };
    }

    const key = line.slice(0, colonIdx).trim();
    if (!/^[a-zA-Z_][\w-]*$/.test(key)) {
      return { meta: {}, body: normalized };
    }

    validKeyCount += 1;
    const rawVal = line.slice(colonIdx + 1).trim();
    const lowerKey = key.toLowerCase();

    if (lowerKey === "refs") {
      if (!rawVal) {
        collectingRefsList = true;
      } else {
        const cleaned = rawVal.replace(/^\[/, "").replace(/\]$/, "");
        const items = cleaned
          .split(/[,，]/)
          .map((s) => unquoteYamlScalar(s))
          .filter(Boolean);
        if (items.length > 0) parsed.refs = items;
      }
    } else if (lowerKey === "title") {
      const v = unquoteYamlScalar(rawVal);
      if (v) parsed.title = v;
    } else if (lowerKey === "kind") {
      const v = unquoteYamlScalar(rawVal);
      if (v) parsed.kind = v;
    } else if (lowerKey === "issue") {
      const v = unquoteYamlScalar(rawVal);
      if (v) parsed.issue = v;
    } else if (lowerKey === "summary") {
      const v = unquoteYamlScalar(rawVal);
      if (v) parsed.summary = v;
    } else if (lowerKey === "updatedat" || lowerKey === "updated_at") {
      const v = unquoteYamlScalar(rawVal);
      if (v) parsed.updatedAt = v;
    }
  }

  if (listRefs.length > 0) {
    parsed.refs = [...(parsed.refs ?? []), ...listRefs];
  }

  if (validKeyCount === 0) {
    return { meta: {}, body: normalized };
  }

  return {
    meta: parsed,
    body: normalized.slice(match[0].length),
  };
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  const escaped = line.trim().replace(/\\\|/g, "\u0000");
  return escaped
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim().replace(/\u0000/g, "|"));
}

const NUMERIC_CELL_RE =
  /^[+\-−~≈]?\s*(?:¥|￥|\$|€|£|USD|CNY|HKD|EUR|GBP|JPY)?\s*[\d,]+(?:\.\d+)?\s*(?:%|‰|元|万元|千元|笔|期|天|日|月|年|x|倍)?$/i;
const EMPTY_PLACEHOLDER_RE = /^(?:—|--|-|N\/A|n\/a)$/;

function stripInlineWrappers(cell: string): string {
  return cell
    .trim()
    .replace(/^\*\*(.+)\*\*$/, "$1")
    .replace(/^__(.+)__$/, "$1")
    .replace(/^`(.+)`$/, "$1")
    .replace(/^~~(.+)~~$/, "$1")
    .trim();
}

function detectNumericCols(headers: string[], rows: string[][]): boolean[] {
  if (rows.length === 0) return headers.map(() => false);
  return headers.map((_, colIdx) => {
    let sawNumericValue = false;
    for (const row of rows) {
      const cell = stripInlineWrappers(row[colIdx] ?? "");
      if (!cell || EMPTY_PLACEHOLDER_RE.test(cell)) continue;
      if (NUMERIC_CELL_RE.test(cell) && /\d/.test(cell)) {
        sawNumericValue = true;
      } else {
        return false;
      }
    }
    return sawNumericValue;
  });
}

const IMAGE_LINE_RE = /^!\[([^\]]*)\]\((.+)\)$/;

function parseImageLine(line: string): { alt: string; rawUrl: string; caption?: string } | null {
  const m = line.match(IMAGE_LINE_RE);
  if (!m) return null;
  const alt = (m[1] ?? "").trim();
  const inner = (m[2] ?? "").trim();
  if (!inner) return null;

  let rawUrl = inner;
  let caption: string | undefined;

  const titleMatch = inner.match(/^(.*?)\s+(?:"([^"]*)"|'([^']*)')$/);
  if (titleMatch && titleMatch[1]!.trim().length > 0) {
    rawUrl = titleMatch[1]!.trim();
    caption = (titleMatch[2] ?? titleMatch[3] ?? "").trim() || undefined;
  }

  // Strip optional CommonMark angle-bracket URL wrapper <...>
  if (rawUrl.startsWith("<") && rawUrl.endsWith(">") && rawUrl.length >= 2) {
    rawUrl = rawUrl.slice(1, -1).trim();
  }

  return { alt, rawUrl, ...(caption ? { caption } : {}) };
}
const HEADING_RE = /^(#{1,6})\s+(.+?)(?:\s+#+)?$/;
const DIRECTIVE_OPEN_RE = /^:::([a-zA-Z][\w-]*)(?:\s+(.*))?$/;
const CHECKLIST_ITEM_RE = /^[-*+]\s+\[([ xX])\]\s+(.*)$/;
const UNORDERED_ITEM_RE = /^[-*+]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\d+\.\s+(.*)$/;
const PAGEBREAK_RULE_RE = /^-{3,}$/;
const HR_RULE_RE = /^(?:\*{3,}|_{3,}|(?:-\s+){2,}-|(?:\*\s+){2,}\*|(?:_\s+){2,}_)$/;
const FENCE_OPEN_RE = /^(`{3,})([^\n`]*)$/;
const DROPCAP_START_RE = /^[\p{Script=Han}A-Za-z]/u;

function parseKpiItems(lines: string[]): EditorialKpiItem[] {
  const items: EditorialKpiItem[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("|").map((s) => s.trim());
    const label = parts[0] ?? "";
    const value = parts[1] ?? "";
    if (!label && !value) continue;
    const delta = parts[2] || undefined;
    const rawTone = parts[3]?.toLowerCase();
    const tone: EditorialKpiTone | undefined =
      rawTone === "pos" || rawTone === "warn" || rawTone === "neutral" ? rawTone : undefined;
    items.push({
      label,
      value,
      ...(delta ? { delta } : {}),
      ...(tone ? { tone } : {}),
    });
  }
  return items;
}

function parseFigureDirective(
  arg: string,
  innerLines: string[],
): { src?: string; alt: string; caption?: string } {
  let src: string | undefined;
  let alt = "";
  const captionParts: string[] = [];

  if (arg) {
    const safeArgUrl = sanitizeEditorialUrl(arg);
    if (safeArgUrl) {
      src = safeArgUrl;
    } else {
      alt = arg;
    }
  }

  for (const rawLine of innerLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const parsedImg = parseImageLine(trimmed);
    if (parsedImg) {
      const safe = sanitizeEditorialUrl(parsedImg.rawUrl);
      if (safe) src = safe;
      if (parsedImg.alt) alt = parsedImg.alt;
      if (parsedImg.caption) captionParts.push(parsedImg.caption);
      continue;
    }

    const kvMatch = trimmed.match(/^(src|alt|caption)\s*:\s*(.+)$/i);
    if (kvMatch) {
      const k = kvMatch[1]!.toLowerCase();
      const v = kvMatch[2]!.trim();
      if (k === "src") {
        const safe = sanitizeEditorialUrl(v);
        if (safe) src = safe;
      } else if (k === "alt") {
        alt = v;
      } else if (k === "caption") {
        captionParts.push(v);
      }
      continue;
    }

    captionParts.push(trimmed);
  }

  const caption = captionParts.join(" ").trim() || undefined;
  return {
    ...(src ? { src } : {}),
    alt: alt || caption || "插图",
    ...(caption ? { caption } : {}),
  };
}

function parseStampDirective(
  arg: string,
  innerLines: string[],
): { label: string; arc?: string; note?: string } {
  const combined = innerLines
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ")
    .trim();
  const content = combined || arg;
  const pipeParts = content.split("|").map((s) => s.trim());
  const head = pipeParts[0] ?? "";
  const note = pipeParts.slice(1).join(" · ").trim() || undefined;
  const dotParts = head.split(/[·•]/).map((s) => s.trim());
  const label = dotParts[0] || "已确认";
  const arc = dotParts[1] || undefined;

  return {
    label,
    ...(arc ? { arc } : {}),
    ...(note ? { note } : {}),
  };
}

function startsNewBlock(lines: string[], idx: number): boolean {
  const cur = (lines[idx] ?? "").trim();
  if (!cur) return true;
  if (
    HEADING_RE.test(cur) ||
    FENCE_OPEN_RE.test(cur) ||
    cur.startsWith(">") ||
    DIRECTIVE_OPEN_RE.test(cur) ||
    PAGEBREAK_RULE_RE.test(cur) ||
    HR_RULE_RE.test(cur) ||
    UNORDERED_ITEM_RE.test(cur) ||
    ORDERED_ITEM_RE.test(cur) ||
    IMAGE_LINE_RE.test(cur)
  ) {
    return true;
  }
  if (cur.includes("|") && idx + 1 < lines.length && isTableSeparator(lines[idx + 1] ?? "")) {
    return true;
  }
  return false;
}

/**
 * Parse Markdown (with optional YAML frontmatter and lightweight Song Editorial directives)
 * into a safe, strongly-typed FolioDocument AST.
 */
export function parseEditorialMarkdown(
  content: string,
  fallbackMeta?: Partial<FolioDocumentMeta>,
): ParsedFolioDocument {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const { meta: fmMeta, body } = parseFrontmatter(normalized);

  const kind = fmMeta.kind || fallbackMeta?.kind || DEFAULT_KIND;
  const issue = fmMeta.issue || fallbackMeta?.issue;
  const summary = fmMeta.summary || fallbackMeta?.summary;
  const refs = fmMeta.refs && fmMeta.refs.length > 0 ? fmMeta.refs : fallbackMeta?.refs;
  const updatedAt = fmMeta.updatedAt || fallbackMeta?.updatedAt;

  let resolvedTitle = fmMeta.title || fallbackMeta?.title || "";

  const lines = body.split("\n");
  const blocks: EditorialBlock[] = [];
  const chapters: ParsedFolioChapter[] = [];

  let i = 0;
  let blockSeq = 0;
  let chapterIdx = 0;
  let currentChapter = kind;
  let sawFirstPara = false;

  const nextBlockId = () => {
    blockSeq += 1;
    return `blk-${blockSeq}`;
  };

  while (i < lines.length) {
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Explicit pagebreak (---)
    if (PAGEBREAK_RULE_RE.test(trimmed)) {
      blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "pagebreak" });
      i += 1;
      continue;
    }

    // Thematic horizontal rule (*** / ___ / spaced rules)
    if (HR_RULE_RE.test(trimmed)) {
      blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "hr" });
      i += 1;
      continue;
    }

    // Lightweight editorial directives (:::kpi, :::pullquote, :::callout, :::figure, :::stamp, :::pagebreak)
    const dirMatch = trimmed.match(DIRECTIVE_OPEN_RE);
    if (dirMatch) {
      const dirKind = dirMatch[1]!.toLowerCase();
      const arg = (dirMatch[2] ?? "").trim();

      if (dirKind === "pagebreak") {
        i += 1;
        if (i < lines.length && (lines[i] ?? "").trim() === ":::") {
          i += 1;
        }
        blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "pagebreak" });
        continue;
      }

      const innerLines: string[] = [];
      i += 1;
      while (i < lines.length && (lines[i] ?? "").trim() !== ":::") {
        innerLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length && (lines[i] ?? "").trim() === ":::") {
        i += 1;
      }

      if (dirKind === "kpi") {
        const items = parseKpiItems(innerLines);
        if (items.length > 0) {
          blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "kpi", items });
        }
      } else if (dirKind === "pullquote") {
        const text =
          innerLines
            .map((l) => l.trim())
            .filter(Boolean)
            .join(" ")
            .trim() || arg;
        if (text) {
          blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "pullquote", text });
        }
      } else if (dirKind === "callout") {
        const text = innerLines
          .map((l) => l.trim())
          .filter(Boolean)
          .join(" ")
          .trim();
        blocks.push({
          id: nextBlockId(),
          chapter: currentChapter,
          type: "callout",
          tag: arg || "批注",
          text,
        });
      } else if (dirKind === "figure") {
        const fig = parseFigureDirective(arg, innerLines);
        blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "figure", ...fig });
      } else if (dirKind === "stamp") {
        const stamp = parseStampDirective(arg, innerLines);
        blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "stamp", ...stamp });
      } else {
        const text = innerLines
          .map((l) => l.trim())
          .filter(Boolean)
          .join(" ")
          .trim();
        if (text || arg) {
          blocks.push({
            id: nextBlockId(),
            chapter: currentChapter,
            type: "callout",
            tag: arg || dirKind,
            text,
          });
        }
      }
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const fenceLen = fenceMatch[1]!.length;
      const lang = fenceMatch[2]?.trim().split(/\s+/)[0] || undefined;
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\`{${fenceLen},}[ \\t]*$`);
      while (i < lines.length && !closeRe.test((lines[i] ?? "").trim())) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "code",
        ...(lang ? { lang } : {}),
        text: codeLines.join("\n"),
      });
      continue;
    }

    // Headings (# / ## -> h2 so topbar remains sole h1; ### -> h3; ####+ -> h4)
    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      if (!resolvedTitle && level === 1) {
        resolvedTitle = text;
      }
      if (level <= 2) {
        chapterIdx += 1;
        const num = String(chapterIdx).padStart(2, "0");
        const id = `ch-${num}`;
        currentChapter = text;
        blocks.push({ id, chapter: currentChapter, type: "h2", num, text });
        chapters.push({ id, num, title: text });
      } else if (level === 3) {
        blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "h3", text });
      } else {
        blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "h4", text });
      }
      i += 1;
      continue;
    }

    // GFM Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? "")) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = (lines[i] ?? "").trim();
        if (!rowLine || !rowLine.includes("|")) break;
        const rawCells = splitTableRow(rowLine);
        const normalizedRow = headers.map((_, colIdx) => rawCells[colIdx] ?? "");
        rows.push(normalizedRow);
        i += 1;
      }
      const numericCols = detectNumericCols(headers, rows);
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "table",
        headers,
        rows,
        numericCols,
      });
      continue;
    }

    // Standalone Markdown image ![alt](safe-url "caption")
    const parsedImg = parseImageLine(trimmed);
    if (parsedImg) {
      const safeSrc = sanitizeEditorialUrl(parsedImg.rawUrl);
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "figure",
        ...(safeSrc ? { src: safeSrc } : {}),
        alt: parsedImg.alt || parsedImg.caption || "插图",
        ...(parsedImg.caption ? { caption: parsedImg.caption } : {}),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "blockquote",
        text: quoteLines.join("\n").trim(),
      });
      continue;
    }

    // Task checklist (- [ ] / - [x])
    if (CHECKLIST_ITEM_RE.test(trimmed)) {
      const items: EditorialChecklistItem[] = [];
      while (i < lines.length) {
        const m = (lines[i] ?? "").trim().match(CHECKLIST_ITEM_RE);
        if (!m) break;
        items.push({
          checked: m[1]!.toLowerCase() === "x",
          text: m[2]!.trim(),
        });
        i += 1;
      }
      blocks.push({ id: nextBlockId(), chapter: currentChapter, type: "checklist", items });
      continue;
    }

    // Unordered list (- / * / +)
    if (UNORDERED_ITEM_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        if (CHECKLIST_ITEM_RE.test(cur)) break;
        const m = cur.match(UNORDERED_ITEM_RE);
        if (!m) break;
        items.push(m[1]!.trim());
        i += 1;
      }
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "list",
        ordered: false,
        items,
      });
      continue;
    }

    // Ordered list (1. 2. ...)
    if (ORDERED_ITEM_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = (lines[i] ?? "").trim().match(ORDERED_ITEM_RE);
        if (!m) break;
        items.push(m[1]!.trim());
        i += 1;
      }
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "list",
        ordered: true,
        items,
      });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      if (paraLines.length > 0 && startsNewBlock(lines, i)) break;
      paraLines.push((lines[i] ?? "").trim());
      i += 1;
    }
    const text = paraLines.join(" ").trim();
    if (text) {
      const dropcap = !sawFirstPara && DROPCAP_START_RE.test(text);
      sawFirstPara = true;
      blocks.push({
        id: nextBlockId(),
        chapter: currentChapter,
        type: "p",
        text,
        ...(dropcap ? { dropcap: true } : {}),
      });
    }
  }

  const meta: FolioDocumentMeta = {
    title: resolvedTitle || chapters[0]?.title || DEFAULT_TITLE,
    kind,
    ...(issue ? { issue } : {}),
    ...(summary ? { summary } : {}),
    ...(refs && refs.length > 0 ? { refs } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };

  return { meta, blocks, chapters };
}
