// The UI's one copy of the open library. Rust owns the data; every command that changes it
// returns a `Change`, which `apply` merges here and then announces to the views.
import type { Board, Change, IntegrityReport, LibraryView, Link, Reference, Taxonomy, TrashItem } from "./api";

/** `scope`: the board scope changed (`setScope`). `scopeCleared`: a change removed the scoped
 * board, so the scope went back to everything (the status line says so). */
export type StoreEvent = Change & { reset?: boolean; scope?: true; scopeCleared?: true };

export type Store = {
  root: string;
  warning?: string | null;
  /** Plan 6 Task 2: what the open found on disk, for the notice. */
  integrity?: IntegrityReport | null;
  /** In library order; a changed reference keeps its place, a new one goes last, one that comes
   * back from the Trash goes where it was (`Change.order`). */
  refs: Map<string, Reference>;
  tax: Taxonomy;
  /** Replaced whole by a `Change` that carries them (Plan 4). */
  links: Link[];
  boards: Board[];
  /** The library's Trash, newest first; replaced whole by a `Change` that carries it. */
  trash: TrashItem[];
  /** The board the views are scoped to, or null for everything. */
  scope: string | null;
  /** Notifies `{ scope: true }`. */
  setScope(boardId: string | null): void;
  /** True for every reference when `scope` is null, else only for the board's members. */
  inScope(refId: string): boolean;
  /** Links touching `refId`, in either direction, newest first. */
  linksFor(refId: string): Link[];
  canUndo: boolean;
  canRedo: boolean;
  taxonomyReadOnly: boolean;
  apply(c: Change): void;
  /** A library switch: replaces everything and notifies `{ reset: true }`. */
  reset(view: LibraryView, tax: Taxonomy): void;
  subscribe(fn: (c: StoreEvent) => void): () => void;
  /** Derived, never stored: references with no tags at all (SPEC §3), on the scoped board if there is one. */
  inbox(): Reference[];
};

/** The names of the boards `ids` are on. Under "Show only this board" the others are only counted: a
 * name may be another client's (P10-6). */
export function boardsOf(store: Store, ids: Iterable<string>): string[] {
  const of = new Set(ids);
  const on = store.boards.filter((b) => b.referenceIds.some((id) => of.has(id)));
  const named = on.filter((b) => store.scope === null || b.id === store.scope).map((b) => b.name), rest = on.length - named.length;
  return rest ? [...named, rest === 1 ? "1 other board" : `${rest} other boards`] : named;
}

export function createStore(view: LibraryView, tax: Taxonomy): Store {
  const subs = new Set<(c: StoreEvent) => void>();
  const emit = (c: StoreEvent) => subs.forEach((fn) => fn(c));
  const members = new WeakMap<Board, Set<string>>(); // a Change replaces a board, never edits one
  let lost: string | null = null; // the scoped board a change removed: an undo brings its scope back too
  const load = (v: LibraryView, t: Taxonomy) =>
    Object.assign(store, {
      root: v.root,
      warning: v.warning ?? null,
      integrity: v.integrity ?? null,
      refs: new Map(v.references.map((r) => [r.id, r])),
      links: v.links,
      boards: v.boards,
      trash: v.trash ?? [],
      scope: null, // a library switch never keeps a board id
      tax: t,
      taxonomyReadOnly: v.taxonomyReadOnly === true, // absent until Plan 2 Task 5's Rust sends it
      canUndo: false,
      canRedo: false,
    });
  const store: Store = {
    root: "",
    refs: new Map(),
    tax,
    links: [],
    boards: [],
    trash: [],
    scope: null,
    canUndo: false,
    canRedo: false,
    taxonomyReadOnly: false,
    apply(c) {
      for (const r of c.references) store.refs.set(r.id, r);
      for (const id of c.removed) store.refs.delete(id);
      for (const id of c.order ?? []) {
        const r = store.refs.get(id); // set again in turn: a Map keeps the order of its sets
        if (r && store.refs.delete(id)) store.refs.set(id, r);
      }
      if (c.taxonomy) store.tax = c.taxonomy;
      if (c.links) store.links = c.links;
      if (c.boards) store.boards = c.boards;
      if (c.trash) store.trash = c.trash;
      store.canUndo = c.canUndo;
      store.canRedo = c.canRedo;
      if (store.scope !== null && !store.boards.some((b) => b.id === store.scope)) {
        lost = store.scope;
        store.scope = null;
        return emit({ ...c, scopeCleared: true });
      }
      if (lost !== null && store.boards.some((b) => b.id === lost)) {
        store.scope = lost;
        lost = null;
        return emit({ ...c, scope: true });
      }
      emit(c);
    },
    setScope(boardId) {
      lost = null;
      store.scope = boardId;
      emit({ references: [], removed: [], created: null, canUndo: store.canUndo, canRedo: store.canRedo, scope: true });
    },
    inScope(refId) {
      if (store.scope === null) return true;
      const b = store.boards.find((x) => x.id === store.scope);
      if (!b) return false;
      let ids = members.get(b);
      if (!ids) members.set(b, (ids = new Set(b.referenceIds)));
      return ids.has(refId);
    },
    linksFor: (refId) => store.links.filter((l) => l.fromRef === refId || l.toRef === refId).reverse(),
    reset(v, t) {
      lost = null;
      load(v, t);
      emit({ references: [], removed: [], taxonomy: t, created: null, canUndo: false, canRedo: false, reset: true });
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    inbox: () => [...store.refs.values()].filter((r) => !r.tags.length && store.inScope(r.id)),
  };
  load(view, tax);
  return store;
}
