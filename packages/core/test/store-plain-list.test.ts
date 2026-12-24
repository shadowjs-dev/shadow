import { describe, expect, it } from "vitest";
import { createRoot, flushSync, unwrap, useEffect, useStore } from "../src/index";

/**
 * A list is read without per-element checks once it has been looked at as a whole (after as many reads as it is long).
 * These hold before and after that moment, so each case reads the list more than twice over.
 */
function readAll(list: readonly unknown[], times = 3): unknown[] {
  let seen: unknown[] = [];
  for (let pass = 0; pass < times; pass += 1) {
    seen = [];
    for (let index = 0; index < list.length; index += 1) seen.push(list[index]);
  }
  return seen;
}

describe("store lists read many times", () => {
  it("[CORE-STORE-LIST-1] every read of an element gives the same read-only view", () => {
    const raw = [{ n: 1 }, { n: 2 }];
    const [store] = useStore({ list: raw });
    const first = store.list[0];
    const seen = readAll(store.list);
    expect(seen[0]).toBe(first);
    expect(seen[0]).not.toBe(raw[0]);
    expect(unwrap(seen[1] as object)).toBe(raw[1]);
    expect(() => {
      (seen[1] as { n: number }).n = 5;
    }).toThrow(/read-only/);
  });

  it("[CORE-STORE-LIST-2] an element with a getter keeps its receiver and is not wrapped", () => {
    const inner = { n: 1 };
    const receivers = new Set<unknown>();
    const raw: { n: number }[] = [{ n: 0 }, { n: 0 }];
    Object.defineProperty(raw, 1, {
      get() {
        receivers.add(this);
        return inner;
      },
      enumerable: true,
      configurable: true,
    });
    const [store] = useStore({ list: raw });
    expect(readAll(store.list)[1]).toBe(inner);
    expect([...receivers]).toEqual([store.list]);
    expect([...receivers][0]).toBe(store.list);
  });

  it("[CORE-STORE-LIST-3] an element that can never change is reported as it is", () => {
    const inner = { n: 1 };
    const raw: { n: number }[] = [{ n: 0 }];
    Object.defineProperty(raw, 1, { value: inner, enumerable: true });
    const [store] = useStore({ list: raw });
    expect(readAll(store.list)[1]).toBe(inner);
  });

  it("[CORE-STORE-LIST-4] a list frozen after it was read many times still reads", () => {
    const raw = [{ n: 1 }, { n: 2 }];
    const [store] = useStore({ list: raw });
    readAll(store.list);
    Object.freeze(raw);
    expect(readAll(store.list)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(store.list[0]).toBe(raw[0]);
  });

  it("[CORE-STORE-LIST-5] what an update adds, replaces and removes is seen, and only its readers run", () => {
    const [store, setStore] = useStore({ list: [{ n: 1 }, { n: 2 }] as { n: number }[] });
    readAll(store.list);
    const sums: number[] = [];
    let first = 0;
    createRoot(() => {
      useEffect(() => {
        let sum = 0;
        for (const item of store.list) sum += item.n;
        sums.push(sum);
      });
      useEffect(() => {
        if (store.list[0] !== undefined) first += 1;
      });
    });
    flushSync();
    setStore("list", (list) => [...list, { n: 10 }]);
    flushSync();
    setStore((draft) => {
      draft.list[1] = { n: 20 };
    });
    flushSync();
    setStore("list", 2, "n", 11);
    flushSync();
    setStore((draft) => {
      draft.list.length = 1;
    });
    flushSync();
    expect(sums).toEqual([3, 13, 31, 32, 1]);
    expect(first).toBe(2);
  });

  it("[CORE-STORE-LIST-6] a hole, a named property and a list of primitives read as in the raw array", () => {
    const raw = [1, 2, 3] as number[] & { note?: string };
    delete raw[1];
    raw.note = "kept";
    const [store] = useStore({ list: raw });
    expect(readAll(store.list)).toEqual([1, undefined, 3]);
    expect(store.list.note).toBe("kept");
    expect(1 in store.list).toBe(false);
    expect(store.list.length).toBe(3);
  });
});
