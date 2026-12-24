// The taxonomy Tree view (SPEC §5): four bands on a canvas, the inspector docked on the right.
// Task 10: the inspector edits the taxonomy, and a technique dragged onto a branch links there. The scene (Task 4) owns Enter, 0, +/- and the arrows while nothing is
// selected; the Tree listens for its `activate` and moves a selection through navigate.ts.
import type { Api, Change, Region } from "../api";
import type { DataSource } from "../data";
import { esc } from "../esc";
import { NODE, TREE_BAND } from "../graph/constants";
import { clipLabel, mountCanvasOrFallback, type Scene, type SceneEdge, type SceneNode } from "../graph/frame";
import { blockTech, labelRows, layoutTree, type Placed } from "../graph/layout-tree";
import { canvasKeys, move } from "../graph/navigate";
import { createScene } from "../graph/scene";
import { branchOf, buildTaxGraph, nameOf, type TaxGraph, type TaxNode } from "../graph/taxgraph";
import { opInk } from "../ops";
import type { ViewHandle } from "../views";
import { renderInspector, sayError, selectionOf } from "./inspector";

/** The Tree fits its names too, not only its nodes: half a 12 px name, in screen px (design review F8). */
const LABEL_FIT = 80;

/** Decision 3: "Show all references" is off by default and remembered for the session. */
let showAllSession = false;

const SIZE = { op: 28, branch: 20, tech: 20 } as const;
const HAIR = "var(--line-2)"; // connectors (DESIGN's structural rule)
/** Off-path branch and technique outlines: 4.6:1 (light) and 6.5:1 (dark) on the canvas, where
 * --line-2 was 1.57:1 (final review I7). Operation squares always take their own ink. */
const OFF = "var(--ink-3)";
const WHOLE: Region = { x: 0, y: 0, w: 1, h: 1 };

/** A zoomed branch draws at most this many pictures under a technique, so one long column can't
 * shrink the rest; the side panel shows them all. */
const ZOOM_REFS = 4;
const ZOOM_NODE = 2 * NODE;
/** Its rows of names are this much further apart, so that names on neighbouring rows never hide each other. */
const ZOOM_ROWS = 1.25;

/** Closer bands and larger pictures than the whole tree's, so one branch fills the view. */
function layoutBranch(g: TaxGraph): Placed {
  const p: Placed = new Map();
  const techs = [...g.nodes.values()].filter((n) => n.kind === "tech");
  for (const n of g.nodes.values()) if (n.kind === "op" || n.kind === "branch") p.set(n.id, { x: 0, y: n.kind === "op" ? 0 : ZOOM_NODE });
  // The 3 rows of names keep their size on screen while a wide branch is drawn smaller.
  const names = Math.max(165, 20 * techs.length);
  techs.forEach((t, i) => {
    const x = (i - (techs.length - 1) / 2) * 1.25 * ZOOM_NODE;
    p.set(t.id, { x, y: 2 * ZOOM_NODE });
    (g.children.get(t.id) ?? []).forEach((r, k) => p.set(r, { x, y: 2 * ZOOM_NODE + names + (0.5 + 1.1 * k) * ZOOM_NODE }));
  });
  return p;
}

/** One branch on its own: its operation, its techniques, and the pictures tagged under it on the
 * scoped board, each with the region it has here. A technique may be under other branches too (F8-1). */
function oneBranch(g: TaxGraph, branch: string, inScope: (refId: string) => boolean): TaxGraph {
  const b = g.nodes.get(branch) as Extract<TaxNode, { kind: "branch" }>;
  const out: TaxGraph = { nodes: new Map(), children: new Map() };
  const add = (n: TaxNode, kids: string[]) => out.nodes.set(n.id, n) && out.children.set(n.id, kids);
  add(g.nodes.get(`op:${b.opId}`)!, [branch]);
  const techs = g.children.get(branch) ?? [];
  add(b, techs);
  for (const id of techs) {
    const t = g.nodes.get(id) as Extract<TaxNode, { kind: "tech" }>;
    const refs = (g.children.get(id) ?? []).flatMap((r): TaxNode[] => {
      const n = g.nodes.get(r) as Extract<TaxNode, { kind: "ref" }>;
      const via = n.vias.find((v) => v.branchId === b.branchId);
      return via && inScope(n.refId) ? [{ ...n, via }] : [];
    }).slice(0, ZOOM_REFS);
    add({ ...t, parents: [b.branchId], count: t.by.get(b.branchId) ?? 0 }, refs.map((r) => r.id));
    refs.forEach((r) => add(r, []));
  }
  return out;
}

/** The selection's path: its operation, branch (`came`, when it lies there), technique and reference node ids. */
function pathOf(g: TaxGraph, sel: string | null, came?: string): { op: string | null; ids: Set<string> } {
  const ids = new Set<string>();
  const n = sel ? g.nodes.get(sel) : undefined;
  if (!n) return { op: null, ids };
  ids.add(n.id);
  if (n.kind === "op") return { op: n.opId, ids };
  if (n.kind === "ref") ids.add(`tech:${n.via.techId}`);
  const b = g.nodes.get(`br:${branchOf(n, (x) => x === came)}`); // as ↑ goes
  if (b?.kind !== "branch") return { op: null, ids };
  ids.add(b.id).add(`op:${b.opId}`);
  return { op: b.opId, ids };
}

export function mountTree(
  host: HTMLElement,
  data: DataSource,
  deps: {
    api: Api;
    openReference(id: string): void;
    makeScene?: (el: HTMLElement) => Promise<Scene>;
    /** Task 10: store.apply. Without it the Tree stays read-only. */
    apply?(c: Change): void;
    /** Task 10: boot's notice, for refusals. */
    notice?(html: string): void;
  },
): ViewHandle {
  host.classList.add("tree");
  host.innerHTML = `<div class="tree-main">
    <div class="tree-bar"><button class="text-btn tree-whole">Whole tree</button><button class="text-btn tree-all" aria-pressed="${showAllSession}">Show all references</button></div>
    <div class="tree-stage"></div>
    <p class="sr-only" aria-live="polite" data-live></p>
  </div><aside class="insp" aria-label="Inspector"></aside>`;
  const stage = host.querySelector<HTMLElement>(".tree-stage")!;
  const insp = host.querySelector<HTMLElement>(".insp")!;
  const allBtn = host.querySelector<HTMLButtonElement>(".tree-all")!;
  const live = host.querySelector<HTMLElement>("[data-live]")!; // the drawing itself says nothing to a screen reader (E2-2)
  const life = new AbortController();
  let scene: Scene | null = null;
  let dead = false;
  let sel: string | null = null;
  let came: string | undefined; // the branch the selected path goes through (F8-3)
  let zoomed: string | null = null; // the one branch drawn, chosen in the side panel; null is the whole tree
  let fitted: string | null = null; // the `zoomed` the camera last fitted
  let g: TaxGraph = buildTaxGraph(data.get());
  let drawn = g; // what the canvas shows: `g`, or the zoomed branch with its first few pictures
  let shown = false;
  let stale = false;
  let fitOnShow = false;

  const editing = () => !!deps.apply && !data.get().taxonomyReadOnly;
  /** Drag to link (S3, R20): "ok" onto a branch that doesn't hold the technique yet, "no" onto one that does. */
  const linkable = (dragged: string, target: string | null): "ok" | "no" | null => {
    if (!dragged.startsWith("tech:") || !target?.startsWith("br:")) return null;
    const { tax } = data.get();
    const [t, b] = [dragged.slice(5), target.slice(3)];
    if (!tax.branches.some((x) => x.id === b)) return null;
    return tax.branchTechniques.some((l) => l.techniqueId === t && l.branchId === b) ? "no" : "ok";
  };

  /** One technique is expanded: the selected one, or the one the selected reference sits under. */
  const expandedFor = (id: string | null): Set<string> | "all" => {
    if (showAllSession) return "all";
    const n = id ? g.nodes.get(id) : undefined;
    const under = zoomed ? (g.children.get(zoomed) ?? []) : [];
    const at = n?.kind === "ref" ? `tech:${n.via.techId}` : (id ?? "");
    if (zoomed && (!id || at === zoomed || under.includes(at))) return new Set(under);
    zoomed = null; // the selection left it
    return n?.kind === "tech" ? new Set([n.id]) : n?.kind === "ref" ? new Set([`tech:${n.via.techId}`]) : new Set();
  };

  function render() {
    const s = data.get();
    if (zoomed && !s.tax.branches.some((b) => `br:${b.id}` === zoomed)) zoomed = null; // deleted, or its making undone
    g = buildTaxGraph(s, expandedFor(sel));
    if (sel && (!g.nodes.has(sel) || refused(sel))) {
      sel = null; // gone since the change (Review Focus 3), or out of the board scope (Plan 4 T6 M2)
      g = buildTaxGraph(s, expandedFor(null));
    }
    renderInspector(insp, s, selectionOf(sel), {
      editable: editing(),
      openReference: deps.openReference,
      select: (x) => (x?.kind === "branch" ? zoomTo(x.id) : select(x?.id ?? null)),
      assetUrl: (p) => deps.api.assetUrl(p),
      api: deps.api,
      apply: deps.apply,
      notice: deps.notice,
      focusCanvas: () => stage.querySelector("canvas")?.focus(),
      branch: came,
    });
    allBtn.hidden = !!zoomed; // one branch on its own draws a few pictures of each, whatever this says
    if (!scene) return;
    const view = (drawn = zoomed ? oneBranch(g, zoomed, s.inScope) : g);
    const placed = view === g ? layoutTree(g) : layoutBranch(view);
    const rows = labelRows(view, placed); // labels on 3 staggered rows in each band (I1)
    const path = pathOf(sel && view.nodes.has(sel) ? view : g, sel, came);
    const ink = path.op ? opInk(s.tax, path.op).base : HAIR;
    const colorOf = (id: string) => (path.op && path.ids.has(id) ? ink : OFF); // a technique with no branch has no path ink
    const opOfBranch = (b: string) => s.tax.branches.find((x) => x.id === b)?.operationId ?? "";
    const nodes: SceneNode[] = [];
    /** A zoomed technique with more pictures than are drawn says so. */
    const more = (n: TaxNode) =>
      view !== g && n.kind === "tech" && n.count > ZOOM_REFS ? ` · ${ZOOM_REFS} of ${n.count}` : "";
    for (const n of view.nodes.values()) {
      const { x, y } = placed.get(n.id)!;
      if (n.kind === "ref") {
        const ref = s.refs.get(n.refId)!;
        nodes.push({
          id: n.id, kind: "ref", x, y, size: view === g ? NODE : ZOOM_NODE, url: ref.thumb256, aspect: ref.width / ref.height || 3 / 4, // url is raw: the scene runs assetUrl
          ...(s.inScope(n.refId) ? {} : { dim: true }),
          outline: { region: n.via.region ?? WHOLE, color: opInk(s.tax, opOfBranch(n.via.branchId)).base, state: n.via.state },
        });
      } else {
        nodes.push({
          id: n.id, kind: n.kind, x, y, size: SIZE[n.kind], color: n.kind === "op" ? opInk(s.tax, n.opId).base : colorOf(n.id), label: clipLabel(nameOf(s, n)) + more(n),
          labelRow: rows.get(n.id)! * (view === g ? 1 : ZOOM_ROWS),
        });
      }
    }
    // Orthogonal hairlines: down from the parent to the gap between the bands, across, then down
    // to the child. The joints are empty labels, which the scene never picks.
    const segs = new Map<string, SceneEdge>();
    const seg = (from: string, to: string, inked: boolean) => {
      const k = `${from}>${to}`;
      const e = segs.get(k);
      if (!e || inked) segs.set(k, { from, to, width: 1, color: inked ? ink : HAIR });
    };
    const joint = (id: string, x: number, y: number) => {
      if (!placed.has(id)) {
        placed.set(id, { x, y });
        nodes.push({ id, kind: "label", x, y, text: "", font: "mono", color: HAIR });
      }
    };
    // One expanded technique's block hangs from one joint above it; only the selected reference
    // gets its own connector, an elbow from that joint, so 1,000 references draw no fan (I5).
    const block = view === g ? blockTech(g) : null;
    const top = 3 * TREE_BAND - NODE; // above the block's first row, below the label rows
    for (const [parent, kids] of view.children) {
      const a = placed.get(parent)!;
      if (parent === block) {
        joint(`j:rf:${parent}`, a.x, top);
        seg(parent, `j:rf:${parent}`, path.ids.has(parent));
        const r = kids.find((k) => k === sel);
        if (r) {
          joint(`j:rs:${r}`, placed.get(r)!.x, top);
          seg(`j:rf:${parent}`, `j:rs:${r}`, true);
          seg(`j:rs:${r}`, r, true);
        }
        continue;
      }
      for (const child of kids) {
        const b = placed.get(child)!;
        const inked = path.ids.has(parent) && path.ids.has(child);
        if (child.startsWith("ref:")) {
          seg(parent, child, inked); // Show all: a reference column shares its technique's x
          continue;
        }
        // The bar sits just above the child band, clear of the parent's 3 staggered label rows
        // (design judgement §7: the mid-band bar ran through the lower domain labels).
        const mid = b.y - (b.y - a.y) * 0.1; // about 6 px above the child at fit
        joint(`j:dn:${parent}`, a.x, mid);
        joint(`j:up:${child}`, b.x, mid);
        seg(parent, `j:dn:${parent}`, inked);
        seg(`j:dn:${parent}`, `j:up:${child}`, inked);
        seg(`j:up:${child}`, child, inked);
      }
    }
    const edges = [...segs.values()];
    edges.sort((x, y) => Number(x.color !== HAIR) - Number(y.color !== HAIR)); // the path draws last
    scene.setNodes(nodes);
    scene.setEdges(edges);
    scene.select(sel);
    if (zoomed !== fitted) scene.fitAll(zoomed ? LABEL_FIT / 4 : LABEL_FIT); // into a branch, or back out of it
    fitted = zoomed;
  }

  /** A reference outside the board scope: dimmed, never selected (audit row 10). */
  function refused(id: string) {
    const n = g.nodes.get(id);
    return n?.kind === "ref" && !data.get().inScope(n.refId);
  }

  function select(id: string | null) {
    if (id && (!g.nodes.has(id) || refused(id))) {
      scene?.select(sel); // out of scope (audit row 10) or gone: keep what was selected
      return;
    }
    sel = id;
    came = branchOf(id ? g.nodes.get(id) : undefined, (b) => b === came);
    render();
    live.textContent = sel ? nameOf(data.get(), g.nodes.get(sel)!) : "";
  }

  function zoomTo(id: string) {
    zoomed = id;
    select(id);
  }
  host.querySelector(".tree-whole")!.addEventListener("click", () => {
    zoomed = fitted = null;
    render();
    scene?.fitAll(LABEL_FIT); // a camera the artist moved goes back too
  }, { signal: life.signal });

  allBtn.addEventListener("click", () => {
    showAllSession = !showAllSession;
    allBtn.setAttribute("aria-pressed", String(showAllSession));
    render();
  }, { signal: life.signal });

  stage.addEventListener("keydown", (e) => {
    const handled = canvasKeys(e, {
      move: (dir) => {
        // Out-of-scope references are stepped over in the same direction (Plan 4 T6 M3); a refused
        // first child walks on to its next sibling. Parents are never references, so never refused.
        // So are the pictures a zoomed technique has but doesn't draw.
        const step = dir === "child" ? "next" : dir;
        const skip = (id: string) => refused(id) || (id.startsWith("ref:") && !drawn.nodes.has(id));
        let next = move(g, sel, dir, came);
        for (let n = g.nodes.size; next && skip(next) && n > 0; n--) next = move(g, next, step, came);
        if (next) select(next);
      },
      // With a selection, Enter is the scene's: it emits `activate` (carry-in 1). With none, Enter
      // starts one on the first operation (final review I3: every canvas action from the keyboard).
      activate: () => {
        if (!sel) select(move(g, null, "child"));
      },
      clear: () => select(null),
    });
    if (handled) e.preventDefault();
  }, { signal: life.signal });

  const unsubscribe = data.subscribe((_s, e) => {
    if (e.reset) {
      sel = zoomed = null; // a library switch (C20)
      fitOnShow = true;
    }
    if (!shown) return void (stale = true);
    render();
    if (fitOnShow) scene?.fitAll(LABEL_FIT);
    fitOnShow = false;
  });

  const make = deps.makeScene ?? ((el: HTMLElement) => createScene(el, deps.api));
  void mountCanvasOrFallback(stage, () => make(stage)).then((sc) => {
    if (dead) return sc?.destroy();
    if (!sc) return; // the fallback paragraph is up; the inspector still works (Review Focus 1)
    scene = sc;
    sc.on("select", (id) => select(id));
    sc.setDraggable((id) => id.startsWith("tech:") && editing()); // read live: a read-only library pans instead
    sc.onDragOver?.((dragged, target) => {
      const v = editing() ? linkable(dragged, target) : null;
      const op = target && data.get().tax.branches.find((b) => `br:${b.id}` === target)?.operationId;
      sc.setDropHint?.(v === "ok" ? { id: target!, color: opInk(data.get().tax, op ?? "").base } : v === "no" ? "blocked" : null);
    });
    sc.onDrop((dragged, target) => {
      if (!editing() || linkable(dragged, target) !== "ok") return;
      deps.api.linkTechnique(dragged.slice(5), target!.slice(3)).then(
        (c) => deps.apply!(c),
        (err) => deps.notice?.(`<p>${esc(sayError(err, data.get().tax))}</p>`),
      );
    });
    sc.on("activate", (id) => {
      const n = id ? g.nodes.get(id) : undefined;
      if (n?.kind === "ref") deps.openReference(n.refId);
    });
    render();
    sc.fitAll(LABEL_FIT);
  });
  render();

  return {
    show() {
      shown = true;
      if (!stale) return;
      stale = false;
      render();
      if (fitOnShow) scene?.fitAll(LABEL_FIT);
      fitOnShow = false;
    },
    hide() {
      shown = false;
    },
    destroy() {
      dead = true;
      life.abort();
      unsubscribe();
      scene?.destroy();
      scene = null;
      host.replaceChildren();
      host.classList.remove("tree");
    },
  };
}
