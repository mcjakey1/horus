import type { Region } from "../api";

export type Box = { left: number; top: number; width: number; height: number };

/** A plate of `aspect` (w/h) letterboxed, centred, into a w×h box (pixels). */
export function fitBox(aspect: number, w: number, h: number): Box {
  const wide = aspect >= w / h; // the plate is wider than the box, so its width binds
  const width = wide ? w : h * aspect;
  const height = wide ? w / aspect : h;
  return { left: (w - width) / 2, top: (h - height) / 2, width, height };
}

/** Whole plate letterboxed on a square N5 tile, with the matching region outlined (pixels). */
export function tileBox(aspect: number, tile: number, region?: Region): { plate: Box; outline?: Box } {
  const plate = fitBox(aspect, tile, tile);
  const { width, height } = plate;
  if (!region) return { plate };
  return {
    plate,
    outline: {
      left: plate.left + region.x * width,
      top: plate.top + region.y * height,
      width: region.w * width,
      height: region.h * height,
    },
  };
}

/** The number disc on a region of the plate, and the side under which it would cover too much of it. */
export const DISC = 26;
export const isSmall = (b: Box) => Math.min(b.width, b.height) < 2 * DISC;

/** Where the disc of a small region goes on a w×h plate: just outside it, clear of `taken` when a
 * side is free, never past the plate's edge. Null: it keeps its place on the region's corner. */
export function discAt(b: Box, w: number, h: number, taken: Box[]): { left: number; top: number } | null {
  if (!isSmall(b)) return null;
  const gap = 4;
  const left = Math.min(b.left, w - DISC), top = Math.min(b.top, h - DISC);
  const fits = [
    { left: b.left - DISC - gap, top },
    { left: b.left + b.width + gap, top },
    { left, top: b.top - DISC - gap },
    { left, top: b.top + b.height + gap },
  ].filter((d) => d.left >= 0 && d.top >= 0 && d.left + DISC <= w && d.top + DISC <= h);
  const hits = (d: { left: number; top: number }) =>
    taken.some((t) => d.left < t.left + t.width && t.left < d.left + DISC && d.top < t.top + t.height && t.top < d.top + DISC);
  return fits.find((d) => !hits(d)) ?? fits[0] ?? null;
}

const px = (b: Box) => `left:${b.left}px;top:${b.top}px;width:${b.width}px;height:${b.height}px`;

/** `imgHTML` is already-escaped `<img>` markup; `color` is a CSS value for the outline. The
 * geometry rides in `data-css`: run `applyCss` on whatever this markup lands in (Plan 6 CSP). */
export function tileHTML(imgHTML: string, aspect: number, color: string, region?: Region, size = 64): string {
  const { plate, outline } = tileBox(aspect, size, region);
  const out = outline ? `<span class="treg" data-css="${px(outline)};--c:${color}"></span>` : "";
  return `<span class="tplate" data-css="${px(plate)}">${imgHTML}</span>${out}`;
}
