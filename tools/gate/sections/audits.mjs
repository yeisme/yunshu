import { existsSync } from "node:fs";
import { join } from "node:path";
import { commandOutput } from "../context.mjs";
import { startGoPreviewServer } from "../../../web/tools/preview-server.mjs";

export const name = "audits";
export const parallelGroup = 2;
export const needsBuild = true;

const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const linuxChrome = ["/usr/bin/google-chrome", "/usr/bin/chromium"];

function activeScripts(root) {
  const scripts = ["a11y-audit.mjs", "layout-audit.mjs", "mobile-audit.mjs"];
  if (existsSync(join(root, "web/tools/m4-interaction-audit.mjs"))) {
    scripts.push("m4-interaction-audit.mjs");
  }
  return scripts;
}

export async function run(ctx) {
  const env = {};
  if (process.env.CHROME_BIN === undefined && !existsSync(macChrome)) {
    const chrome = linuxChrome.find((path) => existsSync(path));
    if (!chrome) {
      return {
        ok: false,
        detail: `缺少 Chrome/Chromium，请设置 CHROME_BIN。已检查 ${[macChrome, ...linuxChrome].join("、")}`,
      };
    }
    env.CHROME_BIN = chrome;
  }

  let previewServer = null;
  if (!process.env.YUNSHU_BASE) {
    previewServer = await startGoPreviewServer({
      webDir: join(ctx.root, "web"),
      distDir: join(ctx.root, "web/dist"),
    });
    env.YUNSHU_BASE = previewServer.baseUrl;
  }

  const scripts = activeScripts(ctx.root);
  const themes = ctx.args.bothThemes
    ? ["light", "dark"]
    : ctx.args.dark
      ? ["dark"]
      : ["light"];
  try {
    const items = [];
    for (const theme of themes) {
      const themeArgs = theme === "dark" ? ["--dark"] : [];
      const batch = await Promise.all(scripts.map(async (script) => {
        const command = [process.execPath, `tools/${script}`, ...themeArgs];
        const executed = await ctx.run(command, { cwd: "web", env, timeoutMs: 180_000 });
        const displayName = theme === "dark" ? `${script} --dark` : script;
        return {
          name: displayName,
          ok: executed.code === 0,
          ms: executed.ms,
          output: commandOutput(`node tools/${script}${theme === "dark" ? " --dark" : ""}`, executed),
        };
      }));
      items.push(...batch);
    }
    const passed = items.filter((item) => item.ok).length;
    const themeLabel = themes.length === 2 ? "亮+暗双主题" : themes[0] === "dark" ? "暗色主题" : "浅色主题";
    return { ok: passed === items.length, detail: `${passed}/${items.length} CDP 审计通过（${themeLabel}）`, items };
  } finally {
    if (previewServer) await previewServer.close();
  }
}
