// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DupGroup } from "../api";
import { boardsApi, change, flush, ref, storeWith } from "../boards/boards.test-util";
import { wireUndoKeys } from "../keys";
import { openDuplicates } from "./view";

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const $$ = (s: string) => [...document.querySelectorAll<HTMLElement>(s)];
const said = () => $(".dup-said").textContent!;
let panel: { close(): void } | null = null;
afterEach(() => {
  panel?.close();
  document.body.innerHTML = "";
});

function open(groups: DupGroup[] | null, known?: DupGroup[]) {
  document.body.innerHTML = `<button id="from">Find duplicates…</button>`;
  $("#from").focus();
  const tag = { id: "t", operationId: "x", suggested: false };
  const store = storeWith([ref("a"), { ...ref("b"), tags: [tag] }, ref("c"), ref("d")], []);
  const api = boardsApi({
    findDuplicates: vi.fn(async () => groups ?? []),
    mergeReferences: vi.fn(async (_keep: string, drop: string[]) => change({ removed: drop })),
  });
  panel = openDuplicates(api, store, known);
  return { api, store };
}
const two: DupGroup[] = [{ ids: ["a", "b"], certainty: "same" }, { ids: ["c", "d"], certainty: "maybe" }];

describe("Find duplicates (p12)", () => {
  it("shows the groups with their certainty in plain words, and changes nothing by itself", async () => {
    const { api } = open(two);
    expect(said()).toContain("Comparing every picture");
    await flush();
    expect($$(".dup-head").map((h) => h.textContent)).toEqual(["The same picture", "Maybe the same picture"]);
    expect($$(".dup-pic")).toHaveLength(4);
    expect(api.mergeReferences).not.toHaveBeenCalled();
    // The one with tags is offered to stay.
    expect($<HTMLInputElement>('[data-g="0"] [type="radio"]:checked').value).toBe("b");
  });

  it("merges into the picture the artist chose; undo brings the group back", async () => {
    const { api, store } = open(two);
    await flush();
    const a = $<HTMLInputElement>('[data-g="0"] input[value="a"]');
    a.checked = true;
    a.dispatchEvent(new Event("change", { bubbles: true }));
    $<HTMLButtonElement>('[data-g="0"] [data-merge]').click();
    await flush();
    expect(api.mergeReferences).toHaveBeenCalledWith("a", ["b"]);
    expect($$(".dup-group")).toHaveLength(1);
    expect(said()).toContain("Merged 2 pictures into Plate a.");
    expect($(".dups").contains(document.activeElement)).toBe(true);
    api.undo = vi.fn(async () => change({ references: [ref("b")] }));
    const off = wireUndoKeys(document, api, store, () => {});
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    off();
    expect($$(".dup-group")).toHaveLength(2);
  });

  it("p12: only the ticked pictures merge; one left out stays, and a maybe group starts with none ticked", async () => {
    const { api } = open([{ ids: ["a", "b", "c"], certainty: "likely" }, { ids: ["c", "d"], certainty: "maybe" }]);
    await flush();
    const ticks = (g: number) => $$(`[data-g="${g}"] [data-tick]`).map((t) => (t as HTMLInputElement).checked);
    const merge = (g: number) => $<HTMLButtonElement>(`[data-g="${g}"] [data-merge]`);
    expect([ticks(0), ticks(1)]).toEqual([[true, true, true], [false, false]]);
    expect([merge(0).disabled, merge(1).disabled]).toEqual([false, true]);
    expect(merge(0).textContent).toBe("Merge the ticked ones into the chosen one");
    $('[data-g="0"] [data-tick="c"]').click();
    merge(0).click();
    await flush();
    expect(api.mergeReferences).toHaveBeenCalledWith("b", ["a"]);
    expect(said()).toContain("Merged 2 pictures into Plate b.");
    expect(ticks(0)).toEqual([true, false]); // b and c are still a group, c still left out
    expect(merge(0).disabled).toBe(true); // only the chosen one is ticked
    $('[data-g="1"] [data-tick="d"]').click();
    expect(merge(1).disabled).toBe(false);
    $('[data-g="1"] [type="radio"][value="d"]').click(); // the only ticked one is now the one that stays
    expect(merge(1).disabled).toBe(true);
  });

  it("pictures with one name are told apart by their file type; the others keep their plain name", () => {
    const { store } = open(null, []);
    panel!.close();
    store.apply(change({ references: [{ ...ref("a"), title: "sky", file: "images/a.exr" }, { ...ref("b"), title: "sky", file: "images/b.hdr" }] }));
    panel = openDuplicates(boardsApi({}), store, [{ ids: ["a", "b", "c"], certainty: "same" }]);
    expect($$(".dup-name").map((x) => x.textContent!.trim())).toEqual(["sky (EXR)", "sky (HDR)", "Plate c"]);
    expect(said()).toContain("moves the ones you merge to the Trash");
  });

  it("Keep all puts a group aside without a call, and the end is said", async () => {
    const { api } = open(two);
    await flush();
    $<HTMLButtonElement>("[data-keep]").click();
    $<HTMLButtonElement>("[data-keep]").click();
    expect(said()).toBe("Nothing left to look at.");
    expect(api.mergeReferences).not.toHaveBeenCalled();
    expect(document.activeElement).toBe($("[data-close]"));
  });

  it("an import's look-alikes open without a scan; Esc closes and gives the focus back", () => {
    const { api } = open(null, [two[0]]);
    expect(api.findDuplicates).not.toHaveBeenCalled();
    expect($$(".dup-group")).toHaveLength(1);
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($(".dups")).toBeNull();
    expect(document.activeElement).toBe($("#from"));
  });

  it("under Show only this board only pictures of that board are compared (P10-6)", async () => {
    const { store } = open(two);
    store.boards = [{ id: "h", name: "Harbour", referenceIds: ["a", "c", "d"] }];
    store.setScope("h");
    await flush();
    expect($$("[data-tick]").map((b) => b.dataset.tick)).toEqual(["c", "d"]);
    store.boards = [{ id: "h", name: "Harbour", referenceIds: ["a", "c"] }];
    store.setScope("h");
    expect($$(".dup-group")).toHaveLength(0);
  });

  it("under Show only this board an import's new picture shows beside the one it looks like", () => {
    const { store } = open(null, [{ ids: ["a", "b"], certainty: "same" }, { ids: ["c", "d"], certainty: "same" }]);
    store.boards = [{ id: "h", name: "Harbour", referenceIds: ["b"] }];
    store.setScope("h");
    expect($$("[data-tick]").map((b) => b.dataset.tick)).toEqual(["a", "b"]); // d is on another board: nothing of that pair
  });

  it("says when there is nothing", async () => {
    open([]);
    await flush();
    expect(said()).toBe("No duplicates found.");
  });
});
