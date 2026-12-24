// Intake (SPEC §2, §6.5, §9): drag-and-drop, paste, and the file pickers of the Inbox and the
// status bar. Every route waits in one queue, so a picture lands in the library it was meant for,
// applies the import's Change to the store (B4) and ends in the same notice: "Added N to the
// Inbox", an optional note field, and a row per duplicate (Show, or Merge its empty fields).
// Intake never asks the artist to classify anything, and never fetches a URL.
import type { DragDropEvent } from "@tauri-apps/api/webview";
import type { Api, DupGroup, FieldPatch, IntakeMeta, ImportReport, ImportResult } from "./api";
import { esc } from "./esc";
import { clearOnUndo, fileName, importProgress, intakeHTML, keptNote, markImport, nameAmong, noteSaved, type SavedNote, stem, summaryHTML } from "./importer";
import { isTextEntry } from "./keys";
import type { Store } from "./store";
import { presetFrom } from "./tagging/model";
import type { PickerOpts } from "./tagging/picker";

export type IntakeDeps = {
  api: Api;
  store: Store;
  openPicker(opts: PickerOpts): void;
  notice(html: string): void;
  /** A duplicate's Show: open that reference (switching views if needed). */
  show?(id: string): void;
  /** Pictures that look the same as ones the library had: the artist reviews them side by side. */
  review?(groups: DupGroup[]): void;
};
/** `index`: its place in `report.duplicates`; `file`: the name it came with; `names`: both names with their file types, when only those tell them apart; `added`: "Add anyway" made it its own reference; `hidden`: "Show only this board" hides the existing one, so nothing is said of it (P10-6). */
export type DupRow = { index: number; file: string; existingId: string; title: string; action: "show" | "merge"; fills: ("note" | "sourceUrl")[]; added: boolean; names?: [string, string]; hidden?: true };
/** What `getCurrentWebview()` offers; the payload's position is in physical pixels. */
export type DropWin = { onDragDropEvent(cb: (e: { payload: DragDropEvent }) => void): Promise<() => void> };

/** What a drop lands on, hit-tested against the layout seen during the drag: Find similar's
 * drop target shows only while `.search` has `is-drag`, and the listener that clears it may run
 * first, so the class is held on for the hit-test (QA F1). Tauri reports physical pixels. */
export function dropHit(doc: Document, pos: { x: number; y: number }): Element | null {
  const search = doc.querySelector(".search");
  const force = !!doc.querySelector("[data-similar-drop]") && !search?.classList.contains("is-drag");
  if (force) search?.classList.add("is-drag");
  const dpr = doc.defaultView?.devicePixelRatio || 1;
  const hit = doc.elementFromPoint?.(pos.x / dpr, pos.y / dpr) ?? null;
  if (force) search?.classList.remove("is-drag");
  return hit;
}

export const NO_IMAGE = "Paste the image itself — Horus doesn't download from the web.";
/** Pictures added this close to the ones before, in ms, are one import to the artist: they share one
 * notice and one note (S5-1), and what the first ones said stays (S4-3). */
const BATCH = 15_000;
const FIELDS = ["note", "sourceUrl"] as const;
const isHttp = (s?: string | null): s is string => !!s && /^https?:\/\//i.test(s.trim());

/** One row per file that was already there (s1). Merge only fills what the existing one lacks
 * (Decision 1), and shows once per reference. `metas`: what each duplicate came with. `again`: row
 * index to the id "Add anyway" gave it. */
export function dupRows(report: ImportReport, store: Store, metas: IntakeMeta[], again: Map<number, string> = new Map()): DupRow[] {
  const merging = new Set<string>();
  return report.duplicates.flatMap(([path, id], index) => {
    const r = store.refs.get(id);
    if (!r) return [];
    const hidden = !store.inScope(id) && !report.added.includes(id);
    const fills = hidden || merging.has(id) ? [] : FIELDS.filter((k) => metas[index]?.[k]?.trim() && !r[k]?.trim());
    if (fills.length) merging.add(id);
    const mine = again.get(index);
    const came = { title: stem(path), file: path }, name = nameAmong(came, [r]);
    return [{ index, file: stem(path), existingId: id, title: r.title, action: fills.length ? "merge" : "show", fills, added: mine !== undefined && store.refs.has(mine), ...(hidden ? { hidden } : name === came.title ? {} : { names: [name, nameAmong(r, [came])] as [string, string] }) }];
  });
}

/** Where a file sat inside the picked folder, its name first ("Harbour/night"), as Rust stores it. */
export function folderOf(path: string, roots: string[]): string | undefined {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = norm(path);
  const root = roots.map(norm).find((r) => p.startsWith(`${r}/`));
  if (root === undefined) return undefined;
  const parts = [root.split("/").pop()!, ...p.slice(root.length + 1).split("/").slice(0, -1)];
  return parts.filter((x) => x && !x.endsWith(":")).join("/") || undefined; // a whole drive has no name
}

/** The copied picture as its page had it. DOMParser loads nothing. */
function imgOf(dt: DataTransfer): Element | null {
  const html = dt.getData("text/html");
  return html ? new DOMParser().parseFromString(html, "text/html").querySelector("img[src]") : null;
}
/** The page the image came from, if the clipboard says (never fetched). */
function sourceUrlOf(dt: DataTransfer): string | undefined {
  const src = imgOf(dt)?.getAttribute("src");
  if (isHttp(src)) return src.trim();
  return dt
    .getData("text/uri-list")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => !l.startsWith("#") && isHttp(l));
}

/** Browsers call every copied picture "image.png" (S5-3). What its page says of it, or else the end of
 * its address, is a better name; Rust takes the type from the content. */
function pastedName(f: File, alt: string, url = ""): string {
  if (f.name && !/^image\.\w+$/i.test(f.name)) return f.name;
  let end = stem(url.replace(/[?#].*$/, "").replace(/^\w+:\/\/[^/]*\/?/, ""));
  try {
    end = decodeURIComponent(end);
  } catch {} // a stray % is part of the name
  const name = [alt, end].map((s) => s.replace(/[\s\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 80).trim()).find(Boolean);
  return name ? `${name}.png` : f.name || "pasted.png";
}

/** One notice's import, or several that came close together. */
type Batch = {
  report: ImportReport;
  metas: IntakeMeta[]; // what each of `report.duplicates` came with
  roots: string[];
  again: Map<number, string>;
  at: number; // when its last import ended
  saved?: SavedNote; // its note
  before: string; // what became of the words typed for the pictures before these
};

/** Call it to unwire. */
export type Intake = (() => void) & {
  /** An import is running or waiting. */
  busy(): boolean;
  /** Runs `job`, a library switch, once every queued import has finished (I3). What those imports
   * said, and a note typed for the pictures on show, stay on show after it, also when the other library
   * did not open. While `job` runs there is no library to add a picture to. */
  thenSwitch(job: () => Promise<void>): Promise<void>;
};

export function wireIntake(win: DropWin | null, doc: Document, deps: IntakeDeps): Intake {
  const { api, store } = deps;
  // The latest notice's import, for its note field and duplicate rows; gone after a library switch.
  let last: Batch | null = null;
  // Imports run one at a time, in arrival order: a paste or drop during an import waits its turn
  // (SPEC §2's "20 screenshots in two minutes"), never dropped.
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0; // intakes queued or running; while any, a close waits for them (R2)
  let ended: string[] | null = null; // while a switch waits: what each import said at its end
  let switching = false;

  /** Its summary is what the notice says now. */
  const onShow = () => {
    const notice = doc.querySelector<HTMLElement>("#import-notice");
    return !!last && !!notice && !notice.hidden && notice.dataset.kind === "import";
  };
  const noteField = () => doc.querySelector<HTMLInputElement>("#import-notice form[data-intake-note] [name=note]");

  /** Rewrites the notice, keeping its lists open, the words typed in it and the keyboard. `why`:
   * something that went wrong since. */
  const render = (why = "") => {
    if (!last) return;
    const { report, metas, again, saved, before } = last;
    const notice = doc.querySelector("#import-notice");
    const lists = () => [...(notice?.querySelectorAll<HTMLDetailsElement>("details[data-keep]") ?? [])];
    const was = new Map(lists().map((d) => [d.dataset.keep, d.open]));
    const running = notice?.querySelector(".progress-line"), old = noteField();
    const typed = old && { value: old.value, at: old.selectionStart, on: old === doc.activeElement };
    const had = !!notice?.querySelector("[data-body]")?.contains(doc.activeElement);
    const similar = (report.similar ?? []).flatMap(([a, b]): [string, string][] => {
      const [x, y] = [store.refs.get(a), store.refs.get(b)];
      return x && y && store.inScope(b) ? [[nameAmong(x, [y]), nameAmong(y, [x])]] : [];
    });
    // New pictures are on no board yet, so under "Show only this board" the Library doesn't show them.
    const only = report.added.some((id) => !store.inScope(id)) && store.boards.find((b) => b.id === store.scope);
    deps.notice(
      why + before + intakeHTML(report, { dups: dupRows(report, store, metas, again), similar }, saved) +
        (only ? `<p>Horus shows only the board “${esc(only.name)}” now. <button type="button" class="text-btn" data-scope-clear>Show all</button></p>` : ""),
    );
    if (running) notice!.querySelector("[data-body]")!.prepend(running);
    for (const d of lists()) d.open = was.get(d.dataset.keep) ?? d.open;
    const now = noteField();
    if (typed && now) now.value = typed.value;
    if (typed?.on && now) now.focus(), now.setSelectionRange(typed.at, typed.at);
    else if (had) (notice!.querySelector<HTMLElement>("[data-dup-again]") ?? notice!.querySelector<HTMLElement>("#import-dismiss"))?.focus();
    markImport(doc, report.added); // an undo of this import clears it (D9)
  };
  const failure = (what: string, err: unknown) => `<p>${esc(what)}: ${esc(String(err))}</p>`;
  const failed = (what: string) => (err: unknown) => deps.notice(failure(what, err));
  function shown(report: ImportReport, meta: IntakeMeta, roots: string[], before: string) {
    const notice = doc.querySelector("#import-notice [data-body]");
    if (notice) notice.innerHTML = ""; // a new import's lists start as they should
    last = { report, metas: report.duplicates.map(() => meta), roots: [...roots], again: new Map(), at: Date.now(), before };
    render();
  }
  /** Puts the next import's report under the one on show. */
  function join(b: Batch, r: ImportReport, meta: IntakeMeta, roots: string[]) {
    const a = b.report, sum = <T>(x: T[] = [], y: T[] = []) => [...x, ...y];
    const left = !a.cancelled ? r.left : !r.cancelled ? a.left : a.left === undefined || r.left === undefined ? undefined : a.left + r.left;
    b.report = {
      added: sum(a.added, r.added),
      duplicates: sum(a.duplicates, r.duplicates),
      skipped: sum(a.skipped, r.skipped),
      warnings: sum(a.warnings, r.warnings),
      restored: sum(a.restored, r.restored),
      similar: sum(a.similar, r.similar),
      cancelled: a.cancelled || r.cancelled,
      left,
    };
    b.metas.push(...r.duplicates.map(() => meta));
    b.roots.push(...roots);
    b.at = Date.now();
    render();
  }
  /** One call for the whole batch: one undo step. A picture that got a note of its own meanwhile keeps
   * it. Rejects when no picture has the note. */
  async function saveNote(b: Batch, note: string): Promise<SavedNote> {
    const all = b.report.added.flatMap((id) => store.refs.get(id) ?? []);
    const ids = all.filter((r) => !r.note?.trim()).map((r) => r.id);
    if (!ids.length) throw !all.length ? "the pictures are not in the library any more" : all.length === 1 ? "the picture has a note already" : "the pictures have notes already";
    store.apply(await api.setField(ids, { note }));
    b.metas = b.metas.map((m) => ({ ...m, note })); // now intake metadata: a duplicate may merge it
    return (b.saved = { text: note, kept: all.length - ids.length });
  }
  const notSaved = (note: string, err: unknown) => `<p>Your note “${esc(note)}” was not saved: ${esc(String(err))}</p>`;
  /** Takes the words typed for the pictures on show out of the notice: they are theirs (S5-2). The job
   * it gives saves them, and says what became of them. */
  function takeWords(): () => Promise<string> {
    const field = noteField(), words = field?.value.trim(), theirs = last;
    if (!words || !theirs) return async () => "";
    field!.form!.remove();
    return () =>
      saveNote(theirs, words).then(
        (s) => `<p class="intake-saved">Your note “${esc(words)}” is saved with the pictures added before.${keptNote(s)}</p>`,
        (err) => notSaved(words, err),
      );
  }

  /** Queues one intake behind any running one. */
  function run(meta: IntakeMeta, steps: (() => Promise<ImportResult>)[], roots: string[] = []): Promise<string[] | null> {
    if (!steps.length) return Promise.resolve(null);
    if (switching) {
      deps.notice(`<p>Another library is opening. Add the pictures again when it is on the screen.</p>`);
      return Promise.resolve(null);
    }
    // ponytail: a close that lands before this IPC does can still win; a sync flag would need
    // a Rust-side queue.
    if (pending++ === 0) void api.intakeBusy(true).catch(() => {});
    const job = queue
      .then(takeWords()) // before the next ones come
      .then((before) => runNow(meta, steps, roots, before))
      .finally(() => {
        if (--pending === 0) void api.intakeBusy(false).catch(() => {});
      });
    queue = job;
    return job;
  }

  /** Runs one intake's imports in order, applying each Change, then shows one notice for them all. Never rejects. */
  async function runNow(meta: IntakeMeta, steps: (() => Promise<ImportResult>)[], roots: string[], before: string): Promise<string[] | null> {
    const joins = () => !before && onShow() && last!.saved === undefined;
    const near = joins() && Date.now() - last!.at < BATCH ? last : null;
    const progress = importProgress(doc, api, !!near); // "Importing N of M" and Cancel (Plan 6 D15)
    const all: ImportReport = { added: [], duplicates: [], skipped: [], warnings: [], restored: [], similar: [] };
    try {
      for (const [k, step] of steps.entries()) {
        const r = await step();
        store.apply(r.change);
        all.added.push(...r.report.added);
        all.duplicates.push(...r.report.duplicates);
        all.skipped.push(...r.report.skipped);
        all.warnings!.push(...(r.report.warnings ?? []));
        all.restored!.push(...(r.report.restored ?? []));
        all.similar!.push(...(r.report.similar ?? []));
        if (r.report.cancelled || progress.cancelled) {
          all.cancelled = true; // the rest of this intake stays out too
          if (r.report.left !== undefined) all.left = r.report.left + steps.length - 1 - k; // one picture a step
          break;
        }
      }
      progress.done();
      if (near && near === last && joins()) join(near, all, meta, roots);
      else shown(all, meta, roots, (before += await takeWords()())); // typed since, below another text
      ended?.push(before + summaryHTML(all));
      return all.added;
    } catch (err) {
      progress.done();
      const why = failure("The import did not finish", err);
      if (near && near === last && joins()) render(why);
      else deps.notice(before + why);
      ended?.push(why);
      return null;
    }
  }
  const importPaths = (paths: string[]) => (paths.length ? run({}, [() => api.importPaths(paths)], paths) : Promise.resolve(null));

  // ---------- drag and drop ----------
  const unlisten = win?.onDragDropEvent(({ payload: p }) => {
    if (p.type !== "drop" || !p.paths.length) return;
    const hit = dropHit(doc, p.position);
    if (hit?.closest("[data-similar-drop]")) return; // Plan 5: Find similar's drop target searches, never imports
    const onto = hit?.closest<HTMLElement>("[data-ref-drop]")?.dataset.refDrop;
    const source = onto ? store.refs.get(onto) : undefined;
    void importPaths(p.paths).then((added) => {
      // "Tag like this" (SPEC §6.5): each new reference starts with the source's techniques ticked.
      if (source && added) for (const id of added) deps.openPicker({ refId: id, preset: presetFrom(source) });
    });
  });

  // ---------- paste ----------
  const onPaste = (e: ClipboardEvent) => {
    const dt = e.clipboardData;
    if (!dt) return;
    if (isTextEntry(e.target) && dt.getData("text/plain")) return; // Word and Excel copy a picture of the words too
    const files = [...dt.items]
      .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
      .map((i) => i.getAsFile())
      .filter((f): f is File => !!f);
    if (!files.length) {
      if (!isTextEntry(e.target)) deps.notice(`<p>${esc(NO_IMAGE)}</p>`); // a text paste into a field stays one
      return;
    }
    e.preventDefault();
    const url = sourceUrlOf(dt), alt = imgOf(dt)?.getAttribute("alt") ?? "";
    const meta: IntakeMeta = url ? { sourceUrl: url } : {};
    void run(
      meta,
      files.map((f) => async () => api.importBytes(pastedName(f, alt, url), new Uint8Array(await f.arrayBuffer()), meta)),
    );
  };

  // ---------- the notice's note field and duplicate rows; the pickers ----------
  const onSubmit = (e: Event) => {
    const form = (e.target as Element).closest?.<HTMLFormElement>("form[data-intake-note]");
    if (!form) return;
    e.preventDefault();
    const field = noteField(), note = field?.value.trim();
    const cur = last;
    if (!field || !note || !cur) return;
    field.value = ""; // an import that starts now must not save it again
    const mine = () => last === cur && onShow();
    saveNote(cur, note).then(
      (s) => {
        if (mine()) render();
        else if (form.isConnected && !field.value) form.outerHTML = noteSaved(s); // below another text, which stays
      },
      (err) => {
        const now = noteField();
        if (now && !now.value) now.value = note; // given back
        if (mine()) render(notSaved(note, err));
        else deps.notice(notSaved(note, err));
      },
    );
  };

  /** "Add anyway" (s1): the same picture as a reference of its own, under the file's own name. One undo step. */
  let adding = false; // a double-click adds once
  function addAgain(index: number | null) {
    const cur = last;
    if (!cur || adding) return;
    const rows = dupRows(cur.report, store, cur.metas, cur.again).filter((d) => !d.added && (index === null || d.index === index));
    if (!rows.length) return;
    const items = rows.map((d) => {
      const folder = folderOf(cur.report.duplicates[d.index][0], cur.roots);
      return { refId: d.existingId, title: d.file, ...(folder ? { folder } : {}) };
    });
    adding = true;
    api.addRepeats(items).finally(() => (adding = false)).then((c) => {
      const fresh = c.references.filter((r) => !store.refs.has(r.id));
      rows.forEach((d, k) => fresh[k] && cur.again.set(d.index, fresh[k].id));
      store.apply(c);
      if (last === cur) render();
    }, failed("They were not added"));
  }

  const onClick = (e: Event) => {
    const t = e.target as Element;
    const { intake, import: bar } = t.closest<HTMLElement>("[data-intake], [data-import]")?.dataset ?? {};
    const pick = intake ?? bar; // the Inbox's buttons, and the status bar's
    if (pick === "files") return void api.pickImages().then(importPaths);
    if (pick === "folder") return void api.pickFolder("Add a folder of images").then((p) => importPaths(p ? [p] : []));
    const showId = t.closest<HTMLElement>("[data-dup-show]")?.dataset.dupShow;
    if (showId) return deps.show?.(showId);
    if (t.closest("[data-review-similar]")) return last ? deps.review?.((last.report.similar ?? []).map((ids) => ({ ids, certainty: "same" }))) : undefined;
    const again = t.closest<HTMLElement>("[data-dup-again]")?.dataset.dupAgain;
    if (again !== undefined) return addAgain(again === "all" ? null : Number(again));
    const mergeId = t.closest<HTMLElement>("[data-dup-merge]")?.dataset.dupMerge;
    if (!mergeId || !last) return;
    const cur = last;
    const row = dupRows(cur.report, store, cur.metas).find((d) => d.existingId === mergeId && d.action === "merge");
    if (!row) return;
    const patch: FieldPatch = {};
    for (const k of row.fills) patch[k] = cur.metas[row.index][k]!.trim(); // only the empty fields; absent keys keep theirs
    api.setField([mergeId], patch).then(
      (c) => {
        store.apply(c);
        if (last === cur) render();
      },
      failed("The merge did not finish"),
    );
  };

  const unsubscribe = store.subscribe((c) => {
    if (c.reset) last = null; // the old library's ids mean nothing now
    if (!last || !onShow()) return;
    // While its summary is on show: an undone "Add anyway" can be offered again, and the scope is what it says.
    const undone = [...last.again.values()].some((id) => c.removed.includes(id));
    // One of several imports undone: the notice is about the rest. With none left it goes (clearOnUndo).
    const left = last.report.added.filter((id) => !c.removed.includes(id));
    const fewer = left.length > 0 && left.length < last.report.added.length;
    if (fewer) last.report.added = left;
    if (undone || fewer || c.scope || c.scopeCleared) render();
  });

  async function thenSwitch(job: () => Promise<void>) {
    const from = fileName(store.root);
    const keep = takeWords();
    ended = [];
    let q; // until the queue stops growing; `runNow` never rejects
    do await (q = queue);
    while (q !== queue);
    const said = ended.join("");
    ended = null;
    switching = true;
    let notes = "";
    try {
      notes = (await keep()) + (await takeWords()()); // the second: typed during the wait
      await job();
    } finally {
      switching = false;
    }
    if (!said && !notes) return;
    const notice = doc.querySelector<HTMLElement>("#import-notice");
    const now = notice && !notice.hidden ? notice.querySelector("[data-body]")!.innerHTML : ""; // the new library's own warnings, or why it did not open
    deps.notice(`${now}${notes}${said && `<p>The import into “${esc(from)}” is done:</p>${said}`}`);
  }

  doc.addEventListener("paste", onPaste);
  doc.addEventListener("submit", onSubmit);
  doc.addEventListener("click", onClick);
  const offUndo = clearOnUndo(doc, store);
  const off = () => {
    offUndo();
    void unlisten?.then((f) => f());
    unsubscribe();
    doc.removeEventListener("paste", onPaste);
    doc.removeEventListener("submit", onSubmit);
    doc.removeEventListener("click", onClick);
  };
  return Object.assign(off, { busy: () => pending > 0, thenSwitch });
}
