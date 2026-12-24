import { flushSync, useSignal } from "@shadow-js/core";
import { createComponent, hydrate, render } from "@shadow-js/web";
import { renderToString, renderToStringAsync } from "@shadow-js/web/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { load } from "./support/compile";

type View = (props: Record<string, unknown>) => unknown;

const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

/** An app whose `View` returns a condition, below a context provider. */
function source(view: string): string {
  return `
import { createContext, useContext, useResource } from "@shadow-js/core";
import { Suspense } from "@shadow-js/web";
const Theme = createContext("none");
const Leaf = (props) => <b>{useContext(Theme)}{props.text}</b>;
${view}
export const App = (props) => (
  <Theme.Provider value="dark"><View on={props.on} load={props.load} /></Theme.Provider>
);
export const Waiting = (props) => (
  <main><Theme.Provider value="dark"><Suspense fallback={<i>wait</i>}><View load={props.load} /></Suspense></Theme.Provider></main>
);`;
}

const FORMS: ReadonlyArray<readonly [string, string]> = [
  ["a prop", "const View = (props) => props.on ? <Leaf /> : <i>off</i>;"],
  ["a destructured prop", "const View = ({ on }) => on ? <Leaf /> : <i>off</i>;"],
  [
    "a derived constant",
    "function View(props) { const on = props.on; return on ? <Leaf /> : <i>off</i>; }",
  ],
  [
    "a value from a hook",
    "function View(props) { const dark = useContext(Theme) === 'dark'; return dark && props.on ? <Leaf /> : <i>off</i>; }",
  ],
  ["a logical and", "function View(props) { return props.on && <Leaf />; }"],
];

const text = (host: Element): string => host.textContent ?? "";

describe("[WEB-LIVE-01] a component that returns a condition keeps the context above it", () => {
  for (const [name, view] of FORMS) {
    it(`${name}: rendered, updated, on the server and hydrated`, async () => {
      const dom = await load<{ App: View }>(source(view), "dom");
      const ssr = await load<{ App: View }>(source(view), "ssr");
      const off = name === "a logical and" ? "" : "off";
      const [on, setOn] = useSignal(true);
      const props = {
        get on() {
          return on();
        },
      };

      const host = document.createElement("div");
      const dispose = render(() => createComponent(dom.App, props), host);
      expect(text(host)).toBe("dark");
      flushSync(() => setOn(false));
      expect(text(host)).toBe(off);
      flushSync(() => setOn(true));
      expect(text(host)).toBe("dark");
      dispose();

      const served = document.createElement("div");
      hosts.push(served);
      document.body.append(served);
      served.innerHTML = renderToString(() => createComponent(ssr.App, { on: true }));
      expect(text(served)).toBe("dark");
      const leaf = served.querySelector("b");
      const stop = hydrate(() => createComponent(dom.App, props), served);
      flushSync();
      expect(served.querySelector("b")).toBe(leaf);
      flushSync(() => setOn(false));
      expect(text(served)).toBe(off);
      flushSync(() => setOn(true));
      expect(text(served)).toBe("dark");
      stop();
    });
  }
});

describe("[WEB-LIVE-02] a condition on a resource the component made itself", () => {
  const view = `function View(props) {
    const user = useResource(() => props.load());
    return user() ? <Leaf text={user()} /> : <i>none</i>;
  }`;

  it("is waited for on the server, fetched once, and keeps the context", async () => {
    const { Waiting } = await load<{ Waiting: View }>(source(view), "ssr");
    const fetcher = vi.fn(() => Promise.resolve(" ada"));
    const { html } = await renderToStringAsync(() => createComponent(Waiting, { load: fetcher }));
    const host = document.createElement("div");
    host.innerHTML = html;
    expect(text(host)).toBe("dark ada");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("shows the fallback, then the branch, in the browser", async () => {
    const { Waiting } = await load<{ Waiting: View }>(source(view), "dom");
    let open: (value: string) => void = () => undefined;
    const fetcher = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          open = resolve;
        }),
    );
    const host = document.createElement("div");
    const dispose = render(() => createComponent(Waiting, { load: fetcher }), host);
    flushSync();
    expect(text(host)).toBe("wait");
    open(" ada");
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    flushSync();
    expect(text(host)).toBe("dark ada");
    expect(fetcher).toHaveBeenCalledTimes(1);
    dispose();
  });
});
