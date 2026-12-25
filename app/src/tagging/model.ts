// The tagging picker's pure rules: which techniques an operation offers, when to ask for the
// domain, the search filter (kept in step with search.rs by match-cases.json), examples, presets.
import type { Branch, DemoExample, NewTag, Reference, Taxonomy, Technique } from "../api";

/** The operation's techniques, in taxonomy order. */
export function techniquesFor(tax: Taxonomy, opId: string): Technique[] {
  const branches = new Set(tax.branches.filter((b) => b.operationId === opId).map((b) => b.id));
  const ids = new Set(tax.branchTechniques.filter((l) => branches.has(l.branchId)).map((l) => l.techniqueId));
  return tax.techniques.filter((t) => ids.has(t.id));
}

/** One branch: inferred. Several: the picker asks (SPEC §6.3). */
export function domainChoice(tax: Taxonomy, opId: string, techId: string): { branchId: string } | { ask: Branch[] } {
  const bs = tax.branches.filter(
    (b) => b.operationId === opId && tax.branchTechniques.some((l) => l.branchId === b.id && l.techniqueId === techId),
  );
  return bs.length === 1 ? { branchId: bs[0].id } : { ask: bs };
}

// Mirrors search.rs `normalise`: no accents, one spelling. Rust's char::is_alphanumeric is
// Alphabetic or N, and Alphabetic (unlike \p{L}) keeps combining vowel signs such as Devanagari U+093E.
const PLAIN: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };
const normalise = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[ßæœøłđðþı]/g, (c) => PLAIN[c])
    .replace(/[^\p{Alphabetic}\p{N}]+/gu, " ")
    .trim()
    .replace(/colour/g, "color")
    .replace(/grey/g, "gray")
    .replace(/centred/g, "centered")
    .replace(/centre/g, "center")
    .replace(/neighbour/g, "neighbor")
    .replace(/behaviour/g, "behavior")
    .replace(/recognise/g, "recognize");
const hasPhrase = (hay: string, phrase: string) => phrase !== "" && ` ${hay} `.includes(` ${phrase} `);

// Mirrors search.rs `stem`: "lines", "lined" and "lining" meet at "lin".
const stem = (w: string) => {
  const s = w.length > 3 && /[^sui]s$/.test(w) ? w.slice(0, -1) : w;
  const m = /^(.{3,})(?:ing|ed)$/.exec(s)?.[1];
  if (m && /[aeiouy]/.test(m)) return m.replace(/([a-z])\1$/, "$1");
  return s.length > 3 && s.endsWith("e") ? s.slice(0, -1) : s;
};
const stems = (s: string) => s.split(" ").map(stem).join(" ");

/** `f` has the query at a word's start ("fog" is not in "infographic"), in another simple form, or
 * spaced differently ("black work"). */
function fits(f: string, n: string): boolean {
  if (` ${f}`.includes(` ${n}`) || hasPhrase(stems(f), stems(n))) return true;
  const letters = n.replace(/ /g, "");
  const words = f.split(" ");
  return letters.length >= 4 && words.some((_, i) => words.slice(i).join("").startsWith(letters));
}

/** search.rs's `tier`: 0 the exact name, 1 the name, 2 a synonym, 3 the description's words,
 * null no match. A blank query is tier 0 for everything. */
export function matchTier(t: Technique, q: string): number | null {
  const n = normalise(q);
  if (!n) return 0;
  const field = (s: string) => {
    const f = normalise(s);
    return fits(f, n) || hasPhrase(n, f);
  };
  if (normalise(t.name) === n) return 0;
  if (field(t.name)) return 1;
  if (t.synonyms.some(field)) return 2;
  const words = n.split(" ").filter((w) => [...w].length > 3); // code points, as Rust's chars().count()
  const d = normalise(t.description);
  return words.length > 0 && words.every((w) => hasPhrase(d, w)) ? 3 : null;
}

/** search.rs's technique rules. A blank query matches everything. */
export const matchesQuery = (t: Technique, q: string): boolean => matchTier(t, q) !== null;

/** The techniques matching `q`, best tier first; the given order within a tier (sort is stable). */
export function rankByQuery(ts: Technique[], q: string): Technique[] {
  return ts
    .map((t) => ({ t, k: matchTier(t, q) }))
    .filter((x): x is { t: Technique; k: number } => x.k !== null)
    .sort((a, b) => a.k - b.k)
    .map((x) => x.t);
}

export type Example = { kind: "library"; ref: Reference } | { kind: "demo"; demo: DemoExample };

/** The library's own uses first (confirmed before suggested, newest first), then demo examples (SPEC §6.2). */
export function examplesFor(refs: Iterable<Reference>, techId: string, n = 2, demo: DemoExample[] = []): Example[] {
  const confirmed = (r: Reference) => r.tags.some((t) => t.techniqueId === techId && !t.suggested);
  const own = [...refs]
    .filter((r) => r.tags.some((t) => t.techniqueId === techId))
    .sort((a, b) => Number(confirmed(b)) - Number(confirmed(a)) || b.addedAt.localeCompare(a.addedAt));
  return [
    ...own.map((ref): Example => ({ kind: "library", ref })),
    ...demo.filter((d) => d.techniqueId === techId).map((d): Example => ({ kind: "demo", demo: d })),
  ].slice(0, n);
}

/** "Tag like this": the source's whole-image technique tags, once each. */
export function presetFrom(source: Reference): NewTag[] {
  const seen = new Set<string>();
  return source.tags.flatMap((t) => {
    const k = `${t.operationId}|${t.techniqueId}|${t.branchId}`;
    if (!t.techniqueId || seen.has(k)) return [];
    seen.add(k);
    return [{ operationId: t.operationId, techniqueId: t.techniqueId, branchId: t.branchId }];
  });
}
