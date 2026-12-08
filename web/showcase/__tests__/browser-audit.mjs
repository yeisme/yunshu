// Run from web after build:pages. Requires Chrome and the agent-browser CDP CLI.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { preview } from "vite";

const exec = promisify(execFile);
const web = path.resolve(import.meta.dirname, "../..");
const shots = path.resolve(web, "../.gate/pages");
await mkdir(shots, { recursive: true });
const server = await preview({
  root: web,
  configFile: path.join(web, "vite.showcase.config.ts"),
  preview: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
});
const base = server.resolvedUrls.local[0];
const pages = [
  ["/", "概览"],
  ["/passes", "票根与卡包"],
  ["/charts", "图表"],
  ["/planning", "日历与规划"],
  ["/agent", "Agent"],
  ["/download", "下载"],
];
const selector = (id) => `[data-testid="${id}"]`;

async function audit(mode) {
  const session = `yunshu-showcase-${process.pid}-${mode}`;
  async function browser(...args) {
    const { stdout } = await exec("agent-browser", ["--session", session, "--json", ...args], {
      timeout: 35_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const reply = JSON.parse(stdout);
    assert.ok(reply.success, reply.error);
    return reply.data;
  }
  const evaluate = async (expression) => (await browser("eval", expression)).result;
  const wait = (expression) => browser("wait", "--fn", expression);
  async function click(target) {
    await evaluate(
      `document.querySelector(${JSON.stringify(target)}).scrollIntoView({behavior:'instant',block:'center'})`,
    );
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    await browser("click", target);
  }
  const textButton = (name) => browser("find", "role", "button", "click", "--name", name, "--exact");
  const center = selector("subs-ticket-center");
  const ruler = selector("subs-date-ruler");
  const paused = '[aria-label="隐私遮罩"]';
  const testAttribute = (target, name, value) =>
    wait(
      `document.querySelector(${JSON.stringify(target)})?.getAttribute(${JSON.stringify(name)}) === ${JSON.stringify(value)}`,
    );
  async function checkErrors(route) {
    const messages = (await browser("console")).messages.filter(
      (m) => m.type === "error" || m.level === "error",
    );
    const errors = (await browser("errors")).errors;
    const metrics = await evaluate(`({
      brokenImages: [...document.images].filter(i=>!i.complete || !i.naturalWidth).length,
      overflowX: document.documentElement.scrollWidth > innerWidth,
      unexpectedRequests: performance.getEntriesByType('resource').map(r=>new URL(r.name)).filter(u=>
        u.origin !== location.origin || !u.pathname.startsWith('/yunshu/') || u.pathname.includes('/api/')).map(u=>u.href),
      forbiddenCopy: document.body.innerText.match(/赋能|闭环|矩阵|壁垒|博物馆级|革命性|新一代|一站式|演示数据|v2\\.[23]/)?.[0] ?? null
    })`);
    assert.deepEqual(
      { messages, errors, ...metrics },
      {
        messages: [],
        errors: [],
        brokenImages: 0,
        overflowX: false,
        unexpectedRequests: [],
        forbiddenCopy: null,
      },
      mode + " " + route + " " + JSON.stringify({ messages, errors, ...metrics }),
    );
  }
  try {
    if (mode === "mobile") {
      await browser("set", "device", "iPhone 15");
      await browser("set", "viewport", "390", "844", "2");
    } else await browser("set", "viewport", "1440", "900", "2");
    await browser("set", "media", mode === "dark" ? "dark" : "light");
    for (const [route, label] of pages) {
      await browser("open", base + "#" + route);
      await wait(
        `document.title === ${JSON.stringify(label + " · 云枢")} && !!document.querySelector("main h1")`,
      );
      await browser("wait", "--load", "networkidle");
      await evaluate("document.fonts.ready.then(() => true)");
      assert.deepEqual(
        await evaluate("[innerWidth,innerHeight,document.documentElement.classList.contains('dark')]"),
        [mode === "mobile" ? 390 : 1440, mode === "mobile" ? 844 : 900, mode === "dark"],
      );
      await checkErrors(route);
      await browser("screenshot", path.join(shots, mode + "-" + (route.slice(1) || "home") + ".png"));
      if (route === "/") {
        const font = ".instrument-font select";
        const headingFont = "getComputedStyle(document.querySelector('main h1')).fontFamily";
        const originalFont = await evaluate(headingFont);
        for (const [id, family, target] of [
          ["source-sans", "Yunshu Noto Sans SC", "body"],
          ["lxgw-wenkai", "Yunshu WenKai", "body"],
          ["inter", "Inter", "body"],
          ["mono", "JetBrains Mono", ".spec-strip dd"],
        ]) {
          await browser("select", font, id);
          await wait(`document.body.dataset.font === ${JSON.stringify(id)} &&
            getComputedStyle(document.querySelector(${JSON.stringify(target)})).fontFamily.includes(${JSON.stringify(family)})`);
          assert.ok(
            await evaluate(
              `document.fonts.load('16px "${family}"').then(faces => faces.length > 0 && faces.every(f => f.status === 'loaded'))`,
            ),
          );
        }
        await browser("press", "Control+k");
        await browser("fill", '[role="dialog"] [role="combobox"]', "霞鹜文楷");
        await browser("press", "Enter");
        await wait(
          "document.body.dataset.font === 'lxgw-wenkai' && !document.querySelector('[role=dialog]')",
        );
        assert.notEqual(await evaluate(headingFont), originalFont);
        await browser("select", font, "default");
        await wait(`${headingFont} === ${JSON.stringify(originalFont)}`);
        const before = await evaluate(
          "getComputedStyle(document.documentElement).getPropertyValue('--accent-user')",
        );
        await textButton("陶土");
        await wait("document.documentElement.dataset.accent === 'terracotta'");
        assert.notEqual(
          await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent-user')"),
          before,
        );
        const palette = [
          ["松绿", "green"],
          ["墨黑", "ink"],
          ["苍松", "pine"],
          ["群青", "cyan"],
          ["琥珀", "amber"],
          ["紫檀", "purple"],
          ["钴蓝", "blue"],
        ];
        for (const [label, id] of palette) {
          await textButton(label);
          assert.ok(
            await evaluate(
              `getComputedStyle(document.documentElement).getPropertyValue('--accent-user').trim() === getComputedStyle(document.documentElement).getPropertyValue('--accent-preset-${id}').trim()`,
            ),
          );
        }
        await textButton(mode === "dark" ? "宣纸浅色" : "石墨深色");
        await wait(`document.documentElement.classList.contains('dark') === ${mode !== "dark"}`);
        await textButton("切换明暗主题");
        await click(paused);
        await wait(`document.querySelector('${center}').innerText.includes('****')`);
        assert.ok(!(await evaluate(`document.querySelector('${center}').innerText`)).includes("78"));
        await click(paused);
        await textButton("动效手感");
        await wait("document.documentElement.dataset.motion === 'subtle'");
        await textButton("动效手感");
        await click(selector("subs-deck-next"));
        await testAttribute(center, "data-index", "1");
        await browser("press", mode === "dark" ? "Control+k" : "Meta+k");
        await browser("wait", '[role="dialog"]');
        await browser("fill", '[role="dialog"] [role="combobox"]', "日历与规划");
        await browser("press", "Enter");
        await wait("location.hash === '#/planning' && !document.querySelector('[role=dialog]')");
      } else if (route === "/passes") {
        await click(selector("subs-deck-next"));
        await testAttribute(center, "data-index", "1");
        await testAttribute(ruler, "aria-valuenow", "1");
        await browser("focus", ruler);
        await browser("press", "ArrowRight");
        await testAttribute(center, "data-index", "2");
        await testAttribute(ruler, "aria-valuenow", "2");
        if (mode !== "mobile") {
          const [x, y] = await evaluate(
            `(() => { const el=document.querySelector('${center}'); el.scrollIntoView({behavior:'instant',block:'center'}); const r=el.getBoundingClientRect(); return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]; })()`,
          );
          await browser("mouse", "move", String(x), String(y));
          await browser("mouse", "down");
          for (const offset of [22, 62, 112]) await browser("mouse", "move", String(x - offset), String(y));
          await browser("mouse", "up");
          await wait(
            `Number(document.querySelector('${center}').dataset.index) > 2 && document.querySelector('${ruler}').getAttribute('aria-valuenow') === document.querySelector('${center}').dataset.index`,
          );
        }
        await click(selector("wallet-card-credit"));
        await testAttribute(selector("wallet-card-credit"), "aria-expanded", "true");
        await browser("wait", selector("wallet-card-detail-credit"));
        await click(paused);
        await wait(`document.querySelector('${selector("wallet-card-credit")}').innerText.includes('****')`);
        await click(paused);
      } else if (route === "/charts") {
        await textButton("原比例");
        await testAttribute(selector("ledger-daily-plot-host"), "data-scale-mode", "linear");
        await textButton("断轴缩放");
        await testAttribute(selector("ledger-daily-plot-host"), "data-scale-mode", "break");
        await click(selector("heatmap-norm-global"));
        await wait(
          "document.querySelector('[data-testid=category-weekday-heatmap]').innerText.includes('按全局峰值着色')",
        );
        await click(paused);
        await wait(
          "!document.querySelector('[data-testid=ledger-daily-plot-host]') && document.querySelector('.mask-panel').innerText.includes('****')",
        );
        await click(paused);
      } else if (route === "/planning") {
        if (mode === "mobile") {
          const clipped = await evaluate(`[...document.querySelectorAll('[role=gridcell] .num.truncate')]
            .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth).map(el => el.textContent)`);
          assert.deepEqual(clipped, [], "clipped calendar amounts");
        }
        const detail = selector("planning-day-detail");
        await click(selector("ledger-cal-day-2026-12-05"));
        await wait(`document.querySelector('${detail}').innerText.includes('十二月房租') &&
          document.querySelector('${detail}').innerText.includes('3,800.00') &&
          document.querySelector('${detail}').innerText.includes('周末聚餐')`);
        await click(selector("ledger-cal-day-2026-12-04"));
        await wait(`document.querySelector('${detail}').innerText.includes('当天没有流水')`);
        const saved = "document.querySelector('[data-testid=loan-interest-saved]').textContent";
        const before = await evaluate(saved);
        assert.equal(before, "¥273,910.45");
        await evaluate(
          "document.querySelector('.loan-results').scrollIntoView({behavior:'instant',block:'center'})",
        );
        await browser("screenshot", path.join(shots, mode + "-mortgage.png"));
        await browser("focus", 'input[aria-label="提前还款金额"]');
        await browser("press", "ArrowRight");
        await wait(`${saved} !== ${JSON.stringify(before)}`);
        await click(paused);
        await wait(`${saved} === '****' && !document.querySelector('.loan-chart svg') &&
          !document.querySelector('[data-testid=ledger-calendar-view]') && !document.querySelector('main').innerText.includes('¥')`);
        await click(paused);
        await browser("wait", selector("ledger-calendar-view"));
      } else if (route === "/agent") {
        for (const [os, db] of [
          ["macos", "~/Library/Application Support/Yunshu/yunshu.db"],
          ["windows", "%APPDATA%\\Yunshu\\yunshu.db"],
          ["linux", "~/.config/Yunshu/yunshu.db"],
        ]) {
          const tab = selector("agent-workflow-platform-" + os);
          await click(tab);
          await testAttribute(tab, "aria-pressed", "true");
          await wait(
            `document.querySelector('[data-testid=agent-workflow-panel-claude]').innerText.includes(${JSON.stringify(db)})`,
          );
        }
        await browser("press", "j");
        await wait("document.querySelector('.entry-row[aria-pressed=true]').innerText.includes('地铁')");
        await browser("press", "k");
        await browser("press", "c");
        await wait("document.querySelector('[data-testid=confirmed-count]').textContent === '1'");
        await textButton("暂停写入");
        await browser("press", "x");
        assert.equal(await evaluate("document.querySelectorAll('.entry-row').length"), 4);
        await textButton("恢复写入");
        await browser("press", "x");
        await wait("document.querySelectorAll('.audit-log code').length === 2");
        assert.ok(
          await evaluate(
            "[...document.querySelectorAll('.audit-log code')].every(c=>/^[a-f0-9]{64}$/.test(c.textContent))",
          ),
        );
      } else if (route === "/download") {
        await textButton("arm64");
        assert.ok(await evaluate("!!document.querySelector('a[href$=\"linux-arm64.tar.gz\"]')"));
      }
      await checkErrors(route);
      console.log(`${mode} #${route} consoleErrors=0 pageErrors=0 brokenImages=0 overflowX=false`);
    }
  } catch (error) {
    console.error(
      await evaluate(
        `({hash: location.hash, focus: document.activeElement?.outerHTML.slice(0,250), privacy: document.querySelector('[aria-label="隐私遮罩"]')?.outerHTML.slice(0,200), wallet: document.querySelector('[data-testid="wallet-card-credit"]')?.innerText, dialog: document.querySelector('[role="dialog"]')?.innerText})`,
      ),
    );
    throw error;
  } finally {
    await browser("close");
  }
}
try {
  for (const mode of ["light", "dark", "mobile"]) await audit(mode);
  console.log("PASS · 18/18 route/viewport checks and interaction checks");
} finally {
  await server.close();
}
