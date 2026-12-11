import { isTracking } from "../extend";
import {
  deleteRaw,
  isReservedKey,
  isWrappable,
  nodeOf,
  RAW,
  trackElements,
  trackKeys,
  trackProperty,
  writeRaw,
} from "./nodes";

/** Internal protocol shared with `list.ts` (zero cross-module import) for bulk array reads. */
const TRACK_ARRAY = Symbol.for("shadow.array");

/**
 * One `setStore` call. Drafts made for it are cached here, so a draft object keeps its identity
 * inside the update, and they stop accepting writes when the call returns.
 */
export class Transaction {
  readonly label: string;
  open: boolean;
  readonly drafts: Map<object, object>;
  readonly handler: ProxyHandler<object>;

  constructor(label: string) {
    this.label = label;
    this.open = true;
    this.drafts = new Map();
    this.handler = draftHandler(this);
  }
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
function readProp(
  target: object,
  key: string,
  receiver: object | undefined,
  wrap: (raw: object) => object,
): unknown {
  const value: unknown =
    receiver !== undefined ? Reflect.get(target, key, receiver) : Reflect.get(target, key);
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
function describeChild(
  target: object,
  key: string | symbol,
  wrap: (raw: object) => object,
): PropertyDescriptor | undefined {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined || typeof key === "symbol") return descriptor;
  // Only a property that can never change must report its own value (a proxy invariant). One that is
  // sealed but writable reports the view, as reading it does: the raw object would let a caller change
  // the store with no notification.
  if (descriptor.configurable === false && descriptor.writable !== true) return descriptor;
  const value: unknown = descriptor.value;
  if (!isWrappable(value)) return descriptor;
  return { ...descriptor, value: wrap(value) };
}

/** `__proto__` is only reachable through the prototype chain, so the store never exposes it. */
function hidesPrototype(target: object, key: string): boolean {
  return key === "__proto__" && !Object.hasOwn(target, key);
}

/** Read-only handler: every read subscribes the running computation to the property it touches. */
const READ_HANDLER: ProxyHandler<object> = {
  get(target, key, receiver) {
    if (typeof key === "symbol") {
      if (key === TRACK_ARRAY && Array.isArray(target) && !Object.isFrozen(target)) {
        if (isTracking()) trackElements(nodeOf(target));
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
    if (isTracking()) trackProperty(nodeOf(target), key);
    return readProp(target, key, receiver, readProxyOf);
  },
  has(target, key) {
    if (typeof key !== "symbol" && isTracking()) trackProperty(nodeOf(target), key);
    return Reflect.has(target, key);
  },
  ownKeys(target) {
    if (isTracking()) trackKeys(nodeOf(target));
    return Reflect.ownKeys(target);
  },
  getOwnPropertyDescriptor(target, key) {
    return describeChild(target, key, readProxyOf);
  },
  set(_target, key) {
    throw readOnly(key);
  },
  deleteProperty(_target, key) {
    throw readOnly(key);
  },
  defineProperty(_target, key) {
    throw readOnly(key);
  },
  setPrototypeOf() {
    throw readOnly("[[Prototype]]");
  },
  preventExtensions() {
    throw readOnly("[[Extensible]]");
  },
};

/** Draft handler for one transaction: writes go through the notifying helpers. */
function draftHandler(tx: Transaction): ProxyHandler<object> {
  const wrap = (raw: object): object => draftOf(raw, tx);
  /** Throws unless the draft is still inside its update and `key` is a string key. */
  const writable = (key: string | symbol): string => {
    if (!tx.open) {
      throw new TypeError(
        __DEV__
          ? `ShadowStore (${tx.label}): a draft was used after its setStore() call returned; write only inside the update`
          : "SHADOW_STORE_DRAFT_STALE",
      );
    }
    if (typeof key === "symbol") {
      throw new TypeError(
        __DEV__
          ? `ShadowStore (${tx.label}): symbol keys cannot be written`
          : "SHADOW_STORE_SYMBOL_KEY",
      );
    }
    return key;
  };
  return {
    get(target, key) {
      if (typeof key === "symbol") return Reflect.get(target, key);
      if (hidesPrototype(target, key)) return undefined;
      return readProp(target, key, undefined, wrap);
    },
    getOwnPropertyDescriptor(target, key) {
      return describeChild(target, key, wrap);
    },
    set(target, key, value) {
      const name = writable(key);
      if (__DEV__ && isReservedKey(name)) {
        throw new TypeError(
          `ShadowStore (${tx.label}): "${name}" cannot be written; it is a reserved key`,
        );
      }
      writeRaw(target, name, value);
      return true;
    },
    deleteProperty(target, key) {
      return deleteRaw(target, writable(key));
    },
    defineProperty(_target, key) {
      throw new TypeError(
        __DEV__
          ? `ShadowStore (${tx.label}): defineProperty is not supported on drafts; assign the property instead (key "${String(key)}")`
          : "SHADOW_STORE_DEFINE_PROPERTY",
      );
    },
    setPrototypeOf() {
      throw new TypeError(
        __DEV__
          ? `ShadowStore (${tx.label}): drafts cannot change their prototype`
          : "SHADOW_STORE_PROTOTYPE",
      );
    },
    preventExtensions() {
      throw new TypeError(
        __DEV__
          ? `ShadowStore (${tx.label}): drafts cannot be made non-extensible`
          : "SHADOW_STORE_NON_EXTENSIBLE",
      );
    },
  };
}

/** Returns the read-only proxy of a raw object. The same raw object always yields the same proxy. */
export function readProxyOf(raw: object): object {
  const node = nodeOf(raw);
  if (node.proxy === null) {
    const proxy = new Proxy(raw, READ_HANDLER);
    RAW.set(proxy, raw);
    node.proxy = proxy;
  }
  return node.proxy;
}

/** Returns the draft proxy of a raw object for one transaction. */
export function draftOf(raw: object, tx: Transaction): object {
  const existing = tx.drafts.get(raw);
  if (existing !== undefined) return existing;
  const proxy = new Proxy(raw, tx.handler);
  RAW.set(proxy, raw);
  tx.drafts.set(raw, proxy);
  return proxy;
}
