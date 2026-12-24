// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Api, Reference } from "../api";
import type { DataSource, Snapshot, SourceEvent } from "../data";
import { refOf, seed, snap, tagOf } from "../graph/fixtures.test-util";
import { fit } from "../graph/camera";
import { LABEL_ROW_PX } from "../graph/constants";
import { LABEL_PX, labelsShown, WebGLUnavailable, type Mods, type Scene, type SceneEdge, type SceneNode } from "../graph/frame";
import type { ViewHandle } from "../views";
import { mountTree } from "./tree";

type Ev = "hover" | "select" | "activate";
/** Records what the Tree sends; `emit` plays the scene's pointer and Enter events (R9). */
function fakeScene() {
  const handlers: Record<Ev, ((id: string | null, m: Mods) => void)[]> = { hover: [], select: [], activate: [] };
  const nodes: SceneNode[][] = [];
  const edges: SceneEdge[][] = [];
  const selected: (string | null)[] = [];
  const scene: Scene = {
    setNodes: vi.fn((n: SceneNode[]) => void nodes.push(n)),
    setEdges: vi.fn((e: SceneEdge[]) => void edges.push(e)),
    camera: () => ({ x: 0, y: 0, scale: 1 }),
    setCamera: vi.fn(),
    fitAll: vi.fn(),
    on: (ev, fn) => void handlers[ev].push(fn),
    setDraggable: vi.fn(),
    onDrop: vi.fn(),
    select: vi.fn((id: string | null) => void selected.push(id)),
    destroy: vi.fn(),
  };
  const emit = (ev: Ev, id: string | null) => handlers[ev].forEach((f) => f(id, { shift: false }));
  return { scene, nodes, edges, selected, emit, last: () => nodes[nodes.length - 1], lastSel: () => selected[selected.length - 1] };
}

function fakeSource(s0: Snapshot) {
  let s = s0;
  const subs = new Set<(s: Snapshot, e: SourceEvent) => void>();
  const src: DataSource & { set(next: Snapshot, reset?: boolean): void } = {
    get: () => s,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    set(next, reset = false) {
      s = next;
      subs.forEach((f) => f(s, { reset }));
    },
  };
  return src;
}

const api = { assetUrl: (p: string) => `asset://${p}` } as unknown as Api;
const flush = () => new Promise((r) => setTimeout(r, 0));
const refs: Reference[] = [
  refOf("a", [tagOf(seed, { tech: "chiaroscuro" }), tagOf(seed, { tech: "silhouette" }, 1)]),
  refOf("b", [tagOf(seed, { tech: "chiaroscuro", region: { x: 0, y: 0, w: 0.5, h: 0.5 } })]),
  refOf("c", [tagOf(seed, { tech: "closure" })]),
];
const rowOf = (n: SceneNode) => ("labelRow" in n && n.labelRow) || 0;
const refIds = (ns: SceneNode[]) => ns.filter((n) => n.kind === "ref").map((n) => n.id).sort();

describe("Tree view", () => {
  let host: HTMLElement;
  let view: ViewHandle;
  let fake: ReturnType<typeof fakeScene>;
  let src: ReturnType<typeof fakeSource>;
  let openReference: Mock<(id: string) => void>;
  beforeEach(async () => {
    document.body.innerHTML = "";
    host = document.createElement("section");
    document.body.append(host);
    fake = fakeScene();
    src = fakeSource(snap(seed, refs));
    openReference = vi.fn();
    view = mountTree(host, src, { api, openReference, makeScene: async () => fake.scene });
    view.show();
    await flush();
  });
  afterEach(() => view.destroy());
  const stage = () => host.querySelector<HTMLElement>(".tree-stage")!;
  const key = (k: string) => stage().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const crumb = (level: string) => host.querySelector(`.insp-crumb .cell[data-level="${level}"] .v`)!.textContent;

  it("mounts the four bands collapsed, and fits once", () => {
    const ns = fake.last();
    expect(ns.filter((n) => n.kind === "op")).toHaveLength(4);
    expect(refIds(ns)).toEqual([]);
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(1);
    expect(fake.scene.fitAll).toHaveBeenCalledWith(80); // the names fit too: half a name, in px (design review F8)
  });

  it("selecting_tech_expands_its_refs", () => {
    fake.emit("select", "tech:chiaroscuro");
    expect(refIds(fake.last())).toEqual(["ref:chiaroscuro:a", "ref:chiaroscuro:b"]);
    expect(fake.lastSel()).toBe("tech:chiaroscuro");
    expect(crumb("tech")).toBe("Chiaroscuro");
    fake.emit("select", "tech:closure"); // one technique expanded at a time
    expect(refIds(fake.last())).toEqual(["ref:closure:c"]);
    const b = fake.last().find((n) => n.id === "ref:closure:c")!;
    expect(b).toMatchObject({ kind: "ref", url: "c", aspect: 3 / 4 }); // raw: the scene runs assetUrl
  });

  it("show_all_toggle", () => {
    fake.emit("select", "tech:chiaroscuro");
    const btn = host.querySelector<HTMLButtonElement>(".tree-all")!;
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    btn.click();
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(refIds(fake.last())).toEqual(["ref:chiaroscuro:a", "ref:chiaroscuro:b", "ref:closure:c", "ref:silhouette:a"]);
    btn.click();
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(refIds(fake.last())).toEqual(["ref:chiaroscuro:a", "ref:chiaroscuro:b"]);
  });

  it("out_of_scope_refs_are_dots", () => {
    src.set({ ...snap(seed, refs), version: 1, inScope: (id) => id !== "b" });
    fake.emit("select", "tech:chiaroscuro");
    const ns = fake.last();
    expect(ns.find((n) => n.id === "ref:chiaroscuro:b")).toMatchObject({ dim: true });
    expect(ns.find((n) => n.id === "ref:chiaroscuro:a")).not.toMatchObject({ dim: true });
    fake.emit("select", "ref:chiaroscuro:b"); // can't be selected
    expect(fake.lastSel()).toBe("tech:chiaroscuro");
  });

  it("d11: under a board, counts and tiles are the board's, and the board is named", () => {
    src.set({ ...snap(seed, refs), version: 1, inScope: (id) => id !== "b", scopeName: "Harbour <b>" });
    const insp = host.querySelector<HTMLElement>(".insp")!;
    const count = (id: string) => insp.querySelector(`[data-sel="${id}"] .count`)!.textContent;
    expect(insp.querySelector(".insp-scope")!.textContent).toBe("Only the board “Harbour <b>”");
    expect(count("op:differentiate")).toBe("1"); // a; b is on no such board
    fake.emit("select", "op:differentiate");
    expect(insp.querySelector(".insp-count")!.textContent).toBe("1 reference");
    fake.emit("select", "tech:chiaroscuro");
    expect([...insp.querySelectorAll<HTMLElement>(".thumb")].map((t) => t.dataset.open)).toEqual(["a"]);
    src.set({ ...snap(seed, refs), version: 2 });
    expect(insp.querySelector(".insp-scope")).toBeNull();
    expect(insp.querySelectorAll(".thumb")).toHaveLength(2);
  });

  it("d12: a branch chosen in the side panel is zoomed to with its pictures; Whole tree goes back", () => {
    vi.mocked(fake.scene.fitAll).mockClear();
    const drawn = () => fake.last().filter((n) => n.kind !== "label").map((n) => n.id);
    fake.emit("select", "br:differentiate.feature");
    expect(drawn()).toContain("op:group"); // the canvas only selects
    expect(fake.scene.fitAll).not.toHaveBeenCalled();
    fake.emit("select", "op:differentiate");
    host.querySelector<HTMLElement>('.insp [data-sel="br:differentiate.feature"]')!.click();
    expect(refIds(fake.last())).toEqual(["ref:chiaroscuro:a", "ref:chiaroscuro:b", "ref:silhouette:a"]);
    expect(drawn().filter((id) => /^(op|br):/.test(id))).toEqual(["op:differentiate", "br:differentiate.feature"]);
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLElement>(".tree-all")!.hidden).toBe(true); // it would change nothing here
    fake.emit("select", "ref:chiaroscuro:a"); // a picture under it: still the branch's view
    expect(refIds(fake.last())).toContain("ref:silhouette:a");
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(1); // the camera stays put
    vi.mocked(fake.scene.fitAll).mockClear();
    host.querySelector<HTMLButtonElement>(".tree-whole")!.click();
    expect(fake.scene.fitAll).toHaveBeenCalledWith(80);
    expect(refIds(fake.last())).toEqual(["ref:chiaroscuro:a", "ref:chiaroscuro:b"]); // back to the one technique
    expect(drawn()).toContain("op:group");
  });

  it("a zoomed branch that is deleted gives the whole tree back, fitted, with its switch", () => {
    fake.emit("select", "op:differentiate");
    host.querySelector<HTMLElement>('.insp [data-sel="br:differentiate.feature"]')!.click();
    vi.mocked(fake.scene.fitAll).mockClear();
    const gone = { ...seed, branches: seed.branches.filter((b) => b.id !== "differentiate.feature"), branchTechniques: seed.branchTechniques.filter((l) => l.branchId !== "differentiate.feature") };
    src.set({ ...snap(gone, refs), version: 1 });
    expect(fake.last().some((n) => n.id === "op:group")).toBe(true);
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLElement>(".tree-all")!.hidden).toBe(false);
  });

  it("in a zoomed branch the pictures start below the three rows of names, wide branch or narrow", () => {
    const many = Array.from({ length: 4 }, (_, i) => refOf(`m${i}`, [tagOf(seed, { tech: "chiaroscuro" }), tagOf(seed, { tech: "closure" }, 1)]));
    src.set({ ...snap(seed, many), version: 1 });
    for (const b of ["differentiate.feature", seed.branches.find((x) => x.id === seed.branchTechniques.find((l) => l.techniqueId === "closure")!.branchId)!.id]) {
      fake.emit("select", `op:${b.split(".")[0]}`);
      host.querySelector<HTMLElement>(`.insp [data-sel="br:${b}"]`)!.click();
      const ns = fake.last(), at = ns.filter((n) => n.kind !== "label"), refs = at.filter((n) => n.kind === "ref"), tech = at.find((n) => n.kind === "tech")!;
      expect(refs.length).toBeGreaterThan(0);
      const names = at.filter((n) => n.kind === "tech").map((n, i) => ({ id: n.id, x: i * 48, y: rowOf(n) * LABEL_ROW_PX, w: 125, h: LABEL_PX * 1.25 + 4, rank: 2 }));
      expect(labelsShown(names).size).toBe(names.length); // each technique is named
      const [x, y] = [at.map((n) => n.x), at.map((n) => n.y)];
      const bounds = { x: Math.min(...x) - 48, y: -14, w: Math.max(...x) - Math.min(...x) + 96, h: Math.max(...y) + 62 };
      for (const view of [{ w: 640, h: 420 }, { w: 940, h: 500 }]) {
        const { scale } = fit(bounds, view, 60);
        const top = Math.min(...refs.map((n) => n.y)) - refs[0].size / 2;
        const low = Math.max(...at.map(rowOf)) * LABEL_ROW_PX;
        expect((top - tech.y - tech.size / 2) * scale).toBeGreaterThan(4 + low + LABEL_PX * 1.25);
      }
    }
  });

  it("in a zoomed branch the arrow keys stay on the pictures that are drawn", () => {
    const many = Array.from({ length: 7 }, (_, i) => refOf(`m${i}`, [tagOf(seed, { tech: "chiaroscuro" })]));
    src.set({ ...snap(seed, many), version: 1 });
    fake.emit("select", "op:differentiate");
    host.querySelector<HTMLElement>('.insp [data-sel="br:differentiate.feature"]')!.click();
    fake.emit("select", "tech:chiaroscuro");
    key("ArrowDown");
    const drawn = refIds(fake.last());
    expect(drawn).toHaveLength(4);
    for (let i = 0; i < 6; i++) {
      key("ArrowRight");
      expect(drawn).toContain(fake.lastSel());
    }
  });

  it("t12: operations carry their plain label on the canvas", () => {
    expect(fake.last().find((n) => n.id === "op:differentiate")).toMatchObject({ label: "Stand out" });
  });

  it("region and whole-image references carry the state outline (ruling a1)", () => {
    fake.emit("select", "tech:chiaroscuro");
    const ns = fake.last();
    expect(ns.find((n) => n.id === "ref:chiaroscuro:b")).toMatchObject({
      outline: { region: { x: 0, y: 0, w: 0.5, h: 0.5 }, state: "region", color: "var(--diff)" },
    });
    expect(ns.find((n) => n.id === "ref:chiaroscuro:a")).toMatchObject({
      outline: { region: { x: 0, y: 0, w: 1, h: 1 }, state: "full", color: "var(--diff)" },
    });
  });

  it("selected_path_coloured", () => {
    fake.emit("select", "ref:chiaroscuro:a"); // not on the canvas yet: refused
    expect(fake.selected).not.toContain("ref:chiaroscuro:a");
    fake.emit("select", "tech:chiaroscuro");
    fake.emit("select", "ref:chiaroscuro:a");
    const ns = new Map(fake.last().map((n) => [n.id, n]));
    const color = (id: string) => (ns.get(id) as { color: string }).color;
    expect(color("op:differentiate")).toBe("var(--diff)");
    expect(color("br:differentiate.feature")).toBe("var(--diff)");
    expect(color("tech:chiaroscuro")).toBe("var(--diff)");
    expect(color("op:group")).toBe("var(--group)"); // an operation square always takes its ink (I7)
    expect(color("br:sequence.feature")).toBe("var(--ink-3)");
    expect(color("tech:silhouette")).toBe("var(--ink-3)");
    const es = fake.edges[fake.edges.length - 1];
    const inked = es.filter((e) => e.color === "var(--diff)");
    expect(inked.length).toBeGreaterThan(0);
    for (const e of es) {
      expect(e.width).toBe(1); // hairlines
      expect(e.curve).toBeFalsy();
      expect(["var(--diff)", "var(--line-2)"]).toContain(e.color);
    }
    // orthogonal: every segment is horizontal or vertical
    for (const e of es) {
      const a = ns.get(e.from)!;
      const b = ns.get(e.to)!;
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
    // the inked segments are drawn last, over the hairlines
    expect(es.slice(es.length - inked.length).every((e) => e.color === "var(--diff)")).toBe(true);
  });

  it("labels are cut at 24 characters and staggered over 3 rows (final review I1)", () => {
    const tax = { ...seed, techniques: seed.techniques.map((t) => (t.id === "chiaroscuro" ? { ...t, name: "Chiaroscuro with a very long name" } : t)) };
    src.set({ ...snap(tax, refs), version: 1 });
    const ns = fake.last();
    const chi = ns.find((n) => n.id === "tech:chiaroscuro") as { label: string };
    expect(chi.label).toBe("Chiaroscuro with a very …");
    const row = (kind: string) => ns.filter((n) => n.kind === kind).map((n) => (n as { labelRow?: number }).labelRow);
    expect(new Set(row("tech"))).toEqual(new Set([0, 1, 2]));
    expect(new Set(row("branch"))).toEqual(new Set([0, 1, 2]));
    expect(new Set(row("op"))).toEqual(new Set([0])); // the seed operations are far apart: all on row 0 (design quick look 3)
  });

  it("an expanded technique hangs its references from one joint; only the selected one gets a connector (final review I5)", () => {
    fake.emit("select", "tech:chiaroscuro");
    const toRef = (es: SceneEdge[]) => es.filter((e) => e.to.startsWith("ref:"));
    let es = fake.edges[fake.edges.length - 1];
    expect(es.filter((e) => e.from === "tech:chiaroscuro" && e.to === "j:rf:tech:chiaroscuro")).toHaveLength(1);
    expect(es.filter((e) => e.from === "tech:chiaroscuro")).toHaveLength(1); // no per-reference segments
    expect(toRef(es)).toEqual([]);
    fake.emit("select", "ref:chiaroscuro:b");
    es = fake.edges[fake.edges.length - 1];
    expect(toRef(es).map((e) => [e.from, e.to])).toEqual([["j:rs:ref:chiaroscuro:b", "ref:chiaroscuro:b"]]);
    expect(es.find((e) => e.from === "j:rf:tech:chiaroscuro")).toMatchObject({ to: "j:rs:ref:chiaroscuro:b", color: "var(--diff)" });
    // Show all keeps one column per technique, each reference on its own segment (deferred to Plan 6)
    host.querySelector<HTMLButtonElement>(".tree-all")!.click();
    expect(toRef(fake.edges[fake.edges.length - 1]).length).toBe(4);
    host.querySelector<HTMLButtonElement>(".tree-all")!.click(); // the toggle is remembered for the session
  });

  it("at rest, operation squares take their ink and other outlines --ink-3 (final review I7)", () => {
    const ns = new Map(fake.last().map((n) => [n.id, n]));
    const color = (id: string) => (ns.get(id) as { color: string }).color;
    expect(["differentiate", "group", "sequence", "infer"].map((o) => color(`op:${o}`))).toEqual(["var(--diff)", "var(--group)", "var(--seq)", "var(--infer)"]);
    expect(color("br:differentiate.feature")).toBe("var(--ink-3)");
    expect(color("tech:chiaroscuro")).toBe("var(--ink-3)");
    for (const e of fake.edges[fake.edges.length - 1]) expect(e.color).toBe("var(--line-2)"); // connectors stay hairlines
  });

  it("a selected technique with no branch keeps its at-rest outline (final review I7)", () => {
    const tax = { ...seed, techniques: [...seed.techniques, { id: "orphan", name: "Orphan", icon: "", description: "", synonyms: [], examples: [], custom: true }] };
    src.set({ ...snap(tax, refs), version: 1 });
    fake.emit("select", "tech:orphan");
    expect(fake.lastSel()).toBe("tech:orphan");
    expect(fake.last().find((n) => n.id === "tech:orphan")).toMatchObject({ color: "var(--ink-3)" });
  });

  // ---------- Plan 4 Task 5 [R17]: board scope in the Tree ----------
  it("a selected reference that falls out of scope is deselected (T6 M2)", () => {
    fake.emit("select", "tech:chiaroscuro");
    fake.emit("select", "ref:chiaroscuro:a");
    src.set({ ...snap(seed, refs), version: 1, inScope: (id) => id !== "a" }); // a board without a
    expect(fake.lastSel()).toBeNull();
    expect(crumb("ref")).toBe("");
  });

  it("arrow keys step over an out-of-scope reference to the next in-scope one (T6 M3)", () => {
    const more = [...refs, refOf("d", [tagOf(seed, { tech: "chiaroscuro" })])];
    src.set({ ...snap(seed, more), version: 1, inScope: (id) => id !== "b" });
    fake.emit("select", "tech:chiaroscuro");
    fake.emit("select", "ref:chiaroscuro:a");
    key("ArrowRight"); // past b
    expect(fake.lastSel()).toBe("ref:chiaroscuro:d");
    key("ArrowLeft"); // past b again
    expect(fake.lastSel()).toBe("ref:chiaroscuro:a");
    src.set({ ...snap(seed, more), version: 2, inScope: (id) => id !== "a" });
    fake.emit("select", "tech:chiaroscuro");
    key("ArrowDown"); // the first child is out of scope: on to the next one
    expect(fake.lastSel()).toBe("ref:chiaroscuro:b");
  });

  it("a technique under several branches shows the path the artist came by, and ↑ goes back there (F8-3)", () => {
    fake.emit("select", "op:infer");
    fake.emit("select", "br:infer.social");
    fake.emit("select", "tech:face-schema");
    expect([crumb("op"), crumb("domain")]).toEqual(["Make them think", "Social"]);
    key("ArrowUp");
    expect(fake.lastSel()).toBe("br:infer.social");
  });

  it("arrow_up_goes_to_parent", () => {
    fake.emit("select", "tech:face-schema");
    key("ArrowUp");
    expect(fake.lastSel()).toBe("br:differentiate.social");
    key("ArrowUp");
    expect(fake.lastSel()).toBe("op:differentiate");
    key("ArrowRight");
    expect(fake.lastSel()).toBe("op:group");
    key("Escape");
    expect(fake.lastSel()).toBeNull();
    const calls = fake.selected.length;
    key("3"); // the Tree binds no digits
    expect(fake.selected.length).toBe(calls);
  });

  it("enter_is_left_to_the_scene; activate opens a reference", () => {
    fake.emit("select", "tech:chiaroscuro");
    fake.emit("select", "ref:chiaroscuro:b");
    key("Enter");
    expect(openReference).not.toHaveBeenCalled(); // the scene emits activate for Enter (carry-in 1)
    fake.emit("activate", "ref:chiaroscuro:b");
    expect(openReference).toHaveBeenCalledWith("b");
    fake.emit("activate", "tech:chiaroscuro");
    expect(openReference).toHaveBeenCalledTimes(1);
  });

  it("Enter with nothing selected selects the first operation (final review I3)", () => {
    expect(fake.lastSel()).toBeNull();
    key("Enter");
    expect(fake.lastSel()).toBe("op:differentiate");
    expect(crumb("op")).toBe("Stand out");
    key("Enter"); // now selected: Enter is the scene's again
    expect(fake.lastSel()).toBe("op:differentiate");
    expect(openReference).not.toHaveBeenCalled();
  });

  it("data_change_keeps_selection_or_clears", () => {
    fake.emit("select", "tech:chiaroscuro");
    fake.emit("select", "ref:chiaroscuro:a");
    const fits = vi.mocked(fake.scene.fitAll).mock.calls.length;
    src.set({ ...snap(seed, refs), version: 1 });
    expect(fake.lastSel()).toBe("ref:chiaroscuro:a");
    expect(crumb("ref")).toBe("Plate a");
    src.set({ ...snap(seed, refs.slice(1)), version: 2 });
    expect(fake.lastSel()).toBeNull();
    expect(crumb("ref")).toBe("");
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(fits);
    expect(fake.scene.setCamera).not.toHaveBeenCalled();
  });

  it("reset_clears_and_fits", () => {
    fake.emit("select", "tech:chiaroscuro");
    const fits = vi.mocked(fake.scene.fitAll).mock.calls.length;
    src.set({ ...snap(seed, refs), version: 1 }, true);
    expect(fake.lastSel()).toBeNull();
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(fits + 1);
    expect(refIds(fake.last())).toEqual([]);
  });

  it("a hidden Tree rebuilds on show, and fits then after a library switch", () => {
    view.hide();
    const calls = fake.nodes.length;
    const fits = vi.mocked(fake.scene.fitAll).mock.calls.length;
    src.set({ ...snap(seed, refs), version: 1 }, true);
    expect(fake.nodes.length).toBe(calls);
    view.show();
    expect(fake.nodes.length).toBe(calls + 1);
    expect(fake.scene.fitAll).toHaveBeenCalledTimes(fits + 1);
    view.show(); // nothing new: no rebuild
    expect(fake.nodes.length).toBe(calls + 1);
  });

  it("inspector selections drive the canvas", () => {
    host.querySelector<HTMLElement>('.insp [data-sel="op:group"]')!.click();
    expect(fake.lastSel()).toBe("op:group");
    expect(crumb("op")).toBe("Hold together");
  });

  it("fallback_has_inspector", async () => {
    view.destroy();
    host.replaceChildren();
    view = mountTree(host, src, { api, openReference, makeScene: async () => { throw new WebGLUnavailable(); } });
    view.show();
    await flush();
    expect(host.querySelector(".graph-fallback")).not.toBeNull();
    const ops = [...host.querySelectorAll<HTMLElement>('.insp [data-sel^="op:"]')];
    expect(ops.map((b) => b.tagName)).toEqual(["BUTTON", "BUTTON", "BUTTON", "BUTTON"]);
    ops[0].click();
    expect(crumb("op")).toBe("Stand out");
    host.querySelector<HTMLElement>('.insp [data-sel="br:differentiate.feature"]')!.click();
    host.querySelector<HTMLElement>('.insp [data-sel="tech:chiaroscuro"]')!.click();
    host.querySelector<HTMLElement>('.insp .thumb[data-open="a"]')!.click();
    expect(openReference).toHaveBeenCalledWith("a");
  });
});
