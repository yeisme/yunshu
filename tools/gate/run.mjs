import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createContext } from "./context.mjs";
import { writeReport } from "./report.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sectionDir = new URL("./sections/", import.meta.url);
const fastSections = new Set(["go", "fe", "contracts"]);

function parseOptions() {
  const { values } = parseArgs({
    options: {
      fast: { type: "boolean", default: false },
      only: { type: "string" },
      json: { type: "boolean", default: false },
      dark: { type: "boolean", default: false },
      "both-themes": { type: "boolean", default: false },
    },
  });
  return {
    fast: values.fast,
    only: values.only === undefined ? undefined : values.only.split(",").map((name) => name.trim()),
    json: values.json,
    dark: values.dark,
    bothThemes: values["both-themes"],
  };
}

function result(name, ok, detail, ms = 0, items = []) {
  return { name, ok, ms, detail, items };
}

async function loadSections(ctx, results) {
  const files = await readdir(sectionDir, { withFileTypes: true });
  const available = new Map(files
    .filter((file) => file.isFile() && file.name.endsWith(".mjs"))
    .map((file) => [file.name.slice(0, -4), file.name]));
  const names = new Set(ctx.args.only ?? [...available.keys(), "contracts"]);
  const sections = [];

  for (const name of names) {
    if (!available.has(name) && name !== "contracts") {
      results.push(result(name, false, `unknown section: ${name || "(empty)"}`));
    } else if (ctx.args.fast && !fastSections.has(name)) {
      results.push(result(name, null, "skipped by --fast"));
    } else if (!available.has(name)) {
      const detail = "skipped: optional contracts.mjs is missing";
      ctx.log(`[WARN] ${name}: ${detail}`);
      results.push(result(name, null, detail));
    } else {
      try {
        const section = await import(new URL(available.get(name), sectionDir));
        if (section.name !== name || !Number.isFinite(section.parallelGroup)
            || typeof section.needsBuild !== "boolean" || typeof section.run !== "function") {
          throw new Error("invalid section exports (name, parallelGroup, needsBuild, run)");
        }
        sections.push(section);
      } catch (error) {
        results.push(result(name, false, `could not load section: ${error.message}`));
      }
    }
  }
  return sections;
}

async function runSection(section, ctx, buildReady) {
  if (section.needsBuild && !buildReady) {
    return result(section.name, false, "web/dist/index.html unavailable; a successful fe build is required");
  }

  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const { ok, detail, items } = await section.run(ctx);
    if (typeof ok !== "boolean" || typeof detail !== "string"
        || (items !== undefined && !Array.isArray(items))) {
      throw new Error("invalid section result (ok, detail, items)");
    }
    return result(section.name, ok, detail, elapsed(), items);
  } catch (error) {
    return result(section.name, false, `section threw: ${error?.message ?? error}`, elapsed());
  }
}

async function main() {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const args = parseOptions();
  const ctx = await createContext(root, args);
  try {
    const skippedAndLoadResults = [];
    const sections = await loadSections(ctx, skippedAndLoadResults);
    const fe = sections.find((section) => section.name === "fe");
    const goSec = sections.find((section) => section.name === "go");
    const feSelected = fe !== undefined || skippedAndLoadResults.some((section) => section.name === "fe");
    const distExists = () => existsSync(join(root, "web/dist/index.html"));

    // Pipeline build-dependent sections (audits) as soon as fe's `build:web` finishes,
    // and run `contracts` right after `go` finishes (avoiding Go build-cache lock contention
    // without blocking contracts behind fe's bun test).
    let resolveBuild;
    let buildSettled = false;
    const buildReadyPromise = new Promise((resolve) => {
      resolveBuild = (ready) => {
        if (buildSettled) return;
        buildSettled = true;
        resolve(Boolean(ready));
      };
    });
    if (!feSelected) {
      resolveBuild(distExists());
    } else if (fe === undefined) {
      resolveBuild(false);
    } else {
      ctx.notifyBuildReady = (ready) => resolveBuild(ready);
    }

    const byName = new Map(sections.map((s) => [s.name, s]));
    const handled = new Set();
    const lanes = [];

    if (fe) {
      handled.add("fe");
      lanes.push(
        runSection(fe, ctx, true).then((res) => {
          resolveBuild(res.items.some((item) => item.name === "build:web" && item.ok) && distExists());
          return [res];
        }),
      );
    }

    const contracts = byName.get("contracts");
    if (goSec || contracts) {
      if (goSec) handled.add("go");
      if (contracts) handled.add("contracts");
      lanes.push((async () => {
        const out = [];
        if (goSec) out.push(await runSection(goSec, ctx, true));
        if (contracts) out.push(await runSection(contracts, ctx, true));
        return out;
      })());
    }

    const remainingImmediate = sections.filter((s) => !handled.has(s.name) && !s.needsBuild);
    const remainingAfterBuild = sections.filter((s) => !handled.has(s.name) && s.needsBuild);

    const runGroupMap = async (list, getBuildReady) => {
      const byGroup = new Map();
      for (const section of list) {
        if (!byGroup.has(section.parallelGroup)) byGroup.set(section.parallelGroup, []);
        byGroup.get(section.parallelGroup).push(section);
      }
      const ordered = [...byGroup].sort(([a], [b]) => a - b);
      const out = [];
      for (const [, group] of ordered) {
        const ready = await getBuildReady();
        const completed = await Promise.all(group.map((section) => runSection(section, ctx, ready)));
        out.push(...completed);
      }
      return out;
    };

    if (remainingImmediate.length > 0) {
      lanes.push(runGroupMap(remainingImmediate, async () => true));
    }
    if (remainingAfterBuild.length > 0) {
      lanes.push(buildReadyPromise.then((ready) => runGroupMap(remainingAfterBuild, async () => ready)));
    }

    const laneResults = await Promise.all(lanes);
    const results = [...laneResults.flat(), ...skippedAndLoadResults];
    const durationMs = Math.round(performance.now() - started);
    process.exitCode = await writeReport(root, startedAt, durationMs, results, args.json) ? 0 : 1;
  } finally {
    await rm(ctx.tmpDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`gate: ${error.message}`);
  process.exitCode = 1;
});
