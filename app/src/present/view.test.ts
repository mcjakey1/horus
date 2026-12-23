// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LightboxSource, Reference } from "../api";
import { boardsApi, change, flush, ref, storeWith } from "../boards/boards.test-util";
import { openPresent } from "./view";

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const title = () => $(".pr-title").textContent;
const img = () => $<HTMLImageElement>(".pr-img").getAttribute("src");
const btn = (k: string) => $<HTMLButtonElement>(`[data-pr="${k}"]`);
const key = (k: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  document.activeElement!.dispatchEvent(e);
  return e;
};
let shown: { close(): void } | null = null;
let onClose: ReturnType<typeof vi.fn<(id: string) => void>>;
beforeEach(() => vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q })));
afterEach(() => {
  shown?.close();
  delete (HTMLElement.prototype as Partial<HTMLElement>).requestFullscreen;
  delete (document as { fullscreenElement?: unknown }).fullscreenElement;
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.body.className = "";
});
function open(refs: Reference[] = ["a", "b", "c"].map((id) => ref(id)), start: string | null = null, over = {}) {
  document.body.innerHTML = `<main><button>behind</button></main>`;
  const store = storeWith(refs, []);
  const api = boardsApi(over);
  onClose = vi.fn<(id: string) => void>();
  shown = openPresent(api, store, refs.map((r) => r.id), start, onClose);
  return { api, store };
}

describe("Present (s11, t10)", () => {
  it("starts at the given picture and moves by every key it names, without wrapping", () => {
    open(undefined, "b");
    expect([title(), $(".pr-at").textContent]).toEqual(["Plate b", "2 of 3"]);
    const after = (k: string) => (key(k), title());
    expect(after(" ")).toBe("Plate c");
    expect(after("ArrowRight")).toBe("Plate c");
    expect(after("PageUp")).toBe("Plate b");
    expect(after("Home")).toBe("Plate a");
    expect(after("ArrowLeft")).toBe("Plate a");
    expect(after("End")).toBe("Plate c");
    expect($("[data-said]").textContent).toBe("Plate c, 3 of 3");
  });

  it("shows the preview at once, then the original; a late original never lands on the next picture", async () => {
    const wait: ((s: LightboxSource) => void)[] = [];
    open(undefined, null, { lightboxSource: vi.fn(() => new Promise<LightboxSource>((r) => wait.push(r))) });
    const src = (id: string) => ({ path: `full/${id}` }) as LightboxSource;
    expect(img()).toBe("asset://T/a.jpg");
    key("ArrowRight");
    wait[0](src("a"));
    await flush();
    expect(img()).toBe("asset://T/b.jpg");
    wait[1](src("b"));
    await flush();
    expect(img()).toBe("asset://full/b");
    $(".pr-img").dispatchEvent(new Event("error")); // the file is gone: the preview again
    expect(img()).toBe("asset://T/b.jpg");
  });

  it("credits line; H hides the text and keeps the keyboard on the picture; B changes the backdrop", () => {
    open([{ ...ref("a"), creator: "Winsor McCay", year: "1914", credit: "Museum" }]);
    expect($(".pr-credit").textContent).toBe("Winsor McCay · 1914 · Museum");
    btn("bare").focus();
    btn("bare").click();
    expect($(".present").classList.contains("is-bare")).toBe(true);
    expect(document.activeElement).toBe($(".pr-stage"));
    key("h");
    expect($(".present").classList.contains("is-bare")).toBe(false);
    expect($(".present").dataset.back).toBe("black");
    key("b");
    expect([$(".present").dataset.back, btn("back").textContent]).toEqual(["grey", "Backdrop: grey"]);
    key("b");
    key("b");
    expect($(".present").dataset.back).toBe("black");
  });

  it("s4: an animated picture can be paused; under reduced motion it starts still", async () => {
    const refs = [{ ...ref("a"), animated: true }, ref("b")];
    open(refs);
    await flush();
    expect(img()).toBe("asset://full/a");
    btn("play").click();
    expect([img(), btn("play").textContent]).toEqual(["asset://T/a.jpg", "Play"]);
    key("ArrowRight");
    expect(btn("play").hidden).toBe(true);
    shown!.close();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    open(refs);
    await flush();
    expect(img()).toBe("asset://T/a.jpg");
    key("p");
    expect(img()).toBe("asset://full/a");
  });

  it("goes full screen, and leaving full screen closes it; a refusal leaves it over the window", async () => {
    let now: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", { get: () => now, configurable: true });
    HTMLElement.prototype.requestFullscreen = vi.fn(async () => Promise.reject(new TypeError("no")));
    open();
    await flush();
    expect($(".present")).not.toBeNull();
    now = $(".present");
    document.dispatchEvent(new Event("fullscreenchange"));
    now = null;
    document.dispatchEvent(new Event("fullscreenchange"));
    expect($(".present")).toBeNull();
    expect(onClose).toHaveBeenCalledWith("a");
  });

  it("holds the window: the rest is inert, Tab stays inside, and no key gets out", () => {
    open();
    const out = vi.fn();
    document.addEventListener("keydown", out);
    expect($<HTMLElement>("main").inert).toBe(true);
    key("z", { ctrlKey: true });
    key("Delete");
    btn("close").focus();
    key("Tab");
    expect(document.activeElement).toBe($(".pr-stage"));
    document.removeEventListener("keydown", out);
    expect(out).not.toHaveBeenCalled();
    key("Escape");
    expect($<HTMLElement>("main").inert).toBeFalsy();
  });

  it("p6: V is the status bar's Value view, on any keyboard layout", () => {
    open();
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = "value";
    document.body.append(box);
    key("v");
    expect(box.checked).toBe(true);
    key("м", { code: "KeyV" });
    expect(box.checked).toBe(false);
  });

  it("another library closes it", () => {
    const { store } = open();
    store.apply(change({ removed: ["a"] }));
    expect(title()).toBe("Plate b");
    store.apply(change({ removed: ["b", "c"] }));
    expect($(".present")).toBeNull();
  });
});
