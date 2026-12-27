import { describe, expect, test } from "bun:test";
import { argon2idDerive, argon2idKey, blake2b, zeroBytes } from "./argon2id";
import {
  deriveArgon2idInWorker,
  handleArgon2idWorkerRequest,
  type Argon2idWorkerLike,
  type Argon2idWorkerRequest,
} from "./argon2id.worker";
import {
  CSRF_HEADER_NAME,
  DEFAULT_KDF_PARAMS,
  POLL_SECRET_HEADER_NAME,
  RemoteAuthError,
  beginPasskeyLogin,
  beginPasskeyRegister,
  beginPasskeyStepUp,
  bytesToHex,
  computePairV3Hmac,
  createGuestPass,
  createIngressToken,
  createPasskeyCredential,
  createRoutine,
  decideApproval,
  decideDeviceLogin,
  decodeBase64Url,
  decodeCreationOptions,
  decodeRequestOptions,
  deletePasskey,
  deleteRoutine,
  deriveSeparateE2eeKek,
  deriveVaultAuthProof,
  deriveVaultSubkeys,
  detectCurrentDevice,
  encodeBase64Url,
  fetchAuthChallenge,
  fetchHubHealthz,
  finishPasskeyLogin,
  finishPasskeyRegister,
  finishPasskeyStepUp,
  formatNetworkZoneLabel,
  formatUserCode,
  getApproval,
  getPasskeyAssertion,
  getSecurityStatus,
  hexToBytes,
  isPasskeySupported,
  isRemoteAuthError,
  listAgentNodes,
  listApprovals,
  listGuestPasses,
  listIngressTokens,
  listPasskeys,
  listPendingDeviceLogins,
  listRoutineRuns,
  listRoutines,
  listSecurityEvents,
  listSecurityPolicies,
  listSessions,
  loginWithPasswordZeroPlaintext,
  logoutRemoteSession,
  mapRemoteAuthError,
  pairWithProof,
  pauseRoutine,
  pollDeviceLogin,
  resumeRoutine,
  revokeGuestPass,
  revokeIngressToken,
  revokeOtherSessions,
  revokeSession,
  startDeviceLogin,
  triggerEmergencyFreeze,
  triggerRoutineRun,
  updateRoutine,
  updateSecurityPolicy,
  waitForDeviceLoginApproval,
  type KDFParams,
  type PairResponse,
  type PairWithProofRequest,
} from "./remote-auth";

const utf8 = new TextEncoder();

function captureThrow(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("Expected function to throw, but it succeeded");
}

async function captureReject(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject, but it resolved");
}

// Golden vectors generated directly from Go `yunshu/internal/kdf.Argon2idKey` +
// `yunshu/internal/synchub.DeriveFromPassword` + `DeriveSeparateKEK` + `crypto/hmac`.
const GO_GOLDEN_VECTORS = [
  {
    name: "fast_single_lane",
    password: "hunter2-strong-pass",
    saltB64Url: "MDEyMzQ1Njc4OWFiY2RlZg",
    params: { memory_kib: 64, iterations: 1, parallelism: 1, key_len: 32 } as KDFParams,
    hubId: "hub_test_golden_01",
    nonce: "nonce-abc-123-xyz-789",
    masterHex: "242df87da9102bfd6c242b2cd0029ae5b68eb11817df47e806b7a9bcf163d0e4",
    authKeyHex: "690093b6d69330bad18ede5e6e94b3f7a0962ba8605bc538420d16dbe4915d8a",
    kekHex: "656c90c43331063f67c92169b696a8827b16fb275f279a68ac49294fdbd93907",
    proofHex: "f877e97b1ad6ab2de64d70b4f087f2cac5592d28bce790194b5c595bdf23431f",
    proofB64Url: "-HfpexrWqy3mTXC08IfyysVZLSi855AZS1xZW98jQx8",
    sepPass: "separate-e2ee-secret",
    sepSaltB64Url: "ZmVkY2JhOTg3NjU0MzIxMA",
    sepKekHex: "e02e6ba2ac083d1fe7014ad9f75264c9970f656113b9ddece52ddd77bd23f53b",
  },
  {
    name: "unicode_multi_lane",
    password: "云枢-账本口令@2026!αβ",
    saltB64Url: "EBESExQVFhcYGRobHB0eHw",
    params: { memory_kib: 256, iterations: 3, parallelism: 4, key_len: 32 } as KDFParams,
    hubId: "hub_cn_utf8_02",
    nonce: "n_unicode_999",
    masterHex: "4ed868205a239dfd74732d0e8adf575ddfd1e1198a9adbbe42ca88ee4f241cf9",
    authKeyHex: "9b7c65fc53272cdb38ae67f32d76803ba4fc5ad2fe2518459c8c4b03704b4dea",
    kekHex: "991b64049075da3405ca65436df0edd1d3957864d012c98141f6f701cc4279ab",
    proofHex: "28b5ffbc9860a48c3239463aea34a57fa44059e322bff063acfd10f3ccd1f7ca",
    proofB64Url: "KLX_vJhgpIwyOUY66jSlf6RAWeMiv_BjrP0Q88zR98o",
    sepPass: "独立加密口令-E2EE",
    sepSaltB64Url: "ZTJlZS1zYWx0LXV0ZjghIQ",
    sepKekHex: "a36c512b30ff481bd5873e034d7fc7f59dca645c2135944ebdee0b1e002c322a",
  },
  {
    name: "odd_parallelism_p3",
    password: "correct-horse-battery-staple",
    saltB64Url: "eXVuc2h1LXNhbHQtMjQtYnl0ZXMteHl6",
    params: { memory_kib: 96, iterations: 2, parallelism: 3, key_len: 32 } as KDFParams,
    hubId: "hub_p3_03",
    nonce: "nonce-p3-xyz",
    masterHex: "3d0ecc598ac550781920d7f70708dcc067215bd81370a7a8ed2145bb9e1a37a3",
    authKeyHex: "209d1731740154e35e997a873bff798973b671d784a4cc1000b371f41e489172",
    kekHex: "a1003aea4384a3e370b0999503a40a26116b89d87af7a1d91dc07697e6b08ced",
    proofHex: "85dd0b5cb01dd452352b327b9cb54158ee4633b1d01da9d3000eb91244178b28",
    proofB64Url: "hd0LXLAd1FI1KzJ7nLVBWO5GM7HQHanTAA65EkQXiyg",
  },
] as const;

const GO_PROD_64M_VECTOR = {
  password: "yunshu-prod-vector-64m",
  saltB64Url: "cHJvZC1zYWx0LTE2Ynl0ZQ",
  params: DEFAULT_KDF_PARAMS,
  hubId: "hub_prod_64m",
  nonce: "prod-nonce-0001",
  masterHex: "1eeaca373b14a394f1682c8ebee3e4691863b0540a49090c2829497376bc8b08",
  authKeyHex: "9999ea5c501b3aa051df17a5cec77a09d1591cad1df7a25c9353b0511c1507df",
  kekHex: "bfbb8493124be9fe08d44c28add0bf8702e196b896b31137d949c61131a67b5d",
  proofHex: "8078d2197ffb134eb8c15c1609373f7000ac8788f6dda09ce58fa2a4d04c9d6f",
  proofB64Url: "gHjSGX_7E064wVwWCTc_cACsh4j23aCc5Y-ipNBMnW8",
} as const;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("Pure-TS RFC 7693 BLAKE2b & RFC 9106 Argon2id", () => {
  test("matches RFC 7693 BLAKE2b-512 official test vectors", () => {
    expect(bytesToHex(blake2b(new Uint8Array(0), 64))).toBe(
      "786a02f742015903c6c6fd852552d272912f4740e15847618a86e217f71f5419d25e1031afee585313896444934eb04b903a685b1448b755d56f701afe9be2ce",
    );
    expect(bytesToHex(blake2b(utf8.encode("abc"), 64))).toBe(
      "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
    );
  });

  test("matches RFC 9106 Section 5.3 Argon2id official KAT vector (with secret & AAD)", () => {
    const katPass = new Uint8Array(32).fill(0x01);
    const katSalt = new Uint8Array(16).fill(0x02);
    const katSecret = new Uint8Array(8).fill(0x03);
    const katAAD = new Uint8Array(12).fill(0x04);
    const got = argon2idDerive(katPass, katSalt, {
      timeCost: 3,
      memoryKiB: 32,
      parallelism: 4,
      keyLen: 32,
      secret: katSecret,
      aad: katAAD,
    });
    expect(bytesToHex(got)).toBe("0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659");
  });

  test("matches all golang.org/x/crypto/argon2 KAT vectors (mirroring internal/kdf/argon2id_test.go)", () => {
    const vectors = [
      { time: 2, memory: 64, threads: 2, wantHex: "350ac37222f436ccb5c0972f1ebd3bf6b958bf2071841362" },
      { time: 3, memory: 256, threads: 2, wantHex: "4668d30ac4187e6878eedeacf0fd83c5a0a30db2cc16ef0b" },
      { time: 4, memory: 4096, threads: 4, wantHex: "145db9733a9f4ee43edf33c509be96b934d505a4efb33c5a" },
      { time: 4, memory: 1024, threads: 8, wantHex: "8dafa8e004f8ea96bf7c0f93eecf67a6047476143d15577f" },
      { time: 2, memory: 64, threads: 3, wantHex: "4a15b31aec7c2590b87d1f520be7d96f56658172deaa3079" },
      { time: 3, memory: 1024, threads: 6, wantHex: "1640b932f4b60e272f5d2207b9a9c626ffa1bd88d2349016" },
    ];
    const pass = utf8.encode("password");
    const salt = utf8.encode("somesalt");
    for (const v of vectors) {
      const got = argon2idKey(pass, salt, v.time, v.memory, v.threads, v.wantHex.length / 2);
      expect(bytesToHex(got)).toBe(v.wantHex);
    }
  });

  test("zeroBytes clears buffers in place and rejects invalid Argon2id arguments", () => {
    const buf = new Uint8Array([1, 2, 3, 4, 255]);
    zeroBytes(buf);
    expect(Array.from(buf)).toEqual([0, 0, 0, 0, 0]);
    expect(captureThrow(() => argon2idKey(new Uint8Array(1), new Uint8Array(8), 0, 64, 1, 32)) instanceof RangeError).toBe(true);
    expect(captureThrow(() => argon2idKey(new Uint8Array(1), new Uint8Array(8), 1, 64, 0, 32)) instanceof RangeError).toBe(true);
    expect(captureThrow(() => argon2idKey(new Uint8Array(1), new Uint8Array(8), 1, 64, 1, 0)) instanceof RangeError).toBe(true);
  });
});

describe("Cross-language Go Golden Vectors (Argon2id + HKDF-SHA256 + HMAC-SHA256)", () => {
  for (const v of GO_GOLDEN_VECTORS) {
    test(`matches Go internal/kdf + internal/synchub byte-for-byte: ${v.name}`, async () => {
      const salt = decodeBase64Url(v.saltB64Url);
      const master = argon2idKey(
        utf8.encode(v.password),
        salt,
        v.params.iterations,
        v.params.memory_kib,
        v.params.parallelism,
        v.params.key_len,
      );
      expect(bytesToHex(master)).toBe(v.masterHex);

      const { authKey, kek } = await deriveVaultSubkeys(v.password, v.saltB64Url, v.params);
      expect(bytesToHex(authKey)).toBe(v.authKeyHex);
      expect(bytesToHex(kek)).toBe(v.kekHex);
      expect(bytesToHex(authKey) !== bytesToHex(kek)).toBe(true);

      const proof = await deriveVaultAuthProof(v.password, v.saltB64Url, v.params, v.hubId, v.nonce);
      expect(proof.authProof).toBe(encodeBase64Url(hexToBytes(v.authKeyHex)));
      expect(proof.authProofHmacHex).toBe(v.proofHex);
      expect(proof.authProofHmac).toBe(v.proofB64Url);
      expect(bytesToHex(proof.authProofHmacBytes)).toBe(v.proofHex);

      const directHmac = await computePairV3Hmac(authKey, v.hubId, v.nonce);
      expect(bytesToHex(directHmac)).toBe(v.proofHex);

      if ("sepPass" in v && v.sepPass) {
        const sepKek = await deriveSeparateE2eeKek(v.sepPass, v.sepSaltB64Url, v.params);
        expect(bytesToHex(sepKek)).toBe(v.sepKekHex);
        expect(bytesToHex(sepKek) !== v.kekHex).toBe(true);
        zeroBytes(sepKek);
      }
      zeroBytes(authKey);
      zeroBytes(kek);
    });
  }

  test(
    "matches Go production 64 MiB DefaultKDFParams (m=65536, t=3, p=4) byte-for-byte",
    async () => {
      const v = GO_PROD_64M_VECTOR;
      const proof = await deriveVaultAuthProof(v.password, v.saltB64Url, v.params, v.hubId, v.nonce);
      expect(proof.authProof).toBe(encodeBase64Url(hexToBytes(v.authKeyHex)));
      expect(proof.authProofHmacHex).toBe(v.proofHex);
      expect(proof.authProofHmac).toBe(v.proofB64Url);
    },
    30_000,
  );

  test("challenge-response negative tests: wrong password, nonce, hubId, salt, or invalid KDF params", async () => {
    const base = GO_GOLDEN_VECTORS[0];
    const valid = await deriveVaultAuthProof(
      base.password,
      base.saltB64Url,
      base.params,
      base.hubId,
      base.nonce,
    );
    const wrongPass = await deriveVaultAuthProof(
      "hunter2-wrong-pass",
      base.saltB64Url,
      base.params,
      base.hubId,
      base.nonce,
    );
    const wrongNonce = await deriveVaultAuthProof(
      base.password,
      base.saltB64Url,
      base.params,
      base.hubId,
      "nonce-different-999",
    );
    const wrongHub = await deriveVaultAuthProof(
      base.password,
      base.saltB64Url,
      base.params,
      "hub_other_99",
      base.nonce,
    );
    const wrongSalt = await deriveVaultAuthProof(
      base.password,
      encodeBase64Url(utf8.encode("fedcba9876543210")),
      base.params,
      base.hubId,
      base.nonce,
    );

    expect(wrongPass.authProofHmac !== valid.authProofHmac).toBe(true);
    expect(wrongNonce.authProofHmac !== valid.authProofHmac).toBe(true);
    expect(wrongHub.authProofHmac !== valid.authProofHmac).toBe(true);
    expect(wrongSalt.authProofHmac !== valid.authProofHmac).toBe(true);

    const emptyPassErr = await captureReject(
      deriveVaultAuthProof("", base.saltB64Url, base.params, base.hubId, base.nonce),
    );
    expect(isRemoteAuthError(emptyPassErr) && emptyPassErr.code === "YUNSHU_INVALID_ARGUMENT").toBe(true);

    const badParamsErr = await captureReject(
      deriveVaultAuthProof(
        base.password,
        base.saltB64Url,
        { memory_kib: 64, iterations: 1, parallelism: 1, key_len: 16 },
        base.hubId,
        base.nonce,
      ),
    );
    expect(isRemoteAuthError(badParamsErr) && badParamsErr.code === "YUNSHU_INVALID_ARGUMENT").toBe(true);
  });
});

describe("Argon2id Web Worker wrapper & graceful fallback", () => {
  const vec = GO_GOLDEN_VECTORS[0];
  const passBytes = utf8.encode(vec.password);
  const saltBytes = decodeBase64Url(vec.saltB64Url);

  test("executes via injected mock Worker, terminates worker, and preserves caller buffers", async () => {
    let terminated = false;
    let transferredCount = 0;
    const workerFactory = (): Argon2idWorkerLike => {
      const listeners = new Map<string, Set<(event: MessageEvent | ErrorEvent) => void>>();
      return {
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        postMessage(message, transfer) {
          transferredCount = transfer?.length ?? 0;
          const req = message as Argon2idWorkerRequest;
          const res = handleArgon2idWorkerRequest(req);
          // Verify worker handler zeroed its transferred copy of password & salt:
          expect(Array.from(req.password).every((b) => b === 0)).toBe(true);
          expect(Array.from(req.salt).every((b) => b === 0)).toBe(true);
          queueMicrotask(() => {
            for (const fn of listeners.get("message") ?? []) {
              fn({ data: res } as MessageEvent);
            }
          });
        },
        terminate() {
          terminated = true;
        },
      };
    };

    const origPass = new Uint8Array(passBytes);
    const key = await deriveArgon2idInWorker(
      origPass,
      saltBytes,
      {
        timeCost: vec.params.iterations,
        memoryKiB: vec.params.memory_kib,
        parallelism: vec.params.parallelism,
        keyLen: vec.params.key_len,
      },
      { workerFactory },
    );

    expect(bytesToHex(key)).toBe(vec.masterHex);
    expect(terminated).toBe(true);
    expect(transferredCount).toBe(2);
    // Caller's buffer was NOT mutated or zeroed by worker transfer:
    expect(Array.from(origPass)).toEqual(Array.from(passBytes));
  });

  test("falls back gracefully when Worker emits error or constructor throws", async () => {
    const failingWorkerFactory = (): Argon2idWorkerLike => {
      const listeners = new Map<string, Set<(event: MessageEvent | ErrorEvent) => void>>();
      return {
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        postMessage() {
          queueMicrotask(() => {
            for (const fn of listeners.get("error") ?? []) {
              fn({ message: "Worker script blocked by CSP" } as ErrorEvent);
            }
          });
        },
        terminate() {},
      };
    };

    const keyFromError = await deriveArgon2idInWorker(
      passBytes,
      saltBytes,
      {
        timeCost: vec.params.iterations,
        memoryKiB: vec.params.memory_kib,
        parallelism: vec.params.parallelism,
        keyLen: vec.params.key_len,
      },
      { workerFactory: failingWorkerFactory },
    );
    expect(bytesToHex(keyFromError)).toBe(vec.masterHex);

    const keyFromThrow = await deriveArgon2idInWorker(
      passBytes,
      saltBytes,
      {
        timeCost: vec.params.iterations,
        memoryKiB: vec.params.memory_kib,
        parallelism: vec.params.parallelism,
        keyLen: vec.params.key_len,
      },
      {
        workerFactory: () => {
          throw new Error("Worker unavailable");
        },
      },
    );
    expect(bytesToHex(keyFromThrow)).toBe(vec.masterHex);
  });

  test("honors AbortSignal before starting derivation", async () => {
    const ac = new AbortController();
    ac.abort();
    const err = await captureReject(
      deriveArgon2idInWorker(
        passBytes,
        saltBytes,
        { timeCost: 1, memoryKiB: 64, parallelism: 1, keyLen: 32 },
        { signal: ac.signal },
      ),
    );
    expect((err as Error).name).toBe("AbortError");
  });
});

describe("Base64url & WebAuthn Passkey ceremony helpers", () => {
  test("base64url round-trips arbitrary binary payloads including 0x00..0xff without padding", () => {
    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) allBytes[i] = i;

    for (const sample of [
      new Uint8Array(0),
      new Uint8Array([0xfb]),
      new Uint8Array([0xfb, 0xff]),
      new Uint8Array([0xfb, 0xff, 0xfe]),
      allBytes,
    ]) {
      const encoded = encodeBase64Url(sample);
      expect(encoded.includes("=")).toBe(false);
      expect(encoded.includes("+")).toBe(false);
      expect(encoded.includes("/")).toBe(false);
      const decoded = decodeBase64Url(encoded);
      expect(Array.from(decoded)).toEqual(Array.from(sample));
    }

    const badB64 = captureThrow(() => decodeBase64Url("not valid base64!!"));
    expect(badB64 instanceof RemoteAuthError).toBe(true);
    expect(bytesToHex(hexToBytes("00abCDff"))).toBe("00abcdff");
  });

  test("decodes WebAuthn creation/request options and runs create/get ceremonies cleanly", async () => {
    expect(isPasskeySupported()).toBe(false);

    const challengeBytes = new Uint8Array([1, 2, 3, 4, 251, 252, 253, 254]);
    const userIdBytes = utf8.encode("owner_hub_01");
    const credIdBytes = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee]);

    const creationOpts = decodeCreationOptions({
      rp: { id: "hub.yunshu.local", name: "云枢 Hub" },
      user: { id: encodeBase64Url(userIdBytes), name: "owner", displayName: "账本主人" },
      challenge: encodeBase64Url(challengeBytes),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      excludeCredentials: [{ type: "public-key", id: encodeBase64Url(credIdBytes), transports: ["internal"] }],
    });
    expect(Array.from(new Uint8Array(creationOpts.challenge as ArrayBuffer))).toEqual(Array.from(challengeBytes));
    expect(Array.from(new Uint8Array(creationOpts.user.id as ArrayBuffer))).toEqual(Array.from(userIdBytes));
    expect(Array.from(new Uint8Array(creationOpts.excludeCredentials![0]!.id as ArrayBuffer))).toEqual(
      Array.from(credIdBytes),
    );

    const requestOpts = decodeRequestOptions({
      challenge: encodeBase64Url(challengeBytes),
      rpId: "hub.yunshu.local",
      allowCredentials: [{ type: "public-key", id: encodeBase64Url(credIdBytes) }],
      userVerification: "required",
    });
    expect(Array.from(new Uint8Array(requestOpts.challenge as ArrayBuffer))).toEqual(Array.from(challengeBytes));
    expect(Array.from(new Uint8Array(requestOpts.allowCredentials![0]!.id as ArrayBuffer))).toEqual(
      Array.from(credIdBytes),
    );

    const clientData = utf8.encode('{"type":"webauthn.create","challenge":"AQIDBPv8_f4"}');
    const attestationObj = new Uint8Array([0xa1, 0x63, 0x66, 0x6d, 0x74]);
    const attested = await createPasskeyCredential(
      {
        rp: { id: "hub.yunshu.local", name: "云枢 Hub" },
        user: { id: encodeBase64Url(userIdBytes), name: "owner", displayName: "账本主人" },
        challenge: encodeBase64Url(challengeBytes),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      },
      {
        credentialsContainer: {
          create: async () =>
            ({
              id: encodeBase64Url(credIdBytes),
              rawId: credIdBytes.buffer,
              type: "public-key",
              authenticatorAttachment: "platform",
              response: {
                clientDataJSON: clientData.buffer,
                attestationObject: attestationObj.buffer,
                getTransports: () => ["internal", "hybrid"],
                getPublicKeyAlgorithm: () => -7,
              },
            }) as unknown as PublicKeyCredential,
        },
      },
    );
    expect(attested.rawId).toBe(encodeBase64Url(credIdBytes));
    expect(attested.response.clientDataJSON).toBe(encodeBase64Url(clientData));
    expect(attested.response.attestationObject).toBe(encodeBase64Url(attestationObj));
    expect(attested.response.transports).toEqual(["internal", "hybrid"]);
    expect(attested.response.publicKeyAlgorithm).toBe(-7);

    const authData = new Uint8Array(37).fill(0x42);
    const sig = new Uint8Array([0x30, 0x44, 0x02, 0x20]);
    const asserted = await getPasskeyAssertion(
      { challenge: encodeBase64Url(challengeBytes), rpId: "hub.yunshu.local" },
      {
        credentialsContainer: {
          get: async () =>
            ({
              id: encodeBase64Url(credIdBytes),
              rawId: credIdBytes.buffer,
              type: "public-key",
              response: {
                clientDataJSON: clientData.buffer,
                authenticatorData: authData.buffer,
                signature: sig.buffer,
                userHandle: userIdBytes.buffer,
              },
            }) as unknown as PublicKeyCredential,
        },
      },
    );
    expect(asserted.response.authenticatorData).toBe(encodeBase64Url(authData));
    expect(asserted.response.signature).toBe(encodeBase64Url(sig));
    expect(asserted.response.userHandle).toBe(encodeBase64Url(userIdBytes));

    // User cancellation maps to YUNSHU_PASSKEY_CANCELLED
    const cancelErr = await captureReject(
      getPasskeyAssertion(
        { challenge: encodeBase64Url(challengeBytes) },
        {
          credentialsContainer: {
            get: async () => {
              throw new DOMException("User cancelled", "NotAllowedError");
            },
          },
        },
      ),
    );
    expect(isRemoteAuthError(cancelErr) && cancelErr.code === "YUNSHU_PASSKEY_CANCELLED").toBe(true);
  });
});

describe("Remote Login v3 HTTP client & Device Login polling state machine", () => {
  const sampleSession: PairResponse = {
    hub_id: "hub_test_golden_01",
    device_id: "dev_01",
    session_id: "ses_01",
    access_token: "ys_acc_test_123",
    access_expires_at: "2026-12-18T00:00:00Z",
    refresh_token: "ys_ref_test_456",
    refresh_expires_at: "2027-01-17T00:00:00Z",
    wrapped_data_key: "wrapped",
    wrapped_key_nonce: "nonce12",
    head_seq: 42,
    auth_method: "proof",
    network_zone: "lan",
  };

  test("zero-plaintext password login derives HMAC proof locally and never sends plaintext password", async () => {
    const v = GO_GOLDEN_VECTORS[0];
    const requests: Array<{ url: string; method: string; csrf: string | null; body: Record<string, unknown> }> = [];

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      requests.push({ url, method: init?.method ?? "GET", csrf: headers.get(CSRF_HEADER_NAME), body });

      if (url.endsWith("/v1/auth/challenge")) {
        return jsonResponse({
          challenge_id: "chl_01",
          nonce: v.nonce,
          hub_id: v.hubId,
          kdf_salt: v.saltB64Url,
          kdf_params: v.params,
          separate_e2ee: false,
          allow_passkey: true,
          allow_device_login: true,
        });
      }
      if (url.endsWith("/v1/vault/pair")) {
        return jsonResponse(sampleSession);
      }
      return jsonResponse({ code: "YUNSHU_NOT_FOUND", error: "not found" }, 404);
    }) as typeof fetch;

    const { pair } = await loginWithPasswordZeroPlaintext(
      { baseUrl: "https://hub.example.com/", fetchImpl },
      { password: v.password, deviceName: "Safari Mac", platform: "web", setCookie: true },
    );

    expect(pair.session_id).toBe("ses_01");
    expect(requests.length).toBe(2);
    expect(requests[0]?.url).toBe("https://hub.example.com/v1/auth/challenge");
    expect(requests[0]?.csrf).toBe("1");
    expect(requests[1]?.url).toBe("https://hub.example.com/v1/vault/pair");
    expect(requests[1]?.csrf).toBe("1");
    expect(requests[1]?.body.auth_proof).toBe(encodeBase64Url(hexToBytes(v.authKeyHex)));
    expect(requests[1]?.body.auth_proof_hmac).toBe(v.proofB64Url);
    expect(requests[1]?.body.nonce).toBe(v.nonce);
    expect(requests[1]?.body.challenge_id).toBe("chl_01");
    expect("password" in requests[1]!.body).toBe(false);
    expect(JSON.stringify(requests[1]!.body).includes(v.password)).toBe(false);

    // Explicit guard: pairWithProof strips any smuggled plaintext password
    await pairWithProof(
      { baseUrl: "https://hub.example.com", fetchImpl },
      {
        auth_proof_hmac: v.proofB64Url,
        nonce: v.nonce,
        device_name: "Guard Test",
        platform: "web",
        password: "must-never-be-sent",
      } as unknown as PairWithProofRequest,
    );
    expect("password" in requests[2]!.body).toBe(false);

    // Rejects missing proof before hitting network
    const missingProofErr = await captureReject(
      pairWithProof({ fetchImpl }, { device_name: "Test", platform: "web" }),
    );
    expect(isRemoteAuthError(missingProofErr) && missingProofErr.code === "YUNSHU_INVALID_ARGUMENT").toBe(true);
  });

  test("device login polling state machine handles pending -> transient retry -> approved, rejected, expired, and cancel", async () => {
    const states: string[] = [];
    let attempt = 0;
    const seenHeaders: Array<string | null> = [];

    const fetchApproved = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenHeaders.push(headers.get(POLL_SECRET_HEADER_NAME));
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse({ request_id: "dl_1", state: "pending", poll_interval_sec: 1 });
      }
      if (attempt === 2) {
        return jsonResponse({ code: "YUNSHU_STORAGE_UNAVAILABLE", error: "busy" }, 503);
      }
      return jsonResponse({ request_id: "dl_1", state: "approved", session: sampleSession });
    }) as typeof fetch;

    const approved = await waitForDeviceLoginApproval(
      { baseUrl: "https://hub.local", fetchImpl: fetchApproved },
      {
        requestId: "dl_1",
        pollSecret: "poll_sec_abc",
        intervalMs: 100,
        sleepImpl: async () => {},
        onStateChange: (s) => states.push(s),
      },
    );
    expect(approved.state).toBe("approved");
    if (approved.state === "approved") {
      expect(approved.session.access_token).toBe("ys_acc_test_123");
    }
    expect(states).toEqual(["pending", "approved"]);
    expect(seenHeaders).toEqual(["poll_sec_abc", "poll_sec_abc", "poll_sec_abc"]);

    // Flattened session compatibility + canonical `status` field per spec §6.1
    const flatApproved = await waitForDeviceLoginApproval(
      {
        fetchImpl: (async () =>
          jsonResponse({ request_id: "dl_flat", status: "consumed", ...sampleSession })) as typeof fetch,
      },
      { requestId: "dl_flat", pollSecret: "sec_flat", sleepImpl: async () => {} },
    );
    expect(flatApproved.state).toBe("approved");

    // Rejected state (canonical `status` field)
    const rejected = await waitForDeviceLoginApproval(
      {
        fetchImpl: (async () => jsonResponse({ request_id: "dl_2", status: "rejected" })) as typeof fetch,
      },
      { requestId: "dl_2", pollSecret: "sec_2", sleepImpl: async () => {} },
    );
    expect(rejected).toEqual({ state: "rejected", polls: 1 });

    // Server expired state
    const expired = await waitForDeviceLoginApproval(
      {
        fetchImpl: (async () => jsonResponse({ request_id: "dl_3", status: "expired" })) as typeof fetch,
      },
      { requestId: "dl_3", pollSecret: "sec_3", sleepImpl: async () => {} },
    );
    expect(expired).toEqual({ state: "expired", polls: 1 });

    // Client deadline expired before polling
    let calledAfterExpiry = false;
    const localExpired = await waitForDeviceLoginApproval(
      {
        fetchImpl: (async () => {
          calledAfterExpiry = true;
          return jsonResponse({});
        }) as typeof fetch,
      },
      {
        requestId: "dl_4",
        pollSecret: "sec_4",
        expiresAt: "2026-12-17T00:00:00Z",
        nowImpl: () => Date.parse("2026-12-17T00:01:00Z"),
        sleepImpl: async () => {},
      },
    );
    expect(localExpired).toEqual({ state: "expired", polls: 0 });
    expect(calledAfterExpiry).toBe(false);

    // AbortSignal cancellation
    const ac = new AbortController();
    ac.abort();
    const cancelled = await waitForDeviceLoginApproval(
      { signal: ac.signal, fetchImpl: (async () => jsonResponse({})) as typeof fetch },
      { requestId: "dl_5", pollSecret: "sec_5", sleepImpl: async () => {} },
    );
    expect(cancelled).toEqual({ state: "cancelled", polls: 0 });

    // Non-retryable 401 terminates immediately with RemoteAuthError
    const unauthErr = await captureReject(
      waitForDeviceLoginApproval(
        {
          fetchImpl: (async () =>
            jsonResponse({ code: "YUNSHU_AUTH_INVALID_TOKEN", error: "bad poll secret" }, 401)) as typeof fetch,
        },
        { requestId: "dl_6", pollSecret: "wrong", sleepImpl: async () => {} },
      ),
    );
    expect(isRemoteAuthError(unauthErr) && unauthErr.code === "YUNSHU_AUTH_INVALID_TOKEN" && unauthErr.status === 401).toBe(true);
  });

  test("covers all Remote Login v3, Passkey, Sessions, Approvals, Agents, Routines, Ingress, Sentinel & GuestPass endpoints", async () => {
    const calls: Array<{ method: string; url: string; auth: string | null; csrf: string | null; body: unknown }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        method: init?.method ?? "GET",
        url: String(input),
        auth: headers.get("Authorization"),
        csrf: headers.get(CSRF_HEADER_NAME),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return jsonResponse({ ok: true });
    }) as typeof fetch;

    const opts = { baseUrl: "https://hub.yunshu.test", accessToken: "ys_acc_owner", fetchImpl };

    await fetchHubHealthz(opts);
    await fetchAuthChallenge(opts);
    await startDeviceLogin(opts, { device_name: "CLI", platform: "macos" });
    await pollDeviceLogin(opts, { request_id: "dl_1", poll_secret: "ps_1", wait_seconds: 20, set_cookie: true });
    await listPendingDeviceLogins(opts);
    await decideDeviceLogin(opts, { request_id: "dl_1", decision: "approve", user_code: "482917" });
    await beginPasskeyRegister(opts, { label: "Mac Touch ID" });
    await finishPasskeyRegister(opts, {
      challenge_id: "pkc_1",
      credential: {
        id: "cred1",
        rawId: "Y3JlZDE",
        type: "public-key",
        response: { clientDataJSON: "e30", attestationObject: "oA" },
      },
    });
    await beginPasskeyLogin(opts, { purpose: "step_up" });
    await beginPasskeyStepUp(opts);
    await finishPasskeyStepUp(opts, {
      challenge_id: "pks_1",
      credential: {
        id: "cred1",
        rawId: "Y3JlZDE",
        type: "public-key",
        response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AQ" },
      },
    });
    await finishPasskeyLogin(opts, {
      challenge_id: "pkl_1",
      credential: {
        id: "cred1",
        rawId: "Y3JlZDE",
        type: "public-key",
        response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AQ" },
      },
      set_cookie: true,
    });
    await listPasskeys(opts);
    await deletePasskey(opts, "cred_1");
    await listSessions(opts);
    await revokeSession(opts, "ses_2");
    await revokeOtherSessions(opts);
    await logoutRemoteSession(opts);

    await listApprovals(opts, { state: "pending", limit: 20 });
    await getApproval(opts, "apr_1", { waitSeconds: 25 });
    await decideApproval(opts, { approval_id: "apr_1", decision: "approve", summary_hash: "sha256_abc" });

    await listAgentNodes(opts);

    await listRoutines(opts);
    await createRoutine(opts, {
      name: "每日简报",
      template: "daily_spend_brief",
      trigger: "cron",
      cron_expr: "0 21 * * *",
      executor: "builtin",
    });
    await updateRoutine(opts, "rt_1", { enabled: false });
    await pauseRoutine(opts, "rt_1");
    await resumeRoutine(opts, "rt_1");
    await triggerRoutineRun(opts, "rt_1");
    await listRoutineRuns(opts, { routine_id: "rt_1", limit: 10 });
    await listRoutineRuns(opts, { limit: 5 });
    await deleteRoutine(opts, "rt_1");

    await listIngressTokens(opts);
    await createIngressToken(opts, { label: "iOS 快捷指令", scopes: ["capture:pending"], ttl_days: 90 });
    await revokeIngressToken(opts, "ing_1");

    await getSecurityStatus(opts);
    await listSecurityPolicies(opts);
    await updateSecurityPolicy(opts, "key_1", { daily_quota: 500, allowed_zones: ["lan", "tailscale"] });
    await updateSecurityPolicy(opts, undefined, { require_passkey_for_c_level: true });
    await listSecurityEvents(opts, { limit: 50, severity: "critical" });
    await triggerEmergencyFreeze(opts, { reason: "suspicious activity", revoke_other_sessions: true });

    await listGuestPasses(opts);
    await createGuestPass(opts, {
      label: "审计师只读",
      ttl_hours: 24,
      max_uses: 10,
      redact_merchants: false,
      redact_notes: true,
      redact_card_digits: true,
      redaction: { mask_merchant: false, mask_notes: true, mask_card_digits: true },
    });
    await revokeGuestPass(opts, "gp_1");

    const endpoints = calls.map((c) => `${c.method} ${c.url.replace("https://hub.yunshu.test", "")}`);
    expect(endpoints).toEqual([
      "GET /v1/healthz",
      "POST /v1/auth/challenge",
      "POST /v1/auth/device-login/start",
      "GET /v1/auth/device-login/dl_1/poll?wait=20s&set_cookie=1",
      "GET /v1/auth/device-login/pending",
      "POST /v1/auth/device-login/dl_1/decide",
      "POST /v1/auth/passkey/register/begin",
      "POST /v1/auth/passkey/register/finish",
      "POST /v1/auth/passkey/login/begin",
      "POST /v1/auth/passkey/step-up/begin",
      "POST /v1/auth/passkey/step-up/finish",
      "POST /v1/auth/passkey/login/finish",
      "GET /v1/auth/passkeys",
      "DELETE /v1/auth/passkeys/cred_1",
      "GET /v1/sessions",
      "POST /v1/sessions/ses_2/revoke",
      "POST /v1/sessions/revoke-others",
      "POST /v1/vault/logout",
      "GET /v1/approvals?state=pending&limit=20",
      "GET /v1/approvals/apr_1?wait=25s",
      "POST /v1/approvals/apr_1/decide",
      "GET /v1/agents/nodes",
      "GET /v1/routines",
      "POST /v1/routines",
      "PATCH /v1/routines/rt_1",
      "POST /v1/routines/rt_1/pause",
      "POST /v1/routines/rt_1/resume",
      "POST /v1/routines/rt_1/run",
      "GET /v1/routines/runs?routine_id=rt_1&limit=10",
      "GET /v1/routines/runs?limit=5",
      "DELETE /v1/routines/rt_1",
      "GET /v1/ingress/tokens",
      "POST /v1/ingress/tokens",
      "POST /v1/ingress/tokens/ing_1/revoke",
      "GET /v1/security/status",
      "GET /v1/security/policies",
      "PUT /v1/security/policies/key_1",
      "PUT /v1/security/policies",
      "GET /v1/security/events?limit=50&severity=critical",
      "POST /v1/security/emergency-freeze",
      "GET /v1/guest-passes",
      "POST /v1/guest-passes",
      "POST /v1/guest-passes/gp_1/revoke",
    ]);

    // Every mutating call includes X-Yunshu-CSRF: 1 and Bearer auth
    for (const c of calls) {
      expect(c.auth).toBe("Bearer ys_acc_owner");
      if (c.method !== "GET") {
        expect(c.csrf).toBe("1");
      }
    }
    // User code formatting check on decideDeviceLogin
    expect((calls[5]?.body as Record<string, unknown>).user_code).toBe("482-917");

    // Path traversal rejection before any network call
    const traversal1 = await captureReject(revokeSession(opts, "../admin"));
    const traversal2 = await captureReject(deletePasskey(opts, "a/b"));
    const traversal3 = await captureReject(revokeGuestPass(opts, ".."));
    expect(isRemoteAuthError(traversal1) && traversal1.code === "YUNSHU_INVALID_ARGUMENT").toBe(true);
    expect(isRemoteAuthError(traversal2) && traversal2.code === "YUNSHU_INVALID_ARGUMENT").toBe(true);
    expect(isRemoteAuthError(traversal3) && traversal3.code === "YUNSHU_INVALID_ARGUMENT").toBe(true);
  });

  test("Passkey step-up bridge exchanges passkey_assertion via /v1/auth/passkey/step-up/finish -> step_up_token", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let stepUpSeq = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.endsWith("/v1/auth/passkey/step-up/finish")) {
        stepUpSeq += 1;
        return jsonResponse({
          ok: true,
          step_up_token: `ys_stepup_tok_${stepUpSeq}`,
          credential_id: "cred_1",
          expires_in: 60,
          expires_at: "2026-12-17T23:59:00Z",
        });
      }
      return jsonResponse({ ok: true });
    }) as typeof fetch;

    const opts = { baseUrl: "https://hub.yunshu.test", accessToken: "ys_acc_owner", fetchImpl };
    const sampleAssertion = {
      id: "cred_1",
      rawId: "Y3JlZF8x",
      type: "public-key" as const,
      response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AQ" },
    };

    // 1. decideApproval with passkey_assertion exchanges via step-up/finish -> sends step_up_token
    await decideApproval(opts, {
      approval_id: "apr_stepup_1",
      decision: "approve",
      summary_hash: "sha256_xyz",
      step_up_challenge_id: "pks_100",
      passkey_assertion: sampleAssertion,
    });
    expect(calls[0]?.url).toBe("https://hub.yunshu.test/v1/auth/passkey/step-up/finish");
    expect(calls[0]?.body.challenge_id).toBe("pks_100");
    expect(calls[1]?.url).toBe("https://hub.yunshu.test/v1/approvals/apr_stepup_1/decide");
    expect(calls[1]?.body.step_up_token).toBe("ys_stepup_tok_1");
    expect("passkey_assertion" in calls[1]!.body).toBe(false);

    // 2. triggerEmergencyFreeze with passkey_assertion exchanges via step-up/finish -> sends step_up_token
    await triggerEmergencyFreeze(opts, {
      reason: "lost device",
      passkey_assertion: sampleAssertion,
    });
    expect(calls[2]?.url).toBe("https://hub.yunshu.test/v1/auth/passkey/step-up/finish");
    expect(calls[3]?.url).toBe("https://hub.yunshu.test/v1/security/emergency-freeze");
    expect(calls[3]?.body.step_up_token).toBe("ys_stepup_tok_2");
    expect("passkey_assertion" in calls[3]!.body).toBe(false);

    // 3. decideDeviceLogin with passkey_assertion exchanges via step-up/finish -> sends step_up_token
    await decideDeviceLogin(opts, {
      request_id: "dl_stepup_1",
      decision: "approve",
      user_code: "123456",
      passkey_assertion: sampleAssertion,
    });
    expect(calls[4]?.url).toBe("https://hub.yunshu.test/v1/auth/passkey/step-up/finish");
    expect(calls[5]?.url).toBe("https://hub.yunshu.test/v1/auth/device-login/dl_stepup_1/decide");
    expect(calls[5]?.body.step_up_token).toBe("ys_stepup_tok_3");
    expect(calls[5]?.body.user_code).toBe("123-456");

    // 4. Direct step_up_token bypasses extra step-up/finish round-trip
    await decideApproval(opts, {
      approval_id: "apr_direct_1",
      decision: "approve",
      step_up_token: "ys_stepup_prebuilt",
    });
    expect(calls.length).toBe(7);
    expect(calls[6]?.url).toBe("https://hub.yunshu.test/v1/approvals/apr_direct_1/decide");
    expect(calls[6]?.body.step_up_token).toBe("ys_stepup_prebuilt");
  });
});

describe("Error envelope mapping & formatting utilities", () => {
  test("maps all Remote Auth v3 / Sentinel / Approval / GuestPass error codes cleanly", () => {
    const locked = mapRemoteAuthError(
      429,
      { code: "YUNSHU_AUTH_LOCKED", error: "locked", locked_until: "2026-12-17T23:15:00Z" },
      "120",
    );
    expect(isRemoteAuthError(locked)).toBe(true);
    expect(locked.code).toBe("YUNSHU_AUTH_LOCKED");
    expect(locked.status).toBe(429);
    expect(locked.retryable).toBe(true);
    expect(locked.retryAfterSeconds).toBe(120);
    expect(locked.lockedUntil).toBe("2026-12-17T23:15:00Z");

    const passkeyReq = mapRemoteAuthError(403, {
      error: { code: "YUNSHU_PASSKEY_REQUIRED", message: "step-up required" },
    });
    expect(passkeyReq.code).toBe("YUNSHU_PASSKEY_REQUIRED");
    expect(passkeyReq.retryable).toBe(true);
    expect(passkeyReq.message.includes("Passkey")).toBe(true);

    const approvalPending = mapRemoteAuthError(202, {
      code: "YUNSHU_APPROVAL_PENDING",
      error: "awaiting owner stamp",
      approval_id: "apr_999",
      expires_at: "2026-12-17T23:30:00Z",
      poll_url: "/v1/approvals/apr_999",
    });
    expect(approvalPending.code).toBe("YUNSHU_APPROVAL_PENDING");
    expect(approvalPending.approvalId).toBe("apr_999");
    expect(approvalPending.pollUrl).toBe("/v1/approvals/apr_999");

    const cases: Array<[string, number, boolean]> = [
      ["YUNSHU_APPROVAL_REJECTED", 403, false],
      ["YUNSHU_QUOTA_EXCEEDED", 429, true],
      ["YUNSHU_NETWORK_POLICY_DENIED", 403, false],
      ["YUNSHU_GUEST_EXPIRED", 403, false],
      ["YUNSHU_HOST_LEDGER_REQUIRED", 503, false],
      ["YUNSHU_DEVICE_REVOKED", 401, false],
      ["YUNSHU_RATE_LIMITED", 429, true],
      ["YUNSHU_CSRF_REQUIRED", 403, false],
      ["YUNSHU_WEB_DISABLED", 403, false],
      ["YUNSHU_CONFIRMATION_REQUIRED", 403, false],
    ];
    for (const [code, status, retryable] of cases) {
      const mapped = mapRemoteAuthError(status, { code, error: "raw backend text" });
      expect(mapped.code).toBe(code);
      expect(mapped.status).toBe(status);
      expect(mapped.retryable).toBe(retryable);
      expect(mapped.message.length > 4).toBe(true);
      expect(mapped.message.includes("raw backend text")).toBe(false);
    }
  });

  test("formats network zones, 6-digit user codes, and detects device defaults", () => {
    expect(formatNetworkZoneLabel("loopback")).toBe("本机");
    expect(formatNetworkZoneLabel("lan")).toBe("局域网");
    expect(formatNetworkZoneLabel("tailscale")).toBe("Tailscale");
    expect(formatNetworkZoneLabel("public")).toBe("公网");
    expect(formatUserCode("482917")).toBe("482-917");
    expect(formatUserCode("482-917")).toBe("482-917");
    const dev = detectCurrentDevice();
    expect(dev.deviceName.length > 0).toBe(true);
    expect(dev.platform.length > 0).toBe(true);
  });

  test("handles non-JSON 200 HTML response and fetch network errors cleanly", async () => {
    const htmlErr = await captureReject(
      listSessions({
        baseUrl: "https://wrong-host.test",
        fetchImpl: (async () =>
          new Response("<html>not api</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          })) as typeof fetch,
      }),
    );
    expect(isRemoteAuthError(htmlErr) && htmlErr.code === "YUNSHU_ENDPOINT_NOT_API" && htmlErr.isNetworkError).toBe(true);

    const netErr = await captureReject(
      listSessions({
        baseUrl: "https://offline.test",
        fetchImpl: (async () => {
          throw new TypeError("Failed to fetch");
        }) as typeof fetch,
      }),
    );
    expect(isRemoteAuthError(netErr) && netErr.code === "YUNSHU_NETWORK_UNREACHABLE" && netErr.isNetworkError).toBe(true);
  });
});
