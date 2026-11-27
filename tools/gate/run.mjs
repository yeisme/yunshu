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
    },
  });
  return {
    fast: values.fast,
    only: values.only === undefined ? undefined : values.only.split(",").map((name) => name.trim()),
    json: values.json,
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

function orderedGroups(sections, fe) {
  const groups = new Map();
  const afterBuild = new Map();
  for (const section of sections) {
    const group = section.parallelGroup;
    const batches = fe && section.needsBuild && group <= fe.parallelGroup
      ? afterBuild : groups;
    if (!batches.has(group)) batches.set(group, []);
    batches.get(group).push(section);
  }

  const byGroup = ([a], [b]) => a - b;
  const ordered = [...groups].sort(byGroup);
  if (afterBuild.size > 0) {
    const buildGroup = ordered.findIndex(([group]) => group === fe.parallelGroup);
    ordered.splice(buildGroup + 1, 0, ...[...afterBuild].sort(byGroup));
  }
  return ordered.map(([, batch]) => batch);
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
    const feSelected = fe !== undefined || skippedAndLoadResults.some((section) => section.name === "fe");
    const distExists = () => existsSync(join(root, "web/dist/index.html"));
    let buildReady = !feSelected && distExists();

    const results = [];
    for (const group of orderedGroups(sections, fe)) {
      const completed = await Promise.all(group.map((section) => runSection(section, ctx, buildReady)));
      results.push(...completed);
      const frontend = completed.find((section) => section.name === "fe");
      if (frontend) {
        buildReady = frontend.items.some((item) => item.name === "build:web" && item.ok) && distExists();
      }
    }
    results.push(...skippedAndLoadResults);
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
