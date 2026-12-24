// Plan 4 Task 4: links the artist draws, with a "why" note (SPEC §4). Links are always shown,
// listed first, and never part of any score. One link per unordered pair (Decision 2).
import type { Api, Link, Scored, SearchResult } from "../api";
import { esc } from "../esc";
import { tooShort } from "../search";
import type { Store } from "../store";

/** The "Linked by you" group first, then the scored rest with the linked ones removed, so no
 * reference appears twice. `links` keep their order (newest first from `store.linksFor`). */
export function linkedFirst(
  related: Scored[],
  links: Link[],
  focus: string,
): { linked: { link: Link; other: string; score?: number }[]; rest: Scored[] } {
  const score = new Map(related.map((x) => [x.id, x.score]));
  const linked = links
    .map((link) => ({ link, other: link.fromRef === focus ? link.toRef : link.fromRef }))
    .filter((x) => x.other !== focus)
    .map((x) => ({ ...x, score: score.get(x.other) }));
  const ids = new Set(linked.map((x) => x.other));
  return { linked, rest: related.filter((x) => !ids.has(x.id)) };
}

/** Wire codes (Task 1) to copy. Anything else, raw OS text included, gets the generic line. */
export function linkErrorCopy(err: unknown): string {
  const code = String(err);
  if (code === "SelfLink") return "A reference can't link to itself.";
  if (code === "EmptyWhy") return "Say why these are connected.";
  if (code.startsWith("DuplicateLink:")) return "These two are already linked — edit the note instead.";
  if (code.startsWith("UnknownLink:")) return "That link is gone. It may have been undone."; // e.g. a double-clicked Delete (M3)
  return "That change didn't save. Try again.";
}

let uid = 0;
const SHOWN = 50; // the most pictures the box lists
/** Reasons begun and not saved, until Horus closes: opening another picture closes the form, and never
 * loses the words (F10-2). Kept under the library and the link, or the two pictures. */
const drafts = new Map<string, { toRef: string | null; why: string }>();

/** The link editor: a new link from `fromRef` (to `toRef`, or picked in the combobox), or an
 * edit of `linkId`. It closes itself after a save. */
export function mountLinkEditor(
  root: HTMLElement,
  api: Api,
  store: Store,
  opts: { fromRef: string; toRef?: string; linkId?: string },
): { close(): void; el: HTMLElement } {
  const name = `le${++uid}`;
  const library = store.root; // the one these words are for: a switch closes the box once the next one is open
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const title = (id: string) => store.refs.get(id)?.title ?? id;
  const st = {
    linkId: opts.linkId ?? null as string | null,
    toRef: opts.toRef ?? null as string | null,
    active: 0,
    busy: false,
  };
  const existing = () => (st.linkId ? store.links.find((l) => l.id === st.linkId) : undefined);
  const otherOf = (l: Link) => (l.fromRef === opts.fromRef ? l.toRef : l.fromRef);
  if (st.linkId) {
    const l = existing();
    if (l) st.toRef = otherOf(l);
  }

  const el = document.createElement("section");
  el.className = "link-editor";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Link two references");
  el.innerHTML = `
    <h3 class="le-head">Link <b>${esc(title(opts.fromRef))}</b> to…</h3>
    <div class="le-pick"></div>
    <p class="le-current" hidden></p>
    <label class="le-label" for="${name}-why">Why are these connected?</label>
    <textarea class="le-why" id="${name}-why" rows="3"></textarea>
    <p class="le-msg" role="status"></p>
    <div class="le-actions">
      <button type="button" class="text-btn le-cancel">Cancel</button>
      <button type="button" class="le-save" disabled>Save link</button>
    </div>`;
  const $ = <T extends Element = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const why = $<HTMLTextAreaElement>(".le-why");
  const save = $<HTMLButtonElement>(".le-save");
  const msg = $(".le-msg");

  let seq = 0; // drops the answers to earlier words
  let found: SearchResult | null = null; // what the words found, best first; null while there are none
  let stale = false; // the rows still up are for the words before these: no key chooses one
  let asked = false; // Enter came before these words' answer: its first row is chosen when it lands
  /** The words go to the search at the top of the window: this box finds what that one does (F10-1),
   * and under "Show only this board" it keeps to that board too (P10-5). */
  function ask() {
    const q = $<HTMLInputElement>(".le-q").value;
    const mine = ++seq;
    const show = (r: SearchResult | null) => {
      if (mine !== seq || st.toRef) return; // typed on, or chosen
      found = r;
      st.active = 0;
      stale = false;
      renderOpts();
      if (asked) chooseActive();
    };
    stale = true;
    asked = false;
    if (tooShort(q)) show(null);
    else api.search(q, store.scope).then(show, () => show({ hits: [], techniques: 0, references: [] }));
  }

  function renderPick() {
    const pick = $(".le-pick");
    if (st.toRef) {
      pick.innerHTML = `<p class="le-to">to <b>${esc(title(st.toRef))}</b></p>`;
      return;
    }
    pick.innerHTML = `
      <input class="le-q" type="text" role="combobox" aria-expanded="true" aria-autocomplete="list"
        aria-controls="${name}-opts" aria-label="Find a reference by artist, title, folder, note or technique" placeholder="Find a reference…">
      <ul class="le-opts" id="${name}-opts" role="listbox" aria-label="References"></ul>
      <p class="le-none" role="status"></p>`;
    const q = $<HTMLInputElement>(".le-q");
    q.addEventListener("input", ask);
    q.addEventListener("keydown", (e) => {
      const n = $(".le-opts").children.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (n && !stale) st.active = (st.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
        renderOpts();
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        asked = stale;
        if (!stale) chooseActive();
      }
    });
    $(".le-opts").addEventListener("click", (e) => {
      const id = (e.target as Element).closest("[data-r]")?.getAttribute("data-r");
      if (id) choose(id);
    });
    renderOpts();
  }

  function renderOpts() {
    const q = $<HTMLInputElement>(".le-q");
    const linked = new Set(store.linksFor(opts.fromRef).map(otherOf));
    const all = (found?.references ?? [...store.refs.keys()]).filter((id) => id !== opts.fromRef && store.refs.has(id) && store.inScope(id));
    const free = all.filter((id) => !linked.has(id));
    const list = free.slice(0, SHOWN);
    $(".le-opts").innerHTML = list
      .map((id, k) => `<li role="option" id="${name}-o${k}" data-r="${esc(id)}" aria-selected="${k === st.active}"><img src="${esc(api.assetUrl(store.refs.get(id)!.thumb256))}" alt="" loading="lazy">${esc(title(id))}</li>`)
      .join("");
    const had = all.filter((id) => linked.has(id)).slice(0, 3).map(title);
    $(".le-none").textContent = !list.length
      ? had.length ? `Already linked: ${had.join(", ")}.` : found ? `Nothing else matches “${q.value.trim()}”.` : `There is no other picture ${store.scope === null ? "" : "on this board "}to link.`
      : [found?.corrected ? `Showing results for “${found.corrected}”.` : "", free.length > SHOWN ? `The first ${SHOWN} of ${free.length}. Type to narrow them.` : ""].filter(Boolean).join(" ");
    if (list.length) {
      const id = `${name}-o${Math.min(st.active, list.length - 1)}`;
      q.setAttribute("aria-activedescendant", id);
      el.querySelector(`#${id}`)?.scrollIntoView?.({ block: "nearest" }); // the list scrolls past 6 rows
    } else q.removeAttribute("aria-activedescendant");
  }

  function chooseActive() {
    const id = $(".le-opts").children[st.active]?.getAttribute("data-r");
    if (id) choose(id);
  }
  function choose(id: string) {
    st.toRef = id;
    renderPick();
    sync();
    why.focus();
  }

  function renderCurrent() {
    const cur = $(".le-current");
    const l = existing();
    cur.hidden = !l;
    cur.textContent = l ? `Current note: “${l.why}”` : "";
    save.textContent = l ? "Save note" : "Save link";
    if (st.linkId) el.dataset.linkId = st.linkId;
    else delete el.dataset.linkId;
  }

  const sync = () => (save.disabled = st.busy || !why.value.trim() || !(st.linkId || st.toRef));

  async function submit() {
    if (save.disabled) return;
    st.busy = true;
    sync();
    msg.textContent = "";
    try {
      const change = st.linkId
        ? await api.updateLink(st.linkId, why.value)
        : await api.addLink(opts.fromRef, st.toRef!, why.value);
      store.apply(change);
      close(false);
    } catch (err) {
      msg.textContent = linkErrorCopy(err);
      const code = String(err);
      // Review Focus 4: switch to the existing link; the typed text stays in the textarea.
      if (code.startsWith("DuplicateLink:")) {
        st.linkId = code.slice("DuplicateLink:".length);
        renderCurrent();
      }
      st.busy = false;
      sync();
    }
  }

  why.addEventListener("input", sync);
  save.addEventListener("click", () => void submit());
  $(".le-cancel").addEventListener("click", () => close(false));
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  // "Show only this board", and "Show all", change what there is to link while the box is open.
  const unsubscribe = store.subscribe((c) => {
    if (!c.scope && !c.scopeCleared) return;
    if (st.toRef) return void (store.inScope(st.toRef) || close()); // its other picture is hidden now
    ask();
    renderOpts(); // at once, what the words found before is less the hidden ones
  });
  let open = true;
  /** `keep`: an unfinished reason waits for the next time. Only a save and Cancel are done with it. */
  function close(keep = true) {
    if (!open) return;
    open = false;
    unsubscribe();
    if (begun) drafts.delete(begun);
    if (keep && why.value.trim() && why.value !== (existing()?.why ?? "")) drafts.set(draftKey(st.toRef), { toRef: st.toRef, why: why.value });
    el.remove();
    if (opener?.isConnected) opener.focus();
  }

  if (st.linkId) why.value = why.defaultValue = existing()?.why ?? "";
  const draftKey = (to: string | null) => `${library}|${opts.linkId ?? `${opts.fromRef}>${to ?? ""}`}`;
  // Opened for one picture or link: its own draft. Opened to choose one: the last draft from here.
  const begun = opts.linkId || st.toRef ? draftKey(st.toRef) : [...drafts.keys()].reverse().find((k) => k.startsWith(draftKey(null)) && store.inScope(drafts.get(k)!.toRef ?? opts.fromRef));
  const draft = begun ? drafts.get(begun) : undefined;
  if (draft) {
    if (draft.toRef && store.refs.has(draft.toRef)) st.toRef = draft.toRef;
    why.value = draft.why;
    msg.textContent = "Here is the reason you had begun.";
  }
  renderPick();
  renderCurrent();
  sync();
  root.prepend(el);
  (st.toRef ? why : $<HTMLInputElement>(".le-q")).focus();
  return { close, el };
}
