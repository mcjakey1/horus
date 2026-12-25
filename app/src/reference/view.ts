// The Reference view, ported 1:1 from prototype/app.js (show / render*). Correlation comes from
// the Rust `related` command. The references, links and taxonomy come from the Store (tags
// carry ids only); the view keeps only its own state: focus, trail, pin, filter.
import type { Api, Link, Reference, Scored, Settings, Tag } from "../api";
import { askTrash } from "../confirm";
import { applyCss } from "../css";
import { esc } from "../esc";
import { endNotice, integrityHTML, mountNotice, noPictures, warningHTML } from "../importer";
import { digitOf, isTextEntry, letterOf } from "../keys";
import { openLightboxWithPicker } from "../lightbox/dock";
import { linkedFirst, linkErrorCopy, mountLinkEditor } from "../links/editor";
import { mountBoardMenu } from "../boards/menu";
import { opInk, opLabel } from "../ops";
import { SCORE_NOTE } from "../score";
import { mountSearch, type SearchHandle } from "../search";
import { boardsOf, type Store, type StoreEvent } from "../store";
import { mountPicker } from "../tagging/picker";
import { untagged } from "../views";
import { toggleValue } from "../value";
import { type Filter, matchesFilter, toggle } from "./filter";
import { drawLeaders, highlight } from "./leaders";
import { DISC, discAt, isSmall, tileHTML } from "./tile";
import { ANIM_HTML, type Motion, playIn } from "./animated";
import { cropRegion } from "./crop";
import { isWebUrl, openDetails } from "./details";

const fmt = (n: number) => n.toFixed(2);
const stateLabel = { full: "full tag", partial: "no technique chosen yet", region: "region" } as const;
const stateOf = (t: Tag): keyof typeof stateLabel => (t.region ? "region" : t.techniqueId ? "full" : "partial");
const PAINT_DELAY = 180; // matches .specimen.is-leaving transition
const noFilter = (): Filter => ({ techniques: [], mode: "or" });

/** `ready` resolves once the settings (theme, Find similar status) are in; the library is painted at mount. */
export function mountReference(
  root: HTMLElement,
  api: Api,
  store: Store,
  /** `openCompare`: boot()'s one Compare opener (Plan 4 Task 7); Shift-click and Shift+Enter call it.
   * Plan 5 (R14): `onShow` hears every shown reference; `similar` gives search its option B, or
   * undefined while Find similar is off. */
  opts: {
    onNavigate?(): void;
    openCompare?(a: string, b: string): void;
    onShow?(id: string): void;
    similar?(): ((q: string) => Promise<string[]>) | undefined;
    /** How much of the library Find similar has looked at, while that is not all of it. */
    soFar?(): string | null;
  } = {},
): {
  show(id: string): void;
  ready: Promise<void>;
  destroy(): void;
  /** Plan 5 (R14): Find similar's drop target and scope refresh reach the search through this. */
  search: SearchHandle;
} {
  const life = new AbortController();
  const signal = life.signal;
  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s);
  const S = {
    settings: { lastLibrary: null, theme: "system", findSimilar: "unset" } as Settings,
    focus: null as string | null,
    trail: [] as string[],
    pinned: null as number | null,
    hot: null as number | null,
    arrival: null as Tag | null,
    related: [] as Scored[],
    ranked: [] as string[],
    filter: noFilter(),
    paintTimer: 0 as ReturnType<typeof setTimeout> | 0,
    plateSrc: "", // what #plate shows, so any paint can tell whether it is stale
    nav: 0, // drops stale paints
  };

  // ---------- taxonomy lookups (tags carry ids) ----------
  const opColor = (opId: string) => opInk(store.tax, opId).base;
  const opText = (opId: string) => opInk(store.tax, opId).text;
  const opOn = (opId: string) => opInk(store.tax, opId).on;
  const opName = (id: string) => opLabel(store.tax, id).name;
  const opPlain = (id: string) => opLabel(store.tax, id).plain;
  const techName = (id?: string) => (id ? (store.tax.techniques.find((t) => t.id === id)?.name ?? id) : "");
  const techDef = (id?: string) => (id ? store.tax.techniques.find((t) => t.id === id)?.description : undefined);
  const domainOf = (branchId?: string) => {
    const b = branchId ? store.tax.branches.find((x) => x.id === branchId) : undefined;
    return b ? (store.tax.domains.find((d) => d.id === b.domainId)?.name ?? b.domainId) : "";
  };
  const branchLabel = (branchId: string) => {
    const b = store.tax.branches.find((x) => x.id === branchId);
    return b ? `${opName(b.operationId)} · ${domainOf(branchId)}` : branchId;
  };
  /** The operation a technique is shown under, by search's rule (`search.rs`): the one the library
   * tags it under most, else its first operation in branch order; none → opInk's neutral. */
  const techOp = (id: string) => {
    const ops = store.tax.branches
      .filter((b) => store.tax.branchTechniques.some((l) => l.branchId === b.id && l.techniqueId === id))
      .map((b) => b.operationId);
    const uses = (op: string) =>
      allRefs().reduce((n, r) => n + r.tags.filter((t) => t.techniqueId === id && t.operationId === op).length, 0);
    return ops.reduce((best, op) => (uses(op) > uses(best) ? op : best), ops[0] ?? "");
  };
  const aspect = (r: Reference) => (r.width && r.height ? r.width / r.height : 3 / 4);
  const img = (r: Reference, big = false) =>
    `<img src="${esc(api.assetUrl(big ? r.thumb1024 : r.thumb256))}" alt="${esc(r.title)}" loading="lazy">`;
  const allRefs = () => [...store.refs.values()];

  // ---------- rendering ----------
  const arrivalOf = (ref: Reference, via: string | null) =>
    ref.tags.find((t) => via && t.techniqueId === via) ?? ref.tags.find((t) => t.techniqueId) ?? ref.tags[0] ?? null;

  /** Where the list on show stood when the artist left that picture: Back returns to it (F5-2). */
  const stood = new Map<string, { pane: string; top: number }>();

  /** `keepFilter`: opened from the filtered Ranked list (or Back to it), which must stay as it was.
   * `take`: opened from elsewhere, so the picture gets the keyboard. `back`: the Back button's. */
  function show(id: string, { push = true, via = null as string | null, keepFilter = false, take = false, back = false } = {}) {
    const ref = store.refs.get(id);
    if (!ref) return;
    if (picker && picker.el.dataset.ref !== id) closePicker();
    if (id !== S.focus) lightbox?.close(); // it shows the focus; never another reference behind it
    if (id !== S.focus) linkEditor?.close(); // it links from the focus
    if (id !== S.focus) boardMenu?.close(); // it is for the focus
    if (id !== S.focus) details?.close(); // it edits the focus (Task 3c)
    if (push && S.focus && S.focus !== id) S.trail.push(S.focus);
    const spec = $("#specimen")!;
    const first = !S.focus, other = S.focus !== id;
    const pane = $(".pane:not([hidden])");
    if (S.focus && other && pane) stood.set(S.focus, { pane: pane.id, top: pane.scrollTop });
    if (first) actions.querySelectorAll("button").forEach((b) => (b.disabled = false)); // renderEmpty had them off
    S.focus = id;
    S.pinned = null;
    S.hot = null;
    if (!keepFilter) S.filter = noFilter();
    // The path you arrived on stays in the record header at rest.
    S.arrival = arrivalOf(ref, via);
    clearTimeout(S.paintTimer);
    const mine = ++S.nav;
    const related = api.related(id).catch(() => [] as Scored[]);
    const paint = async () => {
      const list = await related;
      if (mine !== S.nav) return;
      S.related = list;
      paintFocus(ref, take);
      // Its own list starts at the top; a filtered one is still the same list.
      if (other && !S.filter.techniques.length && !S.filter.refs)
        root.querySelectorAll(".pane").forEach((p) => (p.scrollTop = back && stood.get(id)?.pane === p.id ? stood.get(id)!.top : 0));
    };
    if (first) void paint();
    else {
      spec.classList.add("is-leaving");
      S.paintTimer = setTimeout(() => void paint(), PAINT_DELAY);
    }
    renderBack();
    renderStatus();
    opts.onShow?.(id);
  }

  function paintFocus(ref: Reference, take = false) {
    const spec = $("#specimen")!;
    const held = take || (document.activeElement !== document.body && root.contains(document.activeElement));
    spec.style.setProperty("--ar", String(aspect(ref)));
    // A drop here is "Tag like this" for this reference (Task 9). On #specimen, not #plate: the
    // region boxes lie over the plate, so the drop's hit-test lands on a .box (Task 12 item 4).
    spec.dataset.refDrop = ref.id;
    // Repaint the image only when it changed: a superseded show() or reset may have left another one.
    const src = api.assetUrl(ref.thumb1024);
    if (S.plateSrc !== src) {
      $("#plate")!.innerHTML = img(ref, true);
      S.plateSrc = src;
      motion?.stop();
      motion = ref.animated ? playIn($<HTMLImageElement>("#plate img")!, animCtl, src, async () => api.assetUrl(await api.imagePath(ref.id))) : null;
    } else $("#plate img")?.setAttribute("alt", ref.title); // a renamed title (Task 3c)
    renderBoxes(ref);
    renderCallouts(ref);
    renderRanked(ref);
    renderLinks(ref);
    renderRecord(ref, S.arrival);
    readout();
    renderBoardsLine(ref);
    renderAbout(ref);
    // Review Focus 5: a focused reference outside the scoped board stays focused, marked.
    offBoard.hidden = store.inScope(ref.id);
    spec.classList.remove("is-leaving");
    if (held && document.activeElement === document.body) spec.focus({ preventScroll: true }); // the button that opened it was drawn anew (E1-1)
    redraw();
  }

  /** Re-render the focus in place after a Change: the pin, filter and trail stay. */
  function refresh() {
    const ref = focusRef();
    if (!ref) return;
    S.arrival = ref.tags.find((t) => t.id === S.arrival?.id) ?? arrivalOf(ref, null);
    if (S.pinned != null && !ref.tags[S.pinned]) S.pinned = null;
    if (S.hot != null && !ref.tags[S.hot]) S.hot = null;
    clearTimeout(S.paintTimer);
    const mine = ++S.nav;
    void api
      .related(ref.id)
      .catch(() => [] as Scored[])
      .then((list) => {
        const now = focusRef();
        if (mine !== S.nav || !now) return;
        S.related = list;
        paintFocus(now);
        syncPins();
        if (S.pinned != null) hot(S.pinned);
      });
  }

  function renderEmpty() {
    closePanels(); // nothing left to tag, link or put on a board
    details?.close();
    lightbox?.close();
    boardsLine.hidden = about.hidden = offBoard.hidden = true;
    S.focus = S.pinned = S.hot = S.arrival = null;
    S.filter = noFilter();
    S.related = [];
    S.ranked = [];
    S.plateSrc = "";
    motion?.stop();
    delete $("#specimen")!.dataset.refDrop;
    clearTimeout(S.paintTimer);
    S.nav++;
    $("#specimen")!.classList.remove("is-leaving");
    for (const s of ["#plate", "#boxes", "#lab-meta"]) $(s)!.innerHTML = "";
    const only = store.boards.find((b) => b.id === store.scope);
    const none = only ? `The board “${esc(only.name)}” has no pictures yet. <button type="button" class="text-btn" data-scope-clear>Show all pictures</button>` : noPictures(store);
    for (const s of ["#pane-callouts", "#pane-ranked", "#pane-links"]) $(s)!.innerHTML = `<p class="none">${none}</p>`;
    actions.querySelectorAll("button").forEach((b) => (b.disabled = true)); // each is about the picture on show (S3-1)
    $("#links-count")!.textContent = "";
    $("#ref-id")!.textContent = "";
    $("#ref-id")!.title = "";
    root.querySelectorAll(".cell[data-level] [data-v]").forEach((v) => (v.textContent = ""));
    redraw();
  }

  /** Where Back goes: never to a picture off the scoped board (P10-4). */
  const before = () => S.trail.filter((id) => store.refs.has(id) && store.inScope(id)).pop();
  function renderBack() {
    const back = $<HTMLButtonElement>("#back")!;
    const last = before();
    back.disabled = !last;
    $("#back-label")!.textContent = last ? `Back to ${store.refs.get(last)?.title ?? ""}` : "Back";
  }

  function renderStatus() {
    const folder = store.root.split(/[\\/]/).filter(Boolean).pop() ?? store.root;
    $("#lib-count")!.textContent = `${store.scope === null ? store.refs.size : allRefs().filter((r) => store.inScope(r.id)).length} references`;
    $("#inbox-count")!.textContent = untagged(store.inbox().length);
    // The library's warning lives in #import-notice only (982f8a6), never here as well.
    $("#data-source")!.textContent = `Library: ${folder}`;
    $("#data-source")!.title = store.root;
    // #find-similar is Plan 5's live status, kept by wireSimilar (similar-ui.ts).
  }

  function renderBoxes(ref: Reference) {
    $("#boxes")!.innerHTML = ref.tags
      .map((t, i) => {
        const r = t.region, whole = !r;
        const pos = whole ? "" : `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
        const wholeIdx = ref.tags.slice(0, i).filter((x) => !x.region).length;
        return `<div class="box${whole ? " is-whole" : ""}" data-i="${i}" data-state="${stateOf(t)}" data-css="${pos};--c:${opColor(t.operationId)};--on:${opOn(t.operationId)}">
        <span class="num" data-css="${whole ? `top:${wholeIdx * 34}px` : ""}">${i + 1}</span></div>`;
      })
      .join("");
    applyCss($("#boxes")!);
  }

  function thumbsFor(technique?: string) {
    if (!technique) return [];
    return S.related
      .filter((x) => store.inScope(x.id) && store.refs.get(x.id)?.tags.some((t) => t.techniqueId === technique))
      .slice(0, 4);
  }

  function readout() {
    const ref = focusRef();
    if (!ref) return;
    const value = $<HTMLInputElement>("#value")!.checked ? "on" : "off";
    // Design review F2: drop the creator and year when the credit already names them; only the
    // credit shrinks (ellipsis, full text as its tooltip), so "Gray card · Value view" stays whole.
    const credit = ref.credit ?? "";
    const named = (x?: string) => !!x && !credit.includes(x);
    $("#lab-meta")!.innerHTML = [
      named(ref.creator) ? `<span>${esc(ref.creator)}</span>` : "",
      named(ref.year) ? `<span>${esc(ref.year)}</span>` : "",
      credit ? `<span class="lab-credit" title="${esc(credit)}">${esc(credit)}</span>` : "",
      `<span>Gray card</span>`,
      `<span>Value view ${value}</span>`,
    ].join("");
  }

  function renderCallouts(ref: Reference) {
    const pane = $("#pane-callouts")!;
    if (!ref.tags.length) {
      pane.innerHTML = `<p class="none">Not tagged yet. This reference is in the Inbox. Press <kbd>t</kbd> or Tag… to say what makes it work.</p>`;
      return;
    }
    let note = `<p class="pane-tip score-note">${esc(SCORE_NOTE)}</p>`; // once, under the first numbers
    pane.innerHTML = ref.tags
      .map((t, i) => {
        const th = thumbsFor(t.techniqueId);
        const told = th.length ? note : "";
        if (told) note = "";
        const op = t.operationId;
        const name = t.techniqueId ? techName(t.techniqueId) : opPlain(op) || opName(op);
        const domain = domainOf(t.branchId);
        const def = techDef(t.techniqueId);
        return `<article class="call" data-i="${i}" data-css="--op-text:${opText(op)};--hot:${opColor(op)};--c:${opColor(op)};--on:${opOn(op)}">
        <span class="num" aria-hidden="true">${i + 1}</span>
        <div><h3><button class="pin" aria-pressed="false" aria-label="Pin tag ${i + 1}: ${esc(name)}">${esc(name)}</button><span class="state">${stateLabel[stateOf(t)]}</span></h3>
          <div class="path"><span class="op">${esc(opPlain(op))}</span> · ${esc(opName(op))}${domain ? ` · ${esc(domain)}` : ""}</div>
          ${def ? `<p class="pane-note">${esc(def)}</p>` : ""}
          ${t.region ? `<button type="button" class="text-btn crop-it" data-crop="${esc(t.id)}">Use this region on its own</button>` : ""}
          ${t.techniqueId ? `<button class="text-btn filter-by" data-filter="${esc(t.techniqueId)}" aria-label="Filter by this: ${esc(name)}">Filter by this</button>` : ""}
          ${
            !t.techniqueId
              ? `<p class="none">Choose a technique, and this tag counts toward related pictures.</p>`
              : th.length
                ? `<div class="thumbs">${th
                    .map((x) => {
                      const r = store.refs.get(x.id)!;
                      const region = r.tags.find((u) => u.techniqueId === t.techniqueId && u.region)?.region;
                      return `<button class="thumb" data-go="${esc(r.id)}" data-ref-id="${esc(r.id)}" data-via="${esc(t.techniqueId)}" title="${esc(r.title)}" aria-label="Open ${esc(r.title)}, score ${fmt(x.score)}"><span class="t">${tileHTML(img(r), aspect(r), opColor(op), region)}</span><span class="sc">${fmt(x.score)}</span></button>`;
                    })
                    .join("")}</div>${told}`
                : `<p class="none">No other reference ${store.scope === null ? "" : "on this board "}uses this yet.</p>`
          }
        </div></article>`;
      })
      .join("");
    applyCss(pane);
  }

  function renderRanked(ref: Reference) {
    const pane = $("#pane-ranked")!;
    const prev = new Set(S.ranked);
    const byScore = new Map(S.related.map((x) => [x.id, x]));
    const blank = (id: string): Scored => ({ id, score: 0, sharedTechniques: [], sharedBranches: [] });
    const f = S.filter;
    const filtering = f.techniques.length > 0 || !!f.refs;
    const bare = !ref.tags.some((t) => t.branchId); // nothing to compare it by yet
    const list = (filtering
      ? allRefs()
          .filter((r) => matchesFilter(r, f))
          .map((r) => byScore.get(r.id) ?? blank(r.id))
          .sort((a, b) => b.score - a.score)
      : S.related
    ).filter((x) => store.inScope(x.id)); // "Show only this board" (Plan 4 Task 5)
    S.ranked = list.map((x) => x.id);
    const mode = (m: Filter["mode"], label: string) =>
      `<button class="text-btn" data-mode="${m}" aria-pressed="${f.mode === m}">${label}</button>`;
    const head = filtering
      ? `<div class="filter"><div class="filter-mode" role="group" aria-label="Match">${mode("or", "Any of")}${mode("and", "All of")}</div>
        <ul class="chips">${f.refs ? `<li class="chip"><span>${esc(f.refsLabel ?? "")}</span><button class="chip-x" data-unrefs aria-label="Show all references again">×</button></li>` : ""}${f.techniques
          .map((id) => `<li class="chip" data-t="${esc(id)}"><span>${esc(techName(id))}</span><button class="chip-x" data-untoggle="${esc(id)}" aria-label="Remove ${esc(techName(id))} from the filter">×</button></li>`)
          .join("")}</ul>
        <p class="pane-note">${list.length} references · <button class="text-btn" id="clear-filter">Clear</button></p></div>`
      : bare && !list.length
      ? ""
      : `<p class="pane-note">${list.length} related · strongest first</p>${list.length ? `<p class="pane-tip">Shift-click one to compare it with this reference.</p>` : ""}`; // design judgement, heuristic 6
    // One Tab stop for the whole list; the arrow keys go through it (E1-6).
    let stop = 0;
    const row = (r: Reference, cls: string) => `<button class="row${cls}" tabindex="${stop++ ? -1 : 0}" data-go="${esc(r.id)}" data-ref-id="${esc(r.id)}">`;
    // SPEC §4: links the artist drew are listed first (a filter never hides them), never mixed into
    // the score; a linked reference appears once. A board scope leaves out what is not on the board.
    const { linked } = linkedFirst(S.related, linksOf(ref), ref.id);
    const linkedIds = new Set(linked.map((x) => x.other));
    /** Filtered by a technique, a row shows where its picture has it, as a callout's thumbnails do. */
    const rowPic = (r: Reference) => {
      const at = r.tags.find((u) => u.region && u.techniqueId && f.techniques.includes(u.techniqueId));
      return at ? tileHTML(img(r), aspect(r), opColor(at.operationId), at.region, 52) : img(r);
    };
    // `list` is already scoped to the board; a linked reference shows once, above (final review C1).
    const scoredRows = list.filter((x) => !linkedIds.has(x.id));
    const mine = linked.length
      ? `<h4 class="group-head">Linked by you</h4>` +
        linked
          .map(({ link, other, score }) => {
            const r = store.refs.get(other)!;
            return `${row(r, " linked")}<span class="t">${rowPic(r)}</span><span><b title="${esc(r.title)}">${esc(r.title)}</b><small>“${esc(link.why)}”</small>${score === undefined ? `<small>not related by technique</small>` : ""}</span><span class="sc">${score === undefined ? "" : fmt(score)}</span></button>`;
          })
          .join("")
      : "";
    const rows = scoredRows
      .map((x) => {
        const r = store.refs.get(x.id);
        if (!r) return "";
        const why = x.sharedTechniques.length
          ? `shares ${x.sharedTechniques.map(techName).join(", ")}`
          : x.sharedBranches.length
            ? `same ${branchLabel(x.sharedBranches[0])}`
            : "";
        // No number without a relation: 0.00 says nothing (F4-3).
        return `${row(r, prev.size && !prev.has(r.id) ? " is-new" : "")}<span class="t">${rowPic(r)}</span><span><b title="${esc(r.title)}">${esc(r.title)}</b><small>${esc(why)}</small></span><span class="sc">${r.id === ref.id ? "this" : x.score ? fmt(x.score) : ""}</span></button>`;
      })
      .join("");
    const empty = f.refs
      ? "These references aren't in this view."
      : filtering
      ? `No reference has ${f.mode === "and" ? "all" : "any"} of these yet.`
      : bare
      ? "This picture has no technique yet. Press <kbd>t</kbd> or Tag… to give it one, and the pictures that share it are listed here."
      : `Nothing ${store.scope === null ? "" : "on this board "}shares a technique with this reference yet.`;
    const note = [...linked, ...scoredRows].some((x) => x.score) ? `<p class="pane-tip score-note">${esc(SCORE_NOTE)}</p>` : "";
    const had = pane.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.go : undefined;
    pane.innerHTML = head + note + mine + offBoardLinks(ref) + (list.length ? rows : `<p class="none">${empty}</p>`);
    applyCss(pane);
    // The row just opened keeps the keyboard focus, so the next one is a Tab away.
    if (had) [...pane.querySelectorAll<HTMLElement>("[data-go]")].find((b) => b.dataset.go === had)?.focus();
    pane.querySelectorAll<HTMLElement>(".chip[data-t]").forEach((c) => c.style.setProperty("--c", opColor(techOp(c.dataset.t!))));
    setTimeout(() => pane.querySelectorAll(".is-new").forEach((el) => el.classList.remove("is-new")), 2400);
  }

  const farEnd = (l: Link, id: string) => (l.fromRef === id ? l.toRef : l.fromRef);
  /** The focus's links, newest first, without any whose other end isn't in the store. */
  const allLinks = (ref: Reference) => store.linksFor(ref.id).filter((l) => store.refs.has(farEnd(l, ref.id)));
  /** The same under "Show only this board": what one client sees has no picture of another (P10-6). */
  const linksOf = (ref: Reference) => allLinks(ref).filter((l) => store.inScope(farEnd(l, ref.id)));
  function offBoardLinks(ref: Reference) {
    const n = allLinks(ref).length - linksOf(ref).length;
    return n ? `<p class="none">${n === 1 ? "1 link to a picture that is" : `${n} links to pictures that are`} not on this board.</p>` : "";
  }

  function renderLinks(ref: Reference) {
    const ls = linksOf(ref);
    $("#links-count")!.textContent = ls.length ? String(ls.length) : "";
    const rows = ls
      .map((l) => {
        const other = store.refs.get(farEnd(l, ref.id))!;
        const t = esc(other.title);
        return `<div class="link" data-link="${esc(l.id)}"><button class="row" data-go="${esc(other.id)}" data-ref-id="${esc(other.id)}"><span class="t">${img(other)}</span><span><b title="${t}">${t}</b><small>your link</small></span><span></span></button><p class="why">“${esc(l.why)}”</p>
          <div class="link-actions"><button type="button" class="text-btn" data-link-edit="${esc(l.id)}" aria-label="Edit the note on the link to ${t}">Edit</button><button type="button" class="text-btn" data-link-del="${esc(l.id)}" aria-label="Delete the link to ${t}">Delete</button></div></div>`;
      })
      .join("");
    const pane = $("#pane-links")!;
    const hadFocus = pane.contains(document.activeElement); // innerHTML drops it (a Delete, a save)
    pane.innerHTML =
      `<button type="button" class="text-btn link-new" data-link-new aria-keyshortcuts="k">+ Link to…</button><p class="links-msg" role="status"></p>` +
      rows +
      (offBoardLinks(ref) || (ls.length ? "" : `<p class="none">No links drawn from this reference yet. Press <kbd>k</kbd> to draw one.</p>`));
    if (hadFocus) pane.querySelector<HTMLElement>("[data-link-new]")!.focus();
  }

  function renderRecord(ref: Reference, tag: Tag | null) {
    const set = (lvl: string, val?: string) => {
      const c = $(`.cell[data-level="${lvl}"]`)!;
      c.querySelector("[data-v]")!.textContent = val || "";
      return c;
    };
    // Ids are 64-hex BLAKE3 hashes: show 8, keep the full id in the tooltip.
    $("#ref-id")!.textContent = ref.id.slice(0, 8);
    $("#ref-id")!.title = ref.id;
    set("ref", ref.title);
    const cells: [string, string | undefined][] = [
      ["op", tag ? opPlain(tag.operationId) : undefined], // the plain label; the callout and picker add the formal name
      ["domain", tag ? domainOf(tag.branchId) : undefined],
      ["tech", tag ? techName(tag.techniqueId) : undefined],
    ];
    $<HTMLElement>(".record")!.style.setProperty("--op-text", tag ? opText(tag.operationId) : "var(--ink)");
    cells.forEach(([lvl, val], k) => {
      const c = set(lvl, val);
      if (tag) {
        c.classList.add("is-filling");
        setTimeout(() => c.classList.remove("is-filling"), 40 + k * 90);
      }
    });
  }

  // ---------- leaders and hover ----------
  const focusRef = () => (S.focus ? store.refs.get(S.focus) : undefined);
  const colors = () => (focusRef()?.tags ?? []).map((t) => opColor(t.operationId));
  const redraw = () => requestAnimationFrame(() => {
    placeDiscs();
    drawLeaders(root, colors(), S.hot);
  });
  /** A small region's number goes beside it, never over it (t13). */
  function placeDiscs() {
    const { clientWidth: W, clientHeight: H } = $("#boxes")!;
    if (!W || !H) return; // not on show
    const boxes = (focusRef()?.tags ?? []).flatMap(({ region: r }, i) =>
      r ? [{ i, at: { left: r.x * W, top: r.y * H, width: r.w * W, height: r.h * H } }] : []);
    const taken = boxes.map((b) => b.at).filter(isSmall);
    for (const { i, at } of boxes) {
      const num = $<HTMLElement>(`#boxes .box[data-i="${i}"] .num`);
      if (!num) continue;
      const d = discAt(at, W, H, taken.filter((b) => b !== at));
      const edge = num.parentElement!.clientLeft; // `left` counts from inside the box's border
      num.style.left = d ? `${d.left - at.left - edge}px` : "";
      num.style.top = d ? `${d.top - at.top - edge}px` : "";
      if (d) taken.push({ ...d, width: DISC, height: DISC });
    }
  }

  function hot(i: number | null, keep = false) {
    S.hot = i;
    const ref = focusRef();
    if (!ref) return;
    const t = i == null ? undefined : ref.tags[i];
    if (!t) {
      highlight(root, null);
      renderRecord(ref, S.arrival);
      return;
    }
    highlight(root, i, opColor(t.operationId));
    if (!keep) renderRecord(ref, t);
  }
  const unhot = () => hot(S.pinned);
  const syncPins = () =>
    root.querySelectorAll<HTMLElement>(".call").forEach((c) =>
      c.querySelector(".pin")?.setAttribute("aria-pressed", String(+c.dataset.i! === S.pinned)),
    );

  // ---------- panes, theme, value ----------
  function selectPane(name: string) {
    root.querySelectorAll<HTMLElement>(".m-tab").forEach((b) => {
      const on = b.dataset.pane === name;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    root.querySelectorAll<HTMLElement>(".pane").forEach((p) => (p.hidden = p.id !== `pane-${name}`));
    $<HTMLElement>("#leaders")!.style.visibility = name === "callouts" ? "visible" : "hidden";
    redraw();
  }

  function applyTheme(t: "light" | "dark") {
    document.documentElement.dataset.theme = t;
    $("#theme")!.setAttribute("aria-label", t === "dark" ? "Switch to light theme" : "Switch to dark theme");
  }
  const systemTheme = () =>
    typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

  /** Filter changes are view state: re-rank the Ranked pane only (no Change, no undo, no refetch). */
  function rerank(filter: Filter, focusOn?: () => HTMLElement | null | undefined) {
    S.filter = filter;
    const ref = focusRef();
    if (ref) renderRanked(ref);
    // innerHTML dropped the focused control; put keyboard focus back near where the artist was.
    if (focusOn) (focusOn() ?? $('.m-tab[data-pane="ranked"]'))?.focus();
  }

  /** Choosing a technique (search or callout) adds it; choosing it again keeps it. */
  function applyFilter(tech: string) {
    closePanels(); // the results must not sit behind a docked panel
    selectPane("ranked");
    rerank(S.filter.techniques.includes(tech) ? S.filter : toggle(S.filter, tech));
  }

  // ---------- events ----------
  root.addEventListener("click", (e) => {
    const target = e.target as Element;
    const go = target.closest<HTMLElement>("[data-go]");
    // Shift-click (or Shift+Enter, which arrives as a shifted click) compares it with the focus (C23).
    if (go && e.shiftKey && opts.openCompare && S.focus && go.dataset.go !== S.focus) return opts.openCompare(S.focus, go.dataset.go!);
    if (go) {
      const said = go.closest<HTMLElement>("#import-notice");
      if (said) {
        endNotice(said); // its one offer was taken
        opts.onNavigate?.();
      }
      return show(go.dataset.go!, { via: go.dataset.via ?? null, keepFilter: !!go.closest("#pane-ranked") });
    }
    const crop = target.closest<HTMLButtonElement>("[data-crop]");
    if (crop) return void cropOut(crop);
    const restore = target.closest<HTMLElement>("[data-restore]");
    if (restore) return void untrash(restore.dataset.restore!);
    if (target.closest("[data-copy-source]")) return void copySource();
    if (target.closest("[data-link-new]")) return openLinkEditor();
    const edit = target.closest<HTMLElement>("[data-link-edit]");
    if (edit) return openLinkEditor({ linkId: edit.dataset.linkEdit! });
    const del = target.closest<HTMLElement>("[data-link-del]");
    if (del) {
      api.removeLink(del.dataset.linkDel!).then(
        (c) => store.apply(c),
        (err) => {
          const m = $("#pane-links .links-msg");
          if (m) m.textContent = linkErrorCopy(err);
        },
      );
      return;
    }
    const pin = target.closest(".pin");
    if (pin) {
      const i = +pin.closest<HTMLElement>(".call")!.dataset.i!;
      S.pinned = S.pinned === i ? null : i;
      hot(S.pinned);
      syncPins();
      return;
    }
    const choose = target.closest<HTMLElement>("[data-filter]");
    if (choose) {
      applyFilter(choose.dataset.filter!);
      $<HTMLElement>('.m-tab[data-pane="ranked"]')?.focus(); // the callout pane just hid its button
      return;
    }
    const untoggle = target.closest<HTMLElement>("[data-untoggle]");
    if (untoggle) {
      const k = S.filter.techniques.indexOf(untoggle.dataset.untoggle!);
      // the chip that slides into its place (or the one before it) keeps focus; none left → the tab
      return rerank(toggle(S.filter, untoggle.dataset.untoggle!), () => {
        const xs = root.querySelectorAll<HTMLElement>("#pane-ranked .chip-x");
        return xs[Math.min(k, xs.length - 1)];
      });
    }
    const mode = target.closest<HTMLElement>("#pane-ranked [data-mode]"); // the Library has a switch of its own
    if (mode) {
      const m = mode.dataset.mode as Filter["mode"];
      return rerank({ ...S.filter, mode: m }, () => $(`#pane-ranked [data-mode="${m}"]`));
    }
    if (target.id === "clear-filter") return rerank(noFilter(), () => null);
    if (target.closest("[data-unrefs]")) return rerank({ ...S.filter, refs: undefined, refsLabel: undefined }, () => null);
    // Plan 6 Task 2: the integrity notice's two actions.
    if (target.closest("[data-show-missing]")) {
      const ids = (store.integrity?.missingOriginals ?? []).filter((id) => store.refs.has(id));
      opts.onNavigate?.();
      selectPane("ranked");
      return rerank({ ...noFilter(), refs: ids, refsLabel: "Missing their image file" }, () => $('.m-tab[data-pane="ranked"]'));
    }
    // Plan 6 Task 4: Verify image files' "Show them" carries its ids.
    const showRefs = target.closest<HTMLElement>("[data-show-refs]");
    if (showRefs) {
      const ids = (showRefs.dataset.showRefs ?? "").split(" ").filter((id) => store.refs.has(id));
      opts.onNavigate?.();
      selectPane("ranked");
      return rerank({ ...noFilter(), refs: ids, refsLabel: "Changed or missing image files" }, () => $('.m-tab[data-pane="ranked"]'));
    }
    const recover = target.closest<HTMLButtonElement>("[data-recover]");
    if (recover) {
      const offered = Number(recover.dataset.recover);
      recover.disabled = true;
      recover.textContent = "Adding them… This can take a minute."; // the notice is a live region
      api.recoverOrphans().then(
        (c) => {
          store.apply(c);
          notify(
            c.references.length
              ? `<p>Added ${c.references.length} to the Inbox.${c.references.length < offered ? ` ${offered - c.references.length} couldn't be read.` : ""}</p>`
              : `<p>Horus couldn't read those image files, so nothing was added. If another program was using them, Horus offers them again the next time you open this library.</p>`,
          );
        },
        (err) => notify(`<p>Couldn't add them: ${esc(String(err))}</p>`),
      );
      return;
    }
    const tab = target.closest<HTMLElement>(".m-tab");
    if (tab) selectPane(tab.dataset.pane!);
  }, { signal });
  // Related and Looks similar: each list is one Tab stop, and the arrow keys go through it (E1-6).
  const LISTED = ":is(#pane-ranked, #pane-similar) > .row";
  root.addEventListener("focusin", (e) => {
    const row = (e.target as Element).closest<HTMLElement>(LISTED);
    if (!row || row.tabIndex === 0) return;
    row.parentElement!.querySelectorAll('.row[tabindex="0"]').forEach((r) => r.setAttribute("tabindex", "-1"));
    row.tabIndex = 0;
  }, { signal });
  root.addEventListener("keydown", (e) => {
    const row = (e.target as Element).closest?.<HTMLElement>(LISTED);
    if (!row || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const rows = [...row.parentElement!.querySelectorAll<HTMLElement>(".row")], i = rows.indexOf(row);
    const to = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    rows[to]?.focus();
  }, { signal });
  /** What lights a tag: its callout, its region box, its chip in the docked picker. */
  const LIT = ".call, .box, .margin .pk-chip";
  root.addEventListener("mouseover", (e) => {
    const el = (e.target as Element).closest<HTMLElement>(LIT);
    if (el) hot(+el.dataset.i!);
  }, { signal });
  root.addEventListener("mouseout", (e) => {
    const el = (e.target as Element).closest(LIT);
    if (el && !el.contains(e.relatedTarget as Node | null)) unhot();
  }, { signal });
  root.addEventListener("focusin", (e) => {
    const el = (e.target as Element).closest<HTMLElement>(".call, .margin .pk-chip");
    if (el) hot(+el.dataset.i!);
  }, { signal });
  root.addEventListener("focusout", (e) => {
    const el = (e.target as Element).closest(".margin .pk-chip");
    if (el && !el.contains(e.relatedTarget as Node | null)) unhot();
  }, { signal });
  $("#back")!.addEventListener("click", () => {
    const id = before();
    if (!id) return;
    S.trail = S.trail.slice(0, S.trail.lastIndexOf(id));
    show(id, { push: false, keepFilter: true, back: true });
  }, { signal });
  $("#theme")!.addEventListener("click", () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(t);
    S.settings = { ...S.settings, theme: t };
    // Only the field that changed: a whole cached Settings would put back a stale lastLibrary.
    api.setSettings({ theme: t }).catch(() => {});
  }, { signal });
  $("#value")!.addEventListener("change", (e) => {
    document.body.classList.toggle("value", (e.target as HTMLInputElement).checked);
    readout();
  }, { signal });
  $(".m-tabs")!.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const tabs = [...root.querySelectorAll<HTMLElement>(".m-tab")];
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.focus();
    selectPane(next.dataset.pane!);
  }, { signal });
  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.defaultPrevented) return; // a key a modal above already handled (Compare's Esc)
    if (drag && !drag.cancelled && e.key === "Escape") return cancelDrag(); // a link drag aborts
    // Ctrl/⌘ combos (paste, copy…) belong to the browser; Alt only for Alt+← (Back).
    if (e.ctrlKey || e.metaKey || (e.altKey && e.key !== "ArrowLeft")) return;
    if (lightbox) return; // the lightbox is modal: a key in a notice or dialog over it never acts behind it
    if (document.querySelector('[aria-modal="true"]')) return; // so is every other open dialog
    // The picker, the lightbox and text fields own their keys (Plan 2 Global Constraints).
    if (isTextEntry(e.target) || (e.target as Element).closest?.(".picker, .lightbox, .link-editor, .board-menu")) return;
    if (letterOf(e) === "v") return toggleValue(), e.preventDefault(); // the one key of every view
    if ((document.body.dataset.view ?? "reference") !== "reference") return; // another view is showing
    if (e.key === "/") $<HTMLInputElement>("#q")!.focus();
    else if (letterOf(e) === "p") motion?.toggle();
    else if (e.key === "Escape") {
      S.pinned = null;
      hot(null);
      syncPins();
    } else if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) $<HTMLButtonElement>("#back")!.click();
    else if (letterOf(e) === "t") openPicker();
    else if (letterOf(e) === "l") openLb();
    else if (letterOf(e) === "k") openLinkEditor(); // any case, any layout (keys.ts policy)
    else if (letterOf(e) === "b") openBoardMenu();
    else if (digitOf(e)) {
      if (pickerOpen()) return; // the picker's digits pick operations, never callouts
      const i = digitOf(e)! - 1;
      if (focusRef()?.tags[i]) {
        S.pinned = i;
        hot(i);
        syncPins();
      }
    } else return;
    e.preventDefault(); // the key is spent: it never types into a field the shortcut just focused
  }, { signal });
  $("#pane-callouts")!.addEventListener("scroll", redraw, { passive: true, signal });
  const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(redraw) : null;
  resize?.observe($(".work")!);
  signal.addEventListener("abort", () => resize?.disconnect());

  const search = mountSearch(root, api, {
    techniqueName: techName,
    operationLabel: (id) => ({ ...opLabel(store.tax, id), color: opColor(id) }),
    // Under a board scope, an out-of-board reference hit is dropped (search.ts drops undefined).
    referenceTitle: (id) => (store.inScope(id) ? store.refs.get(id)?.title : undefined),
    thumb: (id) => api.assetUrl(store.refs.get(id)!.thumb256),
    soFar: () => opts.soFar?.() ?? null,
    scope: () => store.boards.find((b) => b.id === store.scope) ?? null,
    matchedIn: (id, field, q) => {
      const r = store.refs.get(id)!;
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      /** Where the first of the words stands in `v`, or -1. */
      const at = (v: string) => Math.min(...words.map((w) => v.toLowerCase().indexOf(w)).filter((i) => i >= 0), Infinity);
      /** A long text from just before the words, so the row shows them. */
      const near = (v = "") => (at(v) > 30 && at(v) < Infinity ? `…${v.slice(at(v) - 20)}` : v);
      switch (field) {
        case "title":
          return "title";
        case "creator":
          return `artist: ${r.creator}`;
        case "source":
          return `source: ${r.sourceUrl}`;
        case "note":
          return `note: ${near(r.note)}`;
        case "link": {
          const whys = linksOf(r).map((l) => l.why);
          return `your link: ${near(whys.find((w) => at(w) < Infinity) ?? whys[0])}`;
        }
        default:
          return `${field}: ${r[field]}`; // folder, year, credit
      }
    },
    // R5: search works from any view; onNavigate (the shell's select("reference")) runs first.
    // The search box has been left (search.ts): focus lands beside the results, so the view's keys work.
    onTechnique: (id) => (opts.onNavigate?.(), applyFilter(id), $<HTMLElement>('.m-tab[data-pane="ranked"]')?.focus()),
    onReference: (id) => (opts.onNavigate?.(), closePanels(), show(id, { take: true })),
    // Read on each keystroke: Find similar can turn on or off while the view is up.
    get similar() {
      return opts.similar?.();
    },
  }, signal);

  const notify = mountNotice(root, signal);

  // ---------- the technique picker (Plan 2 Task 8): "Tag…" on the plate, or the t key ----------
  let picker: ReturnType<typeof mountPicker> | null = null;
  const pickerOpen = () => !!picker?.el.isConnected;
  /** The margin's docked panels: Tag, Link and Boards. */
  function closePanels() {
    closePicker();
    linkEditor?.close();
    boardMenu?.close();
  }
  function closePicker() {
    picker?.close();
    picker = null;
  }
  /** A panel gives the keyboard back to what had it: with nothing, to the button that opens it (E1-1). */
  const lend = (b: HTMLElement) => document.activeElement === document.body && b.focus({ preventScroll: true });
  function openPicker() {
    const ref = focusRef();
    if (!ref) return;
    if (pickerOpen() && picker!.el.dataset.ref === ref.id) {
      picker!.el.querySelector<HTMLElement>('.pk-ops [tabindex="0"]')?.focus();
      return;
    }
    closePicker();
    linkEditor?.close();
    boardMenu?.close();
    lend(tagOpen);
    // Docked in the margin, for the whole image: an already-tagged reference can gain a tag too.
    const mine = mountPicker($(".margin")!, api, store, {
      refId: ref.id,
      onDone: closePicker,
      onClose: () => void (picker === mine && (picker = null)), // never null a newer picker
    });
    picker = mine;
  }
  // Design review F1: Tag…, Link…, Boards… and Open lightbox share one row, clear of the readout.
  // Design judgement #7: that row is a hairline toolbar above the card, never on it (Constant Card Rule).
  $("#lab")!.insertAdjacentHTML("beforebegin", `<div class="lab-actions" role="toolbar" aria-label="This reference"></div>`);
  const actions = $<HTMLElement>(".work > .lab-actions")!;
  signal.addEventListener("abort", () => actions.remove());
  actions.insertAdjacentHTML("beforeend", `<button type="button" class="tag-open" aria-keyshortcuts="t">Tag…</button>`);
  const tagOpen = $<HTMLButtonElement>(".lab-actions .tag-open")!;
  tagOpen.addEventListener("click", openPicker, { signal });
  signal.addEventListener("abort", () => {
    closePicker();
    tagOpen.remove();
  });

  // ---------- links you draw (Plan 4 Task 4): the editor, and a handle dragged with pointer events ----------
  let linkEditor: ReturnType<typeof mountLinkEditor> | null = null;
  function openLinkEditor(o: { toRef?: string; linkId?: string } = {}) {
    const ref = focusRef();
    if (!ref) return;
    linkEditor?.close();
    boardMenu?.close();
    closePicker(); // one docked panel in the margin at a time
    lend(handle);
    const mine = mountLinkEditor($(".margin")!, api, store, { fromRef: ref.id, ...o });
    linkEditor = mine;
  }
  // On #lab, like .tag-open: #plate re-renders. Never `draggable` (audit #2: native drops are intake's).
  actions.insertAdjacentHTML(
    "beforeend",
    `<button type="button" class="link-handle" aria-keyshortcuts="k" title="Drag onto a reference to link it, or click to choose one">Link…</button>`,
  );
  const handle = $<HTMLButtonElement>(".lab-actions .link-handle")!;
  let drag: { x: number; y: number; moved: boolean; cancelled: boolean; leader: HTMLElement } | null = null;
  let justDragged = false; // the click that follows a drag's pointerup must not open a second editor
  function endDrag() {
    drag?.leader.remove();
    drag = null;
  }
  /** Esc mid-drag: the button is still down, so keep `drag` until its pointerup, which then opens
   * nothing and swallows the click that follows. */
  function cancelDrag() {
    if (!drag || drag.cancelled) return;
    drag.leader.remove();
    drag.cancelled = true;
  }
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !focusRef()) return;
    handle.setPointerCapture?.(e.pointerId);
    const leader = document.createElement("div");
    leader.className = "link-leader";
    leader.setAttribute("aria-hidden", "true");
    leader.style.setProperty("--x", `${e.clientX}px`);
    leader.style.setProperty("--y", `${e.clientY}px`);
    document.body.append(leader);
    drag = { x: e.clientX, y: e.clientY, moved: false, cancelled: false, leader };
  }, { signal });
  handle.addEventListener("pointermove", (e) => {
    if (!drag || drag.cancelled) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    drag.leader.style.setProperty("--len", `${Math.hypot(dx, dy)}px`);
    drag.leader.style.setProperty("--angle", `${Math.atan2(dy, dx)}rad`);
  }, { signal });
  handle.addEventListener("pointerup", (e) => {
    if (!drag) return;
    const { moved, cancelled } = drag;
    endDrag();
    if (!moved && !cancelled) return; // a plain click: the click handler opens the editor
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
    if (cancelled) return;
    const at = document.elementFromPoint(e.clientX, e.clientY);
    const id = at?.closest("#specimen") ? S.focus : at?.closest<HTMLElement>("[data-ref-id]")?.dataset.refId;
    if (id === S.focus) notify(`<p>${esc(linkErrorCopy("SelfLink"))} Drop “Link…” on another one.</p>`); // F10-1
    else if (id && store.refs.has(id)) openLinkEditor({ toRef: id });
  }, { signal });
  handle.addEventListener("pointercancel", endDrag, { signal });
  // A lost capture with no pointerup (a window switch) ends the drag too; after a pointerup it finds none.
  handle.addEventListener("lostpointercapture", endDrag, { signal });
  handle.addEventListener("click", () => {
    if (justDragged) justDragged = false;
    else openLinkEditor();
  }, { signal });
  signal.addEventListener("abort", () => {
    endDrag();
    linkEditor?.close();
    handle.remove();
  });

  // ---------- boards (Plan 4 Task 5): "Boards…" on the plate, or the b key ----------
  let boardMenu: ReturnType<typeof mountBoardMenu> | null = null;
  function openBoardMenu() {
    const ref = focusRef();
    if (!ref) return;
    boardMenu?.close();
    linkEditor?.close();
    closePicker(); // one docked panel in the margin at a time
    lend($(".boards-open")!);
    boardMenu = mountBoardMenu($(".margin")!, api, store, ref.id);
  }
  actions.insertAdjacentHTML("beforeend", `<button type="button" class="boards-open" aria-keyshortcuts="b">Boards…</button>`);
  $("#lab")!.insertAdjacentHTML("beforeend", `<span class="off-board" hidden>Not on this board</span>`);
  // The boards the focus is on, at the top of the margin; "Boards…" (or b) edits them (S1).
  $(".margin")!.insertAdjacentHTML("afterbegin", `<p class="ref-boards" hidden><span class="k">Boards:</span> <span data-v></span></p>`);
  const boardsLine = $<HTMLElement>(".margin .ref-boards")!;
  function renderBoardsLine(ref: Reference) {
    const names = boardsOf(store, [ref.id]);
    boardsLine.querySelector("[data-v]")!.textContent = names.length ? names.join(" · ") : "On no board";
    boardsLine.hidden = false;
  }
  // ---------- the note and the source (artist update t9 d10), under the boards ----------
  boardsLine.insertAdjacentHTML("afterend", `<div class="ref-about" hidden></div>`);
  const about = $<HTMLElement>(".margin .ref-about")!;
  function renderAbout(ref: Reference) {
    const { note, sourceUrl: from } = ref;
    about.hidden = !note && !from;
    // Copy link, never <a href>: a link would navigate the app's own window.
    about.innerHTML =
      (note ? `<p class="ref-note" tabindex="0" role="note" aria-label="Note">${esc(note)}</p>` : "") +
      (from
        ? `<p class="ref-source"><span class="k">Source:</span> <span class="ref-url" title="${esc(from)}">${esc(from)}</span>${isWebUrl(from) ? ` <button type="button" class="text-btn" data-copy-source>Copy link</button>` : ""} <span role="status"></span></p>`
        : "");
  }
  async function copySource() {
    const from = focusRef()?.sourceUrl;
    if (!from) return;
    const said = about.querySelector('[role="status"]')!;
    try {
      await navigator.clipboard.writeText(from);
      said.textContent = "Copied";
    } catch {
      said.textContent = "Couldn't copy. Select the address and copy it.";
    }
  }
  signal.addEventListener("abort", () => about.remove());
  const boardsOpen = $<HTMLButtonElement>(".lab-actions .boards-open")!;
  const offBoard = $<HTMLElement>("#lab .off-board")!;
  boardsOpen.addEventListener("click", openBoardMenu, { signal });
  signal.addEventListener("abort", () => {
    boardMenu?.close();
    boardsOpen.remove();
    offBoard.remove();
    boardsLine.remove();
  });

  // ---------- the minimal lightbox (Plan 2 Task 10): "Open lightbox" on the plate, or the L key ----------
  let lightbox: { close(): void } | null = null;
  function openLb() {
    const ref = focusRef();
    if (!ref || document.querySelector(".lightbox")) return;
    closePicker(); // a margin picker would sit behind the modal
    // The docking helper (Plan 4 Task 7, R23) owns the docked picker; the margin one closes first.
    lightbox = openLightboxWithPicker(api, store, ref.id, {
      beforePicker: closePicker,
      open: (id) => show(id), // it closes this lightbox
      onClose: () => void (lightbox = null),
    });
  }
  actions.insertAdjacentHTML("beforeend", `<button type="button" class="lb-open" aria-keyshortcuts="l">Open lightbox</button>`);
  const lbOpen = $<HTMLButtonElement>(".lab-actions .lb-open")!;
  lbOpen.addEventListener("click", openLb, { signal });
  signal.addEventListener("abort", () => {
    lightbox?.close();
    lbOpen.remove();
  });

  // ---------- Details (Plan 6 Task 3c, R27): title, creator, year and credit ----------
  let details: { close(): void } | null = null;
  actions.insertAdjacentHTML("beforeend", `<button type="button" class="details-open">Details…</button>`);
  const detailsOpen = $<HTMLButtonElement>(".lab-actions .details-open")!;
  detailsOpen.addEventListener("click", () => {
    const ref = focusRef();
    if (!ref) return;
    details?.close();
    details = openDetails(root, ref, api, store);
  }, { signal });
  signal.addEventListener("abort", () => {
    details?.close();
    detailsOpen.remove();
  });

  // ---------- Move to Trash, and a region as its own picture (artist update t9, t11) ----------
  actions.insertAdjacentHTML("beforeend", `<button type="button" class="trash-open">Move to Trash</button>`);
  const trashOpen = $<HTMLButtonElement>(".lab-actions .trash-open")!;
  const said = $<HTMLElement>("#import-notice")!;
  async function trash() {
    const ref = focusRef();
    if (!ref || !(await askTrash(store, [ref.id]))) return;
    const ids = [...store.refs.keys()].filter((id) => id === ref.id || store.inScope(id));
    const at = ids.indexOf(ref.id);
    trashOpen.disabled = true;
    try {
      const c = await api.trashReferences([ref.id]);
      // Back to where the artist came from; from nowhere, on to the next picture (or the one before).
      if (S.focus === ref.id && !S.trail.some((id) => id !== ref.id && store.refs.has(id) && store.inScope(id))) S.trail = [ids[at + 1] ?? ids[at - 1]].filter(Boolean);
      store.apply(c);
      if (!said.querySelector("[data-save-failed]") || said.hidden) // never over a save-failure notice (the Library's check)
        notify(`<p>Moved “${esc(ref.title)}” to the Trash.</p><button type="button" class="text-btn" data-restore="${esc(ref.id)}">Undo</button>`);
    } catch (e) {
      notify(`<p>Couldn't move it to the Trash: ${esc(String(e))}</p>`);
    } finally {
      trashOpen.disabled = !focusRef(); // that was the last one
      if (document.activeElement === document.body) trashOpen.focus();
    }
  }
  /** Not `api.undo()`: the last step may be another one by now. */
  async function untrash(id: string) {
    try {
      if (!store.refs.has(id)) store.apply(await api.restoreReferences([id])); // Ctrl+Z may have done it already
      endNotice(said);
      trashOpen.focus(); // Undo just went
      show(id);
    } catch (e) {
      notify(`<p>Couldn't bring it back: ${esc(String(e))}</p>`);
    }
  }
  async function cropOut(btn: HTMLButtonElement) {
    const ref = focusRef();
    const region = ref?.tags.find((t) => t.id === btn.dataset.crop)?.region;
    if (!ref || !region) return;
    btn.disabled = true; // a large picture takes a moment
    try {
      const { id, title } = await cropRegion(api, store, ref, region);
      notify(`<p>Saved “${esc(title)}” as its own picture, linked to this one.</p>${id ? `<button type="button" class="text-btn" data-go="${esc(id)}">Open it</button>` : ""}`);
    } catch (e) {
      notify(`<p>Couldn't save that region: ${esc(String(e))}</p>`);
    } finally {
      btn.disabled = false;
      // The new link draws the callouts again, which would drop the focus to <body>: it moves on first.
      if ([btn, document.body].includes(document.activeElement as HTMLElement)) said.querySelector<HTMLElement>("[data-go]")?.focus();
    }
  }
  trashOpen.addEventListener("click", () => void trash(), { signal });
  signal.addEventListener("abort", () => trashOpen.remove());

  // ---------- an animated picture's mark and Pause button (artist update s4) ----------
  let motion: Motion | null = null;
  actions.insertAdjacentHTML("beforeend", ANIM_HTML);
  const animCtl = $<HTMLElement>(".lab-actions .anim")!;
  animCtl.addEventListener("click", (e) => void ((e.target as Element).closest("button") && motion?.toggle()), { signal });
  signal.addEventListener("abort", () => {
    motion?.stop();
    animCtl.remove();
  });

  // ---------- the Store ----------
  const start = () => {
    const only = store.boards.find((b) => b.id === store.scope);
    if (only) return store.refs.get(only.referenceIds.find((id) => store.refs.has(id)) ?? ""); // "Show only this board": its first picture (P10-4)
    const refs = allRefs();
    return refs.find((r) => r.tags.length >= 3) ?? refs.find((r) => r.tags.length) ?? refs[0];
  };
  /** The brief's re-render scope: the focus, its related references, or the taxonomy. A changed
   * reference sharing a technique or branch with the focus may have just become related. */
  const touchesFocus = (c: StoreEvent) => {
    const f = focusRef();
    if (c.reset || c.taxonomy || c.links || c.scope || c.removed.length || !f) return true;
    // A board Change under a scope can change who is in it; one that removed the board clears it.
    if (c.scopeCleared || (c.boards && store.scope !== null)) return true;
    // A reference on show in Ranked or Links (a renamed title, Task 3c) changes them too.
    const linked = new Set(linksOf(f).flatMap((l) => [l.fromRef, l.toRef]));
    if (c.references.some((r) => S.ranked.includes(r.id) || linked.has(r.id))) return true;
    // With a filter on, a newly matching reference changes the Ranked list too.
    const filtered = new Set(S.filter.techniques);
    if (filtered.size && c.references.some((r) => r.tags.some((t) => t.techniqueId && filtered.has(t.techniqueId)))) return true;
    const techs = new Set(f.tags.map((t) => t.techniqueId).filter(Boolean));
    const branches = new Set(f.tags.map((t) => t.branchId).filter(Boolean));
    return c.references.some(
      (r) =>
        r.id === f.id ||
        S.related.some((x) => x.id === r.id) ||
        r.tags.some((t) => techs.has(t.techniqueId) || branches.has(t.branchId)),
    );
  };
  const unsubscribe = store.subscribe((c) => {
    // A library switch starts a fresh history; Rust clears the undo trail, the Store its flags.
    S.trail = c.reset ? [] : S.trail.filter((id) => store.refs.has(id));
    const gone = said.querySelector<HTMLElement>("[data-restore]")?.dataset.restore;
    if (gone && store.refs.has(gone)) endNotice(said); // Ctrl+Z brought it back: "Moved … to the Trash" is over (E2-6)
    if (c.reset) {
      closePanels(); // they belonged to the old library
      details?.close();
      search.clear(); // and so did what was searched
      const html = warningHTML(store.warning) + integrityHTML(store.integrity);
      said.hidden = true; // the old library's notice is stale
      if (html) notify(html);
    }
    if (c.scope && S.focus && !store.inScope(S.focus)) {
      const first = start(); // another client's picture never stays on show, on an empty board either
      if (first) show(first.id);
      else {
        S.trail.push(S.focus); // Show all comes back to it
        renderEmpty();
      }
    } else if (S.focus && store.refs.has(S.focus)) {
      if (touchesFocus(c)) refresh();
      else if (c.boards) renderBoardsLine(focusRef()!); // membership only: no refetch
    }
    else {
      // The focus was removed: back along the trail, then the first reference, then empty.
      const back = c.reset ? undefined : before();
      if (back) S.trail = S.trail.slice(0, S.trail.lastIndexOf(back));
      const id = c.reset || store.scope !== null ? (back ?? start()?.id) : (back ?? store.refs.keys().next().value);
      if (id) show(id, { push: false });
      else renderEmpty();
    }
    renderBack();
    renderStatus();
  });

  renderStatus();
  const opened = warningHTML(store.warning) + integrityHTML(store.integrity);
  if (opened) notify(opened);
  const first = start();
  if (first) show(first.id, { push: false });
  else renderEmpty();

  // "As Windows" is also when Windows changes, in the evening (E6-2).
  if (typeof matchMedia === "function")
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => S.settings.theme === "system" && applyTheme(systemTheme()), { signal });
  const ready = api
    .getSettings()
    .then((s) => void (S.settings = s), () => {}) // keep the defaults
    .then(() => {
      applyTheme(S.settings.theme === "system" ? systemTheme() : S.settings.theme);
      renderStatus();
    });
  return {
    show: (id: string) => show(id),
    ready,
    search,
    destroy: () => {
      life.abort();
      unsubscribe();
      clearTimeout(S.paintTimer);
      S.nav++; // drop any paint still in flight
    },
  };
}
