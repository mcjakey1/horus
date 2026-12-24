// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api, ImportResult, LibraryView, Reference, Taxonomy } from "./api";
import { askFirst } from "./confirm";
import { noticeIn } from "./importer";
import { wireIntake } from "./intake";
import { mountLibraryMenu } from "./library-menu";
import { createStore } from "./store";
import { confirmDelete } from "./views/move-tags";

const tax: Taxonomy = { operations: [], domains: [], branches: [], techniques: [], branchTechniques: [] };
const view = (root: string): LibraryView => ({ root, references: [], links: [], boards: [], warning: null, taxonomyReadOnly: false });

function setup() {
  document.body.innerHTML = `<header><button id="library-menu">Library</button></header>`;
  const api = {
    pickFolder: vi.fn(async () => "D:/B" as string | null),
    openLibrary: vi.fn(async (p: string) => view(p)),
    createLibrary: vi.fn(async (p: string) => view(p)),
    getTaxonomy: vi.fn(async () => tax),
  } as unknown as Api;
  const store = createStore(view("D:/A"), tax);
  const reset = vi.spyOn(store, "reset");
  const notice = vi.fn();
  const btn = document.querySelector<HTMLButtonElement>("#library-menu")!;
  const menu = mountLibraryMenu(btn, api, store, notice);
  const item = (k: string) => document.querySelector<HTMLButtonElement>(`[data-lib="${k}"]`)!;
  return { api, store, reset, notice, btn, menu, item };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => (document.body.innerHTML = ""));

describe("Library menu", () => {
  it("opens as a menu from its button", () => {
    const { btn, menu } = setup();
    const m = document.querySelector<HTMLElement>(".lib-menu")!;
    expect(m.hidden).toBe(true);
    btn.click();
    expect(m.hidden).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    m.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(m.hidden).toBe(true);
    menu.destroy();
  });

  it("Open library… opens the picked folder and resets the store", async () => {
    const { api, store, reset, btn, item } = setup();
    btn.click();
    item("open").click();
    await flush();
    expect(api.pickFolder).toHaveBeenCalledWith("Open a Horus library");
    expect(api.openLibrary).toHaveBeenCalledWith("D:/B");
    expect(reset).toHaveBeenCalledTimes(1);
    expect(store.root).toBe("D:/B");
  });

  it("a cancelled picker calls nothing", async () => {
    const { api, reset, btn, item } = setup();
    vi.mocked(api.pickFolder).mockResolvedValueOnce(null);
    btn.click();
    item("open").click();
    await flush();
    expect(api.openLibrary).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });

  it("a refusal shows its message and keeps the library open", async () => {
    const { api, store, reset, notice, btn, item } = setup();
    vi.mocked(api.openLibrary).mockRejectedValueOnce("Couldn't save the current library: <disk full>");
    btn.click();
    item("open").click();
    await flush();
    expect(reset).not.toHaveBeenCalled();
    expect(store.root).toBe("D:/A");
    const shown = document.createElement("div");
    shown.innerHTML = vi.mocked(notice).mock.calls[0][0];
    expect(shown.textContent).toBe("Opening “B”…"); // what the wait is for (S9-3)
    shown.innerHTML = vi.mocked(notice).mock.lastCall![0];
    expect(shown.textContent).toContain("Couldn't save the current library: <disk full>");
    expect(shown.querySelector("disk")).toBeNull();
  });

  it("New library…, with the demo box unticked, creates without the demo set", async () => {
    const { api, store, btn, item } = setup();
    vi.mocked(api.pickFolder).mockResolvedValueOnce("D:/C");
    btn.click();
    item("new").click();
    await flush();
    expect(api.pickFolder).toHaveBeenCalledWith("Choose a folder for the new library");
    const form = document.querySelector<HTMLFormElement>(".lib-new")!;
    expect(form.hidden).toBe(false);
    const demo = form.querySelector<HTMLInputElement>('input[name="demo"]')!;
    expect(demo.checked).toBe(false);
    expect(form.textContent).toContain("Start with the demo set");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(api.createLibrary).toHaveBeenCalledWith("D:/C", false);
    expect(store.root).toBe("D:/C");
  });

  it("the arrows go round it, a double-click leaves it open, and it closes once the keyboard is elsewhere (E1-2, E10-6)", () => {
    const { btn, item } = setup();
    document.body.insertAdjacentHTML("beforeend", `<button id="else">Else</button>`);
    const m = document.querySelector<HTMLElement>(".lib-menu")!;
    const key = (k: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    for (const detail of [1, 2]) btn.dispatchEvent(new MouseEvent("click", { detail, bubbles: true }));
    expect(m.hidden).toBe(false);
    expect(document.activeElement).toBe(item("open"));
    key("ArrowUp");
    expect(document.activeElement).toBe(item("new"));
    key("ArrowDown");
    expect(document.activeElement).toBe(item("open"));
    key("End");
    expect(document.activeElement).toBe(item("new"));
    document.querySelector<HTMLElement>("#else")!.focus();
    expect(m.hidden).toBe(true);
  });

  it("while a library is being made its form is off; a folder of its own inside the chosen one is told afterwards (S2-1, S9-4)", async () => {
    const { api, notice, btn, item } = setup();
    let made!: (v: LibraryView) => void;
    vi.mocked(api.pickFolder).mockResolvedValueOnce("D:/Pictures");
    vi.mocked(api.createLibrary).mockReturnValueOnce(new Promise((r) => (made = r)));
    btn.click();
    item("new").click();
    await flush();
    const form = document.querySelector<HTMLFormElement>(".lib-new")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect([form.inert, btn.disabled]).toEqual([true, true]);
    item("cancel").click(); // there is nothing to cancel any more
    expect(form.hidden).toBe(false);
    expect(document.querySelector(".lib-busy")!.textContent).toBe("Creating the library…");
    made(view("D:/Pictures/Horus Library"));
    await flush();
    await flush();
    expect(document.querySelector<HTMLElement>(".lib-menu")!.hidden).toBe(true);
    expect([form.inert, btn.disabled]).toEqual([false, false]);
    expect(vi.mocked(notice).mock.calls).toEqual([["<p>“Pictures” has other files in it, so your library is in a folder of its own inside it: “Horus Library”.</p>"]]);
  });

  it("words typed in a view are asked about, once; Keep writing keeps the library", async () => {
    const { api, store, notice, btn, item } = setup();
    document.body.insertAdjacentHTML("beforeend", `<textarea id="why"></textarea>`);
    const why = document.querySelector<HTMLTextAreaElement>("#why")!;
    const open = async () => (btn.click(), item("open").click(), await flush(), await flush());
    const answer = async (a: "yes" | "no") => (document.querySelector<HTMLElement>(`[role=alertdialog] [data-${a}]`)!.click(), await flush());
    why.value = "same light";
    await open();
    expect(document.querySelector("#ask-title")!.textContent).toBe("Open the other library without saving what you typed?");
    await answer("no");
    expect([vi.mocked(api.openLibrary).mock.calls.length, vi.mocked(notice).mock.calls.length, store.root, btn.disabled]).toEqual([0, 0, "D:/A", false]);
    await open();
    await answer("yes");
    expect([document.querySelector("[role=alertdialog]"), store.root]).toEqual([null, "D:/B"]);
  });

  it("words typed while an import is waited for are asked about too, and an open question goes with its library", async () => {
    const { api, store, notice, btn, menu } = setup();
    menu.destroy();
    let go!: () => void;
    const wait = new Promise<void>((r) => (go = r));
    mountLibraryMenu(btn, api, store, notice, { busy: () => true, thenSwitch: async (job) => (await wait, job()) });
    document.body.insertAdjacentHTML("beforeend", `<textarea id="why"></textarea>`);
    btn.click();
    document.querySelector<HTMLButtonElement>('[data-lib="open"]')!.click();
    await flush();
    document.querySelector<HTMLTextAreaElement>("#why")!.value = "same light";
    go();
    await flush();
    document.querySelector<HTMLElement>("[role=alertdialog] [data-no]")!.click();
    await flush();
    expect(vi.mocked(notice).mock.calls.map(([h]) => h)).toEqual(["<p>“B” opens when the import is done.</p>", "<p>The other library was not opened.</p>"]);
    expect(store.root).toBe("D:/A");
    document.querySelector("#why")!.remove();
    btn.click();
    const asked = askFirst({ title: "Move 30 pictures to the Trash?", body: "", ok: "Move to Trash" });
    document.querySelector<HTMLButtonElement>('[data-lib="open"]')!.click();
    await flush();
    expect(await asked).toBe(false);
    expect([store.root, document.querySelector("[role=alertdialog]")]).toEqual(["D:/B", null]);
    btn.click();
    const sure = confirmDelete(document.body, "Delete “Chiaroscuro”?", "Delete"); // the next library may have one too
    document.querySelector<HTMLButtonElement>('[data-lib="open"]')!.click();
    await flush();
    expect([await sure, document.querySelector("[role=alertdialog]")]).toEqual([false, null]);
  });

  it("while the other library opens, nothing can be typed or chosen in the one that goes", async () => {
    const { api, store, btn, item } = setup();
    document.body.insertAdjacentHTML("beforeend", `<main><textarea></textarea></main>`);
    const main = document.querySelector<HTMLElement>("main")!;
    for (const end of ["opens", "fails"]) {
      let settle!: () => void;
      vi.mocked(api.openLibrary).mockReturnValueOnce(new Promise((ok, no) => (settle = () => (end === "opens" ? ok(view("D:/B")) : no("That folder is not a Horus library.")))));
      btn.click();
      item("open").click();
      await flush();
      expect(main.inert).toBe(true);
      settle();
      await flush();
      expect([main.inert, store.root, btn.disabled]).toEqual([false, "D:/B", false]);
    }
  });

  it("a paste queued behind an import lands in the old library before a switch (I3)", async () => {
    document.body.innerHTML = `<header><button id="library-menu">Library</button></header>
      <aside id="import-notice" hidden><div data-body></div></aside>`;
    const order: string[] = [];
    const pasted = (id: string): ImportResult => ({
      report: { added: [id], duplicates: [], skipped: [] },
      change: { references: [{ id, title: id, file: "", hash: id, width: 1, height: 1, addedAt: "", tags: [], thumb256: "", thumb1024: "" } as Reference], removed: [], canUndo: true, canRedo: false },
    });
    let finish!: (r: ImportResult) => void;
    const api = {
      importBytes: vi
        .fn()
        .mockImplementationOnce(() => new Promise<ImportResult>((r) => (finish = r)))
        .mockImplementationOnce(async () => (order.push("paste p2"), pasted("p2"))),
      pickFolder: vi.fn(async () => "D:/B"),
      openLibrary: vi.fn(async (p: string) => (order.push("open"), view(p))),
      createLibrary: vi.fn(async (p: string) => (order.push("create"), view(p))),
      getTaxonomy: vi.fn(async () => tax),
      intakeBusy: vi.fn(async () => {}),
      onImportProgress: vi.fn(async () => () => {}),
      cancelImport: vi.fn(async () => {}),
    } as unknown as Api;
    const store = createStore(view("D:/A"), tax);
    const notice = noticeIn(document.body);
    const intake = wireIntake(null, document, { api, store, notice, openPicker: () => {} });
    const btn = document.querySelector<HTMLButtonElement>("#library-menu")!;
    mountLibraryMenu(btn, api, store, notice, intake);
    const png = (n: string) => new File([new Uint8Array([1])], n, { type: "image/png" });
    for (const n of ["one.png", "two.png"]) {
      const e = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", {
        value: { items: [{ kind: "file", type: "image/png", getAsFile: () => png(n) }], getData: () => "" },
      });
      document.dispatchEvent(e);
    }
    btn.click();
    document.querySelector<HTMLButtonElement>('[data-lib="open"]')!.click();
    for (let i = 0; i < 4; i++) await flush();
    expect(api.openLibrary).not.toHaveBeenCalled(); // the switch waits for the queued intake
    order.push("paste p1 done");
    finish(pasted("p1"));
    for (let i = 0; i < 6; i++) await flush();
    expect(order).toEqual(["paste p1 done", "paste p2", "open"]);
    expect(store.root).toBe("D:/B");
    intake();
  });
});
