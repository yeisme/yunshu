#!/usr/bin/env node
/**
 * Generates and signs cli-manifest.json (for yunshu, yunshu-mcp, yunshud)
 * or update-android.json (for signed Android APK) using Ed25519 keys compatible
 * with yunshu/internal/updater.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePrivateKey, sha256Buffer, sha256File, signDigest } from "./ed25519.mjs";

export function canonicalCLIManifestDigest(manifest) {
  const keys = Object.keys(manifest.targets || {}).sort();
  const lines = [
    `schema=${manifest.schema}`,
    `channel=${String(manifest.channel || "").trim()}`,
    `version=${String(manifest.version || "").trim()}`,
  ];
  for (const k of keys) {
    const t = manifest.targets[k];
    lines.push(`${k}=${String(t.sha256 || "").trim().toLowerCase()}:${t.size ?? 0}`);
  }
  return sha256Buffer(Buffer.from(lines.join("\n"), "utf8"));
}

export function canonicalAndroidManifestDigest(manifest) {
  const canonical = [
    `schema=${manifest.schema}`,
    `channel=${String(manifest.channel || "").trim()}`,
    `version=${String(manifest.version || "").trim()}`,
    `version_code=${manifest.version_code ?? 0}`,
    `cert_sha256=${String(manifest.cert_sha256 || "").trim().toLowerCase()}`,
    `apk_sha256=${String(manifest.apk?.sha256 || "").trim().toLowerCase()}`,
    `apk_size=${manifest.apk?.size ?? 0}`,
  ].join("\n");
  return sha256Buffer(Buffer.from(canonical, "utf8"));
}

const CLI_FILE_RE = /^(yunshu|yunshu-mcp|yunshud)-(darwin|linux|windows)-(arm64|amd64)(\.exe)?$/;

export function signCLIManifest({
  artifactsDir,
  outFile,
  version,
  channel = "stable",
  urlBase,
  notes = "",
  keyFile = "",
  privateKeyObj,
}) {
  if (!version) throw new Error("--version is required");
  if (!artifactsDir) throw new Error("--artifacts-dir is required");
  const key = privateKeyObj || resolvePrivateKey({ keyFile });
  const cleanVer = version.replace(/^v/, "");
  const cleanURLBase = (
    urlBase || `https://github.com/yeisme/yunshu/releases/download/v${cleanVer}`
  ).replace(/\/+$/, "");

  const targets = {};
  for (const entry of fs.readdirSync(artifactsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!CLI_FILE_RE.test(entry.name)) continue;
    const fullPath = path.join(artifactsDir, entry.name);
    const stat = fs.statSync(fullPath);
    const digest = sha256File(fullPath);
    targets[entry.name] = {
      url: `${cleanURLBase}/${entry.name}`,
      size: stat.size,
      sha256: digest.toString("hex"),
      signature: signDigest(key.privateKey, digest),
    };
  }
  if (Object.keys(targets).length === 0) {
    throw new Error(`No matching CLI/MCP/yunshud binaries found in ${artifactsDir}`);
  }

  const manifest = {
    schema: 1,
    channel,
    version: cleanVer,
    published_at: new Date().toISOString(),
    notes,
    targets,
    manifest_signature: "",
  };
  manifest.manifest_signature = signDigest(key.privateKey, canonicalCLIManifestDigest(manifest));

  const targetOut = outFile || path.join(artifactsDir, "cli-manifest.json");
  fs.writeFileSync(targetOut, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { outFile: targetOut, manifest };
}

export function signAndroidManifest({
  apkPath,
  outFile,
  version,
  versionCode = 1,
  minSdk = 26,
  certSha256 = "",
  channel = "stable",
  urlBase,
  notes = "",
  keyFile = "",
  privateKeyObj,
}) {
  if (!version) throw new Error("--version is required");
  if (!apkPath || !fs.existsSync(apkPath)) throw new Error(`APK not found: ${apkPath}`);
  const key = privateKeyObj || resolvePrivateKey({ keyFile });
  const cleanVer = version.replace(/^v/, "");
  const apkName = path.basename(apkPath);
  const cleanURLBase = (
    urlBase || `https://github.com/yeisme/yunshu/releases/download/v${cleanVer}`
  ).replace(/\/+$/, "");

  const stat = fs.statSync(apkPath);
  const digest = sha256File(apkPath);
  const manifest = {
    schema: 1,
    channel,
    version: cleanVer,
    version_code: Number(versionCode),
    min_sdk: Number(minSdk),
    cert_sha256: certSha256.trim().toLowerCase(),
    published_at: new Date().toISOString(),
    notes,
    apk: {
      url: `${cleanURLBase}/${apkName}`,
      size: stat.size,
      sha256: digest.toString("hex"),
      signature: signDigest(key.privateKey, digest),
    },
    manifest_signature: "",
  };
  manifest.manifest_signature = signDigest(key.privateKey, canonicalAndroidManifestDigest(manifest));

  const targetOut = outFile || path.join(path.dirname(apkPath), "update-android.json");
  fs.writeFileSync(targetOut, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { outFile: targetOut, manifest };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[key] = val;
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const mode = args["mode"] || "cli";
  if (mode === "android") {
    const res = signAndroidManifest({
      apkPath: path.resolve(args["apk"]),
      outFile: args["out"] ? path.resolve(args["out"]) : undefined,
      version: args["version"],
      versionCode: args["version-code"] || 1,
      minSdk: args["min-sdk"] || 26,
      certSha256: args["cert-sha256"] || "",
      channel: args["channel"] || "stable",
      urlBase: args["url-base"],
      notes: args["notes"] || "",
      keyFile: args["key-file"] || "",
    });
    console.log(JSON.stringify({ out: res.outFile, version: res.manifest.version }, null, 2));
  } else {
    const res = signCLIManifest({
      artifactsDir: path.resolve(args["artifacts-dir"]),
      outFile: args["out"] ? path.resolve(args["out"]) : undefined,
      version: args["version"],
      channel: args["channel"] || "stable",
      urlBase: args["url-base"],
      notes: args["notes"] || "",
      keyFile: args["key-file"] || "",
    });
    console.log(
      JSON.stringify(
        {
          out: res.outFile,
          version: res.manifest.version,
          targets: Object.keys(res.manifest.targets),
        },
        null,
        2
      )
    );
  }
}
