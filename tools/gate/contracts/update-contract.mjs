import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeContractHash } from "../../update/contract-hash.mjs";

/**
 * Enforces auto-update integrity invariants:
 * 1. web/mygo.config.ts updates.publicKey matches internal/updater/trust.go DefaultPublicKey.
 * 2. The public key is a valid base64-encoded 32-byte Ed25519 key.
 * 3. No Ed25519 private key file (mygo-update.key) exists inside the repository tree.
 * 4. CHANGELOG.md contains a release notes section matching web/mygo.config.ts version.
 * 5. tools/update/contract-hash.mjs computes a valid 16-hex RPC contract hash from web/src/mygo.ts.
 */
export async function check(ctx) {
  const diagnostics = [];
  const root = ctx.root;

  const configPath = join(root, "web/mygo.config.ts");
  const trustPath = join(root, "internal/updater/trust.go");
  const changelogPath = join(root, "CHANGELOG.md");
  const mygoTsPath = join(root, "web/src/mygo.ts");

  const [configSrc, trustSrc, changelogSrc] = await Promise.all([
    readFile(configPath, "utf8"),
    readFile(trustPath, "utf8"),
    readFile(changelogPath, "utf8"),
  ]);

  const configPubMatch = configSrc.match(/publicKey:\s*"([^"]+)"/);
  const trustPubMatch = trustSrc.match(/DefaultPublicKey\s*=\s*"([^"]+)"/);
  const configVerMatch = configSrc.match(/\bversion:\s*"([^"]+)"/);

  if (!configPubMatch) {
    diagnostics.push("web/mygo.config.ts:1: [update-contract] 缺少 updates.publicKey 配置");
  }
  if (!trustPubMatch) {
    diagnostics.push("internal/updater/trust.go:1: [update-contract] 缺少 DefaultPublicKey 常量");
  }
  if (configPubMatch && trustPubMatch) {
    const a = configPubMatch[1].trim();
    const b = trustPubMatch[1].trim();
    if (a !== b) {
      diagnostics.push(
        `web/mygo.config.ts:1: [update-contract] updates.publicKey (${a}) 与 internal/updater/trust.go DefaultPublicKey (${b}) 不一致`,
      );
    }
    const decoded = Buffer.from(a, "base64");
    if (decoded.length !== 32) {
      diagnostics.push(
        `web/mygo.config.ts:1: [update-contract] Ed25519 公钥解码长度应为 32 字节，当前为 ${decoded.length} 字节`,
      );
    }
  }

  for (const forbidden of [
    "mygo-update.key",
    "web/mygo-update.key",
    "tools/update/mygo-update.key",
  ]) {
    if (existsSync(join(root, forbidden))) {
      diagnostics.push(
        `${forbidden}:1: [update-contract] 禁止将 Ed25519 更新私钥提交或存放在仓库目录中`,
      );
    }
  }

  if (!configVerMatch) {
    diagnostics.push("web/mygo.config.ts:1: [update-contract] 无法解析 version 字段");
  } else {
    const ver = configVerMatch[1].trim();
    const escaped = ver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const headingRe = new RegExp(`^##\\s+(?:\\[)?${escaped}(?:\\])?(?:\\s|$)`, "m");
    if (!headingRe.test(changelogSrc)) {
      diagnostics.push(
        `CHANGELOG.md:1: [update-contract] 缺少 ## ${ver} 变更日志段落（mygo build 生成更新说明依赖该段落）`,
      );
    }
  }

  try {
    const hash = computeContractHash(mygoTsPath);
    if (!/^[0-9a-f]{16}$/.test(hash)) {
      diagnostics.push(`web/src/mygo.ts:1: [update-contract] 非法 RPC 契约哈希: ${hash}`);
    }
  } catch (error) {
    diagnostics.push(`web/src/mygo.ts:1: [update-contract] 无法计算 RPC 契约哈希: ${error.message}`);
  }

  return diagnostics;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const diagnostics = await check({ root: fileURLToPath(new URL("../../../", import.meta.url)) });
  for (const diagnostic of diagnostics) console.error(diagnostic);
  console.log(`[${diagnostics.length ? "FAIL" : "OK"}] update-contract`);
  process.exitCode = diagnostics.length ? 1 : 0;
}
