// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import html from "../index.html?raw";
import type { Api, Change, ImportReport, ImportResult, Skip } from "./api";
import { clearOnUndo, integrityHTML, markImport, mountNotice, noPictures, noticeIn, summaryHTML } from "./importer";
import { wireIntake } from "./intake";
import { createStore } from "./store";

const tax = { operations: [], domains: [], branches: [], techniques: [], branchTechniques: [] };
const lib = { root: "C:\\lib", references: [], links: [], boards: [], warning: null, taxonomyReadOnly: false };
const text = (h: string) => {
  const d = document.createElement("div");
  d.innerHTML = h;
  return d.textContent ?? "";
};

describe("importer", () => {
  beforeEach(() => {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  });

  it("words each skip reason", () => {
    const out = text(
      summaryHTML({
        added: [],
        duplicates: [],
        skipped: [
          ["C:/lib/images", { kind: "insideLibrary" }],
          ["C:/in/a.psd", { kind: "unsupported", detail: "unrecognised file type" }],
          ["C:/in/a.blend", { kind: "unsupported", detail: "unrecognised file type" }],
        ],
      }),
    );
    expect(out).toContain("images already inside the library folder");
    expect(out).toContain("a.psd holds no picture Horus can read"); // the name says a type Horus reads (S6-4)
    expect(out).toContain("a.blend not a type Horus reads");
  });

  const many = (n: number, ext: string, skip: Skip): [string, Skip][] => Array.from({ length: n }, (_, i) => [`C:/in/f${i}.${ext}`, skip]);
  const lines = (r: Partial<ImportReport>) => {
    const d = document.createElement("div");
    d.innerHTML = summaryHTML({ added: [], duplicates: [], skipped: [], ...r });
    return { d, all: [...d.querySelectorAll(".sum-lines li")].map((l) => l.textContent!) };
  };

  it("keeps the advice that says how to save the file again, and never calls such a file damaged", () => {
    const flat = "saved without a flat picture; in Photoshop turn on Maximize Compatibility and save again";
    const { d, all } = lines({
      skipped: [
        ["C:/in/a.psd", { kind: "unsupported", detail: flat }],
        ["C:/in/b.pdf", { kind: "unreadable", detail: "the PDF is protected with a password" }],
      ],
    });
    expect(all).toEqual([`1 file skipped: a.psd (${flat}).`, "1 file skipped: b.pdf (the PDF is protected with a password)."]);
    expect(d.textContent).not.toMatch(/damaged|not a type/);
  });

  it("a stored file that was gone and came back is said as that, not as a fault", () => {
    const { all } = lines({ duplicates: [["C:/in/a.png", "a"]], warnings: [["C:/in/a.png", "the library's own file was missing and is back in place"]] });
    expect(all).toEqual(["1 picture in the library had a missing or changed image file. It is right again."]);
    const kept = lines({ duplicates: [["C:/in/a.png", "a"]], warnings: [["C:/in/a.png", "the library's own file was changed and is back in place; the changed one is kept as images/abc-changed.png"]] });
    expect(kept.all).toEqual(["1 picture in the library had a missing or changed image file. It is right again. The changed file is kept beside it, with “-changed” in its name."]);
  });

  it("e12 p10: groups skipped files by reason and type, damaged ones first, and folds the list away", () => {
    const { d, all } = lines({
      skipped: [
        ...many(20, "raf", { kind: "raw", detail: "RAF" }),
        ...many(12, "xmp", { kind: "unsupported", detail: "x" }),
        ...many(2, "blend", { kind: "unsupported", detail: "x" }),
        ["C:/in/IMG_1.heic", { kind: "heic", detail: "HEIC" }],
        ["C:/in/DSC_1.nef", { kind: "rawPaired", detail: "DSC_1.jpg" }],
        ["C:/in/bad.png", { kind: "unreadable", detail: "Unrecognized critical chunk: ChunkType { type: IDAC }" }],
      ],
    });
    expect(all).toHaveLength(5);
    expect(all[0]).toBe("1 file could not be read: bad.png. It may be damaged or only partly downloaded.");
    expect(all[1]).toContain("20 camera RAW files have no preview Horus can show (20 RAF). Export JPEG or TIFF");
    expect(all[2]).toContain("1 HEIC photo skipped");
    expect(all[2]).toContain("export JPEG");
    expect(all[3]).toContain("(12 XMP, 2 BLEND)");
    expect(all[4]).toContain("the JPEG of the same shot was added");
    expect(d.textContent).not.toContain("ChunkType");
    const list = d.querySelector<HTMLDetailsElement>('details[data-keep="files"]')!;
    expect(list.open).toBe(false);
    expect(list.querySelector("summary")!.textContent).toBe("Show files");
    expect(list.querySelectorAll("li")).toHaveLength(37);
    expect(list.textContent).toContain("DSC_1.nef left out, DSC_1.jpg was added");
  });

  it("d5: a refused type names the formats that work and the way round", () => {
    const { all } = lines({ skipped: [["C:/in/logo.ai", { kind: "unsupported", detail: "x" }]] });
    expect(all[0]).toContain("export PNG or JPEG and add that");
    expect(all[0]).toContain("SVG, PDF (first page)");
    expect(document.querySelector<HTMLElement>('[data-import="folder"]')!.title).toContain("Horus reads JPEG");
  });

  it("e12: system files are counted quietly, never as skipped", () => {
    const { d, all } = lines({ added: ["a"], skipped: ["Thumbs.db", ".DS_Store", "desktop.ini"].map((f): [string, Skip] => [`C:/in/${f}`, { kind: "unsupported", detail: "x" }]) });
    expect(all).toEqual([]);
    expect(d.textContent).toBe("Added 1 to the Inbox3 system files ignored, such as Thumbs.db.");
  });

  it("e10 p8: warnings say what they mean for the picture", () => {
    const { all } = lines({ added: ["a", "b", "c"], warnings: [
      ["C:/in/cut.jpg", "the file ends early: truncated scan"],
      ["C:/in/grey.jpg", "ICC profile is not an RGB profile; colours left unconverted"],
      ["C:/in/tag.jpg", "could not read ICC profile: unexpected end of file"],
      ["C:/in/turn.jpg", "could not read EXIF orientation: truncated"],
      ["C:/in/odd.jpg", "something <new>"],
    ] });
    expect(all).toHaveLength(4);
    expect(all[0]).toContain("2 pictures show approximate colours and tones");
    expect(all[1]).toContain("1 picture may be turned the wrong way: turn.jpg.");
    expect(all[2]).toContain("1 picture looks cut off, so part of it is missing: cut.jpg.");
    expect(all[3]).toBe("1 picture added with a warning: odd.jpg (something <new>).");
  });

  it("a library with everything in the Trash is not called new", () => {
    const words = (n: number) => noPictures({ trash: { length: n } } as Parameters<typeof noPictures>[0]);
    expect([0, 1, 4].map((n) => words(n).split(".")[0])).toEqual(["No pictures yet", "The only picture is in the Trash", "All 4 pictures are in the Trash"]);
  });

  it("e4: pictures that came back from the Trash are reported", () => {
    const { d } = lines({ restored: ["a", "b"] });
    expect(d.textContent).toBe("2 pictures were in the Trash and are back, with tags, notes and board places.");
  });

  it("hands the import's change to the hook and never reopens the library (B4)", async () => {
    const change: Change = { references: [], removed: [], canUndo: true, canRedo: false };
    const result: ImportResult = { report: { added: ["d"], duplicates: [], skipped: [] }, change };
    const api = {
      pickImages: vi.fn(async () => ["C:/in/x.jpg"]),
      importPaths: vi.fn(async () => result),
      openLibrary: vi.fn(),
      intakeBusy: vi.fn(async () => {}),
      onImportProgress: vi.fn(async () => () => {}),
    } as unknown as Api;
    const store = createStore(lib, tax);
    const onChange = vi.spyOn(store, "apply");
    const off = wireIntake(null, document, { api, store, notice: mountNotice(document.body), openPicker: () => {} });
    // Design review F9: "Add", as in the Inbox.
    expect([...document.querySelectorAll("[data-import]")].map((b) => b.textContent)).toEqual(["Add images…", "Add folder…"]);
    document.querySelector<HTMLButtonElement>('[data-import="files"]')!.click();
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(change));
    expect(api.importPaths).toHaveBeenCalledWith(["C:/in/x.jpg"]);
    expect(api.openLibrary).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.querySelector("#import-notice")!.textContent).toContain("Added 1 to the Inbox"));
    off();
  });

  it("shows Importing N of M with a Cancel button, and says what a cancel left out (D15)", async () => {
    let progress!: (p: { done: number; total: number }) => void;
    let finish!: (r: ImportResult) => void;
    const unlisten = vi.fn();
    const api = {
      pickImages: vi.fn(async () => ["C:/in/folder"]),
      importPaths: vi.fn(() => new Promise<ImportResult>((r) => (finish = r))),
      onImportProgress: vi.fn(async (cb: typeof progress) => ((progress = cb), unlisten)),
      cancelImport: vi.fn(async () => {}),
      intakeBusy: vi.fn(async () => {}),
    } as unknown as Api;
    const off = wireIntake(null, document, { api, store: createStore(lib, tax), notice: mountNotice(document.body), openPicker: () => {} });
    document.querySelector<HTMLButtonElement>('[data-import="files"]')!.click();
    const notice = document.querySelector<HTMLElement>("#import-notice")!;
    await vi.waitFor(() => expect(api.importPaths).toHaveBeenCalled());
    expect(notice.textContent).toContain("Importing…");
    progress({ done: 2, total: 5 });
    expect(notice.querySelector("[data-progress]")!.textContent).toBe("Importing 2 of 5");
    // e11: dismissing the card leaves the progress and Cancel in the status bar.
    document.querySelector<HTMLButtonElement>("#import-dismiss")!.click();
    expect(notice.hidden).toBe(true);
    const slot = document.querySelector<HTMLElement>(".status [data-progress-slot]")!;
    expect(slot.textContent).toContain("Importing 2 of 5");
    noticeIn(document)("<p>Something else</p>");
    progress({ done: 3, total: 5 });
    expect(slot.textContent).toContain("Importing 3 of 5");
    const cancel = slot.querySelector<HTMLButtonElement>("[data-cancel]")!;
    cancel.click();
    expect(api.cancelImport).toHaveBeenCalledTimes(1);
    expect(cancel.disabled).toBe(true);
    finish({ report: { added: ["a", "b"], duplicates: [], skipped: [], cancelled: true, left: 3 }, change: { references: [], removed: [], canUndo: true, canRedo: false } });
    await vi.waitFor(() => expect(notice.textContent).toContain("Added 2 to the Inbox"));
    expect(notice.textContent).toContain("Cancelled: 3 files were not imported");
    expect(notice.querySelector("[data-cancel]")).toBeNull();
    expect(slot.childNodes).toHaveLength(0);
    expect(unlisten).toHaveBeenCalled();
    off();
  });
});

describe("an import notice after an undo (D9)", () => {
  beforeEach(() => {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  });
  const undo = (removed: string[]) => ({ references: [], removed, canUndo: false, canRedo: true });

  it("goes when an undo removes what it reported, and stays for anything else", () => {
    const store = createStore(lib, tax);
    const off = clearOnUndo(document, store);
    const notice = document.querySelector<HTMLElement>("#import-notice")!;
    noticeIn(document)("<p>Added 2 to the Inbox</p>");
    markImport(document, ["a", "b"]);
    store.apply(undo(["z"])); // something else
    expect(notice.hidden).toBe(false);
    store.apply(undo(["b"]));
    expect(notice.hidden).toBe(true);
    // A Find similar failure is not an import's: an undo never clears it.
    noticeIn(document)("<p>Find similar couldn't start.</p><button data-open-settings>Open Settings</button>");
    store.apply(undo(["a"]));
    expect(notice.hidden).toBe(false);
    off();
  });
});

describe("Dismiss, with a note typed", () => {
  const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  it("asks before it drops the words, and leaves a text that came meanwhile", async () => {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    const say = mountNotice(document.body), notice = $("#import-notice");
    const typed = () => {
      say(`<p>Added 2</p><form data-intake-note><input name="note" type="text"></form>`);
      $<HTMLInputElement>("[data-intake-note] input").value = "hands";
      $("#import-dismiss").click();
    };
    typed();
    $("[role=alertdialog] [data-no]").click();
    await tick();
    expect([notice.hidden, $<HTMLInputElement>("[data-intake-note] input").value]).toEqual([false, "hands"]);
    $("#import-dismiss").click();
    $("[role=alertdialog] [data-yes]").click();
    await tick();
    expect(notice.hidden).toBe(true);
    typed();
    say("<p>Couldn't export.</p>");
    $("[role=alertdialog] [data-yes]").click();
    await tick();
    expect([notice.hidden, notice.querySelector("[data-body]")!.textContent]).toEqual([false, "Couldn't export."]);
  });
});

describe("integrityHTML (Plan 6 Task 2)", () => {
  const base = { sweptTmp: [], missingOriginals: [], missingThumbs: [], orphans: [], taxonomyBackupInvalid: false };
  it("says nothing for housekeeping only", () => {
    expect(integrityHTML(null)).toBe("");
    expect(integrityHTML({ ...base, sweptTmp: ["x.tmp"], missingThumbs: ["a"] })).toBe("");
  });
  it("counts in singular and plural, with one action each", () => {
    const one = integrityHTML({ ...base, orphans: ["o"], missingOriginals: ["m"] });
    expect(one).toContain("1 image file isn't in the library. ");
    expect(one).toContain(">Add it to the Inbox<");
    expect(one).toContain("1 reference is missing its image file.");
    expect(one).toContain("data-recover");
    expect(one).toContain("data-show-missing");
    const many = integrityHTML({ ...base, orphans: ["o", "p"], missingOriginals: ["m", "n"], taxonomyBackupInvalid: true });
    expect(many).toContain("2 image files aren't in the library. ");
    expect(many).toContain(">Add them to the Inbox<");
    expect(many).toContain("2 references are missing their image files.");
    expect(many).toContain("taxonomy.bak.json");
  });
});

