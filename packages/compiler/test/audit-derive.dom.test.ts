import { flushSync, useSignal } from "@shadow-js/core";
import { createComponent, render } from "@shadow-js/web";
import { describe, expect, it } from "vitest";
import { DERIVE_CASES } from "./support/derive-cases";
import { load } from "./support/load";

type View = (props: Record<string, unknown>) => unknown;

/** Props that follow a signal, one getter for each name of either state. */
function liveProps(
  state: () => Record<string, unknown>,
  names: readonly string[],
): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const name of names)
    Object.defineProperty(props, name, { enumerable: true, get: () => state()[name] });
  return props;
}

describe("derived constants follow the props they are computed from", () => {
  for (const { id, name, source, before, html, after, later } of DERIVE_CASES) {
    it(`[${id}] ${name}`, async () => {
      const { View } = await load<{ View: View }>(source);
      const [state, setState] = useSignal(before);
      const props = liveProps(state, [...new Set([...Object.keys(before), ...Object.keys(after)])]);
      const host = document.createElement("div");
      const dispose = render(() => createComponent(View, props), host);
      expect(host.innerHTML).toBe(html);
      flushSync(() => setState(() => after));
      expect(host.innerHTML).toBe(later);
      dispose();
    });
  }
});

describe("[CMP-AUD-06] a select's defaultValue is only where it starts", () => {
  const values = (select: HTMLSelectElement): string =>
    Array.from(select.selectedOptions, (option) => option.value).join();

  async function mount(attribute: string): Promise<{
    select: HTMLSelectElement;
    setList: (list: string[]) => void;
    dispose: () => void;
  }> {
    const { View } = await load<{ View: View }>(
      `export const View = (props) => <select ${attribute}>{props.list.map((v) => <option value={v}>{v}</option>)}</select>;`,
    );
    const [list, setList] = useSignal(["a", "b", "c"]);
    const host = document.createElement("div");
    const props = {
      get list() {
        return list();
      },
      start: "b",
      rest: { defaultValue: "b" },
    };
    const dispose = render(() => createComponent(View, props), host);
    return {
      select: host.querySelector("select") as HTMLSelectElement,
      setList: (next) => flushSync(() => setList(next)),
      dispose,
    };
  }

  const pick = (select: HTMLSelectElement, value: string): void => {
    select.value = value;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };

  for (const attribute of ['defaultValue="b"', "defaultValue={props.start}", "{...props.rest}"]) {
    it(`${attribute}: options that arrive later get it, until the user picks`, async () => {
      const { select, setList, dispose } = await mount(attribute);
      expect(values(select)).toBe("b");
      setList(["x", "b"]);
      expect(values(select)).toBe("b");
      pick(select, "x");
      setList(["x", "b", "y"]);
      // The options are new nodes, so the browser shows the first one, which is the pick: the default does not come back.
      expect(values(select)).toBe("x");
      dispose();
    });
  }

  for (const attribute of [
    'value="b"',
    "value={props.start}",
    '{...{ defaultValue: "a", value: "b" }}',
    '{...{ value: "b", defaultValue: "a" }}',
  ]) {
    it(`${attribute}: a value is kept after a pick, as before`, async () => {
      const { select, setList, dispose } = await mount(attribute);
      expect(values(select)).toBe("b");
      pick(select, "c");
      setList(["x", "b", "c"]);
      expect(values(select)).toBe("b");
      dispose();
    });
  }
});
