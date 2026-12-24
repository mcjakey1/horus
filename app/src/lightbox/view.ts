// The lightbox (SPEC §6.6; Plan 2 Task 10, extended by Plan 4 Task 6): the image letterboxed into the
// viewport, zoomed with the wheel or + - 0 1 and panned with Space+drag, middle-drag or the arrows
// (zoomed in, no draft). Region tags are outlined; hover or Tab names one, `o` hides them, `v` is
// the value view. A box drawn by drag (or by keyboard: Enter, arrows, Shift+arrows resize, Enter)
// tags that region through the picker. It is modal: a dialog, focus kept inside, Esc closes, and
// focus goes back to the opener. The original loads at full size when the webview can show it;
// otherwise a preview, or the thumbnail, with a note saying so (never a blank pane).
// Artist update: 100% is one picture pixel per screen pixel at any display scaling, percentages are
// of the original, a tall picture opens at its full width, a click on a region selects it (Change,
// Use on its own, Delete; a drag or the arrows move it), a transparent picture gets a backdrop, and an animated one a pause.
import type { Api, LightboxSource, NewTag, Region, Tag } from "../api";
import { esc } from "../esc";
import { digitOf, isTextEntry, letterOf } from "../keys";
import { opInk, opLabel } from "../ops";
import { ANIM_HTML, type Motion, playIn } from "../reference/animated";
import { cropRegion } from "../reference/crop";
import type { Box } from "../reference/tile";
import type { Store } from "../store";
import type { PickerOpts } from "../tagging/picker";
import { toggleValue, valueBtn } from "../value";
import { normRect, type Pt, reshape } from "./regions";
import { fillScale, fitView, hitRegion, MAX_ZOOM, panBy, plateOf, type View, zoomAt } from "./zoom";

// Focus the stage without the ring framing the painting before the artist does anything; the
// ring still shows on the next Tab or focus-moving key (design judgement #6). WebKit ignores it.
const QUIET = { preventScroll: true, focusVisible: false } as FocusOptions;
const STEP = 0.02; // a keyboard move or resize, in 0..1 of the image
const CENTRED: Region = { x: 0.375, y: 0.375, w: 0.25, h: 0.25 };
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const FOCUSABLE = "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, [href], [tabindex]";
const pct = (v: number) => `${+(v * 100).toFixed(4)}%`;
/** Tags put on together share their region to the last digit. */
const same = (a: Region, b: Region) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const PAN_STEP = 0.1; // an arrow pan, in 0..1 of the viewport
const ZOOM_KEYS: Record<string, number> = { "+": 1.25, "=": 1.25, "-": 0.8 };
const PREVIEW_NOTE = "Showing a preview — this format can't be shown at full size here.";
/** Every format was readable when it was added: a file that is refused now has gone or changed (S8-5). */
const BROKEN_NOTE = "The image file is missing or damaged. This is its preview. Add the original again to repair it.";
const PREPARING = "Preparing the full size…"; // the first look at a very large picture takes seconds (P4-1)
const TALL = 3; // height ÷ width past which a picture opens at its full width (d8)
const MOVING = "Enter saves the region here. Escape leaves it where it was.";
const CLICK = 4; // px: a press that moves less is a click, never a sliver of a region
const EDGE = 8; // px: this near its edge, a drag resizes the selected region; elsewhere in it, it moves it
const BACKDROPS = [["grey", "Grey"], ["white", "White"], ["black", "Black"], ["checker", "Checkerboard"]];
/** What the picture on show really is (p7, p14); a full-size copy needs no note. */
const noteFor = (s: LightboxSource): string =>
  s.note === "converted" ? ""
  : s.note === "rawPreview" ? "Camera preview, not the full RAW"
  : s.note === "reduced" ? `Reduced copy, ${Math.max(1, Math.floor((s.width / s.originalWidth) * 100))}% of full size`
  : s.full === true ? "" : PREVIEW_NOTE;

/** What Previous and Next do; an absent one is the end of the list. */
export type Steps = { prev?: () => void; next?: () => void };

export function openLightbox(
  api: Api,
  store: Store,
  refId: string,
  /** `open`: shows another picture (a region just saved on its own). `steps`: Previous and Next. */
  deps: { openPicker(opts: PickerOpts): void; closePicker?(): void; onClose?(): void; open?(id: string): void; steps?: Steps },
): { close(): void } {
  const ref = store.refs.get(refId);
  if (!ref) return { close() {} };
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const life = new AbortController();
  const signal = life.signal;
  let imgSize = ref.width && ref.height ? { w: ref.width, h: ref.height } : { w: 3, h: 4 };

  const el = document.createElement("div");
  el.className = "lightbox";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", `Lightbox: ${ref.title}`);
  el.tabIndex = -1; // a click on blank lightbox space focuses the dialog root, never <body>; not a Tab stop
  el.innerHTML = `
    <div class="lb-stage" tabindex="0" aria-label="${esc(ref.title)}. Drag a box, or press Enter and the arrow keys, to tag a region." aria-describedby="lb-hint">
      <div class="lb-plate"><img alt="${esc(ref.title)}" draggable="false"><div class="lb-boxes"></div><div class="lb-pending" hidden></div><div class="lb-draft" hidden></div></div>
      <p class="lb-note" hidden></p>
    </div>
    <div class="lb-over"><div class="lb-acts" role="group" hidden><b></b><button type="button" class="text-btn" data-act="change">Change…</button><button type="button" class="text-btn" data-act="own">Use on its own</button><button type="button" class="text-btn" data-act="delete" aria-keyshortcuts="Delete">Delete</button></div><div class="lb-saidrow"><p class="lb-said" role="status"></p><button type="button" class="text-btn lb-go" hidden>Open it</button></div></div>
    <aside class="lb-side" aria-label="Tag the region"></aside>
    <div class="lb-bar"><p class="lb-hint" id="lb-hint">Drag to tag a region · v value · Esc closes</p><details class="lb-keys"><summary>Keys</summary><p>Enter, then the arrows (Shift resizes), then Enter tags a region · a click on a region, or Tab and Enter, selects it (another click, the next tag on it); then a drag or the arrows move it, a drag at its edge or Shift with the arrows resizes it (Enter saves what the arrows did), and Delete deletes it${deps.steps ? " · ← and → show the previous and next picture, unless a region is being drawn or is selected" : ""} · wheel or + − zooms; on a tall picture at full width the wheel scrolls and Ctrl+wheel zooms · 1 is 100%, 0 the whole picture, f its full width or height · Space+drag pans, and so do the arrows, Page Up and Page Down when the picture is larger than the screen · o shows or hides the regions · v value view · p plays or pauses an animation · Esc closes</p></details><span class="lb-back" role="group" aria-label="Backdrop" hidden>${BACKDROPS.map(([k, l]) => `<button type="button" data-back="${k}" aria-label="${l}" title="${l} backdrop" aria-pressed="${k === "grey"}"></button>`).join("")}</span>${ANIM_HTML}${valueBtn()}${deps.steps ? `<button type="button" class="text-btn lb-prev"${deps.steps.prev ? "" : " disabled"}>Previous</button><button type="button" class="text-btn lb-next"${deps.steps.next ? "" : " disabled"}>Next</button>` : ""}<button type="button" class="text-btn lb-fit" aria-keyshortcuts="f">Fit width</button><button type="button" class="lb-zoom" title="Switch between 100% (1 picture pixel = 1 screen pixel) and the whole picture">100%</button><span class="lb-size">${ref.width} × ${ref.height}</span><button type="button" class="text-btn lb-close">Close</button></div>`;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const stage = q(".lb-stage"), plateEl = q(".lb-plate"), img = q<HTMLImageElement>("img");
  const boxes = q(".lb-boxes"), draftEl = q(".lb-draft"), pendingEl = q(".lb-pending");
  const note = q(".lb-note"), zoomEl = q(".lb-zoom"), fitEl = q(".lb-fit"), sizeEl = q(".lb-size");
  const acts = q(".lb-acts"), saidEl = q(".lb-said"), goEl = q(".lb-go");
  let closed = false;
  let from: Pt | null = null; // a drag in progress
  let panFrom: Pt | null = null; // a Space+drag or middle-drag pan in progress
  let space = false; // Space is held: a left drag pans
  let draft: Region | null = null; // the box being drawn, in 0..1
  let grab: { region: Region; at: [number, number] } | null = null; // the draft is this saved region in its new place (O3-1)
  let sel: string | null = null; // the selected region's tag
  let motion: Motion | null = null;

  // ---------- geometry: one View for painting the plate and for pointer maths ----------
  // A View's scale is CSS px per original pixel: 100% is 1 / dpr (p9).
  let dpr = window.devicePixelRatio || 1;
  let view: View = { scale: 0, tx: 0, ty: 0 };
  // Follows the stage's size until the artist zooms: the whole picture, or its full width (or height).
  let fit: "whole" | "fill" | null = imgSize.h / imgSize.w > TALL ? "fill" : "whole";
  const rect = () => stage.getBoundingClientRect();
  const vpOf = (r: DOMRect) => ({ w: r.width, h: r.height });
  const fitScale = () => fitView(imgSize, vpOf(rect())).scale;
  /** The View now, refitted to the stage while `fit` says so. A fresh "fill" starts at the top left. */
  const cur = () => {
    const vp = vpOf(rect());
    if (fit === "whole") view = fitView(imgSize, vp);
    else if (fit === "fill") {
      const s = fillScale(imgSize, vp);
      view = view.scale > 0 ? zoomAt(view, s / view.scale, { x: vp.w / 2, y: vp.h / 2 }, s) : { scale: s, tx: 0, ty: 0 };
      view = panBy(view, 0, 0, imgSize, vp);
    }
    return view;
  };
  function refit(to: "whole" | "fill") {
    fit = to;
    view = { scale: 0, tx: 0, ty: 0 };
    layout();
  }
  /** Whether the picture runs past the stage, so there is somewhere to pan to. */
  const overflows = () => {
    const p = plateOf(cur(), imgSize), r = rect();
    return p.width > r.width + 0.5 || p.height > r.height + 0.5;
  };
  /** The plate on screen (client px), for `normRect` (C21). */
  const plateClient = (): Box => {
    const r = rect();
    const p = plateOf(cur(), imgSize);
    return { ...p, left: r.left + p.left, top: r.top + p.top };
  };
  function layout() {
    const r = rect();
    if (!(r.width > 0 && r.height > 0)) return;
    const v = fit ? cur() : (view = panBy(view, 0, 0, imgSize, vpOf(r)));
    const p = plateOf(v, imgSize);
    // Sharp at 100% on any display scaling: the picture is laid out at its own size and scaled by a
    // transform, on a plate moved to a whole screen pixel. Sized or placed by left/top, the browser
    // resamples it (measured at 125, 150 and 175%).
    const snap = (t: number, off: number) => Math.round((off + t) * dpr) / dpr - off;
    const nw = img.naturalWidth || imgSize.w, nh = img.naturalHeight || imgSize.h;
    plateEl.style.width = `${p.width}px`;
    plateEl.style.height = `${p.height}px`;
    plateEl.style.transform = `translate(${snap(p.left, r.left)}px, ${snap(p.top, r.top)}px)`;
    img.style.width = `${nw}px`;
    img.style.height = `${nh}px`;
    img.style.transform = `scale(${p.width / nw}, ${p.height / nh})`;
    zoomEl.textContent = `${Math.round(v.scale * dpr * 100)}%`;
    fitEl.textContent = fit === "fill" ? "Fit whole" : imgSize.w / imgSize.h < r.width / r.height ? "Fit width" : "Fit height";
  }
  /** Pans so `r` (0..1 of the image) is centred, unless it is already wholly on screen. */
  function reveal(r: Region) {
    const s = rect();
    const p = plateOf(cur(), imgSize);
    const [l, t, w, h] = [p.left + r.x * p.width, p.top + r.y * p.height, r.w * p.width, r.h * p.height];
    if (l >= 0 && t >= 0 && l + w <= s.width && t + h <= s.height) return;
    setView(panBy(cur(), s.width / 2 - (l + w / 2), s.height / 2 - (t + h / 2), imgSize, vpOf(s)));
  }
  function setView(v: View) {
    if (fit === "whole" || v.scale !== view.scale) fit = null; // a pan at full width stays at full width
    view = v;
    layout();
  }
  /** Zooms at `pt` (stage px; the centre by default). The floor is fit, or 100% when that is smaller. */
  function zoomBy(factor: number, pt?: Pt) {
    const r = rect();
    if (!(r.width > 0 && r.height > 0)) return;
    // An icon fills the window at more than the maximum: zooming in never makes it smaller.
    const max = Math.max(MAX_ZOOM / dpr, fillScale(imgSize, vpOf(r)));
    setView(zoomAt(cur(), factor, pt ?? { x: r.width / 2, y: r.height / 2 }, Math.min(fitScale(), 1 / dpr), max));
  }
  function step(to: "prev" | "next") {
    if (grab || draft || !pendingEl.hidden) { // the next picture would drop it
      const why = grab ? MOVING : "Tag the region you drew first, or press Escape to let it go.";
      if (draft) stage.focus(QUIET); // Enter and the arrows go on with it there; on this button they don't
      return say(why);
    }
    const had = !!document.activeElement?.closest(`.lb-${to}`);
    deps.steps?.[to]?.(); // this lightbox is closed now
    if (had) document.querySelector<HTMLElement>(`.lightbox .lb-${to}:not([disabled])`)?.focus();
  }
  const at100 = () => Math.abs(cur().scale * dpr - 1) < 1e-6;
  const to100 = () => zoomBy(1 / dpr / cur().scale);
  // The window moved to a screen with another scaling, or the scaling changed: the same percentage, sharp again.
  function watchDpr() {
    if (typeof matchMedia !== "function") return;
    matchMedia(`(resolution: ${dpr}dppx)`).addEventListener("change", () => {
      const was = dpr;
      dpr = window.devicePixelRatio || 1;
      const r = rect();
      if (!fit) view = zoomAt(view, was / dpr, { x: r.width / 2, y: r.height / 2 }, 0, Infinity);
      layout();
      watchDpr();
    }, { once: true, signal });
  }
  const place = (b: HTMLElement, r: Region) => {
    b.style.left = pct(r.x);
    b.style.top = pct(r.y);
    b.style.width = pct(r.w);
    b.style.height = pct(r.h);
  };
  function showDraft(r: Region | null) {
    draft = r;
    draftEl.hidden = !r;
    if (!r) grab = null;
    boxes.classList.toggle("is-moving", !!grab);
    if (!r) return;
    hold();
    place(draftEl, r);
  }
  /** A region is cut from the first frame, so that is the frame on show while one is drawn or selected (P6-1). */
  function hold() {
    if (!motion?.on()) return;
    motion.set(false);
    say("The animation is paused: a region is cut from its first frame.");
  }
  const regionTags = () => (store.refs.get(refId)?.tags ?? []).filter((t) => t.region);
  function renderBoxes() {
    boxes.replaceChildren(
      ...regionTags().map((t) => {
        const b = document.createElement("div");
        b.className = "lb-box";
        b.dataset.tag = t.id;
        b.tabIndex = 0; // Tab names it, as hover does; Enter selects it
        b.setAttribute("role", "button");
        const ink = opInk(store.tax, t.operationId);
        const [plain, tech] = nameOf(t);
        b.setAttribute("aria-label", tech ? `${plain} › ${tech}` : plain);
        b.innerHTML = `<span class="lb-tag"><span class="text">${esc(plain)}</span>${tech ? ` › ${esc(tech)}` : ""}</span>`;
        place(b, t.region!);
        b.style.setProperty("--c", ink.base);
        b.style.setProperty("--t", ink.text);
        return b;
      }),
    );
    select(sel); // its tag may be gone
  }
  const nameOf = (t: Tag): [string, string | null] => [
    opLabel(store.tax, t.operationId).plain,
    t.techniqueId ? (store.tax.techniques.find((x) => x.id === t.techniqueId)?.name ?? t.techniqueId) : null,
  ];
  /** Lights a region's box and its chip in the docked picker (t4); null clears. */
  function light(id: string | null) {
    for (const b of [...boxes.children, ...el.querySelectorAll(".lb-side .pk-chip")]) b.classList.toggle("is-hot", id !== null && (b as HTMLElement).dataset.tag === id);
  }
  /** Selects a region: its box stays lit and its actions show. */
  function select(id: string | null) {
    const t = regionTags().find((x) => x.id === id);
    sel = t?.id ?? null;
    acts.hidden = !t;
    for (const b of boxes.children) {
      const on = (b as HTMLElement).dataset.tag === sel;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    if (!t) return;
    hold();
    const name = nameOf(t).filter(Boolean).join(" › ");
    acts.querySelector("b")!.textContent = name;
    acts.setAttribute("aria-label", `Region: ${name}`);
  }
  let made: string | null = null; // the picture just cropped out, for "Open it"
  function say(text: string, open: string | null = null) {
    if (closed) return;
    saidEl.textContent = text;
    made = open;
    goEl.hidden = !(open && deps.open);
  }
  async function act(what: string, id = sel) {
    const t = regionTags().find((x) => x.id === id);
    if (!t) return;
    say("");
    if (what === "change") {
      showPending(null); // its picker makes room for this one
      return deps.openPicker({
        refId,
        region: t.region,
        title: "Change this region",
        preset: [{ operationId: t.operationId }],
        onApply: (tags) => change(sel ?? t.id, tags), // the one the bar names now: another click may have chosen it
      });
    }
    try {
      if (what === "delete") {
        store.apply(await api.removeTag(refId, t.id));
        say("Region deleted. Undo brings it back.");
        if (!closed) stage.focus(QUIET);
      } else {
        const own = acts.querySelector<HTMLButtonElement>('[data-act="own"]')!;
        own.disabled = true; // a large picture takes a moment
        try {
          const c = await cropRegion(api, store, store.refs.get(refId)!, t.region!);
          say(`Saved “${c.title}” as its own picture.`, c.id);
        } finally {
          own.disabled = false;
          if (!closed && !el.contains(document.activeElement)) own.focus(); // disabling it may drop the focus
        }
      }
    } catch (e) {
      say(`${what === "delete" ? "Couldn't delete it" : "Couldn't save it"}: ${e}`);
    }
  }
  /** The first choice replaces the tag; any others are added beside it. All go where the region is
   * now: it may have been moved while the picker was open. */
  async function change(id: string, tags: NewTag[]): Promise<boolean> {
    const region = regionTags().find((t) => t.id === id)?.region;
    const [first, ...more] = tags.map((t) => (region ? { ...t, region } : t));
    if (!first) return false;
    try {
      store.apply(await api.updateTag(refId, id, first));
      if (more.length) store.apply(await api.addTags(refId, more));
      say("Region changed.");
      return true;
    } catch (e) {
      say(`Couldn't change it: ${e}`);
      return false;
    }
  }
  /** The smallest region under the pointer. */
  function under(e: MouseEvent) {
    const r = rect();
    const regions = regionTags().map((t) => ({ tagId: t.id, region: t.region! }));
    const pt = { x: e.clientX - r.left, y: e.clientY - r.top };
    return boxes.hidden ? null : hitRegion(regions, pt, plateOf(cur(), imgSize));
  }
  let clicked = -Infinity; // when the picture was last clicked
  /** What a click there selects: of several tags on one region, the next one each time. A double click is one. */
  function nextUnder(e: MouseEvent) {
    const hit = under(e), at = regionTags().find((t) => t.id === hit)?.region;
    const ids = at ? regionTags().filter((t) => same(t.region!, at)).map((t) => t.id) : [];
    const twice = e.timeStamp - clicked < 500 && ids.includes(sel ?? "");
    clicked = e.timeStamp;
    return twice ? sel : (ids[ids.indexOf(sel ?? "") + 1] ?? ids[0] ?? null);
  }
  /** The committed box is a read-only marker of what the picker will save; later edits start a new draft. */
  function showPending(r: Region | null) {
    pendingEl.hidden = !r;
    if (r) place(pendingEl, r);
  }
  /** The selected region, and what a drag at the pointer does to it: [0, 0] moves it, else those sides are pulled. */
  function gripAt(e: MouseEvent): typeof grab {
    const region = boxes.hidden ? undefined : regionTags().find((t) => t.id === sel)?.region;
    if (!region) return null;
    const p = plateClient();
    const side = (d: number, len: number) => {
      const near = Math.min(EDGE, len / 4);
      return d < -near || d > len + near ? null : d < near ? -1 : d > len - near ? 1 : 0;
    };
    const x = side(e.clientX - p.left - region.x * p.width, region.w * p.width);
    const y = side(e.clientY - p.top - region.y * p.height, region.h * p.height);
    return x === null || y === null ? null : { region, at: [x, y] };
  }
  /** What a drag makes: a new region, or the selected one in its new place. */
  function drawn(a: Pt, b: Pt): Region | null {
    const p = plateClient();
    return grab ? reshape(grab.region, grab.at, [(b.x - a.x) / p.width, (b.y - a.y) / p.height]) : normRect(a, b, p);
  }
  /** Saves the draft as the new place of the region it came from, for every tag on that very region. */
  async function saveMove(was: Region, region: Region) {
    from = null;
    try {
      store.apply(await api.moveRegion(refId, regionTags().filter((t) => same(t.region!, was)).map((t) => t.id), region)); // clears the draft
      say("Region changed. Undo puts it back.");
    } catch (e) {
      showDraft(null);
      say(`Couldn't change it: ${e}`);
    }
  }
  function commit(region: Region) {
    if (grab) return void saveMove(grab.region, region);
    from = null; // Enter mid-drag ends the drag, so its pointerup can't commit again
    showDraft(null);
    showPending(region);
    deps.openPicker({ refId, region });
  }

  // ---------- pointer: drag a box, or pan ----------
  const pt = (e: MouseEvent): Pt => ({ x: e.clientX, y: e.clientY });
  stage.addEventListener("pointerdown", (e) => {
    if (e.button === 1 || (e.button === 0 && space)) {
      e.preventDefault(); // no middle-click autoscroll
      panFrom = pt(e);
      stage.setPointerCapture?.(e.pointerId);
      stage.focus(QUIET);
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection, no native image drag
    from = pt(e);
    showDraft(null);
    grab = gripAt(e);
    stage.setPointerCapture?.(e.pointerId);
    stage.focus(QUIET);
  }, { signal });
  stage.addEventListener("pointermove", (e) => {
    if (panFrom) {
      const p = pt(e);
      setView(panBy(cur(), p.x - panFrom.x, p.y - panFrom.y, imgSize, vpOf(rect())));
      panFrom = p;
    } else if (from) showDraft(drawn(from, pt(e)));
    else {
      light(under(e));
      const at = gripAt(e)?.at;
      stage.dataset.grip = !at ? "" : at[0] && at[1] ? (at[0] === at[1] ? "nwse" : "nesw") : at[0] ? "ew" : at[1] ? "ns" : "move";
    }
  }, { signal });
  stage.addEventListener("pointerup", (e) => {
    if (panFrom) return void (panFrom = null);
    if (!from) return;
    const to = pt(e), start = from;
    from = null;
    const r = drawn(start, to);
    if (Math.hypot(to.x - start.x, to.y - start.y) < CLICK) {
      showDraft(null);
      select(nextUnder(e)); // a click on nothing clears the selection
    } else if (r) commit(r);
    else showDraft(null);
  }, { signal });
  // A cancelled pointer, or capture lost mid-drag (window blur, a system gesture), ends the drag.
  const dropDrag = () => {
    panFrom = null;
    if (!from) return; // a keyboard draft is not a drag
    from = null;
    showDraft(null);
  };
  stage.addEventListener("pointercancel", dropDrag, { signal });
  stage.addEventListener("lostpointercapture", dropDrag, { signal });
  // The hover label goes when the pointer leaves the stage (M8).
  stage.addEventListener("pointerleave", () => light(null), { signal });
  // A docked picker's chip lights its region too.
  const chipOf = (e: Event) => (e.target as Element).closest<HTMLElement>(".lb-side .pk-chip");
  for (const on of ["mouseover", "focusin"]) el.addEventListener(on, (e) => void (chipOf(e) && light(chipOf(e)!.dataset.tag!)), { signal });
  for (const off of ["mouseout", "focusout"]) el.addEventListener(off, (e) => void (chipOf(e) && light(null)), { signal });
  // The wheel and a trackpad pinch (a ctrl+wheel) zoom at the cursor.
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = rect();
    // At full width a tall page scrolls, as a page does (d8); a wide one at full height scrolls sideways.
    if (fit === "fill" && !e.ctrlKey && overflows()) {
      const across = plateOf(cur(), imgSize).width > r.width + 0.5;
      return setView(panBy(cur(), -(e.deltaX || (across ? e.deltaY : 0)), -e.deltaY, imgSize, vpOf(r)));
    }
    zoomBy(Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top });
  }, { signal, passive: false });

  // ---------- keys ----------
  function trap(e: KeyboardEvent) {
    // Computed now: the picker adds and removes controls.
    const f = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (x) => x.getAttribute("tabindex") !== "-1" && !x.closest("[hidden]"),
    );
    if (!f.length) return;
    const a = document.activeElement, first = f[0], last = f[f.length - 1];
    const edge = !el.contains(a) || a === (e.shiftKey ? first : last);
    if (edge) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }
  el.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Tab") return trap(e);
    const t = e.target as HTMLElement;
    if (t.closest(".picker")) return; // the picker owns its keys, Esc included (it closes itself)
    if (e.key === "Escape") {
      e.preventDefault();
      if (!from && !draft && sel) {
        const box = acts.contains(t) ? [...boxes.children].find((b) => (b as HTMLElement).dataset.tag === sel) : null;
        select(null);
        return void (box as HTMLElement | null)?.focus(); // back to the region it came from
      }
      if (!from && !draft && !pendingEl.hidden) {
        // Only the drawn region is let go, with the picker that would still save it.
        showPending(null);
        deps.closePicker?.();
        say("");
        return stage.focus();
      }
      if (!from && !draft) return close();
      from = null; // a drag or a draft in progress is cancelled first
      return showDraft(null);
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return; // Ctrl+Z and friends reach the undo keys
    if (!isTextEntry(t)) {
      if (letterOf(e) === "v") return toggleValue();
      if (letterOf(e) === "p") return motion?.toggle();
      if (letterOf(e) === "f") return refit(fit === "fill" ? "whole" : "fill");
      if (letterOf(e) === "o") {
        boxes.hidden = !boxes.hidden;
        return boxes.hidden ? select(null) : undefined;
      }
      if (e.key === "Delete" || e.key === "Backspace") return void (e.repeat || act("delete", t.dataset.tag ?? sel));
      const zoom = ZOOM_KEYS[e.key];
      if (zoom) return void zoomBy(zoom);
      // A docked picker's digits pick operations: they never zoom (Task 8 F2: tagging at 416% went to 100%).
      const picking = !!el.querySelector(".lb-side .picker");
      if (!picking && (e.key === "0" || (!e.shiftKey && e.code === "Digit0"))) { // AZERTY's unshifted "à" (M2)
        return refit("whole");
      }
      if (!picking && digitOf(e) === 1) return to100(); // one picture pixel per screen pixel; AZERTY "&" too (M2)
    }
    // The stage's keys work from a Tab-focused region box too (review I1), and the arrows from the selected region's actions.
    const d = ARROWS[e.key];
    if (t !== stage && !t.matches(".lb-box") && !(acts.contains(t) && (d || (grab && e.key === "Enter")))) return;
    if (t.matches(".lb-box") && !grab && (e.key === "Enter" || e.key === " ")) { // a region is a button: its actions take the focus
      e.preventDefault();
      select(t.dataset.tag!);
      return acts.querySelector("button")!.focus();
    }
    if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      if (deps.steps && !overflows()) return step(e.key === "PageUp" ? "prev" : "next"); // nothing to pan
      const s = rect();
      return setView(panBy(cur(), 0, (e.key === "PageUp" ? 0.9 : -0.9) * s.height, imgSize, vpOf(s)));
    }
    if (e.key === " ") {
      e.preventDefault();
      space = true;
      return void el.classList.add("is-pan");
    }
    if (e.key === "Enter") {
      e.preventDefault();
      return draft ? commit(draft) : showDraft(CENTRED);
    }
    if (!d) return;
    e.preventDefault();
    const [dx, dy] = d;
    // s11: with a list, ← and → step through it, unless a region or a picture wider than the stage takes them.
    if (deps.steps && dx && !e.shiftKey && !draft && !from && !sel && t === stage && imgSize.w * cur().scale <= rect().width + 0.5)
      return step(dx < 0 ? "prev" : "next");
    // R19: a draft takes the arrows, and so does the selected region; with none, they pan a picture larger than the stage, else they draft.
    const region = regionTags().find((x) => x.id === sel)?.region;
    if (!draft && region) grab = { region, at: [0, 0] };
    if (!draft && !grab && overflows()) {
      const s = rect();
      return setView(panBy(cur(), -dx * PAN_STEP * s.width, -dy * PAN_STEP * s.height, imgSize, vpOf(s)));
    }
    showDraft(reshape(draft ?? grab?.region ?? CENTRED, e.shiftKey ? [1, 1] : [0, 0], [dx * STEP, dy * STEP]));
    if (grab) say(MOVING);
  }, { signal });
  // Space is released wherever focus went (a notice over the lightbox), or by leaving the window:
  // a stuck Space would turn every drag into a pan (review I2).
  const releaseSpace = () => {
    space = false;
    el.classList.remove("is-pan");
  };
  document.addEventListener("keyup", (e) => void (e.key === " " && releaseSpace()), { capture: true, signal });
  window.addEventListener("blur", releaseSpace, { signal });
  // A Tab-focused region box off-screen pans the View to show it (review I1); the stage is
  // `overflow: clip`, so focus never scrolls it behind the View's back.
  el.addEventListener("focusin", (e) => {
    const id = (e.target as HTMLElement).closest?.<HTMLElement>(".lb-box")?.dataset.tag;
    const r = regionTags().find((t) => t.id === id)?.region;
    if (r) reveal(r);
  }, { signal });
  el.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t.closest(".lb-close")) return close();
    if (t.closest(".lb-prev")) return step("prev");
    if (t.closest(".lb-next")) return step("next");
    if (t.closest(".lb-fit")) return refit(fit === "fill" ? "whole" : "fill");
    if (t.closest(".lb-zoom")) return at100() ? refit("whole") : to100();
    if (t.closest(".anim-btn")) return motion?.toggle();
    if (t.closest("[data-value-btn]")) return toggleValue();
    if (t.closest(".lb-go")) return close(), deps.open?.(made!); // closed first: the new picture never opens behind it
    const what = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (what) return void act(what);
    const back = t.closest<HTMLElement>("[data-back]");
    if (!back) return;
    plateEl.dataset.back = back.dataset.back;
    el.querySelectorAll("[data-back][aria-pressed]").forEach((b) => b.setAttribute("aria-pressed", String(b === back)));
  }, { signal });

  // Focus never leaves the modal: not by a click behind it, and not when the picker removes itself
  // (after tagging or its own Esc), which would drop focus to <body> where the Reference view's keys act.
  // Dialogs raised over the lightbox own their focus and keys: Task 9's notices (the duplicate
  // prompt lives in one) and the save-failure dialog (Task 5). Anything else outside is behind the modal.
  const OVER = '[role="dialog"]:not(.lightbox), [role="alertdialog"], .notice';
  const stray = (n: unknown) => !el.contains(n as Node) && !(n as Element | null)?.closest?.(OVER);
  document.addEventListener("focusin", (e) => {
    if (stray(e.target)) stage.focus();
  }, { signal });
  // A key aimed outside the modal (focus fell to <body>) never reaches the page behind: it is
  // re-sent from the stage, so Esc, v and the undo keys still act, as the lightbox's own.
  document.addEventListener("keydown", (e) => {
    if (e.isComposing || !stray(e.target)) return;
    e.stopPropagation();
    e.preventDefault(); // Tab included: it can't walk into the page behind
    stage.focus();
    if (e.key !== "Tab") stage.dispatchEvent(new KeyboardEvent("keydown", e));
  }, { capture: true, signal });
  const isPicker = (n: Node) => n instanceof Element && (n.matches(".picker") || !!n.querySelector(".picker"));
  const keepFocus = new MutationObserver((records) => {
    if (closed) return;
    // A picker that left without saving (its Esc) leaves no region being tagged.
    if (records.some((r) => [...r.removedNodes].some(isPicker)) && !el.querySelector(".picker")) showPending(null);
    if (stray(document.activeElement)) stage.focus();
  });
  keepFocus.observe(el, { childList: true, subtree: true });
  const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(layout) : null;
  resize?.observe(stage);

  const unsubscribe = store.subscribe((c) => {
    if (c.reset || !store.refs.has(refId)) return close();
    goEl.hidden = true; // what it opens may be undone, and its words go with the next change (keys.ts)
    // The pending marker stays: a docked picker still saves that region (the picker leaving clears it).
    if (c.references.some((r) => r.id === refId)) showDraft(null);
    if (c.taxonomy || c.links || c.references.some((r) => r.id === refId)) renderBoxes();
  });

  function close() {
    if (closed) return;
    closed = true;
    life.abort();
    unsubscribe();
    keepFocus.disconnect();
    resize?.disconnect();
    motion?.stop();
    el.remove();
    if (opener?.isConnected) opener.focus();
    deps.onClose?.(); // the caller closes a picker docked inside (it went with el)
  }

  // The thumbnail shows at once. The source (the original, or Task 3's PNG preview) is preloaded
  // off-screen and swapped in only once it decodes. A preview, a refusal or a failed load keeps
  // what is shown and says so (Review Focus 3): the pane is never blank.
  img.setAttribute("src", api.assetUrl(ref.thumb1024));
  img.addEventListener("load", layout, { signal }); // each file has its own size to scale from
  const sayNote = (text: string) => {
    if (closed) return;
    note.textContent = text;
    note.hidden = !text;
  };
  const slow = setTimeout(() => sayNote(PREPARING), 400);
  signal.addEventListener("abort", () => clearTimeout(slow));
  const ready = (text: string) => (clearTimeout(slow), sayNote(text));
  const sayBroken = () => ready(BROKEN_NOTE);
  void Promise.resolve()
    .then(() => api.lightboxSource(refId))
    .then((s) => {
      if (closed) return;
      // A missing or malformed reply is a refusal too: never a throw, never a blank pane.
      if (!s || typeof s.path !== "string" || !s.path) return sayBroken();
      if (note.textContent !== PREPARING) sayNote(noteFor(s)); // else that stays until the picture is in
      q(".lb-back").hidden = s.alpha !== true;
      if (s.originalWidth > 0 && s.originalHeight > 0) {
        if (!fit) view.scale *= imgSize.w / s.originalWidth; // the same picture on screen, counted in its true pixels
        imgSize = { w: s.originalWidth, h: s.originalHeight };
        sizeEl.textContent = `${imgSize.w} × ${imgSize.h}`;
        layout();
      }
      const url = api.assetUrl(s.path);
      if (ref.animated) return ready(noteFor(s)), void (motion = playIn(img, q(".anim"), api.assetUrl(ref.thumb1024), async () => url));
      const pre = new Image();
      pre.addEventListener("load", () => {
        if (closed) return;
        ready(noteFor(s));
        img.setAttribute("src", url);
      }, { once: true });
      pre.addEventListener("error", sayBroken, { once: true }); // e.g. the original gone from disk
      pre.src = url;
    })
    .catch(sayBroken); // refused: the thumbnail stays
  document.body.append(el);
  renderBoxes();
  layout();
  watchDpr();
  stage.focus(QUIET);
  return { close };
}
