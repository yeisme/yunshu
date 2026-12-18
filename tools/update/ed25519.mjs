/**
 * Zero-dependency Ed25519 key interop between Node.js crypto and Go mygo keygen format.
 *
 * Go ed25519 format (used by `mygo keygen` and `yunshu/internal/updater`):
 * - Private key: base64 of 64 bytes = [32-byte seed || 32-byte public key]
 * - Public key:  base64 of 32 bytes
 * - Signature:   base64 of 64-byte Ed25519 signature over raw 32-byte SHA-256 digest
 */
import crypto from "node:crypto";
import fs from "node:fs";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function loadPrivateKeyFromBase64(rawBase64) {
  const buf = Buffer.from(rawBase64.trim(), "base64");
  if (buf.length !== 64) {
    throw new Error(`Expected 64-byte Go Ed25519 private key, got ${buf.length} bytes`);
  }
  const seed = buf.subarray(0, 32);
  const pubRaw = buf.subarray(32, 64);
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const pubKey = crypto.createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, pubRaw]),
    format: "der",
    type: "spki",
  });
  return {
    privateKey: privKey,
    publicKey: pubKey,
    publicKeyBase64: pubRaw.toString("base64"),
  };
}

export function loadPublicKeyFromBase64(rawBase64) {
  const buf = Buffer.from(rawBase64.trim(), "base64");
  if (buf.length !== 32) {
    throw new Error(`Expected 32-byte Ed25519 public key, got ${buf.length} bytes`);
  }
  return crypto.createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, buf]),
    format: "der",
    type: "spki",
  });
}

export function resolvePrivateKey({ keyEnv = "MYGO_UPDATER_PRIVATE_KEY", keyFile = "" } = {}) {
  if (keyFile) {
    return loadPrivateKeyFromBase64(fs.readFileSync(keyFile, "utf8"));
  }
  const envVal = process.env[keyEnv];
  if (!envVal || !envVal.trim()) {
    throw new Error(`Missing Ed25519 private key (set ${keyEnv} or pass --key-file)`);
  }
  return loadPrivateKeyFromBase64(envVal);
}

export function sha256Buffer(data) {
  return crypto.createHash("sha256").update(data).digest();
}

export function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest();
}

export function signDigest(privateKey, digestBuf) {
  return crypto.sign(null, digestBuf, privateKey).toString("base64");
}

export function verifyDigest(publicKey, digestBuf, sigBase64) {
  const sig = Buffer.from(sigBase64.trim(), "base64");
  if (sig.length !== 64) return false;
  return crypto.verify(null, digestBuf, publicKey, sig);
}

export function generateTestGoKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const seed = pkcs8.subarray(pkcs8.length - 32);
  const pubRaw = spki.subarray(spki.length - 32);
  return {
    privateKeyBase64: Buffer.concat([seed, pubRaw]).toString("base64"),
    publicKeyBase64: pubRaw.toString("base64"),
  };
}
