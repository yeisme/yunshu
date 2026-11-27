import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commandOutput, createContext } from "../context.mjs";

export async function checkGoSource(ctx, contract) {
  const names = ["main", "money", "timezone"];
  const paths = names.map((name) => `tools/gate/contracts/go-source/${name}.go`);
  const command = ["go", "run", ...paths, contract];
  const result = await ctx.run(command, { timeoutMs: 60_000 });
  if (result.code === 0) return [];
  return [commandOutput(command.join(" "), result)];
}

export async function runStandalone(url, name, check) {
  if (!process.argv[1] || resolve(process.argv[1]) !== fileURLToPath(url)) return;
  const ctx = await createContext(fileURLToPath(new URL("../../../", url)), {});
  try {
    const errors = await check(ctx);
    for (const error of errors) console.error(error);
    console.log(`[${errors.length ? "FAIL" : "OK"}] ${name}`);
    process.exitCode = errors.length ? 1 : 0;
  } finally {
    await rm(ctx.tmpDir, { recursive: true, force: true });
  }
}
