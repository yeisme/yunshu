import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { computeContractHash, normalizeMygoContract } from "./contract-hash.mjs";
import {
  generateTestGoKeypair,
  loadPrivateKeyFromBase64,
  loadPublicKeyFromBase64,
  sha256File,
  verifyDigest,
} from "./ed25519.mjs";
import { canonicalWebManifestDigest, packWebBundle } from "./pack-web-bundle.mjs";
import {
  canonicalAndroidManifestDigest,
  canonicalCLIManifestDigest,
  signAndroidManifest,
  signCLIManifest,
} from "./sign-manifest.mjs";

test("contract-hash ignores comments and formatting but detects signature edits", () => {
  const a = `
    // comment
    export interface Foo { id: string; }
    export const Bar = { get: bind<[], Foo>("Bar.Get", () => []) } as const;
  `;
  const b = `
    /* different comment */
    export interface Foo { id: string; }

    export const Bar = { get: bind<[], Foo>("Bar.Get", () => []) } as const;
  `;
  const c = `
    export interface Foo { id: string; extra?: number; }
    export const Bar = { get: bind<[], Foo>("Bar.Get", () => []) } as const;
  `;
  assert.equal(normalizeMygoContract(a), normalizeMygoContract(b));
  assert.notEqual(normalizeMygoContract(a), normalizeMygoContract(c));
  const realHash = computeContractHash();
  assert.match(realHash, /^[0-9a-f]{16}$/);
});

test("packWebBundle produces verifiable archive and manifest signatures", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yunshu-web-pack-"));
  try {
    const distDir = path.join(tmp, "dist");
    const outDir = path.join(tmp, "out");
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body>v2</body></html>");
    fs.writeFileSync(path.join(distDir, "app.js"), "console.log('ota');");

    const kp = generateTestGoKeypair();
    const priv = loadPrivateKeyFromBase64(kp.privateKeyBase64);
    const pub = loadPublicKeyFromBase64(kp.publicKeyBase64);

    const { archivePath, manifest } = packWebBundle({
      distDir,
      outDir,
      webVersion: "1.0.0+web.2",
      engineVersion: "1.0.0",
      minEngineVersion: "1.0.0",
      channel: "stable",
      privateKeyObj: priv,
    });

    assert.equal(manifest.web_version, "1.0.0+web.2");
    assert.equal(verifyDigest(pub, sha256File(archivePath), manifest.bundle.signature), true);
    assert.equal(verifyDigest(pub, canonicalWebManifestDigest(manifest), manifest.manifest_signature), true);

    // Tampered manifest fails signature verification
    const tampered = { ...manifest, min_engine_version: "0.1.0" };
    assert.equal(verifyDigest(pub, canonicalWebManifestDigest(tampered), tampered.manifest_signature), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("signCLIManifest and signAndroidManifest verify cleanly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yunshu-cli-sign-"));
  try {
    fs.writeFileSync(path.join(tmp, "yunshu-darwin-arm64"), "fake-cli-bin");
    fs.writeFileSync(path.join(tmp, "yunshu-mcp-darwin-arm64"), "fake-mcp-bin");
    fs.writeFileSync(path.join(tmp, "yunshud-linux-amd64"), "fake-hub-bin");
    const apkPath = path.join(tmp, "yunshu-android.apk");
    fs.writeFileSync(apkPath, "fake-apk-bytes");

    const kp = generateTestGoKeypair();
    const priv = loadPrivateKeyFromBase64(kp.privateKeyBase64);
    const pub = loadPublicKeyFromBase64(kp.publicKeyBase64);

    const cliRes = signCLIManifest({
      artifactsDir: tmp,
      version: "1.1.0",
      privateKeyObj: priv,
    });
    assert.deepEqual(Object.keys(cliRes.manifest.targets).sort(), [
      "yunshu-darwin-arm64",
      "yunshu-mcp-darwin-arm64",
      "yunshud-linux-amd64",
    ]);
    assert.equal(
      verifyDigest(pub, canonicalCLIManifestDigest(cliRes.manifest), cliRes.manifest.manifest_signature),
      true
    );

    const androidRes = signAndroidManifest({
      apkPath,
      version: "1.1.0",
      versionCode: 110,
      certSha256: "aabbcc",
      privateKeyObj: priv,
    });
    assert.equal(
      verifyDigest(pub, canonicalAndroidManifestDigest(androidRes.manifest), androidRes.manifest.manifest_signature),
      true
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Node-signed Web/CLI/Android manifests verify natively in Go internal/updater", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yunshu-cross-lang-"));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  try {
    const distDir = path.join(tmp, "dist");
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body>cross-lang-ok</body></html>");
    fs.writeFileSync(path.join(tmp, "yunshu-darwin-arm64"), "cli-bin");
    fs.writeFileSync(path.join(tmp, "yunshu-android.apk"), "apk-bin");

    const kp = generateTestGoKeypair();
    const priv = loadPrivateKeyFromBase64(kp.privateKeyBase64);

    packWebBundle({
      distDir,
      outDir: tmp,
      webVersion: "1.0.0+web.5",
      engineVersion: "1.0.0",
      minEngineVersion: "1.0.0",
      channel: "stable",
      privateKeyObj: priv,
    });
    signCLIManifest({
      artifactsDir: tmp,
      outFile: path.join(tmp, "cli-manifest.json"),
      version: "1.1.0",
      privateKeyObj: priv,
    });
    signAndroidManifest({
      apkPath: path.join(tmp, "yunshu-android.apk"),
      outFile: path.join(tmp, "update-android.json"),
      version: "1.1.0",
      versionCode: 110,
      certSha256: "deadbeef",
      privateKeyObj: priv,
    });

    execFileSync("go", ["-C", path.join(repoRoot, "internal"), "test", "-run", "TestVerifyCrossLanguageManifestFixtures", "./updater"], {
      env: {
        ...process.env,
        CGO_ENABLED: "0",
        YUNSHU_TEST_FIXTURE_DIR: tmp,
        YUNSHU_TEST_PUBKEY: kp.publicKeyBase64,
      },
      stdio: "inherit",
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
