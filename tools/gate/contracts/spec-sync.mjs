import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext } from "../context.mjs";
import { runNamedGoTest } from "./routes.mjs";

export async function check(ctx) {
  const results = await Promise.all([
    runNamedGoTest(ctx, {
      module: "cmd/yunshu-mcp",
      file: "spec_sync_test.go",
      test: "TestSpecToolCatalogMatchesCode",
      contract: "spec-sync",
      remedy: "对齐 spec/agent-api.md 的 MCP 工具名、权限与 allRegisteredTools()。",
    }),
    runNamedGoTest(ctx, {
      module: "cmd/yunshu",
      file: "spec_sync_test.go",
      test: "TestSpecCLICommandTreeMatchesCode",
      contract: "spec-sync",
      remedy: "对齐 spec/agent-api.md 的 CLI 命令树与 rootUsage。",
    }),
  ]);
  return results.flat();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const ctx = await createContext(root, { fast: false });
  try {
    const errors = await check(ctx);
    console.log(errors.length ? errors.join("\n") : "spec-sync OK");
    process.exitCode = errors.length ? 1 : 0;
  } finally {
    await rm(ctx.tmpDir, { recursive: true, force: true });
  }
}
