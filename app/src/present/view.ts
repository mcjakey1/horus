// Present (A6): one picture at a time in board order, on a plain ground, full screen where the
// webview allows it and over the whole window where it doesn't. Animated pictures play and can
// always be paused (WCAG 2.2.2); under reduced motion they start still.
import type { Api, Reference } from "../api";
import { letterOf } from "../keys";
import { holdModal } from "../modal";
import type { Store } from "../store";
import { toggleValue, valueBtn } from "../value";

const TALL = 3; // height ÷ width past which a picture opens at its full width and scrolls, as in the lightbox (P2-6)
const STILL = 3000; // the pointer goes after this long without a move, ms (P2-7)
const BACK = ["black", "gray", "white"] as const;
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
  el.tabIndex = -1; // a click on the bar's words leaves the keys in here
  const btn = (act: string, label: string, keys: string) => `<button type="button" class="text-btn" data-pr="${act}" aria-keyshortcuts="${keys}">${label}</button>`;
  el.innerHTML = `<div class="pr-stage" tabindex="0" aria-label="Picture. Arrow keys or Space move, Escape closes."><img class="pr-img" alt="" draggable="false"></div>
    <p class="sr-only" role="status" data-said></p>
    <div class="pr-bar">
      <p class="pr-text"><span class="pr-title"></span> <span class="pr-at mono"></span><span class="pr-credit"></span></p>
      <div class="pr-acts">${btn("prev", "Previous", "ArrowLeft")}${btn("next", "Next", "ArrowRight Space")}${btn("play", "Pause", "p")}${btn("back", "", "b")}${valueBtn(`data-pr="value"`)}${btn("bare", "Hide text", "h")}${btn("close", "Close", "Escape")}</div>
    </div>`;
  document.body.append(el);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const img = $<HTMLImageElement>(".pr-img");
  const stage = $(".pr-stage");
  const cur = () => store.refs.get(list[i])!;

  /** The still is the cached preview: it never moves. */
  function source() {
    const r = cur();
    const src = full && (playing || !r.animated) ? full : api.assetUrl(r.thumb1024);
    if (img.getAttribute("src") !== src) img.src = src;
    const p = $<HTMLButtonElement>('[data-pr="play"]');
    if (!r.animated && document.activeElement === p) stage.focus(); // a button that goes would take the keys with it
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
    stage.classList.toggle("is-tall", r.height > TALL * r.width);
    stage.scrollTop = 0;
    img.style.setProperty("--ar", String(r.width / r.height || 1));
    img.style.setProperty("--w", String(r.width || 9999));
    img.style.setProperty("--h", String(r.height || 9999));
    img.classList.remove("is-clear");
    full = "";
    source();
    api.lightboxSource(r.id).then(
      (s) => {
        if (mine !== seq || !open) return; // the artist has moved on
        full = api.assetUrl(s.path);
        img.classList.toggle("is-clear", s.alpha === true); // a black logo on black: its card stays behind it (P2-4)
        source();
      },
      () => {}, // the preview stays
    );
  }
  /** The ends stay put: the picture there is not loaded, or played, again. */
  const go = (k: number) => {
    if (list[k] && k !== i) show(k);
  };
  function dress() {
    el.dataset.back = BACK[look.back];
    el.classList.toggle("is-bare", look.bare);
    $('[data-pr="back"]').textContent = `Backdrop: ${BACK[look.back]}`;
    $('[data-pr="bare"]').textContent = look.bare ? "Show text" : "Hide text";
  }

  const ACTS: Record<string, () => void> = {
    prev: () => go(i - 1),
    next: () => go(i + 1),
    first: () => go(0),
    last: () => go(list.length - 1),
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
      if (look.bare) stage.focus(); // the bar shows while the keyboard is in it
    },
    value: toggleValue,
    close,
  };
  const KEYS: Record<string, string> = {
    ArrowRight: "next", ArrowDown: "next", PageDown: "next", " ": "next",
    ArrowLeft: "prev", ArrowUp: "prev", PageUp: "prev",
    Home: "first", End: "last", Escape: "close", F5: "close",
  };
  const LETTERS: Record<string, string> = { p: "play", b: "back", h: "bare", v: "value" };
  /** A tall picture scrolls to its end before ↓ or Page Down goes on, and back before ↑ or Page Up does. */
  function scrolls(key: string): boolean {
    const d = key === "ArrowDown" || key === "PageDown" ? 1 : key === "ArrowUp" || key === "PageUp" ? -1 : 0;
    const left = d > 0 ? stage.scrollHeight - stage.clientHeight - stage.scrollTop : stage.scrollTop;
    if (!d || left < 1) return false;
    stage.scrollTop += d * stage.clientHeight * (key.startsWith("Page") ? 0.9 : 0.2);
    return true;
  }
  el.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the board behind never hears it, Ctrl+Z included
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " && (e.target as Element).tagName === "BUTTON") return; // presses it
    const act = KEYS[e.key] ?? LETTERS[letterOf(e)];
    if (!act) return;
    e.preventDefault();
    if (e.repeat && act === "close") return; // the F5 that opened it, still held
    if (!scrolls(e.key)) ACTS[act]();
  });
  el.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("[data-pr]")?.dataset.pr;
    if (act) {
      ACTS[act]();
      if (e.detail && open) stage.focus(); // after the mouse, Space is the next picture again, not the button (P2-3)
    } else if (look.bare || (e.target as Element).closest(".pr-stage")) ACTS.next(); // the hidden bar lies over the picture
  });
  let rest: ReturnType<typeof setTimeout> | undefined;
  let at = "";
  const moved = (e?: PointerEvent) => {
    const now = e ? `${e.screenX},${e.screenY}` : "";
    if (e && now === at) return; // the next picture under a resting pointer is no move
    at = now;
    el.classList.remove("is-still");
    clearTimeout(rest);
    rest = setTimeout(() => el.classList.add("is-still"), STILL);
  };
  el.addEventListener("pointermove", moved);
  moved();
  img.addEventListener("error", () => {
    if (!full) return;
    full = ""; // a missing original: the preview stands in
    source();
  });
  // Esc in full screen may leave it without a key event: leaving full screen closes Present.
  const onFull = () => {
    if (document.fullscreenElement === el) {
      wasFull = true;
      void api.showMenu(false).catch(() => {}); // Windows keeps the menu bar over a full screen (P2-2)
    } else if (wasFull) close();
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
    clearTimeout(rest);
    document.removeEventListener("fullscreenchange", onFull);
    unsubscribe();
    release();
    if (wasFull) void api.showMenu(true).catch(() => {});
    if (document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
    el.remove();
    onClose(list[i] ?? "");
  }
  const release = holdModal(el, close);
  dress();
  show(i);
  stage.focus();
  // Refused or missing: the sheet already covers the window.
  void el.requestFullscreen?.()?.catch(() => {});
  return { close };
}
