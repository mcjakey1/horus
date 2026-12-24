// @ts-expect-error: the app's tsconfig carries no node types; vitest runs in node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// `?raw` CSS is empty under vitest, so the file itself is read.
const css: string = readFileSync("src/styles.css", "utf8");

describe("U1 styles", () => {
  it("p6: the value filter covers the Library, Boards, Present and duplicates", () => {
    const rule = css.split("\n").find((l) => l.startsWith("body.value .inbox-plate"))!;
    for (const s of [".inbox-plate img", ".bd-plate img", ".dup-plate img", ".pr-img", "url(#value-filter)"]) expect(rule).toContain(s);
  });
  it("hidden always hides, also after the build has minified the styles", () => {
    expect(css).toMatch(/^\[hidden\] \{ display: none !important; \}/m);
  });

  it("e12: the notice's text scrolls and its Dismiss does not", () => {
    expect(css).toMatch(/\.notice \{[^}]*grid-template-rows: minmax\(0, 1fr\) auto/);
    expect(css).toMatch(/\.notice \[data-body\] \{[^}]*overflow: auto/);
  });
  it("the lightbox bar wraps in its own row at any width, so it never runs over the docked panel", () => {
    expect(css).toMatch(/^\.lightbox \{[^}]*grid-template-rows: minmax\(0, 1fr\) auto;/m);
    expect(css).toMatch(/^\.lb-bar \{[^}]*flex-wrap: wrap;/m);
    expect(css).toMatch(/^\.lb-bar \.lb-hint \{ flex: 1 1 0;/m);
  });
  it("a long board name in the status bar shrinks with an ellipsis, not its Show all button", () => {
    expect(css).toMatch(/\.status \.board-scope \{ flex: 0 9999 auto;/);
    expect(css).toMatch(/\.status \.board-scope b \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; \}/);
  });
});
