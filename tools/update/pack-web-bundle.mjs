#!/usr/bin/env node
/**
 * Packs a built web/dist directory into a deterministic tar.gz OTA web bundle,
 * signs both the archive SHA-256 digest and the canonical web-manifest.json payload
 * with Ed25519 (compatible with yunshu/internal/updater).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeContractHash, DEFAULT_MYGO_TS } from "./contract-hash.mjs";
import { resolvePrivateKey, sha256Buffer, sha256File, signDigest } from "./ed25519.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

export function canonicalWebManifestDigest(manifest) {
  const sortedHashes = [...(manifest.supported_contract_hashes || [])].sort();
  const canonical = [
    `schema=${manifest.schema}`,
    `channel=${String(manifest.channel || "").trim()}`,
    `web_version=${String(manifest.web_version || "").trim()}`,
    `engine_version=${String(manifest.engine_version || "").trim()}`,
    `min_engine_version=${String(manifest.min_engine_version || "").trim()}`,
    `supported_contract_hashes=${sortedHashes.join(",")}`,
    `bundle_sha256=${String(manifest.bundle?.sha256 || "").trim().toLowerCase()}`,
    `bundle_size=${manifest.bundle?.size ?? 0}`,
  ].join("\n");
  return sha256Buffer(Buffer.from(canonical, "utf8"));
}

export function packWebBundle({
  distDir = path.join(REPO_ROOT, "web/dist"),
  outDir = path.join(REPO_ROOT, "dist-web-ota"),
  webVersion,
  engineVersion,
  minEngineVersion,
  channel = "stable",
  supportedContracts,
  urlBase,
  notes = "",
  mygoTsPath = DEFAULT_MYGO_TS,
  keyFile = "",
  privateKeyObj,
}) {
  if (!webVersion) {
    throw new Error("--version (e.g. 1.0.0+web.1) is required");
  }
  if (!fs.existsSync(path.join(distDir, "index.html"))) {
    throw new Error(`Missing index.html in dist directory: ${distDir}`);
  }
  const key = privateKeyObj || resolvePrivateKey({ keyFile });
  const contractHash = computeContractHash(mygoTsPath);
  const contractList =
    supportedContracts && supportedContracts.length > 0
      ? [...new Set(supportedContracts.map((s) => s.trim()).filter(Boolean))]
      : [contractHash];

  fs.mkdirSync(outDir, { recursive: true });
  const safeVer = webVersion.replace(/[^a-zA-Z0-9._+-]/g, "_");
  const archiveName = `yunshu-web-${safeVer}.tar.gz`;
  const archivePath = path.join(outDir, archiveName);

  // Use BSD/GNU tar without macOS AppleDouble xattrs (COPYFILE_DISABLE=1)
  execFileSync(
    "tar",
    [
      "--exclude=.DS_Store",
      "--exclude=._*",
      "--exclude=*.map",
      "-czf",
      archivePath,
      "-C",
      distDir,
      ".",
    ],
    {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      stdio: "inherit",
    }
  );

  const stat = fs.statSync(archivePath);
  const digestBuf = sha256File(archivePath);
  const sha256Hex = digestBuf.toString("hex");
  const archiveSig = signDigest(key.privateKey, digestBuf);

  const resolvedEngine = engineVersion || webVersion.split("+")[0].replace(/^v/, "");
  const resolvedMinEngine = minEngineVersion || resolvedEngine;
  const cleanURLBase = (
    urlBase || `https://github.com/yeisme/yunshu/releases/download/web-v${webVersion.replace(/^v/, "")}`
  ).replace(/\/+$/, "");

  const manifest = {
    schema: 1,
    channel,
    web_version: webVersion.replace(/^v/, ""),
    engine_version: resolvedEngine,
    min_engine_version: resolvedMinEngine,
    supported_contract_hashes: contractList,
    published_at: new Date().toISOString(),
    notes,
    bundle: {
      url: `${cleanURLBase}/${archiveName}`,
      size: stat.size,
      sha256: sha256Hex,
      signature: archiveSig,
    },
    manifest_signature: "",
  };
  manifest.manifest_signature = signDigest(key.privateKey, canonicalWebManifestDigest(manifest));

  const manifestPath = path.join(outDir, "web-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { archivePath, manifestPath, manifest };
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
  const result = packWebBundle({
    distDir: args["dist"] ? path.resolve(args["dist"]) : undefined,
    outDir: args["out-dir"] ? path.resolve(args["out-dir"]) : undefined,
    webVersion: args["version"],
    engineVersion: args["engine-version"],
    minEngineVersion: args["min-engine-version"],
    channel: args["channel"] || "stable",
    supportedContracts: args["supported-contracts"]
      ? args["supported-contracts"].split(",")
      : undefined,
    urlBase: args["url-base"],
    notes: args["notes"] || "",
    keyFile: args["key-file"] || "",
  });
  console.log(
    JSON.stringify(
      {
        archive: result.archivePath,
        manifest: result.manifestPath,
        web_version: result.manifest.web_version,
        size: result.manifest.bundle.size,
        contracts: result.manifest.supported_contract_hashes,
      },
      null,
      2
    )
  );
}
