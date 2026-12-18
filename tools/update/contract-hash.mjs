#!/usr/bin/env node
/**
 * Computes the deterministic 16-char SHA-256 RPC contract hash from web/src/mygo.ts.
 * Any change to exported Go<->TS binding types or method signatures changes this hash,
 * whereas pure React/CSS/UI edits leave it unchanged so Web UI OTA can apply safely.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MYGO_TS = path.resolve(__dirname, "../../web/src/mygo.ts");

export function normalizeMygoContract(source) {
  // Strip block comments and line comments, then collapse whitespace deterministically.
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "");
  return withoutComments
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

export function computeContractHash(filePath = DEFAULT_MYGO_TS) {
  const source = fs.readFileSync(filePath, "utf8");
  const normalized = normalizeMygoContract(source);
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 16);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_MYGO_TS;
  process.stdout.write(computeContractHash(target) + "\n");
}
