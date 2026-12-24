// @vitest-environment jsdom
// @ts-expect-error: the app's tsconfig carries no node types; vitest runs in node
import { readFileSync } from "node:fs";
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

  it("a small picture grows to four times its size at most; a tall one opens at its full width and scrolls before it goes on (P2-6)", () => {
    open([{ ...ref("icon"), width: 32, height: 48 }, { ...ref("scroll"), width: 400, height: 4000 }, ref("b")]);
    const style = $<HTMLImageElement>(".pr-img").style;
    expect([style.getPropertyValue("--w"), style.getPropertyValue("--h")]).toEqual(["32", "48"]);
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toMatch(/\.pr-img[^}]*max-width:\s*calc\(4px \* var\(--w\)\)/);
    const stage = $(".pr-stage");
    expect(stage.classList.contains("is-tall")).toBe(false);
    key("ArrowRight");
    expect(stage.classList.contains("is-tall")).toBe(true);
    Object.defineProperties(stage, { scrollHeight: { value: 3000, configurable: true }, clientHeight: { value: 1000, configurable: true } });
    key("PageDown");
    expect([title(), stage.scrollTop]).toEqual(["Plate scroll", 900]);
    stage.scrollTop = 2000; // its end
    key("PageDown");
    expect(title()).toBe("Plate b");
  });

  it("a picture with see-through parts keeps a card behind it; the resting pointer goes (P2-4, P2-7)", async () => {
    open(undefined, null, { lightboxSource: vi.fn(async (id: string) => ({ path: `full/${id}`, alpha: id === "a" })) });
    await flush();
    expect($(".pr-img").classList.contains("is-clear")).toBe(true);
    key("ArrowRight");
    await flush();
    expect($(".pr-img").classList.contains("is-clear")).toBe(false);
    vi.useFakeTimers();
    const move = (x: number) => $(".present").dispatchEvent(new MouseEvent("pointermove", { screenX: x, screenY: 5, bubbles: true }));
    const rests = () => $(".present").classList.contains("is-still");
    move(10);
    vi.advanceTimersByTime(3100);
    expect(rests()).toBe(true);
    move(10); // the next picture came in under it: no move
    expect(rests()).toBe(true);
    move(11);
    expect(rests()).toBe(false);
    vi.useRealTimers();
  });

  it("a click on a button leaves the keys with the picture; the menu bar goes while it is full screen (P2-2, P2-3)", () => {
    let now: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", { get: () => now, configurable: true });
    const { api } = open();
    btn("back").focus();
    btn("back").dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    expect(document.activeElement).toBe($(".pr-stage"));
    now = $(".present");
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(vi.mocked(api.showMenu).mock.calls).toEqual([[false]]);
    now = null;
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(vi.mocked(api.showMenu).mock.calls).toEqual([[false], [true]]);
  });

  it("a picture that leaves the library leaves it too; with none left, or in another library, it closes", () => {
    const { store } = open();
    store.apply(change({ removed: ["a"] }));
    expect(title()).toBe("Plate b");
    store.apply(change({ removed: ["b", "c"] }));
    expect($(".present")).toBeNull();
    const other = open().store;
    other.reset({ root: "C:\\other", references: [ref("a")], links: [], boards: [], warning: null, taxonomyReadOnly: false }, other.tax);
    expect($(".present")).toBeNull();
  });

  it("the keys stay with it after a click on its words, and when the button that has them goes", () => {
    open([{ ...ref("a"), animated: true }, ref("b"), ref("c")]);
    expect($(".present").tabIndex).toBe(-1); // what a click on the words gives the keyboard to
    $(".present").focus();
    key("ArrowRight");
    expect(title()).toBe("Plate b");
    key("ArrowLeft");
    btn("play").focus();
    key("ArrowRight"); // not animated: Pause goes
    expect(document.activeElement).toBe($(".pr-stage"));
  });

  it("the last picture stays as it is on Next; the F5 that opened it does not close it while held", async () => {
    const { api } = open(undefined, "c");
    await flush();
    const asked = vi.mocked(api.lightboxSource).mock.calls.length;
    key(" ");
    key("End");
    expect([title(), img(), vi.mocked(api.lightboxSource).mock.calls.length]).toEqual(["Plate c", "asset://full/c", asked]);
    key("F5", { repeat: true });
    expect($(".present")).not.toBeNull();
    key("F5");
    expect($(".present")).toBeNull();
  });
});
