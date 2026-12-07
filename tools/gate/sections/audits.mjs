import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { commandOutput } from "../context.mjs";

export const name = "audits";
export const parallelGroup = 2;
export const needsBuild = true;

const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const linuxChrome = ["/usr/bin/google-chrome", "/usr/bin/chromium"];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function fileContains(path, needle) {
  return existsSync(path) && readFileSync(path, "utf8").includes(needle);
}

function activeScripts(root) {
  const scripts = ["a11y-audit.mjs", "layout-audit.mjs", "mobile-audit.mjs"];
  // Auto-retire conflict-audit when sync UI or preview fixture is removed in v2.2, or skipped via env.
  const hasConflictAudit =
    process.env.YUNSHU_SKIP_CONFLICT_AUDIT !== "1" &&
    existsSync(join(root, "web/tools/conflict-audit.mjs")) &&
    existsSync(join(root, "web/src/lib/sync-conflicts-preview.json")) &&
    fileContains(join(root, "web/src/App.tsx"), "ConflictReviewSheet") &&
    fileContains(join(root, "web/src/pages/Settings.tsx"), "SyncSection");
  if (hasConflictAudit) scripts.push("conflict-audit.mjs");
  if (existsSync(join(root, "web/tools/m4-interaction-audit.mjs"))) {
    scripts.push("m4-interaction-audit.mjs");
  }
  return scripts;
}

async function startSharedDistServer(distDir) {
  const indexHtml = join(distDir, "index.html");
  if (!existsSync(indexHtml)) {
    throw new Error(`Missing ${indexHtml}`);
  }
  const cache = new Map();
  const readCached = (fp) => {
    let entry = cache.get(fp);
    if (!entry) {
      entry = { body: readFileSync(fp), type: MIME[extname(fp)] || "application/octet-stream" };
      cache.set(fp, entry);
    }
    return entry;
  };
  const server = createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    let filePath = join(distDir, urlPath === "/" ? "index.html" : urlPath);
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = indexHtml;
    }
    const { body, type } = readCached(filePath);
    const headers = { "Content-Type": type };
    if (urlPath.startsWith("/assets/")) {
      headers["Cache-Control"] = "public, max-age=300, immutable";
    }
    res.writeHead(200, headers);
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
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

  let sharedServer = null;
  if (!process.env.YUNSHU_BASE) {
    sharedServer = await startSharedDistServer(join(ctx.root, "web/dist"));
    env.YUNSHU_BASE = sharedServer.baseUrl;
  }

  const scripts = activeScripts(ctx.root);
  try {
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
  } finally {
    if (sharedServer) await sharedServer.close();
  }
}
