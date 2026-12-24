// What an import says: its progress, its summary, and the notice box they stand in. Every way in
// (drop, paste, the Inbox's and the status bar's buttons) goes through the queue in intake.ts.
import { type Api, IMAGE_EXTS, type ImportReport, type IntegrityReport, type Skip } from "./api";
import { dropTyped } from "./confirm";
import { esc } from "./esc";
import type { DupRow } from "./intake";
import type { Store } from "./store";

/** Named wherever a folder can be added, and when a file is refused (d5). */
export const FORMATS =
  "Horus reads JPEG, PNG, WebP, GIF, TIFF, BMP, TGA, HDR, EXR, PSD, PSB, SVG, PDF (first page) and camera RAW (the camera's own preview).";

export const fileName = (p: string) => p.split(/[\\/]/).pop() || p;
/** The title Rust gives a file: its name without the extension. */
export const stem = (p: string) => fileName(p).replace(/(.)\.[^.]+$/, "$1");
type Named = { title: string; file: string };
const typeOf = (file: string) => /.\.([^.]+)$/.exec(fileName(file))?.[1].toUpperCase();
/** The title, with the file type where another of `others` has the same title and a different type. */
export function nameAmong(x: Named, others: Named[]): string {
  const type = typeOf(x.file);
  return type && others.some((o) => o.title === x.title && typeOf(o.file) !== type) ? `${x.title} (${type})` : x.title;
}
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
/** Files the system leaves in every folder: counted, never listed as problems (e12). */
const SYSTEM = /^(thumbs\.db|ehthumbs\.db|desktop\.ini|\.ds_store|\._.*)$/i;

/** Rust's own sentences that tell the artist something a type or a kind does not. */
const ADVICE = /photoshop|cmyk tiff|password|too many pixels|too long|no size|no pages|no channels/i;
const advice = (s: Skip) => ((s.kind === "unsupported" || s.kind === "unreadable") && ADVICE.test(s.detail) ? s.detail : null);

/** What a skipped file is, where "not a type Horus reads" would be wrong or say too little (S6-4): an
 * AVIF picture, a file called .jpg with something else inside (often a web page saved under that name),
 * or a rare form of a type Horus does read. */
type Kind = Skip["kind"] | "avif" | "misnamed" | "rare";
function kindOf([path, s]: [string, Skip]): Kind {
  if (s.kind !== "unsupported") return s.kind;
  if (s.detail === "AVIF") return "avif";
  if (!IMAGE_EXTS.includes(typeOf(path)?.toLowerCase() ?? "")) return s.kind;
  return s.detail === "unrecognised file type" ? "misnamed" : "rare";
}

/** One file's reason, in the "Show files" list. */
function reason([path, s]: [string, Skip]): string {
  const kind = kindOf([path, s]);
  if (kind === "avif") return "AVIF picture";
  if (kind === "misnamed") return "holds no picture Horus can read";
  if (kind === "rare") return advice(s) ?? "a rare form of its type";
  switch (s.kind) {
    case "tooLarge":
      return "larger than 500 MB";
    case "insideLibrary":
      return "already inside the library folder";
    case "unsupported":
      return advice(s) ?? "not a type Horus reads";
    case "raw":
      return "camera RAW with no preview Horus can show";
    case "heic":
      return "HEIC photo";
    case "rawPaired":
      return `left out, ${s.detail} was added`;
    case "unreadable":
      return advice(s) ?? "could not be read";
    case "writeFailed":
      return `could not be saved (${s.detail})`;
  }
}

/** "a.png, b.png", while there are few enough to read. */
const names = (paths: string[]) => (paths.length <= 3 ? `: ${paths.map(fileName).join(", ")}` : "");
/** "12 EXR, 6 PSD", the most common type first. */
function types(paths: string[]): string {
  const by = new Map<string, number>();
  for (const p of paths) {
    const x = typeOf(p) ?? "without an extension";
    by.set(x, (by.get(x) ?? 0) + 1);
  }
  return [...by].sort((a, b) => b[1] - a[1]).map(([x, k]) => `${k} ${x}`).join(", ");
}
/** One line per reason, with the way round it (p10). What needs attention comes first. */
const SKIPPED: [Kind, (paths: string[]) => string][] = [
  ["writeFailed", (p) => `${n(p.length, "file")} could not be saved in the library${names(p)}. Check that the disk has space and that the library folder can be written to.`],
  ["unreadable", (p) => `${n(p.length, "file")} could not be read${names(p)}. ${p.length === 1 ? "It" : "They"} may be damaged or only partly downloaded.`],
  ["tooLarge", (p) => `${n(p.length, "file is", "files are")} larger than 500 MB${names(p)}. Save a smaller copy and add that.`],
  ["raw", (p) => `${n(p.length, "camera RAW file has", "camera RAW files have")} no preview Horus can show (${types(p)}). Export JPEG or TIFF and add that.`],
  ["heic", (p) => `${n(p.length, "HEIC photo")} skipped. Horus can't read HEIC: export JPEG and add that.`],
  ["avif", (p) => `${n(p.length, "AVIF picture")} skipped. Horus can't read AVIF: export JPEG or PNG and add that.`],
  ["misnamed", (p) => `${n(p.length, "file is", "files are")} called ${[...new Set(p.map((x) => `.${typeOf(x)!.toLowerCase()}`))].join(" or ")} but ${p.length === 1 ? "holds" : "hold"} no picture Horus can read${names(p)}. Download ${p.length === 1 ? "it" : "them"} again.`],
  ["rare", (p) => `${n(p.length, "file has", "files have")} a rare form that Horus can't read (${types(p)})${names(p)}. Export PNG or JPEG and add that.`],
  ["unsupported", (p) => `${n(p.length, "file is", "files are")} not a type Horus reads (${types(p)}). For a picture, export PNG or JPEG and add that. ${FORMATS}`],
  ["rawPaired", (p) => `${n(p.length, "RAW file was", "RAW files were")} left out, because the JPEG of the same shot was added.`],
  ["insideLibrary", (p) => `${n(p.length, "item is", "items are")} already inside the library folder${names(p)}.`],
];
/** Rust's warnings are plain text for a log; these are what they mean for the picture (e10, p8).
 * The first match wins: a profile that ends early is a colour problem, not a cut-off picture. */
const WARNED: [RegExp, (paths: string[]) => string, short: string][] = [
  [/icc|colou?r|profile|cmyk|ycck/i, (p) => `${n(p.length, "picture shows", "pictures show")} approximate colours and tones, because the colour profile could not be used${names(p)}.`, "approximate colours"],
  [/orientation/i, (p) => `${n(p.length, "picture", "pictures")} may be turned the wrong way${names(p)}.`, "may be turned the wrong way"],
  [/cut|truncat|incomplete|premature|end of|end marker/i, (p) => `${n(p.length, "picture looks", "pictures look")} cut off, so part of ${p.length === 1 ? "it is" : "them is"} missing${names(p)}. Copy or download ${p.length === 1 ? "it" : "them"} again.`, "looks cut off"],
];

/** How many repeats have their first copy in this same import: the library didn't have them before. */
const copiesIn = (r: ImportReport) => r.duplicates.filter(([, id]) => r.added.includes(id)).length;

export const NO_PICTURES = "No pictures yet. Drop, paste or open a folder to add references.";
/** The same, but true when they are all in the Trash. */
export const noPictures = ({ trash: { length: n } }: Store) =>
  n ? `${n === 1 ? "The only picture is" : `All ${n} pictures are`} in the Trash. Drop, paste or open a folder to add references.` : NO_PICTURES;

/** "“Two hands” and “Harbour”", "“Two hands”, “Harbour”, “Gulls” and 4 more", as HTML. */
export function someOf(titles: string[]): string {
  const t = titles.slice(0, 3).map((x) => `“${esc(x)}”`), rest = titles.length - t.length;
  if (rest) t.push(`${rest} more`);
  return t.length > 1 ? `${t.slice(0, -1).join(", ")} and ${t[t.length - 1]}` : t[0];
}

/** One readable line, one line per kind of problem, then the files behind "Show files". */
export function summaryHTML(r: ImportReport): string {
  const system = r.skipped.filter(([p]) => SYSTEM.test(fileName(p)));
  const skipped = r.skipped.filter(([p]) => !SYSTEM.test(fileName(p)));
  const restored = r.restored?.length ?? 0;
  const copies = copiesIn(r);
  const had = r.duplicates.length - copies;
  const parts = [
    r.added.length ? `Added ${r.added.length} to the Inbox` : "",
    copies ? `${n(copies, "file is a copy", "files are copies")} of others you added now` : "",
    had ? `${n(had, "file was", "files were")} already in the library` : "",
    skipped.length ? `${n(skipped.length, "file")} skipped` : "",
  ].filter(Boolean);
  if (r.cancelled && r.left !== 0) parts.push(`Cancelled: ${r.left ? n(r.left, "file was", "files were") : "the rest was"} not imported`); // Plan 6 D15
  const lines: string[] = [];
  if (restored) lines.push(`${n(restored, "picture was", "pictures were")} in the Trash and ${restored === 1 ? "is" : "are"} back, with tags, notes and board places.`);
  for (const [kind, line] of SKIPPED) {
    const paths = skipped.filter((f) => kindOf(f) === kind && !advice(f[1])).map(([p]) => p);
    if (paths.length) lines.push(line(paths));
  }
  for (const why of new Set(skipped.flatMap(([, s]) => advice(s) ?? []))) {
    const paths = skipped.filter(([, s]) => advice(s) === why).map(([p]) => p);
    lines.push(`${n(paths.length, "file")} skipped${names(paths)} (${why}).`);
  }
  const files = skipped.map((f): [string, string] => [f[0], reason(f)]);
  const rest = new Map<string, string[]>(); // a warning this copy has no words for keeps its own
  const warned = WARNED.map(() => [] as string[]);
  let mended = 0, kept = 0;
  for (const [p, why] of r.warnings ?? []) {
    if (/back in place/.test(why)) {
      mended++; // a duplicate whose stored file was gone or changed: good news, not a fault of this file
      if (/kept as/.test(why)) kept++;
      continue;
    }
    const k = WARNED.findIndex(([re]) => re.test(why));
    if (k >= 0) warned[k].push(p);
    else rest.set(why, [...(rest.get(why) ?? []), p]);
    files.push([p, `added, ${k >= 0 ? WARNED[k][2] : why}`]);
  }
  warned.forEach((paths, k) => paths.length && lines.push(WARNED[k][1](paths)));
  for (const [why, paths] of rest) lines.push(`${n(paths.length, "picture")} added with a warning${names(paths)} (${why}).`);
  if (mended) lines.push(`${n(mended, "picture")} in the library had a missing or changed image file. ${mended === 1 ? "It is" : "They are"} right again.${kept ? ` The changed ${kept === 1 ? "file is kept beside it, with “-changed” in its name" : "files are kept beside them, with “-changed” in their names"}.` : ""}`);
  const line = parts.length ? parts.join(" · ") : restored ? "" : "Nothing to import.";
  return (
    (line ? `<p>${esc(line)}</p>` : "") +
    (lines.length ? `<ul class="sum-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "") +
    (system.length ? `<p class="sum-system">${n(system.length, "system file")} ignored, such as ${esc(fileName(system[0][0]))}.</p>` : "") +
    (files.length
      ? `<details data-keep="files"><summary>Show files</summary><ul>${files.map(([p, why]) => `<li><span class="mono">${esc(fileName(p))}</span> ${esc(why)}</li>`).join("")}</ul></details>`
      : "")
  );
}

/** What this import found out about pictures the library already had. `similar`: titles, new one first. */
export type Found = { dups: DupRow[]; similar?: [string, string][] };

/** `kept`: how many of the pictures had a note of their own, which an import's note never replaces. */
export type SavedNote = { text: string; kept: number };
export const keptNote = ({ kept }: SavedNote) => (kept ? ` ${n(kept, "picture")} kept the ${kept === 1 ? "note it had" : "notes they had"}.` : "");
export const noteSaved = (s: SavedNote) => `<p class="intake-saved">Note saved: “${esc(s.text)}”${s.kept ? `.${keptNote(s)}` : ""}</p>`;

/** The summary, then the optional note field (or what was saved) and one row per duplicate (SPEC §9). */
export function intakeHTML(r: ImportReport, { dups, similar = [] }: Found, saved?: SavedNote): string {
  const note =
    saved
      ? noteSaved(saved)
      : r.added.length
        ? `<form class="intake-note" data-intake-note><input name="note" type="text" autocomplete="off" aria-label="Note for the new references" placeholder="Add a short note (optional)"><button type="submit" class="text-btn">Save note${r.added.length > 1 ? ` for all ${r.added.length}` : ""}</button></form>`
        : "";
  // s1: both pictures are named, and a repeated frame can stand as its own.
  const rows = dups
    .map((d) => {
      const [a, b] = d.names ?? [d.file, d.title];
      const pair = `<i>${esc(a)}</i> is the same picture as ${d.hidden ? "one that is not on this board" : `<i>${esc(b)}</i>`}`;
      return `<li>${d.added ? `${pair}, and is now in the Inbox on its own.` : `${pair}. <button type="button" class="text-btn" data-dup-again="${d.index}" aria-label="Add ${esc(d.file)} anyway">Add anyway</button>`}${
        d.hidden ? "" : ` <button type="button" class="text-btn" data-dup-show="${esc(d.existingId)}" aria-label="Show ${esc(d.title)}">Show</button>`
      }${
        d.action === "merge"
          ? ` <button type="button" class="text-btn" data-dup-merge="${esc(d.existingId)}" title="Adds the ${d.fills.map((f) => (f === "note" ? "note" : "source link")).join(" and ")} it lacks">Merge</button>`
          : ""
      }</li>`;
    })
    .join("");
  const left = dups.filter((d) => !d.added).length;
  const dupBlock = rows
    ? `<details class="intake-dups" data-keep="dups"${dups.length <= 3 ? " open" : ""}><summary>${n(dups.length, "file is a picture", "files are pictures")} you ${copiesIn(r) === r.duplicates.length ? "added twice" : "already have"}</summary>${
        left > 1 ? `<p><button type="button" class="text-btn" data-dup-again="all">Add all ${left} anyway</button> Each keeps its own name and shares the image file.</p>` : ""
      }<ul>${rows}</ul></details>`
    : "";
  const alike = similar.length
    ? `<p class="intake-similar">${
        similar.length <= 3
          ? similar.map(([a, b]) => `<i>${esc(a)}</i> is the same picture as <i>${esc(b)}</i>, in a different file.`).join(" ")
          : `${similar.length} new pictures are the same as pictures you had, in different files.`
      } Both were kept. <button type="button" class="text-btn" data-review-similar>Review…</button></p>`
    : "";
  return summaryHTML(r) + note + alike + dupBlock;
}

/** `LibraryView.warning` (backup recovery, seed or taxonomy problems) for the notice. */
export const warningHTML = (w?: string | null) => (w ? `<p>${esc(w)}</p>` : "");

/** Plan 6 Task 2: the open's integrity report for the same notice. Swept leftovers and
 * rebuilt thumbnails are housekeeping and say nothing. */
export function integrityHTML(r?: IntegrityReport | null): string {
  if (!r) return "";
  let html = "";
  if (r.orphans.length)
    html += `<p>${n(r.orphans.length, "image file isn't", "image files aren't")} in the library. <button type="button" class="text-btn" data-recover="${r.orphans.length}">${r.orphans.length === 1 ? "Add it to the Inbox" : "Add them to the Inbox"}</button></p>`;
  if (r.missingOriginals.length)
    html += `<p>${n(r.missingOriginals.length, "reference is", "references are")} missing ${r.missingOriginals.length === 1 ? "its image file" : "their image files"}. If you still have the original${r.missingOriginals.length === 1 ? ", add it" : "s, add them"} again: Horus puts ${r.missingOriginals.length === 1 ? "it" : "them"} back in place. <button type="button" class="text-btn" data-show-missing>Show them</button></p>`;
  if (r.taxonomyBackupInvalid) html += `<p>The taxonomy backup (taxonomy.bak.json) is damaged. Horus left it as it is.</p>`;
  return html;
}

/** The field of an import's note, while it has words that are saved nowhere yet. */
function typedNote(notice: Element): HTMLInputElement | null {
  const field = notice.querySelector<HTMLInputElement>("form[data-intake-note] [name=note]");
  return field?.value.trim() ? field : null;
}

/** Shows HTML in the `#import-notice` box. No listeners: safe to make more than one. What must not be
 * lost stays: a save failure above the text, and below it words typed in an import's note, unless the
 * text has a field for them. */
export function noticeIn(root: ParentNode): (html: string) => void {
  const notice = root.querySelector<HTMLElement>("#import-notice")!;
  const body = notice.querySelector<HTMLElement>("[data-body]")!;
  return (html) => {
    const failed = notice.hidden ? null : body.querySelector("[data-save-failed]"); // a dismissed one may go
    const field = typedNote(notice), on = field === document.activeElement, at = field?.selectionStart ?? null;
    const form = field?.form;
    body.innerHTML = html;
    notice.hidden = false;
    if (failed && !body.querySelector("[data-save-failed]")) body.prepend(failed);
    if (field && form && !body.querySelector("[data-intake-note]")) {
      body.append(form);
      if (on) field.focus(), field.setSelectionRange(at, at);
    }
    delete notice.dataset.kind; // a newer notice is no import summary until markImport says so (D9)
    delete notice.dataset.added;
  };
}

/** What the notice said is over. What must not be lost stays, as in `noticeIn`. */
export function endNotice(notice: HTMLElement): void {
  const body = notice.querySelector<HTMLElement>("[data-body]")!;
  const failed = body.querySelector("[data-save-failed]"), form = typedNote(notice)?.form;
  for (const x of [...body.childNodes]) if (x !== failed && x !== form) x.remove();
  notice.hidden ||= !body.firstChild;
  delete notice.dataset.kind;
  delete notice.dataset.added;
}

/** D9: the notice now shows an import's summary of `added`, so an undo that takes those back
 * can clear it. Call right after writing the summary. */
export function markImport(root: ParentNode, added: string[]): void {
  const notice = root.querySelector<HTMLElement>("#import-notice");
  if (!notice) return;
  notice.dataset.kind = "import";
  notice.dataset.added = added.join(" ");
}

/** D9: an undo (any change) that removes a reference the shown import summary reported hides
 * that summary. Never any other notice: a Find similar failure stays. Returns the unsubscribe. */
export function clearOnUndo(root: ParentNode, store: Store): () => void {
  return store.subscribe((c) => {
    const notice = root.querySelector<HTMLElement>("#import-notice");
    if (!notice || notice.hidden || notice.dataset.kind !== "import" || !c.removed?.length) return;
    const added = new Set((notice.dataset.added ?? "").split(" ").filter(Boolean));
    if (!c.removed.some((id) => added.has(id))) return;
    notice.querySelector("[data-intake-note]")?.remove(); // its words were for those pictures
    endNotice(notice);
  });
}

/** Plan 6 D15: "<verb> N of M" with a Cancel text button in `#import-notice`, until `stop()`.
 * The import uses it, and so does "Verify image files…". Cancel calls `onCancel` once. Every
 * `[data-progress-slot]` (the status bar, the empty Library) shows the same line, so dismissing the
 * notice, or another one taking its place, never hides a running import (e11). `above`: it stands
 * above what the notice says, until `stop()`. */
export function showProgress(root: ParentNode, verb: string, onCancel: () => void, above = false): { update(done: number, total: number): void; stop(): void } {
  const line = `<span data-progress>${esc(verb)}…</span> <button type="button" class="text-btn" data-cancel>Cancel</button>`;
  const own = `<p class="progress-line">${line}</p>`;
  if (above) root.querySelector("#import-notice [data-body]")!.insertAdjacentHTML("afterbegin", own);
  else noticeIn(root)(own);
  const at = [...root.querySelectorAll("[data-progress-slot]")].map((slot) => {
    const el = document.createElement("span");
    el.className = "progress-line";
    el.innerHTML = line;
    slot.append(el);
    return el;
  });
  const first = root.querySelector("#import-notice .progress-line")!;
  const lines = [first, ...at];
  const buttons = lines.map((l) => l.querySelector<HTMLButtonElement>("[data-cancel]")!);
  const cancel = () => {
    if (buttons[0].disabled) return;
    for (const b of buttons) {
      b.disabled = true;
      b.textContent = "Cancelling…";
    }
    onCancel();
  };
  buttons.forEach((b) => b.addEventListener("click", cancel));
  return {
    update(done, total) {
      for (const l of lines) l.querySelector("[data-progress]")!.innerHTML = `${esc(verb)} <span class="mono">${done}</span> of <span class="mono">${total}</span>`;
    },
    stop: () => (above ? [first, ...at] : at).forEach((el) => el.remove()),
  };
}

/** `showProgress` for one intake: listens to `import://progress` until `done()`. `cancelled`:
 * Cancel was clicked, so an intake of several steps stops before its next one (a one-file step can
 * finish before Rust sees the flag). */
export function importProgress(root: ParentNode, api: Api, above = false): { readonly cancelled: boolean; done(): void } {
  let cancelled = false;
  const prog = showProgress(root, "Importing", () => {
    cancelled = true;
    void api.cancelImport().catch(() => {});
  }, above);
  const unlisten = api.onImportProgress((p) => prog.update(p.done, p.total));
  return {
    get cancelled() {
      return cancelled;
    },
    done() {
      prog.stop();
      void unlisten.then((f) => f()).catch(() => {});
    },
  };
}

/** Wires the notice's Dismiss, which asks before it drops typed words and gives the keyboard back to
 * where it came from; returns `say`. */
export function mountNotice(root: HTMLElement, signal?: AbortSignal): (html: string) => void {
  const notice = root.querySelector<HTMLElement>("#import-notice")!;
  let from: HTMLElement | null = null;
  notice.addEventListener("focusin", (e) => {
    const t = e.relatedTarget as HTMLElement | null;
    if (t && !notice.contains(t)) from = t;
  }, { signal });
  root.addEventListener("click", async (e) => {
    if (!(e.target as Element).closest("#import-dismiss")) return;
    const had = notice.contains(document.activeElement), text = notice.textContent;
    if (typedNote(notice)) {
      if (!(await dropTyped())) return;
      const same = notice.textContent === text;
      typedNote(notice)?.form?.remove();
      if (!same) return; // something was said meanwhile: it has not been read
    }
    notice.hidden = true;
    if (had) (from?.isConnected ? from : root.querySelector<HTMLElement>(".tab.is-on"))?.focus();
  }, { signal });
  return noticeIn(root);
}
