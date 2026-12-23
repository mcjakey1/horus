// @ts-expect-error: the app's tsconfig carries no node types; vitest runs in node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// `?raw` CSS is empty under vitest, so the file itself is read.
const css: string = readFileSync("src/styles.css", "utf8");

describe("U1 styles", () => {
  it("p6: the value filter covers the Library, Boards, Present and duplicates", () => {
    const rule = css.split("\n").find((l) => l.startsWith("body.value .inbox-plate"))!;
    for (const s of [".inbox-plate img", ".bd-plate img", ".dup-plate img", "url(#value-filter)"]) expect(rule).toContain(s);
    expect(css).toContain(".present.is-value .pr-img { filter: url(#value-filter); }");
  });
  it("e12: the notice's text scrolls and its Dismiss does not", () => {
    expect(css).toMatch(/\.notice \{[^}]*grid-template-rows: minmax\(0, 1fr\) auto/);
    expect(css).toMatch(/\.notice \[data-body\] \{[^}]*overflow: auto/);
  });
});
