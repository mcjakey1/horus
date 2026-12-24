// What the Library and Boards write on a tile: the title shortened in the middle, so the end (where
// the shot number is, s6) always shows, the tooltip, and the mark on an animated file (s4).
import type { Reference } from "../api";
import { esc } from "../esc";

const TAIL = 8;
/** Hebrew, Arabic and their neighbours: the end of the text stands on the left. */
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/** Two spans: the first gives way to an ellipsis (CSS), the last `TAIL` characters never do. Side by
 * side they would scramble right-to-left text (S6-1): that stays whole, and its end gives way. */
export function midHTML(text: string): string {
  if (RTL.test(text)) return `<span class="mid"><bdi class="mid-a">${esc(text)}</bdi></span>`;
  const c = [...text];
  const cut = c.length > TAIL * 2 ? c.length - TAIL : c.length;
  const tail = c.slice(cut).join("");
  return `<span class="mid"><span class="mid-a">${esc(c.slice(0, cut).join(""))}</span>${tail ? `<span class="mid-b">${esc(tail)}</span>` : ""}</span>`;
}

/** The tooltip: text, never markup. */
export const tipOf = (r: Reference): string => [r.title, r.folder, r.note].filter(Boolean).join(" — ");

export const badgeHTML = (r: Reference): string =>
  r.animated ? `<span class="tile-badge">${/\.gif$/i.test(r.file) ? "GIF" : "Animated"}</span>` : "";

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** shot_2 before shot_10 (s9). */
export const byName = (a: Reference, b: Reference): number => names.compare(a.title, b.title);
/** By folder, then name; pictures without a folder go last. */
export const byFolder = (a: Reference, b: Reference): number =>
  Number(!a.folder) - Number(!b.folder) || names.compare(a.folder ?? "", b.folder ?? "") || byName(a, b);
