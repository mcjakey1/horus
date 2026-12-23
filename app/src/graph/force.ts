// The Galaxy's force layout, pure and synchronous so it runs in Node tests and, in batches, in
// force.worker.ts (never on the UI thread, SPEC §10). Scores pull references together (SPEC §4).
import { forceCenter, forceLink, forceManyBody, forceRadial, forceSimulation, type Force, type SimulationNodeDatum } from "d3-force";
import type { Edge } from "../api";
import { COLLIDE_R, NODE } from "./constants";

export type XY = { x: number; y: number };
export type ForceIn = { ids: string[]; edges: Edge[]; seed: number; prev?: Record<string, XY> };
/** `run` names one layout: the worker echoes it, and the view drops messages from older runs. */
export type ToWorker = { type: "start"; run: number; input: ForceIn } | { type: "stop" };
export type FromWorker =
  | { type: "tick"; run: number; ids: string[]; xy: Float32Array /* transferable, 2 per id */; alpha: number }
  | { type: "end"; run: number };

const WARMUP = 60; // ticks before the outer ring's radius is measured (cold starts only)
const MAX_TICKS = 600;
const ALPHA_END = 0.01;
const MANY = 2000; // from here on the layout is coarser, or 10,000 references take minutes

/** A small seeded generator in [0, 1), so the same input lays out the same way. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function hash(id: string): number {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Deterministic from a hash of the id: a point in a disc of radius `disc`. */
export function initialPosition(id: string, seed: number, disc = 300): XY {
  const r = lcg(hash(id) ^ Math.imul(seed, 2654435761));
  const rad = disc * Math.sqrt(r());
  const ang = 2 * Math.PI * r();
  return { x: rad * Math.cos(ang), y: rad * Math.sin(ang) };
}

/**
 * d3's forceCollide for one radius, on a grid of cells one diameter wide instead of a quadtree:
 * a pile of pictures costs it a tenth. Every pair in reach is pushed apart, half each.
 */
export function gridCollide<T extends SimulationNodeDatum>(radius: number, iterations: number): Force<T, undefined> {
  let nodes: T[] = [];
  let random = () => 0.5;
  const reach = 2 * radius;
  const f = () => {
    const n = nodes.length;
    const px = new Float64Array(n), py = new Float64Array(n); // where each will be after this tick
    for (let k = 0; k < iterations; k++) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity;
      for (let i = 0; i < n; i++) {
        const a = nodes[i];
        px[i] = a.x! + a.vx!;
        py[i] = a.y! + a.vy!;
        x0 = Math.min(x0, px[i]);
        x1 = Math.max(x1, px[i]);
        y0 = Math.min(y0, py[i]);
      }
      const w = Math.floor((x1 - x0) / reach) + 3; // an empty column each side, so rows never touch
      const around = [0, 1, -1, w, -w, w + 1, w - 1, 1 - w, -1 - w];
      const head = new Map<number, number>(); // cell → the last node put in it
      const next = new Int32Array(n); // node → the one before it in its cell, or -1
      for (let i = 0; i < n; i++) {
        const cell = (Math.floor((py[i] - y0) / reach) + 1) * w + Math.floor((px[i] - x0) / reach) + 1;
        for (const d of around)
          for (let j = head.get(cell + d) ?? -1; j >= 0; j = next[j]) {
            const dx = px[i] - px[j] || (random() - 0.5) * 1e-6;
            const dy = py[i] - py[j] || (random() - 0.5) * 1e-6;
            const far = dx * dx + dy * dy;
            if (far >= reach * reach) continue;
            const push = (reach / Math.sqrt(far) - 1) / 2;
            const x = dx * push, y = dy * push;
            nodes[i].vx! += x;
            nodes[i].vy! += y;
            nodes[j].vx! -= x;
            nodes[j].vy! -= y;
            px[i] += x; // the next pair starts from here
            py[i] += y;
            px[j] -= x;
            py[j] -= y;
          }
        next[i] = head.get(cell) ?? -1;
        head.set(cell, i);
      }
    }
  };
  return Object.assign(f, {
    initialize(ns: T[], r: () => number) {
      nodes = ns;
      random = r;
    },
  });
}

type N = SimulationNodeDatum & { id: string; deg: number };
type L = { source: string | N; target: string | N; score: number };

/** A stepping simulation. `step(n)` runs up to n ticks and says whether the layout is done. */
export function createForce(input: ForceIn): {
  step(n: number): boolean;
  positions(): Record<string, XY>;
  alpha(): number;
  ticks(): number;
} {
  const known = new Set(input.ids);
  const edges = input.edges.filter((e) => e.a !== e.b && known.has(e.a) && known.has(e.b));
  const nbrs = new Map<string, string[]>(input.ids.map((id) => [id, []]));
  for (const e of edges) {
    nbrs.get(e.a)!.push(e.b);
    nbrs.get(e.b)!.push(e.a);
  }
  const many = input.ids.length > MANY;
  const disc = Math.max(300, COLLIDE_R * Math.sqrt(input.ids.length)); // room for all of them
  const prev = input.prev;
  const warm = !!prev && input.ids.some((id) => prev[id]);
  // Warm start: a placed node keeps its place; a new one starts among its placed neighbours.
  const start = (id: string): XY => {
    if (prev?.[id]) return prev[id];
    const placed = (nbrs.get(id) ?? []).map((n) => prev?.[n]).filter((p): p is XY => !!p);
    if (placed.length) {
      const j = initialPosition(id, input.seed); // a small, deterministic offset so it isn't stacked
      return {
        x: placed.reduce((s, p) => s + p.x, 0) / placed.length + j.x / 30,
        y: placed.reduce((s, p) => s + p.y, 0) / placed.length + j.y / 30,
      };
    }
    return initialPosition(id, input.seed, disc);
  };
  const nodes: N[] = input.ids.map((id) => ({ id, deg: nbrs.get(id)!.length, ...start(id) }));
  const links: L[] = edges.map((e) => ({ source: e.a, target: e.b, score: e.score }));
  const sim = forceSimulation<N>(nodes)
    .randomSource(lcg(input.seed))
    .force(
      "link",
      forceLink<N, L>(links)
        .id((d) => d.id)
        .strength((l) => l.score)
        .distance((l) => 40 + 160 * (1 - l.score)),
    )
    .force("charge", forceManyBody<N>().strength(-30).theta(many ? 1.5 : 0.9))
    .force("center", forceCenter<N>(0, 0))
    // I3 (controller ruling): tiles inside a cluster stay legible instead of stacking. The radius
    // covers a square card's corners (final review M2).
    .force("collide", gridCollide<N>(COLLIDE_R, 2))
    .stop(); // d3-force otherwise starts its own timer
  if (many) sim.alphaDecay(0.045); // about 100 ticks instead of 200
  if (warm) sim.alpha(0.1); // already settled: nudge, don't rebuild
  let ticks = 0;
  let ringed = false;

  /** R_OUT = 1.25 × the connected cluster's radius; references with no edges sit on it. */
  const addRing = () => {
    ringed = true;
    const linked = nodes.filter((n) => n.deg > 0);
    let r: number;
    if (linked.length) {
      const cx = linked.reduce((s, n) => s + n.x!, 0) / linked.length;
      const cy = linked.reduce((s, n) => s + n.y!, 0) / linked.length;
      r = 1.25 * Math.max(NODE, ...linked.map((n) => Math.hypot(n.x! - cx, n.y! - cy)));
    } else r = Math.max(2 * NODE, Math.sqrt(nodes.length) * NODE * 0.8); // nothing tagged: one even ring
    sim.force("ring", forceRadial<N>(r, 0, 0).strength((n) => (n.deg ? 0 : 0.08)));
  };

  return {
    step(n) {
      for (let i = 0; i < n; i++) {
        if (!ringed && (warm || ticks >= WARMUP)) addRing();
        sim.tick();
        ticks++;
        if (sim.alpha() < ALPHA_END || ticks >= MAX_TICKS) return true;
      }
      return false;
    },
    positions() {
      const out: Record<string, XY> = {};
      for (const n of nodes) out[n.id] = { x: Number.isFinite(n.x) ? n.x! : 0, y: Number.isFinite(n.y) ? n.y! : 0 };
      return out;
    },
    alpha: () => sim.alpha(),
    ticks: () => ticks,
  };
}

/** Runs `ticks` ticks (or until the layout settles) and returns every position. */
export function runForce(input: ForceIn, ticks: number): Record<string, XY> {
  const f = createForce(input);
  f.step(ticks);
  return f.positions();
}
