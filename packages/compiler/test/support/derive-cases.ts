/** A component, the props it is rendered with, and the markup it shows before and after they change. */
export interface DeriveCase {
  /** The invariant the case belongs to. */
  id: string;
  name: string;
  /** A module that exports the component `View`. */
  source: string;
  before: Record<string, unknown>;
  html: string;
  after: Record<string, unknown>;
  later: string;
}

const on = "<b>on</b>";
const off = "<i>off</i>";

export const DERIVE_CASES: readonly DeriveCase[] = [
  {
    id: "DRV-20",
    name: "a destructured prop alone is the condition",
    source: "export function View({ v }) { return v ? <b>on</b> : <i>off</i>; }",
    before: { v: false },
    html: off,
    after: { v: true },
    later: on,
  },
  {
    id: "DRV-20",
    name: "a derived constant alone is the condition",
    source: "export function View(props) { const v = props.v; return v ? <b>on</b> : <i>off</i>; }",
    before: { v: true },
    html: on,
    after: { v: false },
    later: off,
  },
  {
    id: "DRV-20",
    name: "a destructured prop alone is the left side of &&",
    source: "export function View({ v }) { return v && <b>on</b>; }",
    before: { v: null },
    html: "",
    after: { v: 1 },
    later: on,
  },
  {
    id: "DRV-20",
    name: "a constant that is only another name for a derived one",
    source:
      'export function View(props) { const v = props.v; const x = v; const y = x; return <p>{y ? "on" : "off"}</p>; }',
    before: { v: false },
    html: "<p>off</p>",
    after: { v: true },
    later: "<p>on</p>",
  },
  {
    id: "DRV-20",
    name: "a constant that only a returned branch reads outside JSX",
    source:
      "export function View(props) { const v = props.v; const w = props.w; return v ? w : <i>off</i>; }",
    before: { v: true, w: "one" },
    html: "one",
    after: { v: true, w: "two" },
    later: "two",
  },
  {
    id: "DRV-21",
    name: "a default that is a sibling prop",
    source: "export const View = ({ size, width = size }) => { return <i>{width + 1}</i>; };",
    before: { size: 2 },
    html: "<i>3</i>",
    after: { size: 5 },
    later: "<i>6</i>",
  },
  {
    id: "DRV-21",
    name: "a default computed from a sibling prop",
    source: `export const View = ({ id, labelId = \`\${id}-label\` }) => <p id={labelId}>x</p>;`,
    before: { id: "a" },
    html: '<p id="a-label">x</p>',
    after: { id: "b" },
    later: '<p id="b-label">x</p>',
  },
  {
    id: "DRV-21",
    name: "a default that is a derived constant",
    source:
      "export function View(props) { const base = props.a * 2; const { w = base } = props; return <p>{base} {w * 2}</p>; }",
    before: { a: 1 },
    html: "<p>2 4</p>",
    after: { a: 3 },
    later: "<p>6 12</p>",
  },
  {
    id: "DRV-21",
    name: "a parameter default reads the module's name, not the constant of the body",
    source: `const label = "outer"; export function View({ text = label, n }) { const label = \`in-\${n}\`; return <p>{text} {label}</p>; }`,
    before: { n: 1 },
    html: "<p>outer in-1</p>",
    after: { n: 2 },
    later: "<p>outer in-2</p>",
  },
  {
    id: "DRV-21",
    name: "a default of a pattern inside a callback reads a derived constant",
    source:
      "export function View(props) { const base = props.a * 2; return <p>{props.items.map(({ w = base }) => w).join()}</p>; }",
    before: { a: 1, items: [{ w: 9 }, {}] },
    html: "<p>9,2</p>",
    after: { a: 4, items: [{}, { w: 1 }] },
    later: "<p>8,1</p>",
  },
  {
    id: "DRV-22",
    name: "a concise arrow that returns a condition",
    source: "export const View = ({ n }) => n > 0 ? <b>on</b> : <i>off</i>;",
    before: { n: 0 },
    html: off,
    after: { n: 1 },
    later: on,
  },
  {
    id: "DRV-22",
    name: "a concise arrow that returns &&",
    source: "export const View = ({ n }) => n > 0 && <b>{n}</b>;",
    before: { n: 1 },
    html: "<b>1</b>",
    after: { n: 2 },
    later: "<b>2</b>",
  },
  {
    id: "DRV-22",
    name: "a concise arrow whose condition starts and ends with a prop",
    source: "export const View = ({ v, w = <i>off</i> }) => v ? <b>on</b> : w;",
    before: { v: true },
    html: on,
    after: { v: false },
    later: off,
  },
  {
    id: "DRV-22",
    name: "a parenthesized concise arrow",
    source: "export const View = ({ n }) => (n ? <b>on</b> : <i>off</i>);",
    before: { n: 0 },
    html: off,
    after: { n: 1 },
    later: on,
  },
  {
    id: "DRV-23",
    name: "the fields and computed keys of a class",
    source: `export function View(props) { const n = props.n; const k = props.k; const make = () => { class Box { v = n; [k] = n * 2; static s = n + 1; } return [new Box(), Box.s]; }; return <p>{(() => { const [box, s] = make(); return \`\${box.v},\${box[k]},\${s}\`; })()}</p>; }`,
    before: { n: 1, k: "a" },
    html: "<p>1,2,2</p>",
    after: { n: 3, k: "b" },
    later: "<p>3,6,4</p>",
  },
  {
    id: "DRV-23",
    name: "a class that extends a derived constant",
    source:
      "export function View(props) { const Base = props.base; const name = () => { class Box extends Base {} return new Box().name; }; return <p>{name()}</p>; }",
    before: {
      base: class {
        name = "one";
      },
    },
    html: "<p>one</p>",
    after: {
      base: class {
        name = "two";
      },
    },
    later: "<p>two</p>",
  },
  {
    id: "DRV-24",
    name: "a class expression that has the name of a constant",
    source:
      "export function View(props) { const A = props.a; const X = class A { static me() { return A === X; } }; return <p>{String(X.me())} {A}</p>; }",
    before: { a: "x" },
    html: "<p>true x</p>",
    after: { a: "x" },
    later: "<p>true x</p>",
  },
  {
    id: "DRV-25",
    name: "names of the module that look like the ones the pass declares",
    source:
      'const _$v = "v"; const _$props = "p"; const _$derived = "d"; export const View = ({ a = _$v, b = _$props, c = _$derived, n }) => <p>{a}{b}{c}{n}</p>;',
    before: { n: 1 },
    html: "<p>vpd1</p>",
    after: { n: 2, a: "A" },
    later: "<p>Apd2</p>",
  },
  {
    id: "DRV-26",
    name: "a component declared inside a derived constant",
    source:
      "export function View(props) { const rows = props.items.map((item) => { const Row = ({ t }) => <b>{t}{props.end}</b>; return <Row t={item} />; }); return <p>{rows}</p>; }",
    before: { items: ["a", "b"], end: "." },
    html: "<p><b>a.</b><b>b.</b></p>",
    after: { items: ["c"], end: "!" },
    later: "<p><b>c!</b></p>",
  },
  {
    id: "DRV-26",
    name: "a component inside a derived constant reads a constant of the outer one",
    source:
      "export function View(props) { const end = props.end; const rows = props.items.map((item) => { const Row = ({ t, u = end }) => { const both = t + u; return <b>{both}</b>; }; return <Row t={item} />; }); return <p>{rows}</p>; }",
    before: { items: ["a"], end: "." },
    html: "<p><b>a.</b></p>",
    after: { items: ["a", "b"], end: "?" },
    later: "<p><b>a?</b><b>b?</b></p>",
  },
  {
    id: "DRV-26",
    name: "a component inside the default of a prop",
    source:
      "export const View = ({ n, render = () => { const Inner = ({ m }) => m > 1 ? <b>{m}</b> : <i>{n}</i>; return <Inner m={n} />; } }) => <p>{render()}</p>;",
    before: { n: 1 },
    html: "<p><i>1</i></p>",
    after: { n: 2 },
    later: "<p><b>2</b></p>",
  },
];
