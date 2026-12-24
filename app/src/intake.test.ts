// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { Api, Change, DupGroup, ImportReport, ImportResult, Reference, Tag, Taxonomy } from "./api";
import { noticeIn } from "./importer";
import { dupRows, folderOf, wireIntake } from "./intake";
import { createStore, type Store } from "./store";
import { presetFrom } from "./tagging/model";
import type { PickerOpts } from "./tagging/picker";

const tax: Taxonomy = { operations: [], domains: [], branches: [], techniques: [], branchTechniques: [] };
const full = (id: string): Tag => ({ id, operationId: "differentiate", techniqueId: "chiaroscuro", branchId: "differentiate.feature", suggested: false });
const ref = (id: string, extra: Partial<Reference> = {}): Reference => ({
  id,
  title: `Plate ${id}`,
  file: `images/${id}.jpg`,
  hash: id,
  width: 1,
  height: 1,
  addedAt: "2026-11-25T00:00:00Z",
  tags: [],
  thumb256: "",
  thumb1024: "",
  ...extra,
});
const change = (refs: Reference[]): Change => ({ references: refs, removed: [], canUndo: true, canRedo: false });
const result = (report: Partial<ImportReport>, refs: Reference[] = []): ImportResult => ({
  report: { added: [], duplicates: [], skipped: [], ...report },
  change: change(refs),
});
const R1 = ref("r1", { tags: [full("t1")] });
const E = ref("e"); // an existing reference with no note and no source

type DropCb = (e: { payload: { type: string; paths?: string[]; position?: { x: number; y: number } } }) => void;

let api: Api;
let store: Store;
let drop: DropCb;
let openPicker: Mock<(o: PickerOpts) => void>;
let show: Mock<(id: string) => void>;
let review: Mock<(g: DupGroup[]) => void>;
let off = () => {};
const body = () => document.querySelector<HTMLElement>("#import-notice [data-body]")!;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.body.innerHTML = `<div id="plate" data-ref-drop="r1"></div><input id="field" type="text">
    <button data-intake="files">Add images…</button><button data-intake="folder">Add folder…</button>
    <aside id="import-notice" hidden><div data-body></div><button id="import-dismiss">Dismiss</button></aside>`;
  api = {
    importPaths: vi.fn(async () => result({ added: ["n1", "n2"] }, [ref("n1"), ref("n2")])),
    onImportProgress: vi.fn(async () => () => {}),
    cancelImport: vi.fn(async () => {}),
    importBytes: vi.fn(async () => result({ added: ["p1"] }, [ref("p1")])),
    setField: vi.fn(async () => change([])),
    pickImages: vi.fn(async () => ["C:/in/a.jpg", "C:/in/b.jpg"]),
    pickFolder: vi.fn(async () => "C:/in" as string | null),
    intakeBusy: vi.fn(async () => {}),
  } as unknown as Api;
  store = createStore({ root: "C:\\lib", references: [R1, E], links: [], boards: [], warning: null, taxonomyReadOnly: false }, tax);
  openPicker = vi.fn<(o: PickerOpts) => void>();
  show = vi.fn<(id: string) => void>();
  review = vi.fn<(g: DupGroup[]) => void>();
  const win = { onDragDropEvent: vi.fn((cb: DropCb) => ((drop = cb), Promise.resolve(() => {}))) };
  document.elementFromPoint = vi.fn(() => document.body);
  off = wireIntake(win, document, { api, store, openPicker, notice: noticeIn(document.body), show, review });
});
afterEach(() => {
  off();
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
});

const dropAt = (x: number, y: number, paths = ["C:/in/a.jpg", "C:/in/b.jpg"]) =>
  drop({ payload: { type: "drop", paths, position: { x, y } } });

function paste(target: EventTarget, items: { type: string; file?: File }[], data: Record<string, string> = {}) {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", {
    value: {
      items: items.map((i) => ({ kind: i.file ? "file" : "string", type: i.type, getAsFile: () => i.file ?? null })),
      getData: (t: string) => data[t] ?? "",
    },
  });
  target.dispatchEvent(e);
  return e;
}

describe("intake", () => {
  it("a drop of 2 paths imports once and applies the change", async () => {
    dropAt(10, 10);
    await flush();
    expect(api.importPaths).toHaveBeenCalledTimes(1);
    expect(api.importPaths).toHaveBeenCalledWith(["C:/in/a.jpg", "C:/in/b.jpg"]);
    expect(store.refs.has("n1") && store.refs.has("n2")).toBe(true);
    expect(body().textContent).toContain("Added 2 to the Inbox");
    expect(openPicker).not.toHaveBeenCalled();
  });

  it("drop_position_scaled: physical pixels are divided by devicePixelRatio", async () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    dropAt(400, 300);
    await flush();
    expect(document.elementFromPoint).toHaveBeenCalledWith(200, 150);
  });

  it("a drop on a reference's plate opens the picker with its techniques (Tag like this)", async () => {
    vi.mocked(document.elementFromPoint).mockReturnValue(document.getElementById("plate"));
    vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"] }, [ref("n1")]));
    dropAt(10, 10, ["C:/in/a.jpg"]);
    await flush();
    expect(openPicker).toHaveBeenCalledWith({ refId: "n1", preset: presetFrom(R1) });
  });

  it("a drop whose point hits a region box inside the specimen still finds its reference (Task 12 item 4)", async () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<figure id="specimen" data-ref-drop="r1"><div id="plate2"></div><div id="boxes"><div class="box is-whole"></div></div></figure>`,
    );
    vi.mocked(document.elementFromPoint).mockReturnValue(document.querySelector("#boxes .box"));
    vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"] }, [ref("n1")]));
    dropAt(10, 10, ["C:/in/a.jpg"]);
    await flush();
    expect(openPicker).toHaveBeenCalledWith({ refId: "n1", preset: presetFrom(R1) });
  });

  it("enter, over and leave are not drops", async () => {
    drop({ payload: { type: "over", position: { x: 1, y: 1 } } });
    drop({ payload: { type: "leave" } });
    await flush();
    expect(api.importPaths).not.toHaveBeenCalled();
  });

  it("Cancel during the first file of a two-image paste stops the second (D15, AGY #2)", async () => {
    let first!: (r: ImportResult) => void;
    vi.mocked(api.importBytes).mockImplementationOnce(() => new Promise<ImportResult>((r) => (first = r)));
    const png = (n: string) => new File([new Uint8Array([1])], n, { type: "image/png" });
    paste(document.body, [{ type: "image/png", file: png("a.png") }, { type: "image/png", file: png("b.png") }]);
    await flush();
    await flush();
    expect(api.importBytes).toHaveBeenCalledTimes(1);
    document.querySelector<HTMLButtonElement>("#import-notice [data-cancel]")!.click();
    expect(api.cancelImport).toHaveBeenCalledTimes(1);
    first(result({ added: ["p1"] }, [ref("p1")])); // the one-file step finished before it saw the cancel
    await flush();
    await flush();
    expect(api.importBytes).toHaveBeenCalledTimes(1); // b.png never starts
    expect(document.querySelector("#import-notice")!.textContent).toContain("Cancelled: the rest was not imported");
  });

  it("a PNG paste carries the source URL from its text/html", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
    const e = paste(document.body, [{ type: "image/png", file }, { type: "text/html" }], {
      "text/html": `<meta charset="utf-8"><img src="https://ex.org/a.png" alt="">`,
    });
    expect(e.defaultPrevented).toBe(true);
    await flush();
    await flush();
    expect(api.importBytes).toHaveBeenCalledTimes(1);
    const [name, bytes, meta] = vi.mocked(api.importBytes).mock.calls[0];
    expect(name).toBe("a.png");
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3]);
    expect(meta).toEqual({ sourceUrl: "https://ex.org/a.png" });
    expect(store.refs.has("p1")).toBe(true);
  });

  it("a uri-list http URL is a source too; anything else is not", async () => {
    const file = new File([new Uint8Array([1])], "", { type: "image/png" });
    paste(document.body, [{ type: "image/png", file }], { "text/uri-list": "# comment\r\nhttps://ex.org/b.png" });
    await flush();
    await flush();
    expect(vi.mocked(api.importBytes).mock.calls[0]).toEqual(["b.png", expect.any(Uint8Array), { sourceUrl: "https://ex.org/b.png" }]); // its address names it (S5-3)
    paste(document.body, [{ type: "image/png", file }], { "text/html": `<img src="javascript:alert(1)">` });
    await flush();
    await flush();
    expect(vi.mocked(api.importBytes).mock.calls[1][2]).toEqual({});
  });

  it("two pastes back to back both import, in order, the second after the first (fix round 1, I2)", async () => {
    let finish!: (r: ImportResult) => void;
    vi.mocked(api.importBytes)
      .mockImplementationOnce(() => new Promise<ImportResult>((r) => (finish = r)))
      .mockResolvedValueOnce(result({ added: ["p2"] }, [ref("p2")]));
    const png = (n: string) => new File([new Uint8Array([1])], n, { type: "image/png" });
    expect(paste(document.body, [{ type: "image/png", file: png("one.png") }]).defaultPrevented).toBe(true);
    expect(paste(document.body, [{ type: "image/png", file: png("two.png") }]).defaultPrevented).toBe(true);
    for (let i = 0; i < 4; i++) await flush();
    expect(vi.mocked(api.importBytes).mock.calls.map((c) => c[0])).toEqual(["one.png"]); // the second waits
    finish(result({ added: ["p1"] }, [ref("p1")]));
    for (let i = 0; i < 4; i++) await flush();
    expect(vi.mocked(api.importBytes).mock.calls.map((c) => c[0])).toEqual(["one.png", "two.png"]);
    expect(store.refs.has("p1") && store.refs.has("p2")).toBe(true);
  });

  it("the queue tells Rust it is busy once, and idle once it drains, with no toggle between back-to-back pastes (R2)", async () => {
    let finish!: (r: ImportResult) => void;
    vi.mocked(api.importBytes)
      .mockImplementationOnce(() => new Promise<ImportResult>((r) => (finish = r)))
      .mockResolvedValueOnce(result({ added: ["p2"] }, [ref("p2")]));
    const png = (n: string) => new File([new Uint8Array([1])], n, { type: "image/png" });
    paste(document.body, [{ type: "image/png", file: png("one.png") }]);
    expect(vi.mocked(api.intakeBusy).mock.calls).toEqual([[true]]); // before the import's IPC
    paste(document.body, [{ type: "image/png", file: png("two.png") }]);
    for (let i = 0; i < 4; i++) await flush();
    expect(vi.mocked(api.intakeBusy).mock.calls).toEqual([[true]]);
    finish(result({ added: ["p1"] }, [ref("p1")]));
    for (let i = 0; i < 6; i++) await flush();
    expect(api.importBytes).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.intakeBusy).mock.calls).toEqual([[true], [false]]);
  });

  it("a failed import still drains the queue's busy flag (R2)", async () => {
    vi.mocked(api.importPaths).mockRejectedValueOnce("disk full");
    dropAt(10, 10);
    for (let i = 0; i < 4; i++) await flush();
    expect(vi.mocked(api.intakeBusy).mock.calls).toEqual([[true], [false]]);
  });

  it("a drop during a running import is queued too", async () => {
    let finish!: (r: ImportResult) => void;
    vi.mocked(api.importPaths)
      .mockImplementationOnce(() => new Promise<ImportResult>((r) => (finish = r)))
      .mockResolvedValueOnce(result({ added: ["n3"] }, [ref("n3")]));
    dropAt(1, 1, ["C:/in/a.jpg"]);
    dropAt(1, 1, ["C:/in/b.jpg"]);
    await flush();
    expect(api.importPaths).toHaveBeenCalledTimes(1);
    finish(result({ added: ["n1"] }, [ref("n1")]));
    for (let i = 0; i < 4; i++) await flush();
    expect(vi.mocked(api.importPaths).mock.calls).toEqual([[["C:/in/a.jpg"]], [["C:/in/b.jpg"]]]);
  });

  it("a paste with no image imports nothing and says so (Review Focus 5)", async () => {
    paste(document.body, [{ type: "text/plain" }], { "text/plain": "https://ex.org/a.png" });
    await flush();
    expect(api.importBytes).not.toHaveBeenCalled();
    expect(api.importPaths).not.toHaveBeenCalled();
    expect(body().textContent).toBe("Paste the image itself — Horus doesn't download from the web.");
  });

  it("a text paste into a text field stays a text paste", () => {
    const e = paste(document.getElementById("field")!, [{ type: "text/plain" }], { "text/plain": "moody" });
    expect(e.defaultPrevented).toBe(false);
    expect(document.getElementById("import-notice")!.hidden).toBe(true);
  });

  it("Add images… imports the picked files once; a cancel imports nothing", async () => {
    document.querySelector<HTMLButtonElement>('[data-intake="files"]')!.click();
    await flush();
    expect(api.importPaths).toHaveBeenCalledTimes(1);
    expect(api.importPaths).toHaveBeenCalledWith(["C:/in/a.jpg", "C:/in/b.jpg"]);
    vi.mocked(api.pickImages).mockResolvedValueOnce([]);
    document.querySelector<HTMLButtonElement>('[data-intake="files"]')!.click();
    await flush();
    expect(api.importPaths).toHaveBeenCalledTimes(1);
  });

  it("Add folder… imports the picked folder; a cancel imports nothing", async () => {
    document.querySelector<HTMLButtonElement>('[data-intake="folder"]')!.click();
    await flush();
    expect(api.pickFolder).toHaveBeenCalledWith("Add a folder of images");
    expect(api.importPaths).toHaveBeenCalledWith(["C:/in"]);
    vi.mocked(api.pickFolder).mockResolvedValueOnce(null);
    document.querySelector<HTMLButtonElement>('[data-intake="folder"]')!.click();
    await flush();
    expect(api.importPaths).toHaveBeenCalledTimes(1);
  });

  it("the note field sets the note on every new reference in one call", async () => {
    dropAt(10, 10);
    await flush();
    const form = body().querySelector<HTMLFormElement>("form[data-intake-note]")!;
    form.querySelector<HTMLInputElement>('[name="note"]')!.value = "  moody ";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(api.setField).toHaveBeenCalledTimes(1);
    expect(api.setField).toHaveBeenCalledWith(["n1", "n2"], { note: "moody" });
    expect(body().textContent).toContain("Note saved");
  });

  describe("pictures added one after the other (S4-3, S5-1, S5-2)", () => {
    const one = (id: string, more: Partial<ImportReport> = {}) => result({ added: [id], ...more }, [ref(id)]);
    const field = () => body().querySelector<HTMLInputElement>('form[data-intake-note] [name="note"]')!;
    const save = () => field().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    afterEach(() => void vi.restoreAllMocks());

    it("close together they share one notice and one note, and what the first ones said stays", async () => {
      vi.mocked(api.importPaths)
        .mockResolvedValueOnce(result({ added: ["n1", "n2"], skipped: [["C:/in/a.psd", { kind: "unsupported", detail: "x" }]] }, [ref("n1"), ref("n2")]))
        .mockResolvedValueOnce(one("n3", { duplicates: [["C:/in/e.png", "e"]] }));
      dropAt(1, 1);
      await flush();
      dropAt(1, 1);
      await flush();
      expect(body().textContent).toContain("Added 3 to the Inbox");
      expect(body().textContent).toContain("1 file skipped");
      expect(body().textContent).toContain("e is the same picture as Plate e.");
      store.apply({ ...change([]), removed: ["n3"] }); // the last import undone: the notice is about the rest
      expect(body().textContent).toContain("Added 2 to the Inbox");
      expect(document.querySelector<HTMLElement>("#import-notice")!.hidden).toBe(false);
      store.apply(change([ref("n3")]));
      field().value = "harbour";
      save();
      await flush();
      expect(api.setField).toHaveBeenCalledWith(["n1", "n2"], { note: "harbour" });
    });

    it("words typed for the pictures on show are saved with those before the next ones come", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(one("n1")).mockResolvedValueOnce(one("n2"));
      const did: string[] = [];
      vi.mocked(api.setField).mockImplementation(async (ids, patch) => (did.push(`${ids}: ${patch.note}`), change([])));
      dropAt(1, 1);
      await flush();
      field().value = "hands";
      dropAt(1, 1);
      await flush();
      await flush();
      expect(did).toEqual(["n1: hands"]);
      expect(body().textContent).toContain("Your note “hands” is saved with the pictures added before.");
      expect(body().textContent).toContain("Added 1 to the Inbox");
      expect(field().value).toBe("");
      field().value = "gulls";
      save();
      await flush();
      expect(did).toEqual(["n1: hands", "n2: gulls"]);
    });

    it("a note that can't be saved is given back in words, and the pictures still come in", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(one("n1")).mockResolvedValueOnce(one("n2"));
      vi.mocked(api.setField).mockRejectedValueOnce("the disk is full");
      dropAt(1, 1);
      await flush();
      field().value = "hands";
      dropAt(1, 1);
      await flush();
      await flush();
      expect(body().textContent).toContain("Your note “hands” was not saved: the disk is full");
      expect(store.refs.has("n2")).toBe(true);
    });

    it("later ones get a notice of their own", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(one("n1")).mockResolvedValueOnce(one("n2"));
      const now = vi.spyOn(Date, "now");
      now.mockReturnValue(1_000_000);
      dropAt(1, 1);
      await flush();
      now.mockReturnValue(1_016_000);
      dropAt(1, 1);
      await flush();
      expect(body().textContent).toContain("Added 1 to the Inbox");
    });
  });

  describe("words typed in the note are never lost, and never take another note's place", () => {
    const field = () => document.querySelector<HTMLInputElement>("#import-notice form[data-intake-note] [name=note]");
    const save = () => field()!.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    const say = (h: string) => noticeIn(document.body)(h);
    const undone = (id: string): Change => ({ ...change([]), removed: [id] });

    it("a picture that got a note of its own keeps it, and the notice says so", async () => {
      dropAt(1, 1);
      await flush();
      store.apply(change([ref("n1", { note: "for the harbour" })]));
      field()!.value = "moody";
      save();
      await flush();
      expect(api.setField).toHaveBeenCalledWith(["n2"], { note: "moody" });
      expect(body().textContent).toContain("Note saved: “moody”. 1 picture kept the note it had.");
    });

    it("with a note on every picture nothing is saved, and the words stay", async () => {
      dropAt(1, 1);
      await flush();
      store.apply(change([ref("n1", { note: "a" }), ref("n2", { note: "b" })]));
      field()!.value = "moody";
      save();
      await flush();
      expect(api.setField).not.toHaveBeenCalled();
      expect(body().textContent).toContain("Your note “moody” was not saved: the pictures have notes already");
      expect([field()!.value, body().textContent!.includes("Added 2 to the Inbox")]).toEqual(["moody", true]);
    });

    it("another notice leaves them, the caret too; saved from there, only the field goes", async () => {
      dropAt(1, 1);
      await flush();
      field()!.focus();
      field()!.value = "gulls at dusk";
      field()!.setSelectionRange(5, 5);
      say("<p>Exported 3 pictures.</p>");
      expect([field()!.value, document.activeElement === field(), field()!.selectionStart]).toEqual(["gulls at dusk", true, 5]);
      save();
      await flush();
      expect(api.setField).toHaveBeenCalledWith(["n1", "n2"], { note: "gulls at dusk" });
      expect(body().textContent).toBe("Exported 3 pictures.Note saved: “gulls at dusk”");
      say("<p>Something else.</p>");
      expect(body().textContent).toBe("Something else."); // nothing typed: nothing stays
    });

    it("an undo that takes the pictures back takes the words with them", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"] }, [ref("n1")]));
      dropAt(1, 1);
      await flush();
      field()!.value = "moody";
      store.apply(undone("n1"));
      expect(document.querySelector<HTMLElement>("#import-notice")!.hidden).toBe(true);
      say("<p>Something else.</p>");
      expect(field()).toBeNull();
    });

    it("typed below another notice while the next pictures come, they are saved with the first ones", async () => {
      dropAt(1, 1);
      await flush();
      let finish!: (r: ImportResult) => void;
      vi.mocked(api.importPaths).mockReturnValueOnce(new Promise((r) => (finish = r)));
      dropAt(1, 1);
      await flush();
      field()!.value = "hands";
      say("<p>Couldn't undo.</p>");
      finish(result({ added: ["n3"] }, [ref("n3")]));
      await flush();
      expect(api.setField).toHaveBeenCalledWith(["n1", "n2"], { note: "hands" });
      expect(body().textContent).toContain("Your note “hands” is saved with the pictures added before.");
      expect(body().textContent).toContain("Added 1 to the Inbox");
    });

    it("with more pictures in the queue they stay in their field, where a close sees them, until it is their turn", async () => {
      dropAt(1, 1);
      await flush();
      let finish!: (r: ImportResult) => void;
      vi.mocked(api.importPaths).mockReturnValueOnce(new Promise((r) => (finish = r)));
      dropAt(1, 1);
      await flush();
      field()!.value = "hands";
      vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n4"] }, [ref("n4")]));
      dropAt(1, 1);
      await flush();
      expect([field()!.value, vi.mocked(api.setField).mock.calls.length]).toEqual(["hands", 0]);
      finish(result({ added: ["n3"] }, [ref("n3")]));
      for (let i = 0; i < 3; i++) await flush();
      expect(vi.mocked(api.setField).mock.calls).toEqual([[["n1", "n2", "n3"], { note: "hands" }]]);
      expect(body().textContent).toContain("Your note “hands” is saved with the pictures added before.");
    });

    it("a save failure stays in sight when the next import has nothing to save", async () => {
      say("<p data-save-failed>Couldn't save your last changes: the disk is full.</p>");
      vi.mocked(api.importPaths).mockResolvedValueOnce(result({ duplicates: [["C:/in/e.png", "e"]] }));
      dropAt(1, 1);
      await flush();
      expect(body().firstElementChild!.textContent).toBe("Couldn't save your last changes: the disk is full.");
      expect(body().textContent).toContain("e is the same picture as Plate e.");
    });

    it("before another library opens they are saved, during the wait too; what the import said stays when it can't open", async () => {
      dropAt(1, 1);
      await flush();
      let finish!: (r: ImportResult) => void;
      vi.mocked(api.importPaths).mockReturnValueOnce(new Promise((r) => (finish = r)));
      dropAt(1, 1);
      await flush();
      field()!.value = "hands";
      const did: string[] = [];
      vi.mocked(api.setField).mockImplementation(async (ids, patch) => (did.push(`${ids}: ${patch.note}`), change([])));
      const job = vi.fn(async () => (did.push("open"), say("<p>That folder is not a Horus library.</p>")));
      const switched = off as unknown as { thenSwitch(job: () => Promise<void>): Promise<void> };
      const all = switched.thenSwitch(job);
      await flush();
      expect(field()!.value).toBe("hands"); // not saved yet: a close must see them
      finish(result({ added: ["n3"] }, [ref("n3")]));
      await all;
      expect(did).toEqual(["n1,n2,n3: hands", "open"]);
      expect(body().textContent).toContain("That folder is not a Horus library.Your note “hands” is saved with the pictures added before.The import into “lib” is done:Added 1 to the Inbox");
    });

    it("words copied from Word or Excel, which copy a picture of them too, go into the field", async () => {
      const png = new File([new Uint8Array([1])], "x.png", { type: "image/png" });
      const into = (el: HTMLElement) => paste(el, [{ type: "text/plain" }, { type: "image/png", file: png }], { "text/plain": "B2" });
      expect(into(document.getElementById("field")!).defaultPrevented).toBe(false);
      await flush();
      expect(api.importBytes).not.toHaveBeenCalled();
      expect(into(document.body).defaultPrevented).toBe(true);
    });
  });

  it("a copied picture is named after what its page says of it, or else its address (S5-3)", async () => {
    const png = (name: string) => new File([new Uint8Array([1])], name, { type: "image/png" });
    const named = async (name: string, tag = "") => {
      paste(document.body, [{ type: "image/png", file: png(name) }], tag ? { "text/html": tag } : {});
      await flush();
      await flush();
      return vi.mocked(api.importBytes).mock.lastCall![0];
    };
    expect(await named("image.png", `<img src="https://ex.org/a/two%20hands.jpg?w=2" alt="Two hands: study">`)).toBe("Two hands study.png");
    expect(await named("image.png", `<img src="https://ex.org/a/two%20hands.jpg?w=2">`)).toBe("two hands.png");
    expect(await named("image.png")).toBe("image.png");
    expect(await named("gulls.png", `<img src="https://ex.org/x.jpg" alt="Harbour">`)).toBe("gulls.png");
  });

  it("the status bar's buttons go through the same queue and get the same note field", async () => {
    document.body.insertAdjacentHTML("beforeend", `<button data-import="files">Add images…</button>`);
    document.querySelector<HTMLButtonElement>('[data-import="files"]')!.click();
    await flush();
    await flush();
    expect(api.importPaths).toHaveBeenCalledWith(["C:/in/a.jpg", "C:/in/b.jpg"]);
    expect(body().querySelector("form[data-intake-note]")).not.toBeNull();
  });

  it("duplicates: Show opens the existing one; Merge fills only its empty fields, in one call", async () => {
    vi.mocked(api.importBytes).mockResolvedValueOnce(result({ added: ["p1"], duplicates: [["pasted.png", "e"]] }, [ref("p1")]));
    const file = new File([new Uint8Array([1])], "x.png", { type: "image/png" });
    paste(document.body, [{ type: "image/png", file }], { "text/uri-list": "https://ex.org/x.png" });
    await flush();
    await flush();
    expect(body().textContent).toContain("pasted is the same picture as Plate e.");
    body().querySelector<HTMLButtonElement>('[data-dup-show="e"]')!.click();
    expect(show).toHaveBeenCalledWith("e");
    expect(body().querySelector('[data-dup-merge="e"]')).not.toBeNull(); // the paste carried a sourceUrl
    // a note saved afterwards is intake metadata too, so Merge now fills both
    const form = body().querySelector<HTMLFormElement>("form[data-intake-note]")!;
    form.querySelector<HTMLInputElement>('[name="note"]')!.value = "moody";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    vi.mocked(api.setField).mockResolvedValueOnce(change([ref("e", { note: "moody", sourceUrl: "https://ex.org/x.png" })]));
    body().querySelector<HTMLButtonElement>('[data-dup-merge="e"]')!.click();
    await flush();
    expect(vi.mocked(api.setField).mock.lastCall).toEqual([["e"], { note: "moody", sourceUrl: "https://ex.org/x.png" }]);
    expect(api.setField).toHaveBeenCalledTimes(2);
    expect(body().querySelector('[data-dup-merge="e"]')).toBeNull(); // nothing left to fill
  });

  describe("s1: repeated pictures", () => {
    const two = () => result({ added: ["n1"], duplicates: [["C:/in/Seq/sq010/sh0080.png", "e"], ["C:/in/Seq/sh0090.png", "e"]] }, [ref("n1")]);
    const again = (k: string) => body().querySelector<HTMLButtonElement>(`[data-dup-again="${k}"]`)!;

    it("names both pictures, and Add anyway keeps the file's own name and folder", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(two());
      api.addRepeats = vi.fn(async () => change([ref("e-2", { title: "sh0080" })]));
      dropAt(1, 1, ["C:/in/Seq"]);
      await flush();
      expect(body().textContent).toContain("sh0080 is the same picture as Plate e.");
      expect(body().textContent).toContain("sh0090 is the same picture as Plate e.");
      again("0").focus();
      again("0").click();
      await flush();
      expect(api.addRepeats).toHaveBeenCalledWith([{ refId: "e", title: "sh0080", folder: "Seq/sq010" }]);
      expect(store.refs.has("e-2")).toBe(true);
      expect(again("0")).toBeNull();
      expect(body().textContent).toContain("sh0080 is the same picture as Plate e, and is now in the Inbox on its own.");
      expect(document.activeElement).toBe(again("1")); // the keyboard goes on to the next one
      store.apply({ ...change([]), removed: ["e-2"] }); // undone: offered again
      expect(again("0")).not.toBeNull();
    });

    it("Add all anyway is one call", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(two());
      api.addRepeats = vi.fn(async () => change([ref("e-2"), ref("e-3")]));
      dropAt(1, 1, ["C:/in/Seq"]);
      await flush();
      again("all").click();
      await flush();
      expect(api.addRepeats).toHaveBeenCalledTimes(1);
      expect(vi.mocked(api.addRepeats).mock.calls[0][0]).toHaveLength(2);
      expect(body().querySelector("[data-dup-again]")).toBeNull();
    });

    it("a double-click on Add anyway adds once; after a refusal it can be tried again", async () => {
      vi.mocked(api.importPaths).mockResolvedValueOnce(two());
      api.addRepeats = vi.fn(async () => Promise.reject("os error 5"));
      dropAt(1, 1, ["C:/in/Seq"]);
      await flush();
      again("0").click();
      again("0").click();
      expect(api.addRepeats).toHaveBeenCalledTimes(1);
      await flush();
      vi.mocked(api.importPaths).mockResolvedValueOnce(two());
      dropAt(1, 1, ["C:/in/Seq"]);
      await flush();
      again("0").click();
      expect(api.addRepeats).toHaveBeenCalledTimes(2);
    });

    it("folderOf: the picked folder's name leads; a file picked by itself has none", () => {
      expect(folderOf("C:\\in\\Harbour\\night\\a.jpg", ["C:\\in\\Harbour\\"])).toBe("Harbour/night");
      expect(folderOf("C:/in/a.jpg", ["C:/in/a.jpg"])).toBeUndefined();
      expect(folderOf("D:/a.jpg", ["D:/"])).toBeUndefined();
    });
  });

  it("p12: look-alikes and pictures back from the Trash reach the notice, and Review opens them", async () => {
    vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"], similar: [["n1", "e"]], restored: ["r1"] }, [ref("n1")]));
    dropAt(1, 1);
    await flush();
    expect(body().textContent).toContain("Plate n1 is the same picture as Plate e, in a different file. Both were kept.");
    expect(body().textContent).toContain("1 picture was in the Trash and is back");
    body().querySelector<HTMLButtonElement>("[data-review-similar]")!.click();
    expect(review).toHaveBeenCalledWith([{ ids: ["n1", "e"], certainty: "same" }]);
  });

  it("under Show only this board a picture of another one is not named, shown or merged into (P10-6)", async () => {
    store.boards = [{ id: "h", name: "Harbour", referenceIds: ["r1"] }];
    store.setScope("h");
    const twice: [string, string][] = [["C:/in/a.jpg", "e"], ["C:/in/b.jpg", "r1"], ["C:/in/c.jpg", "n1"]];
    vi.mocked(api.importBytes).mockResolvedValueOnce(result({ added: ["n1"], similar: [["n1", "e"]], duplicates: twice }, [ref("n1")]));
    paste(document.body, [{ type: "image/png", file: new File([new Uint8Array([1])], "x.png", { type: "image/png" }) }], { "text/uri-list": "https://ex.org/x.png" });
    await flush();
    await flush();
    const rows = () => [...body().querySelectorAll(".intake-dups li")].map((li) => li.textContent);
    expect(rows()).toEqual([
      "a is the same picture as one that is not on this board. Add anyway",
      "b is the same picture as Plate r1. Add anyway Show Merge",
      "c is the same picture as Plate n1. Add anyway Show Merge", // added just now
    ]);
    expect(body().innerHTML).not.toContain("Plate e");
    store.setScope(null);
    expect(rows()[0]).toBe("a is the same picture as Plate e. Add anyway Show Merge");
    expect(body().textContent).toContain("Plate n1 is the same picture as Plate e, in a different file.");
  });

  it("two files with one name are told apart by their type, in both kinds of row", async () => {
    store.apply(change([ref("e", { title: "sky", file: "images/e.hdr" })]));
    const twin = ref("n1", { title: "sky", file: "images/n1.exr" });
    vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"], similar: [["n1", "e"]], duplicates: [["C:/in/sky.tif", "e"], ["C:/in/sky.hdr", "e"]] }, [twin]));
    dropAt(1, 1);
    await flush();
    expect(body().textContent).toContain("sky (EXR) is the same picture as sky (HDR), in a different file.");
    expect(body().textContent).toContain("sky (TIF) is the same picture as sky (HDR).");
    expect(body().textContent).toContain("sky is the same picture as sky."); // one type: nothing to tell apart
  });

  it("e12: Show files stays open when the notice is written again", async () => {
    vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"], skipped: [["C:/in/x.ai", { kind: "unsupported", detail: "" }]] }, [ref("n1")]));
    dropAt(1, 1);
    await flush();
    const list = () => body().querySelector<HTMLDetailsElement>('[data-keep="files"]')!;
    list().open = true;
    const form = body().querySelector<HTMLFormElement>("form[data-intake-note]")!;
    form.querySelector<HTMLInputElement>('[name="note"]')!.value = "x";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(body().textContent).toContain("Note saved");
    expect(list().open).toBe(true);
  });

  it("typed_text_is_text: a typed note and a returned title render as text", async () => {
    delete (window as { __xss?: number }).__xss;
    store.apply(change([ref("e", { title: "<b>t</b>" })]));
    vi.mocked(api.importPaths).mockResolvedValueOnce(result({ added: ["n1"], duplicates: [["C:/in/b.jpg", "e"]] }, [ref("n1")]));
    dropAt(10, 10);
    await flush();
    expect(body().textContent).toContain("b is the same picture as <b>t</b>");
    const note = `<img src=x onerror="window.__xss=1">`;
    const form = body().querySelector<HTMLFormElement>("form[data-intake-note]")!;
    form.querySelector<HTMLInputElement>('[name="note"]')!.value = note;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(body().textContent).toContain(note);
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(body().querySelector("b")).toBeNull();
    expect((window as { __xss?: number }).__xss).toBeUndefined();
  });

  it("after a library switch, the old notice's buttons do nothing", async () => {
    dropAt(10, 10);
    await flush();
    const form = body().querySelector<HTMLFormElement>("form[data-intake-note]")!;
    store.reset({ root: "D:\\other", references: [], links: [], boards: [], warning: null, taxonomyReadOnly: false }, tax);
    form.querySelector<HTMLInputElement>('[name="note"]')!.value = "moody";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(api.setField).not.toHaveBeenCalled();
  });

  it("a failed import says so and changes nothing", async () => {
    vi.mocked(api.importPaths).mockRejectedValueOnce("disk <full>");
    dropAt(10, 10);
    await flush();
    expect(body().textContent).toBe("The import did not finish: disk <full>");
    expect(store.refs.size).toBe(2);
  });
});

describe("dupRows", () => {
  const rep = (id: string): ImportReport => ({ added: [], duplicates: [["C:/in/x.jpg", id]], skipped: [] });
  it("an existing reference lacking the carried sourceUrl gives merge", () => {
    expect(dupRows(rep("e"), store, [{ sourceUrl: "https://ex.org/x.png" }])).toEqual([
      { index: 0, file: "x", existingId: "e", title: "Plate e", action: "merge", fills: ["sourceUrl"], added: false },
    ]);
  });
  it("no metadata gives show", () => {
    expect(dupRows(rep("e"), store, [])).toEqual([{ index: 0, file: "x", existingId: "e", title: "Plate e", action: "show", fills: [], added: false }]);
  });
  it("both fields missing gives both fills; a filled field is never overwritten", () => {
    const meta = [{ note: "moody", sourceUrl: "https://ex.org/x.png" }];
    expect(dupRows(rep("e"), store, meta)[0].fills).toEqual(["note", "sourceUrl"]);
    store.apply(change([ref("e", { note: "mine" })]));
    expect(dupRows(rep("e"), store, meta)[0].fills).toEqual(["sourceUrl"]);
  });
});
