import { existsSync } from "node:fs";
import { commandOutput } from "../context.mjs";

export const name = "audits";
export const parallelGroup = 2;
export const needsBuild = true;

const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const linuxChrome = ["/usr/bin/google-chrome", "/usr/bin/chromium"];
const scripts = ["a11y-audit.mjs", "layout-audit.mjs", "mobile-audit.mjs", "conflict-audit.mjs", "m4-interaction-audit.mjs"];

export async function run(ctx) {
  let env;
  if (process.env.CHROME_BIN === undefined && !existsSync(macChrome)) {
    const chrome = linuxChrome.find((path) => existsSync(path));
    if (!chrome) {
      return {
        ok: false,
        detail: `缺少 Chrome/Chromium，请设置 CHROME_BIN。已检查 ${[macChrome, ...linuxChrome].join("、")}`,
      };
    }
    env = { CHROME_BIN: chrome };
  }

  const items = await Promise.all(scripts.map(async (script) => {
    const command = [process.execPath, `tools/${script}`];
    const executed = await ctx.run(command, { cwd: "web", env, timeoutMs: 180_000 });
    return {
      name: script,
      ok: executed.code === 0,
      ms: executed.ms,
      output: commandOutput(`node tools/${script}`, executed),
    };
  }));
  const passed = items.filter((item) => item.ok).length;
  return { ok: passed === scripts.length, detail: `${passed}/${scripts.length} CDP 审计通过`, items };
}
