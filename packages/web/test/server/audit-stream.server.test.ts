import { useMemo, useResource } from "@shadow-js/core";
import { describe, expect, it, vi } from "vitest";
import { Dynamic, ErrorBoundary, lazy, Suspense } from "../../src/index";
import {
  createComponent,
  renderToStream,
  renderToString,
  renderToStringAsync,
  ssrAttribute,
  ssrStyle,
} from "../../src/server/index";

/** A promise and the functions that settle it. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const text = (stream: ReadableStream<Uint8Array>): Promise<string> => new Response(stream).text();

/** Shows what `load` resolves to. */
const Show = (props: { load: () => Promise<string>; key?: string }): unknown => {
  const data = useResource(() => props.load(), props.key === undefined ? {} : { key: props.key });
  return data();
};

const boundary = (fallback: string, child: () => unknown): unknown =>
  createComponent(Suspense, {
    fallback,
    get children() {
      return child();
    },
  });

/** The content of the chunk that replaces the fallback of boundary `index`, or undefined when it failed. */
function chunks(html: string): string[] {
  return [
    ...html.matchAll(/<template id="s:[^"]+">(.*?)<\/template><script>\$S\("[^"]+"(,1)?\)/g),
  ].map((match) => (match[2] === undefined ? (match[1] ?? "") : "failed"));
}

describe("renderToStream", () => {
  it("[STM-LAZY-1] a component that lazy() is still loading streams in, and no code is put in the data", async () => {
    const Page = lazy(() => Promise.resolve({ default: () => "page" }));
    const html = await text(
      renderToStream(() => boundary("loading", () => createComponent(Page, {}))),
    );
    expect(chunks(html)).toEqual(["page"]);
    expect(html).not.toContain("data-sh");
  });

  it("[STM-LAZY-2] the data next to a lazy component is still sent", async () => {
    const Page = lazy(() => Promise.resolve({ default: () => "page" }));
    const html = await text(
      renderToStream(() => [
        boundary("loading", () => createComponent(Page, {})),
        boundary("waiting", () =>
          createComponent(Show, { load: () => Promise.resolve("value"), key: "k" }),
        ),
      ]),
    );
    expect(chunks(html).sort()).toEqual(["page", "value"]);
    expect(html).toMatch(/data-sh="0">.*"k:k","value"/);
  });

  it("[STM-FAIL-1] a resource that fails early does not take away a slower one that works", async () => {
    const slow = deferred<string>();
    let failures = 0;
    const failing = (): Promise<string> => {
      failures += 1;
      return Promise.reject(new Error("down"));
    };
    const reading = text(
      renderToStream(() => [
        boundary("a", () => createComponent(Show, { load: () => slow.promise, key: "slow" })),
        boundary("b", () => createComponent(Show, { load: failing, key: "bad" })),
      ]),
    );
    // Several turns pass with only the failure settled.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    slow.resolve("slow value");
    const html = await reading;
    expect(chunks(html)).toEqual(["slow value", "failed"]);
    expect(failures).toBe(1);
  });

  it("[STM-FAIL-2] resources that fail one after the other leave the slower one to finish", async () => {
    const slow = deferred<string>();
    const bad = Array.from({ length: 6 }, () => deferred<string>());
    const reading = text(
      renderToStream(() => [
        boundary("slow", () => createComponent(Show, { load: () => slow.promise, key: "slow" })),
        ...bad.map((entry, index) =>
          boundary(`f${index}`, () =>
            createComponent(Show, { load: () => entry.promise, key: `bad-${index}` }),
          ),
        ),
      ]),
    );
    for (const entry of bad) {
      entry.reject(new Error("down"));
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    }
    slow.resolve("done");
    expect(chunks(await reading)).toEqual(["done", ...bad.map(() => "failed")]);
  });

  it("[STM-FAIL-3] a boundary that starts a new failing load every time it is rendered is given up", async () => {
    let loads = 0;
    const html = await text(
      renderToStream(() =>
        boundary("fallback", () => {
          loads += 1;
          return createComponent(Show, {
            load: () => Promise.reject(new Error("down")),
            key: `random-${loads}`,
          });
        }),
      ),
    );
    expect(chunks(html)).toEqual(["failed"]);
    expect(loads).toBeGreaterThan(2);
    expect(loads).toBeLessThan(1100);
  });

  it.each(["in its setup", "in a memo"])(
    "[STM-ERR-1] an error %s, in a late boundary inside an ErrorBoundary, leaves that fallback and the rest arrives",
    async (where) => {
      const other = deferred<string>();
      const Bad = (): unknown => {
        const data = useResource(() => Promise.resolve("x"), { key: "bad" });
        const broken = (): unknown => {
          if (data() !== undefined) throw new Error("late");
          return "";
        };
        return where === "in a memo" ? useMemo(broken) : broken();
      };
      const onCaughtError = vi.fn();
      const reading = text(
        renderToStream(
          () => [
            createComponent(ErrorBoundary, {
              fallback: "caught",
              get children() {
                return boundary("first", () => createComponent(Bad, {}));
              },
            }),
            boundary("second", () =>
              createComponent(Show, { load: () => other.promise, key: "other" }),
            ),
          ],
          { onCaughtError },
        ),
      );
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      other.resolve("other");
      expect(chunks(await reading)).toEqual(["failed", "other"]);
      expect(onCaughtError.mock.calls.map(([error]) => (error as Error).message)).toEqual(["late"]);
    },
  );

  it("[STM-ERR-2] a late error that no boundary takes goes to onUncaughtError, and ends the stream without it", async () => {
    const Bad = (): unknown => {
      const data = useResource(() => Promise.resolve("x"), { key: "bad" });
      if (data() !== undefined) throw new Error("late");
      return "";
    };
    const app = (): unknown => boundary("first", () => createComponent(Bad, {}));
    const onUncaughtError = vi.fn();
    expect(chunks(await text(renderToStream(app, { onUncaughtError })))).toEqual(["failed"]);
    expect(onUncaughtError).toHaveBeenCalledTimes(1);
    await expect(text(renderToStream(app))).rejects.toThrow("late");
  });
});

describe("renderToStringAsync", () => {
  it("[SSR-INIT-1] a resource with an initial value is fetched once and leaves no unused data", async () => {
    let fetches = 0;
    const App = (): unknown => {
      const data = useResource(
        () => {
          fetches += 1;
          return Promise.resolve("fetched");
        },
        { initialValue: "initial", key: "k" },
      );
      return () => data();
    };
    const result = await renderToStringAsync(() => createComponent(App, {}));
    expect(result).toEqual({ html: "initial", data: {} });
    expect(fetches).toBe(1);
  });

  it("[SSR-INIT-2] deferStream with an initial value does not render the shell over and over", async () => {
    let fetches = 0;
    const App = (): unknown => {
      const data = useResource(
        () => {
          fetches += 1;
          return Promise.resolve("fetched");
        },
        { initialValue: "initial", key: "k", deferStream: true },
      );
      return () => data();
    };
    expect(await text(renderToStream(() => createComponent(App, {})))).toBe("initial");
    expect(fetches).toBe(1);
  });
});

describe("the style guard of server markup", () => {
  it.each([
    ["a comment that hides a quote", "/*'*/;position:fixed;/*'*/"],
    ["a comment that is never closed", "red /* x"],
    ["a line break that ends a string", '"\n;position:fixed;x:"'],
    ["a carriage return that ends a string", "'\r;position:fixed;x:'"],
    ["a form feed that ends a string", "'\f;position:fixed;x:'"],
    ["a quote inside an unquoted url()", "url(x'x);position:fixed;--a:';b:1)"],
    ["a parenthesis inside an unquoted url()", "url(x(x);position:fixed;--a:(b)"],
    ["a space inside an unquoted url()", "url(a 'b);position:fixed;--a:')"],
    ["an address that is never closed, after a declaration's end", "red;url(x"],
    ["a comment that is never closed, after a declaration's end", "red;/* x"],
    ["a comment inside a function whose name only ends in url", "xurl(a/*)"],
    ["an escaped name of url()", "u\\72l(x'x);position:fixed;--a:';b:1)"],
  ])("[SSR-CSS-1] refuses %s", (_name, value) => {
    expect(ssrStyle({ color: value })).toBe("");
  });

  it.each([
    "red",
    "url(a.png)",
    "url( a.png )",
    'url("a;b.png")',
    "url( 'a b.png' )",
    "url(data:image/png;base64,AAAA)",
    "/* note */ red",
    "red /* ; } */",
    '"a \\" b"',
    '"a \\\n b"',
    "calc((1px + 2px) * 3)",
    "calc(var(--space-0\\.5) * (1 + 2))",
    "a\\(b",
    "var(--a, ;)",
    "image-set(url(a.png) 1x, url('b.png') 2x)",
  ])("[SSR-CSS-2] keeps %s", (value) => {
    expect(ssrStyle({ "--x": value })).not.toBe("");
  });
});

describe("the cost of the style guard", () => {
  it.each(["url(", "/*", '"', "'\n", "\\a", "a(", "url( ", "((("])(
    "[SSR-CSS-3] reads a long value of %j once, not once for every part of it",
    (part) => {
      const started = performance.now();
      ssrStyle({ color: part.repeat(200_000) });
      // Reading it once takes milliseconds; once for every part would take minutes.
      expect(performance.now() - started).toBeLessThan(2_000);
    },
  );
});

describe("server attributes", () => {
  it.each([
    "data: text/html,x",
    "data:   TEXT/html,x",
    `data:${" ".repeat(40)}text/html,x`,
    `${" ".repeat(40)}javascript:x`,
    "java\nscript:x",
  ])("[SSR-URL-1] refuses %j", (url) => {
    expect(ssrAttribute("href", url)).toBe("");
  });

  it("[SSR-URL-2] keeps other addresses, however long", () => {
    for (const url of ["data: text/plain,x", "/data: text/html", `/${"a".repeat(5000)}`, "vb"]) {
      expect(ssrAttribute("href", url)).toBe(` href="${url}"`);
    }
  });

  it("[SSR-DYN-1] Dynamic writes the attribute names of an SVG element as the browser render does", () => {
    const html = renderToString(() =>
      createComponent(Dynamic, { component: "circle", strokeWidth: 2, r: 1 } as never),
    );
    expect(html).toContain('stroke-width="2"');
    expect(html).not.toContain("strokewidth");
    const plain = renderToString(() =>
      createComponent(Dynamic, { component: "div", tabIndex: 2 } as never),
    );
    expect(plain).toContain('tabindex="2"');
  });
});
