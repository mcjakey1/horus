// The Library's selection, as plain rules over the full list (never only the rendered tiles).
export type Sel = {
  ids: ReadonlySet<string>;
  /** The tile the keyboard is on. */
  cur: string | null;
  /** Where a Shift range starts. */
  anchor: string | null;
};

export const NONE: Sel = { ids: new Set(), cur: null, anchor: null };
export const only = (id: string): Sel => ({ ids: new Set([id]), cur: id, anchor: id });

export function toggle(s: Sel, id: string): Sel {
  const ids = new Set(s.ids);
  if (!ids.delete(id)) ids.add(id);
  return { ids, cur: id, anchor: id };
}

/** From the anchor to `id`. `add` keeps what was selected before (Ctrl+Shift-click). */
export function range(s: Sel, list: string[], id: string, add = false): Sel {
  const anchor = s.anchor !== null && list.includes(s.anchor) ? s.anchor : id;
  const [a, b] = [list.indexOf(anchor), list.indexOf(id)].sort((x, y) => x - y);
  return { ids: new Set([...(add ? s.ids : []), ...list.slice(a, b + 1)]), cur: id, anchor };
}

export const all = (s: Sel, list: string[]): Sel => ({ ids: new Set(list), cur: s.cur ?? list[0] ?? null, anchor: s.anchor ?? list[0] ?? null });

/** Drops what `has` no longer knows. */
export const prune = (s: Sel, has: (id: string) => boolean): Sel => ({
  ids: new Set([...s.ids].filter(has)),
  cur: s.cur !== null && has(s.cur) ? s.cur : null,
  anchor: s.anchor !== null && has(s.anchor) ? s.anchor : null,
});
