// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api, Change, Reference } from "../api";
import { openDetails } from "./details";

const ref: Reference = {
  id: "a", title: "Plate A", creator: "A. Painter", year: "c. 1906", credit: "Private collection",
  file: "a.jpg", hash: "a", width: 3, height: 4, addedAt: "2026-11-28T00:00:00Z", tags: [], thumb256: "a", thumb1024: "a",
};
const change = (r: Partial<Reference>): Change => ({ references: [{ ...ref, ...r }], removed: [], canUndo: true, canRedo: false });

let api: Api;
let applied: Change[];
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const field = (name: string) => $<HTMLInputElement>(`.details [name="${name}"]`);
const flush = () => new Promise((r) => setTimeout(r, 0));
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

beforeEach(() => {
  document.body.innerHTML = `<main><button id="opener">Details…</button></main>`;
  api = { setField: vi.fn(async (_ids: string[], p: Record<string, unknown>) => change(p as Partial<Reference>)) } as unknown as Api;
  applied = [];
  $("#opener").focus();
});
let dialogs: { close(): void }[] = [];
const open = () => {
  const d = openDetails(document.body, ref, api, { apply: (c) => applied.push(c) });
  dialogs.push(d);
  return d;
};
afterEach(() => {
  dialogs.forEach((d) => d.close()); // releases holdModal's document listener
  dialogs = [];
});

describe("the Details dialog (Plan 6 Task 3c)", () => {
  it("t9 d10: note and source are editable; folder and size are only read", async () => {
    dialogs.push(openDetails(document.body, { ...ref, note: "one\ntwo", sourceUrl: "https://a.example/x", folder: "Comics/<b>1</b>" }, api, { apply: (c) => applied.push(c) }));
    expect(field("note").tagName).toBe("TEXTAREA");
    expect(field("note").value).toBe("one\ntwo");
    expect(field("sourceUrl").value).toBe("https://a.example/x");
    expect($(".dt-facts").textContent).toBe("Folder: Comics/<b>1</b>Size: 3 × 4 pixels");
    field("note").value = "one\ntwo\nthree";
    field("sourceUrl").value = "";
    $<HTMLButtonElement>(".details [data-save]").click();
    await vi.waitFor(() => expect(document.querySelector(".details")).toBeNull());
    expect(api.setField).toHaveBeenCalledWith(["a"], { note: "one\ntwo\nthree", sourceUrl: null });
  });

  it("t9: only a web address is saved as a source, and what was typed stays", () => {
    open();
    for (const bad of ["javascript:alert(1)", "file:///c:/x", "a.example/x", "https://"]) {
      field("sourceUrl").value = bad;
      $<HTMLButtonElement>(".details [data-save]").click();
      expect($(".dt-err").textContent).toBe("A source is a web address, starting with https or http.");
      expect(document.activeElement).toBe(field("sourceUrl"));
      expect(field("sourceUrl").value).toBe(bad);
    }
    expect(api.setField).not.toHaveBeenCalled();
  });

  it("an old source that is no web address does not block other edits", async () => {
    dialogs.push(openDetails(document.body, { ...ref, sourceUrl: "my sketchbook" }, api, { apply: (c) => applied.push(c) }));
    field("title").value = "New";
    $<HTMLButtonElement>(".details [data-save]").click();
    await vi.waitFor(() => expect(api.setField).toHaveBeenCalledWith(["a"], { title: "New" }));
  });

  it("is a labelled modal with labelled fields, focus on Title", () => {
    open();
    const dlg = $(".details");
    expect(dlg.getAttribute("role")).toBe("dialog");
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(dlg.getAttribute("aria-labelledby")!)!.textContent).toBe("Details");
    for (const [name, label, value] of [["title", "Title", "Plate A"], ["creator", "Creator", "A. Painter"], ["year", "Year", "c. 1906"], ["credit", "Credit", "Private collection"]]) {
      const f = field(name);
      expect([...(f.labels ?? [])].map((l) => l.textContent)).toEqual([label]);
      expect(f.value).toBe(value);
    }
    expect(field("credit").tagName).toBe("TEXTAREA");
    const hint = document.getElementById(field("year").getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toBe("As the source gives it, such as c. 1906 or 1892–95.");
    expect(document.activeElement).toBe(field("title"));
    expect($("main").inert).toBe(true);
  });

  it("Enter saves only what changed, applies the change, and returns focus", async () => {
    open();
    field("title").value = "Harbour at dusk";
    field("year").value = "1906";
    key(field("title"), "Enter");
    await vi.waitFor(() => expect(document.querySelector(".details")).toBeNull());
    expect(api.setField).toHaveBeenCalledWith(["a"], { title: "Harbour at dusk", year: "1906" });
    expect(applied).toHaveLength(1);
    expect(document.activeElement).toBe($("#opener"));
    expect($("main").inert).toBe(false);
  });

  it("Save with nothing changed just closes", async () => {
    open();
    $<HTMLButtonElement>(".details [data-save]").click();
    await vi.waitFor(() => expect(document.querySelector(".details")).toBeNull());
    expect(api.setField).not.toHaveBeenCalled();
  });

  it("Esc and Cancel send nothing; Esc asks before it drops what was typed (O4-1)", async () => {
    open();
    key(field("creator"), "Escape");
    await flush();
    expect(document.querySelector(".details")).toBeNull(); // nothing typed: nothing to ask
    open();
    field("creator").value = "Someone else";
    key(field("creator"), "Escape");
    expect($("[role=alertdialog]").textContent).toContain("Throw away what you typed?");
    $<HTMLButtonElement>("[role=alertdialog] [data-no]").click();
    await flush();
    expect(field("creator").value).toBe("Someone else");
    key(field("creator"), "Escape");
    $<HTMLButtonElement>("[role=alertdialog] [data-yes]").click();
    await flush();
    expect(document.querySelector(".details")).toBeNull();
    open();
    field("creator").value = "Someone else";
    $<HTMLButtonElement>(".details [data-cancel]").click();
    expect(document.querySelector(".details")).toBeNull();
    expect(api.setField).not.toHaveBeenCalled();
  });

  it("a click on the backdrop keeps the dialog and what was typed", () => {
    open();
    field("title").value = "typed";
    $(".details").click(); // the backdrop is the dialog element itself
    expect(document.querySelector(".details")).not.toBeNull();
    expect(field("title").value).toBe("typed");
  });

  it("Enter in Credit is a new line, not a save", () => {
    open();
    key(field("credit"), "Enter");
    expect(document.querySelector(".details")).not.toBeNull();
    expect(api.setField).not.toHaveBeenCalled();
  });

  it("a refused save stays open, keeps what was typed and says why", async () => {
    vi.mocked(api.setField).mockRejectedValueOnce("A title can't be empty.");
    open();
    field("title").value = "   ";
    $<HTMLButtonElement>(".details [data-save]").click();
    const err = $(".details .dt-err");
    await vi.waitFor(() => expect(err.hidden).toBe(false));
    expect(err.textContent).toBe("A title can't be empty.");
    expect(err.getAttribute("role")).toBe("status");
    expect(field("title").value).toBe("   ");
    expect(applied).toHaveLength(0);
  });

  it("an emptied optional field is sent as a clear", async () => {
    open();
    field("credit").value = "";
    $<HTMLButtonElement>(".details [data-save]").click();
    await vi.waitFor(() => expect(api.setField).toHaveBeenCalledWith(["a"], { credit: null }));
  });
});
