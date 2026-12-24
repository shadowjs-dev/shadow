import { describe, expect, it } from "vitest";
import {
  createRoot,
  flushSync,
  mergeProps,
  reconcile,
  startTransition,
  useEffect,
  useMemo,
  useRenderEffect,
  useSignal,
  useStore,
} from "../src/index";

/** Runs `body` in a root and disposes it. */
function inRoot(body: () => void): void {
  createRoot((dispose) => {
    try {
      body();
    } finally {
      dispose();
    }
  });
}

describe("a stale memo never cuts its readers off", () => {
  it("[G-8c] effects dropped by the loop guard run again when a memo they read changes", () => {
    inRoot(() => {
      const [count, setCount] = useSignal(0);
      const viaMemo: number[] = [];
      const viaTwo: number[] = [];
      const direct: number[] = [];
      const ten = useMemo(() => count() * 10);
      const twenty = useMemo(() => ten() * 2);
      useRenderEffect(() => {
        const value = count();
        if (value > 0 && value % 5000 !== 0) setCount(value + 1);
      });
      useEffect(() => {
        viaMemo.push(ten());
      });
      useEffect(() => {
        viaTwo.push(twenty());
      });
      useEffect(() => {
        direct.push(count());
      });
      flushSync();
      expect(() => flushSync(() => setCount(1))).toThrow(/INFINITE_LOOP/);
      viaMemo.length = viaTwo.length = direct.length = 0;
      flushSync(() => setCount(5000));
      flushSync(() => setCount(10000));
      expect(direct).toEqual([5000, 10000]);
      expect(viaMemo).toEqual([50000, 100000]);
      expect(viaTwo).toEqual([100000, 200000]);
    });
  });

  it("[TR-30] an urgent write promotes a transition effect it reaches through memos", async () => {
    const seen: { memo: string[]; deep: string[]; direct: string[] } = {
      memo: [],
      deep: [],
      direct: [],
    };
    let settled: Promise<void> | undefined;
    const dispose = createRoot((stop) => {
      const [a, setA] = useSignal(0);
      const [b, setB] = useSignal(0);
      const pair = useMemo(() => `${a()}:${b()}`);
      const deep = useMemo(() => `<${pair()}>`);
      useRenderEffect(() => {
        seen.memo.push(pair());
      });
      useRenderEffect(() => {
        seen.deep.push(deep());
      });
      useRenderEffect(() => {
        seen.direct.push(`${a()}:${b()}`);
      });
      flushSync();
      settled = startTransition(() => setA(1));
      flushSync(() => setB(1));
      return stop;
    });
    expect(seen).toEqual({
      memo: ["0:0", "1:1"],
      deep: ["<0:0>", "<1:1>"],
      direct: ["0:0", "1:1"],
    });
    await settled;
    // The lane finds nothing left to do: each effect ran once for both writes.
    expect(seen.memo).toEqual(["0:0", "1:1"]);
    dispose();
  });

  it("[TR-31] a wide and deep diamond is walked once per write while a transition waits", () => {
    inRoot(() => {
      const [a, setA] = useSignal(0);
      const [b, setB] = useSignal(0);
      // 40 layers of two memos that both read both memos below: 2^40 paths, 80 nodes.
      let left = useMemo(() => a() + b());
      let right = useMemo(() => a() - b());
      for (let layer = 0; layer < 40; layer += 1) {
        const [l, r] = [left, right];
        left = useMemo(() => (l() + r()) % 1000);
        right = useMemo(() => (l() - r()) % 1000);
      }
      let runs = 0;
      const [topLeft, topRight] = [left, right];
      useRenderEffect(() => {
        runs += 1;
        topLeft();
        topRight();
      });
      flushSync();
      void startTransition(() => setA(1));
      void startTransition(() => setA(2));
      flushSync(() => {
        setB(1);
        setB(2);
      });
      expect(runs).toBe(2);
    });
  });

  it("[G-19] a memo that writes its own source while it is created keeps its readers up to date", () => {
    inRoot(() => {
      const [value, setValue] = useSignal(1);
      const log: number[] = [];
      const settled = useMemo(
        () => {
          const now = value();
          if (now < 4) setValue(now + 1);
          return now;
        },
        { allowWrites: true },
      );
      const doubled = useMemo(() => settled() * 2);
      const doubles: number[] = [];
      useRenderEffect(() => {
        log.push(settled());
      });
      useRenderEffect(() => {
        doubles.push(doubled());
      });
      flushSync();
      // The readers see the value the memo settled on, not the ones on the way.
      expect(log).toEqual([4]);
      expect(doubles).toEqual([8]);
      flushSync(() => setValue(10));
      flushSync(() => setValue(11));
      expect(log.slice(-2)).toEqual([10, 11]);
      expect(doubles.slice(-2)).toEqual([20, 22]);
    });
  });

  it("[G-19b] a memo that never settles does not hang the read", () => {
    inRoot(() => {
      const [value, setValue] = useSignal(1);
      let runs = 0;
      const restless = useMemo(
        () => {
          runs += 1;
          setValue(value() + 1);
          return value();
        },
        { allowWrites: true },
      );
      restless();
      expect(runs).toBeGreaterThan(1);
      expect(runs).toBeLessThan(200);
    });
  });
});

describe("mergeProps keeps following a live view", () => {
  it("[PROP-40] keys that appear in a view given as an object source are seen", () => {
    inRoot(() => {
      const [extra, setExtra] = useSignal<Record<string, unknown>>({ title: "a" });
      const view = mergeProps(() => extra());
      const merged = mergeProps({ type: "button" }, view);
      expect(Object.keys(merged)).toEqual(["type", "title"]);
      setExtra({ title: "b", role: "link" });
      expect(Object.keys(merged)).toEqual(["type", "title", "role"]);
      expect(Reflect.get(merged, "role")).toBe("link");
      expect(Reflect.get(merged, "title")).toBe("b");
    });
  });
});

describe("store reads and reconcile", () => {
  interface Item {
    id: number;
    name: string;
  }

  it("[STORE-60] Object.hasOwn follows a key that appears and one that goes", () => {
    inRoot(() => {
      const [store, setStore] = useStore<Record<string, unknown>>({ kept: 1 });
      const added: boolean[] = [];
      const removed: boolean[] = [];
      let keyRuns = 0;
      useEffect(() => {
        added.push(Object.hasOwn(store, "late"));
      });
      useEffect(() => {
        removed.push(Object.hasOwn(store, "kept"));
      });
      useEffect(() => {
        keyRuns += 1;
        Object.keys(store);
      });
      flushSync();
      flushSync(() =>
        setStore((draft) => {
          draft["late"] = 1;
        }),
      );
      flushSync(() => setStore((draft) => void delete draft["kept"]));
      expect(added.at(-1)).toBe(true);
      expect(removed.at(-1)).toBe(false);
      const before = keyRuns;
      // Reading the keys is not reading the values: a value that changes does not run it again.
      flushSync(() =>
        setStore((draft) => {
          draft["late"] = 2;
        }),
      );
      expect(keyRuns).toBe(before);
    });
  });

  for (const order of ["selected first", "items first"]) {
    it(`[REC-20] an object used in two places takes each place's own data (${order})`, () => {
      const items = (): Item[] => [
        { id: 1, name: "one" },
        { id: 2, name: "two" },
      ];
      const [store, setStore] = useStore<{ selected: Item | null; items: Item[] }>(
        order === "selected first"
          ? { selected: null, items: items() }
          : { items: items(), selected: null },
      );
      setStore((draft) => {
        draft.selected = draft.items[0] ?? null;
      });
      const next: { selected: Item | null; items: Item[] } =
        order === "selected first"
          ? { selected: { id: 2, name: "two" }, items: items() }
          : { items: items(), selected: { id: 2, name: "two" } };
      setStore(reconcile(next));
      expect(JSON.parse(JSON.stringify(store))).toEqual({
        selected: { id: 2, name: "two" },
        items: items(),
      });
    });
  }

  it("[REC-21] an object used in two places stays shared when both places get equal data", () => {
    const [store, setStore] = useStore<{ selected: Item | null; items: Item[] }>({
      selected: null,
      items: [{ id: 1, name: "one" }],
    });
    setStore((draft) => {
      draft.selected = draft.items[0] ?? null;
    });
    const row = store.items[0];
    const next: { selected: Item | null; items: Item[] } = {
      selected: { id: 1, name: "ONE" },
      items: [{ id: 1, name: "ONE" }],
    };
    setStore(reconcile(next));
    expect(store.items[0]).toBe(row);
    expect(store.selected).toBe(row);
    expect(row?.name).toBe("ONE");
  });

  it("[REC-22] two places with cyclic data are compared without looping", () => {
    interface Node {
      id: number;
      self?: Node;
    }
    const cyclic = (id: number, last = id): Node => {
      const node: Node = { id };
      node.self = { id: last, self: node };
      return node;
    };
    const shared = cyclic(1);
    const [store, setStore] = useStore<{ a: Node; b: Node }>({ a: shared, b: shared });
    setStore(reconcile({ a: cyclic(1), b: cyclic(1) }));
    expect(store.a).toBe(store.b);
    setStore(reconcile({ a: cyclic(1), b: cyclic(1, 3) }));
    expect(store.a.self?.id).toBe(1);
    expect(store.b.self?.id).toBe(3);
  });
});
