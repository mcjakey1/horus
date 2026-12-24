// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import html from "../../index.html?raw";
import type { Api, ExportReport } from "../api";
import type { Store } from "../store";
import { boardsApi, change, flush, ref, storeWith } from "./boards.test-util";
import { mountScopeStatus } from "./status";
import { mountBoards, moveItem } from "./view";

describe("moveItem", () => {
  it("moves one id, and leaves out-of-range moves unchanged", () => {
    expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    const ids = ["a", "b", "c"];
    expect(moveItem(ids, 0, 3)).toBe(ids);
    expect(moveItem(ids, -1, 1)).toBe(ids);
    expect(moveItem(ids, 1, 1)).toEqual(ids);
  });
});

describe("mountBoards", () => {
  let api: Api;
  let store: Store;
  let view: ReturnType<typeof mountBoards>;
  let openReference: ReturnType<typeof vi.fn<(id: string) => void>>;
  const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
  const host = () => $('[data-view-host="boards"]');
  const harbour = { id: "h", name: "Harbour", referenceIds: ["r1", "r2", "r3"] };

  function mount(boards = [harbour, { id: "s", name: "Ships", referenceIds: ["r2"] }], refs = ["r1", "r2", "r3", "r4"].map((id) => ref(id)), over: Partial<Api> = {}) {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    document.body.dataset.view = "boards";
    api = boardsApi(over);
    store = storeWith(refs, boards);
    openReference = vi.fn<(id: string) => void>();
    view = mountBoards(host(), api, store, { openReference });
    view.show();
  }
  afterEach(() => view?.destroy());
  const tiles = () => [...document.querySelectorAll<HTMLElement>(".bd-tile")].map((t) => t.dataset.id);

  it("returns a ViewHandle", () => {
    mount();
    expect([typeof view.show, typeof view.hide, typeof view.destroy]).toEqual(["function", "function", "function"]);
  });

  it("lists the boards with counts, and shows the first board's tiles in order", () => {
    mount();
    const items = [...document.querySelectorAll(".bd-pick")].map((b) => b.textContent?.replace(/\s+/g, " ").trim());
    expect(items).toEqual(["Harbour 3", "Ships 1"]);
    expect(tiles()).toEqual(["r1", "r2", "r3"]);
    expect($(".bd-name").textContent).toBe("Harbour");
  });

  it("skips member ids the library doesn't have", () => {
    mount([{ id: "h", name: "Harbour", referenceIds: ["r1", "gone", "r2"] }]);
    expect(tiles()).toEqual(["r1", "r2"]);
  });

  it("after Alt+→ the moved tile keeps focus (Task 8 F3)", async () => {
    mount();
    vi.mocked(api.setBoardMembers).mockResolvedValueOnce(change({ boards: [{ id: "h", name: "Harbour", referenceIds: ["r2", "r1", "r3"] }] }));
    const t = $<HTMLElement>('.bd-tile[data-id="r1"]');
    t.focus();
    t.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    await flush();
    expect((document.activeElement as HTMLElement).dataset.id).toBe("r1");
  });

  it("the refocus after a move never scrolls the grid (D19)", async () => {
    mount();
    vi.mocked(api.setBoardMembers).mockResolvedValueOnce(change({ boards: [{ id: "h", name: "Harbour", referenceIds: ["r2", "r1", "r3"] }] }));
    const spy = vi.spyOn(HTMLElement.prototype, "focus");
    $('.bd-tile[data-id="r1"]').dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    await flush();
    const last = spy.mock.calls[spy.mock.calls.length - 1];
    spy.mockRestore();
    expect(last?.[0]).toEqual({ preventScroll: true });
  });

  it("reorder and Remove keep a hidden member in its slot (final review M0a)", async () => {
    mount([{ id: "h", name: "Harbour", referenceIds: ["r1", "ghost", "r2", "r3"] }]);
    $('.bd-tile[data-id="r1"]').dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    await flush();
    expect(api.setBoardMembers).toHaveBeenLastCalledWith("h", ["r2", "ghost", "r1", "r3"]);
    $<HTMLButtonElement>('.bd-tile[data-id="r2"] [data-act="remove"]').click();
    await flush();
    expect(api.setBoardMembers).toHaveBeenLastCalledWith("h", ["r1", "ghost", "r3"]);
  });

  it("Alt+→ on tile 1 swaps tiles 1 and 2 in one call", async () => {
    mount();
    $('.bd-tile[data-id="r1"]').dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    await flush();
    expect(api.setBoardMembers).toHaveBeenCalledTimes(1);
    expect(api.setBoardMembers).toHaveBeenCalledWith("h", ["r2", "r1", "r3"]);
  });

  describe("tile_pointer_reorder", () => {
    const fire = (el: Element, type: string, x: number, y: number) =>
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));

    /** A 600 px wide grid at 0,0: three 160 px tiles a row, 168 px apart. */
    const lay = () => {
      const g = $(".bd-grid");
      Object.defineProperty(g, "clientWidth", { value: 600, configurable: true });
      g.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}) });
    };

    it("s8: a line marks the gap; a drag to the blank end is one setBoardMembers call", async () => {
      mount();
      lay();
      const t1 = $('.bd-tile[data-id="r1"]');
      fire(t1, "pointerdown", 10, 10);
      fire(t1, "pointermove", 200, 40);
      expect(document.querySelector(".bd-ghost")).not.toBeNull();
      expect($(".bd-line").style.getPropertyValue("--x")).toBe("164px"); // between tiles 1 and 2
      fire(t1, "pointermove", 700, 40); // off the board: nowhere to land
      expect($(".bd-line").hidden).toBe(true);
      fire(t1, "pointerup", 500, 350); // under the last row
      await flush();
      expect(document.querySelector(".bd-ghost")).toBeNull();
      expect(api.setBoardMembers).toHaveBeenCalledTimes(1);
      expect(api.setBoardMembers).toHaveBeenCalledWith("h", moveItem(["r1", "r2", "r3"], 0, 2));
    });

    it("s8: a drop in the gap it came from changes nothing; between two others it lands there", async () => {
      mount();
      lay();
      const t1 = $('.bd-tile[data-id="r1"]');
      fire(t1, "pointerdown", 10, 10);
      fire(t1, "pointermove", 160, 40);
      fire(t1, "pointerup", 160, 40);
      await flush();
      expect(api.setBoardMembers).not.toHaveBeenCalled();
      fire(t1, "pointerdown", 10, 10);
      fire(t1, "pointermove", 330, 40);
      fire(t1, "pointerup", 330, 40);
      await flush();
      expect(api.setBoardMembers).toHaveBeenCalledWith("h", ["r2", "r1", "r3"]);
      expect(document.querySelector(".bd-line")).toBeNull();
    });

    it("the picture that is dragged lands, also when the board changed meanwhile", async () => {
      mount();
      lay();
      const t2 = $('.bd-tile[data-id="r2"]');
      fire(t2, "pointerdown", 178, 10);
      fire(t2, "pointermove", 300, 40);
      store.apply(change({ boards: [{ ...harbour, referenceIds: ["r4", "r1", "r2", "r3"] }] })); // an undo, say
      fire($(".bd-grid"), "pointerup", 500, 350);
      await flush();
      expect(api.setBoardMembers).toHaveBeenCalledWith("h", ["r4", "r1", "r3", "r2"]);
    });

    it("pointercancel calls nothing", async () => {
      mount();
      const t1 = $('.bd-tile[data-id="r1"]');
      lay();
      fire(t1, "pointerdown", 10, 10);
      fire(t1, "pointermove", 200, 40);
      fire(t1, "pointercancel", 200, 40);
      fire(t1, "pointerup", 380, 40);
      await flush();
      expect(api.setBoardMembers).not.toHaveBeenCalled();
      expect(document.querySelector(".bd-ghost")).toBeNull();
    });
  });

  it("windows a 2,000-member board: at most 200 <img>", () => {
    const refs = Array.from({ length: 2000 }, (_, i) => ref(`m${i}`));
    mount([{ id: "big", name: "Big", referenceIds: refs.map((r) => r.id) }], refs);
    const imgs = document.querySelectorAll(".bd-grid img");
    expect(imgs.length).toBeGreaterThan(0);
    expect(imgs.length).toBeLessThanOrEqual(200);
    expect(imgs[0].getAttribute("loading")).toBe("lazy"); // jsdom has no .loading property
    expect(imgs[0].getAttribute("decoding")).toBe("async");
    expect(document.querySelectorAll(".bd-grid [style]:not(.wg-sizer):not(.wg-window)")).toHaveLength(0);
  });

  it("Show only this board sets the scope, and a second press clears it", () => {
    mount();
    const btn = $<HTMLButtonElement>('[data-act="scope"]');
    btn.click();
    expect(store.scope).toBe("h");
    expect($('[data-act="scope"]').getAttribute("aria-pressed")).toBe("true");
    $<HTMLButtonElement>('[data-act="scope"]').click();
    expect(store.scope).toBeNull();
  });

  it("the scope button keeps its label; Delete sits apart, after a separator (design review F11)", () => {
    mount();
    $<HTMLButtonElement>('[data-act="scope"]').click();
    expect($('[data-act="scope"]').textContent).toBe("Show only this board"); // CSS adds " · on" while pressed
    const acts = [...document.querySelectorAll(".bd-actions > *")].map((e) => (e as HTMLElement).dataset.act ?? e.className);
    expect(acts).toEqual(["scope", "present", "sort", "rename", "export", "sep", "delete"]);
  });

  it("Open goes to the Reference view; Remove from board drops the member", async () => {
    mount();
    $<HTMLButtonElement>('.bd-tile[data-id="r2"] [data-act="open"]').click();
    expect(openReference).toHaveBeenCalledWith("r2");
    $<HTMLButtonElement>('.bd-tile[data-id="r2"] [data-act="remove"]').click();
    await flush();
    expect(api.setBoardMembers).toHaveBeenCalledWith("h", ["r1", "r3"]);
  });

  it("selecting another board shows its tiles", () => {
    mount();
    $<HTMLButtonElement>('.bd-pick[data-board="s"]').click();
    expect(tiles()).toEqual(["r2"]);
    expect($(".bd-name").textContent).toBe("Ships");
  });

  it("under Show only this board the list has that board alone, no new-board field, and a way back (P10-6)", () => {
    mount();
    const picks = () => [...document.querySelectorAll(".bd-pick")].map((b) => b.textContent);
    store.setScope("s");
    expect([picks(), $(".bd-name").textContent, tiles()]).toEqual([["Ships 1"], "Ships", ["r2"]]);
    expect([$(".bd-new-row").hidden, $(".bd-items [data-scope-clear]").textContent]).toEqual([true, "Show all boards"]);
    store.setScope(null);
    expect([picks(), $(".bd-new-row").hidden]).toEqual([["Harbour 3", "Ships 1"], false]);
    expect(document.querySelector(".bd-items [data-scope-clear]")).toBeNull();
  });

  it("the pictures are one Tab stop; the arrows and End mark one, and Present starts there (P2-1, P2-5)", () => {
    mount();
    const press = (k: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    const stops = () => [...document.querySelectorAll<HTMLElement>(".bd-tile")].filter((t) => t.tabIndex === 0).map((t) => t.dataset.id);
    const marked = () => document.querySelector<HTMLElement>(".bd-tile[aria-current]")?.dataset.id;
    expect([stops(), marked()]).toEqual([["r1"], undefined]);
    press("ArrowRight"); // from the page itself: the first picture
    expect(marked()).toBe("r1");
    press("ArrowRight");
    expect([stops(), marked(), (document.activeElement as HTMLElement).dataset.id]).toEqual([["r2"], "r2", "r2"]);
    press("End");
    press("ArrowRight"); // the ends stay put
    expect(marked()).toBe("r3");
    $<HTMLButtonElement>('[data-act="present"]').click();
    expect($(".pr-title").textContent).toBe("Plate r3");
  });

  it("a removed picture is named, until the next change; leaving the Rename field keeps the name (P1-1, O6-1)", async () => {
    mount();
    api.setBoardMembers = vi.fn(async (_b: string, to: string[]) => change({ boards: [{ ...harbour, referenceIds: to }] }));
    $<HTMLButtonElement>('.bd-tile[data-id="r1"] [data-act="remove"]').click();
    await flush();
    expect($(".bd-msg").textContent).toBe("Took “Plate r1” off “Harbour”. Ctrl+Z puts it back.");
    store.apply(change());
    expect($(".bd-msg").textContent).toBe("");
    $<HTMLButtonElement>('[data-act="rename"]').click();
    $<HTMLInputElement>(".bd-rename").value = "Harbour at dusk";
    $<HTMLElement>(".bd-pick").focus();
    expect(api.renameBoard).toHaveBeenCalledWith("h", "Harbour at dusk");
  });

  it("Rename edits inline and calls renameBoard; a taken name keeps the field open", async () => {
    mount(undefined, undefined, { renameBoard: vi.fn(async () => Promise.reject("BoardNameTaken:s")) });
    $<HTMLButtonElement>('[data-act="rename"]').click();
    const input = $<HTMLInputElement>(".bd-rename");
    input.value = "Ships";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(api.renameBoard).toHaveBeenCalledWith("h", "Ships");
    expect($(".bd-msg").textContent).toBe("A board called Ships already exists.");
    expect(document.querySelector(".bd-rename")).not.toBeNull();
  });

  it("Delete asks first; when the deleted board was the scope, the status says so", async () => {
    mount(undefined, undefined, { deleteBoard: vi.fn(async () => change({ boards: [{ id: "s", name: "Ships", referenceIds: ["r2"] }] })) });
    mountScopeStatus($("#board-scope"), store);
    $<HTMLButtonElement>('[data-act="scope"]').click();
    $<HTMLButtonElement>('[data-act="delete"]').click();
    expect(api.deleteBoard).not.toHaveBeenCalled();
    expect($(".bd-msg").textContent).toContain("Delete Harbour?");
    $<HTMLButtonElement>('[data-act="delete-yes"]').click();
    await flush();
    expect(api.deleteBoard).toHaveBeenCalledWith("h");
    expect($("#board-scope").textContent).toBe("Board removed — showing all references");
    expect(document.querySelector(".bd-name")).toBeNull(); // another client's board never opens by itself (P10-3)
    expect($(".bd-choose").hidden).toBe(false);
  });

  describe("export", () => {
    const report = (r: Partial<ExportReport>): ExportReport => ({ written: [], credits: "credits.txt", skipped: [], folder: "D:\\out\\Board 2026-12-23", ...r });
    const notice = () => $("#import-notice [data-body]").textContent!.replace(/\s+/g, " ");

    it("picks a folder and exports to it; a cancelled pick calls nothing", async () => {
      mount();
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(api.pickFolder).toHaveBeenCalledWith("Export board to folder");
      expect(api.exportBoard).toHaveBeenCalledWith("h", "D:/out");
      api.pickFolder = vi.fn(async () => null);
      vi.mocked(api.exportBoard).mockClear();
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(api.exportBoard).not.toHaveBeenCalled();
    });

    it("reads Exported N to <folder>, counting images only", async () => {
      mount(undefined, undefined, { exportBoard: vi.fn(async () => report({ written: Array.from({ length: 10 }, (_, i) => `${i} - x.jpg`) })) });
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(notice()).toContain("Exported 10 to D:\\out\\Board 2026-12-23");
      expect(notice()).not.toContain("skipped");
      expect(notice()).not.toContain("credits.txt was not written");
    });

    it("adds · M skipped with mapped reasons, never raw OS text", async () => {
      mount(undefined, undefined, {
        exportBoard: vi.fn(async () =>
          report({ written: ["1 - a.jpg"], skipped: [["r2", "The original is missing or unreadable: The system cannot find the file specified. (os error 2)"]] })),
      });
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(notice()).toContain("Exported 1 to D:\\out\\Board 2026-12-23 · 1 skipped");
      expect(notice()).toContain("Plate r2: the original file is missing.");
      expect(notice()).not.toContain("os error");
    });

    it("names the pictures that are not as they were when added (E9-3)", async () => {
      mount(undefined, undefined, { exportBoard: vi.fn(async () => report({ written: ["1 - a.jpg", "2 - b.jpg"], changed: ["r1"] })) });
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(notice()).toContain("“Plate r1” is not as it was when you added it. It may be damaged. Add the original again to repair it.");
    });

    it("says when credits.txt was not written", async () => {
      mount(undefined, undefined, { exportBoard: vi.fn(async () => report({ written: ["1 - a.jpg"], credits: null })) });
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(notice()).toContain("credits.txt was not written");
    });

    it("s7: Show in folder reveals the new dated folder", async () => {
      mount();
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect($('#import-notice [data-act="reveal"]').textContent).toBe("Show in folder");
      $<HTMLButtonElement>('#import-notice [data-act="reveal"]').click();
      expect(api.revealFolder).toHaveBeenCalledWith("D:/out/Harbour 2026-12-23");
    });

    it("maps a refusal: the library message stays, raw text never shows", async () => {
      mount(undefined, undefined, { exportBoard: vi.fn(async () => Promise.reject("Choose a folder outside the library.")) });
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(notice()).toContain("Choose a folder outside the library.");
      api.exportBoard = vi.fn(async () => Promise.reject("That folder can't be read: Access is denied. (os error 5)"));
      $<HTMLButtonElement>('[data-act="export"]').click();
      await flush();
      expect(notice()).toContain("Horus couldn't write to that folder. Choose another.");
      expect(notice()).not.toContain("os error");
    });
  });

  // ---------- fix round 1 (I1, I2, I3) ----------
  it("I1: tile images can't start a native drag", () => {
    mount();
    expect($(".bd-tile img").getAttribute("draggable")).toBe("false");
  });

  it("I2: Show only this board from the keyboard keeps focus on it", () => {
    mount();
    const btn = $<HTMLButtonElement>('[data-act="scope"]');
    btn.focus();
    btn.click();
    expect(document.activeElement).toBe($('[data-act="scope"]'));
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("true");
  });

  it("I2: Rename focuses the field; Esc and a save return focus to Rename", async () => {
    mount(undefined, undefined, { renameBoard: vi.fn(async () => change({ boards: [{ ...harbour, name: "Docks" }] })) });
    $<HTMLButtonElement>('[data-act="rename"]').click();
    expect(document.activeElement).toBe($(".bd-rename"));
    $(".bd-rename").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.activeElement).toBe($('[data-act="rename"]'));
    $<HTMLButtonElement>('[data-act="rename"]').click();
    $<HTMLInputElement>(".bd-rename").value = "Docks";
    $(".bd-rename").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect($(".bd-name").textContent).toBe("Docks");
    expect(document.activeElement).toBe($('[data-act="rename"]'));
  });

  it("I3: a delete prompt never deletes another board after the selection changes", async () => {
    mount();
    $<HTMLButtonElement>('[data-act="delete"]').click();
    const yes = $<HTMLButtonElement>('[data-act="delete-yes"]');
    expect(yes.dataset.board).toBe("h");
    store.apply(change({ boards: [{ id: "s", name: "Ships", referenceIds: ["r2"] }] })); // an undo removes Harbour
    expect($(".bd-name").textContent).toBe("Ships");
    expect(document.querySelector('[data-act="delete-yes"]')).toBeNull(); // the prompt went with the selection
    // A stale confirm bound to Harbour, put back by hand, still deletes nothing else.
    $(".bd-msg").append(yes);
    yes.click();
    await flush();
    expect(api.deleteBoard).not.toHaveBeenCalled();
  });

  it("says what to do when there are no boards, and New board makes an empty one (design judgement #4)", async () => {
    mount([], undefined, { createBoard: vi.fn(async () => change({ created: "n", boards: [{ id: "n", name: "Poster", referenceIds: [] }] })) });
    expect($(".bd-list").textContent).toContain("No boards yet.");
    expect($(".bd-empty").hidden).toBe(false);
    expect($(".bd-empty").textContent).toContain("press b on any reference");
    $<HTMLInputElement>(".bd-new-name").value = "Poster";
    $<HTMLButtonElement>(".bd-new").click();
    await flush();
    expect(api.createBoard).toHaveBeenCalledWith("Poster", []);
    expect($(".bd-empty").hidden).toBe(true);
    expect($(".bd-name").textContent).toBe("Poster");
  });

  // ---------- artist update ----------
  const key = (el: Element, k: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e);
    return e;
  };
  const tileAt = (id: string) => $(`.bd-tile[data-id="${id}"]`);

  it("s2: Alt+arrow twice moves the same picture twice", async () => {
    mount();
    api.setBoardMembers = vi.fn(async (_b: string, ids: string[]) => change({ boards: [{ ...harbour, referenceIds: ids }] }));
    tileAt("r1").focus();
    key(document.activeElement!, "ArrowRight", { altKey: true });
    await flush();
    key(document.activeElement!, "ArrowRight", { altKey: true });
    await flush();
    expect(tiles()).toEqual(["r2", "r3", "r1"]);
    expect(document.activeElement).toBe(tileAt("r1"));
  });

  it("Delete takes the picture off this board only, and the next tile has the focus", async () => {
    mount();
    api.setBoardMembers = vi.fn(async (_b: string, ids: string[]) => change({ boards: [{ ...harbour, referenceIds: ids }] }));
    tileAt("r2").focus();
    key(tileAt("r2"), "Delete");
    await flush();
    expect(api.setBoardMembers).toHaveBeenCalledWith("h", ["r1", "r3"]);
    expect(store.refs.has("r2")).toBe(true);
    expect(document.activeElement).toBe(tileAt("r3"));
    key(tileAt("r3"), "Delete");
    await flush();
    key(tileAt("r1"), "Delete");
    await flush();
    expect($(".bd-none").hidden).toBe(false);
    expect(document.activeElement).toBe($('.bd-pick[aria-current="true"]'));
  });

  it("d7: New board stays in view when there are boards; an empty board says how to fill it", async () => {
    mount(undefined, undefined, { createBoard: vi.fn(async () => change({ created: "n", boards: [harbour, { id: "n", name: "Poster", referenceIds: [] }] })) });
    expect($(".bd-none").hidden).toBe(true);
    $<HTMLInputElement>(".bd-list .bd-new-name").value = "Poster";
    key($(".bd-new-name"), "Enter");
    await flush();
    expect($(".bd-name").textContent).toBe("Poster");
    expect($(".bd-none").hidden).toBe(false);
    expect($(".bd-none").textContent).toContain("Nothing on this board yet.");
    expect($<HTMLButtonElement>('[data-act="present"]').disabled).toBe(true);
  });

  it("s9: Sort by name is one call, numbers as numbers, hidden pictures in their slots", async () => {
    mount([{ id: "h", name: "Harbour", referenceIds: ["r1", "ghost", "r2", "r3"] }], [ref("r1", "shot_10"), ref("r2", "shot_2"), ref("r3", "shot_1")]);
    $<HTMLButtonElement>('[data-act="sort"]').click();
    await flush();
    expect(vi.mocked(api.setBoardMembers).mock.calls).toEqual([["h", ["r3", "ghost", "r2", "r1"]]]);
  });

  it("three tile sizes, kept when the view is made again", () => {
    mount();
    expect($(".wg-window").style.getPropertyValue("--wg-tile")).toBe("160px");
    $<HTMLButtonElement>('[data-act="large"]').click();
    expect($(".wg-window").style.getPropertyValue("--wg-tile")).toBe("280px");
    expect(tileAt("r1").querySelector("img")!.src).toContain("T/r1"); // the sharper preview
    view.destroy();
    mount();
    expect($('[data-act="large"]').getAttribute("aria-pressed")).toBe("true");
    $<HTMLButtonElement>('[data-act="medium"]').click();
  });

  it("s6 s4: tiles show the title with its end, a tooltip and the GIF badge", () => {
    mount(undefined, [{ ...ref("r1", "storyboard_gertie_sh0010"), animated: true, file: "images/a.gif", folder: "Reel" }]);
    expect(tileAt("r1").querySelector(".mid-b")!.textContent).toBe("e_sh0010");
    expect(tileAt("r1").title).toBe("storyboard_gertie_sh0010 — Reel");
    expect(tileAt("r1").querySelector(".tile-badge")!.textContent).toBe("GIF");
  });

  it("s11: Enter, double-click and F5 present from that picture; closing goes back to the one last shown", () => {
    mount();
    tileAt("r2").focus();
    key(tileAt("r2"), "Enter");
    expect($(".pr-title").textContent).toBe("Plate r2");
    key(document.activeElement!, "ArrowRight");
    key(document.activeElement!, "Escape");
    expect(document.querySelector(".present")).toBeNull();
    expect(document.activeElement).toBe(tileAt("r3"));
    expect(key(tileAt("r3"), "F5", { repeat: true }).defaultPrevented).toBe(true); // held since it closed Present
    expect(document.querySelector(".present")).toBeNull();
    expect(key(tileAt("r3"), "F5").defaultPrevented).toBe(true); // never a reload
    expect($(".pr-title").textContent).toBe("Plate r3");
    key(document.activeElement!, "Escape");
    tileAt("r1").querySelector("img")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect($(".pr-title").textContent).toBe("Plate r1");
    key(document.activeElement!, "Escape");
    $('[data-act="present"]').focus();
    $<HTMLButtonElement>('[data-act="present"]').click();
    expect($(".pr-at").textContent).toBe("1 of 3");
    key(document.activeElement!, "Escape");
    expect(document.activeElement).toBe($('[data-act="present"]'));
  });

  it("after Next in the lightbox, closing it focuses the picture last shown", () => {
    mount();
    tileAt("r1").focus();
    key(tileAt("r1"), "l");
    $<HTMLButtonElement>(".lb-next").click();
    key($(".lb-stage"), "Escape");
    expect(document.activeElement).toBe(tileAt("r2"));
  });

  it("Open it in a board's lightbox closes the lightbox, then opens the new picture", async () => {
    const region = { x: 0, y: 0, w: 0.5, h: 0.5 };
    mount(undefined, [{ ...ref("r1"), tags: [{ id: "t", operationId: "x", region, suggested: false }] }, ref("r2"), ref("r3")], {
      cropReference: vi.fn(async () => change({ references: [ref("n")], created: "n" })),
    });
    let behind = true;
    openReference.mockImplementation(() => void (behind = !!document.querySelector(".lightbox")));
    key(tileAt("r1"), "l");
    key($(".lb-box"), "Enter");
    $<HTMLButtonElement>('[data-act="own"]').click();
    await flush();
    $<HTMLButtonElement>(".lb-go").click();
    expect(openReference).toHaveBeenCalledWith("n");
    expect(behind).toBe(false);
  });

  it("a held Delete takes one picture off the board", () => {
    mount();
    const e = new KeyboardEvent("keydown", { key: "Delete", repeat: true, bubbles: true, cancelable: true });
    tileAt("r1").dispatchEvent(e);
    expect(api.setBoardMembers).not.toHaveBeenCalled();
  });

  it("quick edits wait their turn: each starts from the list the one before it left", async () => {
    mount();
    vi.mocked(api.setBoardMembers).mockImplementation(async (id, referenceIds) => {
      await flush();
      return change({ boards: [{ id, name: "Harbour", referenceIds }] });
    });
    const r1 = tileAt("r1");
    key(r1, "ArrowRight", { altKey: true });
    key(r1, "ArrowRight", { altKey: true }); // the same picture, one more place
    key(tileAt("r2"), "Delete");
    for (let i = 0; i < 8; i++) await flush();
    expect(vi.mocked(api.setBoardMembers).mock.calls.map((c) => c[1])).toEqual([["r2", "r1", "r3"], ["r2", "r3", "r1"], ["r3", "r1"]]);
    expect(tiles()).toEqual(["r3", "r1"]);
  });

  it("L opens the lightbox on the tile", () => {
    mount();
    tileAt("r2").focus();
    key(tileAt("r2"), "l");
    expect($(".lightbox").getAttribute("aria-label")).toBe("Lightbox: Plate r2");
  });
});
