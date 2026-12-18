/**
 * Shared launcher for Yunshu's real Go SQLite preview server (`web/cmd/preview`).
 *
 * Builds `web/cmd/preview` with `CGO_ENABLED=0`, launches it on an ephemeral localhost port
 * (`--addr 127.0.0.1:0 --static <distDir>`), waits for `GET /api/health` (`ok && isolated_db`),
 * and tears down both the child process and temporary binary cleanly on `close()`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startGoPreviewServer({
  webDir,
  distDir,
  dataset = "real",
  seed = true,
  timeoutMs = 30_000,
}) {
  const absWebDir = resolve(webDir);
  const absDistDir = resolve(distDir);
  const indexHtml = join(absDistDir, "index.html");
  if (!existsSync(indexHtml)) {
    throw new Error(`Missing ${indexHtml}. Run "bun run build:web" first.`);
  }

  const binDir = mkdtempSync(join(tmpdir(), "yunshu-preview-bin-"));
  const binName = process.platform === "win32" ? "yunshu-preview.exe" : "yunshu-preview";
  const binPath = join(binDir, binName);
  const goEnv = { ...process.env, CGO_ENABLED: "0" };

  const built = spawnSync("go", ["build", "-o", binPath, "./cmd/preview"], {
    cwd: absWebDir,
    env: goEnv,
    encoding: "utf8",
  });
  if (built.status !== 0) {
    rmSync(binDir, { recursive: true, force: true });
    const detail = [built.stdout, built.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`go build ./cmd/preview failed (exit ${built.status}): ${detail}`);
  }

  const child = spawn(
    binPath,
    ["--addr", "127.0.0.1:0", "--static", absDistDir, "--dataset", dataset, `--seed=${seed ? "true" : "false"}`],
    {
      cwd: absWebDir,
      env: goEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let logs = "";
  let baseUrl = null;
  let exited = false;
  let exitCode = null;
  const onChunk = (chunk) => {
    const text = chunk.toString("utf8");
    logs += text;
    if (!baseUrl) {
      const m = text.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) baseUrl = `http://127.0.0.1:${m[1]}`;
    }
  };
  child.stdout?.on("data", onChunk);
  child.stderr?.on("data", onChunk);
  child.once("exit", (code) => {
    exited = true;
    exitCode = code;
  });

  let closed = false;
  const cleanupSync = () => {
    if (!exited) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    try {
      rmSync(binDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };
  process.once("exit", cleanupSync);

  const close = async () => {
    if (closed) return;
    closed = true;
    process.removeListener("exit", cleanupSync);
    if (!exited) {
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolveExit();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolveExit();
        });
        try {
          child.kill("SIGTERM");
        } catch {
          clearTimeout(timer);
          resolveExit();
        }
      });
    }
    try {
      rmSync(binDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited) {
      await close();
      throw new Error(`yunshu-preview exited early (code=${exitCode}): ${logs.trim()}`);
    }
    if (baseUrl) {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) {
          const data = await res.json();
          if (data?.ok === true && data?.isolated_db === true) {
            return { baseUrl, close, server: { close } };
          }
        }
      } catch {
        // retry until deadline
      }
    }
    await sleep(40);
  }

  await close();
  throw new Error(`Timed out waiting for yunshu-preview /api/health (${timeoutMs}ms). Logs: ${logs.trim()}`);
}
