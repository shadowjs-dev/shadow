import { isTracking, notify as notifySource, SignalNode, track } from "../extend";

/** Internal protocol shared with `list.ts` (zero cross-module import) for bulk array reads. */
const TRACK_ARRAY = Symbol.for("shadow.array");

/** Keys that could reach `Object.prototype` if written; they are never stored as own properties. */
const RESERVED_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Tracking state of one plain object or array. Signals are created lazily, on the first read made
 * inside a tracked computation, so untracked data costs one small record per object.
 *
 * It is also the handler of the read-only proxy, so a read finds its state without a lookup: every
 * read subscribes the running computation to the property it touches.
 */
export class NodeState implements ProxyHandler<object> {
  /**
   * One signal per property read in a tracked context, keyed by property name. Up to 8 keys live
   * in a flat `[key, signal, ...]` array (avoiding a 220-byte V8 Map per small record); beyond that
   * it promotes to a Map with periodic unobserved-key sweeps (see `signalFor`).
   */
  signals: Array<string | SignalNode<number>> | Map<string, SignalNode<number>> | null = null;
  /** Notified when a property is added or removed, or an array changes length. */
  keys: SignalNode<number> | null = null;
  /** Notified when any element or length of a tracked array changes (bulk list iteration). */
  elements: SignalNode<number> | null = null;
  /** The read-only proxy for this object, created on first read. */
  proxy: object | null = null;
  /** Reads of this array so far, until `isPlainList` has looked at it: then -1 (plain) or NaN. */
  reads = 0;

  get(target: object, key: string | symbol, receiver: object): unknown {
    if (typeof key === "symbol") {
      if (key === TRACK_ARRAY && Array.isArray(target) && !Object.isFrozen(target)) {
        if (isTracking()) {
          this.elements ??= new SignalNode(0, false);
          track(this.elements);
        }
        const len = target.length;
        const out = new Array<unknown>(len);
        for (let i = 0; i < len; i += 1) {
          const item: unknown = target[i];
          out[i] = isWrappable(item) ? readProxyOf(item) : item;
        }
        return out;
      }
      return Reflect.get(target, key);
    }
    if (hidesPrototype(target, key)) return undefined;
    trackProperty(this, key);
    if (isPlainList(this, target)) {
      const value: unknown = (target as Record<string, unknown>)[key];
      // Frozen since: a proxy must report the very value of a property that can never change.
      return isWrappable(value) && !Object.isFrozen(target) ? readProxyOf(value) : value;
    }
    return readProp(target, key, receiver, readProxyOf);
  }
  has(target: object, key: string | symbol): boolean {
    if (typeof key !== "symbol") trackProperty(this, key);
    return Reflect.has(target, key);
  }
  ownKeys(target: object): Array<string | symbol> {
    this.trackKeys();
    return Reflect.ownKeys(target);
  }
  trackKeys(): void {
    if (isTracking()) {
      this.keys ??= new SignalNode(0, false);
      track(this.keys);
    }
  }
  getOwnPropertyDescriptor(target: object, key: string | symbol): PropertyDescriptor | undefined {
    // `Object.hasOwn` asks here. So does `Object.keys`, once per key, so it is the key set that is tracked and not the key.
    this.trackKeys();
    return describeChild(target, key, readProxyOf);
  }
  set(_target: object, key: string | symbol): never {
    throw readOnly(key);
  }
  deleteProperty(_target: object, key: string | symbol): never {
    throw readOnly(key);
  }
  defineProperty(_target: object, key: string | symbol): never {
    throw readOnly(key);
  }
  setPrototypeOf(): never {
    throw readOnly("[[Prototype]]");
  }
  preventExtensions(): never {
    throw readOnly("[[Extensible]]");
  }
}

/**
 * True for an array whose properties are all ordinary data, which can be read without asking for the
 * descriptor of each one. It looks once, after as many reads as the array is long, so one read of a
 * long list never pays for the whole list. Writes through the store keep an array ordinary.
 */
function isPlainList(node: NodeState, target: object): boolean {
  if (node.reads >= 0 && Array.isArray(target) && ++node.reads > target.length) {
    node.reads =
      Object.getPrototypeOf(target) === Array.prototype &&
      Object.values(Object.getOwnPropertyDescriptors(target)).every((at) => at.writable)
        ? -1
        : Number.NaN;
  }
  return node.reads < 0;
}

/** Raw object -> its tracking state. Keys are the raw data, so nothing is stamped on user objects. */
export const NODES: WeakMap<object, NodeState> = /* @__PURE__ */ new WeakMap();

/** Any store proxy (read-only or draft) -> the raw object it wraps. */
export const RAW: WeakMap<object, object> = /* @__PURE__ */ new WeakMap();

/** True for the keys that must never be written as own properties. */
export function isReservedKey(key: string): boolean {
  return RESERVED_KEYS.has(key);
}

/** True for the values the store wraps: plain objects (null or Object.prototype) and arrays. */
export function isWrappable(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return true;
  if (value === Object.prototype) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Replaces a store proxy by the raw object it wraps; any other value is returned as is. */
export function unwrapValue(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  return RAW.get(value) ?? value;
}

/** True when a store proxy (draft or read-only view) sits anywhere inside the plain data `root`. */
function containsProxy(root: object): boolean {
  const seen = new Set<object>([root]);
  const stack: object[] = [root];
  const check = (member: unknown): boolean => {
    if (typeof member !== "object" || member === null) return false;
    if (RAW.has(member)) return true;
    if (isWrappable(member) && !seen.has(member)) {
      seen.add(member);
      stack.push(member);
    }
    return false;
  };
  for (let current = stack.pop(); current !== undefined; current = stack.pop()) {
    if (Object.values(current).some(check)) return true;
  }
  return false;
}

/**
 * Like {@link unwrapValue}, and also for proxies hidden inside plain data: `draft.todos =
 * draft.todos.filter(...)` assigns an array whose members are drafts, and a draft stored in the
 * data would throw on its next use. Data without proxies is returned as is; otherwise a copy with
 * every proxy replaced by its raw object. Iterative, so nesting depth is not limited by the stack.
 */
export function unwrapDeep(value: unknown): unknown {
  const first = unwrapValue(value);
  if (first !== value || !isWrappable(first) || !containsProxy(first)) return first;
  const copies = new Map<unknown, object>();
  const queue: object[] = [];
  /** What stands for `source` in the copy: a raw object, a copy (filled later, from the queue) or the value itself. */
  const copyOf = (source: unknown): unknown => {
    const raw = unwrapValue(source);
    if (raw !== source || !isWrappable(raw)) return raw;
    let made = copies.get(raw);
    if (made === undefined) {
      made = Array.isArray(raw) ? [] : (Object.create(Object.getPrototypeOf(raw)) as object);
      copies.set(raw, made);
      queue.push(raw);
    }
    return made;
  };
  const rootCopy = copyOf(first);
  for (const source of queue) {
    for (const key of Object.keys(source)) {
      Object.defineProperty(copies.get(source), key, {
        value: copyOf(Reflect.get(source, key)),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return rootCopy;
}

function readOnly(key: string | symbol): TypeError {
  return new TypeError(
    __DEV__
      ? `ShadowStore: the store is read-only; ${typeof key === "symbol" ? key.toString() : `"${key}"`} can only be changed inside setStore((draft) => ...)`
      : "SHADOW_STORE_READ_ONLY",
  );
}

/**
 * Reads `key` on `target` and wraps wrappable own writable values with `wrap`. Primitive reads
 * return immediately after `Reflect.get`, avoiding `Object.hasOwn` and descriptor allocations.
 */
export function readProp(
  target: object,
  key: string,
  receiver: object | undefined,
  wrap: (raw: object) => object,
): unknown {
  const value: unknown = Reflect.get(target, key, receiver ?? target);
  if (!isWrappable(value) || !Object.hasOwn(target, key)) return value;
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
  if (
    descriptor === undefined ||
    (receiver !== undefined && descriptor.get !== undefined) ||
    (descriptor.configurable === false && descriptor.writable === false)
  ) {
    return value;
  }
  return wrap(value);
}

/** Descriptor passthrough that wraps the value the same way `get` does. */
export function describeChild(
  target: object,
  key: string | symbol,
  wrap: (raw: object) => object,
): PropertyDescriptor | undefined {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
  // Only a property that can never change must report its own value (a proxy invariant). One that is
  // sealed but writable reports the view, as reading it does: the raw object would let a caller change
  // the store with no notification.
  if (
    typeof key !== "symbol" &&
    (descriptor?.configurable === true || descriptor?.writable === true) &&
    isWrappable(descriptor.value)
  ) {
    descriptor.value = wrap(descriptor.value);
  }
  return descriptor;
}

/** `__proto__` is only reachable through the prototype chain, so the store never exposes it. */
export function hidesPrototype(target: object, key: string): boolean {
  return key === "__proto__" && !Object.hasOwn(target, key);
}

/** Returns the read-only proxy of a raw object. The same raw object always yields the same proxy. */
export function readProxyOf(raw: object): object {
  const node = nodeOf(raw);
  if (node.proxy === null) {
    const proxy = new Proxy(raw, node);
    RAW.set(proxy, raw);
    node.proxy = proxy;
  }
  return node.proxy;
}

/** Returns the tracking state of `raw`, creating an empty one on first use. */
function nodeOf(raw: object): NodeState {
  let node = NODES.get(raw);
  if (node === undefined) {
    node = new NodeState();
    NODES.set(raw, node);
  }
  return node;
}

/** Flat array length (8 key/signal pairs) above which `signals` promotes to a Map. */
const FLAT_LIMIT = 16;

/** The map size at which the first sweep of unobserved key signals runs. */
const SWEEP_AT = 256;

function notifyKey(node: NodeState, key: string): void {
  const signals = node.signals;
  if (signals === null) return;
  if (Array.isArray(signals)) {
    const at = signals.indexOf(key);
    if (at !== -1) notifySource(signals[at + 1] as SignalNode<number>);
    return;
  }
  const signal = signals.get(key);
  if (signal !== undefined) notifySource(signal);
}

function signalFor(node: NodeState, key: string): SignalNode<number> {
  node.signals ??= [];
  const signals = node.signals;
  if (Array.isArray(signals)) {
    const at = signals.indexOf(key);
    if (at !== -1) return signals[at + 1] as SignalNode<number>;
    const signal = new SignalNode(0, false);
    if (signals.length < FLAT_LIMIT) {
      signals.push(key, signal);
      return signal;
    }
    const map = new Map<string, SignalNode<number>>();
    for (let i = 0; i < signals.length; i += 2) {
      map.set(signals[i] as string, signals[i + 1] as SignalNode<number>);
    }
    map.set(key, signal);
    node.signals = map;
    return signal;
  }
  let signal = signals.get(key);
  if (signal === undefined) {
    // Reading many transient keys (`store.byId[id]` with churning ids) would keep one signal per key
    // for the life of the store. The sweep runs when the map reaches a power of two from SWEEP_AT on,
    // so its cost is amortized O(1) per new key, and the map stays within about twice the number of
    // keys that are observed at that moment (plus SWEEP_AT).
    const size = signals.size;
    if (size >= SWEEP_AT && (size & (size - 1)) === 0) {
      // Safe at any time: a signal carries no value, and the next read of its key makes a fresh one.
      for (const [other, entry] of signals) {
        if ((entry.observers?.length ?? 0) === 0) signals.delete(other);
      }
    }
    signal = new SignalNode(0, false);
    signals.set(key, signal);
  }
  return signal;
}

/** Subscribes the running computation (if any) to one property of the object. */
function trackProperty(node: NodeState, key: string): void {
  if (isTracking()) track(signalFor(node, key));
}

/**
 * Notifies the observers of one signal. The same engine steps as a signal write: mark the
 * observers dirty, then request a flush (which the surrounding batch defers).
 */
function notify(signal: SignalNode<number> | null): void {
  if (signal !== null) notifySource(signal);
}

/** Notifies what depends on one property, and on the key set when `reshaped`; returns the state of `target`. */
function announce(target: object, key: string, reshaped: boolean): NodeState | undefined {
  const node = NODES.get(target);
  if (node !== undefined) {
    notifyKey(node, key);
    if (reshaped) notify(node.keys);
    notify(node.elements);
  }
  return node;
}

function isIndexKey(key: string): boolean {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && String(index) === key;
}

/** Notifies the index signals of an array at or beyond `from` (used when the array shrinks). */
function notifyIndicesFrom(node: NodeState, from: number): void {
  const signals = node.signals;
  if (signals === null) return;
  const hit = (key: string, signal: SignalNode<number>): void => {
    if (isIndexKey(key) && Number(key) >= from) notifySource(signal);
  };
  if (Array.isArray(signals)) {
    for (let i = 0; i < signals.length; i += 2) {
      hit(signals[i] as string, signals[i + 1] as SignalNode<number>);
    }
  } else {
    for (const [key, signal] of signals) hit(key, signal);
  }
}

/**
 * Writes one property of a raw object and notifies exactly what changed: the property's signal,
 * the key set when a property appears, and the length when an array's length moves. An equal
 * value (Object.is) writes nothing. Returns whether anything changed.
 */
export function writeRaw(target: object, key: string, value: unknown): boolean {
  if (isReservedKey(key)) {
    throw new TypeError(
      __DEV__
        ? `ShadowStore: "${key}" cannot be written; it is a reserved key`
        : "SHADOW_STORE_RESERVED_KEY",
    );
  }
  const array = Array.isArray(target);
  const had = Object.hasOwn(target, key);
  // Asked before the value is searched for proxies: data that stays where it is needs no search.
  if (had && Object.is(Reflect.get(target, key), unwrapValue(value))) return false;
  value = unwrapDeep(value);
  const before = array ? (target as unknown[]).length : 0;
  if (!Reflect.set(target, key, value)) {
    throw new TypeError(
      __DEV__
        ? `ShadowStore: property "${key}" is read-only and cannot be written`
        : "SHADOW_STORE_PROP_READ_ONLY",
    );
  }
  const node = announce(target, key, !had);
  const after = array ? (target as unknown[]).length : 0;
  if (node !== undefined && after !== before) {
    notifyKey(node, "length");
    notify(node.keys);
    if (after < before) notifyIndicesFrom(node, after);
  }
  return true;
}

/**
 * Deletes one own property of a raw object and notifies its signal and the key set. A reserved key is
 * refused unless `cleanup` is set: removing an own data property named `__proto__` (it arrived in parsed
 * JSON) cannot reach a prototype, and `reconcile` must be able to clear it like any other stale key.
 */
export function deleteRaw(target: object, key: string, cleanup = false): boolean {
  if (!cleanup && isReservedKey(key)) {
    throw new TypeError(
      __DEV__
        ? `ShadowStore: "${key}" cannot be deleted; it is a reserved key`
        : "SHADOW_STORE_RESERVED_DELETE",
    );
  }
  if (!Object.hasOwn(target, key)) return true;
  if (!Reflect.deleteProperty(target, key)) {
    throw new TypeError(
      __DEV__ ? `ShadowStore: property "${key}" cannot be deleted` : "SHADOW_STORE_DELETE",
    );
  }
  announce(target, key, true);
  return true;
}
