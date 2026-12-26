import { Fragment, type ReactNode } from "react";
import { Check } from "@/lib/ink-icons";
import { Stamp } from "@/components/yunshu/objects";
import type { StampLabel } from "@/components/yunshu/motion/MotionPrimitives";
import { ThemeProvider, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import {
  sanitizeEditorialUrl,
  type EditorialBlock,
  type FolioDocumentMeta,
} from "./editorial-markdown";

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|!\[[^\]]*\]\((?:[^\s()]|\([^\s()]*\))+(?:\s+(?:"[^"]*"|'[^']*'))?\)|\[[^\]]+\]\((?:[^\s()]|\([^\s()]*\))+(?:\s+(?:"[^"]*"|'[^']*'))?\)|\*\*[^\n*]+(?:\*(?!\*)[^\n*]*)*\*\*|~~[^~\n]+(?:~(?!~)[^~\n]*)*~~|\*[^\s*](?:[^*\n]*[^\s*])?\*)/g;

const INLINE_IMAGE_RE =
  /^!\[([^\]]*)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"([^"]*)"|'([^']*)'))?\)$/;
const INLINE_LINK_RE =
  /^\[([^\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"([^"]*)"|'([^']*)'))?\)$/;

const MAX_INLINE_DEPTH = 4;

function renderInline(text: string, depth = 0): ReactNode[] {
  if (!text) return [];
  if (depth >= MAX_INLINE_DEPTH) return [text];

  const nodes: ReactNode[] = [];
  const pattern = new RegExp(INLINE_TOKEN_RE.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }

    const token = match[0];

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={key++} className="ys-ed-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("![")) {
      const img = token.match(INLINE_IMAGE_RE);
      if (img) {
        const alt = (img[1] ?? "").trim();
        const rawUrl = img[2] ?? "";
        const safeUrl = sanitizeEditorialUrl(rawUrl);
        if (safeUrl) {
          nodes.push(
            <img
              key={key++}
              className="ys-ed-figure-img"
              src={safeUrl}
              alt={alt}
              loading="lazy"
            />,
          );
        } else if (alt) {
          nodes.push(<Fragment key={key++}>{alt}</Fragment>);
        }
      }
    } else if (token.startsWith("[")) {
      const link = token.match(INLINE_LINK_RE);
      if (link) {
        const label = link[1] ?? "";
        const rawUrl = link[2] ?? "";
        const title = link[3] ?? link[4];
        const safeUrl = sanitizeEditorialUrl(rawUrl);
        if (safeUrl) {
          const isExternal = safeUrl.startsWith("https://");
          nodes.push(
            <a
              key={key++}
              className="ys-ed-link"
              href={safeUrl}
              title={title || undefined}
              target={isExternal ? "_blank" : undefined}
              rel={isExternal ? "noopener noreferrer" : undefined}
            >
              {renderInline(label, depth + 1)}
            </a>,
          );
        } else {
          nodes.push(<Fragment key={key++}>{renderInline(label, depth + 1)}</Fragment>);
        }
      }
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key++}>{renderInline(token.slice(2, -2), depth + 1)}</strong>);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(<del key={key++}>{renderInline(token.slice(2, -2), depth + 1)}</del>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={key++}>{renderInline(token.slice(1, -1), depth + 1)}</em>);
    } else {
      nodes.push(<Fragment key={key++}>{token}</Fragment>);
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }

  return nodes;
}

const KNOWN_STAMP_LABELS: readonly StampLabel[] = [
  "已扣",
  "已确认",
  "已达成",
  "已回本",
  "已授信",
  "已放行",
  "已拒绝",
  "已准",
  "已驳",
  "已暂停",
  "已吊销",
  "已熔断",
  "已过期",
];

function resolveStampLabel(raw: string): StampLabel {
  const trimmed = raw.trim();
  if ((KNOWN_STAMP_LABELS as readonly string[]).includes(trimmed)) {
    return trimmed as StampLabel;
  }
  if (trimmed.includes("拒")) return "已拒绝";
  if (trimmed.includes("驳")) return "已驳";
  if (trimmed.includes("准")) return "已准";
  if (trimmed.includes("暂停")) return "已暂停";
  if (trimmed.includes("吊销")) return "已吊销";
  if (trimmed.includes("熔断")) return "已熔断";
  if (trimmed.includes("过期")) return "已过期";
  if (trimmed.includes("达成")) return "已达成";
  if (trimmed.includes("回本")) return "已回本";
  if (trimmed.includes("授信")) return "已授信";
  if (trimmed.includes("放行")) return "已放行";
  if (trimmed.includes("扣")) return "已扣";
  return "已确认";
}

function useHasThemeProvider(): boolean {
  try {
    useTheme();
    return true;
  } catch {
    return false;
  }
}

function EditorialStampBlock({
  block,
}: {
  block: Extract<EditorialBlock, { type: "stamp" }>;
}): ReactNode {
  const hasTheme = useHasThemeProvider();
  const stampLabel = resolveStampLabel(block.label);
  const sealNode = <Stamp label={stampLabel} arc={block.arc ?? null} size={56} />;
  const metaLine = [
    block.label !== stampLabel ? block.label : null,
    block.arc || null,
    "V4 FOLIO",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="ys-ed-block ys-ed-stamp-bar" data-block-id={block.id}>
      <div>
        <div>{block.note || "云枢凭证核验"}</div>
        <div className="num">{metaLine}</div>
      </div>
      {hasTheme ? sealNode : <ThemeProvider>{sealNode}</ThemeProvider>}
    </div>
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled editorial block variant: ${String(value)}`);
}

/**
 * Render a single Song Editorial AST block as pure controlled React elements.
 */
export function EditorialBlockView({ block }: { block: EditorialBlock }): ReactNode {
  switch (block.type) {
    case "h2":
      return (
        <h2 className="ys-ed-block ys-ed-h2" data-block-id={block.id}>
          <span className="ys-ed-h2-num">{block.num}</span>
          <span>{renderInline(block.text)}</span>
        </h2>
      );

    case "h3":
      return (
        <h3 className="ys-ed-block ys-ed-h3" data-block-id={block.id}>
          {renderInline(block.text)}
        </h3>
      );

    case "h4":
      return (
        <h4 className="ys-ed-block ys-ed-h3" data-block-id={block.id}>
          {renderInline(block.text)}
        </h4>
      );

    case "p":
      return (
        <p
          className={cn("ys-ed-block ys-ed-p", block.dropcap && "is-dropcap")}
          data-block-id={block.id}
        >
          {renderInline(block.text)}
        </p>
      );

    case "blockquote":
      return (
        <blockquote className="ys-ed-block ys-ed-blockquote" data-block-id={block.id}>
          {block.text.split("\n").map((line, idx) => (
            <p key={idx}>{renderInline(line)}</p>
          ))}
        </blockquote>
      );

    case "code":
      return (
        <pre className="ys-ed-block ys-ed-pre" data-block-id={block.id}>
          {block.lang ? <div className="ys-ed-pre-lang">{block.lang}</div> : null}
          <code>{block.text}</code>
        </pre>
      );

    case "list": {
      const ListTag = block.ordered ? "ol" : "ul";
      return (
        <ListTag className="ys-ed-block ys-ed-list" data-block-id={block.id}>
          {block.items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ListTag>
      );
    }

    case "checklist":
      return (
        <ul className="ys-ed-block ys-ed-list ys-ed-checklist" data-block-id={block.id}>
          {block.items.map((item, idx) => (
            <li key={idx} data-checked={item.checked ? "true" : "false"}>
              <span
                className={cn("ys-ed-check-box", item.checked && "is-checked")}
                aria-hidden="true"
              >
                {item.checked ? <Check className="h-2.5 w-2.5" strokeWidth={2.25} /> : null}
              </span>
              <span className="sr-only">{item.checked ? "已完成：" : "待完成："}</span>
              <span>{renderInline(item.text)}</span>
            </li>
          ))}
        </ul>
      );

    case "table":
      return (
        <div className="ys-ed-block ys-ed-table-wrap" data-block-id={block.id}>
          {block.continued ? <div className="ys-ed-table-continued">续表</div> : null}
          <table className="ys-ed-table">
            <thead>
              <tr>
                {block.headers.map((header, colIdx) => (
                  <th
                    key={colIdx}
                    className={block.numericCols[colIdx] ? "col-num" : undefined}
                  >
                    {renderInline(header)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIdx) => (
                <tr key={rowIdx}>
                  {block.headers.map((_, colIdx) => (
                    <td
                      key={colIdx}
                      className={block.numericCols[colIdx] ? "col-num" : undefined}
                    >
                      {renderInline(row[colIdx] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case "figure": {
      const safeSrc = block.src ? sanitizeEditorialUrl(block.src) : null;
      const captionText = block.caption || block.alt;
      return (
        <figure className="ys-ed-block ys-ed-figure" data-block-id={block.id}>
          {safeSrc ? (
            <img
              className="ys-ed-figure-img"
              src={safeSrc}
              alt={block.alt}
              loading="lazy"
            />
          ) : null}
          {captionText ? (
            <figcaption className="ys-ed-figcaption">{renderInline(captionText)}</figcaption>
          ) : null}
        </figure>
      );
    }

    case "hr":
      return <hr className="ys-ed-block ys-ed-hr" data-block-id={block.id} />;

    case "pagebreak":
      return (
        <hr
          className="ys-ed-block ys-ed-hr"
          data-block-id={block.id}
          data-pagebreak="true"
        />
      );

    case "kpi":
      return (
        <div className="ys-ed-block ys-ed-kpi-strip" data-block-id={block.id}>
          {block.items.map((item, idx) => (
            <div key={`${item.label}-${idx}`} className="ys-ed-kpi-cell">
              <span className="ys-ed-kpi-label">{item.label}</span>
              <span className="ys-ed-kpi-val num">{item.value}</span>
              {item.delta ? (
                <span
                  className={cn(
                    "ys-ed-kpi-delta",
                    item.tone === "pos" && "is-pos",
                    item.tone === "warn" && "is-warn",
                  )}
                >
                  {item.delta}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      );

    case "pullquote":
      return (
        <aside className="ys-ed-block ys-ed-pullquote" data-block-id={block.id}>
          <p>{renderInline(block.text)}</p>
        </aside>
      );

    case "callout":
      return (
        <aside className="ys-ed-block ys-ed-callout" data-block-id={block.id}>
          <div className="ys-ed-callout-tag">{block.tag}</div>
          <div className="ys-ed-callout-body">{renderInline(block.text)}</div>
        </aside>
      );

    case "stamp":
      return <EditorialStampBlock block={block} />;

    default:
      return assertNever(block);
  }
}

/**
 * Render a list of Song Editorial AST blocks.
 */
export function EditorialBlocks({
  blocks,
  className,
}: {
  blocks: readonly EditorialBlock[];
  className?: string;
}): ReactNode {
  return (
    <div className={className}>
      {blocks.map((block) => (
        <EditorialBlockView key={block.id} block={block} />
      ))}
    </div>
  );
}

/**
 * Song Editorial Title Page (扉页) with double-rule frame, cinnabar square seal,
 * cover title/summary, and provenance reference pills.
 */
export function EditorialTitlePage({ meta }: { meta: FolioDocumentMeta }): ReactNode {
  const issueLabel = meta.issue || meta.updatedAt || "VOL.01";
  const refs = meta.refs ?? [];

  return (
    <div className="ys-ed-title-page">
      <div className="ys-double-frame">
        <div className="ys-double-frame-inner">
          <div className="ys-ed-issue-row">
            <span className="num">{issueLabel}</span>
            <span className="ys-ed-seal-square">{meta.kind || "成果文档"}</span>
          </div>

          <h2 className="ys-ed-cover-title">{meta.title}</h2>

          {meta.summary ? <p className="ys-ed-cover-summary">{meta.summary}</p> : null}

          <div className="ys-ed-cover-meta">
            {meta.updatedAt && meta.issue ? (
              <span className="num">更新于 {meta.updatedAt}</span>
            ) : null}
            {refs.length > 0 ? (
              <>
                <span>关联溯源账户与凭证</span>
                <div className="ys-ed-ref-pills">
                  {refs.map((ref, idx) => (
                    <span key={`${ref}-${idx}`} className="ys-ed-ref-pill">
                      {ref}
                    </span>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Song Editorial Colophon Page (版权页) appended when even-page book binding pads an odd count.
 */
export function EditorialColophonPage({
  totalPages,
  meta,
}: {
  totalPages: number;
  meta: FolioDocumentMeta;
}): ReactNode {
  return (
    <div className="ys-ed-title-page ys-ed-colophon">
      <div className="ys-ed-seal-square">云枢书斋</div>
      <p className="ys-ed-p">《{meta.title}》由云枢 FolioBook 器物引擎离线装订。</p>
      <p className="num">
        共 {totalPages} 页 · {meta.issue || meta.kind || "SONG EDITORIAL CRAFT V4"}
      </p>
      {meta.updatedAt ? <p className="num">{meta.updatedAt}</p> : null}
    </div>
  );
}
