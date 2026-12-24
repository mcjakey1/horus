// Value view: one switch for the whole app, the status bar's tick box, kept as body.value. CSS shows
// it with the SVG filter in index.html; the graph canvases, which CSS can't reach, use `toValue`.
export const valueOn = (): boolean => document.body.classList.contains("value");

/** A button for it in a bar that covers the status bar; `toggleValue` keeps it in step (P5-2). */
export const valueBtn = (attrs = ""): string =>
  `<button type="button" class="text-btn" data-value-btn ${attrs} aria-pressed="${valueOn()}" aria-keyshortcuts="v">Value view</button>`;

/** The v key and the Value buttons: flips the switch as a click on the tick box does. */
export function toggleValue(): void {
  const on = document.body.classList.toggle("value");
  document.querySelectorAll("[data-value-btn]").forEach((b) => b.setAttribute("aria-pressed", String(on)));
  const box = document.querySelector<HTMLInputElement>("#value");
  if (!box) return;
  box.checked = on;
  box.dispatchEvent(new Event("change"));
}

// sRGB byte to linear light, and back in steps fine enough that every byte round-trips.
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => (i <= 10.31475 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
const ENCODE = Uint8ClampedArray.from({ length: 4096 }, (_, i) => {
  const y = i / 4095;
  return 255 * (y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055);
});

/** Turns RGBA bytes into their true luminance, in place: the weights apply to linear light. */
export function toValue(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const y = 0.2126 * LINEAR[rgba[i]] + 0.7152 * LINEAR[rgba[i + 1]] + 0.0722 * LINEAR[rgba[i + 2]];
    rgba[i] = rgba[i + 1] = rgba[i + 2] = ENCODE[Math.round(y * 4095)];
  }
}

/** The picture in values, for a WebGL texture. */
export function valueCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, c.width, c.height);
  toValue(px.data);
  g.putImageData(px, 0, 0);
  return c;
}
