import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// web/ and app/ ship these wrappers byte for byte when the legacy native app/ shell exists.
// Once app/ is retired in v2.2, we still verify core web/ wrappers and keep internal/desktop platform-free.
const wrappers = ["app_bindings.go", "sync_bindings.go", "diagnostics.go", "store_bindings.go"];
const coreWebWrappers = ["app_bindings.go", "diagnostics.go", "store_bindings.go"];

// The logic both shells share. Without build constraints every platform,
// including the windows-go CI job, compiles and tests all of it.
const desktopDir = "internal/desktop";

// go/build reads a trailing _GOOS or _GOARCH in a file name (before an optional
// _test) as a build constraint. Lists copied from Go's internal/syslist.
const knownOS = new Set("aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris wasip1 windows zos".split(" "));
const knownArch = new Set("386 amd64 amd64p32 arm armbe arm64 arm64be loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc ppc64 ppc64le riscv riscv64 s390 s390x sparc sparc64 wasm".split(" "));

// The lines go/build/constraint accepts: "//go:build", and "// +build" with the space optional.
const constraintLine = /^\/\/(?:go:build|\s*\+build)(?:\s|$)/;

async function readOptional(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// The raw line holding byte offset at, newline included and JSON-quoted, so
// whitespace, CRLF or a missing final newline stay visible.
function excerpt(buffer, at) {
  const start = at === 0 ? 0 : buffer.lastIndexOf(0x0a, at - 1) + 1;
  const newline = buffer.indexOf(0x0a, at);
  const text = buffer.subarray(start, newline < 0 ? buffer.length : newline + 1).toString("utf8");
  return text ? JSON.stringify(text.length > 120 ? `${text.slice(0, 120)}…` : text) : "（文件结束）";
}

async function checkWrappers(root) {
  const diagnostics = [];
  const hasAppShell = existsSync(join(root, "app"));
  if (!hasAppShell) {
    for (const file of coreWebWrappers) {
      const web = await readOptional(join(root, "web", file));
      if (!web) diagnostics.push(`web/${file}:1: [binding-parity] 缺少 web/${file}；单壳模式下仍须保留核心绑定包装`);
    }
    return diagnostics;
  }
  for (const file of wrappers) {
    const [web, app] = await Promise.all([readOptional(join(root, "web", file)), readOptional(join(root, "app", file))]);
    // sync_bindings.go may be retired from both shells in v2.2 before app/ itself is deleted.
    if (!web && !app && file === "sync_bindings.go") continue;
    if (!web || !app) {
      for (const [shell, data] of [["web", web], ["app", app]]) {
        if (!data) diagnostics.push(`${shell}/${file}:1: [binding-parity] 缺少 ${shell}/${file}；两个壳都必须保留这份绑定包装，且彼此逐字节相同`);
      }
      continue;
    }
    if (Buffer.compare(web, app) === 0) continue;
    let at = 0;
    while (at < web.length && at < app.length && web[at] === app[at]) at++;
    // Bytes before the first difference are identical, so the line matches in both files.
    const line = web.subarray(0, at).toString("utf8").split("\n").length;
    diagnostics.push(`web/${file}:${line}: [binding-parity] web/${file} 与 app/${file} 必须逐字节相同，第 ${line} 行起出现差异（web ${excerpt(web, at)}，app ${excerpt(app, at)}）；共享逻辑移入 ${desktopDir}，两个壳只保留相同的 logCall + 委托`);
  }
  return diagnostics;
}

function filenameConstraint(name) {
  // Mirrors go/build goodOSArchFile: only the part after the first "_" counts.
  const parts = name.slice(0, name.indexOf(".")).split("_").slice(1);
  if (parts.at(-1) === "test") parts.pop();
  const last = parts.at(-1);
  return knownOS.has(last) || knownArch.has(last) ? last : undefined;
}

// Constraint lines where go/build parseFileHeader honors them: in the header,
// which ends at the first non-comment text, and outside /* */ comments.
function headerConstraints(text) {
  const found = [];
  let inBlock = false;
  scan: for (const [index, raw] of text.split("\n").entries()) {
    let line = raw.trim();
    if (!inBlock && constraintLine.test(line)) found.push({ line: index + 1, text: line });
    while (line) {
      if (inBlock) {
        const end = line.indexOf("*/");
        if (end < 0) continue scan;
        inBlock = false;
        line = line.slice(end + 2).trim();
      } else if (line.startsWith("//")) {
        continue scan;
      } else if (line.startsWith("/*")) {
        inBlock = true;
        line = line.slice(2).trim();
      } else {
        break scan;
      }
    }
  }
  return found;
}

async function checkDesktop(root) {
  let entries;
  try {
    entries = await readdir(join(root, desktopDir), { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [`${desktopDir}:1: [binding-parity] 找不到 ${desktopDir}；恢复两个壳共享的绑定逻辑后重跑`];
    throw error;
  }
  // The package's own files, as go/build collects them: symlinks are followed,
  // names starting with "." or "_" are skipped, subpackages are separate packages.
  const files = entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".go"))
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(".") && !name.startsWith("_"))
    .sort();
  if (files.length === 0) return [`${desktopDir}:1: [binding-parity] ${desktopDir} 下没有 Go 源码；恢复两个壳共享的绑定逻辑后重跑`];

  const diagnostics = [];
  for (const name of files) {
    const file = `${desktopDir}/${name}`;
    const suffix = filenameConstraint(name);
    if (suffix) {
      diagnostics.push(`${file}:1: [binding-parity] 文件名后缀 _${suffix} 是隐式构建约束，go/build 只在 ${suffix} 上编译它；${desktopDir} 必须与平台无关，去掉后缀，平台代码移到带约束的包（参照 internal/syncclient/custody_*.go）`);
    }
    for (const { line, text } of headerConstraints(await readFile(join(root, file), "utf8"))) {
      diagnostics.push(`${file}:${line}: [binding-parity] ${desktopDir} 禁止构建约束（${text}）；它必须在每个平台完整编译，并由 windows-go CI 覆盖，平台代码移到带约束的包（参照 internal/syncclient/custody_*.go）`);
    }
  }
  return diagnostics;
}

export async function check(ctx) {
  const [wrapperDiagnostics, desktopDiagnostics] = await Promise.all([checkWrappers(ctx.root), checkDesktop(ctx.root)]);
  return [...wrapperDiagnostics, ...desktopDiagnostics];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const diagnostics = await check({ root: fileURLToPath(new URL("../../../", import.meta.url)) });
  for (const diagnostic of diagnostics) console.error(diagnostic);
  console.log(`[${diagnostics.length ? "FAIL" : "OK"}] binding-parity`);
  process.exitCode = diagnostics.length ? 1 : 0;
}
