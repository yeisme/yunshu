import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, commandOutput } from "../context.mjs";

// A successful package exit alone also happens when a selector matches no tests.
// Require the selected test's own pass event, and always bypass the test cache.
export async function runNamedGoTest(ctx, { module, file, test, contract, remedy }) {
  const sourcePath = `${module}/${file}`;
  let line = 1;
  try {
    const source = await readFile(resolve(ctx.root, sourcePath), "utf8");
    const declaration = source.indexOf(`func ${test}(`);
    if (declaration < 0) {
      return [`${sourcePath}:1: [${contract}] 缺少 ${test}；恢复对账测试后再运行。`];
    }
    line = source.slice(0, declaration).split("\n").length;
  } catch (error) {
    return [`${sourcePath}:1: [${contract}] 无法读取对账测试 (${error.message})；恢复测试文件。`];
  }

  const command = ["go", "test", "-json", "-count=1", "-run", `^${test}$`, "."];
  const executed = await ctx.run(command, { cwd: module, env: { CGO_ENABLED: "0" }, timeoutMs: 180_000 });
  const events = [];
  const otherOutput = [];
  for (const outputLine of executed.stdout.split("\n")) {
    if (!outputLine) continue;
    try {
      events.push(JSON.parse(outputLine));
    } catch {
      otherOutput.push(outputLine);
    }
  }
  const passed = events.some((event) => event.Action === "pass" && event.Test === test);
  if (executed.code === 0 && passed) return [];

  const testOutput = events.map((event) => event.Output ?? "").join("")
    .replace(/(^|\n)(\s*)([\w.-]+\.go):(\d+):/g, `$1$2${module}/$3:$4:`);
  return [
    `${sourcePath}:${line}: [${contract}] ${test} ${passed ? "所在包失败" : "未通过或未执行"}；${remedy}\n`
      + commandOutput(`cd ${module} && ${command.join(" ")}`, {
        ...executed,
        stdout: [...otherOutput, testOutput].filter(Boolean).join("\n"),
      }),
  ];
}

// Single-shell fallback once app/ is retired in v2.2: verify web/src/App.tsx NAV, Route union, and TITLE stay aligned
// (naturally supporting /agents and retired routes without requiring app/page_set_test.go).
async function checkWebviewRoutesOnly(ctx) {
  const appPath = resolve(ctx.root, "web/src/App.tsx");
  let src;
  try {
    src = await readFile(appPath, "utf8");
  } catch (error) {
    return [`web/src/App.tsx:1: [routes] 无法读取 web/src/App.tsx (${error.message})`];
  }
  const diagnostics = [];
  const routeTypeMatch = src.match(/type\s+Route\s*=\s*([^;]+);/);
  const navMatch = src.match(/const\s+NAV\b[\s\S]*?=\s*\[([\s\S]*?)\];/);
  const titleMatch = src.match(/const\s+TITLE\b[\s\S]*?=\s*\{([\s\S]*?)\};/);
  if (!routeTypeMatch) diagnostics.push("web/src/App.tsx:1: [routes] 缺少 type Route 联合声明");
  if (!navMatch) diagnostics.push("web/src/App.tsx:1: [routes] 缺少 const NAV 导航声明");
  if (!titleMatch) diagnostics.push("web/src/App.tsx:1: [routes] 缺少 const TITLE 路由标题映射");
  if (diagnostics.length) return diagnostics;

  const unionRoutes = new Set([...routeTypeMatch[1].matchAll(/["']([a-z0-9-]+)["']/g)].map((m) => m[1]));
  const navEntries = [...navMatch[1].matchAll(/route:\s*["']([a-z0-9-]+)["'][\s\S]*?label:\s*["']([^"']+)["']/g)];
  const titleKeys = new Set([...titleMatch[1].matchAll(/(?:^|[,\n])\s*["']?([a-z0-9-]+)["']?\s*:/g)].map((m) => m[1]));

  if (navEntries.length === 0) {
    diagnostics.push("web/src/App.tsx:1: [routes] NAV 未声明任何路由项");
    return diagnostics;
  }
  const seen = new Set();
  for (const [, route, label] of navEntries) {
    if (seen.has(route)) diagnostics.push(`web/src/App.tsx:1: [routes] NAV 中存在重复路由 "${route}"`);
    seen.add(route);
    if (!label.trim()) diagnostics.push(`web/src/App.tsx:1: [routes] NAV 路由 "${route}" 缺少显示标签`);
    if (!unionRoutes.has(route)) diagnostics.push(`web/src/App.tsx:1: [routes] NAV 路由 "${route}" 未包含在 type Route 中`);
    if (!titleKeys.has(route)) diagnostics.push(`web/src/App.tsx:1: [routes] NAV 路由 "${route}" 缺少 TITLE 映射`);
  }
  for (const r of unionRoutes) {
    if (!seen.has(r)) diagnostics.push(`web/src/App.tsx:1: [routes] type Route 中的 "${r}" 未出现在 NAV 中`);
  }
  return diagnostics;
}

export async function check(ctx) {
  if (!existsSync(resolve(ctx.root, "app/page_set_test.go"))) {
    return checkWebviewRoutesOnly(ctx);
  }
  return runNamedGoTest(ctx, {
    module: "app",
    file: "page_set_test.go",
    test: "TestPageSetMatchesWebview",
    contract: "routes",
    remedy: "同步 app/model 的原生路由与 web/src/App.tsx 的 NAV 集合及标签。",
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const ctx = await createContext(root, { fast: false });
  try {
    const errors = await check(ctx);
    console.log(errors.length ? errors.join("\n") : "routes OK");
    process.exitCode = errors.length ? 1 : 0;
  } finally {
    await rm(ctx.tmpDir, { recursive: true, force: true });
  }
}
