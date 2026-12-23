// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { toggleValue, toValue, valueOn } from "./value";
// @ts-expect-error type error without @types/node package (as vite.config.ts)
import { readFileSync } from "node:fs";

afterEach(() => {
  document.body.innerHTML = "";
  document.body.className = "";
});

it("p5: toValue gives each colour its true lightness, and leaves greys and alpha alone", () => {
  const px = Uint8ClampedArray.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 9, 255, 255, 0, 255);
  toValue(px);
  expect([...px]).toEqual([127, 127, 127, 255, 220, 220, 220, 255, 76, 76, 76, 9, 247, 247, 247, 255]);
  // ponytail: 4096 steps are up to 6 levels coarse in the darkest greys; from 32 up they are exact to 1
  for (let v = 32; v < 256; v++) {
    const g = Uint8ClampedArray.of(v, v, v, 255);
    toValue(g);
    expect(Math.abs(g[0] - v)).toBeLessThanOrEqual(1);
  }
});

it("p6: toggleValue flips the one switch, tick box included", () => {
  document.body.innerHTML = `<input type="checkbox" id="value">`;
  const box = document.querySelector<HTMLInputElement>("#value")!;
  const heard = vi.fn();
  box.addEventListener("change", heard);
  toggleValue();
  expect([valueOn(), box.checked, heard.mock.calls.length]).toEqual([true, true, 1]);
  toggleValue();
  expect([valueOn(), box.checked]).toEqual([false, false]);
});

it("p6: every place U2 shows a picture follows body.value through the same filter", () => {
  const css: string = readFileSync("src/styles.css", "utf8");
  const rule = css.split("\n").find((l) => l.startsWith("body.value") && l.includes(".lb-plate"))!;
  expect(rule).toContain("filter: url(#value-filter)");
  for (const s of [".t", ".pk-ex", ".lb-plate", ".cmp-tile"]) expect(rule).toContain(s);
  expect(css).not.toContain("grayscale(");
});
