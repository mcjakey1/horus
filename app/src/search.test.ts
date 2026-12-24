// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api, Hit, SearchResult } from "./api";
import { mountSearch, type SearchHooks } from "./search";

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("search", () => {
  let life: AbortController;
  let api: Api;
  let resolve: (ids: string[]) => void;
  beforeEach(() => {
    document.body.innerHTML = `<div class="search"><input id="q"><ul id="q-results" role="listbox" hidden></ul></div>`;
    life = new AbortController();
    api = { search: vi.fn(async () => ({ hits: [], techniques: 0, references: [] })) } as unknown as Api;
  });
  afterEach(() => life.abort());

  // ---------- artist update ----------
  const base = (): SearchHooks => ({
    techniqueName: (id) => id,
    operationLabel: () => ({ name: "Differentiate", plain: "Stand out", color: "" }),
    referenceTitle: (id) => `Plate ${id}`,
    onTechnique: () => {},
    onReference: () => {},
  });
  const answer = (r: Partial<SearchResult>) =>
    vi.mocked(api.search).mockResolvedValue({ hits: [], techniques: 0, references: [], ...r });
  const list = () => document.querySelector<HTMLElement>("#q-results")!;
  const box = () => document.querySelector<HTMLInputElement>("#q")!;
  async function type(q: string) {
    box().value = q;
    box().dispatchEvent(new Event("input"));
    await settle(0);
  }
  const press = (key: string) => box().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const refHits = (...ids: string[]): Hit[] => ids.map((id) => ({ kind: "reference", id, field: "title" }));

  it("d3: the board scope travels with the query, and a scope change searches again", async () => {
    let scope: { id: string; name: string } | null = { id: "b1", name: "Harbour" };
    const h = mountSearch(document.body, api, { ...base(), scope: () => scope }, life.signal);
    await type("logo");
    expect(api.search).toHaveBeenLastCalledWith("logo", "b1");
    expect(list().textContent).toContain("Nothing on the board “Harbour” matches “logo”.");
    scope = null;
    answer({ hits: refHits("a"), references: ["a"] });
    h.refresh();
    expect(list().textContent).toBe(""); // the other board's answer goes at once
    await settle(0);
    expect(api.search).toHaveBeenLastCalledWith("logo", null);
    expect(list().querySelector('[data-r="a"]')).not.toBeNull();
  });

  it("e7 s10: a Show all row counts every match, and opens them by arrow keys and Enter", async () => {
    const got = vi.fn();
    document.addEventListener("horus:show-matches", (e) => got((e as CustomEvent).detail), { signal: life.signal });
    mountSearch(document.body, api, base(), life.signal);
    const ids = Array.from({ length: 28 }, (_, i) => `r${i}`);
    answer({ hits: refHits(...ids.slice(0, 4)), references: ids });
    await type("night");
    expect(list().querySelector("[data-all]")!.textContent).toContain("Show all 28 pictures");
    box().focus();
    press("ArrowUp"); // from the first option round to the last
    expect(list().querySelector("[data-all]")!.getAttribute("aria-selected")).toBe("true");
    expect(box().getAttribute("aria-activedescendant")).toBe("opt-all");
    press("Enter");
    expect(got).toHaveBeenCalledWith({ ids, label: "night" });
    expect(list().hidden).toBe(true);
    expect(document.activeElement).not.toBe(box());
    // every match already listed: no row that repeats it
    answer({ hits: refHits("a", "b"), references: ["a", "b"] });
    await type("two");
    expect(list().querySelector("[data-all]")).toBeNull();
  });

  it("Enter before the answer lands waits for it; a row or Show all of the last words is never opened", async () => {
    const opened = vi.fn(), all = vi.fn();
    document.addEventListener("horus:show-matches", all, { signal: life.signal });
    mountSearch(document.body, api, { ...base(), onReference: opened }, life.signal);
    answer({ hits: refHits("old"), references: ["old", "x", "y"] });
    await type("harbour");
    let land!: (r: SearchResult) => void;
    vi.mocked(api.search).mockReturnValue(new Promise((r) => (land = r)));
    await type("gulls"); // the rows for "harbour" are still up
    list().querySelector<HTMLElement>('[data-r="old"]')!.click();
    list().querySelector<HTMLElement>("[data-all]")!.click();
    press("Enter");
    expect([opened.mock.calls, all.mock.calls]).toEqual([[], []]);
    land({ hits: refHits("new"), techniques: 0, references: ["new"] });
    await settle(0);
    expect(opened.mock.calls).toEqual([["new"]]);
    expect(list().hidden).toBe(true);
  });

  it("Enter waits for the words' answer even when Looks similar answers first", async () => {
    const opened = vi.fn();
    mountSearch(document.body, api, { ...base(), onReference: opened, similar: async () => ["sim1"] }, life.signal);
    let land!: (r: SearchResult) => void;
    vi.mocked(api.search).mockReturnValue(new Promise((r) => (land = r)));
    await type("gulls");
    press("Enter");
    await settle(400);
    press("Enter");
    expect(opened).not.toHaveBeenCalled();
    land({ hits: refHits("match"), techniques: 0, references: ["match"] });
    await settle(0);
    expect(opened.mock.calls).toEqual([["match"]]);
  });

  it("an Enter that waits is forgotten when more is typed", async () => {
    const opened = vi.fn();
    mountSearch(document.body, api, { ...base(), onReference: opened }, life.signal);
    answer({ hits: refHits("a"), references: ["a"] });
    box().value = "gul";
    box().dispatchEvent(new Event("input"));
    press("Enter");
    await type("gulls");
    expect(opened).not.toHaveBeenCalled();
    press("Enter");
    expect(opened).toHaveBeenCalledWith("a");
  });

  it("a dropped picture's results open with Enter and with a click", async () => {
    const opened = vi.fn();
    const h = mountSearch(document.body, api, { ...base(), onReference: opened }, life.signal);
    answer({ hits: refHits("old"), references: ["old"] });
    await type("harbour");
    h.beginDrop()({ ids: ["d1", "d2"] });
    press("Enter");
    h.beginDrop()({ ids: ["d1", "d2"] });
    list().querySelector<HTMLElement>('[data-r="d2"]')!.click();
    expect(opened.mock.calls).toEqual([["d1"], ["d2"]]);
  });

  it("s10: says when more techniques match than are listed", async () => {
    mountSearch(document.body, api, base(), life.signal);
    const hits: Hit[] = [{ kind: "technique", id: "t1", operationId: "op", count: 1 }, { kind: "technique", id: "t2", operationId: "op", count: 1 }];
    answer({ hits, techniques: 23 });
    await type("line");
    expect(list().textContent).toContain("2 of 23 techniques shown. Type more to narrow them.");
    answer({ hits, techniques: 2 });
    await type("lines");
    expect(list().textContent).not.toContain("techniques shown");
  });

  it("t8: says what it searched for instead, escaped and to a screen reader", async () => {
    const got = vi.fn();
    document.addEventListener("horus:show-matches", (e) => got((e as CustomEvent).detail.label), { signal: life.signal });
    mountSearch(document.body, api, base(), life.signal);
    answer({ hits: refHits("a"), references: ["a", "b"], corrected: "stipple<b>" });
    await type("stippel");
    expect(list().textContent).toContain("Showing results for “stipple<b>”");
    expect(list().querySelector("li b b")).toBeNull();
    expect(document.querySelector('.search [aria-live="polite"]')!.textContent).toBe("Showing results for “stipple<b>”. 2 pictures.");
    list().querySelector<HTMLElement>("[data-all]")!.click();
    expect(got).toHaveBeenCalledWith("stipple<b>"); // the words that were searched
  });

  it("d9: a reference row says where it matched", async () => {
    mountSearch(document.body, api, { ...base(), matchedIn: (_id, field) => (field === "creator" ? "artist: Monet" : "") }, life.signal);
    answer({ hits: [{ kind: "reference", id: "a", field: "creator" }], references: ["a"] });
    await type("monet");
    expect(list().querySelector('[data-r="a"] small')!.textContent).toBe("artist: Monet");
    answer({ hits: refHits("a"), references: ["a"] });
    await type("else");
    expect(list().querySelector('[data-r="a"] small')!.textContent).toBe("reference");
  });

  it("the list closes once the keyboard is elsewhere, and an arrow, Enter or a click brings it back (F3-1, F3-2)", async () => {
    document.body.insertAdjacentHTML("beforeend", `<button id="else">Else</button>`);
    const opened = vi.fn();
    mountSearch(document.body, api, { ...base(), onReference: opened }, life.signal);
    answer({ hits: refHits("a"), references: ["a"] });
    box().focus();
    await type("harbour");
    for (const back of [() => press("ArrowDown"), () => press("Enter"), () => box().click()]) {
      expect(list().querySelector('[data-r="a"]')).not.toBeNull();
      document.querySelector<HTMLElement>("#else")!.focus();
      expect([list().hidden, box().value]).toEqual([true, "harbour"]);
      box().focus();
      expect(list().hidden).toBe(true); // Tab through the box covers nothing
      back();
      await settle(0);
    }
    expect(list().hidden).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  });

  it("one letter is no search yet, save where one is a word (F1-1)", async () => {
    mountSearch(document.body, api, base(), life.signal);
    await type("b");
    await type("b!");
    expect(api.search).not.toHaveBeenCalled();
    expect(list().hidden).toBe(true);
    await type("影");
    expect(api.search).toHaveBeenCalledWith("影", null);
  });

  it("a row shows its picture; another library empties the box (F6-2, S9-2)", async () => {
    const h = mountSearch(document.body, api, { ...base(), thumb: (id) => `t/${id}.webp` }, life.signal);
    answer({ hits: refHits("a"), references: ["a"] });
    await type("fog");
    const img = list().querySelector<HTMLImageElement>('[data-r="a"] img')!;
    expect([img.getAttribute("src"), img.getAttribute("alt")]).toEqual(["t/a.webp", ""]);
    h.clear();
    expect([box().value, list().hidden, list().innerHTML]).toEqual(["", true, ""]);
  });

  it("Looks similar says how far it has looked while Find similar still works (F6-1)", async () => {
    let soFar: string | null = "14 of 50 pictures";
    const h = mountSearch(document.body, api, { ...base(), similar: async () => [], soFar: () => soFar }, life.signal);
    await type("fog");
    await settle(200);
    const group = () => document.querySelector('[aria-label="Looks similar"]')!.textContent;
    expect(group()).toContain("Horus has looked at 14 of 50 pictures so far and found none like that.");
    expect(group()).not.toContain("Nothing in this library");
    soFar = null;
    h.refresh();
    expect(group()).toContain("Nothing in this library looks like that yet.");
  });

  it("t12: technique rows give the plain label first", async () => {
    mountSearch(document.body, api, base(), life.signal);
    answer({ hits: [{ kind: "technique", id: "t1", operationId: "op", count: 1 }], techniques: 1 });
    await type("line");
    expect(list().querySelector("small")!.textContent).toBe("Stand out · Differentiate");
  });

  it("similar_debounced_search_instant", async () => {
    const similar = vi.fn(() => new Promise<string[]>((r) => (resolve = r)));
    const hooks: SearchHooks = {
      techniqueName: (id) => id,
      operationLabel: () => ({ name: "", plain: "", color: "" }),
      referenceTitle: (id) => `Plate ${id}`,
      onTechnique: () => {},
      onReference: () => {},
      similar,
    };
    mountSearch(document.body, api, hooks, life.signal);
    const input = document.querySelector<HTMLInputElement>("#q")!;
    for (const q of ["ba", "bac", "bach"]) {
      input.value = q;
      input.dispatchEvent(new Event("input"));
      await settle(20);
    }
    expect(api.search).toHaveBeenCalledTimes(3);
    expect(similar).not.toHaveBeenCalled();
    const group = () => document.querySelector('[aria-label="Looks similar"]');
    expect(group()!.textContent).toContain("Searching…");
    await settle(200);
    expect(similar).toHaveBeenCalledTimes(1);
    expect(similar).toHaveBeenCalledWith("bach");
    expect(group()!.textContent).toContain("Searching…");
    resolve(["x"]);
    await settle(0);
    expect(group()!.textContent).not.toContain("Searching…");
    expect(group()!.querySelector('[role="option"][data-r="x"]')).not.toBeNull();
  });

  it("an arrow-key selection survives option B arriving (review 3)", async () => {
    api = { search: vi.fn(async () => ({ hits: [
      { kind: "technique", id: "t1", operationId: "op", count: 1 },
      { kind: "technique", id: "t2", operationId: "op", count: 1 },
    ], techniques: 0, references: [] })) } as unknown as Api;
    const chosen = vi.fn();
    const hooks: SearchHooks = {
      techniqueName: (id) => id,
      operationLabel: () => ({ name: "", plain: "", color: "" }),
      referenceTitle: (id) => `Plate ${id}`,
      onTechnique: chosen,
      onReference: () => {},
      similar: () => new Promise<string[]>((r) => (resolve = r)),
    };
    mountSearch(document.body, api, hooks, life.signal);
    const input = document.querySelector<HTMLInputElement>("#q")!;
    input.value = "xx";
    input.dispatchEvent(new Event("input"));
    await settle(0);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(input.getAttribute("aria-activedescendant")).toBe("opt-1");
    await settle(200);
    resolve(["r1"]);
    await settle(0);
    expect(document.querySelector('[data-r="r1"]')).not.toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBe("opt-1");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(chosen).toHaveBeenCalledWith("t2");
  });

  it("without the similar hook only option A runs", async () => {
    const hooks: SearchHooks = {
      techniqueName: (id) => id,
      operationLabel: () => ({ name: "", plain: "", color: "" }),
      referenceTitle: () => undefined,
      onTechnique: () => {},
      onReference: () => {},
    };
    mountSearch(document.body, api, hooks, life.signal);
    const input = document.querySelector<HTMLInputElement>("#q")!;
    input.value = "moody";
    input.dispatchEvent(new Event("input"));
    await settle(200);
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[aria-label="Looks similar"]')).toBeNull();
  });
});
