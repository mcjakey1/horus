// Animated pictures (artist update s4): the original plays in the Reference view, Compare and the
// lightbox. Paused is the still thumbnail, since a browser can't stop a GIF on a frame. Motion
// starts paused when the system asks for less of it, and a visible button stops it (WCAG 2.2.2).

/** The mark and its button; unhidden by `playIn`. `p`, not Space: Space pans the lightbox. */
export const ANIM_HTML = `<span class="anim" hidden><span class="anim-mark">Animated</span><button type="button" class="text-btn anim-btn" aria-keyshortcuts="p" title="p plays and pauses">Play animation</button></span>`;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export type Motion = { on(): boolean; set(on: boolean): void; toggle(): void; stop(): void };

/** Plays `source()`'s file in `img`; `ctl` is an `ANIM_HTML` element whose clicks the caller sends to `toggle`. */
export function playIn(img: HTMLImageElement, ctl: HTMLElement, still: string, source: () => Promise<string>, start = !reducedMotion()): Motion {
  const life = new AbortController();
  let on = false;
  const set = (next: boolean) => {
    on = next;
    ctl.querySelector("button")!.textContent = on ? "Pause animation" : "Play animation";
    if (!on) return img.setAttribute("src", still);
    source().then(
      (url) => void (on && img.setAttribute("src", url)),
      () => void (on && set(false)),
    );
  };
  img.addEventListener("error", () => void (on && set(false)), { signal: life.signal }); // the original is gone: the still stays
  ctl.hidden = false;
  set(start);
  return {
    on: () => on,
    set,
    toggle: () => set(!on),
    stop() {
      on = false;
      life.abort();
      ctl.hidden = true;
    },
  };
}
