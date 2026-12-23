# Horus artist update (1.1.0) plan

Source: five-artist test of 1.0.0-beta.1 (67 findings: s = storyboard, p = photographer, t = tattoo, d = designer, e = environment) and the research report "Artist reference practice for Horus". The user asked for every finding to be fixed in one update and left the design decisions to the controller.

## Decisions (made for the user, to be reported)

| # | Decision | Why |
|---|---|---|
| A1 | Removing a picture moves it to a **Trash** inside the library. Restore brings back tags, note, links and board places. Only "Empty Trash" deletes Horus's own copies, after a confirmation. The artist's source files are never touched. | Lightroom, Eagle and digiKam separate "remove from board" from "delete"; lost metadata after a restore is a known complaint. |
| A2 | On a board, Delete only removes the picture from that board. | Same convention. |
| A3 | A repeated picture can be added again as its **own reference** (own title, tags, place) sharing one image file. | Repeated panels are deliberate in storyboards; never collapse them silently. |
| A4 | The Inbox tab becomes **Library** with a switch: Inbox, All, Trash (and search matches). One grid, one selection model, one set of bulk actions. | Bulk credit and "show all matches" need tagged pictures too. No second grid. |
| A5 | RAW files show the camera's embedded preview, and the interface says so. When a RAW and a JPEG with the same name sit in the same folder, the JPEG is added and the RAW is listed as "kept out, its JPEG was added". A RAW with no usable preview is skipped with advice. | Photographers expect pairs to be one picture; full RAW development is not Horus's job. |
| A6 | HEIC is recognised and skipped with clear advice (export as JPEG). It is not decoded. | HEVC patent position for a free AGPL app is unclear. Owner's decision to change. |
| A7 | BMP, TGA, HDR, EXR, PSD (flat composite), SVG and PDF (first page) are supported. SVG and PDF never load external files. | e8, d5. |
| A8 | Transparent pictures sit on the N5 card grey in previews; the lightbox offers grey, white, black and checkerboard. | Black and white line art both stay readable. |
| A9 | Value view uses true luminance (linear-light), everywhere pictures show. | `grayscale(1)` shows red as 54 where 127 is right. |
| A10 | GIFs show a badge; they play in the Reference view, Compare and lightbox with a Pause button (Space), and start paused under reduced motion. Grids stay still. | WCAG 2.2.2; Eagle's default. |
| A11 | File metadata fills Creator and Credit when present. Year is filled only for camera photographs. All stay editable. | A scan date is not the year of the artwork. |
| A12 | Folder path inside the imported folder is stored, shown and searched. | Folder names carry client, location, lighting. |
| A13 | Near-duplicates are only ever reported or found by a scan the artist starts; nothing is merged without review. Merge keeps all tags, notes, boards and links, and can be undone. | Artists keep variants on purpose. |
| A14 | A region can become its own picture ("Use this region on its own"): a crop saved as a new reference, linked back to its source. | Makes regions work on boards, in export and in search with no new concept. |
| A15 | Search tolerates typos, spacing and endings, and says so ("Showing results for ..."). Exact, word-start, word-form, then close spelling. | No surprise matches. |
| A16 | Board export makes a new dated subfolder each time. | Storyboarder's convention; never mixes orders. |
| A17 | Board presentation: "Present" button or F5; arrows, Home, End, Esc; starts at the focused picture; no timer. | Shared slideshow grammar; pitching is one panel at a time. |
| A18 | New techniques are added to existing libraries once (taxonomy version 1 to 2) without changing anything the artist edited. Field names stay the same (`prototype/app.js` reads them). | Existing libraries must benefit. |

## Data

`LibraryData.version` becomes 2 (`library.rs` VERSION). Version 1 opens and is saved as 2; 1.0.0-beta.1 then refuses the library ("saved by a newer version") instead of silently dropping the Trash. New fields use `serde(default)`.

- `Reference.folder?: string`, `Reference.animated?: bool`.
- `LibraryData.trash: [{ reference, index, links, boards: [{ boardId, index }], removedAt }]`.
- A repeat has id `<hash>-2`, `-3`, ... and the same `hash`. Checked 2026-12-23: thumbs, images and embeddings already use `hash`; only `import.rs:268`, `integrity.rs:186` and `commands.rs:852` set or compare both.
- `imports.pending.json` in the library root: hash, title, folder, note and source of each image an unfinished import has stored. Written (atomically) before the image file, removed after `library.json` is flushed. Orphans listed there are always offered back, with their names.
- `thumbs/version`: when older than the current number, all previews are rebuilt in the background by the existing rebuild (so `has_thumbs` alone must not skip them) and the lightbox cache key changes. The rebuild also corrects `width`, `height` and `animated` in `library.json` for files an older version read wrongly (RAW stored as 160x120), without an undo step.

Trash rules:

- `RemoveReferences` refuses while a link or board names the reference, so trashing is one reversible `Batch`; undo and redo restore the exact order.
- `integrity::check` counts trashed references as known, or their files come back as orphans.
- Restoring skips a link or board that no longer exists, and never fails because of it.
- Importing a picture that is in the Trash restores it and reports it in `restored`.
- `emptyTrash` saves `library.json` first and deletes files after, only when no live or trashed reference shares the hash. It clears undo history, which could otherwise bring back a reference with no file.
- A technique, branch or operation edited or deleted while a trashed picture uses it: restoring keeps the tag only if it is still valid, otherwise makes it partial or drops it.

## API contract (src/api.ts and Rust must match exactly)

```ts
type Reference = { ...; folder?: string; animated?: boolean };
type TrashItem = { reference: Reference; removedAt: string; boards: string[] /* names */ };
type LibraryView = { ...; trash?: TrashItem[] };
type Change = { ...; trash?: TrashItem[] | null };      // full list, only when it changed
type LightboxSource = { path; full; width; height;      // width/height: what is loaded
  originalWidth: number; originalHeight: number; note?: "rawPreview" | "reduced" | "converted" | null; alpha: boolean };
type ExportReport = { ...; folder: string };            // the dated subfolder, absolute
type Skip = ... | { kind: "raw" | "heic"; detail: string } | { kind: "rawPaired"; detail: string /* the JPEG's name */ };
type ImportReport = { ...; restored?: string[];         // were in the Trash, brought back
  similar?: [string, string][] };                       // [new id, existing id]: same pixels, different file
type SearchResult = { hits: Hit[]; techniques: number; references: string[] /* every match, best first */;
  corrected?: string | null };                          // the words actually searched
type DupGroup = { ids: string[]; certainty: "same" | "likely" | "maybe" };

trashReferences(ids: string[]): Promise<Change>;
restoreReferences(ids: string[]): Promise<Change>;
emptyTrash(ids: string[]): Promise<Change>;             // not undoable; clears undo history
addTagsTo(refIds: string[], tags: NewTag[]): Promise<Change>;   // one undo step; skips tags a picture already has
addRepeats(items: { refId: string; title: string; folder?: string }[]): Promise<Change>;
cropReference(refId: string, region: Region, title: string): Promise<Change>;  // Change.created
findDuplicates(): Promise<DupGroup[]>;
mergeReferences(keepId: string, dropIds: string[]): Promise<Change>;
search(q: string, boardId?: string | null): Promise<SearchResult>;
```

## Work packages

The contract commit holds `api.ts`, the test fakes, and the shared CSS and SVG value filter. Three streams branch from it, each in its own worktree. Rust is **one sequential stream** (R2, then R1): both packages touch `import.rs`, `commands.rs`, `lib.rs` and `Cargo.toml`, and this computer runs one cargo build at a time. U1 and U2 run in parallel with it. Tests first for every behaviour. Read the finding in `D:\Design Second Brain\persona-test-2026-12-23\findings\<persona>.json` (steps, evidence, cause) before fixing it.

U1 also owns the GIF badge on Library and board tiles (s4) and the wording of import warnings (e10, p8, p10). R1 picks crates by these gates: licence in `src-tauri/about.toml`'s accepted list, pure Rust, no cmake. Known on 2026-12-23: `moxcms` 0.8.1 and `quick-xml` 0.42.0 are already in the tree; `zune-jpeg` is 0.5.15 and needs 0.5.17. Installer budgets in `release-check.json` are "measured plus 10%" and are re-measured at the end.

**R1 pictures (Rust):** `import.rs` decoding, new `src-tauri/src/decode/` modules, lightbox source, thumbnails version. d2 p8 (CMYK, YCCK, grey ICC with moxcms; drop qcms), d4 t2 (N5 flatten), p13 (rotated non-JPEG goes through the PNG path), e10 (cut JPEG warning), p2 p10 (RAW preview, HEIC, RAW+JPEG pairs), e8 d5 (new formats), p4 (metadata), `animated`, natural import order s9, `folder` e6, same-pixels check at import p12, lightbox note p7 p14.

**R2 library (Rust):** `edit.rs`, `model.rs`, `commands.rs` (new commands), `integrity.rs`, `search.rs`, `export.rs`, `correlate.rs`, taxonomy upgrade and `taxonomy/taxonomy.json`. e4 p3 t3 (trash), s1 (repeats), s5 e5 p11 (bulk tags), e2 e3 (crash manifest), d3 s10 e7 d9 t8 p15 d13 e15 (search), s7 (export folder), t11 (crop), p12 (scan and merge), e9 d6 p15 (techniques and synonyms).

**U1 library and boards (UI):** `inbox/`, `grid/`, `boards/`, `importer.ts`, `intake.ts`, `firstrun.ts` progress, new `present/`, `duplicates` panel. s2, s5 e5 p11, s6, s8, d7, s11 t10, s7 copy, e11 e12 d5 p10 copy, e13, e4 p3 t3 screens, s1 "Add anyway", p12 review, e6 display, s9 "Sort by name", p6 (Inbox, Boards).

**U2 reference, search, tagging (UI):** `reference/`, `search.ts`, `lightbox/`, `compare/`, `tagging/`, `links/`, `views/`, `graph/`. d1 e1 t1, p1, s3, t5, e14, d3 d11, t6, t13, p5 p6 (Galaxy, Reference, Compare, lightbox), p7 p9 p14 d8, s4, s10 e7 "Show all", t4 t7, t9 d10, t12, t11 action, d12, t8 "Showing results for".

CSS: U1 and U2 each keep to their own selectors in `src/styles.css`.

## Done when

1. Every finding has a test or a real-app check that failed before and passes now.
2. vitest, tsc, cargo test, clippy, release-check pass.
3. A release build passes the persona scripts on real pictures, including crash recovery and a library made by 1.0.0-beta.1.
4. An independent review of the full diff is done and its findings are fixed (AGY is paused by the user).
