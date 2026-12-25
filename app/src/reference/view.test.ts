// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import html from "../../index.html?raw";
// @ts-expect-error type error without @types/node package (as vite.config.ts)
import { readFileSync } from "node:fs";
import type { Api, Hit, ImportReport, ImportResult, LibraryView, Reference, Scored, SearchResult, Tag, Taxonomy } from "../api";
import { summaryHTML } from "../importer";
import { SCORE_NOTE } from "../score";
import { createStore, type Store } from "../store";
import { mountReference } from "./view";
import { makeOpenCompare } from "../compare/view";

/** A search answer from its hits. */
const found = (hits: Hit[]): SearchResult => ({
  hits,
  techniques: hits.filter((h) => h.kind === "technique").length,
  references: hits.flatMap((h) => (h.kind === "reference" ? [h.id] : [])),
});

const tag = (id: string, operationId: string, techniqueId?: string, branchId?: string): Tag => ({
  id,
  operationId,
  techniqueId,
  branchId,
  suggested: true,
});

const ref = (id: string, title: string, tags: Tag[]): Reference => ({
  id,
  title,
  file: `images/${id}.jpg`,
  hash: id,
  width: 300,
  height: 400,
  addedAt: "2026-11-25T00:00:00Z",
  tags,
  thumb256: `C:\\lib\\thumbs\\256\\${id}.jpg`,
  thumb1024: `C:\\lib\\thumbs\\1024\\${id}.jpg`,
});

const taxonomy: Taxonomy = {
  operations: [
    { id: "differentiate", name: "Differentiate", plainLabel: "Stand out", icon: "", description: "" },
    { id: "sequence", name: "Sequence", plainLabel: "Lead the eye", icon: "", description: "" },
  ],
  domains: [{ id: "feature", name: "Feature", icon: "", description: "" }],
  branches: [
    { id: "differentiate-feature", operationId: "differentiate", domainId: "feature" },
    { id: "sequence-feature", operationId: "sequence", domainId: "feature" },
  ],
  techniques: [
    { id: "silhouette", name: "Silhouette", icon: "", description: "A dark shape against light.", synonyms: [], examples: [], custom: false },
    { id: "rhythm", name: "Rhythm", icon: "", description: "", synonyms: [], examples: [], custom: false },
  ],
  branchTechniques: [
    { branchId: "differentiate-feature", techniqueId: "silhouette" },
    { branchId: "sequence-feature", techniqueId: "rhythm" },
  ],
};

const A = ref("a", "Plate A", [tag("a1", "differentiate", "silhouette", "differentiate-feature"), tag("a2", "sequence")]);
const B = ref("b", "Plate B", [tag("b1", "differentiate", "silhouette", "differentiate-feature")]);
const C = ref("c", "Plate C", []);

const library: LibraryView = {
  root: "C:\\lib",
  references: [A, B, C],
  links: [{ id: "l1", fromRef: "a", toRef: "c", why: "same mood" }],
  boards: [],
  warning: null,
  taxonomyReadOnly: false,
};

const scored: Record<string, Scored[]> = {
  a: [{ id: "b", score: 0.8, sharedTechniques: ["silhouette"], sharedBranches: ["differentiate-feature"] }],
  b: [{ id: "a", score: 0.8, sharedTechniques: ["silhouette"], sharedBranches: ["differentiate-feature"] }],
  c: [],
};

function fakeApi(): Api {
  return {
    createLibrary: vi.fn(async () => library),
    openLibrary: vi.fn(async () => library),
    getTaxonomy: vi.fn(async () => taxonomy),
    related: vi.fn(async (id: string) => scored[id] ?? []),
    graphEdges: vi.fn(),
    importPaths: vi.fn(async () => imported([])),
    search: vi.fn(async () => ({ hits: [], techniques: 0, references: [] })),
    getSettings: vi.fn(async () => ({ lastLibrary: "C:\\lib", theme: "light" as const, findSimilar: "unset" as const, introSeen: true })),
    setSettings: vi.fn(async () => {}),
    systemRamGb: vi.fn(async () => 16),
    pickFolder: vi.fn(async () => null),
    pickImages: vi.fn(async () => []),
    revealFolder: vi.fn(async () => {}),
    assetUrl: (path: string) => `asset://${encodeURIComponent(path)}`,
    undo: vi.fn(async () => ({ references: [], removed: [], canUndo: false, canRedo: false })),
    redo: vi.fn(async () => ({ references: [], removed: [], canUndo: false, canRedo: false })),
    addTags: vi.fn(async () => ({ references: [], removed: [], canUndo: true, canRedo: false })),
    updateTag: vi.fn(async () => ({ references: [], removed: [], canUndo: true, canRedo: false })),
    removeTag: vi.fn(async () => ({ references: [], removed: [], canUndo: true, canRedo: false })),
    addTechnique: vi.fn(async () => ({ references: [], removed: [], canUndo: true, canRedo: false })),
    demoExamples: vi.fn(async () => []),
    setField: vi.fn(async () => ({ references: [], removed: [], canUndo: true, canRedo: false })),
    importBytes: vi.fn(async () => imported([])),
    imagePath: vi.fn(async (id: string) => `C:\\lib\\images\\${id}.jpg`),
    updateTechnique: vi.fn(),
    deleteTechnique: vi.fn(),
    linkTechnique: vi.fn(),
    unlinkTechnique: vi.fn(),
    addBranch: vi.fn(),
    addDomain: vi.fn(),
    updateDomain: vi.fn(),
    deleteDomain: vi.fn(),
    addOperation: vi.fn(),
    updateOperation: vi.fn(),
    deleteOperation: vi.fn(),
    addLink: vi.fn(),
    updateLink: vi.fn(),
    removeLink: vi.fn(),
    createBoard: vi.fn(),
    renameBoard: vi.fn(),
    setBoardMembers: vi.fn(),
    deleteBoard: vi.fn(),
    exportBoard: vi.fn(),
    scorePair: vi.fn(),
    addTagsTo: vi.fn(),
    trashReferences: vi.fn(),
    restoreReferences: vi.fn(),
    emptyTrash: vi.fn(),
    addRepeats: vi.fn(),
    cropReference: vi.fn(),
    moveRegion: vi.fn(),
    showMenu: vi.fn(async () => {}),
    setTyping: vi.fn(async () => {}),
    stayOpen: vi.fn(async () => {}),
    findDuplicates: vi.fn(),
    mergeReferences: vi.fn(),
    lightboxSource: vi.fn(async (id: string) => ({ path: `C:\\lib\\images\\${id}.jpg`, full: true, width: 300, height: 400, originalWidth: 300, originalHeight: 400, alpha: false })),
    intakeBusy: vi.fn(async () => {}),
    retrySave: vi.fn(async () => {}),
    exitWithoutSaving: vi.fn(async () => {}),
    onSaveStatus: vi.fn(async () => () => {}),
    onSaveFailed: vi.fn(async () => () => {}),
    onCloseWaiting: vi.fn(async () => () => {}),
    // Plan 5: Find similar stays off in these tests.
    similarStatus: vi.fn(async () => ({ phase: "off" as const, downloadDone: 0, downloadTotal: 213373093, indexed: 0, total: 0, diskBytes: 0, error: null })),
    similarEnable: vi.fn(async () => ({ phase: "off" as const, downloadDone: 0, downloadTotal: 213373093, indexed: 0, total: 0, diskBytes: 0, error: null })),
    similarDisable: vi.fn(async () => ({ phase: "off" as const, downloadDone: 0, downloadTotal: 213373093, indexed: 0, total: 0, diskBytes: 0, error: null })),
    similarRemoveModel: vi.fn(async () => ({ phase: "off" as const, downloadDone: 0, downloadTotal: 213373093, indexed: 0, total: 0, diskBytes: 0, error: null })),
    similarPause: vi.fn(async () => ({ phase: "off" as const, downloadDone: 0, downloadTotal: 213373093, indexed: 0, total: 0, diskBytes: 0, error: null })),
    similarByRef: vi.fn(async () => []),
    similarByText: vi.fn(async () => []),
    similarByFile: vi.fn(async () => []),
    onSimilarStatus: vi.fn(async () => () => {}),
    recoverOrphans: vi.fn(async () => ({ references: [], removed: [], canUndo: true, canRedo: false })),
    onThumbsRebuilt: vi.fn(async () => () => {}),
    onMenu: vi.fn(async () => () => {}),
    appVersion: vi.fn(async () => "1.0.0"),
    noticesPath: vi.fn(async () => "C:/Horus/THIRD_PARTY_NOTICES.md"),
    openPath: vi.fn(async () => {}),
    verifyImageFiles: vi.fn(async () => ({ changed: [], missing: [], checked: 0, total: 0 })),
    cancelVerify: vi.fn(async () => {}),
    onVerifyProgress: vi.fn(async () => () => {}),
    onImportProgress: vi.fn(async () => () => {}),
    cancelImport: vi.fn(async () => {}),
  };
}

/** An import's result: `added` references, applied through the store (no reopen, B4). */
function imported(added: Reference[], skipped: ImportReport["skipped"] = []): ImportResult {
  return {
    report: { added: added.map((r) => r.id), duplicates: [], skipped },
    change: { references: added, removed: [], canUndo: added.length > 0, canRedo: false },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 260));

describe("Reference view", () => {
  let api: Api;
  let store: Store;
  let view: ReturnType<typeof mountReference>;
  beforeEach(async () => {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    api = fakeApi();
    store = createStore(library, taxonomy);
    view = mountReference(document.body, api, store);
    await view.ready;
    view.show("a");
    await settle();
  });
  afterEach(() => {
    view.destroy();
    document.body.classList.remove("value");
  });

  // ---------- Plan 5 Task 7: the onShow seam (R14) ----------
  it("calls onShow with every shown reference", async () => {
    const onShow = vi.fn();
    view.destroy();
    view = mountReference(document.body, api, store, { onShow });
    await view.ready;
    view.show("a");
    expect(onShow).toHaveBeenLastCalledWith("a");
    view.show("b");
    expect(onShow).toHaveBeenLastCalledWith("b");
  });

  // ---------- Plan 4 Task 7: Compare from the Reference view (C23, R24) ----------
  async function withCompare() {
    vi.mocked(api.scorePair).mockResolvedValue({ id: "b", score: 0.5, sharedTechniques: [], sharedBranches: [] });
    view.destroy();
    view = mountReference(document.body, api, store, { openCompare: makeOpenCompare(document.body, api, store) });
    await view.ready;
    view.show("a");
    await settle();
  }

  it("shift_click_opens_compare_on_the_focus_and_that_reference", async () => {
    await withCompare();
    const thumb = document.querySelector<HTMLButtonElement>('#pane-callouts .thumb[data-go="b"]')!;
    thumb.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    await settle();
    expect(api.scorePair).toHaveBeenCalledWith("a", "b");
    expect(document.querySelectorAll(".compare .cmp-side, .compare .cmp-mid")).toHaveLength(3);
    expect(document.querySelector("#ref-id")?.textContent).toBe("a"); // no navigation
  });

  it("with_compare_open_v_and_esc_reach_compare_only", async () => {
    await withCompare();
    document.querySelector<HTMLButtonElement>('#pane-callouts .thumb[data-go="b"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    await settle();
    const value = document.querySelector<HTMLInputElement>("#value")!;
    const before = value.checked;
    const cmp = document.querySelector<HTMLElement>(".compare")!;
    cmp.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true, cancelable: true }));
    expect(value.checked).toBe(!before); // once, by Compare: one Value switch for every view
    expect(cmp.querySelector(".cmp-value")!.getAttribute("aria-pressed")).toBe(String(!before));
    // a key that lands on <body> under the modal is not the Reference view's either
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true, cancelable: true }));
    expect(value.checked).toBe(before); // re-sent from Compare, so once here too
    cmp.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".compare")).toBeNull();
    expect(document.querySelector("#ref-id")?.textContent).toBe("a"); // Esc closes; it never navigates
  });

  it("renders one callout per tag", () => {
    expect(document.querySelectorAll("#pane-callouts .call")).toHaveLength(2);
  });

  it("shows the library folder name, with the full path in the tooltip", () => {
    const src = document.querySelector<HTMLElement>("#data-source")!;
    expect([src.textContent, src.title]).toEqual(["Library: lib", "C:\\lib"]);
    expect(document.querySelector<HTMLElement>("#ref-id")!.title).toBe("a");
  });

  it("labels the partial callout", () => {
    const calls = document.querySelectorAll("#pane-callouts .call");
    expect(calls[1].textContent).toContain("no technique chosen yet");
    expect(document.querySelector(".margin")!.textContent!.toLowerCase()).not.toContain("partial");
  });

  it("t12: the tabs and what names them are in plain words", () => {
    expect([...document.querySelectorAll(".m-tab")].map((t) => t.firstChild!.textContent!.trim())).toEqual(["Tags", "Related", "Links"]);
    expect($("#pane-callouts .filter-by").getAttribute("aria-label")).toBe("Filter by this: Silhouette"); // the words on it come first (E2-4)
  });

  it("shows the link count on the Links tab", () => {
    expect(document.querySelector("#links-count")?.textContent).toBe("1");
  });

  it("asks for related of the new reference when a thumbnail is clicked, and Back returns", async () => {
    const thumb = document.querySelector<HTMLButtonElement>('#pane-callouts .thumb[data-go="b"]');
    expect(thumb).not.toBeNull();
    thumb!.click();
    await settle();
    expect(api.related).toHaveBeenLastCalledWith("b");
    expect(document.querySelector("#ref-id")?.textContent).toBe("b");

    document.querySelector<HTMLButtonElement>("#back")!.click();
    await settle();
    expect(document.querySelector("#ref-id")?.textContent).toBe("a");
    // showing the reference already in focus must not add a Back step
    expect(document.querySelector<HTMLButtonElement>("#back")!.disabled).toBe(true);
  });

  it("theme_toggle_sends_only_theme", () => {
    document.querySelector<HTMLButtonElement>("#theme")!.click();
    expect(api.setSettings).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.setSettings).mock.calls[0][0]).toStrictEqual({ theme: "dark" });
  });

  it("toggles Value view once per v key", () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "v" }));
    expect(document.querySelector<HTMLInputElement>("#value")!.checked).toBe(true);
  });

  it("ignores a search response that arrives after the field was cleared", async () => {
    let resolve!: (h: Hit[]) => void;
    vi.mocked(api.search).mockImplementationOnce(() => new Promise<SearchResult>((r) => (resolve = (h: Hit[]) => r(found(h)))));
    const q = document.querySelector<HTMLInputElement>("#q")!;
    q.value = "sil";
    q.dispatchEvent(new Event("input"));
    q.value = "";
    q.dispatchEvent(new Event("input"));
    resolve([{ kind: "technique", id: "silhouette", operationId: "differentiate", count: 2 }]);
    await settle();
    expect(document.querySelector<HTMLUListElement>("#q-results")!.hidden).toBe(true);
  });

  const none = { references: [], removed: [], canUndo: true, canRedo: false };
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;

  it("store_change_rerenders_focus", async () => {
    const calls = vi.mocked(api.related).mock.calls.length;
    const A2 = { ...A, tags: [...A.tags, tag("a3", "differentiate", "silhouette", "differentiate-feature")] };
    store.apply({ ...none, references: [A2] });
    await settle();
    expect(document.querySelectorAll("#pane-callouts .call")).toHaveLength(3);
    expect(vi.mocked(api.related).mock.calls.length).toBe(calls + 1); // scores refetched
    expect($("#ref-id").textContent).toBe("a");
  });

  it("taxonomy_rename_rerenders", async () => {
    const renamed = { ...taxonomy, techniques: [{ ...taxonomy.techniques[0], name: "Contre-jour" }] };
    store.apply({ ...none, taxonomy: renamed });
    await settle();
    expect($("#pane-callouts .call .pin").textContent).toBe("Contre-jour");
  });

  it("removed_focus_falls_back", async () => {
    $<HTMLButtonElement>('#pane-callouts .thumb[data-go="b"]').click();
    await settle();
    expect($("#ref-id").textContent).toBe("b");
    store.apply({ ...none, removed: ["b"] }); // back along the trail
    await settle();
    expect($("#ref-id").textContent).toBe("a");
    expect($<HTMLButtonElement>("#back").disabled).toBe(true);
    store.apply({ ...none, removed: ["a"] }); // then the first reference
    await settle();
    expect($("#ref-id").textContent).toBe("c");
    store.apply({ ...none, removed: ["c"] }); // then the empty state
    await settle();
    for (const pane of ["#pane-callouts", "#pane-ranked", "#pane-links"]) expect($(pane).textContent).toBe("No pictures yet. Drop, paste or open a folder to add references."); // S3-1
    expect([...document.querySelectorAll<HTMLButtonElement>(".lab-actions button")].every((b) => b.disabled)).toBe(true);
    expect($("#plate").innerHTML).toBe("");
    expect($("#ref-id").textContent).toBe("");
    expect($("#lib-count").textContent).toBe("0 references");
    store.apply({ ...none, references: [B] }); // an undo brings one back
    await settle();
    expect($("#ref-id").textContent).toBe("b");
    expect([...document.querySelectorAll<HTMLButtonElement>(".lab-actions button")].some((b) => b.disabled)).toBe(false);
  });

  it("reset_switches_library", async () => {
    store.reset({ root: "D:\\Pictures\\Second", references: [ref("z", "Plate Z", [])], links: [], boards: [], warning: null, taxonomyReadOnly: false }, taxonomy);
    await settle();
    expect($("#data-source").textContent).toBe("Library: Second");
    expect($("#ref-id").textContent).toBe("z");
    expect($("#import-notice").hidden).toBe(true); // no warning, no empty notice
    // the same reference id in another library (a shared hash) repaints with that library's files
    store.reset({ ...library, root: "D:\\Third", references: [{ ...ref("z", "Plate Z", []), thumb1024: "D:\\Third\\z.jpg" }] }, taxonomy);
    await settle();
    expect($("#plate img").getAttribute("src")).toBe(`asset://${encodeURIComponent("D:\\Third\\z.jpg")}`);
  });

  // ---------- Plan 6 Task 2: the integrity notice ----------
  const integrity = {
    sweptTmp: ["C:/lib/images/.tmp1"],
    missingOriginals: ["b"],
    missingThumbs: [],
    orphans: ["C:/lib/images/x.jpg", "C:/lib/images/y.png"],
    taxonomyBackupInvalid: false,
  };

  it("integrity_notice_show_them_filters_ranked", async () => {
    store.reset({ ...library, integrity }, taxonomy);
    await settle();
    const n = $("#import-notice");
    expect(n.hidden).toBe(false);
    expect(n.textContent).toContain("2 image files aren't in the library. Add them to the Inbox");
    expect(n.textContent).toContain("1 reference is missing its image file.");
    expect(n.textContent).not.toContain(".tmp1"); // housekeeping says nothing
    $<HTMLButtonElement>("[data-show-missing]").click();
    expect($("#pane-ranked").textContent).toContain("Missing their image file");
    expect($("#pane-ranked .pane-note").textContent).toContain("1 references");
    expect([...document.querySelectorAll<HTMLElement>("#pane-ranked .row:not(.linked)")].map((r) => r.dataset.go)).toEqual(["b"]); // links always show (SPEC §4)
    $<HTMLButtonElement>("[data-unrefs]").click();
    expect($("#pane-ranked .pane-note").textContent).toContain("related");
  });

  it("show_them_with_nothing_left_says_so", async () => {
    store.reset({ ...library, integrity: { ...integrity, missingOriginals: ["gone"] } }, taxonomy);
    await settle();
    $<HTMLButtonElement>("[data-show-missing]").click();
    expect($("#pane-ranked .none").textContent).toBe("These references aren't in this view.");
  });

  it("integrity_notice_add_them_recovers", async () => {
    const R = ref("r1", "Recovered image r1r1r1r1", []);
    vi.mocked(api.recoverOrphans).mockResolvedValue({ references: [R], removed: [], canUndo: true, canRedo: false });
    store.reset({ ...library, integrity }, taxonomy);
    await settle();
    $<HTMLButtonElement>("[data-recover]").click();
    expect($("[data-recover]").textContent).toMatch(/^Adding them/);
    await settle();
    expect(api.recoverOrphans).toHaveBeenCalledTimes(1);
    expect(store.refs.has("r1")).toBe(true);
    expect($("#import-notice").textContent).toContain("Added 1 to the Inbox.");
  });

  it("integrity_notice_add_them_failures", async () => {
    vi.mocked(api.recoverOrphans).mockResolvedValueOnce({ references: [], removed: [], canUndo: false, canRedo: false });
    store.reset({ ...library, integrity }, taxonomy);
    await settle();
    $<HTMLButtonElement>("[data-recover]").click();
    await settle();
    expect($("#import-notice").textContent).toContain("couldn't read those image files");
    vi.mocked(api.recoverOrphans).mockRejectedValueOnce("Couldn't save the library.");
    store.reset({ ...library, integrity }, taxonomy);
    await settle();
    $<HTMLButtonElement>("[data-recover]").click();
    await settle();
    expect($("#import-notice").textContent).toContain("Couldn't add them: Couldn't save the library.");
  });

  it("verify_show_them_filters_ranked_by_its_ids", async () => {
    const n = $("#import-notice");
    n.querySelector("[data-body]")!.innerHTML = `<p>1 image file has changed. <button type="button" data-show-refs="b gone">Show them</button></p>`;
    n.hidden = false;
    $<HTMLButtonElement>("[data-show-refs]").click();
    expect($("#pane-ranked").textContent).toContain("Changed or missing image files");
    expect([...document.querySelectorAll<HTMLElement>("#pane-ranked .row:not(.linked)")].map((r) => r.dataset.go)).toEqual(["b"]);
  });

  it("clean_open_shows_no_integrity_notice", async () => {
    store.reset({ ...library, integrity: null }, taxonomy);
    await settle();
    expect($("#import-notice").hidden).toBe(true);
  });

  // ---------- Plan 6 Task 3c: Details ----------
  it("details_save_rerenders_the_record_readout_and_ranked", async () => {
    vi.mocked(api.setField).mockImplementation(async (ids, patch) => ({
      references: ids.map((id) => ({ ...store.refs.get(id)!, ...(patch as object) })),
      removed: [], canUndo: true, canRedo: false,
    }));
    $<HTMLButtonElement>(".lab-actions .details-open").click();
    const f = (n: string) => document.querySelector<HTMLInputElement>(`.details [name="${n}"]`)!;
    f("title").value = "Harbour at dusk";
    f("creator").value = "A. Painter";
    document.querySelector<HTMLButtonElement>(".details [data-save]")!.click();
    await vi.waitFor(() => expect(document.querySelector(".details")).toBeNull());
    expect(api.setField).toHaveBeenCalledWith(["a"], { title: "Harbour at dusk", creator: "A. Painter" });
    await settle();
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Harbour at dusk");
    expect($("#lab-meta").textContent).toContain("A. Painter");
    view.show("b"); // A is in B's Ranked list
    await settle();
    expect($("#pane-ranked").textContent).toContain("Harbour at dusk");
  });

  it("renaming_a_linked_reference_updates_links_and_the_plate_alt", async () => {
    // C is linked to A (the focus) and shares no technique with it (AGY #2).
    store.apply({ references: [{ ...store.refs.get("c")!, title: "Renamed C" }], removed: [], canUndo: true, canRedo: false });
    await settle();
    expect($("#pane-links").textContent).toContain("Renamed C");
    store.apply({ references: [{ ...store.refs.get("a")!, title: "Renamed A" }], removed: [], canUndo: true, canRedo: false });
    await settle();
    expect($("#plate img").getAttribute("alt")).toBe("Renamed A");
  });

  it("s4: an animated picture is marked and plays; p and its button pause it; a still one has neither", async () => {
    store.apply({ ...none, references: [{ ...B, animated: true }] });
    view.show("b");
    await settle();
    const img = () => $("#plate img").getAttribute("src");
    const moving = api.assetUrl("C:\\lib\\images\\b.jpg"), still = api.assetUrl(B.thumb1024);
    expect(img()).toBe(moving);
    expect($(".lab-actions .anim").textContent).toBe("AnimatedPause animation");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "p", bubbles: true }));
    expect(img()).toBe(still);
    store.apply({ ...none, references: [{ ...B, animated: true, title: "Walk" }] }); // a re-render keeps it paused
    await settle();
    expect(img()).toBe(still);
    $<HTMLButtonElement>(".lab-actions .anim-btn").click();
    await settle();
    expect(img()).toBe(moving);
    $("#plate img").dispatchEvent(new Event("error")); // the file is gone
    expect(img()).toBe(still);
    view.show("a");
    await settle();
    expect($<HTMLElement>(".lab-actions .anim").hidden).toBe(true);
    expect(img()).toBe(api.assetUrl(A.thumb1024));
  });

  // ---------- artist update t9 d10 t11: note and source, Move to Trash, a region on its own ----------
  it("t9 d10: the note and the source show beside the picture; only a web address can be copied", async () => {
    const about = () => $(".margin .ref-about");
    expect(about().hidden).toBe(true); // nothing to say
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    store.apply({ ...none, references: [{ ...A, note: "Rim light\nfrom the left", sourceUrl: "https://a.example/x" }] });
    await settle();
    expect(about().hidden).toBe(false);
    expect(about().querySelector(".ref-note")!.textContent).toBe("Rim light\nfrom the left");
    expect(about().textContent).toContain("https://a.example/x");
    expect(about().querySelector("a")).toBeNull(); // a link would navigate the app's own window
    about().querySelector<HTMLButtonElement>("[data-copy-source]")!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith("https://a.example/x");
    expect(about().querySelector('[role="status"]')!.textContent).toBe("Copied");
    store.apply({ ...none, references: [{ ...A, sourceUrl: "javascript:alert(1)" }] });
    await settle();
    expect(about().textContent).toContain("javascript:alert(1)");
    expect(about().querySelector("[data-copy-source]")).toBeNull();
  });

  it("t9: Move to Trash says which boards it was on, moves to the next picture, and Undo brings it back", async () => {
    store.apply({ ...none, boards: [{ id: "x", name: "Harbour <i>", referenceIds: ["b"] }] });
    view.show("b");
    await settle();
    $("#back").click(); // the trail is empty now
    await settle();
    view.show("b");
    await settle();
    const gone = { ...none, removed: ["b"], boards: [{ id: "x", name: "Harbour <i>", referenceIds: [] }] };
    vi.mocked(api.trashReferences).mockResolvedValue(gone);
    vi.mocked(api.restoreReferences).mockResolvedValue({ ...none, references: [B] });
    $<HTMLButtonElement>(".lab-actions .trash-open").click();
    const ask = $("[role=alertdialog]"); // as the Library asks (O5-3)
    expect(ask.textContent).toContain("It is on Harbour <i> and will leave that board.");
    expect(api.trashReferences).not.toHaveBeenCalled();
    ask.querySelector<HTMLButtonElement>("[data-yes]")!.click();
    await settle();
    expect(api.trashReferences).toHaveBeenCalledWith(["b"]);
    expect($("#import-notice").textContent).toContain("Moved “Plate B” to the Trash.");
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Plate A"); // where the artist came from
    $<HTMLButtonElement>("#import-notice [data-restore]").click();
    await settle();
    expect(api.restoreReferences).toHaveBeenCalledWith(["b"]);
    expect($("#import-notice").hidden).toBe(true);
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Plate B");
  });

  it("t9: with nowhere to go back to, trashing moves on to the next picture in the library", async () => {
    view.destroy();
    view = mountReference(document.body, api, store);
    await view.ready;
    await settle();
    store.apply({ ...none, references: [], removed: [] });
    vi.mocked(api.trashReferences).mockImplementation(async (ids) => ({ ...none, removed: ids }));
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Plate A");
    view.show("b");
    await settle();
    $("#back").click();
    await settle();
    $<HTMLButtonElement>(".lab-actions .trash-open").click();
    await settle();
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Plate B");
    $<HTMLButtonElement>(".lab-actions .trash-open").click();
    await settle();
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Plate C");
  });

  it("t9: a refused trash says so and keeps the picture", async () => {
    vi.mocked(api.trashReferences).mockRejectedValueOnce("The disk is full");
    $<HTMLButtonElement>(".lab-actions .trash-open").click();
    await settle();
    expect($("#import-notice").textContent).toContain("Couldn't move it to the Trash: The disk is full");
    expect(store.refs.has("a")).toBe(true);
  });

  it("the trash notice never takes the place of a save-failure notice", async () => {
    const notice = $("#import-notice");
    notice.querySelector("[data-body]")!.innerHTML = `<p data-save-failed>Couldn't save your last changes.</p>`;
    notice.hidden = false;
    vi.mocked(api.trashReferences).mockResolvedValue({ ...none, removed: ["a"] });
    $<HTMLButtonElement>(".lab-actions .trash-open").click();
    await settle();
    expect(store.refs.has("a")).toBe(false);
    expect(notice.querySelector("[data-save-failed]")).not.toBeNull();
  });

  it("no shortcut acts behind an open dialog", () => {
    document.body.insertAdjacentHTML("beforeend", `<div id="dlg" role="dialog" aria-modal="true"><button>x</button></div>`);
    for (const key of ["t", "l", "k", "b"]) $("#dlg button").dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    expect(document.querySelector(".picker, .lightbox, .link-editor, .board-menu")).toBeNull();
    $("#dlg").remove();
  });

  it("t11: a region callout makes a picture of its own, then offers to open it", async () => {
    const region = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    store.apply({ ...none, references: [{ ...A, tags: [{ ...A.tags[0], region }, A.tags[1]] }] });
    await settle();
    const crops = [...document.querySelectorAll<HTMLButtonElement>("#pane-callouts [data-crop]")];
    expect(crops).toHaveLength(1); // the whole-image tag has none
    expect(crops[0].textContent).toBe("Use this region on its own");
    vi.mocked(api.cropReference).mockResolvedValue({ ...none, references: [ref("n", "Plate A, detail", [])], links: [{ id: "l9", fromRef: "a", toRef: "n", why: "detail" }], created: "n" });
    crops[0].focus();
    crops[0].click();
    crops[0].click(); // while it works: once only
    await settle();
    expect(vi.mocked(api.cropReference).mock.calls).toEqual([["a", region, "Plate A, detail"]]);
    expect($("#import-notice").textContent).toContain("Saved “Plate A, detail” as its own picture, linked to this one.");
    expect(document.activeElement).toBe($("#import-notice [data-go]")); // its callout was drawn again
    $<HTMLButtonElement>("#import-notice [data-go]").click();
    await settle();
    expect($('.cell[data-level="ref"] [data-v]').textContent).toBe("Plate A, detail");
    expect($("#import-notice").hidden).toBe(true);
  });

  it("details_closes_when_the_focus_moves", async () => {
    $<HTMLButtonElement>(".lab-actions .details-open").click();
    expect(document.querySelector(".details")).not.toBeNull();
    view.show("b");
    expect(document.querySelector(".details")).toBeNull();
  });

  const plateSrc = () => $("#plate img")?.getAttribute("src");
  const src = (r: Reference) => api.assetUrl(r.thumb1024);

  it("change_during_show_paints_the_new_plate", async () => {
    view.show("b");
    store.apply({ ...none, references: [{ ...B, title: "Plate B2" }] }); // inside show()'s paint delay
    await settle();
    expect($("#ref-id").textContent).toBe("b");
    expect(plateSrc()).toBe(src(B));
  });

  it("change_after_reset_keeps_the_new_library_plate", async () => {
    const A3 = { ...A, thumb1024: "D:\\Third\\a.jpg" };
    store.reset({ ...library, root: "D:\\Third", references: [A3, B, C] }, taxonomy);
    store.apply({ ...none, references: [{ ...A3, title: "Plate A3" }] }); // supersedes the reset's refresh
    await settle();
    expect(plateSrc()).toBe(src(A3));
  });

  it("change_at_mount_still_paints_the_plate", async () => {
    view.destroy();
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    store = createStore(library, taxonomy);
    view = mountReference(document.body, api, store);
    store.apply({ ...none, references: [{ ...A, title: "Plate A2" }] }); // before the first related() returns
    await settle();
    expect(plateSrc()).toBe(src(A));
  });

  it("the Library tab says how many are untagged, and nothing once every picture has a tag", () => {
    const tab = (root: ParentNode = document) => root.querySelector('[data-view-tab="inbox"]')!.textContent!.trim();
    expect(tab(new DOMParser().parseFromString(html, "text/html"))).toBe("Library"); // before a library is open
    expect(tab()).toBe("Library 1 untagged"); // C
    store.apply({ ...none, references: [{ ...C, tags: B.tags }] });
    expect(tab()).toBe("Library");
  });

  it("says once per tab what a score means, and only where one shows", async () => {
    const notes = (pane: string) => [...document.querySelectorAll(`${pane} .score-note`)].map((n) => n.textContent);
    const both = (r: Reference) => ({ ...r, tags: [r.tags[0], tag(`${r.id}3`, "sequence", "rhythm", "sequence-feature")] });
    store.apply({ ...none, references: [both(A), both(B)] });
    await settle();
    expect(document.querySelectorAll("#pane-callouts .thumbs")).toHaveLength(2);
    expect(notes("#pane-callouts")).toEqual([SCORE_NOTE]);
    expect($("#pane-callouts .thumbs").nextElementSibling!.classList).toContain("score-note"); // under the first numbers
    expect(notes("#pane-ranked")).toEqual([SCORE_NOTE]);
    view.show("c"); // untagged: no number
    await settle();
    expect([...notes("#pane-callouts"), ...notes("#pane-ranked")]).toEqual([]);
  });

  it("unrelated_change_does_not_refresh", async () => {
    const calls = vi.mocked(api.related).mock.calls.length;
    $("#pane-callouts .call").dataset.mark = "kept";
    store.apply({ ...none, references: [ref("u", "Plate U", [tag("u1", "infer")])] });
    await settle();
    expect(vi.mocked(api.related).mock.calls.length).toBe(calls);
    expect($("#pane-callouts .call").dataset.mark).toBe("kept");
    expect($("#lib-count").textContent).toBe("4 references"); // the status line still updates
    // a reference that now shares a technique with the focus does refresh
    store.apply({ ...none, references: [ref("s", "Plate S", [tag("s1", "differentiate", "silhouette", "differentiate-feature")])] });
    await settle();
    expect(vi.mocked(api.related).mock.calls.length).toBe(calls + 1);
  });

  it("link_only_change_refreshes", async () => {
    const calls = vi.mocked(api.related).mock.calls.length;
    store.apply({ ...none, links: [{ id: "l1", fromRef: "a", toRef: "b", why: "x" }] });
    await settle();
    expect(vi.mocked(api.related).mock.calls.length).toBe(calls + 1);
  });

  it("no_private_fetch", () => {
    expect(api.openLibrary).not.toHaveBeenCalled();
    expect(api.getTaxonomy).not.toHaveBeenCalled();
  });

  // ---------- Plan 6 Task 3b, design review F1 and F2 ----------
  it("lab_actions_one_row (F1): Tag, Link, Boards and the lightbox share one row, apart from the readout", () => {
    const row = $(".work > .lab-actions");
    expect([...row.querySelectorAll("button")].map((b) => b.className)).toEqual(["tag-open", "link-handle", "boards-open", "lb-open", "details-open", "trash-open", "text-btn anim-btn"]); // Task 3c adds Details…, the artist update Move to Trash and Pause
    expect(row.querySelector<HTMLElement>(".anim")!.hidden).toBe(true); // only for an animated picture
    expect(row.contains($("#lab-meta"))).toBe(false);
    expect($("#lab").contains(row)).toBe(false); // design judgement #7: a toolbar above the card, not on it
    expect(row.nextElementSibling).toBe($("#lab"));
  });

  it("readout_drops_what_the_credit_repeats (F2): only the credit shrinks, with its full text as a tooltip", async () => {
    const credit = "Henri de Toulouse-Lautrec. Divan Japonais, 1893. The Art Institute of Chicago";
    store.apply({ ...none, references: [{ ...A, creator: "Toulouse-Lautrec", year: "1893", credit }] });
    await settle();
    const spans = [...document.querySelectorAll<HTMLElement>("#lab-meta span")];
    expect(spans.map((s) => s.textContent)).toEqual([credit, "Gray card", "Value view off"]);
    expect(spans[0].classList.contains("lab-credit")).toBe(true);
    expect(spans[0].title).toBe(credit);
    // A credit that doesn't name them keeps the creator and year.
    store.apply({ ...none, references: [{ ...A, creator: "Hokusai", year: "1831", credit: "The Art Institute of Chicago" }] });
    await settle();
    expect([...document.querySelectorAll("#lab-meta span")].map((s) => s.textContent)).toEqual(["Hokusai", "1831", "The Art Institute of Chicago", "Gray card", "Value view off"]);
  });

  it("unknown_op_is_neutral", async () => {
    store.apply({ ...none, references: [ref("q", "Plate Q", [tag("q1", "provoke")])] });
    view.show("q");
    await settle();
    for (const el of [$("#pane-callouts .call"), $("#boxes .box")]) {
      // Set through the CSSOM (applyCss, Plan 6 CSP), so read the property, not the attribute text.
      expect(el.style.getPropertyValue("--c").trim()).toBe("var(--ink-2)");
      expect(el.getAttribute("style")).not.toContain("--diff");
      expect(el.hasAttribute("data-css")).toBe(false);
    }
  });

  it("t_opens_the_picker_for_the_focused_reference", () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    const pickers = document.querySelectorAll<HTMLElement>(".margin .picker");
    expect(pickers).toHaveLength(1);
    expect(pickers[0].dataset.ref).toBe("a");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true })); // still one
    expect(document.querySelectorAll(".margin .picker")).toHaveLength(1);
  });

  it("tag_button_on_the_plate_opens_the_picker", () => {
    const btn = document.querySelector<HTMLButtonElement>(".lab-actions .tag-open")!;
    expect(btn.textContent).toBe("Tag…");
    btn.click();
    expect(document.querySelector<HTMLElement>(".margin .picker")?.dataset.ref).toBe("a");
  });

  it("digits_do_not_pin_while_the_picker_is_open", () => {
    const pins = () => [...document.querySelectorAll(".pin")].map((p) => p.getAttribute("aria-pressed"));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    const picker = document.querySelector<HTMLElement>(".margin .picker")!;
    picker.querySelector(".pk-ops")!.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    expect(pins()).toEqual(["false", "false"]);
  });

  it("picker_closes_when_the_focus_moves", async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    view.show("b");
    await settle();
    expect(document.querySelector(".margin .picker")).toBeNull();
  });

  it("typing_in_picker_search_does_not_pin", () => {
    const picker = document.createElement("div");
    picker.className = "picker";
    picker.innerHTML = "<input>";
    document.body.append(picker);
    const pins = () => [...document.querySelectorAll(".pin")].map((p) => p.getAttribute("aria-pressed"));
    picker.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
    expect(pins()).toEqual(["false", "false"]);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
    expect(pins()).toEqual(["false", "true"]);
  });

  it("azerty_digit_pins: the unshifted é on Digit2 pins callout 2 (M3)", () => {
    const pins = () => [...document.querySelectorAll(".pin")].map((p) => p.getAttribute("aria-pressed"));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "é", code: "Digit2", bubbles: true }));
    expect(pins()).toEqual(["false", "true"]);
  });

  // ---------- Task 10: the minimal lightbox (SPEC §6.6) ----------
  const keyOn = (k: string, el: Element = document.activeElement ?? document.body) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

  it("l_opens_the_lightbox_and_v_stays_inside", () => {
    keyOn("l", document.body);
    expect($(".lightbox").getAttribute("aria-label")).toContain("Plate A");
    const lbValue = () => document.body.classList.contains("value"); // one switch for every view (p6)
    const before = lbValue(); // it starts from the Reference view's value state (body.value)
    expect(before).toBe(document.body.classList.contains("value"));
    const checked = $<HTMLInputElement>("#value").checked;
    keyOn("v");
    expect(lbValue()).toBe(!before);
    expect($<HTMLInputElement>("#value").checked).toBe(!checked); // the status bar's tick box says so
    keyOn("Escape");
    expect(document.querySelector(".lightbox")).toBeNull();
    expect($<HTMLInputElement>("#value").checked).toBe(!checked);
  });

  it("lightbox_keys_never_reach_the_view_from_body", () => {
    keyOn("l", document.body);
    const checked = $<HTMLInputElement>("#value").checked;
    (document.activeElement as HTMLElement).blur(); // a click on blank lightbox space
    keyOn("v", document.body);
    expect($<HTMLInputElement>("#value").checked).toBe(!checked); // once, by the lightbox
    (document.activeElement as HTMLElement).blur();
    keyOn("t", document.body);
    expect(document.querySelector(".margin .picker")).toBeNull();
    (document.activeElement as HTMLElement).blur();
    keyOn("Escape", document.body);
    expect(document.querySelector(".lightbox")).toBeNull();
  });

  it("open_lightbox_button_on_the_plate", () => {
    const btn = $<HTMLButtonElement>(".lab-actions .lb-open");
    expect(btn.textContent).toBe("Open lightbox");
    btn.focus();
    btn.click();
    expect(document.querySelector(".lightbox")).not.toBeNull();
    keyOn("Escape");
    expect(document.activeElement).toBe(btn); // focus returns to the opener
  });

  it("tagging a region drawn while zoomed in keeps the zoom (Task 8 F2)", async () => {
    $<HTMLButtonElement>(".lab-actions .lb-open").click();
    const stage = $(".lb-stage");
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    keyOn("0", stage);
    for (let i = 0; i < 5; i++) keyOn("+", stage); // 150% to about 458%
    const zoom = $(".lb-zoom").textContent;
    expect(zoom).toBe("458%");
    for (const [type, x, y] of [["pointerdown", 300, 200], ["pointermove", 420, 320], ["pointerup", 420, 320]] as const)
      stage.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));
    expect($(".lightbox .lb-side .picker")).not.toBeNull();
    keyOn("1"); // the first operation, in the picker
    keyOn("Enter"); // a partial tag for the region
    await settle();
    expect(api.addTags).toHaveBeenCalled();
    expect($(".lb-zoom").textContent).toBe(zoom); // the View survives the save and the re-render
  });

  it("region_drag_docks_the_picker_inside_the_lightbox", async () => {
    keyOn("t", document.body); // a margin picker is open first
    $<HTMLButtonElement>(".lab-actions .lb-open").click();
    expect(document.querySelector(".margin .picker")).toBeNull(); // it would sit behind the modal
    const stage = $(".lb-stage");
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    // plate 300×400 → left 175, width 450, height 600; drag 0.1,0.1 → 0.4,0.5
    for (const [type, fx, fy] of [["pointerdown", 0.1, 0.1], ["pointermove", 0.4, 0.5], ["pointerup", 0.4, 0.5]] as const)
      stage.dispatchEvent(new MouseEvent(type, { clientX: 175 + fx * 450, clientY: fy * 600, button: 0, bubbles: true }));
    const picker = $(".lightbox .lb-side .picker");
    expect(picker.dataset.ref).toBe("a");
    expect(picker.contains(document.activeElement)).toBe(true);
    keyOn("1"); // the first operation
    keyOn("Enter"); // a partial tag for the region
    await settle();
    const [refId, tags] = vi.mocked(api.addTags).mock.calls[0];
    expect(refId).toBe("a");
    expect(tags[0].operationId).toBe("differentiate");
    for (const [k, v] of Object.entries({ x: 0.1, y: 0.1, w: 0.3, h: 0.4 })) expect(tags[0].region![k as "x"]).toBeCloseTo(v, 6);
    // the picker closed after tagging: focus is back in the lightbox, so v is heard once, there
    expect(document.querySelector(".lightbox .picker")).toBeNull();
    expect($(".lightbox").contains(document.activeElement)).toBe(true);
    const checked = $<HTMLInputElement>("#value").checked;
    keyOn("v");
    expect($<HTMLInputElement>("#value").checked).toBe(!checked);
  });

  /** Opens the lightbox on "a" and drags a box, so a picker docks inside it. */
  function dockPickerInLightbox() {
    $<HTMLButtonElement>(".lab-actions .lb-open").click();
    const stage = $(".lb-stage");
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    for (const [type, fx, fy] of [["pointerdown", 0.1, 0.1], ["pointerup", 0.4, 0.5]] as const)
      stage.dispatchEvent(new MouseEvent(type, { clientX: 175 + fx * 450, clientY: fy * 600, button: 0, bubbles: true }));
    return $(".lightbox .picker");
  }

  it("closing_the_lightbox_closes_its_docked_picker", () => {
    const real = store.subscribe.bind(store);
    const unsubs: ReturnType<typeof vi.fn>[] = [];
    vi.spyOn(store, "subscribe").mockImplementation((fn) => {
      const u = vi.fn(real(fn));
      unsubs.push(u);
      return u;
    });
    dockPickerInLightbox(); // subscribes the lightbox, then the picker
    expect(unsubs).toHaveLength(2);
    $<HTMLButtonElement>(".lightbox .lb-close").click(); // closed with the picker still docked
    expect(document.querySelector(".lightbox")).toBeNull();
    expect(unsubs[1]).toHaveBeenCalledTimes(1); // the picker unsubscribed: no detached picker left on the store
    // view.ts dropped it: digits pin callouts again, and t opens a fresh margin picker
    keyOn("t", document.body);
    expect(document.querySelectorAll(".picker")).toHaveLength(1);
    expect(document.querySelector(".margin .picker")).not.toBeNull();
  });

  it("showing_another_reference_closes_the_lightbox", async () => {
    keyOn("l", document.body);
    view.show("a"); // the same reference: it stays
    expect(document.querySelector(".lightbox")).not.toBeNull();
    view.show("b"); // e.g. "Show" on a duplicate in the intake notice
    expect(document.querySelector(".lightbox")).toBeNull();
    await settle();
    expect($("#ref-id").textContent).toBe("b");
  });

  it("notice_over_the_lightbox_takes_focus_and_keys", () => {
    dockPickerInLightbox();
    const notice = $("#import-notice");
    notice.hidden = false;
    const dismiss = $<HTMLButtonElement>("#import-dismiss");
    dismiss.focus();
    expect(document.activeElement).toBe(dismiss); // the lightbox's focus guard lets a notice keep focus
    const checked = $<HTMLInputElement>("#value").checked;
    keyOn("v", dismiss); // nor does a key there reach the Reference view behind the modal
    expect($<HTMLInputElement>("#value").checked).toBe(checked);
    dismiss.click();
    expect(notice.hidden).toBe(true); // its button works
    expect(document.querySelector(".lightbox")).not.toBeNull();
  });

  // ---------- Task 11: the AND/OR technique filter (SPEC §5a) ----------
  // The scored rows only: "Linked by you" stays above them under a filter (Plan 4 Task 4, R13).
  const rows = () => [...document.querySelectorAll<HTMLElement>("#pane-ranked .row:not(.linked)")].map((r) => r.dataset.go);
  const chips = () => [...document.querySelectorAll<HTMLElement>("#pane-ranked .chip")].map((c) => c.textContent?.replace("×", "").trim());
  const pressed = () => document.querySelector("#pane-ranked [data-mode][aria-pressed='true']")?.textContent;
  const byCallout = (tech: string) => $<HTMLButtonElement>(`#pane-callouts [data-filter="${tech}"]`).click();
  /** A's partial tag becomes Rhythm, and D has only Rhythm: A = {silhouette, rhythm}, B = {silhouette}, D = {rhythm}. */
  async function withRhythm() {
    const A2 = { ...A, tags: [A.tags[0], tag("a2", "sequence", "rhythm", "sequence-feature")] };
    store.apply({ ...none, references: [A2, ref("d", "Plate D", [tag("d1", "sequence", "rhythm", "sequence-feature")])] });
    await settle();
  }

  it("filter_two_chips_all_of_leaves_single_match", async () => {
    await withRhythm();
    const calls = vi.mocked(api.related).mock.calls.length;
    $("#pane-callouts .call").dataset.mark = "kept";
    byCallout("silhouette");
    byCallout("rhythm");
    byCallout("rhythm"); // choosing it again keeps it, never toggles it off
    expect($("#pane-ranked").hidden).toBe(false);
    expect(chips()).toEqual(["Silhouette", "Rhythm"]);
    expect(pressed()).toBe("Any of"); // the default
    expect(rows()[0]).toBe("b"); // ranked by related score: b scores 0.8
    expect(new Set(rows())).toEqual(new Set(["a", "b", "d"]));
    $<HTMLButtonElement>('#pane-ranked [data-mode="and"]').click();
    expect(rows()).toEqual(["a"]);
    expect(pressed()).toBe("All of");
    expect(document.activeElement).toBe($('#pane-ranked [data-mode="and"]')); // keyboard focus survives the re-render
    // view state only: no new scores, no store Change, the callouts untouched
    expect(vi.mocked(api.related).mock.calls.length).toBe(calls);
    expect($("#pane-callouts .call").dataset.mark).toBe("kept");
    expect(api.undo).not.toHaveBeenCalled();
  });

  it("compare_from_a_filtered_ranked_row_closes_back_to_it (Task 7 review I2)", async () => {
    vi.mocked(api.scorePair).mockResolvedValue({ id: "b", score: 0.5, sharedTechniques: [], sharedBranches: [] });
    view.destroy();
    view = mountReference(document.body, api, store, { openCompare: makeOpenCompare(document.body, api, store) });
    await view.ready;
    view.show("a");
    await settle();
    const pin = $<HTMLButtonElement>("#pane-callouts .call .pin");
    pin.click(); // the artist pins a callout first (re-review I2)
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    byCallout("silhouette");
    expect(chips()).toEqual(["Silhouette"]);
    const row = $<HTMLButtonElement>('#pane-ranked .row[data-go="b"]');
    row.focus();
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true })); // Shift+Enter arrives so
    await settle();
    const cmp = $(".compare");
    cmp.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".compare")).toBeNull();
    expect(chips()).toEqual(["Silhouette"]); // the filter is kept
    expect($("#ref-id").textContent).toBe("a"); // no navigation
    expect(document.activeElement).toBe(row); // focus is back on the row
    expect(pin.getAttribute("aria-pressed")).toBe("true"); // Compare's Esc never reaches the Reference view's Esc
  });

  it("the Library's own mode switch never touches the Related filter", async () => {
    byCallout("silhouette");
    document.body.insertAdjacentHTML("beforeend", `<button id="lib-mode" data-mode="all">All</button>`);
    $("#lib-mode").click();
    expect(pressed()).toBe("Any of");
    $("#lib-mode").remove();
  });

  it("t11: filtered by a technique, a row outlines the region that has it", async () => {
    const region = { x: 0.5, y: 0.5, w: 0.5, h: 0.25 };
    store.apply({ ...none, references: [{ ...B, tags: [{ ...B.tags[0], region }] }] });
    await settle();
    const outline = () => $('#pane-ranked .row[data-go="b"]').querySelector<HTMLElement>(".treg");
    expect(outline()).toBeNull(); // no filter: the plain picture
    byCallout("silhouette");
    expect(outline()!.style.width).toBe("19.5px"); // half of a 3:4 plate in 52 px
    expect($('#pane-ranked .row[data-go="a"]').querySelector(".treg")).toBeNull(); // its tag is on the whole picture
  });

  it("filter_show_clears_chips", async () => {
    byCallout("silhouette");
    $<HTMLButtonElement>('#pane-ranked [data-mode="and"]').click();
    expect(chips()).toEqual(["Silhouette"]);
    view.show("b");
    await settle();
    expect(chips()).toEqual([]);
    expect($("#pane-ranked").textContent).toContain("related · strongest first");
    byCallout("silhouette");
    expect(pressed()).toBe("Any of"); // the mode resets too
  });

  it("filter_chip_ink_and_remove", async () => {
    await withRhythm();
    byCallout("silhouette");
    byCallout("rhythm");
    const chip = $("#pane-ranked .chip");
    expect(chip.style.getPropertyValue("--c")).toBe("var(--diff)"); // opInk of Silhouette's operation
    // the ink is set through the CSSOM: no inline style in the markup beyond that one property
    expect(document.querySelectorAll("#pane-ranked [style]:not(.chip)")).toHaveLength(0);
    expect(chip.getAttribute("style")).toBe("--c: var(--diff);");
    const x = $<HTMLButtonElement>("#pane-ranked .chip-x");
    expect(x.getAttribute("aria-label")).toBe("Remove Silhouette from the filter");
    x.click();
    expect(chips()).toEqual(["Rhythm"]);
    expect(document.activeElement).toBe($('#pane-ranked .chip-x[data-untoggle="rhythm"]'));
    $<HTMLButtonElement>("#pane-ranked .chip-x").click();
    expect(chips()).toEqual([]);
    expect(document.activeElement).toBe($('.m-tab[data-pane="ranked"]'));
  });

  it("search_hit_navigates_first (Plan 3 R5)", async () => {
    view.destroy();
    const seen: string[] = [];
    const onNavigate = vi.fn(() => {
      const asked = vi.mocked(api.related).mock.calls.some(([id]) => id === "b");
      const ranked = $('.m-tab[data-pane="ranked"]').getAttribute("aria-selected");
      seen.push(`related(b)=${asked} ranked=${ranked}`);
    });
    view = mountReference(document.body, api, store, { onNavigate });
    await view.ready;
    view.show("a");
    await settle();
    vi.mocked(api.related).mockClear();
    const q = $<HTMLInputElement>("#q");
    vi.mocked(api.search).mockResolvedValue(found([{ kind: "reference", id: "b", field: "title" }]));
    q.value = "plate b";
    q.dispatchEvent(new Event("input"));
    await settle();
    $('#q-results li[data-r="b"]').click();
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(api.related).toHaveBeenCalledWith("b");
    vi.mocked(api.search).mockResolvedValue(found([{ kind: "technique", id: "rhythm", operationId: "sequence", count: 0 }]));
    q.value = "rhy";
    q.dispatchEvent(new Event("input"));
    await settle();
    $('#q-results li[data-t="rhythm"]').click();
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect($('.m-tab[data-pane="ranked"]').getAttribute("aria-selected")).toBe("true");
    expect(seen).toEqual(["related(b)=false ranked=false", "related(b)=true ranked=false"]);
  });

  // ---------- Task 9 carry-ins ----------
  it("filtered_ranked_refreshes_for_a_change_outside_the_focus (Task 11 carry-in)", async () => {
    vi.mocked(api.search).mockResolvedValue(found([{ kind: "technique", id: "rhythm", operationId: "sequence", count: 0 }]));
    const q = $<HTMLInputElement>("#q");
    q.value = "rhy";
    q.dispatchEvent(new Event("input"));
    await settle();
    $('#q-results li[data-t="rhythm"]').click();
    expect($("#pane-ranked").textContent).toContain("No reference has any of these yet.");
    // shares nothing with the focus, but carries the filtered technique
    store.apply({ ...none, references: [ref("u", "Plate U", [tag("u1", "sequence", "rhythm", "sequence-x")])] });
    await settle();
    expect($("#pane-ranked").textContent).toContain("Plate U");
  });

  it("filtered_ranked_refreshes_when_a_ranked_reference_loses_its_tag (Task 11 carry-in)", async () => {
    vi.mocked(api.search).mockResolvedValue(found([{ kind: "technique", id: "rhythm", operationId: "sequence", count: 0 }]));
    const q = $<HTMLInputElement>("#q");
    q.value = "rhy";
    q.dispatchEvent(new Event("input"));
    await settle();
    $('#q-results li[data-t="rhythm"]').click();
    store.apply({ ...none, references: [ref("u", "Plate U", [tag("u1", "sequence", "rhythm", "sequence-x")])] });
    await settle();
    expect($("#pane-ranked").textContent).toContain("Plate U"); // U is now in S.ranked
    expect($('#pane-ranked .row[data-go="u"] .sc').textContent).toBe(""); // it matches, but shares nothing: no "0.00"
    // U loses the filtered technique: it shares nothing with the focus, but it was ranked
    store.apply({ ...none, references: [ref("u", "Plate U", [tag("u1", "infer")])] });
    await settle();
    expect($("#pane-ranked").textContent).not.toContain("Plate U");
    expect($("#pane-ranked").textContent).toContain("No reference has any of these yet.");
  });

  it("filter_by_this_moves_focus_to_the_ranked_tab (Task 11 carry-in)", () => {
    $<HTMLButtonElement>("#pane-callouts .filter-by").click();
    expect(document.activeElement).toBe($('.m-tab[data-pane="ranked"]'));
  });

  it("modifier_combos_are_left_to_the_browser (Task 7 carry-in)", () => {
    const pins = () => [...document.querySelectorAll(".pin")].map((p) => p.getAttribute("aria-pressed"));
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true, ...init }));
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true, ...init }));
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true, ...init }));
    }
    expect($<HTMLInputElement>("#value").checked).toBe(false);
    expect(pins()).toEqual(["false", "false"]);
    expect(document.querySelector(".margin .picker")).toBeNull();
  });

  it("alt_left_still_goes_back", async () => {
    $<HTMLButtonElement>('#pane-callouts .thumb[data-go="b"]').click();
    await settle();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }));
    await settle();
    expect($("#ref-id").textContent).toBe("a");
  });

  it("view_keys_sleep_while_another_view_shows, all but V: Value view is one switch for every view", () => {
    document.body.dataset.view = "inbox";
    const v = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true }));
    v();
    expect($<HTMLInputElement>("#value").checked).toBe(true);
    v();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    delete document.body.dataset.view;
    expect($<HTMLInputElement>("#value").checked).toBe(false);
    expect(document.querySelector(".margin .picker")).toBeNull();
  });

  it("library_switch_clears_the_back_trail (Task 7 carry-in)", async () => {
    $<HTMLButtonElement>('#pane-callouts .thumb[data-go="b"]').click();
    await settle();
    expect($<HTMLButtonElement>("#back").disabled).toBe(false);
    store.apply({ ...none, canUndo: true, canRedo: true }); // an undo trail exists before the switch
    expect([store.canUndo, store.canRedo]).toEqual([true, true]);
    store.reset({ ...library, root: "D:\\other" }, taxonomy);
    await settle();
    expect($<HTMLButtonElement>("#back").disabled).toBe(true);
    expect([store.canUndo, store.canRedo]).toEqual([false, false]);
  });

  it("specimen_is_the_drop_target_so_region_boxes_do_not_hide_it (Task 12 item 4)", async () => {
    // #boxes lies over #plate (inset: 0), so the hit-test lands on a .box: the target must contain both.
    expect($("#specimen").dataset.refDrop).toBe("a");
    const box = $("#boxes .box");
    expect(box.closest<HTMLElement>("[data-ref-drop]")?.dataset.refDrop).toBe("a");
    view.show("b");
    await settle();
    expect($("#specimen").dataset.refDrop).toBe("b");
  });

  it("filter_from_search_and_empty_copy", async () => {
    vi.mocked(api.search).mockResolvedValue(found([{ kind: "technique", id: "rhythm", operationId: "sequence", count: 0 }]));
    const q = $<HTMLInputElement>("#q");
    q.value = "rhy";
    q.dispatchEvent(new Event("input"));
    await settle();
    $('#q-results li[data-t="rhythm"]').click();
    expect(chips()).toEqual(["Rhythm"]);
    expect($("#pane-ranked").textContent).toContain("No reference has any of these yet.");
    $<HTMLButtonElement>('#pane-ranked [data-mode="and"]').click();
    expect($("#pane-ranked").textContent).toContain("No reference has all of these yet.");
  });

  // ---------- artist update ----------
  const press = (k: string) => {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(e);
    return e;
  };
  async function searchFor(q: string, hits: Hit[]) {
    vi.mocked(api.search).mockResolvedValue(found(hits));
    const box = $<HTMLInputElement>("#q");
    box.focus();
    box.value = q;
    box.dispatchEvent(new Event("input"));
    await settle();
  }
  const SIL: Hit = { kind: "technique", id: "silhouette", operationId: "differentiate", count: 2 };

  it("d1 e1 t1: with the real CSS, no button in the filtered pane is a window-wide backdrop", () => {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/styles.css", "utf8");
    document.head.append(style);
    byCallout("silhouette");
    const buttons = [...document.querySelectorAll<HTMLElement>("#pane-ranked button")];
    expect(buttons.some((b) => b.id === "clear-filter")).toBe(true);
    expect(buttons.filter((b) => getComputedStyle(b).position === "fixed" || b.matches(".settings"))).toEqual([]);
    style.remove();
  });

  it("d1 e1 t1: a filtered row opens its picture and the filter stays, Back included; only Clear clears", async () => {
    byCallout("silhouette");
    const row = $<HTMLButtonElement>('#pane-ranked .row[data-go="b"]');
    row.focus();
    row.click();
    await settle();
    expect($("#ref-id").textContent).toBe("b");
    expect(chips()).toEqual(["Silhouette"]);
    expect($("#pane-ranked").hidden).toBe(false);
    expect((document.activeElement as HTMLElement).dataset.go).toBe("b"); // the keyboard stays in the list
    $("#back").click();
    await settle();
    expect($("#ref-id").textContent).toBe("a");
    expect(chips()).toEqual(["Silhouette"]);
    $("#clear-filter").click();
    expect(chips()).toEqual([]);
  });

  it("s3: choosing a result leaves the search box, so the next key is a shortcut", async () => {
    await searchFor("plate b", [{ kind: "reference", id: "b", field: "title" }]);
    press("Enter");
    await settle();
    expect(document.activeElement).not.toBe($("#q"));
    press("b");
    expect(document.querySelector(".board-menu")).not.toBeNull();
    expect($<HTMLInputElement>("#q").value).toBe("");
    await searchFor("sil", [SIL]);
    press("Enter");
    expect(document.activeElement).toBe($('.m-tab[data-pane="ranked"]')); // beside the results
    press("t");
    expect(document.querySelector(".picker")).not.toBeNull();
  });

  it("t5: every shortcut is spent, so its letter never types into the field it opens", () => {
    for (const k of ["k", "K", "b", "t", "/", "v", "1"]) {
      expect([k, press(k).defaultPrevented]).toEqual([k, true]);
      document.querySelectorAll<HTMLElement>(".le-cancel, .bm-close").forEach((b) => b.click());
      (document.activeElement as HTMLElement).blur();
      if (k === "t") document.querySelector(".picker")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }
    expect(press("l").defaultPrevented).toBe(true);
    press("Escape");
    expect(press("j").defaultPrevented).toBe(false); // not a shortcut: left alone
  });

  it("d3 d9: the Reference view gives search its board, and says which field matched", async () => {
    store.apply({ ...none, references: [{ ...B, creator: "Claude Monet", folder: "Harbour/night", note: "Gulls at dusk" }], boards: [{ id: "bd", name: "Night", referenceIds: ["b"] }] });
    store.setScope("bd");
    await searchFor("monet", [{ kind: "reference", id: "b", field: "creator" }]);
    expect(api.search).toHaveBeenLastCalledWith("monet", "bd");
    const why = () => $('#q-results li[data-r="b"] small').textContent;
    expect(why()).toBe("artist: Claude Monet");
    await searchFor("harbour", [{ kind: "reference", id: "b", field: "folder" }]);
    expect(why()).toBe("folder: Harbour/night");
    await searchFor("plate b", [{ kind: "reference", id: "b", field: "title" }]);
    expect(why()).toBe("title");
    await searchFor("gulls", [SIL, { kind: "reference", id: "b", field: "note" }]);
    expect(why()).toBe("note: Gulls at dusk");
  });

  it("t4: a tag chip and its region box light each other", () => {
    press("t");
    const chip = $('.margin .pk-chip[data-i="1"]');
    const box = $('.box[data-i="1"]');
    chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(box.classList.contains("is-hot")).toBe(true);
    chip.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    expect(box.classList.contains("is-hot")).toBe(false);
    box.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(chip.classList.contains("is-hot")).toBe(true);
    box.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    chip.focus();
    expect(box.classList.contains("is-hot")).toBe(true);
    $(".pk-search").focus();
    expect(box.classList.contains("is-hot")).toBe(false);
  });

  it("t6: choosing a search result closes an open Tag, Link or Boards panel", async () => {
    for (const [k, panel] of [["t", ".picker"], ["k", ".link-editor"], ["b", ".board-menu"]]) {
      (document.activeElement as HTMLElement).blur();
      press(k);
      expect(document.querySelector(panel)).not.toBeNull();
      await searchFor("sil", [SIL]);
      $('#q-results li[data-t="silhouette"]').click();
      expect(document.querySelector(panel)).toBeNull();
      expect($("#pane-ranked").hidden).toBe(false);
      press(k);
      await searchFor("plate a", [{ kind: "reference", id: "a", field: "title" }]); // the picture already open
      $('#q-results li[data-r="a"]').click();
      expect(document.querySelector(panel)).toBeNull();
    }
  });
});

describe("notices", () => {
  beforeEach(() => {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  });

  it("open_warning_is_shown_in_notice", async () => {
    const api = fakeApi();
    const warning = "library.json could not be read, so Horus opened its backup <b>library.bak.json</b>.";
    const view = mountReference(document.body, api, createStore({ ...library, warning }, taxonomy));
    await view.ready;
    const notice = document.querySelector<HTMLElement>("#import-notice")!;
    expect(notice.hidden).toBe(false);
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.querySelector("[data-body]")!.textContent).toContain(warning); // escaped, not markup
    expect(notice.querySelector("b")).toBeNull();
    document.querySelector<HTMLButtonElement>("#import-dismiss")!.click();
    expect(notice.hidden).toBe(true);
    view.destroy();
  });

  it("open_warning_is_shown_in_notice for a library handed over by first run", async () => {
    const api = fakeApi();
    const view = mountReference(document.body, api, createStore({ ...library, warning: "Demo image d07 was not imported." }, taxonomy));
    await view.ready;
    const notice = document.querySelector<HTMLElement>("#import-notice")!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("Demo image d07 was not imported.");
    view.destroy();
  });

  it("warning_shows_once_in_the_notice_not_the_status_bar (Plan 1 QA carry-in)", async () => {
    const warning = "taxonomy.json could not be read";
    const view = mountReference(document.body, fakeApi(), createStore({ ...library, warning }, taxonomy));
    await view.ready;
    const src = document.querySelector<HTMLElement>("#data-source")!;
    expect([src.textContent, src.title]).toEqual(["Library: lib", "C:\\lib"]);
    expect(document.querySelector("#import-notice [data-body]")!.textContent).toContain(warning);
    view.destroy();
  });

  it("reset_without_warning_clears_the_warning_notice (Task 7 carry-in)", async () => {
    const store = createStore({ ...library, warning: "taxonomy.json could not be read" }, taxonomy);
    const view = mountReference(document.body, fakeApi(), store);
    await view.ready;
    const notice = document.querySelector<HTMLElement>("#import-notice")!;
    expect(notice.hidden).toBe(false);
    store.reset({ ...library, root: "D:\\b", warning: null }, taxonomy);
    expect(notice.hidden).toBe(true);
    view.destroy();
  });

  it("warning_shown_from_store", async () => {
    const store = createStore({ ...library, warning: "taxonomy.json could not be read" }, taxonomy);
    const view = mountReference(document.body, fakeApi(), store);
    await view.ready;
    const body = document.querySelector<HTMLElement>("#import-notice [data-body]")!;
    expect(body.textContent).toContain("taxonomy.json could not be read");
    store.reset({ ...library, root: "D:\\b", warning: "Demo image d07 was not imported." }, taxonomy);
    expect(body.textContent).toContain("Demo image d07 was not imported.");
    expect(body.textContent).not.toContain("taxonomy.json");
    view.destroy();
  });

  it("import_warnings_are_listed", () => {
    const out = summaryHTML({
      added: ["d"],
      duplicates: [],
      skipped: [],
      warnings: [["C:\\in\\p3 <red>.png", "ICC profile could not be parsed; colours left unconverted"]],
    });
    const el = document.createElement("div");
    el.innerHTML = out;
    expect(el.textContent).toContain("Added 1 to the Inbox");
    expect(el.textContent).toContain("p3 <red>.png");
    expect(el.textContent).toContain("approximate colors");
    expect(el.querySelector("red")).toBeNull();
  });
});

// ---------- Plan 4 Task 4: links you draw yourself ----------
describe("links you draw", () => {
  let api: Api;
  let store: Store;
  let view: ReturnType<typeof mountReference>;
  const none = { references: [], removed: [], canUndo: true, canRedo: false };
  const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
  async function mount(related: Record<string, Scored[]> = scored) {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    api = fakeApi();
    api.related = vi.fn(async (id: string) => related[id] ?? []);
    store = createStore(library, taxonomy);
    view = mountReference(document.body, api, store);
    await view.ready;
    view.show("a");
    await settle();
  }
  afterEach(() => view.destroy());

  it("lists 'Linked by you' first in Ranked, with no score for an unrelated link", async () => {
    await mount();
    const pane = $("#pane-ranked");
    const heading = pane.querySelector(".group-head")!;
    expect(heading.textContent).toBe("Linked by you");
    const scoredRow = pane.querySelector(".row:not(.linked)")!;
    expect(heading.compareDocumentPosition(scoredRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const linked = pane.querySelector<HTMLElement>(".row.linked")!;
    expect(linked.dataset.go).toBe("c");
    expect(linked.textContent).toContain("same mood");
    expect(linked.textContent).toContain("not related by technique");
  });

  it("a linked reference that also scores appears once, with its score", async () => {
    await mount({ ...scored, a: [...scored.a, { id: "c", score: 0.5, sharedTechniques: [], sharedBranches: ["differentiate-feature"] }] });
    const ids = [...document.querySelectorAll<HTMLElement>("#pane-ranked .row")].map((r) => r.dataset.go);
    expect(ids).toEqual(["c", "b"]);
    expect($("#pane-ranked .row.linked").textContent).toContain("0.50");
  });

  it("Related is one Tab stop, and the arrow keys go through it (E1-6)", async () => {
    await mount();
    const rows = () => [...document.querySelectorAll<HTMLElement>("#pane-ranked .row")];
    const press = (k: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    $('.m-tab[data-pane="ranked"]').click();
    expect(rows().map((r) => r.tabIndex)).toEqual([0, -1]);
    rows()[0].focus();
    press("ArrowDown");
    expect([document.activeElement, ...rows().map((r) => r.tabIndex)]).toEqual([rows()[1], -1, 0]);
    press("ArrowDown"); // the last one
    expect(document.activeElement).toBe(rows()[1]);
    press("Home");
    expect([document.activeElement, ...rows().map((r) => r.tabIndex)]).toEqual([rows()[0], 0, -1]);
    press("End");
    expect(document.activeElement).toBe(rows()[1]);
  });

  it("keeps 'Linked by you' under a technique filter", async () => {
    await mount();
    $<HTMLButtonElement>('#pane-callouts [data-filter="silhouette"]').click();
    expect($("#pane-ranked .filter")).not.toBeNull();
    expect($("#pane-ranked .row.linked").dataset.go).toBe("c");
  });

  it("a filter keeps the note on scores while a linked picture shows one, and only then", async () => {
    const filtered = async (a: Scored[]) => {
      await mount({ ...scored, a });
      $<HTMLButtonElement>('#pane-callouts [data-filter="silhouette"]').click();
      const numbers = [...document.querySelectorAll("#pane-ranked .sc")].map((e) => e.textContent).filter((n) => /\d/.test(n!));
      return [numbers, document.querySelectorAll("#pane-ranked .score-note").length];
    };
    expect(await filtered([{ id: "c", score: 0.5, sharedTechniques: [], sharedBranches: ["differentiate-feature"] }])).toEqual([["0.50"], 1]);
    view.destroy();
    expect(await filtered([])).toEqual([[], 0]);
  });

  it("re-renders the Links tab on a links-only Change", async () => {
    await mount();
    store.apply({ ...none, links: [...store.links, { id: "l2", fromRef: "b", toRef: "a", why: "both dark" }] });
    await settle();
    expect($("#links-count").textContent).toBe("2");
    expect($("#pane-links").textContent).toContain("both dark");
    expect($("#pane-links .link").dataset.link).toBe("l2"); // newest first
  });

  it("Delete on a link row calls removeLink and applies the Change", async () => {
    await mount();
    api.removeLink = vi.fn(async () => ({ ...none, links: [] }));
    $<HTMLButtonElement>('#pane-links [data-link-del="l1"]').click();
    await settle();
    expect(api.removeLink).toHaveBeenCalledWith("l1");
    expect($("#pane-links").textContent).toContain("No links drawn from this reference yet.");
  });

  it("keeps keyboard focus in the Links tab after a Delete", async () => {
    await mount();
    api.removeLink = vi.fn(async () => ({ ...none, links: [] }));
    $<HTMLButtonElement>('.m-tab[data-pane="links"]').click();
    const del = $<HTMLButtonElement>('#pane-links [data-link-del="l1"]');
    del.focus();
    expect(document.activeElement).toBe(del);
    del.click();
    await settle();
    expect(document.activeElement).toBe($("#pane-links [data-link-new]"));
  });

  it("a board scope change refreshes the focus", async () => {
    await mount();
    const calls = vi.mocked(api.related).mock.calls.length;
    store.setScope(null);
    await settle();
    expect(vi.mocked(api.related).mock.calls.length).toBe(calls + 1);
  });

  it("Edit on a link row opens the editor on that link", async () => {
    await mount();
    $<HTMLButtonElement>('#pane-links [data-link-edit="l1"]').click();
    expect($(".link-editor").dataset.linkId).toBe("l1");
  });

  it("'+ Link to…' and the k key open the editor with the combobox", async () => {
    await mount();
    $<HTMLButtonElement>("#pane-links [data-link-new]").click();
    expect($(".link-editor .le-q")).not.toBeNull();
    $(".link-editor .le-cancel").click();
    expect(document.querySelector(".link-editor")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
    expect($(".link-editor .le-q")).not.toBeNull();
  });

  it("drop targets carry data-ref-id: Ranked and Links rows, callout thumbnails", async () => {
    await mount();
    expect(document.querySelector('#pane-ranked .row[data-ref-id="b"]')).not.toBeNull();
    expect(document.querySelector('#pane-links .row[data-ref-id="c"]')).not.toBeNull();
    expect(document.querySelector('#pane-callouts .thumb[data-ref-id="b"]')).not.toBeNull();
  });

  describe("link_handle_pointer_drag", () => {
    const fire = (el: Element, type: string, x: number, y: number) =>
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));

    it("dropping on a [data-ref-id] tile opens the editor with toRef set", async () => {
      await mount();
      const handle = $(".lab-actions .link-handle");
      const target = $('#pane-ranked .row[data-ref-id="b"]');
      document.elementFromPoint = vi.fn(() => target);
      fire(handle, "pointerdown", 10, 10);
      fire(handle, "pointermove", 200, 120);
      expect(document.querySelector(".link-leader")).not.toBeNull();
      fire(handle, "pointerup", 400, 300);
      expect(document.elementFromPoint).toHaveBeenCalledWith(400, 300);
      expect(document.querySelector(".link-leader")).toBeNull();
      expect($(".link-editor .le-to").textContent).toContain("Plate B");
      // The click that follows a drag doesn't open a second, empty editor.
      handle.click();
      expect(document.querySelectorAll(".link-editor")).toHaveLength(1);
    });

    it("Esc unpins again after a drag that lost its capture (final review M4)", async () => {
      await mount();
      const pin = $<HTMLButtonElement>("#pane-callouts .call .pin");
      pin.click();
      expect(pin.getAttribute("aria-pressed")).toBe("true");
      const handle = $(".lab-actions .link-handle");
      fire(handle, "pointerdown", 10, 10);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); // cancels the drag only
      expect(pin.getAttribute("aria-pressed")).toBe("true");
      handle.dispatchEvent(new Event("lostpointercapture")); // no pointerup came
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(pin.getAttribute("aria-pressed")).toBe("false");
    });

    it("dropping on empty space, or cancelling, opens nothing", async () => {
      await mount();
      const handle = $(".lab-actions .link-handle");
      document.elementFromPoint = vi.fn(() => document.body);
      fire(handle, "pointerdown", 10, 10);
      fire(handle, "pointermove", 200, 120);
      fire(handle, "pointerup", 200, 120);
      expect(document.querySelector(".link-editor")).toBeNull();
      fire(handle, "pointerdown", 10, 10);
      fire(handle, "pointermove", 200, 120);
      fire(handle, "pointercancel", 200, 120);
      expect(document.querySelector(".link-leader")).toBeNull();
      expect(document.querySelector(".link-editor")).toBeNull();
    });

    it("Esc mid-drag aborts: the pointerup and the click after it open nothing", async () => {
      await mount();
      const handle = $(".lab-actions .link-handle");
      document.elementFromPoint = vi.fn(() => $('#pane-ranked .row[data-ref-id="b"]'));
      fire(handle, "pointerdown", 10, 10);
      fire(handle, "pointermove", 200, 120);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(document.querySelector(".link-leader")).toBeNull();
      fire(handle, "pointermove", 260, 160); // ignored once aborted
      expect(document.querySelector(".link-leader")).toBeNull();
      fire(handle, "pointerup", 400, 300);
      handle.click();
      expect(document.querySelector(".link-editor")).toBeNull();
      // The next plain click works again.
      await new Promise((r) => setTimeout(r, 0));
      handle.click();
      expect(document.querySelector(".link-editor")).not.toBeNull();
    });

    it("dropping on the focus itself opens nothing, and says why (F10-1)", async () => {
      await mount();
      const handle = $(".lab-actions .link-handle");
      const self = document.createElement("div");
      self.dataset.refId = "a";
      document.body.append(self);
      document.elementFromPoint = vi.fn(() => self);
      fire(handle, "pointerdown", 10, 10);
      fire(handle, "pointermove", 200, 120);
      fire(handle, "pointerup", 200, 120);
      expect(document.querySelector(".link-editor")).toBeNull();
      expect($("#import-notice").textContent).toContain("A reference can't link to itself.");
      $("#import-dismiss").click();
      await new Promise((r) => setTimeout(r, 0));
      document.elementFromPoint = vi.fn(() => $("#plate")); // the picture on the grey card is the same one
      fire(handle, "pointerdown", 10, 10);
      fire(handle, "pointermove", 200, 120);
      fire(handle, "pointerup", 200, 120);
      expect($("#import-notice").hidden).toBe(false);
    });

    it("registers no dragstart listener anywhere", async () => {
      const spy = vi.spyOn(EventTarget.prototype, "addEventListener");
      await mount();
      expect(spy.mock.calls.some(([type]) => type === "pointerdown")).toBe(true); // the spy sees the view's listeners
      expect(spy.mock.calls.some(([type]) => type === "dragstart")).toBe(false);
      spy.mockRestore();
    });
  });
});

// ---------- Plan 4 Task 5: boards in the Reference view ----------
describe("board scope in the Reference view", () => {
  let api: Api;
  let store: Store;
  let view: ReturnType<typeof mountReference>;
  const none = { references: [], removed: [], canUndo: true, canRedo: false };
  const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
  beforeEach(async () => {
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    api = fakeApi();
    store = createStore(library, taxonomy);
    view = mountReference(document.body, api, store);
    await view.ready;
    view.show("a");
    await settle();
  });
  afterEach(() => view.destroy());
  const scope = async (members: string[]) => {
    store.apply({ ...none, boards: [{ id: "h", name: "Harbour", referenceIds: members }] });
    store.setScope("h");
    await settle();
  };

  it("Ranked and Links keep only members; a link to another picture is only counted (P10-6)", async () => {
    await scope(["a"]);
    expect(document.querySelector('#pane-ranked .row:not(.linked)[data-go="b"]')).toBeNull();
    expect($("#pane-ranked .pane-note").textContent).toContain("0 related");
    for (const pane of ["#pane-ranked", "#pane-links"]) {
      expect(document.querySelector(`${pane} [data-go="c"]`)).toBeNull();
      expect($(pane).textContent).toContain("1 link to a picture that is not on this board.");
      expect($(pane).textContent).not.toContain("Plate C");
      expect($(pane).textContent).not.toContain("same mood"); // nor the reason typed for it
    }
    await scope(["a", "b", "c"]);
    expect(document.querySelector('#pane-ranked .row:not(.linked)[data-go="b"]')).not.toBeNull();
    expect($('#pane-ranked .row.linked[data-go="c"]').textContent).toContain("Plate C");
    expect($("#pane-links").textContent).not.toContain("not on this board");
  });

  it("search reference hits keep only members", async () => {
    await scope(["a"]);
    vi.mocked(api.search).mockResolvedValueOnce(found([{ kind: "reference", id: "b", field: "title" }, { kind: "reference", id: "a", field: "title" }]));
    const q = $<HTMLInputElement>("#q");
    q.value = "plate";
    q.dispatchEvent(new Event("input"));
    await settle();
    const hits = [...document.querySelectorAll<HTMLElement>("#q-results [data-r]")].map((li) => li.dataset.r);
    expect(hits).toEqual(["a"]);
  });

  it("shows a picture of the board in place of one that is not on it (P10-4); one opened all the same says so", async () => {
    expect($("#lab .off-board").hidden).toBe(true);
    await scope(["b"]);
    expect($("#ref-id").title).toBe("b");
    expect($("#lab .off-board").hidden).toBe(true);
    view.show("a"); // a duplicate's Show, say
    await settle();
    expect($("#lab .off-board").hidden).toBe(false);
    store.setScope(null);
    await settle();
    expect($("#lab .off-board").hidden).toBe(true);
  });

  it("an empty board shows no picture at all, and Show all comes back to the one before (P10-6)", async () => {
    expect($("#lib-count").textContent).toBe("3 references");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
    await scope([]);
    expect([$("#plate").innerHTML, $("#ref-id").title, $("#lib-count").textContent]).toEqual(["", "", "0 references"]);
    expect($("#pane-callouts").textContent).toBe("The board “Harbour” has no pictures yet. Show all pictures");
    expect($("[data-scope-clear]")).not.toBeNull();
    expect(document.querySelector(".board-menu")).toBeNull(); // it was for the picture that left
    store.setScope(null);
    await settle();
    expect([$("#ref-id").title, $("#lib-count").textContent]).toEqual(["a", "3 references"]);
  });

  it("a search row says only the reason of a link inside the board (P10-6)", async () => {
    const [link] = store.links;
    store.apply({ ...none, links: [...store.links, { ...link, id: "L2", fromRef: "a", toRef: "b", why: "for the rival" }] });
    await scope(["a", "c"]);
    vi.mocked(api.search).mockResolvedValueOnce(found([{ kind: "reference", id: "a", field: "link" }]));
    const q = $<HTMLInputElement>("#q");
    q.value = "for mood";
    q.dispatchEvent(new Event("input"));
    await settle();
    expect($('#q-results [data-r="a"]').textContent).toContain("your link: same mood");
  });

  // ---------- fix round 1 (C1, S1): board Changes reach the Reference view ----------
  it("C1: deleting the scoped board through a Change restores Ranked and drops the chip", async () => {
    await scope(["b"]);
    view.show("a");
    await settle();
    expect($("#lab .off-board").hidden).toBe(false);
    store.apply({ ...none, boards: [] }); // a delete (or an undo of the creation): the store clears the scope
    await settle();
    expect(store.scope).toBeNull();
    expect($("#lab .off-board").hidden).toBe(true);
    expect(document.querySelector('#pane-ranked .row:not(.linked)[data-go="b"]')).not.toBeNull();
  });

  it("C1: putting the focus on the scoped board through a Change drops the chip", async () => {
    await scope(["b"]);
    view.show("a");
    await settle();
    expect($("#lab .off-board").hidden).toBe(false);
    store.apply({ ...none, boards: [{ id: "h", name: "Harbour", referenceIds: ["b", "a"] }] });
    await settle();
    expect($("#lab .off-board").hidden).toBe(true);
  });

  it("S1: shows which boards the focus is on, and On no board", async () => {
    expect($(".ref-boards").textContent).toBe("Boards: On no board");
    store.apply({ ...none, boards: [{ id: "h", name: "Harbour", referenceIds: ["a"] }, { id: "s", name: "Ships", referenceIds: ["a", "b"] }, { id: "x", name: "Other", referenceIds: ["b"] }] });
    await settle();
    expect($(".ref-boards").textContent).toBe("Boards: Harbour · Ships");
  });

  // ---------- final review fix wave ----------
  it("C1: with no technique filter, Ranked keeps only members and counts them", async () => {
    const D = ref("d", "Plate D", [tag("d1", "differentiate", "silhouette", "differentiate-feature")]);
    const both: Scored[] = [
      { id: "b", score: 0.8, sharedTechniques: ["silhouette"], sharedBranches: [] },
      { id: "d", score: 0.5, sharedTechniques: ["silhouette"], sharedBranches: [] },
    ];
    vi.mocked(api.related).mockImplementation(async (id: string) => (id === "a" ? both : (scored[id] ?? [])));
    store.apply({ ...none, references: [D] }); // shares a technique with the focus: Ranked refetches
    await settle();
    expect(document.querySelector('#pane-ranked .row:not(.linked)[data-go="d"]')).not.toBeNull();
    await scope(["a", "b"]);
    expect(document.querySelector('#pane-ranked .row:not(.linked)[data-go="b"]')).not.toBeNull();
    expect(document.querySelector('#pane-ranked .row:not(.linked)[data-go="d"]')).toBeNull();
    expect($("#pane-ranked .pane-note").textContent).toContain("1 related");
  });

  it("under a technique filter, a linked match appears once", async () => {
    store.apply({ ...none, links: [...store.links, { id: "l2", fromRef: "a", toRef: "b", why: "both dark" }] });
    await settle();
    $<HTMLButtonElement>('#pane-callouts [data-filter="silhouette"]').click();
    expect(document.querySelectorAll('#pane-ranked [data-go="b"]')).toHaveLength(1);
  });

  it("k and b work in any case and on a non-Latin layout (M1)", async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "K", shiftKey: true }));
    expect(document.querySelector(".link-editor")).not.toBeNull();
    document.querySelector<HTMLElement>(".link-editor [data-cancel], .link-editor .le-cancel")?.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "и", code: "KeyB" }));
    expect(document.querySelector(".board-menu")).not.toBeNull();
  });

  it("the membership line follows the focus (M9)", async () => {
    store.apply({ ...none, boards: [{ id: "h", name: "Harbour", referenceIds: ["a"] }, { id: "s", name: "Ships", referenceIds: ["b"] }] });
    await settle();
    expect($(".ref-boards").textContent).toBe("Boards: Harbour");
    view.show("b");
    await settle();
    expect($(".ref-boards").textContent).toBe("Boards: Ships");
  });

  it("b and the Boards… button open the board menu for the focus", async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));
    expect($(".margin .board-menu")).not.toBeNull();
    $(".board-menu").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".board-menu")).toBeNull();
    $<HTMLButtonElement>(".lab-actions .boards-open").click();
    expect($(".board-menu").getAttribute("aria-label")).toBe("Boards for Plate A");
  });
});
