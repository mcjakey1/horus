// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountWindowedGrid } from "./windowed";

const box = (w: number, h: number) => {
  document.body.innerHTML = `<div id="g"></div>`;
  const g = document.getElementById("g")!;
  Object.defineProperty(g, "clientWidth", { value: w, configurable: true });
  Object.defineProperty(g, "clientHeight", { value: h, configurable: true });
  return g;
};
const tile = (n: number) => {
  const b = document.createElement("button");
  b.className = "t";
  b.innerHTML = `<img alt="">`;
  b.querySelector("img")!.alt = String(n);
  return b;
};
const items = (n: number) => Array.from({ length: n }, (_, i) => i);

afterEach(() => (document.body.innerHTML = ""));

describe("windowed grid", () => {
  it("windowed_grid_bounds_dom: 2,000 items in 800×600 stay under 200 images", () => {
    const g = box(800, 600);
    const grid = mountWindowedGrid(g, { items: items(2000), tile: 100, gap: 8, render: tile });
    expect(g.querySelectorAll("img").length).toBeGreaterThan(0);
    expect(g.querySelectorAll("img").length).toBeLessThanOrEqual(200);
    expect(g.querySelector('[data-i="0"]')).not.toBeNull();
    grid.scrollTo(1500);
    expect(g.querySelector('[data-i="1500"]')).not.toBeNull();
    expect(g.querySelector('[data-i="0"]')).toBeNull();
    expect(g.querySelectorAll("img").length).toBeLessThanOrEqual(200);
    for (const t of g.querySelectorAll("[data-i]")) expect(t.outerHTML).not.toContain("style=");
    grid.destroy();
    expect(g.children).toHaveLength(0);
  });

  it("keeps the nodes it can when the window moves, so a focused tile keeps focus", () => {
    const g = box(800, 600);
    const grid = mountWindowedGrid(g, { items: items(2000), tile: 100, gap: 8, render: tile });
    const t = g.querySelector<HTMLElement>('[data-i="20"]')!;
    t.focus();
    grid.scrollTo(30); // a row or two down: tile 20 is still in the window
    expect(g.querySelector('[data-i="20"]')).toBe(t);
    expect(document.activeElement).toBe(t);
  });

  it("a forced repaint that replaces the focused tile focuses its replacement (Task 8 F3)", () => {
    const g = box(800, 600);
    const grid = mountWindowedGrid(g, { items: items(20), tile: 100, gap: 8, render: tile });
    g.querySelector<HTMLElement>('[data-i="3"]')!.focus();
    grid.update(items(20)); // e.g. a resize: every tile is rebuilt
    expect(document.activeElement).toBe(g.querySelector('[data-i="3"]'));
  });

  it("update renders the new items", () => {
    const g = box(800, 600);
    const grid = mountWindowedGrid(g, { items: items(5), tile: 100, gap: 8, render: tile });
    expect(g.querySelectorAll("[data-i]")).toHaveLength(5);
    grid.update(items(2));
    expect(g.querySelectorAll("[data-i]")).toHaveLength(2);
    grid.update([]);
    expect(g.querySelectorAll("[data-i]")).toHaveLength(0);
  });

  const named = (id: string) => {
    const b = document.createElement("button");
    b.dataset.id = id;
    return b;
  };
  const list = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
  const at = () => (document.activeElement as HTMLElement).dataset.id;

  it("s2: with a key, focus follows the item when an update moves it, even out of the window", () => {
    const g = box(800, 300);
    const all = list(500);
    const grid = mountWindowedGrid(g, { items: all, tile: 100, gap: 8, render: named, key: (x) => x });
    g.querySelector<HTMLElement>('[data-id="r3"]')!.focus();
    grid.update(["r3", ...all.filter((x) => x !== "r3")]);
    expect(at()).toBe("r3");
    grid.update([...all.filter((x) => x !== "r3"), "r3"]); // far below the window
    expect(at()).toBe("r3");
    expect((document.activeElement as HTMLElement).dataset.i).toBe("499");
  });

  it("with a key, a removed item hands focus to its neighbour, the last one included", () => {
    const g = box(800, 600);
    const grid = mountWindowedGrid(g, { items: list(4), tile: 100, gap: 8, render: named, key: (x) => x });
    g.querySelector<HTMLElement>('[data-id="r1"]')!.focus();
    grid.update(["r0", "r2", "r3"]);
    expect(at()).toBe("r2");
    g.querySelector<HTMLElement>('[data-id="r3"]')!.focus();
    grid.update(["r0", "r2"]);
    expect(at()).toBe("r2");
  });

  it("s8: a drop point maps to a slot: gaps, the blank end of a row, and under the last row", () => {
    const g = box(324, 600); // 3 columns of 100 + 8
    const grid = mountWindowedGrid(g, { items: list(5), tile: 100, gap: 8, foot: 20, render: named, key: (x) => x });
    const slot = (x: number, y: number) => grid.slotAt(x, y).index;
    expect(slot(10, 10)).toBe(0);
    expect(slot(104, 10)).toBe(1); // the gap between tiles 0 and 1
    expect(slot(90, 10)).toBe(1); // the right half of tile 0
    expect(slot(320, 10)).toBe(3); // the end of row 0
    expect(slot(300, 140)).toBe(5); // the blank place after the last tile
    expect(slot(10, 500)).toBe(5); // below everything
    expect(grid.slotAt(300, 140)).toEqual({ index: 5, x: 212, y: 128, h: 100 });
  });

  it("says which one of how many each tile is, and how far a Page Down goes (E1-3, E2-3)", () => {
    const g = box(324, 330); // 3 columns; 3 whole rows of 108
    const grid = mountWindowedGrid(g, { items: list(90), tile: 100, gap: 8, render: named });
    grid.scrollTo(60);
    const t = g.querySelector('[data-id="r60"]')!;
    expect([t.getAttribute("aria-posinset"), t.getAttribute("aria-setsize")]).toEqual(["61", "90"]);
    expect(grid.page()).toBe(9);
  });

  it("hidden behind another view it keeps columns and place, and goes back to them (O9-2)", () => {
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(fn: () => void) { resized = fn; } observe() {} disconnect() {} });
    const g = box(324, 300);
    const size = (w: number, h: number) => (["clientWidth", "clientHeight"] as const).forEach((k, i) => Object.defineProperty(g, k, { value: [w, h][i], configurable: true }));
    const grid = mountWindowedGrid(g, { items: list(90), tile: 100, gap: 8, render: named });
    grid.scrollTo(60);
    const at = [g.scrollTop, grid.first()];
    size(0, 0);
    resized();
    g.scrollTop = 0; // what a browser does to a box that is not laid out
    grid.update(list(90)); // a change while another view shows
    expect(grid.cols()).toBe(3);
    size(324, 300);
    resized();
    expect([g.scrollTop, grid.first()]).toEqual(at);
    size(216, 300); // a narrower window: the row that was at the top, half in sight, still is
    resized();
    expect([grid.cols(), grid.first()]).toEqual([2, 54]);
    vi.unstubAllGlobals();
  });

  it("setTile changes the columns; scrollTo leaves a visible item where it is", () => {
    const g = box(324, 300);
    const grid = mountWindowedGrid(g, { items: list(90), tile: 100, gap: 8, render: named });
    expect(grid.cols()).toBe(3);
    grid.scrollTo(4);
    expect(g.scrollTop).toBe(0);
    grid.setTile(50);
    expect(grid.cols()).toBe(5);
  });
});
