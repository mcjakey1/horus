// Search by idea (option A): the combobox. Results come from the Rust `search` command;
// names and plain labels come from the taxonomy. Port of prototype renderResults/moveActive/choose.
// Plan 5 adds option B ("Looks similar") as its own group below, from the `similar` hook or a
// dropped image.
import type { Api, Hit, MatchField, SearchResult } from "./api";
import { applyCss } from "./css";
import { esc } from "./esc";

export type SearchHooks = {
  techniqueName(id: string): string;
  operationLabel(id: string): { name: string; plain: string; color: string };
  referenceTitle(id: string): string | undefined;
  /** The address of its small picture. */
  thumb?(id: string): string;
  onTechnique(id: string): void;
  onReference(id: string): void;
  /** The board the views are scoped to: only its pictures are searched. */
  scope?(): { id: string; name: string } | null;
  /** What the reference has in the field that holds the words `q`: "artist: Monet". */
  matchedIn?(id: string, field: MatchField, q: string): string;
  /** Plan 5 option B: reference ids that look like the words, best first. Absent while Find
   * similar is off (read on every keystroke, so it can come and go). */
  similar?: (q: string) => Promise<string[]>;
  /** While Find similar has not looked at every picture yet: "14 of 50 pictures". */
  soFar?(): string | null;
};

/** R16: option B runs the text encoder, so it waits for a pause in typing; option A never waits. */
export const SIMILAR_DEBOUNCE_MS = 150;
/** One letter is no search yet, save where one is a word (search.rs `MIN_QUERY_CHARS`, `unspaced`). */
export const tooShort = (q: string) => (q.match(/[\p{Alphabetic}\p{N}]/gu)?.length ?? 0) < 2 && !/[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff]/.test(q);
/** The "Looks similar" group shows at most this many references. */
const SIMILAR_ROWS = 4;
const FAILED = "Looks similar couldn't search just now. Try again.";
/** What the group shows: reference ids, or a quiet line. */
export type SimilarResults = { ids: string[] } | { note: string };

export type SearchHandle = {
  close(): void;
  /** Empties the box too: another library is open, and the words were for the last one. */
  clear(): void;
  /** A dropped image's search starts: takes the next response slot now, so a later typed query,
   * Esc or another drop makes this one stale. Apply "Searching…", then the answer. */
  beginDrop(): (r: SimilarResults) => void;
  /** The board scope changed: search again under it; otherwise repaint from what the list has (R15). */
  refresh(): void;
};

export function mountSearch(root: HTMLElement, api: Api, hooks: SearchHooks, signal?: AbortSignal): SearchHandle {
  const input = root.querySelector<HTMLInputElement>("#q")!;
  const ul = root.querySelector<HTMLUListElement>("#q-results")!;
  const box = input.closest<HTMLElement>(".search") ?? root;
  let activeId: string | null = null; // the selected option, kept across repaints
  let seq = 0; // drop stale responses when typing fast; shared by option A, option B and drops
  let found: SearchResult | null = null; // option A's answer, null before it arrives (and for a drop)
  let board: string | null = null; // the scope `found` was searched under
  let similar: "pending" | SimilarResults | null = null; // option B's group, null when absent
  let dropped = false; // the group answers an image, not words: no English hint
  let stale = false; // the rows still up are for the words before these: never opened
  let asked = false; // Enter came before these words' answer: its first row opens when it lands
  let timer: ReturnType<typeof setTimeout> | undefined;
  let live: HTMLElement | null = null; // option B's count for screen readers, made on first use

  function close() {
    seq++; // any in-flight response is now stale
    clearTimeout(timer);
    similar = null;
    found = null;
    activeId = null;
    stale = asked = false;
    announce("");
    ul.hidden = true;
    ul.innerHTML = ""; // nothing stale, option B's group included, waits in the hidden listbox
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  /** The words that were searched: the correction, when nothing matched as typed. */
  const searched = () => found?.corrected || input.value.trim();

  function row(h: Hit, k: number): string {
    if (h.kind === "technique") {
      const op = hooks.operationLabel(h.operationId);
      return `<li role="option" id="opt-${k}" data-t="${esc(h.id)}" aria-selected="false"><span class="sw" data-css="background:${op.color}"></span><span><b class="serif">${esc(hooks.techniqueName(h.id))}</b><small>${esc(op.plain)} · ${esc(op.name)}</small></span><span class="n">${h.count}</span></li>`;
    }
    const why = hooks.matchedIn?.(h.id, h.field, searched()) || "reference";
    return `<li role="option" id="opt-${k}" data-r="${esc(h.id)}" aria-selected="false">${look(h.id)}<span><b class="serif" title="${esc(hooks.referenceTitle(h.id) ?? h.id)}">${esc(hooks.referenceTitle(h.id) ?? h.id)}</b><small>${esc(why)}</small></span><span></span></li>`;
  }

  /** A picture is known by its look, not by its name (F6-2). */
  const look = (id: string) => (hooks.thumb ? `<img class="q-thumb" src="${esc(hooks.thumb(id))}" alt="" loading="lazy">` : `<span></span>`);

  const note = (text: string) => `<li class="q-note" role="presentation">${esc(text)}</li>`;
  const pictures = (n: number) => (n === 1 ? "1 picture" : `${n} pictures`);

  /** Option A: what matched, how much more there is, and a way to all of it. */
  function answer(): string {
    if (!found) return "";
    const { hits, techniques, references, corrected } = found;
    const shown = hits.filter((h) => h.kind === "technique" || hooks.referenceTitle(h.id) !== undefined);
    if (!shown.length && !references.length) {
      const scope = hooks.scope?.();
      const where = scope ? `Nothing on the board “${scope.name}” matches` : "Nothing matches";
      announce(`${where} “${input.value}”.`);
      return `<li class="empty" role="option" aria-disabled="true">${esc(where)} “${esc(input.value)}”. ${
        scope ? "Show all references to search the whole library, or try" : "Try"
      } a plain word like “shadow” or “empty space”, an artist, a title or a folder name. The Tree lists every technique.</li>`;
    }
    const techs = shown.filter((h) => h.kind === "technique").length;
    announce(`${corrected ? `Showing results for “${corrected}”. ` : ""}${pictures(references.length)}.`);
    return (
      (corrected ? note(`Showing results for “${corrected}”`) : "") +
      shown.map(row).join("") +
      (techniques > techs ? note(`${techs} of ${techniques} techniques shown. Type more to narrow them.`) : "") +
      (references.length > shown.length - techs
        ? `<li role="option" id="opt-all" data-all aria-selected="false"><span></span><span>Show all ${pictures(references.length)}</span><span></span></li>`
        : "")
    );
  }

  /** The "Looks similar" group: its own `role="group"`, after option A, no score (Global
   * Constraints); out-of-scope references drop out through `referenceTitle` (R15). */
  function group(): string {
    if (!similar) return "";
    let body: string;
    let count: number | null = null;
    if (similar === "pending") body = `<li class="sim-note" role="presentation">Searching…</li>`;
    else if ("note" in similar) body = `<li class="sim-note" role="presentation">${esc(similar.note)}</li>`;
    else {
      const ids = similar.ids.filter((id) => hooks.referenceTitle(id) !== undefined).slice(0, SIMILAR_ROWS);
      count = ids.length;
      const rows = ids.map((id, k) => `<li role="option" id="opt-s${k}" class="sim-opt" data-r="${esc(id)}" aria-selected="false">${look(id)}<span><b class="serif" title="${esc(hooks.referenceTitle(id)!)}">${esc(hooks.referenceTitle(id)!)}</b><small>reference · looks alike</small></span><span></span></li>`);
      const soFar = hooks.soFar?.(); // F6-1: no answer about the whole library yet
      body = rows.join("") || (soFar ? "" : `<li class="sim-note" role="presentation">Nothing ${hooks.scope?.() ? "on this board" : "in this library"} looks like that yet.</li>`);
      if (soFar) body += `<li class="sim-note" role="presentation">Horus has looked at ${esc(soFar)} so far${rows.length ? "" : " and found none like that"}.</li>`;
    }
    if (count !== null) announce(count === 1 ? "1 looks similar" : `${count} look similar`);
    // decision 3: the hint is about words, so a dropped image's group goes without it.
    const hint = dropped ? "" : `<small id="q-sim-hint">Works best in English.</small>`;
    return `<li class="sim-group" role="presentation"><ul role="group" aria-label="Looks similar"${dropped ? "" : ` aria-describedby="q-sim-hint"`}><li class="sim-head" role="presentation">Looks similar${hint}</li>${body}</ul></li>`;
  }

  /** A polite live line beside the listbox: how much matched, and option B's rows, which arrive later. */
  function announce(text: string) {
    if (!live && !text) return;
    if (!live) {
      live = document.createElement("p");
      live.className = "sr-only";
      live.setAttribute("aria-live", "polite");
      box.append(live);
    }
    if (live.textContent !== text) live.textContent = text;
  }

  function paint() {
    ul.innerHTML = answer() + group();
    applyCss(ul);
    // Option B can land after an arrow key: keep that option selected, else the first.
    const opts = [...ul.querySelectorAll<HTMLElement>("li[id]")];
    const on = opts.find((li) => li.id === activeId) ?? opts[0];
    activeId = on?.id ?? null;
    opts.forEach((li) => li.setAttribute("aria-selected", String(li === on)));
    ul.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (on) input.setAttribute("aria-activedescendant", on.id);
    else input.removeAttribute("aria-activedescendant");
  }

  async function render() {
    const q = input.value;
    clearTimeout(timer);
    if (tooShort(q)) return close();
    const mine = ++seq;
    found = null; // a new query: nothing of the last one's answer shows
    activeId = null;
    dropped = asked = false;
    stale = true;
    // R16: option B waits for typing to pause; the group says so meanwhile.
    const findSimilar = hooks.similar;
    similar = findSimilar ? "pending" : null;
    if (findSimilar) {
      timer = setTimeout(() => {
        findSimilar(q).then(
          // Not once Find similar turned off meanwhile (off means absent).
          (ids) => mine === seq && hooks.similar && ((similar = { ids }), paint()),
          () => mine === seq && hooks.similar && ((similar = { note: FAILED }), paint()),
        );
      }, SIMILAR_DEBOUNCE_MS);
    }
    await lookUp(mine);
  }

  /** Option A under the current board; an answer for an older query or board is dropped. */
  async function lookUp(mine: number) {
    const under = (board = hooks.scope?.()?.id ?? null);
    const got = await api.search(input.value, under).catch((): SearchResult => ({ hits: [], techniques: 0, references: [] }));
    if (mine !== seq || under !== board) return;
    found = got;
    if (stale) activeId = null; // a "Looks similar" row that came first was not chosen
    stale = false;
    paint();
    if (asked) choose(selected());
    asked = false;
  }

  // The drop target has no keyboard path of its own: the Reference view's "Looks similar" tab
  // gives the same search from the keyboard.
  function beginDrop() {
    const mine = ++seq;
    clearTimeout(timer);
    return (r: SimilarResults) => {
      if (mine !== seq) return; // typed, Esc'd or dropped again meanwhile
      found = null;
      activeId = null;
      dropped = true;
      stale = asked = false;
      input.value = "";
      similar = r;
      paint();
      input.focus();
    };
  }

  function move(d: number) {
    const opts = [...ul.querySelectorAll<HTMLLIElement>("li[id]")];
    if (!opts.length || stale) return;
    const at = opts.findIndex((li) => li.id === activeId);
    const next = opts[(at + d + opts.length) % opts.length];
    activeId = next.id;
    opts.forEach((o) => o.setAttribute("aria-selected", String(o === next)));
    input.setAttribute("aria-activedescendant", next.id);
    next.scrollIntoView?.({ block: "nearest" });
  }

  const selected = () => ul.querySelector<HTMLElement>('li[aria-selected="true"][id]');
  function choose(li: HTMLElement | null) {
    if (!li || stale) return;
    const all = "all" in li.dataset && { ids: found!.references, label: searched() };
    input.value = "";
    close();
    input.blur(); // the next key is a shortcut for what was opened, never more typing
    if (all) document.dispatchEvent(new CustomEvent("horus:show-matches", { detail: all })); // the Library view opens them
    else if (li.dataset.t) hooks.onTechnique(li.dataset.t);
    else if (li.dataset.r) hooks.onReference(li.dataset.r);
  }

  input.addEventListener("input", () => void render(), { signal });
  const clear = () => {
    input.value = "";
    close();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (ul.hidden) return void render(); // back in the box: its words' list again
      move(e.key === "ArrowDown" ? 1 : -1);
    }
    if (e.key === "Enter") {
      if (ul.hidden && !stale) return void render(); // the same (F3-2)
      asked = stale;
      choose(selected());
    }
    if (e.key === "Escape") {
      clear();
      input.blur();
    }
  }, { signal });
  input.addEventListener("click", () => {
    if (ul.hidden && !stale) void render();
  }, { signal });
  // The list covers the page, so it closes once the keyboard is elsewhere in it (F3-1). Another
  // program's window in front leaves the box its keyboard: then the list stays.
  box.addEventListener("focusout", (e) => {
    if (!box.contains(e.relatedTarget as Node | null) && document.activeElement !== e.target) close();
  }, { signal });
  ul.addEventListener("mousedown", (e) => e.preventDefault(), { signal }); // a click on a row never leaves the box
  ul.addEventListener("click", (e) => choose((e.target as Element).closest<HTMLElement>("li[id]")), { signal });
  // A pointer down anywhere outside the search closes the list (a dropped image's list too).
  document.addEventListener("pointerdown", (e) => {
    if (!ul.hidden && !box.contains(e.target as Node)) close();
  }, { signal });
  /** Scope changed: the words are searched again, and the old board's rows go at once. Find similar
   * turned off: an open list drops option B (off means absent). */
  function refresh() {
    if (!hooks.similar) clearTimeout(timer); // a debounced option B never starts
    if (ul.hidden) return;
    if (!dropped && board !== (hooks.scope?.()?.id ?? null)) void render();
    if (!hooks.similar && similar) {
      similar = null;
      if (!found) return close(); // the list held only a dropped image's group
    }
    paint();
  }

  return { close, clear, beginDrop, refresh };
}
