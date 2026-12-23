// Present (A6): one picture at a time in board order, on a plain ground, full screen where the
// webview allows it and over the whole window where it doesn't. Animated pictures play and can
// always be paused (WCAG 2.2.2); under reduced motion they start still.
import type { Api, Reference } from "../api";
import { holdModal } from "../modal";
import type { Store } from "../store";

const BACK = ["black", "grey", "white"] as const;
/** How the artist left it, until Horus closes. */
const look = { back: 0, bare: false };

/** `ids` in order, from `start`. `onClose` gets the picture that was showing. */
export function openPresent(api: Api, store: Store, ids: string[], start: string | null, onClose: (id: string) => void): { close(): void } | null {
  let list = ids.filter((id) => store.refs.has(id));
  if (!list.length) return null;
  let i = Math.max(0, start ? list.indexOf(start) : 0);
  const still = matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  let playing = !still;
  let full = ""; // the original of the picture showing, once Rust has named it
  let seq = 0;
  let open = true;
  let wasFull = false;

  const el = document.createElement("div");
  el.className = "present";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", "Present");
  el.classList.toggle("is-value", document.body.classList.contains("value")); // starts as the artist was looking
  const btn = (act: string, label: string, keys: string) => `<button type="button" class="text-btn" data-pr="${act}" aria-keyshortcuts="${keys}">${label}</button>`;
  el.innerHTML = `<div class="pr-stage" tabindex="0" aria-label="Picture. Arrow keys or Space move, Escape closes."><img class="pr-img" alt="" draggable="false"></div>
    <p class="sr-only" role="status" data-said></p>
    <div class="pr-bar">
      <p class="pr-text"><span class="pr-title"></span> <span class="pr-at mono"></span><span class="pr-credit"></span></p>
      <div class="pr-acts">${btn("prev", "Previous", "ArrowLeft")}${btn("next", "Next", "ArrowRight Space")}${btn("play", "Pause", "p")}${btn("back", "", "b")}${btn("bare", "Hide text", "h")}${btn("close", "Close", "Escape")}</div>
    </div>`;
  document.body.append(el);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const img = $<HTMLImageElement>(".pr-img");
  const cur = () => store.refs.get(list[i])!;

  /** The still is the cached preview: it never moves. */
  function source() {
    const r = cur();
    const src = full && (playing || !r.animated) ? full : api.assetUrl(r.thumb1024);
    if (img.getAttribute("src") !== src) img.src = src;
    const p = $<HTMLButtonElement>('[data-pr="play"]');
    p.hidden = !r.animated;
    p.textContent = playing ? "Pause" : "Play";
  }
  const credits = (r: Reference) => [r.creator, r.year, r.credit].filter(Boolean).join(" · ");

  function show(k: number) {
    i = Math.max(0, Math.min(list.length - 1, k));
    const r = cur(), at = `${i + 1} of ${list.length}`, mine = ++seq;
    img.alt = r.title;
    $(".pr-title").textContent = r.title;
    $(".pr-at").textContent = at;
    $(".pr-credit").textContent = credits(r);
    $("[data-said]").textContent = `${r.title}, ${at}`;
    full = "";
    source();
    api.lightboxSource(r.id).then(
      (s) => {
        if (mine !== seq || !open) return; // the artist has moved on
        full = api.assetUrl(s.path);
        source();
      },
      () => {}, // the preview stays
    );
  }
  function dress() {
    el.dataset.back = BACK[look.back];
    el.classList.toggle("is-bare", look.bare);
    $('[data-pr="back"]').textContent = `Backdrop: ${BACK[look.back]}`;
    $('[data-pr="bare"]').textContent = look.bare ? "Show text" : "Hide text";
  }

  const ACTS: Record<string, () => void> = {
    prev: () => show(i - 1),
    next: () => show(i + 1),
    first: () => show(0),
    last: () => show(list.length - 1),
    play: () => {
      if (!cur().animated) return;
      playing = !playing;
      source();
    },
    back: () => {
      look.back = (look.back + 1) % BACK.length;
      dress();
    },
    bare: () => {
      look.bare = !look.bare;
      dress();
      if (look.bare) $(".pr-stage").focus(); // the bar shows while the keyboard is in it
    },
    value: () => void el.classList.toggle("is-value"),
    close,
  };
  const KEYS: Record<string, string> = {
    ArrowRight: "next", ArrowDown: "next", PageDown: "next", " ": "next",
    ArrowLeft: "prev", ArrowUp: "prev", PageUp: "prev",
    Home: "first", End: "last", Escape: "close", F5: "close",
    p: "play", b: "back", h: "bare", v: "value",
  };
  el.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the board behind never hears it, Ctrl+Z included
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " && (e.target as Element).tagName === "BUTTON") return; // presses it
    const act = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!act) return;
    e.preventDefault();
    ACTS[act]();
  });
  el.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("[data-pr]")?.dataset.pr;
    if (act) ACTS[act]();
    else if ((e.target as Element).closest(".pr-stage")) ACTS.next();
  });
  img.addEventListener("error", () => {
    if (!full) return;
    full = ""; // a missing original: the preview stands in
    source();
  });
  // Esc in full screen may leave it without a key event: leaving full screen closes Present.
  const onFull = () => {
    if (document.fullscreenElement === el) wasFull = true;
    else if (wasFull) close();
  };
  document.addEventListener("fullscreenchange", onFull);
  const unsubscribe = store.subscribe((c) => {
    if (c.reset) return close();
    const id = list[i];
    list = list.filter((x) => store.refs.has(x));
    if (!list.length) return close();
    if (list[i] !== id) show(Math.max(0, list.includes(id) ? list.indexOf(id) : i));
  });
  function close() {
    if (!open) return;
    open = false;
    document.removeEventListener("fullscreenchange", onFull);
    unsubscribe();
    release();
    if (document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
    el.remove();
    onClose(list[i] ?? "");
  }
  const release = holdModal(el, close);
  dress();
  show(i);
  $(".pr-stage").focus();
  // Refused or missing: the sheet already covers the window.
  void el.requestFullscreen?.()?.catch(() => {});
  return { close };
}
