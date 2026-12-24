import { describe, expect, it } from "vitest";
import { isUnsafeUrl } from "../../src/server/attributes";
import { escapeHtml, escape as escapeValue } from "../../src/server/escape";
import { ssrRaw } from "../../src/server/index";

describe("escaping on the server", () => {
  it("[SSR-ESC-1] each of the five characters is escaped wherever it stands, and nothing else changes", () => {
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    for (const [char, entity] of Object.entries(entities)) {
      for (const [before, after] of [
        ["", ""],
        ["a", ""],
        ["", "b"],
        ["مرحبا ", " 🎉"],
        [char, char],
      ] as const) {
        const encode = (text: string): string => (text === char ? entity : text);
        expect(escapeHtml(before + char + after)).toBe(encode(before) + entity + encode(after));
      }
    }
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml("plain \ud800 text;=/`")).toBe("plain \ud800 text;=/`");
  });

  it("[SSR-ESC-2] a value alone and the same value in an array render alike", () => {
    const values = ["<a>", "", 0, 12n, -0, Number.NaN, null, undefined, true, false, ssrRaw("<b>")];
    for (const value of values) {
      expect(escapeValue([value])).toBe(escapeValue(value));
      expect(escapeValue(() => () => value)).toBe(escapeValue(value));
    }
    expect(escapeValue(values)).toBe(values.map((value) => escapeValue(value)).join(""));
    expect(escapeValue([])).toBe("");
    expect(escapeValue([[], ["x", [() => ["<"]]], "y"])).toBe("x&lt;y");
  });

  it("[SSR-ESC-3] only the start of a URL decides, however it is dressed up", () => {
    const pad = "\u0000\u0009\u009f \u00a0";
    for (const url of ["javascript:alert(1)", "vbscript:x", "data:text/html,<b>"]) {
      for (const dressed of [
        url,
        url.toUpperCase(),
        pad + url,
        `${url.slice(0, 3)}\n${url.slice(3)}`,
      ])
        expect(isUnsafeUrl(dressed)).toBe(true);
    }
    for (const url of ["/a?next=javascript:x", "data:text/plain,x", "javascript", "", "https://x/"])
      expect(isUnsafeUrl(url)).toBe(false);
  });
});
