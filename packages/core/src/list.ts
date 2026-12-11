import {
  type Accessor,
  disposeOwner,
  notify,
  Owner,
  readSignal,
  runInScope,
  SignalNode,
  type SourceNode,
  track,
  warn,
  writeSignal,
} from "./extend";
import { useMemo } from "./memo";
import { getOwner, onCleanup, untrack } from "./ownership";

/** Internal protocol shared with `store/proxies.ts` (zero cross-module import) for bulk array reads. */
const TRACK_ARRAY = Symbol.for("shadow.array");

/**
 * A list as the list primitives read it. `null`, `undefined` and `false` count as an empty list.
 * @since 1.0.0
 */
export type ListSource<T> = () => readonly T[] | null | undefined | false;

/**
 * One mapped row: its own root, its mapped value, and the reactive source behind `item()`. It
 * implements `SourceNode` directly for `item` (avoiding a separate SignalNode per row); `indexNode`
 * is created lazily on the first `index()` read.
 */
class Row<T, U> implements SourceNode {
  /** A source with no sources of its own, like a signal. */
  declare readonly kind: number;
  declare observers: SourceNode["observers"];
  declare stamp: number;
  /** Item last written to the row (also the `SourceNode.value`). */
  declare value: T;
  /** Reuse key: the item itself (unkeyed), `key(item)` (keyed) or the position (indexed). */
  declare readonly key: unknown;
  /** False for a later copy of a key in a keyed list. Such a row is never reused. */
  declare readonly first: boolean;
  /** Index last written to the row. */
  declare index: number;
  declare mapped: U;
  declare owner: Owner | null;
  /** Created by the first `index()` read; null until then. */
  declare private indexNode: SignalNode<number> | null;

  constructor(key: unknown, first: boolean, item: T, index: number) {
    this.kind = this.stamp = 0;
    this.observers = this.owner = this.indexNode = null;
    this.key = key;
    this.first = first;
    this.value = item;
    this.index = index;
    this.mapped = undefined as U;
  }

  readItem(): T {
    track(this);
    return this.value;
  }

  readIndex(): number {
    this.indexNode ??= new SignalNode(this.index, Object.is);
    return readSignal(this.indexNode);
  }

  /** List bookkeeping, not a user write: notifies observers directly when the item changed. */
  setItem(next: T): void {
    this.value = next;
    notify(this);
  }

  setIndex(next: number): void {
    this.index = next;
    if (this.indexNode !== null) writeSignal(this.indexNode, next, { allowInMemo: true });
  }
}

/** How incoming items are matched against the rows of the previous update. */
interface Keying<T> {
  /** Reuse key of the item at `position`. User code, so it runs untracked. */
  readonly keyOf: (item: T, position: number) => unknown;
  /** Keyed lists: only the first copy of a key may reuse a row. Otherwise copies pair up in order. */
  readonly distinct: boolean;
}

/** The row shown while the list is empty, in its own root. */
interface Fallback<U> {
  readonly value: U;
  readonly owner: Owner;
}

/**
 * Maps each item of a list to a row that lives as long as the item does. Rows whose key survives
 * an update keep their mapped value; new items get new rows; removed items have their rows disposed.
 *
 * Unkeyed: rows are matched by item reference, and `map` receives the item value. Equal primitives
 * pair up in order of occurrence. The returned accessor is lazy and memoized: rows are created and
 * disposed when it is read, so a list nobody reads keeps removed rows alive until the next read.
 *
 * @param list Source list. `null`, `undefined` and `false` are an empty list.
 * @param map Runs once per new row, untracked, in the row's own root. `index()` follows the row.
 * @param options `fallback` is shown while the list is empty. Undefined: an empty list maps to `[]`.
 * @returns Accessor of the mapped rows, in the order of the input.
 * @throws Nothing itself. Reading the accessor rethrows what `map` or a row cleanup threw; several
 * errors at once arrive as one `AggregateError`.
 * @example
 * import { createRoot, mapArray, useSignal } from "@shadow-js/core";
 *
 * createRoot(() => {
 *   const [users] = useSignal([{ name: "Ada" }, { name: "Linus" }]);
 *   const names = mapArray(users, (user, index) => `${index() + 1}. ${user.name}`);
 *   console.log(names()); // ["1. Ada", "2. Linus"]
 * });
 * @see indexArray
 * @since 1.0.0
 */
export function mapArray<T, U>(
  list: ListSource<T>,
  map: (item: T, index: () => number) => U,
  options?: { key?: undefined; fallback?: () => U },
): Accessor<U[]>;
/**
 * Keyed form: rows are matched by `key(item)`. `map` receives an accessor, so a new object under
 * the same key updates `item()` without re-creating the row. A duplicate key warns in dev and its
 * later copies get fresh rows on every update (dev warning `EACH_KEY_DUPLICATE`, once). Keys
 * compare like `Map` keys, so `NaN` matches `NaN`.
 *
 * @param list Source list. `null`, `undefined` and `false` are an empty list.
 * @param map Runs once per new row, untracked, in the row's own root. `item()` and `index()` follow
 * the row.
 * @param options `key` identifies each item and runs untracked; `fallback` is shown while the list
 * is empty.
 * @returns Accessor of the mapped rows, in the order of the input.
 * @throws Nothing itself. Reading the accessor rethrows what `map`, `key` or a row cleanup threw;
 * several errors at once arrive as one `AggregateError`.
 * @example
 * import { createRoot, mapArray, useSignal } from "@shadow-js/core";
 *
 * createRoot(() => {
 *   const [todos] = useSignal([{ id: 1, title: "Write docs" }]);
 *   const rows = mapArray(todos, (todo) => `#${todo().id} ${todo().title}`, {
 *     key: (todo) => todo.id,
 *   });
 *   console.log(rows()); // ["#1 Write docs"]
 * });
 * @see indexArray
 * @since 1.0.0
 */
export function mapArray<T, U>(
  list: ListSource<T>,
  map: (item: () => T, index: () => number) => U,
  options: { key: (item: T) => unknown; fallback?: () => U },
): Accessor<U[]>;
export function mapArray<T, U>(
  list: ListSource<T>,
  map: (item: T | (() => T), index: () => number) => U,
  options?: { key?: ((item: T) => unknown) | undefined; fallback?: (() => U) | undefined },
): Accessor<U[]> {
  const keyOf = options?.key;
  return listRows(
    list,
    keyOf === undefined
      ? { keyOf: (item: T) => item, distinct: false }
      : { keyOf: (item: T) => keyOf(item), distinct: true },
    keyOf === undefined
      ? (row: Row<T, U>) => map(row.value, () => row.readIndex())
      : (row: Row<T, U>) =>
          map(
            () => row.readItem(),
            () => row.readIndex(),
          ),
    options?.fallback,
  );
}

/**
 * Maps each position of a list to a row. Rows are created and removed only when the length
 * changes; the row at position `i` stays, and its `item()` accessor follows the value at `i`.
 *
 * @param list Source list. `null`, `undefined` and `false` are an empty list.
 * @param map Runs once per position, untracked, in the row's own root.
 * @param options `fallback` is shown while the list is empty. Undefined: an empty list maps to `[]`.
 * @returns Accessor of the mapped rows, in the order of the input.
 * @throws Nothing itself. Reading the accessor rethrows what `map` or a row cleanup threw; several
 * errors at once arrive as one `AggregateError`.
 * @example
 * import { createRoot, indexArray, useSignal } from "@shadow-js/core";
 *
 * createRoot(() => {
 *   const [values] = useSignal(["a", "b"]);
 *   const cells = indexArray(values, (value, index) => `${index}: ${value()}`);
 *   console.log(cells()); // ["0: a", "1: b"]
 * });
 * @see mapArray
 * @since 1.0.0
 */
export function indexArray<T, U>(
  list: ListSource<T>,
  map: (item: () => T, index: number) => U,
  options?: { fallback?: () => U },
): Accessor<U[]> {
  return listRows(
    list,
    { keyOf: (_item: T, position: number) => position, distinct: false },
    (row: Row<T, U>) => map(() => row.readItem(), row.index),
    options?.fallback,
  );
}

/**
 * The shared engine. The memo tracks `list()` and reconciles the previous rows against the new
 * items; each row is a child of a private holder owner, so the memo's own recomputation never
 * disposes rows, and disposing the list's owner disposes the holder with every row in it.
 */
function listRows<T, U>(
  list: ListSource<T>,
  keying: Keying<T>,
  build: (row: Row<T, U>) => U,
  fallback: (() => U) | undefined,
): Accessor<U[]> {
  const holder = new Owner(getOwner());
  onCleanup(() => {
    disposeOwner(holder);
  });
  let rows: Row<T, U>[] = [];
  let emptyFallback: Fallback<U> | undefined;
  return useMemo<U[]>(
    () => {
      // Reading the list's contents is tracked, so a store array (proxy) updates the list when an
      // item is pushed, removed or replaced; store arrays answer TRACK_ARRAY with one shared
      // element notifier instead of a signal per index.
      const source = listItems(list());
      const snapshot = (source as { readonly [TRACK_ARRAY]?: readonly T[] })[TRACK_ARRAY];
      const items: readonly T[] =
        snapshot !== undefined
          ? snapshot
          : Array.isArray(source)
            ? (Array.prototype.slice.call(source) as readonly T[])
            : source;
      const n = items.length;
      const previousRows = rows;
      const previousFallback = emptyFallback;
      const prevLen = previousRows.length;

      // Keyed/unkeyed keys + duplicate flags computed flat (zero Entry/Staged objects per item).
      const keys = n > 0 ? new Array<unknown>(n) : undefined;
      const dups = n > 0 && keying.distinct ? new Uint8Array(n) : null;
      if (keys !== undefined) {
        untrack(() => {
          const seen = dups !== null ? new Set<unknown>() : null;
          let duplicate = false;
          for (let position = 0; position < n; position += 1) {
            const key = keying.keyOf(items[position] as T, position);
            keys[position] = key;
            if (seen !== null) {
              if (seen.has(key)) {
                (dups as Uint8Array)[position] = 1;
                duplicate = true;
              } else {
                seen.add(key);
              }
            }
          }
          if (__DEV__ && duplicate) warn("EACH_KEY_DUPLICATE");
        });
      }

      // Skip matching completely on initial create (prevLen === 0) and clear (n === 0).
      const reuse = prevLen > 0 && n > 0 ? matchRows(previousRows, keys as unknown[], dups) : null;
      const created: Row<T, U>[] = [];
      const nextRows = new Array<Row<T, U>>(n);
      const out = new Array<U>(n);
      let nextFallback: Fallback<U> | undefined;
      try {
        for (let position = 0; position < n; position += 1) {
          const from = reuse === null ? -1 : (reuse[position] ?? -1);
          const kept = from === -1 ? undefined : previousRows[from];
          if (kept !== undefined) {
            nextRows[position] = kept;
            out[position] = kept.mapped;
            continue;
          }
          const row = openRow(
            holder,
            (keys as unknown[])[position],
            dups === null || dups[position] === 0,
            items[position] as T,
            position,
            build,
          );
          created.push(row);
          nextRows[position] = row;
          out[position] = row.mapped;
        }
        if (n === 0 && fallback !== undefined) {
          nextFallback = previousFallback ?? openFallback(holder, fallback);
        }
      } catch (error) {
        // Nothing above touched the previous state, so only the rows made in this pass go.
        const failures: unknown[] = [];
        for (let i = 0; i < created.length; i += 1) {
          disposeCollecting((created[i] as Row<T, U>).owner, failures);
        }
        if (nextFallback !== undefined && nextFallback !== previousFallback) {
          disposeCollecting(nextFallback.owner, failures);
        }
        throw combineFailures(error, failures);
      }

      // Commit. Writes to retained rows come last, after every creation has succeeded.
      const failures: unknown[] = [];
      rows = nextRows;
      emptyFallback = nextFallback;
      if (prevLen > 0) {
        const kept = reuse !== null ? new Uint8Array(prevLen) : null;
        if (kept !== null && reuse !== null) {
          for (let i = 0; i < n; i += 1) {
            const from = reuse[i] as number;
            if (from !== -1) kept[from] = 1;
          }
        }
        for (let from = 0; from < prevLen; from += 1) {
          if (kept === null || kept[from] !== 1)
            disposeCollecting((previousRows[from] as Row<T, U>).owner, failures);
        }
        if (reuse !== null) {
          for (let position = 0; position < n; position += 1) {
            if ((reuse[position] as number) === -1) continue;
            const row = nextRows[position] as Row<T, U>;
            const item = items[position] as T;
            if (row.index !== position) row.setIndex(position);
            if (!Object.is(row.value, item)) row.setItem(item);
          }
        }
      }
      if (previousFallback !== undefined && previousFallback !== nextFallback) {
        disposeCollecting(previousFallback.owner, failures);
      }
      throwFailures(failures);
      return nextFallback !== undefined ? [nextFallback.value] : out;
    },
    // The row callbacks build children (components, refs, directives): setup may write signals.
    { lazy: true, allowWrites: true },
  );
}

/** Treats `null`, `undefined` and `false` as an empty list. */
function listItems<T>(value: readonly T[] | null | undefined | false): readonly T[] {
  return value === null || value === undefined || value === false ? [] : value;
}

/** Keys compare like `Map` keys: `NaN` matches `NaN`. */
function sameKey(a: unknown, b: unknown): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function canReuse<T, U>(row: Row<T, U> | undefined, key: unknown, first: boolean): boolean {
  return row?.first === true && first && sameKey(row.key, key);
}

/**
 * Pairs each new position with the old row it reuses; -1 means a fresh row is needed. The prefix
 * and suffix runs settle append, prepend, remove and swap at the ends in one step each. The middle
 * is matched through a Map from key to the chain of old positions with that key (earliest first),
 * so the whole pass is linear on average. Iterative throughout.
 */
function matchRows<T, U>(
  old: readonly Row<T, U>[],
  keys: readonly unknown[],
  dups: Uint8Array | null,
): Int32Array {
  const m = old.length;
  const n = keys.length;
  const reuse = new Int32Array(n).fill(-1);
  let start = 0;
  while (
    start < m &&
    start < n &&
    canReuse(old[start], keys[start], dups === null || dups[start] === 0)
  ) {
    reuse[start] = start;
    start += 1;
  }
  let oldEnd = m - 1;
  let newEnd = n - 1;
  while (
    oldEnd >= start &&
    newEnd >= start &&
    canReuse(old[oldEnd], keys[newEnd], dups === null || dups[newEnd] === 0)
  ) {
    reuse[newEnd] = oldEnd;
    oldEnd -= 1;
    newEnd -= 1;
  }
  if (start > oldEnd || start > newEnd) return reuse;

  const heads = new Map<unknown, number>();
  const chain = new Int32Array(m).fill(-1);
  for (let i = oldEnd; i >= start; i -= 1) {
    const row = old[i];
    if (row === undefined || !row.first) continue;
    chain[i] = heads.get(row.key) ?? -1;
    heads.set(row.key, i);
  }
  for (let j = start; j <= newEnd; j += 1) {
    if (dups !== null && dups[j] !== 0) continue;
    const head = heads.get(keys[j]);
    if (head === undefined || head === -1) continue;
    reuse[j] = head;
    heads.set(keys[j], chain[head] ?? -1);
  }
  return reuse;
}

/** Runs `fn` inside a fresh owner attached to `holder`, cleaning up on throw or self-disposal. */
function runOwned<R>(holder: Owner, fn: (owner: Owner) => R): R {
  const owner = new Owner(holder);
  try {
    const value = runInScope({ owner, listener: null }, () => fn(owner));
    if (owner.disposed) {
      disposeOwner(owner);
      owner.runCleanups();
    }
    return value;
  } catch (error) {
    try {
      disposeOwner(owner);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        __DEV__ ? "The root body threw and so did its disposal." : "SHADOW_ROOT_ERRORS",
      );
    }
    throw error;
  }
}

/**
 * Creates one row in its own owner under the holder. The row exists before `build` runs, so a read
 * of `item()` or `index()` during the build sees the final values. The owner is detached from the
 * memo on purpose.
 */
function openRow<T, U>(
  holder: Owner,
  key: unknown,
  first: boolean,
  item: T,
  index: number,
  build: (row: Row<T, U>) => U,
): Row<T, U> {
  const row = new Row<T, U>(key, first, item, index);
  row.mapped = runOwned(holder, (owner) => {
    row.owner = owner;
    return build(row);
  });
  return row;
}

/** Creates the empty-list row in its own owner under the holder. */
function openFallback<U>(holder: Owner, fallback: () => U): Fallback<U> {
  return runOwned(holder, (owner) => ({ value: fallback(), owner }));
}

/** Disposes one row owner. A throwing cleanup is collected so that the other rows still go. */
function disposeCollecting(owner: Owner | null, failures: unknown[]): void {
  if (owner === null) return;
  try {
    disposeOwner(owner);
  } catch (error) {
    failures.push(error);
  }
}

function combineFailures(primary: unknown, failures: readonly unknown[]): unknown {
  if (failures.length === 0) return primary;
  return new AggregateError(
    [primary, ...failures],
    __DEV__ ? "Several errors were thrown while mapping a list." : "SHADOW_MAP_ERRORS",
  );
}

/** Rethrows the one disposal failure, or all of them together. */
function throwFailures(failures: readonly unknown[]): void {
  if (failures.length === 0) return;
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(
    failures,
    __DEV__
      ? "Several errors were thrown while disposing list rows."
      : "SHADOW_LIST_DISPOSE_ERRORS",
  );
}
