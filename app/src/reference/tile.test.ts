import { describe, expect, it } from "vitest";
import { discAt, fitBox, tileBox } from "./tile";

describe("fitBox", () => {
  it("letterboxes into any w×h", () => {
    const b = fitBox(4 / 3, 800, 400);
    expect(b.left).toBeCloseTo(133.333, 2);
    expect(b.top).toBe(0);
    expect(b.width).toBeCloseTo(533.333, 2);
    expect(b.height).toBe(400);
  });

  it("pillarboxes a tall plate in a wide box, and fills an exact fit", () => {
    expect(fitBox(1 / 2, 300, 400)).toEqual({ left: 50, top: 0, width: 200, height: 400 });
    expect(fitBox(2, 400, 200)).toEqual({ left: 0, top: 0, width: 400, height: 200 });
  });
});

describe("discAt (t13): where a region's 26 px number goes", () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
  it("stays on the corner of a large region", () => {
    expect(discAt(box(100, 100, 60, 60), 400, 300, [])).toBeNull();
  });

  it("goes just outside a small one: left, else right, above or below, always inside the picture", () => {
    expect(discAt(box(100, 100, 40, 30), 400, 300, [])).toEqual({ left: 70, top: 100 });
    expect(discAt(box(5, 100, 40, 30), 400, 300, [])).toEqual({ left: 49, top: 100 });
    expect(discAt(box(0, 100, 400, 20), 400, 300, [])).toEqual({ left: 0, top: 70 });
    expect(discAt(box(0, 0, 400, 20), 400, 300, [])).toEqual({ left: 0, top: 24 });
    expect(discAt(box(100, 290, 40, 10), 400, 300, [])).toEqual({ left: 70, top: 274 }); // slid up to stay in
  });

  it("keeps off its neighbours when a side is free", () => {
    expect(discAt(box(100, 100, 40, 30), 400, 300, [box(60, 100, 38, 30)])).toEqual({ left: 144, top: 100 });
  });
});

describe("tileBox", () => {
  it("letterboxes a portrait plate horizontally, with no outline", () => {
    expect(tileBox(3 / 4, 64)).toEqual({ plate: { left: 8, top: 0, width: 48, height: 64 } });
  });

  it("outlines the region inside the letterboxed plate", () => {
    expect(tileBox(3 / 4, 64, { x: 0.5, y: 0.5, w: 0.5, h: 0.25 }).outline).toEqual({
      left: 32,
      top: 32,
      width: 24,
      height: 16,
    });
  });

  it("letterboxes a landscape plate vertically", () => {
    expect(tileBox(4 / 3, 64).plate).toEqual({ left: 0, top: 8, width: 64, height: 48 });
  });
});
