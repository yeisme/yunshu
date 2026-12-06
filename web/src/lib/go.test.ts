import { expect, test } from "bun:test";
import { createScopedRead, workspaceScopeKey } from "./go";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

for (const [name, secondProfile, secondDataset] of [["profile", "B", "real"], ["dataset", "A", "demo"]] as const) {
  test(name + " A → B → A isolates the first frame and out-of-order successes and failures", async () => {
    const a = workspaceScopeKey("A", "real", 1);
    const b = workspaceScopeKey(secondProfile, secondDataset, 2);
    const returned = workspaceScopeKey("A", "real", 3);
    expect(new Set([a, b, returned]).size).toBe(3);
    expect(a === workspaceScopeKey(secondProfile, secondDataset, 1)).toBe(false);
    const read = createScopedRead<number>();
    const empty = { data: null, loading: true, error: null };
    await read.load(a, async () => 111);
    const lateA = deferred<number>();
    const first = read.load(a, () => lateA.promise);
    expect(read.snapshot(a)).toEqual({ data: 111, loading: true, error: null });
    // React renders the new context before it cleans up the previous effect.
    expect(read.snapshot(null)).toEqual(empty);
    expect(read.snapshot(b)).toEqual(empty);
    read.cancel();
    await read.load(b, async () => 222);
    lateA.resolve(999);
    await first;
    expect(read.snapshot(b)).toEqual({ data: 222, loading: false, error: null });
    const lateB = deferred<number>();
    const second = read.load(b, () => lateB.promise);
    expect(read.snapshot(returned)).toEqual(empty);
    read.cancel();
    await read.load(returned, async () => 333);
    lateB.reject(new Error("abandoned B"));
    await second;
    expect(read.snapshot(returned)).toEqual({ data: 333, loading: false, error: null });
    expect(read.snapshot(a)).toEqual(empty);
    expect(read.snapshot(b)).toEqual(empty);
  });
}

test("same-scope overlapping refresh accepts only the latest response", async () => {
  const read = createScopedRead<string>();
  const slow = deferred<string>();
  const first = read.load("scope", () => slow.promise);
  await read.load("scope", async () => "latest");
  slow.resolve("obsolete");
  await first;
  expect(read.snapshot("scope").data).toBe("latest");
});


test("an older first A cannot publish even after a round trip back to the same dataset", async () => {
  const a = workspaceScopeKey("A", "real", 1), b = workspaceScopeKey("B", "real", 2), again = workspaceScopeKey("A", "real", 3);
  const read = createScopedRead<number>();
  const lateA = deferred<number>();
  const first = read.load(a, () => lateA.promise);
  read.cancel();
  await read.load(b, async () => 2);
  const latestA = deferred<number>();
  const last = read.load(again, () => latestA.promise);
  lateA.resolve(1);
  await first;
  expect(read.snapshot(again)).toEqual({ data: null, loading: true, error: null });
  latestA.resolve(3);
  await last;
  expect(read.snapshot(again).data).toBe(3);
});
