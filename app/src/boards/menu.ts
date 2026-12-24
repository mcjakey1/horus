// Plan 4 Task 5: the board menu for one reference (`b` in the Reference view, or its "Boards…"
// button), or for the Library's selection (s5): a box is ticked when every picture is on the board
// and half-ticked when some are. A checkbox per board, then "New board…". Each change is one undo step.
// Under "Show only this board" it has that board alone, as the Boards list does (P10-6).
import type { Api, Board, Change } from "../api";
import { esc } from "../esc";
import type { Store } from "../store";

/** Board wire codes (Task 1) to copy; anything else, raw OS text included, gets the generic line.
 * `typed` names the board in BoardNameTaken when its id is no longer in the store. */
export function boardErrorCopy(err: unknown, store: Store, typed: string): string {
  const code = String(err);
  if (code.startsWith("BoardNameTaken:")) {
    const name = store.boards.find((b) => b.id === code.slice("BoardNameTaken:".length))?.name ?? typed.trim();
    return `A board called ${name} already exists.`;
  }
  if (code === "EmptyName") return "Give the board a name.";
  if (code.startsWith("UnknownBoard:")) return "That board is gone. It may have been undone.";
  return "That change didn't save. Try again.";
}

const queues = new WeakMap<Store, Promise<void>>();
/** One edit of a board's pictures. Edits run one at a time, and `edit` gets the board as the one
 * before left it, so a quick second edit never puts an old list back; null changes nothing. */
export function editMembers(api: Api, store: Store, boardId: string, edit: (b: Board) => string[] | null, land: (c: Change) => void = store.apply): Promise<void> {
  const job = (queues.get(store) ?? Promise.resolve()).then(async () => {
    const b = store.boards.find((x) => x.id === boardId);
    const ids = b && edit(b);
    if (ids) land(await api.setBoardMembers(boardId, ids));
  });
  queues.set(store, job.catch(() => {})); // a refused edit never blocks the next
  return job;
}

export function mountBoardMenu(anchor: HTMLElement, api: Api, store: Store, refId: string | string[], onClose?: () => void): { close(): void; el: HTMLElement } {
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const refIds = typeof refId === "string" ? [refId] : refId;
  const el = document.createElement("section");
  el.className = "board-menu";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", refIds.length > 1 ? `Boards for ${refIds.length} pictures` : `Boards for ${store.refs.get(refIds[0])?.title ?? "this reference"}`);
  const $ = <T extends Element = HTMLElement>(s: string) => el.querySelector<T>(s)!;

  /** Rewrites the list. Focus on a board's box stays on that box (final review I2), and never leaves
   * the menu with a control that is gone; `focusId` moves it to another one (a board just created). */
  function render(focusId?: string) {
    const had = el.contains(document.activeElement);
    const was = (document.activeElement as HTMLElement | null)?.dataset.board;
    const only = store.scope !== null;
    const shown = store.boards.filter((b) => !only || b.id === store.scope);
    const rows = shown
      .map((b) => {
        const on = refIds.every((id) => b.referenceIds.includes(id));
        return `<li><label><input type="checkbox" data-board="${esc(b.id)}"${on ? " checked" : ""}> <span>${esc(b.name)}</span> <span class="count">${b.referenceIds.length}</span></label></li>`;
      })
      .join("");
    $(".bm-list").innerHTML = (rows || `<li class="none">No boards yet.</li>`) + (only ? `<li><button type="button" class="text-btn" data-scope-clear>Show all boards</button></li>` : "");
    $(".bm-new").hidden = only;
    const boxes = [...el.querySelectorAll<HTMLInputElement>("input[data-board]")];
    boxes.forEach((box, i) => {
      box.indeterminate = !box.checked && refIds.some((id) => shown[i].referenceIds.includes(id));
    });
    if (focusId || (had && !el.contains(document.activeElement)))
      (boxes.find((i) => i.dataset.board === (focusId ?? was)) ?? boxes[0] ?? $(".bm-close")).focus();
  }

  el.innerHTML = `
    <h3 class="bm-head">Boards</h3>
    <ul class="bm-list"></ul>
    <div class="bm-create-row" hidden>
      <input class="bm-name" type="text" aria-label="New board name" placeholder="Board name">
      <button type="button" class="bm-create">Create</button>
    </div>
    <p class="bm-msg" role="status"></p>
    <div class="bm-actions"><button type="button" class="text-btn bm-new">New board…</button><button type="button" class="text-btn bm-close">Close</button></div>`;
  render();
  const say = (t: string) => ($(".bm-msg").textContent = t);

  el.addEventListener("change", (e) => {
    const box = (e.target as Element).closest<HTMLInputElement>("input[data-board]");
    const b = box && store.boards.find((x) => x.id === box.dataset.board);
    if (!box || !b) return;
    // Added at the end; pictures already on the board keep their place.
    const on = box.checked;
    say("");
    editMembers(api, store, b.id, ({ referenceIds: ids }) => (on ? [...new Set([...ids, ...refIds])] : ids.filter((id) => !refIds.includes(id)))).then(
      () => render(),
      (err) => (say(boardErrorCopy(err, store, b.name)), render()),
    );
  });

  function create() {
    const name = $<HTMLInputElement>(".bm-name").value;
    say("");
    api.createBoard(name, refIds).then(
      (c) => {
        store.apply(c);
        $<HTMLInputElement>(".bm-name").value = "";
        $(".bm-create-row").hidden = true; // it held focus: the new board's box takes it
        render(c.created ?? undefined);
      },
      (err) => say(boardErrorCopy(err, store, name)),
    );
  }
  $(".bm-new").addEventListener("click", () => {
    $(".bm-create-row").hidden = false;
    $<HTMLInputElement>(".bm-name").focus();
  });
  $(".bm-create").addEventListener("click", create);
  $(".bm-close").addEventListener("click", () => close());
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Enter" && !e.isComposing && (e.target as Element).classList.contains("bm-name")) {
      e.preventDefault();
      create();
    }
  });

  // An undo, an import or another view's edit changes the boards while the menu is open (M5).
  const unsubscribe = store.subscribe((c) => void ((c.boards || c.reset || c.scope || c.scopeCleared) && render()));
  let open = true;
  function close() {
    if (!open) return;
    open = false;
    unsubscribe();
    el.remove();
    if (opener?.isConnected) opener.focus();
    onClose?.();
  }
  anchor.prepend(el);
  (el.querySelector<HTMLElement>("input[data-board]") ?? $(".bm-new")).focus();
  return { close, el };
}
