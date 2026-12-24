import { createComponent, renderToString } from "@shadow-js/web/server";
import { describe, expect, it } from "vitest";
import { CompileError, compile } from "../src/javascript";
import type { RawOptions } from "../src/native/backend";
import { backendOf, native, wasm } from "./native/support/backends";
import { DERIVE_CASES } from "./support/derive-cases";
import { load } from "./support/load";

type View = (props: Record<string, unknown>) => unknown;

/** The markup without what the server adds for hydration. */
function plain(html: string): string {
  return html.replace(/<!--.*?-->/g, "").replace(/ data-hk="[^"]*"/g, "");
}

describe("the server renders derived constants with the same values", () => {
  for (const { id, name, source, before, html, after, later } of DERIVE_CASES) {
    it(`[${id}] ${name}`, async () => {
      const { View } = await load<{ View: View }>(source, "ssr");
      expect(plain(renderToString(() => createComponent(View, before)))).toBe(html);
      expect(plain(renderToString(() => createComponent(View, after)))).toBe(later);
    });
  }
});

const CHILDREN = [
  'export const A = () => <div children="x" />;',
  "export const A = (p) => <div children={p.x} />;",
  'export const A = (p) => <div children="x" {...p} />;',
];

describe("[CMP-AUD-07] a children attribute on an element is refused on both targets", () => {
  for (const source of CHILDREN) {
    for (const generate of ["dom", "ssr"] as const) {
      it(`${generate}: ${source}`, () => {
        expect(() => compile(source, { filename: "a.tsx", generate })).toThrow(
          expect.objectContaining({
            diagnostic: expect.objectContaining({ code: "CHILDREN_ATTRIBUTE" }),
          }),
        );
      });
    }
  }
});

const URLS = [
  'export const A = () => <a href="data: text/html,<b>x</b>">x</a>;',
  'export const A = () => <a href="DATA:&#9; text/html,x">x</a>;',
  'export const A = () => <a href="data:image/png;base64,AA">x</a>;',
];

describe("[CMP-AUD-08] a literal data: URL with spaces before text/html goes through the checked writer", () => {
  it("the markup never holds it, and an image stays in the markup", () => {
    const codes = URLS.map((source) => compile(source, { filename: "a.tsx" }).code);
    expect(codes[0]).toContain('_$setAttribute(_el$, "href"');
    expect(codes[1]).toContain('_$setAttribute(_el$, "href"');
    expect(codes[2]).not.toContain("_$setAttribute");
  });
});

describe("[CMP-AUD-09] the Rust implementations write the same code", () => {
  const inputs = [
    ...DERIVE_CASES.map(({ source }) => source),
    ...CHILDREN,
    ...URLS,
    'export const A = () => <select defaultValue="b"><option value="b">b</option></select>;',
    "export const A = (p) => <select defaultValue={p.v}><option value={p.v}>b</option></select>;",
    'export const A = (p) => <select defaultValue="b" {...p}><option value="b">b</option></select>;',
    'export const A = () => <textarea defaultValue="b" />;',
  ];
  for (const [label, attempt] of [
    ["addon", native],
    ["WebAssembly", wasm],
  ] as const) {
    for (const generate of ["dom", "ssr"] as const) {
      it(`${label}, ${generate}`, () => {
        const backend = backendOf(attempt, label);
        const raw: RawOptions = {
          filename: "a.tsx",
          generate,
          dev: false,
          autoReactive: true,
          hmr: false,
          hydratable: true,
          sourceMap: false,
        };
        for (const input of inputs) {
          const actual = backend.compileSync(input, raw);
          try {
            const expected = compile(input, { filename: "a.tsx", generate });
            expect(actual.code, input).toBe(expected.code);
          } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            expect(actual.errorCode, input).toBe(error.diagnostic.code);
            expect(actual.errorStart, input).toBe(error.diagnostic.start);
          }
        }
      });
    }
  }
});
