import {
  deleteRaw,
  describeChild,
  hidesPrototype,
  isReservedKey,
  RAW,
  readProp,
  writeRaw,
} from "./nodes";

/**
 * One `setStore` call. Drafts made for it are cached here, so a draft object keeps its identity
 * inside the update, and they stop accepting writes when the call returns.
 */
export class Transaction {
  readonly label: string;
  open = true;
  readonly drafts: Map<object, object> = new Map();
  readonly handler: ProxyHandler<object> = draftHandler(this);

  constructor(label: string) {
    this.label = label;
  }
}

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

/** Returns the draft proxy of a raw object for one transaction. */
export function draftOf(raw: object, tx: Transaction): object {
  const existing = tx.drafts.get(raw);
  if (existing !== undefined) return existing;
  const proxy = new Proxy(raw, tx.handler);
  RAW.set(proxy, raw);
  tx.drafts.set(raw, proxy);
  return proxy;
}
