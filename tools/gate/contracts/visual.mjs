import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// These two exact gradients draw missing-evidence hatching mandated by
// UI-BEAUTY-V1 B and D.2. They are data marks, with no decorative interpolation.
// Matching the complete declaration and its count prevents new gradients from
// inheriting this exception by being added to the same file or line.
const exceptions = [
  {
    file: "web/src/components/yunshu/charts/shared.tsx",
    source: '"repeating-linear-gradient(135deg, color-mix(in oklab, var(--state-warning) 54%, transparent) 0 1px, transparent 1px 5px)"',
    reason: "缺少来源覆盖时显示固定斜线纹理，遵守 spec/UI-BEAUTY-V1.md 的缺口展示规则",
  },
  {
    file: "web/src/components/yunshu/charts/shared.tsx",
    source: '"repeating-linear-gradient(135deg, color-mix(in oklab, var(--state-warning) 28%, transparent) 0 1px, transparent 1px 7px)"',
    reason: "部分来源滞后时显示固定斜线纹理，遵守 spec/UI-BEAUTY-V1.md 的缺口展示规则",
  },
  {
    file: "web/src/components/yunshu/SparseChart.tsx",
    source: '{isOutlier ? " ↗" : ""}',
    // U+2197 is rendered as a text arrow without VS16. It annotates an outlier
    // alongside its amount, rather than supplying an emoji category/status icon.
    reason: "现有离群金额的文字方向箭头，无 emoji presentation selector",
  },
];

export async function tsxFiles(root, directory) {
  const files = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await tsxFiles(root, path));
    else if (entry.isFile() && entry.name.endsWith(".tsx")) files.push(path);
  }
  return files.sort();
}

export function lineAt(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

// Keep line numbers while recognizing literal Unicode and HTML numeric escapes.
// This also catches icon={"\u{1f680}"} and <span>&#x1f680;</span>.
function decodeCharacters(source) {
  return source.replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|&#x([0-9a-f]+);|&#([0-9]+);/gi,
    (raw, braced, unicode, hex, decimal) => {
      const value = decimal ? Number(decimal) : Number.parseInt(braced ?? unicode ?? hex, 16);
      if (value > 0x10ffff || value === 10 || value === 13) return raw;
      return String.fromCodePoint(value);
    });
}

export async function check(ctx) {
  const diagnostics = [];
  const files = await tsxFiles(ctx.root, "web/src");
  if (files.length === 0) return ["web/src:1: [visual] 未找到 TSX 源码，恢复前端源码后重跑"];
  for (const file of files) {
    let source = await readFile(join(ctx.root, file), "utf8");
    for (const exception of exceptions.filter((item) => item.file === file)) {
      const count = source.split(exception.source).length - 1;
      if (count !== 1) {
        diagnostics.push(`${file}:1: [visual] 精确白名单匹配 ${count} 次，应为 1 次；检查改动并移除失效例外。理由：${exception.reason}`);
      } else {
        source = source.replace(exception.source, " ".repeat(exception.source.length));
      }
    }

    const rules = [
      {
        // Tailwind v3/v4 utilities and CSS functions, including repeating forms.
        pattern: /\b(?:bg-gradient|bg-linear|bg-radial|bg-conic)(?:-[\w[\]-]+)?|(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/gi,
        fix: "禁止渐变；改用 style.css 的不透明语义表面 token",
      },
      {
        // A class boundary avoids slide-in-from-top and import-go-to-pending.
        pattern: /(?:^|[\s"'`:{(])!?((?:from|via|to)-[\w[\]().%/#-]+)/gm,
        fix: "禁止 from-/via-/to- 渐变色标类；改用单一语义颜色 token",
      },
      {
        pattern: /(?:shadow|drop-shadow)-\[[^\]\r\n]*glow[^\]\r\n]*\]|\b(?:shadow|drop-shadow|text-shadow)-glow[\w-]*/gi,
        fix: "禁止 glow 发光阴影；改用发丝边框或普通浮层阴影",
      },
    ];
    for (const { pattern, fix } of rules) {
      for (const match of source.matchAll(pattern)) {
        const offset = match.index + (match[1] ? match[0].indexOf(match[1]) : 0);
        diagnostics.push(`${file}:${lineAt(source, offset)}: [visual] ${fix}（${match[0].trim()}）`);
      }
    }

    const decoded = decodeCharacters(source);
    // Literal emoji-only JSX text and string values cover direct icon children,
    // icon props, object icon maps, and conditional icon strings. Mixed label
    // text is checked when it uses emoji presentation (including flags/keycaps).
    const literals = /(["'`])((?:\\[\s\S]|(?!\1)[^\\])*?)\1|>([^<>]*)</g;
    for (const literal of decoded.matchAll(literals)) {
      const content = literal[2] ?? literal[3];
      const pictographic = /\p{Extended_Pictographic}/u;
      const presentation = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|[0-9#*]\uFE0F?\u20E3/u;
      const iconOnly = /^[\s\p{Extended_Pictographic}\p{Emoji_Component}]+$/u.test(content);
      const emoji = presentation.exec(content) ?? (iconOnly ? pictographic.exec(content) : null);
      if (emoji) {
        diagnostics.push(`${file}:${lineAt(decoded, literal.index + 1 + emoji.index)}: [visual] 禁止 emoji 图标；使用 lucide-react 图标或文字标签（${content.trim().slice(0, 60)}）`);
      }
    }
  }
  return diagnostics;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const diagnostics = await check({ root: fileURLToPath(new URL("../../../", import.meta.url)) });
  for (const diagnostic of diagnostics) console.error(diagnostic);
  console.log(`[${diagnostics.length ? "FAIL" : "OK"}] visual`);
  process.exitCode = diagnostics.length ? 1 : 0;
}
