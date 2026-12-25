// @vitest-environment jsdom
// The Library: the switch, the selection, the bulk actions, the Trash and the tiles (A4).
import { afterEach, describe, expect, it, vi } from "vitest";
import html from "../../index.html?raw";
import seedJson from "../../src-tauri/resources/taxonomy.json";
import type { Api, Change, NewTag, Reference, Tag, Taxonomy, TrashItem } from "../api";
import { createStore } from "../store";
import type { PickerOpts } from "../tagging/picker";
import { dockPicker, type Library, mountInbox } from "./view";

const seed = seedJson as unknown as Taxonomy;
const change = (c: Partial<Change> = {}): Change => ({ references: [], removed: [], canUndo: true, canRedo: false, ...c });
const full = (id: string): Tag => ({ id, operationId: "differentiate", techniqueId: "chiaroscuro", branchId: "differentiate.feature", suggested: false });
const NEW: NewTag = { operationId: "differentiate", techniqueId: "chiaroscuro", branchId: "differentiate.feature" };
const ref = (id: string, extra: Partial<Reference> = {}): Reference => ({
  id, title: `Plate ${id}`, file: `images/${id}.jpg`, hash: id, width: 300, height: 400,
  addedAt: "2026-12-23T00:00:00Z", tags: [], thumb256: `t/${id}`, thumb1024: `T/${id}`, ...extra,
});
const bin = (id: string): TrashItem => ({ reference: ref(id), removedAt: "2026-12-23T00:00:00Z", boards: ["Harbour"] });
const flush = () => new Promise((r) => setTimeout(r, 0));

let off = () => {};
afterEach(() => {
  off();
  document.body.innerHTML = "";
});
function setup(refs: Reference[], o: { trash?: TrashItem[]; boards?: { id: string; name: string; referenceIds: string[] }[] } = {}) {
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  document.body.dataset.view = "inbox";
  const store = createStore({ root: "C:/lib", references: refs, links: [], boards: o.boards ?? [], trash: o.trash ?? [], warning: null, taxonomyReadOnly: false }, seed);
  const api = {
    assetUrl: (p: string) => `asset://${p}`,
    demoExamples: vi.fn(async () => []),
    addTags: vi.fn(async () => change()),
    addTagsTo: vi.fn(async (ids: string[]) => change({ references: ids.map((id) => ({ ...store.refs.get(id)!, tags: [full(`n-${id}`)] })) })),
    setField: vi.fn(async () => change()),
    setBoardMembers: vi.fn(async () => change()),
    createBoard: vi.fn(async () => change()),
    trashReferences: vi.fn(async (ids: string[]) => change({ removed: ids, trash: [...ids.map(bin), ...store.trash] })),
    restoreReferences: vi.fn(async (ids: string[]) => change({ references: ids.map((id) => ref(id)), trash: store.trash.filter((t) => !ids.includes(t.reference.id)) })),
    emptyTrash: vi.fn(async (ids: string[]) => change({ trash: store.trash.filter((t) => !ids.includes(t.reference.id)), canUndo: false })),
    findDuplicates: vi.fn(async () => []),
    lightboxSource: vi.fn(async () => Promise.reject("no")),
  } as unknown as Api;
  const root = document.getElementById("inbox")!;
  let dock!: ReturnType<typeof dockPicker>;
  const openPicker = vi.fn((p: PickerOpts) => dock(p));
  const openReference = vi.fn();
  const lib: Library = mountInbox(root, api, store, { openPicker, closePicker: () => dock.hide(), openReference });
  dock = dockPicker(root.querySelector<HTMLElement>(".inbox-dock")!, api, store);
  off = () => (dock.close(), lib.destroy());
  return { store, api, lib, openPicker, openReference };
}
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const tiles = () => [...document.querySelectorAll<HTMLElement>(".inbox-tile")];
const ids = () => tiles().map((t) => t.dataset.id);
const sel = () => tiles().filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.dataset.id);
const at = (id: string) => $(`.inbox-tile[data-id="${id}"]`);
const focus = () => (document.activeElement as HTMLElement).dataset.id;
const click = (id: string, init: MouseEventInit = {}) => at(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
const key = (k: string, init: KeyboardEventInit = {}, t: Element = document.activeElement!) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  t.dispatchEvent(e);
  return e;
};
const mode = (m: string) => $<HTMLButtonElement>(`[data-mode="${m}"]`).click();
const act = (k: string) => $<HTMLButtonElement>(`[data-act="${k}"]`);
const abc = () => ["a", "b", "c", "d"].map((x) => ref(x));

describe("the Library switch (A4)", () => {
  it("the tab has no number while nothing waits for a tag: \"Library 0\" read as an empty library", () => {
    setup([ref("b", { tags: [full("t")] })]);
    expect($('[data-view-tab="inbox"]').textContent!.trim()).toBe("Library");
  });

  it("shows the Inbox, All and the Trash with counts; the tab says what waits for a tag", () => {
    setup([ref("a"), ref("b", { tags: [full("t")] })], { trash: [bin("z")] });
    const n = (m: string) => $(`[data-mode="${m}"] [data-n]`).textContent;
    expect([n("inbox"), n("all"), n("trash")]).toEqual(["1", "2", "1"]);
    expect($('[data-view-tab="inbox"]').textContent).toBe("Library 1 untagged");
    expect($('[data-mode="matches"]').hidden).toBe(true);
    expect(ids()).toEqual(["a"]);
    mode("all");
    expect(ids()).toEqual(["a", "b"]);
    expect($('[data-mode="all"]').getAttribute("aria-pressed")).toBe("true");
    mode("trash");
    expect(ids()).toEqual(["z"]);
  });

  it("showMatches lists a search's pictures in its order, without those gone since", () => {
    const { lib, store } = setup(abc());
    lib.showMatches(["d", "gone", "a"], "moody");
    lib.enter();
    expect(ids()).toEqual(["d", "a"]);
    expect($('[data-mode="matches"]').hidden).toBe(false);
    expect($(".inbox-grid").getAttribute("aria-label")).toBe("Matching references for moody");
    store.apply(change({ removed: ["d"] }));
    expect(ids()).toEqual(["a"]);
    $(".inbox-grid").scrollTop = 400;
    $(".inbox-grid").dispatchEvent(new Event("scroll"));
    lib.showMatches(["b"], "warm");
    expect([ids(), $(".inbox-grid").scrollTop]).toEqual([["b"], 0]);
  });

  it("s9: sorts by name with numbers as numbers, and by folder", () => {
    setup([ref("1", { title: "shot_1", folder: "B" }), ref("10", { title: "shot_10", folder: "A" }), ref("2", { title: "shot_2" })]);
    const sort = $<HTMLSelectElement>("[data-sort]");
    const by = (v: string) => ((sort.value = v), sort.dispatchEvent(new Event("change", { bubbles: true })), ids());
    expect(ids()).toEqual(["1", "10", "2"]);
    expect(by("name")).toEqual(["1", "2", "10"]);
    expect(by("folder")).toEqual(["10", "1", "2"]);
    expect(by("date")).toEqual(["1", "10", "2"]);
  });

  it("by name the order follows a new title, and holds in the Trash too", () => {
    const old = (id: string, title: string) => ({ ...bin(id), reference: ref(id, { title }) });
    const { store } = setup([ref("1", { title: "shot_1" }), ref("2", { title: "shot_2" })], { trash: [old("y", "gulls"), old("x", "boats")] });
    const sort = $<HTMLSelectElement>("[data-sort]");
    sort.value = "name";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    click("2");
    expect(ids()).toEqual(["1", "2"]);
    store.apply(change({ references: [ref("1", { title: "shot_3" })] }));
    expect(ids()).toEqual(["2", "1"]);
    mode("trash");
    expect(ids()).toEqual(["x", "y"]);
  });

  it("d5: an empty Inbox names the formats, and holds a running import's progress (e11)", () => {
    setup([]);
    expect($(".inbox-formats").textContent).toContain("Horus reads JPEG");
    expect($(".inbox-void [data-progress-slot]")).not.toBeNull();
  });
});

describe("Show only this board, and the matches (P10-2, F3-4)", () => {
  it("limits the Inbox and All, never the Trash; an empty part says why and has the way out", () => {
    const { store } = setup([ref("a"), ref("b"), ref("c", { tags: [full("t")] })], { trash: [bin("z")], boards: [{ id: "h", name: "Harbour <i>", referenceIds: ["b"] }] });
    store.setScope("h");
    const n = ["inbox", "all", "trash"].map((m) => $(`[data-mode="${m}"] [data-n]`).textContent);
    expect([ids(), n, $("#inbox-count").textContent]).toEqual([["b"], ["1", "1", "1"], "1 untagged"]);
    mode("all");
    expect(ids()).toEqual(["b"]);
    mode("trash");
    expect(ids()).toEqual(["z"]);
    store.apply(change({ references: [ref("b", { tags: [full("t2")] })] }));
    mode("inbox");
    expect($(".inbox-empty").textContent).toBe("No picture on the board “Harbour <i>” is without a tag. Show all pictures");
    expect($(".inbox-empty [data-scope-clear]")).not.toBeNull();
  });

  it("a search's matches carry its words, and × takes them away; what was selected stays selected", () => {
    const { lib } = setup(abc());
    expect($(".lib-unmatch").hidden).toBe(true);
    lib.showMatches(["d", "a"], "moody");
    expect($('[data-mode="matches"] .lib-segname').textContent).toBe("Matches for “moody”");
    click("a");
    act("unmatch").click();
    expect([$('[data-mode="matches"]').hidden, $(".lib-unmatch").hidden]).toEqual([true, true]);
    expect([ids(), sel()]).toEqual([["a", "b", "c", "d"], ["a"]]);
  });

  it("with every picture in the Trash, All says so (S3-1)", () => {
    setup([], { trash: [bin("y"), bin("z")] });
    mode("all");
    expect($(".inbox-empty").textContent).toBe("All 2 pictures are in the Trash. Drop, paste or open a folder to add references.");
  });

  it("coming back to the Inbox goes on where it was, or with the next one if that was tagged meanwhile (O9-1)", () => {
    const { lib, store } = setup(abc());
    click("c");
    lib.enter();
    expect(sel()).toEqual(["c"]);
    store.apply(change({ references: [ref("c", { tags: [full("t")] })] }));
    lib.enter();
    expect([ids(), sel()]).toEqual([["a", "b", "d"], ["d"]]);
  });
});

describe("selecting (s5, e5, p11)", () => {
  it("the grid is one Tab stop: the current picture, else the first in sight (E1-1)", () => {
    setup(abc());
    const stops = () => tiles().filter((t) => t.tabIndex === 0).map((t) => t.dataset.id);
    expect(stops()).toEqual(["a"]);
    click("c");
    expect(stops()).toEqual(["c"]);
  });

  it("Home, End and the Page keys choose as the arrows do; with Shift they take the run (E1-3)", () => {
    setup(Array.from({ length: 200 }, (_, i) => ref(`p${i}`)));
    click("p0");
    key("End");
    expect([sel(), focus()]).toEqual([["p199"], "p199"]);
    key("Home");
    expect(focus()).toBe("p0");
    key("PageDown");
    const page = Number(focus()!.slice(1));
    expect(page).toBeGreaterThan(1);
    key("PageUp");
    expect(focus()).toBe("p0");
    key("PageDown", { shiftKey: true });
    expect($(".lib-said").textContent).toBe(`${page + 1} selected`);
  });

  it("Ctrl-click adds, Shift-click takes the run, the tick toggles, Esc clears", () => {
    setup(abc());
    click("a");
    expect(sel()).toEqual(["a"]);
    click("c", { ctrlKey: true });
    expect(sel()).toEqual(["a", "c"]);
    click("d", { shiftKey: true });
    expect(sel()).toEqual(["c", "d"]);
    at("a").querySelector<HTMLElement>(".inbox-tick")!.click();
    expect(sel()).toEqual(["a", "c", "d"]);
    expect($(".lib-said").textContent).toBe("3 selected");
    expect($(".inbox-grid").getAttribute("aria-multiselectable")).toBe("true");
    expect($(".inbox-dock .picker")).toBeNull(); // the one-picture picker is not for three
    key("Escape");
    expect(sel()).toEqual([]);
    expect(focus()).toBe("a");
  });

  it("Ctrl+A selects the whole list, not only the tiles on screen, also from the page itself", () => {
    const { api } = setup(Array.from({ length: 900 }, (_, i) => ref(`r${i}`)));
    mode("all");
    (document.activeElement as HTMLElement).blur();
    expect(key("a", { ctrlKey: true }, document.body).defaultPrevented).toBe(true);
    expect(tiles().length).toBeLessThan(900);
    expect($(".lib-said").textContent).toBe("900 selected");
    act("details").click();
    $<HTMLInputElement>('.details [name="creator"]').value = "Ada";
    $<HTMLButtonElement>(".details [data-save]").click();
    expect(vi.mocked(api.setField).mock.calls[0][0]).toHaveLength(900);
  });

  it("Ctrl+A in a text field stays the field's", () => {
    setup(abc());
    click("a");
    expect(key("a", { ctrlKey: true }, $(".pk-search")).defaultPrevented).toBe(false);
    expect(sel()).toEqual(["a"]);
  });

  it("Shift+arrows grow and shrink the run; Ctrl+arrow and Ctrl+Space pick apart", () => {
    setup(abc());
    click("b");
    key("ArrowRight", { shiftKey: true });
    key("ArrowRight", { shiftKey: true });
    expect(sel()).toEqual(["b", "c", "d"]);
    key("ArrowLeft", { shiftKey: true });
    expect(sel()).toEqual(["b", "c"]);
    expect(focus()).toBe("c");
    key("ArrowLeft", { ctrlKey: true });
    key("ArrowLeft", { ctrlKey: true });
    expect([focus(), sel()]).toEqual(["a", ["b", "c"]]);
    key(" ", { ctrlKey: true });
    expect(sel()).toEqual(["a", "b", "c"]);
  });

  it("the same tile element lives through a click, so a double-click finds it", () => {
    setup(abc());
    click("a");
    const el = at("b");
    click("b");
    expect(at("b")).toBe(el);
  });
});

describe("bulk actions (s5, e5, p11)", () => {
  const three = () => (click("a"), click("c", { shiftKey: true }));

  it("Tag… opens the picker for all of them; its tags go on in one call, and the tiles stay marked", async () => {
    const { api, openPicker } = setup(abc());
    three();
    act("tag").click();
    const o = vi.mocked(openPicker).mock.lastCall![0];
    expect(o.title).toBe("Tag 3 pictures");
    o.onApply!([NEW]);
    await flush();
    expect(api.addTagsTo).toHaveBeenCalledTimes(1);
    expect(api.addTagsTo).toHaveBeenCalledWith(["a", "b", "c"], [NEW]);
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    expect(document.querySelectorAll(".inbox-tile.is-tagged")).toHaveLength(3);
    expect($(".inbox-dock .picker")).toBeNull();
    expect(at("c")).toBe(document.activeElement);
    expect($(".lib-said").textContent).toContain("Tagged 3 pictures: Chiaroscuro");
  });

  it("Same tags as last names the tags, from a single picture's tagging too", async () => {
    const { api, store } = setup(abc());
    expect(act("same").disabled).toBe(true);
    click("a");
    store.apply(change({ references: [ref("a", { tags: [{ ...full("x"), region: { x: 0, y: 0, w: 1, h: 1 } }] })] }));
    click("b");
    click("c", { shiftKey: true });
    expect(act("same").textContent).toBe("Same tags as last: Chiaroscuro");
    key("T", { shiftKey: true });
    await flush();
    expect(api.addTagsTo).toHaveBeenCalledWith(["b", "c"], [NEW]); // the region stays on its own picture
  });

  it("Same tags as last forgets what was undone, and what the list of techniques no longer has (O1-2)", () => {
    const { store } = setup(abc());
    const give = (tags: Tag[]) => store.apply(change({ references: [ref("a", { tags })] }));
    click("a");
    give([full("x")]);
    expect(act("same").textContent).toContain("Chiaroscuro");
    give([]);
    expect(act("same").disabled).toBe(true);
    give([full("y")]);
    expect(act("same").disabled).toBe(false);
    store.apply(change({ taxonomy: { ...seed, branchTechniques: seed.branchTechniques.filter((l) => l.techniqueId !== "chiaroscuro") } }));
    expect(act("same").disabled).toBe(true);
  });

  it("bulk Details: Escape asks before it drops what was typed (O4-1); each Clear says its field (E2-1)", async () => {
    setup([ref("a", { creator: "Ada" }), ref("b", { creator: "Bo" })]);
    click("a");
    click("b", { shiftKey: true });
    act("details").click();
    expect($('[data-clear="creator"]').getAttribute("aria-label")).toBe("Clear on all 2: Creator");
    const year = $<HTMLInputElement>('.details [name="year"]');
    year.value = "2026";
    key("Escape", {}, year);
    $<HTMLButtonElement>('[role="alertdialog"] [data-no]').click();
    await flush();
    expect(year.isConnected).toBe(true);
    key("Escape", {}, year);
    $<HTMLButtonElement>('[role="alertdialog"] [data-yes]').click();
    await flush();
    expect($(".details")).toBeNull();
  });

  it("Add to board… (B) adds every selected picture in one call, after the ones there", async () => {
    const { api } = setup(abc(), { boards: [{ id: "h", name: "Harbour", referenceIds: ["d", "b"] }] });
    three();
    key("b");
    const box = $<HTMLInputElement>('.inbox-dock .board-menu input[data-board="h"]');
    expect([box.checked, box.indeterminate]).toEqual([false, true]);
    box.click();
    await flush();
    expect(api.setBoardMembers).toHaveBeenCalledWith("h", ["d", "b", "a", "c"]);
    $<HTMLButtonElement>(".bm-close").click();
    expect($(".board-menu")).toBeNull();
    expect($(".inbox-grid").contains(document.activeElement)).toBe(true);
  });

  it("Details… shows several values, and sends only what was typed", async () => {
    const { api } = setup([ref("a", { creator: "Ada", credit: "Museum" }), ref("b", { creator: "Bo", credit: "Museum" })]);
    click("a");
    click("b", { shiftKey: true });
    act("details").click();
    const f = (k: string) => $<HTMLInputElement>(`.details [name="${k}"]`);
    expect([f("creator").value, f("creator").placeholder, f("credit").value]).toEqual(["", "Several values", "Museum"]);
    f("year").value = "2026";
    $<HTMLButtonElement>(".details [data-save]").click();
    await flush();
    expect(api.setField).toHaveBeenCalledWith(["a", "b"], { year: "2026" });
    expect($(".details")).toBeNull();
    expect(focus()).toBe("b");
    act("details").click();
    f("credit").value = ""; // the same on both: emptied means cleared
    $<HTMLButtonElement>(".details [data-save]").click();
    await flush();
    expect(vi.mocked(api.setField).mock.lastCall).toEqual([["a", "b"], { credit: null }]);
  });

  it("a refused change says so and keeps the selection", async () => {
    const { api } = setup(abc());
    api.trashReferences = vi.fn(async () => Promise.reject("os error 5"));
    three();
    act("trash").click();
    await flush();
    expect($(".lib-said").textContent).toBe("That change didn't save. Try again.");
    expect(sel()).toEqual(["a", "b", "c"]);
  });
});

describe("the Trash (e4, p3, t3)", () => {
  it("Delete moves to the Trash at once, the next picture has the focus, and Undo brings back just those", async () => {
    const { api, store } = setup(abc());
    click("b");
    key("Delete");
    await flush();
    expect($('[role="alertdialog"]')).toBeNull();
    expect(api.trashReferences).toHaveBeenCalledWith(["b"]);
    expect(ids()).toEqual(["a", "c", "d"]);
    expect(focus()).toBe("c");
    expect($("#import-notice").textContent).toContain("Moved 1 picture to the Trash.");
    $<HTMLButtonElement>("[data-trash-undo]").click();
    await flush();
    expect(api.restoreReferences).toHaveBeenCalledWith(["b"]);
    expect(store.refs.has("b")).toBe(true);
    expect($("#import-notice").hidden).toBe(true);
    expect(focus()).toBe("b");
  });

  it("asks first when a picture is on a board, naming it", async () => {
    const { api } = setup(abc(), { boards: [{ id: "h", name: "Harbour", referenceIds: ["b"] }] });
    click("b");
    key("Delete");
    const ask = $('[role="alertdialog"]');
    expect(ask.textContent).toContain("It is on Harbour and will leave that board.");
    expect(ask.textContent).toContain("Your own source files are not touched.");
    ask.querySelector<HTMLButtonElement>("[data-no]")!.click();
    await flush();
    expect(api.trashReferences).not.toHaveBeenCalled();
    expect(focus()).toBe("b");
    key("Delete");
    $<HTMLButtonElement>("[data-yes]").click();
    await flush();
    expect(api.trashReferences).toHaveBeenCalledWith(["b"]);
  });

  it("asks first when many are selected", () => {
    const { api } = setup(Array.from({ length: 21 }, (_, i) => ref(`r${i}`)));
    click("r0");
    key("a", { ctrlKey: true });
    key("Delete");
    expect($('[role="alertdialog"]').textContent).toContain("Move 21 pictures to the Trash?");
    expect(api.trashReferences).not.toHaveBeenCalled();
    $<HTMLButtonElement>("[data-no]").click();
  });

  it("under Show only this board the Trash names no other board (P10-6)", () => {
    const from = (id: string, boards: string[]) => ({ ...bin(id), boards });
    const { store } = setup(abc(), {
      trash: [from("x", ["Harbour", "Rival Ltd", "Other Ltd"]), from("y", ["Rival Ltd"]), from("z", ["Harbour"])],
      boards: [{ id: "h", name: "Harbour", referenceIds: ["a"] }],
    });
    mode("trash");
    const said = (id: string) => (click(id), $(".inbox-now .now-line").textContent);
    expect(said("x")).toBe("Restoring puts it back on Harbour, Rival Ltd, Other Ltd.");
    store.setScope("h");
    expect(["x", "y", "z"].map(said)).toEqual([
      "Restoring puts it back on Harbour and 2 other boards.",
      "Restoring puts it back on 1 board.",
      "Restoring puts it back on Harbour.",
    ]);
  });

  it("Show all boards keeps the board menu open, for the same picture", async () => {
    const { store, openPicker } = setup(abc(), { boards: [{ id: "h", name: "Harbour", referenceIds: ["a", "b"] }, { id: "s", name: "Ships", referenceIds: [] }] });
    store.setScope("h");
    click("a");
    store.apply(change({ references: [ref("a", { tags: [full("t")] })] })); // tagged: it stays while it is the current one
    act("board").click();
    openPicker.mockClear();
    $(".board-menu [data-scope-clear]").focus();
    store.setScope(null);
    const names = [...document.querySelectorAll(".board-menu input[data-board]")].map((i) => (i as HTMLElement).dataset.board);
    expect([names, openPicker.mock.calls.length]).toEqual([["h", "s"], 0]);
    expect($(".board-menu").contains(document.activeElement)).toBe(true);
    expect(sel()).toEqual(["a"]);
  });

  it("another library closes the panel, with nothing opened for a picture that is gone", () => {
    const { store, openPicker } = setup(abc());
    const other = () => store.reset({ root: "D:/other", references: [ref("a"), ref("q")], links: [], boards: [], warning: null, taxonomyReadOnly: false }, seed);
    click("a");
    other();
    expect(document.querySelector(".picker")).toBeNull();
    click("a");
    act("board").click();
    expect(document.querySelector(".board-menu")).not.toBeNull();
    openPicker.mockClear();
    other();
    expect([document.querySelector(".board-menu, .picker"), openPicker.mock.calls.length]).toEqual([null, 0]);
  });

  it("Restore brings the selection back; the panel says where to", async () => {
    const { api } = setup([], { trash: [bin("x"), bin("y")] });
    mode("trash");
    click("x");
    expect($(".inbox-now").textContent).toContain("Restoring puts it back on Harbour.");
    expect(act("tag").closest<HTMLElement>("[data-for]")!.hidden).toBe(true);
    act("restore").click();
    await flush();
    expect(api.restoreReferences).toHaveBeenCalledWith(["x"]);
    expect(ids()).toEqual(["y"]);
    expect(focus()).toBe("y");
  });

  it("deleting for good asks in plain words, with Cancel ready; Empty Trash… sends every id", async () => {
    const { api } = setup([], { trash: [bin("x"), bin("y")] });
    mode("trash");
    click("y");
    key("Delete");
    const ask = () => $('[role="alertdialog"]');
    expect(ask().textContent).toContain("Delete 1 picture permanently?");
    expect(ask().textContent).toContain("can't be undone");
    expect(ask().textContent).toContain("Your own source files are not touched.");
    expect(document.activeElement).toBe($("[data-no]"));
    $<HTMLButtonElement>("[data-yes]").click();
    await flush();
    expect(api.emptyTrash).toHaveBeenCalledWith(["y"]);
    act("empty").click();
    $<HTMLButtonElement>("[data-yes]").click();
    await flush();
    expect(vi.mocked(api.emptyTrash).mock.lastCall).toEqual([["x"]]);
    expect($(".inbox-empty").textContent).toBe("The Trash is empty.");
    expect(document.activeElement).toBe($('[data-mode="trash"]'));
  });
});

describe("tiles and the panel", () => {
  it("s6 e6: the title shows with its end kept, the folder under it, and a full tooltip", () => {
    setup([ref("a", { title: "storyboard_gertie_sh0010", folder: "Canyon/dusk", note: "warm" })]);
    const t = at("a");
    expect(t.querySelector(".tile-title")!.textContent).toBe("storyboard_gertie_sh0010");
    expect(t.querySelector(".tile-title .mid-b")!.textContent).toBe("e_sh0010");
    expect(t.querySelector(".tile-folder")!.textContent).toBe("Canyon/dusk");
    expect(t.title).toBe("storyboard_gertie_sh0010 — Canyon/dusk — warm");
    click("a");
    expect($(".inbox-now").textContent).toContain("storyboard_gertie_sh0010");
  });

  it("s4: an animated picture is marked GIF, or Animated for other files", () => {
    setup([ref("a", { animated: true, file: "images/a.gif" }), ref("b", { animated: true, file: "images/b.webp" }), ref("c")]);
    const badge = (id: string) => at(id).querySelector(".tile-badge")?.textContent;
    expect([badge("a"), badge("b"), badge("c")]).toEqual(["GIF", "Animated", undefined]);
  });

  it("e13: after a click, L opens the lightbox with Previous and Next, and the focus comes back; double-click does too", () => {
    setup(abc());
    click("b");
    expect(focus()).toBe("b");
    key("l");
    expect($(".lightbox").getAttribute("aria-label")).toBe("Lightbox: Plate b");
    key("Escape", {}, $(".lb-stage"));
    expect($(".lightbox")).toBeNull();
    expect(focus()).toBe("b");
    expect($(".inbox-dock .picker")).not.toBeNull(); // the Inbox's picker is back too
    click("c");
    at("c").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect($(".lightbox").getAttribute("aria-label")).toBe("Lightbox: Plate c");
    $<HTMLButtonElement>(".lb-prev").click();
    expect($(".lightbox").getAttribute("aria-label")).toBe("Lightbox: Plate b");
  });

  it("a double-click is about the picture its first click chose, also when the tiles moved under it", () => {
    setup(abc());
    click("b");
    at("c").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect($(".lightbox").getAttribute("aria-label")).toBe("Lightbox: Plate b");
  });

  it("a digit on a tile chooses the operation in the picker, which then has the keyboard", () => {
    setup(abc());
    click("a");
    key("1");
    expect($('.pk-op[aria-pressed="true"]')).not.toBeNull();
    expect($(".picker").contains(document.activeElement)).toBe(true);
  });

  it("Delete in the tagging panel, or with the focus nowhere, never moves the picture to the Trash", async () => {
    const { api, store } = setup([ref("a", { tags: [full("t1")] }), ref("b")]);
    api.removeTag = vi.fn(async () => change({ references: [ref("a")] }));
    mode("all");
    click("a");
    key("t");
    $(".pk-chip").focus();
    key("Delete");
    await flush();
    expect(store.refs.get("a")!.tags).toEqual([]); // the last chip went, and the focus is on the operations
    expect($(".pk-ops").contains(document.activeElement)).toBe(true);
    key("Delete");
    key("Delete", {}, $(".pk-apply"));
    key("Delete", {}, document.body);
    key("Backspace", {}, document.body);
    await flush();
    expect(api.trashReferences).not.toHaveBeenCalled();
    act("trash").focus();
    key("Delete"); // the selection bar still does
    await flush();
    expect(api.trashReferences).toHaveBeenCalledWith(["a"]);
  });

  it("a held Delete takes one picture, not one after another", async () => {
    const { api } = setup(abc());
    click("a");
    key("Delete");
    await flush();
    key("Delete", { repeat: true });
    key("Backspace", { repeat: true });
    await flush();
    expect(api.trashReferences).toHaveBeenCalledTimes(1);
  });

  it("after Next in the lightbox, the picture last shown is selected and has the focus", async () => {
    const { api } = setup(abc());
    click("a");
    key("l");
    $<HTMLButtonElement>(".lb-next").click();
    $<HTMLButtonElement>(".lb-next").click();
    key("Escape", {}, $(".lb-stage"));
    expect([focus(), sel()]).toEqual(["c", ["c"]]);
    key("Delete");
    await flush();
    expect(api.trashReferences).toHaveBeenCalledWith(["c"]);
  });

  it("closing the lightbox where it opened keeps a selection of several", () => {
    setup(abc());
    click("a");
    click("c", { shiftKey: true });
    key("l");
    key("Escape", {}, $(".lb-stage"));
    expect(sel()).toEqual(["a", "b", "c"]);
  });

  it("a refused bulk tag keeps the panel open with its ticks; the next try saves", async () => {
    const { api } = setup(abc());
    const works = api.addTagsTo;
    api.addTagsTo = vi.fn(async () => Promise.reject("os error 5"));
    click("a");
    click("c", { shiftKey: true });
    act("tag").click();
    key("1", {}, $(".pk-ops"));
    $('.pk-card[data-tech="chiaroscuro"] .pk-tick').click();
    $<HTMLButtonElement>(".pk-apply").click();
    await flush();
    expect($(".lib-said").textContent).toBe("That change didn't save. Try again.");
    expect(document.querySelectorAll(".pk-card.is-ticked")).toHaveLength(1);
    api.addTagsTo = works;
    $<HTMLButtonElement>(".pk-apply").click();
    await flush();
    expect(works).toHaveBeenCalledWith(["a", "b", "c"], [NEW]);
    expect($(".inbox-dock .picker")).toBeNull();
  });

  it("bulk Details refuses a source that is no web address, and can clear a field with several values", async () => {
    const { api } = setup([ref("a", { creator: "Ada", note: "x" }), ref("b", { creator: "Bo", note: "y" })]);
    click("a");
    click("b", { shiftKey: true });
    act("details").click();
    const f = (k: string) => $<HTMLInputElement>(`.details [name="${k}"]`);
    const save = () => $<HTMLButtonElement>(".details [data-save]").click();
    f("sourceUrl").value = "javascript:alert(1)";
    save();
    expect($(".dt-err").textContent).toBe("A source is a web address, starting with https or http.");
    expect(document.activeElement).toBe(f("sourceUrl"));
    expect(api.setField).not.toHaveBeenCalled();
    f("sourceUrl").value = "";
    expect(document.querySelector('[data-clear="credit"]')).toBeNull(); // the same on both: emptying it is enough
    const clear = (k: string) => $<HTMLButtonElement>(`[data-clear="${k}"]`);
    clear("note").click();
    clear("creator").click();
    expect([clear("creator").getAttribute("aria-pressed"), f("creator").placeholder]).toEqual(["true", "Will be empty on all 2"]);
    clear("creator").click(); // taken back
    expect([clear("creator").getAttribute("aria-pressed"), f("creator").placeholder]).toEqual(["false", "Several values"]);
    save();
    await flush();
    expect(vi.mocked(api.setField).mock.calls).toEqual([[["a", "b"], { note: null }]]);
  });

  it("Open goes to the Reference view", () => {
    const { openReference } = setup(abc());
    click("a");
    act("open").click();
    expect(openReference).toHaveBeenCalledWith("a");
  });
});
