import { existsSync } from "node:fs";
import { join } from "node:path";
import { commandOutput } from "../context.mjs";

export const name = "fe";
export const parallelGroup = 1;
export const needsBuild = false;

export async function run(ctx) {
  // typecheck already runs `tsc --noEmit`; run `vite build` concurrently for build:web
  // so we never pay for `tsc --noEmit` twice and audits can start as soon as dist/ is ready.
  const steps = ctx.args.fast
    ? [{ name: "typecheck", command: ["bun", "run", "typecheck"] }]
    : [
        { name: "typecheck", command: ["bun", "run", "typecheck"] },
        { name: "test", command: ["bun", "test"] },
        { name: "build:web", command: ["bunx", "vite", "build"] },
      ];

  const items = await Promise.all(
    steps.map(async ({ name: stepName, command }) => {
      const executed = await ctx.run(command, { cwd: "web" });
      const ok = executed.code === 0;
      if (stepName === "build:web") {
        const ready = ok && existsSync(join(ctx.root, "web/dist/index.html"));
        ctx.notifyBuildReady?.(ready);
      }
      return {
        name: stepName,
        ok,
        ms: executed.ms,
        output: commandOutput(command.join(" "), executed),
      };
    }),
  );

  const detail = items.map((item) => `${item.name} ${item.ok ? "通过" : "失败"}`).join("，");
  return { ok: items.every((item) => item.ok), detail, items };
}
