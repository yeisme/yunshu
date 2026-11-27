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
  const executed = await ctx.run(command, { cwd: module, timeoutMs: 180_000 });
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

export async function check(ctx) {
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
