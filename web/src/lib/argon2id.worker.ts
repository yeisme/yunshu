/**
 * Dedicated Web Worker wrapper for RFC 9106 Argon2id key derivation.
 *
 * Runs 64 MiB Argon2id off the UI main thread in browsers via a module Web Worker,
 * terminates the worker immediately after completion to release memory, and falls
 * back gracefully to direct async execution when `Worker` is unavailable (e.g.,
 * Bun/Node/jsdom unit tests or restricted WebViews).
 */

import { argon2idDerive, zeroBytes, type Argon2idOptions } from "./argon2id";

export interface Argon2idWorkerRequest {
  id: number;
  password: Uint8Array;
  salt: Uint8Array;
  timeCost: number;
  memoryKiB: number;
  parallelism: number;
  keyLen: number;
  secret?: Uint8Array;
  aad?: Uint8Array;
}

export type Argon2idWorkerResponse =
  | { id: number; ok: true; key: Uint8Array }
  | { id: number; ok: false; error: string };

/** Minimal Worker interface so tests can inject a deterministic mock Worker. */
export interface Argon2idWorkerLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  addEventListener: (
    type: "message" | "error",
    listener: (event: MessageEvent | ErrorEvent) => void,
  ) => void;
  removeEventListener: (
    type: "message" | "error",
    listener: (event: MessageEvent | ErrorEvent) => void,
  ) => void;
  terminate: () => void;
}

export interface Argon2idWorkerExecOptions {
  /** Abort signal to cancel an in-flight derivation and terminate the worker. */
  signal?: AbortSignal;
  /** Maximum execution time in milliseconds before aborting (default 60_000). */
  timeoutMs?: number;
  /** Force direct async execution on the current thread (skips Worker spawn). */
  forceDirect?: boolean;
  /** Optional custom Worker factory for unit testing worker transport/fallback. */
  workerFactory?: () => Argon2idWorkerLike;
}

interface WorkerScopeLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  addEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
}

const DEFAULT_WORKER_TIMEOUT_MS = 60_000;
let nextRequestId = 1;

/**
 * Pure worker request handler: executes Argon2id and zeroes sensitive input buffers.
 * Exported so unit tests can verify worker message handling directly.
 */
export function handleArgon2idWorkerRequest(req: Argon2idWorkerRequest): Argon2idWorkerResponse {
  try {
    const key = argon2idDerive(req.password, req.salt, {
      timeCost: req.timeCost,
      memoryKiB: req.memoryKiB,
      parallelism: req.parallelism,
      keyLen: req.keyLen,
      secret: req.secret,
      aad: req.aad,
    });
    return { id: req.id, ok: true, key };
  } catch (err) {
    return {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    zeroBytes(req.password);
    zeroBytes(req.salt);
    if (req.secret) zeroBytes(req.secret);
    if (req.aad) zeroBytes(req.aad);
  }
}

function isDedicatedWorkerScope(): boolean {
  const g = globalThis as {
    window?: unknown;
    document?: unknown;
    WorkerGlobalScope?: unknown;
    postMessage?: unknown;
    addEventListener?: unknown;
  };
  if (typeof g.window !== "undefined" || typeof g.document !== "undefined") {
    return false;
  }
  const hasWorkerGlobal =
    typeof g.WorkerGlobalScope === "function" &&
    typeof self !== "undefined" &&
    self instanceof (g.WorkerGlobalScope as new () => object);
  return hasWorkerGlobal && typeof g.postMessage === "function" && typeof g.addEventListener === "function";
}

// Register worker message listener only when executing inside a real Web Worker context.
if (isDedicatedWorkerScope()) {
  const scope = self as unknown as WorkerScopeLike;
  scope.addEventListener("message", (event: MessageEvent) => {
    const req = event.data as Argon2idWorkerRequest | null | undefined;
    if (!req || typeof req !== "object" || typeof req.id !== "number") return;
    const res = handleArgon2idWorkerRequest(req);
    if (res.ok) {
      scope.postMessage(res, [res.key.buffer]);
    } else {
      scope.postMessage(res);
    }
  });
}

function canUseBrowserWorker(): boolean {
  return typeof window !== "undefined" && typeof Worker === "function";
}

function cloneUint8(src: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(src.byteLength);
  copy.set(src);
  return copy;
}

async function runDirectAsync(
  password: Uint8Array,
  salt: Uint8Array,
  options: Argon2idOptions,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw new DOMException("Argon2id derivation aborted", "AbortError");
  }
  // Yield a microtask so callers always observe consistent async semantics.
  await Promise.resolve();
  if (signal?.aborted) {
    throw new DOMException("Argon2id derivation aborted", "AbortError");
  }
  const passCopy = cloneUint8(password);
  const saltCopy = cloneUint8(salt);
  const secretCopy = options.secret ? cloneUint8(options.secret) : undefined;
  const aadCopy = options.aad ? cloneUint8(options.aad) : undefined;
  try {
    return argon2idDerive(passCopy, saltCopy, {
      timeCost: options.timeCost,
      memoryKiB: options.memoryKiB,
      parallelism: options.parallelism,
      keyLen: options.keyLen,
      secret: secretCopy,
      aad: aadCopy,
    });
  } finally {
    zeroBytes(passCopy);
    zeroBytes(saltCopy);
    if (secretCopy) zeroBytes(secretCopy);
    if (aadCopy) zeroBytes(aadCopy);
  }
}

/**
 * Derives an Argon2id key in a dedicated Web Worker when available, with automatic
 * graceful fallback to direct async execution when `Worker` is unavailable or fails
 * to bootstrap. Never mutates caller-supplied `password` or `salt` buffers.
 */
export async function deriveArgon2idInWorker(
  password: Uint8Array,
  salt: Uint8Array,
  options: Argon2idOptions,
  execOptions: Argon2idWorkerExecOptions = {},
): Promise<Uint8Array> {
  const { signal, forceDirect = false, workerFactory } = execOptions;
  const timeoutMs = execOptions.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;

  if (signal?.aborted) {
    throw new DOMException("Argon2id derivation aborted", "AbortError");
  }

  if (forceDirect || (!workerFactory && !canUseBrowserWorker())) {
    return runDirectAsync(password, salt, options, signal);
  }

  let worker: Argon2idWorkerLike;
  try {
    worker = workerFactory
      ? workerFactory()
      : (new Worker(new URL("./argon2id.worker.ts", import.meta.url), {
          type: "module",
        }) as unknown as Argon2idWorkerLike);
  } catch {
    // Restricted CSP / sandboxed WebView / non-browser test runtime -> graceful fallback.
    return runDirectAsync(password, salt, options, signal);
  }

  const reqId = nextRequestId++;
  const passCopy = cloneUint8(password);
  const saltCopy = cloneUint8(salt);
  const secretCopy = options.secret ? cloneUint8(options.secret) : undefined;
  const aadCopy = options.aad ? cloneUint8(options.aad) : undefined;

  return new Promise<Uint8Array>((resolve, reject) => {
    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
      if (passCopy.byteLength > 0) zeroBytes(passCopy);
      if (saltCopy.byteLength > 0) zeroBytes(saltCopy);
      if (secretCopy && secretCopy.byteLength > 0) zeroBytes(secretCopy);
      if (aadCopy && aadCopy.byteLength > 0) zeroBytes(aadCopy);
      try {
        worker.terminate();
      } catch {
        // Ignore termination failures on already-closed workers.
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("Argon2id derivation aborted", "AbortError"));
    };

    const onMessage = (event: MessageEvent | ErrorEvent) => {
      if (settled) return;
      const data = (event as MessageEvent).data as Argon2idWorkerResponse | null | undefined;
      if (!data || data.id !== reqId) return;
      settled = true;
      cleanup();
      if (data.ok) {
        resolve(data.key instanceof Uint8Array ? data.key : new Uint8Array(data.key));
      } else {
        reject(new Error(data.error || "Argon2id worker failed"));
      }
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      // Graceful fallback to direct execution if worker script failed to load or execute.
      void runDirectAsync(password, salt, options, signal).then(resolve, reject);
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timerId = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Argon2id derivation timed out"));
      }, timeoutMs);
    }

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);

    const payload: Argon2idWorkerRequest = {
      id: reqId,
      password: passCopy,
      salt: saltCopy,
      timeCost: options.timeCost,
      memoryKiB: options.memoryKiB,
      parallelism: options.parallelism,
      keyLen: options.keyLen,
      ...(secretCopy ? { secret: secretCopy } : {}),
      ...(aadCopy ? { aad: aadCopy } : {}),
    };

    const transfers: Transferable[] = [passCopy.buffer, saltCopy.buffer];
    if (secretCopy) transfers.push(secretCopy.buffer);
    if (aadCopy) transfers.push(aadCopy.buffer);

    try {
      worker.postMessage(payload, transfers);
    } catch {
      // Fallback if worker rejects transferable postMessage.
      zeroBytes(passCopy);
      zeroBytes(saltCopy);
      if (secretCopy) zeroBytes(secretCopy);
      if (aadCopy) zeroBytes(aadCopy);
      if (!settled) {
        settled = true;
        cleanup();
        void runDirectAsync(password, salt, options, signal).then(resolve, reject);
      }
    }
  });
}
