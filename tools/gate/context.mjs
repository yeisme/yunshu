import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export async function createContext(root, args) {
  return {
    root,
    args,
    tmpDir: await mkdtemp(join(tmpdir(), "yunshu-gate-")),
    log: (message) => process.stderr.write(`${message}\n`),
    run(cmd, { cwd = root, env, timeoutMs } = {}) {
      const started = performance.now();
      const shell = typeof cmd === "string";
      const [command, ...commandArgs] = shell ? [cmd] : cmd;
      // Keep the timed command and its browser descendants in one process group.
      const detached = timeoutMs !== undefined && process.platform !== "win32";

      return new Promise((done) => {
        const child = spawn(command, commandArgs, {
          cwd: resolve(root, cwd),
          env: { ...process.env, ...env },
          shell,
          detached,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let spawnError;

        child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
        child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
        child.on("error", (error) => { spawnError = error; });

        const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
          timedOut = true;
          if (child.pid === undefined) return;
          try {
            if (detached) process.kill(-child.pid, "SIGKILL");
            else child.kill("SIGKILL");
          } catch (error) {
            if (error.code !== "ESRCH") spawnError = error;
          }
        }, timeoutMs);

        child.once("close", (code, signal) => {
          clearTimeout(timer);
          const diagnostic = timedOut
            ? `timed out after ${timeoutMs} ms`
            : signal && `terminated by ${signal}`;
          for (const message of [diagnostic, spawnError?.message].filter(Boolean)) {
            if (stderr && !stderr.endsWith("\n")) stderr += "\n";
            stderr += `${message}\n`;
          }
          done({
            code: timedOut ? 124 : spawnError ? 1 : code ?? 1,
            stdout,
            stderr,
            ms: Math.round(performance.now() - started),
          });
        });
      });
    },
  };
}

export function commandOutput(label, { code, stdout, stderr }) {
  return [`$ ${label} (exit ${code})`, stdout.trimEnd(), stderr.trimEnd()]
    .filter(Boolean).join("\n");
}
