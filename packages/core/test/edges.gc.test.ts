import { describe, expect, it } from "vitest";
import {
  createComputation,
  createOwner,
  createSignalNode,
  disposeOwner,
  readComputation,
  readSignal,
  writeSignal,
} from "../src/extend";
import { flushSync } from "../src/index";
import { observersOf, sourcesOf } from "../src/internal/graph";

/** Bytes in use after a full collection. */
function settledHeap(): number {
  const collect = globalThis.gc;
  if (collect === undefined) throw new Error("run with --expose-gc: npm run test:gc");
  collect();
  collect();
  return process.memoryUsage().heapUsed;
}

const MANY = 200_000;

describe("[EDGE-GC] an edge list that was long gives its memory back", () => {
  it("[EDGE-GC-1] a signal that lost its observers does not keep room for them", () => {
    const signal = createSignalNode<number>(0, Object.is);
    const keep = createOwner(null);
    createComputation({ kind: "effect", owner: keep, fn: () => readSignal(signal) });
    flushSync();
    const before = settledHeap();
    const owner = createOwner(null);
    for (let i = 0; i < MANY; i += 1) {
      createComputation({ kind: "effect", owner, fn: () => readSignal(signal) });
    }
    flushSync();
    expect(observersOf(signal)).toHaveLength(MANY + 1);
    disposeOwner(owner);
    expect(observersOf(signal)).toHaveLength(1);
    // The list alone held 3.2 MB (two words for each observer).
    expect(settledHeap() - before).toBeLessThan(1_000_000);
    disposeOwner(keep);
  });

  it("[EDGE-GC-2] an effect that stopped reading most of its sources does not keep room for them", () => {
    const wide = createSignalNode<boolean>(true, Object.is);
    const signals = Array.from({ length: MANY }, (_, i) => createSignalNode<number>(i, Object.is));
    const owner = createOwner(null);
    const effect = createComputation({
      kind: "effect",
      owner,
      fn: () => {
        if (readSignal(wide)) for (const signal of signals) readSignal(signal);
      },
    });
    const before = settledHeap();
    flushSync();
    expect(sourcesOf(effect)).toHaveLength(MANY + 1);
    writeSignal(wide, false);
    flushSync();
    expect(sourcesOf(effect)).toEqual([wide]);
    expect(signals.every((signal) => observersOf(signal).length === 0)).toBe(true);
    // The effect's list alone held 3.2 MB, and the lists of the signals 12 MB.
    expect(settledHeap() - before).toBeLessThan(1_000_000);
    disposeOwner(owner);
  });

  it("[EDGE-GC-3] refreshing a very deep graph leaves no room behind for its frames", () => {
    const signal = createSignalNode<number>(0, Object.is);
    const owner = createOwner(null);
    let last = createComputation({ kind: "memo", owner, fn: () => readSignal(signal) });
    for (let i = 0; i < MANY; i += 1) {
      const previous = last;
      last = createComputation({
        kind: "memo",
        owner,
        fn: () => readComputation<number>(previous) + 1,
      });
    }
    const before = settledHeap();
    writeSignal(signal, 1);
    expect(readComputation<number>(last)).toBe(MANY + 1);
    // The two scratch arrays held 3.2 MB while the walk was at its deepest.
    expect(settledHeap() - before).toBeLessThan(1_000_000);
    disposeOwner(owner);
  });
});
