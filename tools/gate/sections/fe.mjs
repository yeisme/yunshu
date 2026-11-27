import { commandOutput } from "../context.mjs";

export const name = "fe";
export const parallelGroup = 1;
export const needsBuild = false;

export async function run(ctx) {
  const steps = ctx.args.fast ? ["typecheck"] : ["typecheck", "build:web"];
  const items = [];
  for (const step of steps) {
    const command = ["bun", "run", step];
    const executed = await ctx.run(command, { cwd: "web" });
    items.push({
      name: step,
      ok: executed.code === 0,
      ms: executed.ms,
      output: commandOutput(command.join(" "), executed),
    });
  }
  const detail = items.map((item) => `${item.name} ${item.ok ? "通过" : "失败"}`).join("，");
  return { ok: items.every((item) => item.ok), detail, items };
}
