import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lineAt, tsxFiles } from "./visual.mjs";

export async function check(ctx) {
  const diagnostics = [];
  const files = await tsxFiles(ctx.root, "web/src/components");
  if (files.length === 0) return ["web/src/components:1: [hex] 未找到组件 TSX 源码，恢复组件源码后重跑"];
  for (const file of files) {
    const source = await readFile(join(ctx.root, file), "utf8");
    // Include alpha forms as well, so adding transparency cannot bypass tokens.
    // Source-wide scanning also rejects inline styles, SVG fills and CSS strings.
    for (const match of source.matchAll(/#[\da-f]{8}(?![\da-f])|#[\da-f]{6}(?![\da-f])|#[\da-f]{4}(?![\da-f])|#[\da-f]{3}(?![\da-f])/gi)) {
      diagnostics.push(`${file}:${lineAt(source, match.index)}: [hex] 禁止组件硬编码 ${match[0]}；改用 var(--语义-token) 或对应 Tailwind 语义类，颜色定义放入 web/src/style.css`);
    }
  }
  return diagnostics;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const diagnostics = await check({ root: fileURLToPath(new URL("../../../", import.meta.url)) });
  for (const diagnostic of diagnostics) console.error(diagnostic);
  console.log(`[${diagnostics.length ? "FAIL" : "OK"}] hex`);
  process.exitCode = diagnostics.length ? 1 : 0;
}
