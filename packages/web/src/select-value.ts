import { keepWatchingCommits } from "./insert";

/** The value each select was last given, which it takes again when its options change (see {@link setSelectValue}). */
const bound = new WeakMap<Node, unknown>();

function reapply(select: Node): void {
  if (bound.has(select)) apply(select as HTMLSelectElement, bound.get(select));
}

/** The user has picked: an initial value is not brought back. */
function release(event: Event): void {
  bound.delete(event.target as Node);
}

/** The string a value assigns to `select.value`, `innerHTML` or `textContent`; null and undefined are empty. @internal */
export function plainText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/**
 * Selects the options a `value` stands for. The compiler calls it for `<select value={...}>`. A
 * single value behaves like `select.value = value` (`null` and `undefined` are the empty string).
 * On a `<select multiple>` an array selects exactly the options whose value it lists and clears
 * the others. The server writes the same state as `selected` on the options (`ssrSelectValue`). The select
 * takes the value again whenever the nodes inside it change (the options of a `<For>`, a `<Show>` or an optgroup), so
 * options that arrive or are replaced after the value keep it selected. An `initial` value (`defaultValue`) is only
 * where the select starts: once the user has picked, a change of the options no longer brings it back.
 *
 * @param select The select element; its options must already be in it.
 * @param value A string or number (written as `String(value)`), or `null`/`undefined` (written as
 * `""`: an option with an empty value is selected, otherwise none). For a `multiple` select, an array of them: `null` and `undefined`
 * entries are skipped. An array on a single select is written as `String(array)`.
 * @param initial `true` for a `defaultValue`. Default: `false`, a value that the select keeps.
 * @example
 * import { setSelectValue } from "@shadow-js/web";
 *
 * const select = document.createElement("select");
 * select.multiple = true;
 * select.append(new Option("A", "a"), new Option("B", "b"), new Option("C", "c"));
 * setSelectValue(select, ["a", "c"]); // A and C selected, B cleared
 * @see ssrSelectValue
 * @since 1.0.0
 */
export function setSelectValue(select: HTMLSelectElement, value: unknown, initial = false): void {
  // Options that arrive or are replaced after this call (a `<For>` inside the select) leave the browser's own pick, the
  // first option: the select takes its value again after each commit to its children, as React's does.
  keepWatchingCommits(select, reapply);
  bound.set(select, value);
  // A pick fires `input` before `change`. In the capture phase, so before a handler of the app that replaces the options.
  select[initial ? "addEventListener" : "removeEventListener"]("input", release, true);
  apply(select, value);
}

function apply(select: HTMLSelectElement, value: unknown): void {
  if (select.multiple && Array.isArray(value)) {
    // The values as strings; null and undefined entries are skipped.
    const wanted = new Set(value.filter((item) => item !== null && item !== undefined).map(String));
    for (const option of select.options) option.selected = wanted.has(option.value);
    return;
  }
  select.value = plainText(value);
}
