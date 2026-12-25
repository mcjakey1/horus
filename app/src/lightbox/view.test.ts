// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api, Change, LightboxSource, Reference, Region, Tag, Taxonomy } from "../api";
import { createStore, type Store } from "../store";
import type { PickerOpts } from "../tagging/picker";
import { openLightboxWithPicker } from "./dock";
import { openLightbox } from "./view";

const tag = (id: string, operationId: string, region?: Region): Tag => ({ id, operationId, region, suggested: false });
const ref = (id: string, tags: Tag[]): Reference => ({
  id,
  title: `Plate ${id}`,
  file: `images/${id}.jpg`,
  hash: id,
  width: 300,
  height: 400, // aspect 0.75
  addedAt: "2026-11-25T00:00:00Z",
  tags,
  thumb256: `C:\\lib\\thumbs\\256\\${id}.jpg`,
  thumb1024: `C:\\lib\\thumbs\\1024\\${id}.jpg`,
});
const taxonomy: Taxonomy = {
  operations: [{ id: "sequence", name: "Sequence", plainLabel: "Lead the eye", icon: "", description: "" }],
  domains: [],
  branches: [],
  techniques: [],
  branchTechniques: [],
};
const none: Change = { references: [], removed: [], canUndo: true, canRedo: false };
const R = ref("r", [tag("t1", "sequence", { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }), tag("t2", "sequence")]);

let store: Store, api: Api, opener: HTMLButtonElement, lb: { close(): void };
let openPicker: ReturnType<typeof vi.fn<(o: PickerOpts) => void>>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** The stage is 800×600 at client (OX, OY), not the origin, so the client offset is exercised (review
 * I3). In stage px the 0.75 plate letterboxes to left 175, width 450, height 600. */
const OX = 40, OY = 30;
function stubStage() {
  $(".lb-stage").getBoundingClientRect = () =>
    ({ left: OX, top: OY, width: 800, height: 600, right: OX + 800, bottom: OY + 600, x: OX, y: OY, toJSON() {} }) as DOMRect;
}
/** The plate in stage px: its size, and the place its transform moves it to. */
const plate = () => {
  const s = $(".lb-plate").style;
  const [left, top = 0] = s.transform.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
  return { left, top, width: parseFloat(s.width), height: parseFloat(s.height) };
};
const at = (fx: number, fy: number) => ({ clientX: OX + 175 + fx * 450, clientY: OY + fy * 600 });
const pointer = (type: string, p: { clientX: number; clientY: number }, el = $(".lb-stage")) =>
  el.dispatchEvent(new MouseEvent(type, { ...p, button: 0, bubbles: true }));
const key = (k: string, init: KeyboardEventInit = {}, el: Element = document.activeElement ?? document.body) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
const near = (r: Region | undefined, want: Region) => {
  for (const k of ["x", "y", "w", "h"] as const) expect(r?.[k]).toBeCloseTo(want[k], 6);
};

beforeEach(() => {
  document.body.innerHTML = `<button id="opener">Open lightbox</button>`;
  opener = $<HTMLButtonElement>("#opener");
  opener.focus();
  store = createStore({ root: "C:\\lib", references: [R], links: [], boards: [], warning: null, taxonomyReadOnly: false }, taxonomy);
  api = {
    lightboxSource: vi.fn(async (id: string) => ({ path: `C:\\lib\\images\\${id}.jpg`, full: true, width: 300, height: 400, originalWidth: 300, originalHeight: 400, alpha: false })),
    assetUrl: (p: string) => `asset://${encodeURIComponent(p)}`,
  } as unknown as Api;
  openPicker = vi.fn<(o: PickerOpts) => void>();
  lb = openLightbox(api, store, "r", { openPicker });
  stubStage();
});
afterEach(() => {
  lb.close();
  document.body.innerHTML = "";
  document.body.classList.remove("value");
});

describe("openLightbox", () => {
  it("lightbox_is_a_modal_dialog_with_focus_inside", () => {
    const el = $(".lightbox");
    expect(el.getAttribute("role")).toBe("dialog");
    expect(el.getAttribute("aria-modal")).toBe("true");
    expect(el.getAttribute("aria-label")).toContain("Plate r");
    expect(el.contains(document.activeElement)).toBe(true);
    expect($<HTMLImageElement>(".lb-plate img").draggable).toBe(false); // no native image drag
  });

  it("a short hint, with the other keys behind a Keys disclosure (design review F10)", () => {
    expect($(".lb-hint").textContent).toBe("Drag to tag a region · v value · Esc closes");
    const keys = $(".lb-keys");
    expect(keys.tagName).toBe("DETAILS");
    expect(keys.querySelector("summary")!.textContent).toBe("Keys");
    expect(keys.textContent).toContain("Space+drag pans");
  });

  it("drag_opens_picker_with_region", () => {
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointermove", at(0.4, 0.5));
    expect($(".lb-draft").hidden).toBe(false);
    pointer("pointerup", at(0.4, 0.5));
    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(openPicker.mock.calls[0][0].refId).toBe("r");
    near(openPicker.mock.calls[0][0].region, { x: 0.1, y: 0.1, w: 0.3, h: 0.4 });
  });

  it("committed_box_stays_what_the_picker_saves", () => {
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointerup", at(0.4, 0.5));
    const saved = openPicker.mock.calls[0][0].region!;
    const marker = $(".lb-pending");
    const drawn = () => [marker.style.left, marker.style.top, marker.style.width, marker.style.height];
    expect(marker.hidden).toBe(false);
    expect($(".lb-draft").hidden).toBe(true);
    const before = drawn();
    expect(before).toEqual(["10%", "10%", "30%", "40%"]);
    key("ArrowRight", {}, $(".lb-stage")); // a fresh draft, never the committed box
    expect($(".lb-draft").hidden).toBe(false);
    key("Escape", {}, $(".lb-stage")); // drops the draft only
    pointer("pointerdown", at(0.6, 0.6));
    pointer("pointerup", at(0.601, 0.601)); // an abandoned sliver
    expect(drawn()).toEqual(before); // the marker still shows what the docked picker will save
    expect(openPicker).toHaveBeenCalledTimes(1);
    near(saved, { x: 0.1, y: 0.1, w: 0.3, h: 0.4 });
    // a chip action or Ctrl+Z changes this reference while the picker is still docked: it will
    // still save that region, so the marker stays (only the picker leaving clears it)
    store.apply({ ...none, references: [{ ...R, tags: [R.tags[1]] }] });
    expect(marker.hidden).toBe(false);
    expect(drawn()).toEqual(before);
  });

  it("enter_mid_drag_commits_once", () => {
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointermove", at(0.4, 0.5));
    key("Enter", {}, $(".lb-stage"));
    pointer("pointerup", at(0.4, 0.5)); // the drag ended with the commit
    expect(openPicker).toHaveBeenCalledTimes(1);
  });

  it("lost_pointer_capture_ends_the_drag", () => {
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointermove", at(0.4, 0.5));
    $(".lb-stage").dispatchEvent(new Event("lostpointercapture"));
    expect($(".lb-draft").hidden).toBe(true);
    pointer("pointerup", at(0.4, 0.5));
    expect(openPicker).not.toHaveBeenCalled();
  });

  it("dialogs_raised_over_the_lightbox_keep_focus_and_keys", async () => {
    for (const [role, cls] of [["alertdialog", ""], ["dialog", ""], ["status", "notice"]] as const) {
      const d = document.createElement("div");
      d.setAttribute("role", role);
      if (cls) d.className = cls;
      d.innerHTML = `<button type="button">Try again</button>`;
      document.body.append(d);
      const btn = d.querySelector("button")!;
      const pressed = vi.fn();
      btn.addEventListener("keydown", pressed);
      btn.addEventListener("click", () => d.remove());
      btn.focus();
      expect(document.activeElement).toBe(btn); // not pulled back to the stage
      key("Enter", {}, btn);
      expect(pressed).toHaveBeenCalledTimes(1); // the key reached it, not re-sent from the stage
      store.apply({ ...none, references: [{ ...R }] }); // a lightbox re-render while the dialog holds focus
      await tick();
      expect(document.activeElement).toBe(btn);
      btn.click();
      expect(d.isConnected).toBe(false); // its button works
    }
    expect(document.querySelector(".lightbox")).not.toBeNull();
  });

  it("focus_on_body_keeps_keys_in_the_modal", () => {
    expect($(".lightbox").tabIndex).toBe(-1); // a click on blank lightbox area focuses the dialog root
    const behind = vi.fn((e: Event) => (e.target as Element).closest?.(".lightbox") ?? e.target);
    document.addEventListener("keydown", behind);
    (document.activeElement as HTMLElement).blur(); // e.g. a click on empty panel space in a browser without the tabIndex
    expect(document.activeElement).toBe(document.body);
    key("v", {}, document.body);
    expect(document.body.classList.contains("value")).toBe(true); // handled by the lightbox
    expect(document.activeElement).toBe($(".lb-stage"));
    expect(behind.mock.calls.every(([e]) => (e.target as Element).closest?.(".lightbox"))).toBe(true); // nothing behind saw a body key
    (document.activeElement as HTMLElement).blur();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.body.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true); // Tab can't walk into the page behind
    expect(document.activeElement).toBe($(".lb-stage"));
    (document.activeElement as HTMLElement).blur();
    key("Escape", {}, document.body);
    expect(document.querySelector(".lightbox")).toBeNull();
    document.removeEventListener("keydown", behind);
  });

  it("picker_cancel_clears_the_marker", async () => {
    openPicker.mockImplementation(() => {
      $(".lb-side").innerHTML = `<section class="picker"><input></section>`;
      $(".lb-side input").focus();
    });
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointerup", at(0.4, 0.5));
    await tick();
    expect($(".lb-pending").hidden).toBe(false); // the picker is open for it
    $(".lb-side").innerHTML = ""; // Esc in the picker: it closes itself, nothing saved
    await tick();
    expect($(".lb-pending").hidden).toBe(true);
    expect(document.activeElement).toBe($(".lb-stage"));
  });

  it("esc_mid_drag_cancels_the_drag_only", () => {
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointermove", at(0.4, 0.5));
    key("Escape", {}, $(".lb-stage"));
    expect(document.querySelector(".lightbox")).not.toBeNull();
    expect($(".lb-draft").hidden).toBe(true);
    pointer("pointerup", at(0.4, 0.5));
    expect(openPicker).not.toHaveBeenCalled();
  });

  it("tiny_or_cancelled_drag_opens_nothing", () => {
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointerup", { clientX: at(0.1, 0.1).clientX + 2, clientY: at(0.1, 0.1).clientY + 2 });
    pointer("pointerdown", at(0.1, 0.1));
    pointer("pointercancel", at(0.5, 0.5));
    pointer("pointerup", at(0.5, 0.5)); // no drag in progress any more
    expect(openPicker).not.toHaveBeenCalled();
    expect($(".lb-draft").hidden).toBe(true);
  });

  it("keyboard_draws_region", () => {
    $(".lb-stage").focus();
    key("Enter"); // a centred box
    expect($(".lb-draft").hidden).toBe(false);
    key("ArrowRight"); // move
    key("ArrowDown", { shiftKey: true }); // taller
    key("Escape"); // cancels the draft, keeps the lightbox
    expect($(".lb-draft").hidden).toBe(true);
    expect(document.querySelector(".lightbox")).not.toBeNull();
    key("Enter");
    key("ArrowRight");
    key("ArrowDown", { shiftKey: true });
    key("Enter"); // confirm
    expect(openPicker).toHaveBeenCalledTimes(1);
    near(openPicker.mock.calls[0][0].region, { x: 0.395, y: 0.375, w: 0.25, h: 0.27 });
  });

  it("esc_closes_and_returns_focus", () => {
    key("Escape");
    expect(document.querySelector(".lightbox")).toBeNull();
    expect(document.activeElement).toBe(opener);
    lb.close(); // idempotent
  });

  it("close_button_closes", () => {
    $<HTMLButtonElement>(".lb-close").click();
    expect(document.querySelector(".lightbox")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("tab_wraps_inside_the_lightbox", () => {
    $(".lb-close").focus();
    key("Tab");
    expect(document.activeElement).toBe($(".lb-stage"));
    key("Tab", { shiftKey: true });
    expect(document.activeElement).toBe($(".lb-close"));
  });

  it("v_toggles_the_value_class", () => {
    key("v");
    expect(document.body.classList.contains("value")).toBe(true);
    key("v");
    expect(document.body.classList.contains("value")).toBe(false);
  });

  it("picker_keys_stay_in_the_picker", () => {
    const side = $(".lb-side");
    side.innerHTML = `<section class="picker"><input class="pk-search"></section>`;
    const input = side.querySelector("input")!;
    input.focus();
    key("v", {}, input);
    expect(document.body.classList.contains("value")).toBe(false);
    // the picker cancels its own Esc (it closes itself), so the lightbox stays
    input.addEventListener("keydown", (e) => e.preventDefault());
    key("Escape", {}, input);
    expect(document.querySelector(".lightbox")).not.toBeNull();
  });

  it("focus_returns_into_lightbox_when_picker_leaves", async () => {
    const side = $(".lb-side");
    side.innerHTML = `<section class="picker"><input></section>`;
    side.querySelector("input")!.focus();
    side.innerHTML = ""; // the picker closed (Esc or tagged)
    await tick();
    expect(document.activeElement).toBe($(".lb-stage"));
  });

  it("outlines_existing_regions_through_the_cssom", () => {
    const boxes = document.querySelectorAll<HTMLElement>(".lb-box");
    expect(boxes).toHaveLength(1); // the whole-image tag draws no box
    const b = boxes[0];
    expect([b.style.left, b.style.top, b.style.width, b.style.height]).toEqual(["10%", "20%", "30%", "40%"]);
    expect(b.style.getPropertyValue("--c")).toBe("var(--seq)");
    expect(document.querySelectorAll(".lightbox [style]:not(.lb-box):not(.lb-plate):not(.lb-plate img)")).toHaveLength(0);
  });

  it("full_image_from_lightboxSource_with_thumb_fallback", async () => {
    const src = () => $<HTMLImageElement>(".lb-plate img").getAttribute("src");
    const note = () => $(".lb-note").hidden === false;
    const reopen = () => {
      lb.close();
      lb = openLightbox(api, store, "r", { openPicker });
    };
    // The original is preloaded off-screen; the plate swaps only once it has decoded.
    const preloads = vi.spyOn(HTMLImageElement.prototype, "src", "set");
    const preload = () => preloads.mock.contexts[preloads.mock.contexts.length - 1] as HTMLImageElement;
    reopen();
    expect(src()).toBe(api.assetUrl(R.thumb1024)); // the thumbnail at once
    await tick();
    expect(api.lightboxSource).toHaveBeenLastCalledWith("r");
    expect(preloads).toHaveBeenLastCalledWith(api.assetUrl("C:\\lib\\images\\r.jpg"));
    expect(src()).toBe(api.assetUrl(R.thumb1024)); // not swapped before it loads
    preload().dispatchEvent(new Event("load"));
    expect(src()).toBe(api.assetUrl("C:\\lib\\images\\r.jpg")); // then the original
    expect(note()).toBe(false); // full size: no preview note
    reopen();
    await tick();
    preload().dispatchEvent(new Event("error")); // e.g. an original gone from disk (carry-in b)
    expect(src()).toBe(api.assetUrl(R.thumb1024));
    expect(note()).toBe(true); // never a blank pane, and it says why
    reopen();
    await tick();
    const pending = preload();
    lb.close();
    pending.dispatchEvent(new Event("load")); // a load after close changes nothing
    lb = openLightbox(api, store, "r", { openPicker });
    await tick(); // its own lightboxSource call is made before the next mock is set
    preloads.mockRestore();
    vi.mocked(api.lightboxSource).mockRejectedValueOnce("Unknown reference"); // an unknown or hidden reference
    reopen();
    await tick();
    expect(src()).toBe(api.assetUrl(R.thumb1024));
    expect(note()).toBe(true);
    let late!: (s: LightboxSource) => void;
    vi.mocked(api.lightboxSource).mockImplementationOnce(() => new Promise((r) => (late = r)));
    reopen();
    await tick();
    lb.close();
    late({ path: "C:\\late.jpg", full: true, width: 1, height: 1, originalWidth: 1, originalHeight: 1, alpha: false }); // an answer after close changes nothing and throws nothing
    await tick();
    expect(document.querySelector(".lightbox")).toBeNull();
  });

  it("store_change_rerenders_and_removal_closes", () => {
    const R2 = { ...R, tags: [...R.tags, tag("t3", "sequence", { x: 0.5, y: 0.5, w: 0.2, h: 0.2 })] };
    store.apply({ ...none, references: [R2] });
    expect(document.querySelectorAll(".lb-box")).toHaveLength(2);
    // a link-only change re-renders too (Plan 4 Task 3 carry-in)
    const before = document.querySelector(".lb-box");
    store.apply({ ...none, links: [] });
    expect(document.querySelector(".lb-box")).not.toBe(before);
    store.apply({ ...none, removed: ["r"] });
    expect(document.querySelector(".lightbox")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  // ---------- Plan 4 Task 6: zoom, pan, overlays, preview ----------

  it("a_missing_or_invalid_source_reply_is_a_refusal", async () => {
    const src = () => $<HTMLImageElement>(".lb-plate img").getAttribute("src");
    for (const bad of [undefined, null, {}, { path: "", full: true }]) {
      vi.mocked(api.lightboxSource).mockResolvedValueOnce(bad as never);
      lb.close();
      lb = openLightbox(api, store, "r", { openPicker });
      await tick();
      expect(src()).toBe(api.assetUrl(R.thumb1024)); // the thumbnail stays
      expect($(".lb-note").hidden).toBe(false); // and says why
    }
  });

  it("preview_note_for_a_preview_source", async () => {
    vi.mocked(api.lightboxSource).mockResolvedValueOnce({ path: "C:\\cache\\r.png", full: false, width: 300, height: 400, originalWidth: 300, originalHeight: 400, alpha: false });
    lb.close();
    lb = openLightbox(api, store, "r", { openPicker });
    expect($(".lb-note").hidden).toBe(true);
    await tick();
    expect($(".lb-note").hidden).toBe(false);
    expect($(".lb-note").textContent).toBe("Showing a preview — this format can't be shown at full size here.");
  });

  it("o_toggles_the_overlays", () => {
    key("o");
    expect($(".lb-boxes").hidden).toBe(true);
    key("o");
    expect($(".lb-boxes").hidden).toBe(false);
  });

  it("toolbar_shows_zoom_and_source_size_and_1_is_100_percent", () => {
    key("0"); // refit to the stubbed stage
    expect($(".lb-zoom").textContent).toBe("150%");
    expect($(".lb-size").textContent).toBe("300 × 400"); // the original's size
    key("1");
    expect($(".lb-plate").style.width).toBe("300px");
    expect($(".lb-zoom").textContent).toBe("100%");
    key("0");
    expect($(".lb-plate").style.width).toBe("450px");
  });

  it("AZERTY's & and à set 100% and fit (final review M2)", () => {
    key("0");
    key("&", { code: "Digit1" });
    expect($(".lb-zoom").textContent).toBe("100%");
    key("à", { code: "Digit0" });
    expect($(".lb-zoom").textContent).toBe("150%");
  });

  it("the hover label goes when the pointer leaves the stage (M8)", () => {
    pointer("pointermove", at(0.2, 0.3)); // over R's region (0.1..0.4, 0.2..0.6)
    expect(document.querySelector(".lb-box.is-hot")).not.toBeNull();
    $(".lb-stage").dispatchEvent(new MouseEvent("pointerleave"));
    expect(document.querySelector(".lb-box.is-hot")).toBeNull();
  });

  it("arrow_pans_when_zoomed_in_and_drafts_at_fit", () => {
    $(".lb-stage").focus();
    key("+"); // 150% to 187.5% at the centre: the plate is 750 tall in a 600 stage
    expect(plate().top).toBe(-75);
    key("ArrowUp"); // no draft: pans down by 10% of the stage
    expect(plate().top).toBe(-15);
    expect($(".lb-draft").hidden).toBe(true);
    key("0");
    key("ArrowUp"); // at fit: the centred draft, as in Plan 2
    expect($(".lb-draft").hidden).toBe(false);
  });

  it("wheel_zooms_at_the_cursor", () => {
    key("0");
    // Off-centre, at stage (300, 150): the image point under it, (300-175)/450 and 150/600, stays put.
    const p = { x: 300, y: 150 };
    $(".lb-stage").dispatchEvent(new WheelEvent("wheel", { deltaY: -1000, clientX: OX + p.x, clientY: OY + p.y, cancelable: true, bubbles: true }));
    const b = plate();
    expect(b.width).toBeGreaterThan(450);
    expect((p.x - b.left) / b.width).toBeCloseTo(125 / 450, 2); // the plate sits on a whole screen pixel
    expect((p.y - b.top) / b.height).toBeCloseTo(0.25, 2);
  });

  it("drag_after_zoom_saves_the_literal_region", () => {
    $(".lb-stage").focus();
    key("+"); // scale 1.875 at the centre: the plate is 562.5×750 at stage (118.75, -75)
    // The image rectangle x 0.2..0.6, y 0.3..0.5, in client px (stage + offset).
    pointer("pointerdown", { clientX: OX + 118.75 + 0.2 * 562.5, clientY: OY - 75 + 0.3 * 750 });
    pointer("pointerup", { clientX: OX + 118.75 + 0.6 * 562.5, clientY: OY - 75 + 0.5 * 750 });
    expect(openPicker).toHaveBeenCalledTimes(1);
    const r = openPicker.mock.calls[0][0].region!;
    for (const [k, want] of [["x", 0.2], ["y", 0.3], ["w", 0.4], ["h", 0.2]] as const) expect(Math.abs(r[k] - want)).toBeLessThan(1e-9);
  });

  it("a_focused_region_box_is_revealed_and_keeps_the_stage_keys", () => {
    $(".lb-stage").focus();
    for (let i = 0; i < 5; i++) key("+"); // about 458%
    for (let i = 0; i < 12; i++) key("ArrowRight"); // pan to the right edge ...
    for (let i = 0; i < 12; i++) key("ArrowDown"); // ... and the bottom: the region (top left) is off-screen
    const centre = () => ({ x: plate().left + 0.25 * plate().width, y: plate().top + 0.4 * plate().height }); // R's region centre
    expect(centre().x).toBeLessThan(0);
    const box = $(".lb-box");
    box.focus(); // Tab lands on it
    const c = centre();
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.x).toBeLessThanOrEqual(800);
    expect(c.y).toBeGreaterThanOrEqual(0);
    expect(c.y).toBeLessThanOrEqual(600);
    const x = plate().left;
    key("ArrowRight", {}, box); // the stage's pan keys still work from the box
    expect(plate().left).toBeLessThan(x);
  });

  // ---------- artist update: true pixels, honest notes, tall pictures, backdrop, region actions ----------
  const open = async (r: Reference, source: Partial<LightboxSource> = {}, deps: { open?(id: string): void } = {}) => {
    lb.close();
    store = createStore({ root: "C:\\lib", references: [r], links: [], boards: [], warning: null, taxonomyReadOnly: false }, taxonomy);
    vi.mocked(api.lightboxSource).mockResolvedValueOnce({ path: "C:\\x.png", full: true, width: r.width, height: r.height, originalWidth: r.width, originalHeight: r.height, alpha: false, ...source });
    lb = openLightbox(api, store, r.id, { openPicker, ...deps });
    stubStage();
    await tick();
  };

  it("p9: 100% is one picture pixel per screen pixel, on a whole pixel, and follows the display scaling", async () => {
    const real = window.devicePixelRatio;
    const watched: { q: string; fn: () => void }[] = [];
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, addEventListener: (_: string, fn: () => void) => watched.push({ q, fn }) }));
    const set = (v: number) => Object.defineProperty(window, "devicePixelRatio", { value: v, configurable: true });
    try {
      set(1.5);
      await open({ ...R, width: 1500, height: 2000 });
      key("1");
      expect($(".lb-zoom").textContent).toBe("100%");
      expect(plate().width).toBeCloseTo(1000, 6); // 1500 picture pixels on 1500 screen pixels
      const img = $(".lb-plate img").style;
      expect(img.width).toBe("1500px"); // laid out at its own size, scaled by the transform
      expect(+img.transform.match(/[\d.]+/)![0]).toBeCloseTo(1 / 1.5, 6);
      const whole = (v: number) => expect(Math.abs(v * 1.5 - Math.round(v * 1.5))).toBeLessThan(1e-2); // the CSSOM rounds to six places
      whole(plate().left + OX);
      whole(plate().top + OY);
      set(2); // dragged to another screen
      const last = watched[watched.length - 1];
      expect(last.q).toBe("(resolution: 1.5dppx)");
      last.fn();
      expect($(".lb-zoom").textContent).toBe("100%");
      expect(plate().width).toBeCloseTo(750, 6);
      expect(watched[watched.length - 1].q).toBe("(resolution: 2dppx)"); // and it keeps watching
    } finally {
      set(real);
      vi.unstubAllGlobals();
    }
  });

  it("p7 p14: percentages are of the original, and the note says what is on show", async () => {
    const note = () => ($(".lb-note").hidden ? null : $(".lb-note").textContent);
    const big = { originalWidth: 10000, originalHeight: 5000 };
    await open({ ...R, width: 4100, height: 2050 }, { full: false, width: 4100, height: 2050, ...big, note: "reduced" });
    expect(note()).toBe("Reduced copy, 41% of full size");
    expect($(".lb-size").textContent).toBe("10000 × 5000");
    expect($(".lb-zoom").textContent).toBe("8%"); // 800 of 10000
    key("1");
    expect(plate().width).toBe(10000);
    await open(R, { full: false, note: "rawPreview" });
    expect(note()).toBe("Camera preview, not the full RAW");
    await open(R, { full: false, note: "converted" }); // every pixel is there
    expect(note()).toBeNull();
  });

  it("d8: a tall picture opens at its full width, scrolls with the wheel, and f and 0 show it whole", async () => {
    await open({ ...R, width: 1000, height: 5000 });
    expect(plate()).toEqual({ left: 0, top: 0, width: 800, height: 4000 });
    expect($(".lb-fit").textContent).toBe("Fit whole");
    const wheel = (init: WheelEventInit) => $(".lb-stage").dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }));
    wheel({ deltaY: 100 });
    expect(plate()).toMatchObject({ top: -100, width: 800 });
    key("PageDown", {}, $(".lb-stage"));
    expect(plate().top).toBe(-640);
    key("ArrowDown", {}, $(".lb-stage")); // pans, never draws, though it is at a fit
    expect($(".lb-draft").hidden).toBe(true);
    expect(plate().top).toBe(-700);
    wheel({ deltaY: -100, ctrlKey: true });
    expect(plate().width).toBeGreaterThan(800);
    key("f");
    expect(plate().width).toBe(800);
    key("f");
    expect(plate().height).toBe(600);
    $(".lb-fit").click();
    expect(plate().width).toBe(800);
    key("0");
    expect(plate().height).toBe(600);
  });

  it("previous and next show only with a caller's list; one handle, one onClose, at the very end", async () => {
    expect(document.querySelector(".lb-prev, .lb-next")).toBeNull();
    lb.close();
    const refs = ["r", "s", "u"].map((id) => ref(id, []));
    store = createStore({ root: "C:\\lib", references: refs, links: [], boards: [], warning: null, taxonomyReadOnly: false }, taxonomy);
    const onClose = vi.fn();
    lb = openLightboxWithPicker(api, store, "s", { onClose, list: ["r", "gone", "s", "u"] }); // one has left the library
    stubStage();
    const name = () => $(".lightbox").getAttribute("aria-label");
    const [prev, next] = [() => $<HTMLButtonElement>(".lb-prev"), () => $<HTMLButtonElement>(".lb-next")];
    next().focus();
    next().click();
    expect(name()).toBe("Lightbox: Plate u");
    expect(next().disabled).toBe(true);
    expect(document.querySelectorAll(".lightbox")).toHaveLength(1);
    stubStage();
    key("PageUp", {}, $(".lb-stage")); // the whole picture shows, so there is nothing to pan
    stubStage();
    key("PageUp", {}, $(".lb-stage"));
    expect(name()).toBe("Lightbox: Plate r"); // past the one that is gone
    expect(prev().disabled).toBe(true);
    stubStage();
    key("+", {}, $(".lb-stage"));
    key("PageDown", {}, $(".lb-stage")); // zoomed in: it pans
    expect(name()).toBe("Lightbox: Plate r");
    expect(onClose).not.toHaveBeenCalled();
    lb.close(); // the first handle still closes it
    expect(document.querySelector(".lightbox")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it("s11: with a list, Left and Right step through it, unless a region or a zoomed picture takes them", async () => {
    lb.close();
    const tags = [{ id: "t", operationId: "group", region: { x: 0, y: 0, w: 0.5, h: 0.5 }, suggested: false }];
    const refs = [ref("r", []), ref("s", tags), ref("u", [])];
    store = createStore({ root: "C:\\lib", references: refs, links: [], boards: [], warning: null, taxonomyReadOnly: false }, taxonomy);
    lb = openLightboxWithPicker(api, store, "s", { list: ["r", "s", "u"] });
    stubStage();
    const name = () => $(".lightbox").getAttribute("aria-label");
    const press = (k: string) => key(k, {}, $(".lb-stage"));
    press("Enter"); // a region is being drawn
    press("ArrowRight");
    expect([name(), $(".lb-draft").style.left]).toEqual(["Lightbox: Plate s", expect.stringMatching(/^3[0-9]/)]);
    press("Escape");
    key("Enter", {}, $(".lb-box")); // a region is selected
    press("ArrowRight");
    expect(name()).toBe("Lightbox: Plate s");
    press("Escape");
    press("Escape");
    for (let i = 0; i < 4; i++) press("+"); // wider than the stage: they pan
    press("ArrowRight");
    expect(name()).toBe("Lightbox: Plate s");
    press("0");
    press("ArrowRight");
    expect(name()).toBe("Lightbox: Plate u");
    stubStage();
    press("ArrowRight"); // the last one: nothing, and no region begins
    expect([name(), $(".lb-draft").hidden]).toEqual(["Lightbox: Plate u", true]);
    press("ArrowLeft");
    expect(name()).toBe("Lightbox: Plate s");
    stubStage();
    api.demoExamples = vi.fn(async () => []);
    press("Enter");
    press("Enter"); // drawn, and waiting for its tag
    press("ArrowRight");
    expect([name(), $(".lightbox").textContent]).toEqual(["Lightbox: Plate s", expect.stringContaining("Tag the region you drew first")]);
    press("Escape"); // lets go of the region only, and of its picker
    expect([name(), $(".lb-pending").hidden, document.querySelector(".picker")]).toEqual(["Lightbox: Plate s", true, null]);
    press("Enter");
    press("Enter");
    key("Enter", {}, $(".lb-box"));
    $<HTMLButtonElement>('.lb-acts [data-act="change"]').click(); // another region's picker takes its place
    expect([$(".lb-pending").hidden, !!document.querySelector(".picker")]).toEqual([true, true]);
    expect($(".lb-keys").textContent).toContain("← and → show the previous and next picture");
  });

  it("Next never drops a region that is being drawn or moved", () => {
    lb.close();
    store = createStore({ root: "C:\\lib", references: [R, ref("s", [])], links: [], boards: [], warning: null, taxonomyReadOnly: false }, taxonomy);
    lb = openLightboxWithPicker(api, store, "r", { list: ["r", "s"] });
    stubStage();
    const name = () => $(".lightbox").getAttribute("aria-label");
    const next = () => ($(".lb-next").focus(), $(".lb-next").click());
    key("Enter", {}, $(".lb-stage"));
    next();
    expect([name(), $(".lb-draft").hidden, $(".lb-said").textContent]).toEqual(["Lightbox: Plate r", false, "Tag the region you drew first, or press Escape to let it go."]);
    expect(document.activeElement).toBe($(".lb-stage")); // where Enter and Escape do what it says
    key("Escape");
    click(0.2, 0.3);
    key("ArrowRight", {}, $(".lb-stage"));
    next();
    expect([name(), $(".lb-said").textContent]).toEqual(["Lightbox: Plate r", "Enter saves the region here. Escape leaves it where it was."]);
    expect(document.activeElement).toBe($(".lb-stage"));
    key("Escape");
    $(".lb-next").click();
    expect(name()).toBe("Lightbox: Plate s");
  });

  it("zooming in never makes a small picture smaller", async () => {
    await open({ ...R, width: 16, height: 16 }, { width: 16, height: 16, originalWidth: 16, originalHeight: 16 });
    const whole = plate().width; // 600 px: more than 800%
    key("+", {}, $(".lb-stage"));
    expect(plate().width).toBeGreaterThanOrEqual(whole);
  });

  it("clicks go through the tags that share one region", () => {
    const box = R.tags[0].region!;
    store.apply({ ...none, references: [{ ...R, tags: [...R.tags, tag("t3", "sequence", { ...box })] }] });
    const on = () => $('.lb-box[aria-pressed="true"]').dataset.tag;
    let now = 0;
    const clock = vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => now);
    const after = (ms: number) => ((now += ms), click(0.2, 0.3), on());
    expect([1000, 1000, 1000].map(after)).toEqual(["t1", "t3", "t1"]);
    expect([1000, 200].map(after)).toEqual(["t3", "t3"]); // a double click is one
    clock.mockRestore();
  });

  it("Change… changes the tag the bar names, also after another click on the region", async () => {
    const box = R.tags[0].region!;
    api.updateTag = vi.fn(async () => ({ ...none }));
    store.apply({ ...none, references: [{ ...R, tags: [...R.tags, tag("t3", "sequence", { ...box })] }] });
    const [first, second] = [...document.querySelectorAll<HTMLElement>(".lb-box")];
    key("Enter", {}, first);
    $('.lb-acts [data-act="change"]').click();
    key("Enter", {}, second);
    openPicker.mock.calls[0][0].onApply!([{ operationId: "group" }]);
    await tick();
    expect(vi.mocked(api.updateTag).mock.calls.map((c) => c[1])).toEqual(["t3"]);
  });

  it("p and f work with Caps Lock and on other layouts", () => {
    key("F", { code: "KeyF" });
    expect($(".lb-fit").textContent).toBe("Fit whole");
    key("а", { code: "KeyF" }); // Cyrillic
    expect($(".lb-fit").textContent).toBe("Fit width");
  });

  it("the zoom readout is a button between 100% and the whole picture", () => {
    key("0");
    $(".lb-zoom").click();
    expect($(".lb-zoom").textContent).toBe("100%");
    $(".lb-zoom").click();
    expect($(".lb-zoom").textContent).toBe("150%");
  });

  it("a transparent picture gets a backdrop switch, the grey card first", async () => {
    await tick();
    expect($(".lb-back").hidden).toBe(true);
    await open(R, { alpha: true });
    expect($(".lb-back").hidden).toBe(false);
    const names = [...document.querySelectorAll(".lb-back button")].map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]);
    expect(names).toEqual([["Gray", "true"], ["White", "false"], ["Black", "false"], ["Checkerboard", "false"]]);
    $('.lb-back [data-back="black"]').click();
    expect($(".lb-plate").dataset.back).toBe("black");
    expect($('.lb-back [data-back="black"]').getAttribute("aria-pressed")).toBe("true");
    expect($('.lb-back [data-back="gray"]').getAttribute("aria-pressed")).toBe("false");
  });

  const click = (fx: number, fy: number) => {
    pointer("pointerdown", at(fx, fy));
    pointer("pointerup", at(fx, fy));
  };

  it("t4: a click on a region selects it; Delete deletes it; a click beside it lets go", async () => {
    api.removeTag = vi.fn(async () => ({ ...none, references: [{ ...R, tags: [R.tags[1]] }] }));
    click(0.2, 0.3);
    expect(openPicker).not.toHaveBeenCalled();
    expect($(".lb-acts").hidden).toBe(false);
    expect($(".lb-acts").getAttribute("aria-label")).toBe("Region: Lead the eye");
    expect($(".lb-box").getAttribute("aria-pressed")).toBe("true");
    click(0.9, 0.9);
    expect($(".lb-acts").hidden).toBe(true);
    key("Delete", {}, $(".lb-stage")); // nothing selected
    expect(api.removeTag).not.toHaveBeenCalled();
    click(0.2, 0.3);
    key("Escape", {}, $(".lb-stage")); // lets go first, the lightbox stays
    expect($(".lb-acts").hidden).toBe(true);
    expect(document.querySelector(".lightbox")).not.toBeNull();
    click(0.2, 0.3);
    key("Delete", {}, $(".lb-stage"));
    await tick();
    expect(api.removeTag).toHaveBeenCalledWith("r", "t1");
    expect(document.querySelector(".lb-box")).toBeNull();
    expect($(".lb-acts").hidden).toBe(true);
    expect($(".lb-said").textContent).toBe("Region deleted. Undo brings it back.");
  });

  it("O3-1: a drag moves the selected region with every tag on it, a drag at its edge resizes it, and the arrows do both", async () => {
    const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    const tags = [tag("t1", "sequence", box), tag("t2", "sequence"), tag("t3", "sequence", { ...box }), tag("t4", "sequence", { x: 0.7, y: 0.7, w: 0.2, h: 0.2 })];
    store.apply({ ...none, references: [{ ...R, tags }] });
    api.moveRegion = vi.fn(async (_id: string, ids: string[], region: Region) => {
      const now = store.refs.get("r")!;
      return { ...none, references: [{ ...now, tags: now.tags.map((t) => (ids.includes(t.id) ? { ...t, region } : t)) }] };
    });
    const drag = async (a: [number, number], b: [number, number]) => {
      pointer("pointerdown", at(...a));
      pointer("pointermove", at(...b));
      pointer("pointerup", at(...b));
      await tick();
    };
    const sent = () => vi.mocked(api.moveRegion).mock.lastCall!;
    click(0.2, 0.3);
    await drag([0.2, 0.3], [0.3, 0.4]);
    expect(sent().slice(0, 2)).toEqual(["r", ["t1", "t3"]]);
    near(sent()[2], { x: 0.2, y: 0.3, w: 0.3, h: 0.4 });
    expect($(".lb-said").textContent).toBe("Region changed. Undo puts it back.");
    await drag([0.5, 0.5], [0.6, 0.5]); // its right edge
    near(sent()[2], { x: 0.2, y: 0.3, w: 0.4, h: 0.4 });
    const stage = $(".lb-stage");
    key("ArrowRight", {}, stage);
    key("ArrowDown", { shiftKey: true }, stage);
    expect(api.moveRegion).toHaveBeenCalledTimes(2); // not before Enter
    key("Enter", {}, stage);
    await tick();
    near(sent()[2], { x: 0.22, y: 0.3, w: 0.4, h: 0.42 });
    key("ArrowLeft", {}, stage);
    key("Escape", {}, stage); // it stays where it was
    expect($(".lb-draft").hidden).toBe(true);
    expect(api.moveRegion).toHaveBeenCalledTimes(3);
    expect(openPicker).not.toHaveBeenCalled(); // never taken for a new region
  });

  it("says when the full size takes a while, and when the file is gone or damaged (P4-1, S8-5)", async () => {
    vi.useFakeTimers();
    vi.mocked(api.lightboxSource).mockReturnValueOnce(new Promise(() => {}));
    lb.close();
    lb = openLightbox(api, store, "r", { openPicker });
    vi.advanceTimersByTime(390);
    expect($(".lb-note").hidden).toBe(true); // most are there sooner: no flash of a note
    vi.advanceTimersByTime(20);
    expect($(".lb-note").textContent).toBe("Preparing the full size…");
    vi.useRealTimers();
    vi.mocked(api.lightboxSource).mockRejectedValueOnce("unreadable");
    lb.close();
    lb = openLightbox(api, store, "r", { openPicker });
    await tick();
    expect($(".lb-note").textContent).toBe("The image file is missing or damaged. This is its preview. Add the original again to repair it.");
  });

  it("the bar has the Value view as a button, in step with v (P5-2)", () => {
    const b = $("[data-value-btn]");
    b.click();
    expect([document.body.classList.contains("value"), b.getAttribute("aria-pressed")]).toEqual([true, "true"]);
    key("v", {}, $(".lb-stage"));
    expect(b.getAttribute("aria-pressed")).toBe("false");
  });

  it("an animation rests on its first frame while a region of it is drawn or selected (P6-1)", async () => {
    await open({ ...R, animated: true }, { path: "C:\\walk.gif" });
    await tick();
    click(0.2, 0.3);
    expect($<HTMLImageElement>(".lb-plate img").getAttribute("src")).toBe(api.assetUrl(R.thumb1024));
    expect($(".lb-said").textContent).toBe("The animation is paused: a region is cut from its first frame.");
  });

  it("t4: from the keyboard, Tab to a region and Enter gives its actions; Esc goes back to it", () => {
    const box = $(".lb-box");
    expect(box.getAttribute("role")).toBe("button");
    box.focus();
    key("Enter", {}, box);
    expect(document.activeElement).toBe($('.lb-acts [data-act="change"]'));
    expect($(".lb-draft").hidden).toBe(true);
    key("Escape");
    expect(document.activeElement).toBe(box);
    expect($(".lb-acts").hidden).toBe(true);
  });

  it("t4: Change replaces that tag and keeps its region; more choices are added beside it", async () => {
    const region = R.tags[0].region!;
    api.updateTag = vi.fn(async () => ({ ...none }));
    api.addTags = vi.fn(async () => ({ ...none }));
    click(0.2, 0.3);
    $('.lb-acts [data-act="change"]').click();
    const opts = openPicker.mock.calls[0][0];
    expect(opts).toMatchObject({ refId: "r", region, title: "Change this region", preset: [{ operationId: "sequence" }] });
    const [one, two] = [{ operationId: "group", region }, { operationId: "infer", region }];
    opts.onApply!([one, two]);
    await tick();
    expect(api.updateTag).toHaveBeenCalledWith("r", "t1", one);
    expect(api.addTags).toHaveBeenCalledWith("r", [two]);
    // Moved while the picker was open: it stays where it is now.
    const moved = { ...region, x: 0.5 };
    store.apply({ ...none, references: [{ ...R, tags: [{ ...R.tags[0], region: moved }, R.tags[1]] }] });
    opts.onApply!([one, two]);
    await tick();
    expect(api.updateTag).toHaveBeenLastCalledWith("r", "t1", { ...one, region: moved });
    expect(api.addTags).toHaveBeenLastCalledWith("r", [{ ...two, region: moved }]);
    vi.mocked(api.updateTag).mockRejectedValueOnce("disk full");
    opts.onApply!([one]);
    await tick();
    expect($(".lb-said").textContent).toBe("Couldn't change it: disk full");
  });

  it("t11: Use on its own saves the region as a picture and offers to open it", async () => {
    const opened = vi.fn();
    api.cropReference = vi.fn(async () => ({ ...none, references: [ref("n", [])], created: "n" }));
    await open(R, {}, { open: opened });
    click(0.2, 0.3);
    $('.lb-acts [data-act="own"]').click();
    await tick();
    expect(api.cropReference).toHaveBeenCalledWith("r", R.tags[0].region, "Plate r, detail");
    expect($(".lb-said").textContent).toBe("Saved “Plate r, detail” as its own picture.");
    store.apply({ ...none, removed: ["n"] }); // undone: there is nothing to open
    expect($(".lb-go").hidden).toBe(true);
    $('.lb-acts [data-act="own"]').click();
    await tick();
    expect($(".lb-go").hidden).toBe(false);
    $(".lb-go").click();
    expect(opened).toHaveBeenCalledWith("n");
  });

  it("t4: a chip in the docked picker lights its region, and the region lights the chip", () => {
    $(".lb-side").innerHTML = `<section class="picker"><span class="pk-chip" data-tag="t1" tabindex="0"></span><span class="pk-chip" data-tag="t2"></span></section>`;
    const chip = $(".pk-chip");
    chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect($(".lb-box").classList.contains("is-hot")).toBe(true);
    chip.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    expect($(".lb-box").classList.contains("is-hot")).toBe(false);
    pointer("pointermove", at(0.2, 0.3));
    expect([...document.querySelectorAll(".pk-chip")].map((c) => c.classList.contains("is-hot"))).toEqual([true, false]);
  });

  it("s4: an animated picture plays its original; p and the button pause it on the still; Space still pans", async () => {
    const src = () => $<HTMLImageElement>(".lb-plate img").getAttribute("src");
    await open({ ...R, animated: true }, { path: "C:\\walk.gif" });
    await tick();
    expect(src()).toBe(api.assetUrl("C:\\walk.gif"));
    expect($(".anim").hidden).toBe(false);
    expect($(".anim-btn").textContent).toBe("Pause animation");
    key(" ", {}, $(".lb-stage"));
    expect($(".lightbox").classList.contains("is-pan")).toBe(true);
    expect(src()).toBe(api.assetUrl("C:\\walk.gif"));
    key("p", {}, $(".lb-stage"));
    expect(src()).toBe(api.assetUrl(R.thumb1024));
    expect($(".anim-btn").textContent).toBe("Play animation");
    $(".anim-btn").click();
    await tick();
    expect(src()).toBe(api.assetUrl("C:\\walk.gif"));
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {} }));
    await open({ ...R, animated: true }, { path: "C:\\walk.gif" });
    await tick();
    vi.unstubAllGlobals();
    expect(src()).toBe(api.assetUrl(R.thumb1024)); // asked for less motion: paused until Play
    expect($(".anim-btn").textContent).toBe("Play animation");
  });

  it("space_is_released_by_a_window_blur_or_a_keyup_elsewhere", () => {
    $(".lb-stage").focus();
    key(" ");
    expect($(".lightbox").classList.contains("is-pan")).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect($(".lightbox").classList.contains("is-pan")).toBe(false);
    pointer("pointerdown", at(0.2, 0.2)); // a plain drag draws again
    pointer("pointerup", at(0.5, 0.5));
    expect(openPicker).toHaveBeenCalledTimes(1);
    key(" ");
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true })); // released outside the lightbox
    expect($(".lightbox").classList.contains("is-pan")).toBe(false);
  });

  it("overlay_ink_from_taxonomy", () => {
    const tax: Taxonomy = {
      ...taxonomy,
      operations: [...taxonomy.operations, { id: "pulse", name: "Pulse", plainLabel: "Beat", color: "teal", icon: "", description: "" }],
      techniques: [{ id: "rim-light", name: "Rim light", icon: "", description: "", synonyms: [], examples: [], custom: false }],
    };
    const tagged = { ...tag("p1", "pulse", { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }), techniqueId: "rim-light", branchId: "pulse.x" };
    const R3 = ref("r3", [tagged, tag("g1", "ghost", { x: 0.6, y: 0.6, w: 0.2, h: 0.2 })]);
    lb.close();
    store = createStore({ root: "C:\\lib", references: [R3], links: [], boards: [], warning: null, taxonomyReadOnly: false }, tax);
    lb = openLightbox(api, store, "r3", { openPicker });
    stubStage();
    const [pulse, ghost] = [...document.querySelectorAll<HTMLElement>(".lb-box")];
    expect(pulse.style.getPropertyValue("--c")).toBe("var(--x-teal)");
    expect(ghost.style.getPropertyValue("--c")).toBe("var(--ink-2)"); // unknown: neutral, never amber
    store.apply({ ...none, taxonomy: { ...tax, operations: tax.operations.map((o) => (o.id === "pulse" ? { ...o, plainLabel: "Throb" } : o)) } });
    pointer("pointermove", at(0.2, 0.28)); // hover the pulse region, near its lower edge: a dropped client offset (30 px) would miss it
    const hot = document.querySelector<HTMLElement>(".lb-box.is-hot")!;
    expect(hot.querySelector(".lb-tag")!.textContent).toBe("Throb › Rim light");
    expect(hot.querySelector(".lb-tag .text")!.textContent).toBe("Throb");
    expect(hot.tabIndex).toBe(0); // Tab reaches it too
  });
});
