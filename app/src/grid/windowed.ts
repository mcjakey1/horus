// A windowed grid: only the rows in view (plus overscan) exist in the DOM, so a 10,000-item
// library stays light. Tiles flow in a CSS grid; the only positions are custom properties on the
// grid's own wrappers, set through the CSSOM, so no tile ever carries a style attribute.
// The Library and Boards share it.
export type GridOpts<T> = {
  items: T[];
  tile: number;
  gap: number;
  /** Height under each tile for its caption. */
  foot?: number;
  render(item: T, i: number): HTMLElement;
  /** What an item is. With it, focus follows the item when `update` moves it (s2). */
  key?(item: T): string;
  /** After every paint; `first` is the first item wholly in sight. */
  painted?(first: number): void;
  overscanRows?: number;
};
/** Where a drop lands: the slot (0..n) and the insertion line, in client px. */
export type Slot = { index: number; x: number; y: number; h: number };
export type Grid<T> = {
  update(items: T[]): void;
  /** Scrolls as little as shows item `i`. */
  scrollTo(i: number): void;
  /** The first item wholly in sight. */
  first(): number;
  cols(): number;
  /** How many items a Page Down goes on: the rows wholly in sight, at least one. */
  page(): number;
  setTile(px: number): void;
  slotAt(x: number, y: number): Slot;
  destroy(): void;
};

export function mountWindowedGrid<T>(root: HTMLElement, opts: GridOpts<T>): Grid<T> {
  const over = opts.overscanRows ?? 2;
  const foot = opts.foot ?? 0;
  let tile = opts.tile;
  const stepX = () => tile + opts.gap;
  const stepY = () => tile + foot + opts.gap;
  let items = opts.items;
  let top = 0;
  let shown = new Map<number, HTMLElement>();
  let range: [number, number] = [0, 0];
  let columns = 1; // as last painted

  const sizer = document.createElement("div");
  sizer.className = "wg-sizer";
  const win = document.createElement("div");
  win.className = "wg-window";
  sizer.append(win);
  root.append(sizer);
  win.style.setProperty("--wg-tile", `${tile}px`);
  win.style.setProperty("--wg-gap", `${opts.gap}px`);

  const pad = (side: "Left" | "Right" | "Top" | "Bottom") => parseFloat(getComputedStyle(root)[`padding${side}`]) || 0;
  let size = { w: 0, h: 0 };
  /** Its size, or the last one it had: hidden behind another view it reads 0, and a guess would lay
   * the tiles out anew and lose the place (O9-2). */
  // ponytail: before the first layout (or in jsdom) the window's size stands in for it
  const box = () => {
    if (root.clientWidth) size = { w: root.clientWidth, h: root.clientHeight };
    return { w: size.w || innerWidth, h: size.h || innerHeight };
  };
  const cols = () => Math.max(1, Math.floor((box().w - pad("Left") - pad("Right") + opts.gap) / stepX()));
  const height = () => box().h;
  const focused = () => [...shown].find(([, el]) => el.contains(document.activeElement))?.[0];

  const inSight = () => Math.max(0, Math.min(items.length - 1, Math.ceil(top / stepY()) * cols()));

  /** `had`: the index to focus if this paint replaces the focused tile (F3). */
  function paint(force = false, had = focused()) {
    const c = (columns = cols());
    const rows = Math.ceil(items.length / c);
    const first = Math.max(0, Math.floor(top / stepY()) - over);
    const last = Math.min(rows, Math.ceil((top + height()) / stepY()) + over);
    const from = Math.min(items.length, first * c);
    const to = Math.min(items.length, last * c);
    sizer.style.setProperty("--wg-h", `${Math.max(0, rows * stepY() - opts.gap)}px`);
    win.style.setProperty("--wg-top", `${first * stepY()}px`);
    win.style.setProperty("--wg-cols", String(c));
    if (!force && from === range[0] && to === range[1]) return;
    const next = new Map<number, HTMLElement>();
    for (let i = from; i < to; i++) {
      const el = (!force && shown.get(i)) || opts.render(items[i], i);
      el.dataset.i = String(i);
      el.setAttribute("aria-posinset", String(i + 1)); // only some are in the page (E2-3)
      el.setAttribute("aria-setsize", String(items.length));
      next.set(i, el);
    }
    for (const [i, el] of shown) {
      if (next.get(i) === el) continue;
      // A picture scrolled past is no longer wanted: without this the ones in view wait for it.
      for (const img of el.querySelectorAll("img")) if (!img.complete) img.removeAttribute("src");
      el.remove();
    }
    // Insert in order without moving a node that is already in place (moving one would blur it).
    [...next.values()].forEach((el, k) => {
      if (win.children[k] !== el) win.insertBefore(el, win.children[k] ?? null);
    });
    shown = next;
    range = [from, to];
    if (had !== undefined && !win.contains(document.activeElement)) next.get(had)?.focus({ preventScroll: true });
    opts.painted?.(inSight());
  }

  function scrollTo(i: number) {
    const row = Math.floor(i / cols()) * stepY();
    const low = row + tile + foot + pad("Top") + pad("Bottom") - height();
    const to = top > row ? row : Math.max(top, Math.min(low, row));
    if (to !== top) root.scrollTop = top = to;
    paint();
  }

  const onScroll = () => {
    top = root.scrollTop;
    paint();
  };
  root.addEventListener("scroll", onScroll, { passive: true });
  /** Lays the tiles out anew with `first` at the top, as it was. */
  function refit(first: number) {
    paint(true);
    root.scrollTop = top = Math.floor(first / cols()) * stepY();
    paint(true);
  }
  let away = false; // hidden: nothing moves until it shows again
  const onResize = () => {
    if (!root.clientWidth) return void (away = true);
    if (away) root.scrollTop = top;
    away = false;
    if (cols() === columns) paint();
    else refit(Math.floor(top / stepY()) * columns);
  };
  const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
  resize?.observe(root);
  paint(true);

  return {
    update(next) {
      const at = focused();
      let want = at;
      if (at !== undefined && opts.key) {
        const k = opts.key(items[at]);
        const moved = next.findIndex((x) => opts.key!(x) === k);
        want = moved >= 0 ? moved : Math.min(at, next.length - 1); // gone: its neighbour takes focus
      }
      items = next;
      paint(true, want);
      // It moved out of the window: follow it there, or the keyboard would be left on nothing.
      if (opts.key && want !== undefined && want >= 0 && !shown.has(want)) {
        scrollTo(want);
        shown.get(want)?.focus({ preventScroll: true });
      }
    },
    scrollTo,
    first: inSight,
    cols,
    page: () => cols() * Math.max(1, Math.floor(height() / stepY())),
    setTile(px) {
      const first = Math.floor(top / stepY()) * cols();
      tile = px;
      win.style.setProperty("--wg-tile", `${px}px`);
      refit(first);
    },
    slotAt(x, y) {
      const box = root.getBoundingClientRect();
      const left = box.left + pad("Left"), up = box.top + pad("Top") - top;
      const c = cols(), n = items.length;
      const last = Math.max(0, Math.ceil(n / c) - 1);
      const at = Math.floor((y - up) / stepY());
      const row = Math.max(0, Math.min(last, at));
      const col = at > last ? c : Math.max(0, Math.min(c, Math.round((x - left) / stepX())));
      const index = Math.min(n, row * c + col); // blank space after the last tile, or under it: the end
      return { index, x: left + (index - row * c) * stepX() - opts.gap / 2, y: up + row * stepY(), h: tile };
    },
    destroy() {
      root.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      sizer.remove();
    },
  };
}
