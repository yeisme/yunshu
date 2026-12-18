import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lineAt } from "./visual.mjs";

async function frontendFiles(root, directory = "web/src") {
  const files = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await frontendFiles(root, path));
    else if (entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name) && !/\.test\.[tj]sx?$/.test(entry.name)) {
      files.push(path);
    }
  }
  return files.sort();
}

function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
}

export async function check(ctx) {
  const diagnostics = [];
  const files = await frontendFiles(ctx.root, "web/src");
  if (files.length === 0) return ["web/src:1: [frontend-craft] 未找到前端源码，恢复源码后重跑"];

  for (const file of files) {
    const source = await readFile(join(ctx.root, file), "utf8");
    const lines = source.split(/\r?\n/);
    const isUiPrimitive = file.startsWith("web/src/components/ui/");
    const isCode = /\.(ts|tsx)$/.test(file);

    lines.forEach((line, idx) => {
      if (isCommentLine(line)) return;
      const lineNo = idx + 1;

      if (!isUiPrimitive && (line.includes("outline-none") || /outline:\s*none/.test(line)) && !line.includes("focus-visible:")) {
        diagnostics.push(`${file}:${lineNo}: [frontend-craft] 禁止裸 outline-none/outline:none；必须配对 focus-visible 焦点环保障键盘可达性`);
      }

      if (isCode && !isUiPrimitive && /\banimate-spin\b|\bLoader2\b/.test(line)) {
        diagnostics.push(`${file}:${lineNo}: [frontend-craft] 禁止转圈加载器（animate-spin / Loader2）；改用骨架屏或静态加载文案`);
      }

      if (isCode && line.includes("dangerouslySetInnerHTML")) {
        diagnostics.push(`${file}:${lineNo}: [frontend-craft] 禁止 dangerouslySetInnerHTML；使用安全受控的 React 节点渲染`);
      }

      if (isCode && file !== "web/src/mygo.ts") {
        if (/一句话记账|一句话快记/.test(line) || /\bparseQuickCapture\b/.test(line)) {
          diagnostics.push(`${file}:${lineNo}: [frontend-craft] 禁止重新引入已下线的「一句话记账/快记」前端 UI 或 parseQuickCapture 调用`);
        }
      }
    });

    if (file.endsWith(".tsx") && !isUiPrimitive) {
      const tagRe = /<(DialogContent|SheetContent|ChartDetailSheet)\b([^>]*)>/gs;
      for (const match of source.matchAll(tagRe)) {
        const tag = match[1];
        const attrs = match[2] || "";
        const rawMaxW = attrs.match(/\b(?:sm:|md:|lg:)?max-w-[^\s"'}]+/g);
        if (rawMaxW) {
          diagnostics.push(
            `${file}:${lineAt(source, match.index)}: [frontend-craft] <${tag}> 禁止硬写 ${rawMaxW.join(", ")}；请使用统一 size="sm"|"md"|"lg" 档位`,
          );
        }
      }
    }
  }

  return diagnostics;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const diagnostics = await check({ root: fileURLToPath(new URL("../../../", import.meta.url)) });
  for (const diagnostic of diagnostics) console.error(diagnostic);
  console.log(`[${diagnostics.length ? "FAIL" : "OK"}] frontend-craft`);
  process.exitCode = diagnostics.length ? 1 : 0;
}
