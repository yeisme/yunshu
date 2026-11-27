import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writeReport(root, startedAt, durationMs, sections, json) {
  const ok = sections.every((section) => section.ok !== false);
  const report = { startedAt, durationMs, ok, sections };
  const contents = `${JSON.stringify(report, null, 2)}\n`;
  const dir = join(root, ".gate");
  const temporary = join(dir, `report.${process.pid}.tmp`);

  await mkdir(dir, { recursive: true });
  try {
    await writeFile(temporary, contents);
    await rename(temporary, join(dir, "report.json"));
  } finally {
    await rm(temporary, { force: true });
  }

  if (json) {
    process.stdout.write(contents);
  } else {
    for (const section of sections) {
      const status = section.ok === null ? "SKIP" : section.ok ? "OK" : "FAIL";
      console.log(`[${status}] ${section.name} (${section.ms} ms) ${section.detail}`);
      for (const item of section.items) {
        if (item.ok === false) {
          console.log(`  [FAIL] ${item.name} (${item.ms} ms)`);
          if (item.output) console.log(item.output);
        }
      }
    }
    console.log(`gate ${ok ? "OK" : "FAIL"} (${durationMs} ms) · .gate/report.json`);
  }
  return ok;
}
