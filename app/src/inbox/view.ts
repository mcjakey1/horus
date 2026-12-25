// The Library (A4): one grid with a switch for the Inbox, everything, the Trash and a search's
// matches; one selection and one set of actions for all of them. The Inbox part (SPEC §5) is the
// references with no tags, derived from the store and never stored, tagged one by one with the
// picker docked beside the grid. A just-tagged item stays, marked "tagged", until the artist moves
// on (Review Focus 3); ← and → move, and never wrap. "Show only this board" limits every part but the Trash.
import type { Api, Change, NewTag, Reference, Tag } from "../api";
import { mountBoardMenu } from "../boards/menu";
import { askFirst, askTrash } from "../confirm";
import { openDuplicates } from "../duplicates/view";
import { esc } from "../esc";
import { badgeHTML, byFolder, byName, midHTML, tipOf } from "../grid/label";
import { mountWindowedGrid } from "../grid/windowed";
import { endNotice, FORMATS, noPictures, noticeIn } from "../importer";
import { digitOf, isTextEntry, letterOf } from "../keys";
import { openLightboxWithPicker } from "../lightbox/dock";
import { opLabel } from "../ops";
import type { Store } from "../store";
import { mountPicker, type PickerOpts } from "../tagging/picker";
import { untagged } from "../views";
import { openBulkDetails } from "./details";
import { all, NONE, only, prune, range, type Sel, toggle } from "./select";

const TILE = 160;
const FOOT = 42; // the title, then the folder
const GAP = 8;
export const EMPTY_COPY = "Inbox is empty. Drop, paste or open a folder to add references.";

export type Mode = "inbox" | "all" | "trash" | "matches";
type Sort = "date" | "name" | "folder";
const EMPTY: Record<Exclude<Mode, "all">, string> = {
  inbox: EMPTY_COPY,
  trash: "The Trash is empty.",
  matches: "None of these pictures are in the library now.",
};
/** The same while only one board shows (P10-2). */
const ONLY = {
  inbox: (board: string) => `No picture on the board “${board}” is without a tag.`,
  all: (board: string) => `The board “${board}” has no pictures yet.`,
  matches: (board: string) => `None of these pictures are on the board “${board}”.`,
};
/** What each part of the switch lists, and what "in order" means there. */
const LABEL: Record<Mode, [grid: string, order: string]> = {
  inbox: ["References to tag", "Date added"],
  all: ["All references", "Date added"],
  trash: ["References in the Trash", "Newest first"],
  matches: ["Matching references", "Best match"],
};
const FAILED = "That change didn't save. Try again.";
const pics = (n: number) => `${n} ${n === 1 ? "picture" : "pictures"}`;

/** An `openPicker` that docks one picker at a time in `dock`. `remember` holds a "Tag like this"
 * preset (SPEC §6.5) for a reference until it is tagged or gone, however often it is reopened. */
export function dockPicker(
  dock: HTMLElement,
  api: Api,
  store: Store,
): ((o: PickerOpts) => void) & { remember(refId: string, preset: NewTag[]): void; hide(): void; close(): void } {
  let open: ReturnType<typeof mountPicker> | null = null;
  const presets = new Map<string, NewTag[]>();
  const unsubscribe = store.subscribe(() => {
    for (const id of [...presets.keys()]) if (!store.refs.get(id) || store.refs.get(id)!.tags.length) presets.delete(id);
  });
  const hide = () => {
    open?.close();
    open = null;
  };
  const openPicker = (o: PickerOpts) => {
    hide();
    const preset = o.preset ?? presets.get(o.refId);
    open = mountPicker(dock, api, store, preset ? { ...o, preset } : o);
  };
  return Object.assign(openPicker, {
    remember: (refId: string, preset: NewTag[]) => void presets.set(refId, preset),
    hide, // close the docked picker, keeping the presets
    close() {
      hide();
      unsubscribe();
    },
  });
}

/** A picture's tags as new ones for other pictures: no regions, once each, partial tags included. */
export function tagsOf(tags: (Tag | NewTag)[]): NewTag[] {
  const out = new Map<string, NewTag>();
  for (const t of tags) {
    const n: NewTag = { operationId: t.operationId };
    if (t.techniqueId) n.techniqueId = t.techniqueId;
    if (t.branchId) n.branchId = t.branchId;
    out.set(JSON.stringify(n), n);
  }
  return [...out.values()];
}

export type Library = {
  /** The Inbox, at item `i`. */
  focus(i: number): void;
  /** The Inbox, at this reference. */
  focusId(id: string): void;
  /** The view is shown again, where the artist left it. */
  enter(): void;
  /** A search's matches, best first; `label` is what was searched. */
  showMatches(ids: string[], label: string): void;
  destroy(): void;
};

export function mountInbox(
  root: HTMLElement,
  api: Api,
  store: Store,
  deps: { openPicker(o: PickerOpts): void; closePicker(): void; openReference?(id: string): void },
): Library {
  const doc = root.ownerDocument;
  const seg = (m: Mode, name: string) =>
    `<button type="button" class="lib-seg" data-mode="${m}" aria-pressed="false"><span class="lib-segname">${name}</span> <span class="count" data-n></span></button>`;
  const act = (k: string, name: string, keys = "") =>
    `<button type="button" class="text-btn" data-act="${k}"${keys ? ` aria-keyshortcuts="${keys}"` : ""}>${name}</button>`;
  root.innerHTML = `<header class="inbox-head">
      <h2 class="inbox-title">Library</h2>
      <div class="lib-segs" role="group" aria-label="Show">${seg("inbox", "Inbox")}${seg("all", "All")}${seg("trash", "Trash")}${seg("matches", "Matches")}<button type="button" class="text-btn lib-unmatch" data-act="unmatch" aria-label="Take the matches away" title="Take the matches away" hidden>×</button></div>
      <label class="lib-sort">Sort by <select data-sort><option value="date"></option><option value="name">Name</option><option value="folder">Folder</option></select></label>
      <div class="inbox-actions">${act("dups", "Find duplicates…")}<button type="button" class="text-btn" data-intake="files">Add images…</button><button type="button" class="text-btn" data-intake="folder" title="${esc(FORMATS)}">Add folder…</button></div>
    </header>
    <div class="lib-bar" role="group" aria-label="Selected pictures">
      <div class="lib-acts" data-for="live" hidden>${act("tag", "Tag…", "t")}${act("same", "Same tags as last", "Shift+T")}${act("board", "Add to board…", "b")}${act("details", "Details…")}${act("trash", "Move to Trash", "Delete")}</div>
      <div class="lib-acts" data-for="trash" hidden>${act("restore", "Restore")}${act("purge", "Delete permanently…", "Delete")}</div>
      ${act("clear", "Clear", "Escape")}
      <p class="lib-said" role="status"></p>
      <span class="grow"></span>${act("empty", "Empty Trash…")}
    </div>
    <div class="inbox-body">
      <div class="inbox-grid" role="listbox" aria-multiselectable="true"></div>
      <div class="inbox-void" hidden><p class="inbox-empty none" hidden></p><p class="inbox-progress" data-progress-slot></p><p class="inbox-formats none">${esc(FORMATS)}</p></div>
      <aside class="inbox-dock" aria-label="Tagging"><div class="inbox-now" hidden></div></aside>
    </div>`;
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const gridEl = $(".inbox-grid"), dockEl = $(".inbox-dock"), said = $(".lib-said"), now = $(".inbox-now");
  const S = {
    mode: "inbox" as Mode,
    sort: "date" as Sort,
    matches: null as { ids: string[]; label: string } | null,
    list: [] as string[],
    sel: NONE as Sel,
    /** The current item's tag ids, to notice when it gains one. */
    curTags: new Set<string>(),
    /** Tags as they were given here, newest last, for "Same tags as last". */
    given: [] as { ids: string[]; tags: NewTag[] }[],
    /** The pictures the notice's Undo brings back. */
    trashed: [] as string[],
  };
  let menu: ReturnType<typeof mountBoardMenu> | null = null;
  let modal: { close(): void } | null = null; // the lightbox, Details or the duplicates sheet

  // ---------- the list ----------
  let binned = new Map<string, Reference>();
  const here = (id: string): Reference | undefined => (store.inScope(id) ? store.refs.get(id) : undefined);
  const item = (id: string): Reference | undefined => (S.mode === "trash" ? binned.get(id) : here(id));
  const everyone = () => [...store.refs.values()].filter((r) => store.inScope(r.id));

  function derive() {
    binned = new Map(store.trash.map((t) => [t.reference.id, t.reference]));
    S.sel = prune(S.sel, (id) => !!item(id)); // undone away, trashed, restored or off the scoped board
    let refs: Reference[];
    if (S.mode === "trash") refs = [...binned.values()];
    else if (S.mode === "matches") refs = (S.matches?.ids ?? []).flatMap((id) => here(id) ?? []);
    else if (S.mode === "all") refs = everyone();
    // The current and selected items keep their place while they are tagged.
    else refs = everyone().filter((r) => !r.tags.length || r.id === S.sel.cur || S.sel.ids.has(r.id));
    if (S.sort !== "date") {
      places ??= new Map([...(S.mode === "trash" ? binned : store.refs).values()].sort(S.sort === "name" ? byName : byFolder).map((r, i) => [r.id, i]));
      const at = places;
      refs.sort((a, b) => at.get(a.id)! - at.get(b.id)!);
    }
    S.list = refs.map((r) => r.id);
    return refs;
  }
  /** Each picture's place by name or folder, until the pictures or the order change: with thousands of
   * them a click must not compare all their names again. */
  let places: Map<string, number> | null = null;

  // ---------- tiles ----------
  function paintTile(b: HTMLElement) {
    const id = b.dataset.id!;
    const on = S.sel.ids.has(id);
    b.classList.toggle("is-sel", on);
    b.classList.toggle("is-cur", on && id === S.sel.cur);
    b.setAttribute("aria-selected", String(on));
  }
  /** One Tab stop: the current picture, or the first in sight while there is none there. */
  function stop(first: number) {
    const tiles = [...gridEl.querySelectorAll<HTMLElement>(".inbox-tile")];
    const at = tiles.find((b) => b.dataset.id === S.sel.cur) ?? tiles.find((b) => b.dataset.id === S.list[first]);
    for (const b of tiles) b.tabIndex = b === at ? 0 : -1;
  }
  function tile(r: Reference): HTMLElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "inbox-tile";
    b.dataset.id = r.id;
    b.setAttribute("role", "option");
    const tagged = S.mode === "inbox" && r.tags.length > 0;
    b.classList.toggle("is-tagged", tagged);
    b.title = tipOf(r); // text, never markup
    // The tick is a picture of the option's state (aria-selected), never a control of its own (QA F4).
    b.innerHTML = `<span class="inbox-plate"><img alt="${esc(r.title)}" loading="lazy" decoding="async"><span class="inbox-tick" aria-hidden="true"></span>${tagged ? `<span class="inbox-tagged">tagged</span>` : ""}${badgeHTML(r)}</span>
      <span class="tile-title" aria-hidden="true">${midHTML(r.title)}</span>${r.folder ? `<span class="tile-folder">${midHTML(r.folder)}</span>` : ""}`;
    b.querySelector("img")!.src = api.assetUrl(r.thumb256);
    paintTile(b);
    return b;
  }
  const grid = mountWindowedGrid<Reference>(gridEl, { items: [], tile: TILE, gap: GAP, foot: FOOT, render: tile, key: (r) => r.id, painted: stop });
  let painted: Reference[] = [];
  let paintedMode: Mode = "inbox";

  /** Repaints tiles only when the list changed: a double-click needs its tile to live through the first. */
  function render() {
    const refs = derive();
    if (S.mode === paintedMode && refs.length === painted.length && refs.every((r, i) => r === painted[i]))
      (gridEl.querySelectorAll<HTMLElement>(".inbox-tile").forEach(paintTile), stop(grid.first()));
    else {
      painted = refs;
      paintedMode = S.mode;
      grid.update(refs);
    }
    const inbox = store.inbox().length;
    const counts: Record<Mode, number> = { inbox, all: store.scope === null ? store.refs.size : everyone().length, trash: store.trash.length, matches: S.matches?.ids.filter(here).length ?? 0 };
    root.querySelectorAll<HTMLElement>("[data-mode]").forEach((b) => {
      const m = b.dataset.mode as Mode;
      b.setAttribute("aria-pressed", String(m === S.mode));
      b.hidden = m === "matches" && !S.matches;
      b.querySelector("[data-n]")!.textContent = String(counts[m]);
      if (m === "matches") b.querySelector(".lib-segname")!.textContent = b.title = S.matches ? `Matches for “${S.matches.label}”` : "Matches";
    });
    $(".lib-unmatch").hidden = !S.matches;
    const badge = doc.getElementById("inbox-count");
    if (badge) badge.textContent = untagged(inbox);
    const [label, order] = LABEL[S.mode];
    gridEl.setAttribute("aria-label", S.mode === "matches" ? `${label} for ${S.matches!.label}` : label);
    $("[data-sort] option").textContent = order;
    const empty = !S.list.length;
    const only = S.mode === "trash" ? undefined : store.boards.find((b) => b.id === store.scope);
    $(".inbox-empty").innerHTML = only
      ? `${esc(ONLY[S.mode as keyof typeof ONLY](only.name))} <button type="button" class="text-btn" data-scope-clear>Show all pictures</button>`
      : esc(S.mode === "all" ? noPictures(store) : EMPTY[S.mode]);
    $(".inbox-empty").hidden = $(".inbox-void").hidden = !empty;
    $(".inbox-formats").hidden = S.mode === "trash" || S.mode === "matches";
    gridEl.hidden = empty;
    renderBar();
    renderNow();
  }

  /** `text`: what just happened, instead of the count; the next change of selection replaces it. */
  function renderBar(text?: string) {
    const n = S.sel.ids.size;
    const line =
      text ?? (n ? `${n} selected` : S.list.length ? "Click a picture. Ctrl-click, Shift-click or Ctrl+A selects more." : "");
    if (said.textContent !== line) said.textContent = line;
    root.querySelectorAll<HTMLElement>("[data-for]").forEach((g) => (g.hidden = !n || (g.dataset.for === "trash") !== (S.mode === "trash")));
    $('[data-act="clear"]').hidden = !n;
    $('[data-act="empty"]').hidden = S.mode !== "trash" || !store.trash.length;
    const same = $<HTMLButtonElement>('[data-act="same"]');
    const last = lastTags();
    same.disabled = !last.length;
    same.textContent = last.length ? `Same tags as last: ${tagNames(last)}` : "Same tags as last";
    same.title = last.length ? tagNames(last) : "Tag a picture first; its tags can then go on others.";
  }

  /** What the panel is about: the picture's name and folder (s6, e13), or how many. */
  function renderNow() {
    const n = S.sel.ids.size;
    const r = n === 1 ? item([...S.sel.ids][0]) : undefined;
    now.hidden = !n;
    const html = r
      ? `<p class="now-title">${esc(r.title)}</p>${r.folder ? `<p class="now-line">${esc(r.folder)}</p>` : ""}${
          S.mode === "trash"
            ? `<p class="now-line">${esc(backTo(r.id))}</p>`
            : `<p class="now-acts">${deps.openReference ? act("open", "Open") : ""}${act("lightbox", "Open lightbox", "l")}</p>`
        }`
      : n
        ? `<p class="now-title">${pics(n)}</p>`
        : "";
    if (now.innerHTML !== html) now.innerHTML = html;
  }
  function backTo(id: string): string {
    const names = store.trash.find((t) => t.reference.id === id)?.boards ?? [];
    if (!names.length) return "In the Trash.";
    const only = store.boards.find((b) => b.id === store.scope)?.name; // the others are only counted (P10-6)
    const rest = only === undefined ? 0 : names.filter((n) => n !== only).length;
    const shown = rest ? names.filter((n) => n === only) : names;
    return `Restoring puts it back on ${rest ? [...shown, `${rest} ${shown.length ? "other " : ""}${rest === 1 ? "board" : "boards"}`].join(" and ") : names.join(", ")}.`;
  }

  // ---------- "Same tags as last" ----------
  /** Without what the taxonomy no longer has: Rust would refuse it. */
  const known = (t: NewTag) =>
    store.tax.operations.some((o) => o.id === t.operationId) &&
    (!t.techniqueId || store.tax.branchTechniques.some((l) => l.branchId === t.branchId && l.techniqueId === t.techniqueId));
  /** The last ones given that are still there: a tag taken off, or undone, was a slip (O1-2). */
  function lastTags(): NewTag[] {
    const key = (t: Tag | NewTag) => `${t.operationId} ${t.techniqueId ?? ""}`;
    for (let i = S.given.length - 1; i >= 0; i--) {
      const { ids, tags } = S.given[i];
      const refs = ids.flatMap((id) => store.refs.get(id) ?? []); // none: they went to the Trash, tags and all
      const on = new Set(refs.flatMap((r) => r.tags.map(key)));
      const left = tags.filter((t) => (!refs.length || on.has(key(t))) && known(t));
      if (left.length) return left;
    }
    return [];
  }
  const tagNames = (tags: NewTag[]) =>
    tags.map((t) => (t.techniqueId ? (store.tax.techniques.find((x) => x.id === t.techniqueId)?.name ?? t.techniqueId) : opLabel(store.tax, t.operationId).plain)).join(", ");
  const noteTags = () => (S.curTags = new Set((S.sel.cur && store.refs.get(S.sel.cur)?.tags.map((t) => t.id)) || []));

  // ---------- selecting ----------
  const tileOf = (id: string | null) => (id ? gridEl.querySelector<HTMLElement>(`.inbox-tile[data-id="${CSS.escape(id)}"]`) : null);
  /** The current tile, else the first in sight, or the switch when there is none: never `<body>`.
   * `stay`: a current tile that was scrolled out of sight is not gone back to (O9-2). */
  function focusTile(stay = false) {
    const first = grid.first(), at = S.list.indexOf(S.sel.cur ?? "");
    const id = S.list[at < 0 || (stay && (at < first || at >= first + grid.page())) ? first : at];
    if (id) grid.scrollTo(S.list.indexOf(id));
    (tileOf(id ?? null) ?? $(`[data-mode="${S.mode}"]`)).focus({ preventScroll: true });
  }

  /** The panel for the selection: one Inbox picture gets the picker, as ever. Opening it takes the
   * focus, which goes back to the tile (so L, B and Delete act on it; 1-9 go to the picker), except
   * for a ready "Tag like this", where Enter applies it. */
  function dock(focus: () => void = focusTile) {
    menu?.close();
    if (S.mode === "inbox" && S.sel.ids.size === 1) {
      deps.openPicker({ refId: [...S.sel.ids][0], inbox: true, onNext });
      if (dockEl.querySelector(".pk-card.is-ticked")) return;
    } else deps.closePicker();
    focus();
  }

  const onNext = () => step(1, "select"); // Ctrl+Enter in the picker (O1-1)

  function choose(sel: Sel) {
    S.sel = sel;
    noteTags();
    render(); // moving on releases a previous, now tagged, item
    dock();
  }

  /** Home, End, Page Up and Page Down: a picture is chosen there, as by the arrows (E1-3). */
  function jump(key: string, how: "select" | "extend" | "look") {
    const last = S.list.length - 1, i = S.sel.cur ? S.list.indexOf(S.sel.cur) : -1, from = i < 0 ? grid.first() : i;
    const to = Math.max(0, Math.min(last, key === "Home" ? 0 : key === "End" ? last : from + (key === "PageDown" ? grid.page() : -grid.page())));
    if (last < 0) return;
    if (i < 0) choose(only(S.list[to]));
    else if (to !== i) step(to - i, how);
  }
  /** `d` steps from the current item; the ends stay put. */
  function step(d: number, how: "select" | "extend" | "look") {
    const i = S.sel.cur ? S.list.indexOf(S.sel.cur) : -1;
    const j = i + d;
    if (i < 0 && S.list.length) return choose(only(S.list[grid.first()])); // nothing current yet: start with what is in sight
    if (i < 0 || j < 0 || j >= S.list.length) return;
    const id = S.list[j];
    if (how === "look") {
      S.sel = { ...S.sel, cur: id };
      noteTags();
      render();
      focusTile();
    } else choose(how === "extend" ? range(S.sel, S.list, id) : only(id));
  }

  function setMode(m: Mode) {
    if (m === S.mode) return;
    const kept = S.sel.ids;
    S.mode = m;
    places = null;
    S.sel = NONE; // so that derive lists the new part alone
    derive();
    const ids = S.list.filter((id) => kept.has(id)); // what both parts show stays selected
    S.sel = ids.length ? { ids: new Set(ids), cur: ids[0], anchor: ids[0] } : NONE;
    noteTags();
    grid.scrollTo(0);
    render();
  }

  // ---------- actions ----------
  const chosen = () => S.list.filter((id) => S.sel.ids.has(id));
  const live = () => chosen().flatMap((id) => (S.mode === "trash" ? [] : (store.refs.get(id) ?? [])));

  /** Applies a Change, then says what happened and puts the focus back on the grid. False: refused. */
  const run = (p: Promise<Change>, done: () => string) =>
    p.then(
      (c) => {
        store.apply(c);
        const text = done();
        renderBar(text);
        return true;
      },
      () => (renderBar(FAILED), false),
    );

  async function giveTags(ids: string[], tags: NewTag[], after: () => void) {
    if (!ids.length || !tags.length) return false;
    return run(api.addTagsTo(ids, tags), () => {
      const given = tagsOf(tags);
      S.given.push({ ids, tags: given });
      after();
      return `Tagged ${pics(ids.length)}: ${tagNames(given)}`;
    });
  }

  function openTag() {
    const ids = live().map((r) => r.id);
    if (!ids.length) return;
    menu?.close();
    if (ids.length === 1) return deps.openPicker({ refId: ids[0], ...(S.mode === "inbox" ? { inbox: true, onNext } : {}) });
    deps.openPicker({
      refId: ids[0],
      title: `Tag ${pics(ids.length)}`,
      onApply: (tags) => giveTags(ids, tags, () => (deps.closePicker(), focusTile())),
    });
  }

  function openBoards() {
    const ids = live().map((r) => r.id);
    if (!ids.length) return;
    menu?.close();
    deps.closePicker(); // one docked panel at a time
    const mine = mountBoardMenu(dockEl, api, store, ids, () => {
      if (menu !== mine) return;
      menu = null;
      dock();
    });
    menu = mine;
  }

  function openDetailsOf() {
    const refs = live();
    if (refs.length) modal = openBulkDetails(refs, api, store, () => focusTile());
  }

  function openLb(id: string) {
    if (S.mode === "trash" || !store.refs.has(id) || doc.querySelector(".lightbox")) return;
    menu?.close();
    deps.closePicker(); // it would sit behind the modal
    // Next may have moved on: the picture last shown is then the selected one, so Delete is about it.
    modal = openLightboxWithPicker(api, store, id, { list: S.list, onClose: (last) => (last !== id && store.refs.has(last) ? choose(only(last)) : dock()) });
  }

  /** After pictures left the list: the one that took the first one's place is next. */
  function stepAfter(at: number) {
    const next = S.list[Math.min(at, S.list.length - 1)];
    S.sel = next ? only(next) : NONE;
    noteTags();
    render();
    menu?.close();
    deps.closePicker(); // Delete again removes the next one; an arrow or a click opens its picker
    focusTile();
  }
  const firstAt = (ids: string[]) => S.list.indexOf(ids[0]);

  async function trash() {
    const ids = live().map((r) => r.id);
    if (!ids.length || !(await askTrash(store, ids))) return;
    const at = firstAt(ids);
    void run(api.trashReferences(ids), () => {
      stepAfter(at);
      S.trashed = ids;
      const line = `Moved ${pics(ids.length)} to the Trash`;
      // Never over a save failure: that one must stay in sight.
      if (doc.querySelector("#import-notice") && !doc.querySelector("#import-notice:not([hidden]) [data-save-failed]"))
        noticeIn(doc)(`<p>${line}.</p><button type="button" class="text-btn" data-trash-undo>Undo</button>`);
      return line;
    });
  }
  /** Brings back exactly what the notice names, whatever was changed since. */
  function undoTrash() {
    const ids = S.trashed.filter((id) => store.trash.some((t) => t.reference.id === id));
    if (!ids.length) return;
    void run(api.restoreReferences(ids), () => {
      const back = S.list.filter((id) => ids.includes(id));
      if (back.length && doc.body.dataset.view === "inbox") choose({ ids: new Set(back), cur: back[0], anchor: back[0] });
      return `Brought back ${pics(ids.length)}`;
    });
  }
  function hideTrashNotice() {
    if (!S.trashed.length || S.trashed.some((id) => store.trash.some((t) => t.reference.id === id))) return;
    S.trashed = [];
    const n = doc.querySelector<HTMLElement>("#import-notice");
    if (n?.querySelector("[data-trash-undo]")) endNotice(n);
  }

  function restore() {
    const ids = chosen();
    if (!ids.length) return;
    const at = firstAt(ids);
    void run(api.restoreReferences(ids), () => (stepAfter(at), `Restored ${pics(ids.length)}`));
  }
  async function purge(ids: string[], title: string, okLabel: string) {
    if (!ids.length) return;
    const ok = await askFirst({
      title,
      body: `Horus deletes its own ${ids.length === 1 ? "copy" : "copies"}, with the tags, notes and links. This can't be undone, and earlier changes can't be undone after it either. Your own source files are not touched.`,
      ok: okLabel,
      final: true,
    });
    if (!ok) return;
    const at = Math.max(0, firstAt(ids));
    void run(api.emptyTrash(ids), () => (stepAfter(at), `Deleted ${pics(ids.length)} permanently`));
  }
  const purgeChosen = () => void purge(chosen(), `Delete ${pics(S.sel.ids.size)} permanently?`, "Delete permanently");

  const ACTS: Record<string, () => void> = {
    tag: openTag,
    same: () => void giveTags(live().map((r) => r.id), lastTags(), () => {}),
    board: openBoards,
    details: openDetailsOf,
    trash: () => void trash(),
    restore,
    purge: purgeChosen,
    empty: () => void purge(store.trash.map((t) => t.reference.id), `Empty the Trash? ${pics(store.trash.length)} will be deleted.`, "Empty Trash"),
    clear: () => choose({ ...S.sel, ids: new Set() }),
    open: () => S.sel.cur && deps.openReference?.([...S.sel.ids][0]),
    lightbox: () => openLb([...S.sel.ids][0]),
    unmatch: () => {
      if (S.mode === "matches") setMode("all"); // what was selected stays selected
      S.matches = null;
      render();
      dock();
    },
    dups: () => {
      menu?.close();
      modal = openDuplicates(api, store);
    },
  };

  // ---------- events ----------
  const life = new AbortController();
  const signal = life.signal;
  root.addEventListener("click", (e) => {
    const el = e.target as Element;
    const m = el.closest<HTMLElement>("[data-mode]")?.dataset.mode as Mode | undefined;
    if (m) {
      setMode(m);
      if (m === "inbox" && !S.sel.ids.size && S.list.length) return focus(0); // as coming to the Inbox does
      return dock(() => $(`[data-mode="${m}"]`).focus());
    }
    const k = el.closest<HTMLElement>("[data-act]");
    if (k && !k.closest(".picker, .board-menu")) return ACTS[k.dataset.act!]?.();
    const id = el.closest<HTMLElement>(".inbox-tile")?.dataset.id;
    if (!id) return;
    if (e.shiftKey) choose(range(S.sel, S.list, id, e.ctrlKey || e.metaKey));
    else if (e.ctrlKey || e.metaKey || el.closest(".inbox-tick")) choose(toggle(S.sel, id));
    else choose(only(id));
  }, { signal });
  root.addEventListener("dblclick", (e) => {
    const t = (e.target as Element).closest<HTMLElement>(".inbox-tile");
    // The first click may have moved the pictures: it is about the one that click chose.
    if (t && !(e.target as Element).closest(".inbox-tick")) openLb(S.sel.cur ?? t.dataset.id!);
  }, { signal });
  $<HTMLSelectElement>("[data-sort]").addEventListener("change", (e) => {
    S.sort = (e.target as HTMLSelectElement).value as Sort;
    places = null;
    render();
    if (S.sel.cur) grid.scrollTo(S.list.indexOf(S.sel.cur));
  }, { signal });
  doc.addEventListener("click", (e) => {
    if ((e.target as Element).closest?.("[data-trash-undo]")) undoTrash();
  }, { signal });

  // On the document: after a click on blank space the focus is on <body>, and Ctrl+A must still
  // select pictures, not the page's text (s5). A modal stops the key before it gets here.
  doc.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const t = e.target as Element;
    const loose = t === doc.body && doc.body.dataset.view === "inbox" && !doc.querySelector('[aria-modal="true"]');
    if (!loose && !root.contains(t)) return;
    if (isTextEntry(t) || t.matches?.('input[type="radio"], select') || t.closest?.(".board-menu, .pk-chips")) return; // the caret, the radios
    const onGrid = loose || !!t.closest(".inbox-grid");
    const mod = e.ctrlKey || e.metaKey;
    const letter = letterOf(e);
    const take = (fn: () => void) => (e.preventDefault(), fn());
    if (e.altKey) return;
    if (mod && !e.shiftKey && letter === "a") return take(() => S.list.length && choose(all(S.sel, S.list)));
    const how = e.shiftKey ? "extend" : mod ? "look" : "select";
    if (mod && (e.shiftKey || !onGrid)) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") return take(() => step(e.key === "ArrowRight" ? 1 : -1, how));
    if (onGrid && (e.key === "ArrowDown" || e.key === "ArrowUp")) return take(() => step(e.key === "ArrowDown" ? grid.cols() : -grid.cols(), how));
    if (onGrid && /^(Home|End|Page(Up|Down))$/.test(e.key)) return take(() => jump(e.key, how));
    if (onGrid && mod && e.key === " " && S.sel.cur) return take(() => choose(toggle(S.sel, S.sel.cur!)));
    if (mod) return;
    if (e.key === "Escape" && S.sel.ids.size) return take(ACTS.clear);
    // Only from the pictures or their bar, never from the tagging panel or a lost focus; a held key takes one.
    if (e.key === "Delete" ? t.closest(".inbox-grid, .lib-bar") : e.key === "Backspace" && t.closest(".inbox-grid")) // a Mac's Delete key sends Backspace
      return take(e.repeat ? () => {} : S.mode === "trash" ? purgeChosen : () => void trash());
    if (!onGrid || S.mode === "trash") return;
    if (letter === "l") return take(() => S.sel.cur && openLb(S.sel.cur));
    if (letter === "b") return take(openBoards);
    if (letter === "t") return take(e.shiftKey ? ACTS.same : openTag);
    // 1-9 choose an operation in the docked picker, which then has the keyboard.
    const ops = digitOf(e) ? dockEl.querySelector<HTMLElement>('.pk-ops [tabindex="0"]') : null;
    if (ops) take(() => (ops.focus(), ops.dispatchEvent(new KeyboardEvent("keydown", { key: e.key, code: e.code, bubbles: true, cancelable: true }))));
  }, { signal });

  const unsubscribe = store.subscribe((c) => {
    places = null;
    if (c.reset) {
      modal?.close();
      const was = menu;
      menu = null; // so that closing it opens no panel for a picture that is gone
      was?.close();
      deps.closePicker();
      S.sel = NONE; // another library: the same id is not the same item
      S.matches = null;
      S.given = [];
      S.trashed = [];
      if (S.mode === "matches") S.mode = "inbox";
    }
    const cur = S.sel.ids.size === 1 && S.sel.cur ? c.references.find((r) => r.id === S.sel.cur) : undefined;
    if (cur && S.mode !== "trash" && cur.tags.some((t) => !S.curTags.has(t.id))) S.given.push({ ids: [cur.id], tags: tagsOf(cur.tags) });
    if (c.trash) hideTrashNotice();
    render();
    noteTags();
    if (!c.scope && !c.scopeCleared) return;
    if (doc.body.dataset.view === "inbox") { // the button that did it may be gone
      if (!menu || store.scope !== null) return enter();
      // "Show all boards": the menu goes on, for the same pictures.
      if (!menu.el.contains(doc.activeElement)) menu.el.querySelector<HTMLElement>("input, button")?.focus();
      return;
    }
    menu?.close();
    deps.closePicker(); // its picture may be off the board now
  });
  render();

  function inboxAt(pick: () => string | undefined) {
    setMode("inbox");
    if (S.sel.cur && store.refs.get(S.sel.cur)?.tags.length) S.sel = NONE; // tagged, and left: done with (QA F2)
    S.sel = { ...S.sel, ids: new Set() };
    derive();
    const id = pick();
    if (id) return choose(only(id));
    render();
    deps.closePicker();
  }
  const focus = (i: number) => inboxAt(() => S.list[Math.max(0, Math.min(S.list.length - 1, i))]);
  /** By id, not index: a retained tagged item shifts indexes (fix round 1, I1). */
  const focusId = (id: string) => inboxAt(() => (S.list.includes(id) ? id : S.list[0]));
  function enter() {
    if (S.mode !== "inbox" || S.sel.ids.size > 1) return render(), focusTile(true);
    // The Inbox goes on where it was (O9-1), or with the next picture if that one was tagged meanwhile.
    const next = S.list.slice(Math.max(0, S.list.indexOf(S.sel.cur ?? ""))).find((id) => !store.refs.get(id)?.tags.length);
    if (next) focusId(next);
    else focus(0);
  }

  return {
    focus,
    focusId(id) {
      if (!store.inScope(id)) store.setScope(null); // asked for by name: it must show
      focusId(id);
    },
    enter,
    showMatches(ids, label) {
      if (ids.some((id) => store.refs.has(id) && !store.inScope(id))) store.setScope(null);
      S.matches = { ids: [...new Set(ids)], label };
      if (S.mode === "matches") S.sel = NONE;
      setMode("matches");
      grid.scrollTo(0); // the best one first, after other matches too
      render();
      menu?.close();
      deps.closePicker();
    },
    destroy() {
      life.abort();
      unsubscribe();
      menu?.close();
      modal?.close();
      grid.destroy();
    },
  };
}
