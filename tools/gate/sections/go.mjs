import { commandOutput } from "../context.mjs";

export const name = "go";
export const parallelGroup = 1;
export const needsBuild = false;

const modules = ["web", "internal", "app", "cmd/yunshu", "cmd/yunshu-mcp", "server"];

export async function run(ctx) {
  const steps = ctx.args.fast ? ["vet"] : ["build", "vet", "test"];
  const items = await Promise.all(modules.map(async (module) => {
    let ok = true;
    let ms = 0;
    const output = [];
    for (const step of steps) {
      const command = ["go", step, "./..."];
      const executed = await ctx.run(command, { cwd: module });
      if (executed.code !== 0) ok = false;
      ms += executed.ms;
      output.push(commandOutput(command.join(" "), executed));
    }
    return { name: module, ok, ms, output: output.join("\n") };
  }));

  const passed = items.filter((item) => item.ok).length;
  return { ok: passed === modules.length, detail: `${passed}/${modules.length} 模块 ${steps.join("+")} 通过`, items };
}
