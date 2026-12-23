// Plan 4 Task 5: the Boards view. A list of boards, and the selected board's tiles in board
// order (windowed, so a 2,000-member board stays light). Reorder by pointer drag or Alt+←/→;
// each move is one `setBoardMembers` call and one undo step. Export copies to a folder. Enter,
// a double-click, Present and F5 show the pictures one by one in board order (A6).
import type { Api, Board, ExportReport, Reference } from "../api";
import { esc } from "../esc";
import { badgeHTML, byName, midHTML, tipOf } from "../grid/label";
import { mountWindowedGrid } from "../grid/windowed";
import { noticeIn } from "../importer";
import { letterOf } from "../keys";
import { openLightboxWithPicker } from "../lightbox/dock";
import { openPresent } from "../present/view";
import type { Store } from "../store";
import type { ViewHandle } from "../views";
import { boardErrorCopy, editMembers } from "./menu";

const SIZES = { small: 112, medium: 160, large: 280 };
type Size = keyof typeof SIZES;
/** Kept until Horus closes. */
let size: Size = "medium";
const FOOT = 24; // the title under a tile
const GAP = 8;
const OUTSIDE = "Choose a folder outside the library.";

/** `ids` with the item at `from` moved to `to`; out-of-range indices return `ids` itself. */
export function moveItem(ids: string[], from: number, to: number): string[] {
  if (from < 0 || to < 0 || from >= ids.length || to >= ids.length) return ids;
  const out = ids.slice();
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

/** T2's skip reasons carry raw OS text; the artist sees one of these instead. */
function skipCopy(reason: string): string {
  if (reason.startsWith("It is no longer in the library")) return "it is no longer in the library.";
  if (reason.startsWith("The original is missing") || reason.startsWith("invalid")) return "the original file is missing.";
  return "it couldn't be copied to that folder.";
}

export function mountBoards(root: HTMLElement, api: Api, store: Store, deps: { openReference(id: string): void }): ViewHandle {
  const life = new AbortController();
  const signal = life.signal;
  const say = noticeIn(document);
  const S = { board: null as string | null, renaming: false, focusAfter: null as string | null, focusAct: null as string | null, lastDest: "" };
  root.innerHTML = `
    <div class="bd">
      <nav class="bd-list" aria-label="Boards"><div class="bd-items"></div>
        <div class="bd-new-row"><input class="bd-new-name" type="text" aria-label="New board name" placeholder="Board name"><button type="button" class="fr-btn bd-new">New board</button></div></nav>
      <section class="bd-main" aria-label="Board">
        <header class="bd-head"></header>
        <p class="bd-msg" role="status"></p>
        <div class="bd-grid" role="list" aria-label="References on this board"></div>
        <div class="bd-empty" hidden>
          <p class="bd-empty-line">Boards are working sets for one piece.</p>
          <p class="bd-empty-hint">Name one in the list, or press <kbd>b</kbd> on any reference.</p>
        </div>
        <p class="bd-none none" hidden>Nothing on this board yet. In the Library, select pictures and press <kbd>b</kbd>.</p>
      </section>
    </div>`;
  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const board = (): Board | undefined => store.boards.find((b) => b.id === S.board);
  /** Members the library still has, in board order (lists aren't filtered by visible()). */
  const members = (b?: Board): Reference[] => (b?.referenceIds ?? []).flatMap((id) => store.refs.get(id) ?? []);
  const msg = (t: string, html = false) => (html ? ($(".bd-msg").innerHTML = t) : ($(".bd-msg").textContent = t));

  function tile(r: Reference): HTMLElement {
    const el = document.createElement("div");
    el.className = "bd-tile";
    el.setAttribute("role", "listitem");
    el.tabIndex = 0;
    el.dataset.id = r.id;
    el.setAttribute("aria-keyshortcuts", "Enter l Delete Alt+ArrowLeft Alt+ArrowRight");
    el.title = tipOf(r); // text, never markup
    el.innerHTML = `<span class="bd-plate"><img src="${esc(api.assetUrl(size === "large" ? r.thumb1024 : r.thumb256))}" alt="" loading="lazy" decoding="async" draggable="false">${badgeHTML(r)}</span>
      <span class="bd-title">${midHTML(r.title)}</span>
      <span class="bd-tools"><button type="button" class="text-btn" data-act="open">Open</button><button type="button" class="text-btn" data-act="remove" aria-label="Remove ${esc(r.title)} from this board">Remove</button></span>`;
    return el;
  }
  const grid = mountWindowedGrid<Reference>($(".bd-grid"), { items: [], tile: SIZES[size], gap: GAP, foot: FOOT, render: tile, key: (r) => r.id });

  function renderList() {
    const nav = $(".bd-items");
    nav.innerHTML = store.boards.length
      ? `<ul>${store.boards
          .map((b) => `<li><button type="button" class="bd-pick" data-board="${esc(b.id)}"${b.id === S.board ? ' aria-current="true"' : ""}><span>${esc(b.name)}</span> <span class="count">${members(b).length}</span></button></li>`)
          .join("")}</ul>`
      : `<p class="none">No boards yet.</p>`; // the main area says how to start one (design judgement #4)
  }

  /** Rewrites the header; keyboard focus stays on the control it was on (by its data-act), or
   * moves to `S.focusAct` when one is pending (Rename after Esc or a save). */
  function renderHead() {
    const b = board();
    const head = $(".bd-head");
    const active = document.activeElement;
    const want = S.focusAct ?? (head.contains(active) ? (active as HTMLElement).dataset.act : undefined);
    S.focusAct = null;
    if (!b) {
      head.innerHTML = "";
      return;
    }
    const scoped = store.scope === b.id;
    head.innerHTML = `${S.renaming ? `<input class="bd-rename" type="text" aria-label="Board name" value="${esc(b.name)}">` : `<h2 class="bd-name">${esc(b.name)}</h2>`}
      <div class="bd-actions">
        <button type="button" class="text-btn bd-scope" data-act="scope" aria-pressed="${scoped}">Show only this board</button>
        <button type="button" class="text-btn" data-act="present" aria-keyshortcuts="F5"${members(b).length ? "" : " disabled"}>Present</button>
        <button type="button" class="text-btn" data-act="sort">Sort by name</button>
        <button type="button" class="text-btn" data-act="rename">Rename</button>
        <button type="button" class="text-btn" data-act="export">Export board to folder…</button>
        <span class="sep" aria-hidden="true"></span>
        <button type="button" class="text-btn" data-act="delete">Delete</button>
      </div>
      <div class="bd-sizes" role="group" aria-label="Tile size">${Object.keys(SIZES)
        .map((k) => `<button type="button" class="text-btn" data-act="${k}" aria-pressed="${k === size}">${k[0].toUpperCase()}${k.slice(1)}</button>`)
        .join("")}</div>`;
    if (S.renaming) {
      const input = $<HTMLInputElement>(".bd-rename");
      input.focus();
      input.select();
    } else if (want) head.querySelector<HTMLElement>(`[data-act="${want}"]`)?.focus();
  }

  function render() {
    const before = S.board;
    if (!board()) S.board = store.boards[0]?.id ?? null;
    if (S.board !== before) msg(""); // a delete prompt (or an error) belongs to the board it was for
    renderList();
    renderHead();
    $(".bd-empty").hidden = store.boards.length > 0;
    const refs = members(board());
    $(".bd-none").hidden = !board() || refs.length > 0;
    const wasIn = $(".bd-grid").contains(document.activeElement);
    grid.update(refs);
    if (S.focusAfter != null) {
      focusTile(S.focusAfter);
      S.focusAfter = null;
    } else if (wasIn && !refs.length) $<HTMLElement>('.bd-pick[aria-current="true"]')?.focus(); // the last tile went
  }
  /** By id, so it is the picture itself wherever it is now (s2). A tile in sight never scrolls (D19). */
  function focusTile(id: string) {
    const i = members(board()).findIndex((r) => r.id === id);
    if (i < 0) return;
    grid.scrollTo(i);
    $(`.bd-tile[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  /** At most one `setBoardMembers` call, in its turn; `focus` is the picture to focus once the Change lands. */
  function setMembers(edit: (b: Board) => string[] | null, focus?: string) {
    const b = board();
    if (!b) return;
    msg("");
    editMembers(api, store, b.id, edit, (c) => {
      if (focus != null) S.focusAfter = focus;
      store.apply(c);
    }).catch((err) => msg(boardErrorCopy(err, store, b.name)));
  }
  /** A new order for the shown members only; an id the library doesn't show (a hidden, bad-hash
   * reference) keeps its slot instead of being dropped (final review M0a). */
  const place = (b: Board, vis: string[]) => {
    let k = 0;
    return b.referenceIds.map((id) => (store.refs.has(id) ? vis[k++] : id));
  };
  /** `to` gives the new place from the board's order when the move's turn comes. */
  const move = (id: string, to: (ids: string[], from: number) => number) =>
    setMembers((b) => {
      const ids = members(b).map((r) => r.id), from = ids.indexOf(id), at = to(ids, from);
      const vis = moveItem(ids, from, at);
      return vis === ids || from === at ? null : place(b, vis);
    }, id);
  const sortByName = () =>
    setMembers((b) => {
      const refs = members(b), sorted = [...refs].sort(byName);
      if (sorted.some((r, i) => r !== refs[i])) return place(b, sorted.map((r) => r.id));
      msg("Already in order by name.");
      return null;
    });
  const remove = (id: string) => setMembers((b) => b.referenceIds.filter((x) => x !== id)); // hidden ids stay (M0a)

  let modal: { close(): void } | null = null;
  /** From `id` (the first picture without one); closing goes back to the tile last shown, or to the
   * button it was opened with. */
  function present(id: string | null) {
    const from = document.activeElement as HTMLElement | null;
    const act = from?.dataset.act; // the head may be written again meanwhile
    modal = openPresent(api, store, members(board()).map((r) => r.id), id, (last) => {
      const back = act ? $(`.bd-head [data-act="${act}"]`) : null;
      if (back) back.focus();
      else focusTile(last);
    });
  }
  // On the document: F5 works wherever the focus is in this view, and never reloads it.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "F5" || e.defaultPrevented || document.body.dataset.view !== "boards") return;
    e.preventDefault();
    if (!document.querySelector('[aria-modal="true"]')) present((document.activeElement as Element).closest<HTMLElement>(".bd-tile")?.dataset.id ?? null);
  }, { signal });

  async function exportBoard() {
    const b = board();
    if (!b) return;
    const dest = await api.pickFolder("Export board to folder");
    if (!dest) return;
    let report: ExportReport;
    try {
      report = await api.exportBoard(b.id, dest);
    } catch (err) {
      say(`<p>${String(err) === OUTSIDE ? OUTSIDE : "Horus couldn't write to that folder. Choose another."}</p>`);
      return;
    }
    S.lastDest = report.folder; // the new dated folder (s7)
    const n = report.written.length, m = report.skipped.length;
    const reasons = report.skipped
      .map(([id, why]) => `<li>${esc(store.refs.get(id)?.title ?? "A reference")}: ${esc(skipCopy(why))}</li>`)
      .join("");
    say(
      `<p>Exported ${n} to ${esc(report.folder)}${m ? ` · ${m} skipped` : ""}${report.credits ? "" : " · credits.txt was not written"}</p>` +
        (m ? `<details><summary>Why some were skipped</summary><ul>${reasons}</ul></details>` : "") +
        `<p><button type="button" class="text-btn" data-act="reveal">Show in folder</button></p>`,
    );
  }
  // The notice lives outside this view; its "Show in folder" (revealItemInDir) is wired here, once.
  document.addEventListener("click", (e) => {
    if ((e.target as Element).closest?.('#import-notice [data-act="reveal"]') && S.lastDest) void api.revealFolder(S.lastDest).catch(() => {});
  }, { signal });

  function rename(name: string) {
    const b = board();
    if (!b) return;
    api.renameBoard(b.id, name).then(
      (c) => {
        S.renaming = false;
        S.focusAct = "rename";
        store.apply(c);
      },
      (err) => msg(boardErrorCopy(err, store, name)),
    );
  }

  /** New board (design judgement #4): an empty board, named as typed. */
  function createEmpty() {
    const name = $<HTMLInputElement>(".bd-new-name").value;
    msg("");
    api.createBoard(name, []).then(
      (c) => {
        if (signal.aborted) return;
        $<HTMLInputElement>(".bd-new-name").value = "";
        if (c.created) S.board = c.created;
        store.apply(c);
        $<HTMLElement>('.bd-pick[aria-current="true"]')?.focus(); // on the board just made
      },
      (err) => signal.aborted || msg(boardErrorCopy(err, store, name)),
    );
  }

  root.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t.closest(".bd-new")) return createEmpty();
    const pick = t.closest<HTMLElement>(".bd-pick");
    if (pick) {
      S.board = pick.dataset.board!;
      S.renaming = false;
      msg("");
      return render();
    }
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    const b = board();
    if (!act || !b) return;
    const id = t.closest<HTMLElement>(".bd-tile")?.dataset.id;
    if (act === "open" && id) deps.openReference(id);
    else if (act === "remove" && id) remove(id);
    else if (act === "present") present(null);
    else if (act === "sort") sortByName();
    else if (act in SIZES) {
      size = act as Size;
      grid.setTile(SIZES[size]);
      renderHead();
    }
    else if (act === "scope") store.setScope(store.scope === b.id ? null : b.id);
    else if (act === "rename") {
      S.renaming = true;
      renderHead();
    } else if (act === "export") void exportBoard();
    else if (act === "delete")
      msg(`Delete ${esc(b.name)}? You can undo this. <button type="button" class="text-btn" data-act="delete-yes" data-board="${esc(b.id)}">Delete</button> <button type="button" class="text-btn" data-act="delete-no">Cancel</button>`, true);
    else if (act === "delete-no") msg("");
    else if (act === "delete-yes") {
      msg("");
      if (t.closest<HTMLElement>("[data-board]")?.dataset.board !== b.id) return; // a stale prompt
      api.deleteBoard(b.id).then((c) => store.apply(c), (err) => msg(boardErrorCopy(err, store, b.name)));
    }
  }, { signal });

  root.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (t.classList.contains("bd-new-name") && e.key === "Enter" && !e.isComposing) return createEmpty();
    if (t.classList.contains("bd-rename")) {
      if (e.key === "Enter" && !e.isComposing) rename((t as HTMLInputElement).value);
      else if (e.key === "Escape") {
        S.renaming = false;
        S.focusAct = "rename";
        renderHead();
      }
      return;
    }
    const el = t.closest<HTMLElement>(".bd-tile");
    if (t === el && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const id = el.dataset.id!;
      const act = e.key === "Enter" ? () => present(id)
        : e.key === "Delete" || e.key === "Backspace" ? () => e.repeat || remove(id) // off this board only; it stays in the library. A held key takes one
        : letterOf(e) === "l" ? () => (modal = openLightboxWithPicker(api, store, id, { list: members(board()).map((r) => r.id), open: deps.openReference, onClose: focusTile }))
        : null;
      if (act) return (e.preventDefault(), void act());
    }
    if (!el || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    move(el.dataset.id!, (_, i) => i + (e.key === "ArrowRight" ? 1 : -1));
  }, { signal });

  root.addEventListener("dblclick", (e) => {
    const t = e.target as Element;
    const id = t.closest("button") ? undefined : t.closest<HTMLElement>(".bd-tile")?.dataset.id;
    if (id) present(id);
  }, { signal });

  // Reorder by drag: pointer events only, never HTML5 DnD (audit #2). A ghost follows the pointer,
  // and a line shows the gap it would land in, the blank end of the board included (s8).
  let drag: { from: number; x: number; y: number; moved: boolean; ghost: HTMLElement | null; line: HTMLElement | null } | null = null;
  /** The gap under the pointer, or null outside the grid. */
  const slot = (e: MouseEvent) => {
    const box = $(".bd-grid").getBoundingClientRect();
    return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom ? null : grid.slotAt(e.clientX, e.clientY);
  };
  const endDrag = () => {
    drag?.ghost?.remove();
    drag?.line?.remove();
    drag = null;
  };
  root.addEventListener("pointerdown", (e) => {
    const el = (e.target as Element).closest<HTMLElement>(".bd-tile");
    if (!el || e.button !== 0 || (e.target as Element).closest("button")) return;
    el.setPointerCapture?.(e.pointerId);
    drag = { from: +el.dataset.i!, x: e.clientX, y: e.clientY, moved: false, ghost: null, line: null };
  }, { signal });
  root.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 4) return;
    if (!drag.ghost) {
      const src = $(`.bd-tile[data-i="${drag.from}"]`);
      drag.ghost = document.createElement("div");
      drag.ghost.className = "bd-ghost";
      drag.ghost.setAttribute("aria-hidden", "true");
      drag.ghost.innerHTML = src?.querySelector(".bd-plate")?.outerHTML ?? "";
      drag.line = document.createElement("div");
      drag.line.className = "bd-line";
      drag.line.setAttribute("aria-hidden", "true");
      document.body.append(drag.ghost, drag.line);
    }
    drag.moved = true;
    drag.ghost.style.setProperty("--x", `${e.clientX}px`);
    drag.ghost.style.setProperty("--y", `${e.clientY}px`);
    const at = slot(e);
    drag.line!.hidden = !at;
    if (at) for (const k of ["x", "y", "h"] as const) drag.line!.style.setProperty(`--${k}`, `${at[k]}px`);
  }, { signal });
  root.addEventListener("pointerup", (e) => {
    if (!drag) return;
    const { from, moved } = drag;
    endDrag();
    if (!moved) return;
    const at = slot(e)?.index;
    if (at == null) return;
    const shown = members(board()).map((r) => r.id), next = shown[at]; // the gap before this picture; none is the end
    move(shown[from], (ids, i) => {
      const k = next === undefined ? ids.length : ids.indexOf(next);
      return k > i ? k - 1 : k; // the gap's number counts the picture itself
    });
  }, { signal });
  root.addEventListener("pointercancel", endDrag, { signal });

  const unsubscribe = store.subscribe((c) => {
    if (c.reset) {
      modal?.close();
      S.board = null;
    }
    if (c.boards || c.references.length || c.removed.length || c.reset || c.scope || c.scopeCleared) render();
  });
  render();

  return {
    show: () => render(),
    hide: () => endDrag(),
    destroy() {
      life.abort();
      modal?.close();
      unsubscribe();
      endDrag();
      grid.destroy();
      root.innerHTML = "";
    },
  };
}
