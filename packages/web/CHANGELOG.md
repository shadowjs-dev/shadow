# Changelog

## 1.4.1

### Changed

- Released at 1.4.1 with the other packages. No change to this package.

## 1.4.0

### Changed

- `hydrate()` leaves the content of a region where the server put it when the region is alone at the end of its parent (list rows, the text of a cell) instead of taking it out and putting it back: hydrating 1,000 table rows takes 23% to 29% less time in Chromium.
- Inserting one value or a flat list allocates no work arrays.
- Server renders: a dynamic value that is not a list allocates nothing of its own, text with nothing to escape is passed on two to three times faster, and only the start of a URL is examined for a script scheme.

### Security

- Server markup: a style value can no longer end its own declaration with a comment, a line break in a string, or a quote or parenthesis inside an unquoted `url(...)` (`[SSR-CSS-1]`).
- `data: text/html` (with spaces after `data:`) is refused in URL attributes like `data:text/html`, on the server and in the browser (`[SSR-URL-1]`).

### Fixed

- `renderToStream`: a component that `lazy()` is still loading streams in. The stream ended with `UNSERIALIZABLE_VALUE`, because the loaded component was put in the data (`[STM-LAZY-1]`).
- `renderToStream`: a resource that fails no longer makes slower boundaries give up (`[STM-FAIL-1]`, `[STM-FAIL-2]`).
- `renderToStream`: an error in a late boundary inside an `ErrorBoundary`, or with `onUncaughtError` set, leaves that boundary's fallback and the rest of the page arrives. It ended the stream (`[STM-ERR-1]`, `[STM-ERR-2]`). Sinks of `StreamContext` can have a `fail` method for it.
- `<Activity>`: a `display` that changed while the content was hidden is kept when it is shown, and scroll offsets are read before anything is hidden, with one layout instead of one for each element (`[ACT-12]`, `[ACT-13]`).
- `<Dynamic>` writes the attribute names of SVG elements on the server as in the browser (`stroke-width`, not `strokewidth`) (`[SSR-DYN-1]`).
- `<select defaultValue>`: options that change after the user picked no longer bring the default back. `setSelectValue` has an optional third argument for it (`[CMP-AUD-06]`).
- `classList`: a class that two keys list stays while one of them is on (`[CLS-14]`).
- `hydrate()` in development no longer reports a text mismatch for a carriage return, which the HTML parser turns into a line feed (`[HYD-TXT-20]`).

## 1.3.0

### Changed

- `insert` and DOM reconciliation: sole-element `textContent` fast path, private symbol tail tracking, fast clear (`textContent = ""`) and pure-insertion paths, `Int32Array` LIS marking, and direct computation binding without intermediate closure slots.
- Faster template cloning, `className` falsy fast path, and destructured early-event capture.

### Fixed

- `spread`: accepts `{ current }` ref objects in addition to ref callbacks, resetting `.current` to `null` on swap or owner disposal.
- `<Suspense>`: direct control-flow children stay active while the fallback is shown (`G-013`).

## 1.2.0

### Changed

- Development warnings of the DOM runtime (`warnOnce` of `@shadow-js/web/extend`) go through core's diagnostics channel: they continue with the owner path and the address of the code's section on the diagnostics page, they are reported once per place, `subscribeDiagnostics` of `@shadow-js/core/extend` hears them, and `resetWarningDedupe` forgets them. In development builds a component's owner carries the component's name, which is what the owner path shows.
- The hydration warnings (`HYDRATION_KEY_MISS`, `HYDRATION_MISMATCH`, `HYDRATION_TEXT_MISMATCH`), `PORTAL_TARGET_MISSING` and `HEAD_OUTSIDE_OWNER` go through the same channel. They are still reported every time they happen (each names one event), and their first line is unchanged; the lines after it give the owner path and the page.
- The early event capture script also records where each event started (55 more bytes in the inline script).

### Fixed

- A click or an input made before hydration inside a shadow root is replayed. The platform clears `event.target` once the dispatch of an event from a shadow tree is over, so the replay had nowhere to send it.
- A delegated handler's `currentTarget` is a plain value, not a getter made for each handler on the path.

## 1.1.2

### Changed

- The README starts with the ShadowJS banner, so the package page on npm shows it (the other packages already had it).

## 1.1.1

### Changed

- Released at 1.1.1 with the other packages. No change to this package.

## 1.1.0

### Changed

- Released at 1.1.0 with the other packages. No change to this package.

## 1.0.6

### Fixed

- A `<select value={...}>` takes its value again when the options inside it change. Options that a `<For>`, a `<Show>` or an `<optgroup>` adds or replaces after the value was set no longer leave the browser's first option selected; this holds for a value that changes before the options exist and for the array of a `multiple` select.

## 1.0.5

### Fixed

- A style array skips `null`, `undefined` and `false` values like the server does, so an earlier entry's property is no longer removed on the client.
- When `render()` or `hydrate()` throws during its first flush, the root, its effects and (for `render`) its partial DOM are torn down and the error is rethrown; `hydrate` keeps the server markup.
- `value` on `progress`, `meter` and `li` is written as an attribute through `spread`, so `undefined` leaves no `value="0"` and matches the server.

## 1.0.4

### Fixed

- Smaller bundles with the same behavior.
- A keyed list reorder no longer drops the focus in WebKit. Safari has no `moveBefore`, so moving a row with `insertBefore` blurred an input inside it. When the list is reordered without `moveBefore`, the focused element is now focused again after the move, without scrolling. The same applies when a `Portal` moves its content to a new mount.

## 1.0.3

### Fixed

- `ViewTransition` applies its name and class again when its content changes (a `Show` that opens, a fallback replaced by content), not only when `name` or `class` change.
- `insert` reads the children of a `DocumentFragment` once, so an array or accessor that holds the same fragment keeps its nodes when it runs again.
- `className`, `classList` and `style` call accessors (as array items, object values, style values and nested accessors) like the server does, so `["a", () => "b"]` is `a b` on both sides.
- `Portal` builds its children once and moves the same nodes and effects when a reactive `mount` changes, so an input keeps its text and a component is not disposed and rebuilt (`moveRegion` is added to `@shadow-js/web/extend`).
- `ssrElement` writes the extra line break after `<pre>` and `<listing>` (as it already did for `<textarea>`) when the content starts with one, so the parser does not drop it.
- Boolean attributes written from a props object (`spread`, `element`) follow the rule the server uses: `disabled: 0`, `hidden: ""` or `required: NaN` write no attribute, so hydration no longer gives a disabled button the server did not render (`hidden="until-found"` stays a keyword).
- A `<select>` driven by `spread` keeps its `value` when its `children` options change: the value is applied again after each commit of the options, as the compiled path does.
- `<Dynamic component="select" value={...}>` selects its value once its options exist and again whenever new options replace the old ones; it used to show the first option.
- Client bundles that use `Portal` no longer carry the server markup writer, and props spreads and `Dynamic` are smaller.

## 1.0.2

### Fixed

- Dynamic children of `<style>` and `<script>` are written as text on the server, not entity-escaped (`a > b` stays `a > b`), and a closing tag of the element in the text (`</style`, `</script`, and `<!--` in a script) is made harmless as `<\/style`. `<style>`, `<script>`, `<title>` and `<textarea>` get no `<!--[-->` markers inside them, from compiled code, `element()` and `Dynamic` alike, and hydration adopts their text. `@shadow-js/web/server` exports `ssrRawText` for the compiled output.
- `classList` switches on class names that `Object.prototype` also has (`constructor`, `toString`), which were skipped before.
- `element()` calls its `ref` untracked, so a signal read in the ref no longer re-runs the code that created the element.
- A delegated `[handler, undefined]` tuple receives `(undefined, event)`, as the native binding does.
- A `Portal` whose mount is missing while the page hydrates removes the server block it adopted instead of leaving it in the body.
- `setAttribute`, `setAttributeNS` and `spread` no longer write `on*` attributes from strings (a spread of untrusted keys could add `onclick="..."`); the server already dropped them.
- Server `hidden="until-found"` is written as the keyword instead of a bare `hidden`.
- A `<textarea>` given its text as children keeps a leading line break on the server.
- `timeoutMs` of `renderToStream` and `renderToStringAsync` is clamped to the timer range, so `Number.MAX_SAFE_INTEGER` no longer expires after one millisecond.
- `preinit` and `preinitModule` skip a script with the same `src` and `type` that is already anywhere in the document, not only in the head with the same attributes.
- The early event capture script keeps at most 100 events.
- `Dynamic` creates every SVG-only tag the compiler knows (`image`, `foreignObject`, `animate*`, the `fe*` filter primitives, `clipPath`, `mask`, `pattern`, `marker`, `symbol`, `use`, `textPath`, `tspan`, the gradients, `stop`, `filter`, `desc`, `metadata`, `view`, `switch`, ...) in the SVG namespace, in any letter case.
- The client `style()` accepts an array of strings and objects, written in order with a later declaration winning, as `ssrStyle` does; the `style` JSX prop type accepts it too.
- Replaying a click captured before hydration runs the page's handlers without the browser's default action, so a link is no longer followed a second time.
- Several `insert()` regions without an anchor on one parent keep the order of the calls: a reactive region created right where the previous one ends gives that one an empty Text node as its anchor (removed when that region is disposed), so a sibling that replaces its nodes no longer sends the content of an empty region after it to the end of the parent.
- `Dynamic` creates MathML names (`math`, `mi`, `mfrac`, `semantics`, `annotation-xml`, ...) in the MathML namespace, and any SVG-only name in the SVG namespace exactly as the caller wrote it: it no longer derives the canonical case of a name written in the wrong case (`clippath` makes an element named `clippath`, not a `clipPath`). The namespace comes from a name pattern that answers the same in every DOM and parses no HTML. Development builds warn once per name with the new code `DYNAMIC_SVG_CASE`, which names the canonical spelling; `warnOnce` takes an optional `key` for a warning that is once per key instead of once per code.
- `srcdoc` is no longer treated as a URL: it is an HTML document, an HTML sink with the trust of `innerHTML`, written as it is (client and server) with no scheme check. Development builds warn once with the new code `SRCDOC_DYNAMIC` (see the `sandbox` attribute) when a computed value is written to it.
- Hydrating a `Dynamic` `title` or `style` inside an `<svg>` adopts the server text instead of adding it a second time (`<title>HiHi</title>`): the server writes such a tag without region markers because `Dynamic` does not know its parent, so `takeRegion` adopts the content of a `title`, `style`, `script` or `textarea` in whichever namespace the page parsed it. `Dynamic` also creates the SVG 2 `discard` element in the SVG namespace.

## 1.0.1

### Changed

- Released at 1.0.1 with the other packages, which share one version. No change to this package.

## 1.0.0

### Added

- DOM rendering, event bindings, reactive properties and composable control-flow components.
- Server rendering, streaming, hydration, serialization and document head management.
- Hydration preserves spread child nodes and static NoHydration regions.
- Fresh client roots mounted during hydration preserve the enclosing root's server nodes and key sequence.
- Streaming SSR releases abort listeners and timers, prevents rendering after cancellation, respects pre-aborted signals and keeps callbacks untracked.
- Held shells stop at exactly ten passes; every pass is disposed even when another pass's cleanup throws.
