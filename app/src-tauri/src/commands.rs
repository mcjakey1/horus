//! Tauri commands: the IPC surface `src/api.ts` calls. Every command returns
//! `Result<T, String>` with a message the UI can show as-is. All JSON is camelCase.

use crate::correlate::{Edge, Index, Scored};
use crate::demo::{self, DemoExample};
use crate::edit::{self, Edit, EditError, Field, Touched, new_id};
use crate::export::{self, ExportReport};
use crate::history::{self, History};
use crate::hooks;
use crate::import::{self, ImportReport};
use crate::integrity::{self, IntegrityReport};
use crate::library::{Library, LibraryError, SUBFOLDER, thumb_path_in};
use crate::model::{Board, LibraryData, Link, Reference, Region, Tag, Trashed};
use crate::pending::{self, Pending};
use crate::place::{self, Place};
use crate::previews;
use crate::saver::{self, Debounce, SAVE_DEBOUNCE_MS};
use crate::search::{self, SearchResult};
use crate::settings::{self, Settings, SettingsPatch};
use crate::taxonomy::{
    Branch, BranchTechnique, CustomError, Domain, Operation, TaxSource, Taxonomy, free_id, name_key,
};
use serde::{Deserialize, Deserializer, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub mod library_edit;
#[cfg(test)]
mod pictures_tests;
pub mod similar;
#[cfg(test)]
mod story_tests;
pub mod taxonomy_edit;

/// The open library and everything that lives and dies with it.
struct Open {
    /// Which open this is, so a rebuild knows a library that was closed and opened again.
    number: u64,
    lib: Library,
    tax: Taxonomy,
    index: Index,
    history: History,
    debounce: Debounce,
    tax_source: TaxSource,
}

pub struct AppState {
    open: Mutex<Option<Open>>,
    /// Wakes the saver thread (`start_saver`) after an edit. Paired with `open`.
    saver: Condvar,
    /// The window may close without a flush: set by "Try again" once it saved, and by
    /// "Quit without saving".
    skip_close_flush: AtomicBool,
    /// A close came while an import ran: the import's end closes the window (I1).
    close_owed: AtomicBool,
    /// When a close began to wait (`window_close`).
    close_since: Mutex<Option<Instant>>,
    /// The UI's intake queue has work Rust has not seen yet: a close waits for it to drain (R2).
    intake_busy: AtomicBool,
    /// Text stands in a field and is saved nowhere: a close waits until the window has saved it
    /// or asked about it.
    typing: AtomicBool,
    /// Exports that are copying: a close waits, so that no folder is left half full.
    exporting: AtomicUsize,
    /// Where the window was last (`place`).
    pub place: Mutex<Option<Place>>,
    /// Plan 6 D15: Cancel on the import notice; the running import stops before its next file.
    import_cancel: AtomicBool,
    /// Imports queue here for their whole run: thumbnail temp names are fixed per hash.
    import_gate: Mutex<()>,
    /// How many wait for the gate: the rebuild lets them go first (a Mutex is not fair).
    gate_waiting: AtomicUsize,
    /// How many libraries were opened (`Open.number`).
    opens: AtomicU64,
    /// Serialises the settings read-merge-write.
    settings: Mutex<()>,
    config_dir: PathBuf,
    /// The app's cache folder: the lightbox's decoded previews (`lightbox/`) live here.
    cache_dir: PathBuf,
    seed_taxonomy: PathBuf,
    /// The bundled demo set: `manifest.json` and `images/`.
    demo_dir: PathBuf,
    /// Plan 5 Find similar (lock order: gate, `similar_start`, `similar_download`, settings,
    /// state, `similar`).
    similar: Mutex<similar::SimilarState>,
    /// Single-flight for the indexer start hook (B4).
    similar_start: Mutex<()>,
    /// One writer per model folder: a re-enable or a remove waits out a cancelled download.
    similar_download: Mutex<()>,
    /// Plan 6 Task 4: "Verify image files…" runs one at a time; Cancel sets `verify_cancel`.
    verify_running: AtomicBool,
    verify_cancel: AtomicBool,
}

impl AppState {
    pub fn new(
        config_dir: PathBuf,
        cache_dir: PathBuf,
        seed_taxonomy: PathBuf,
        demo_dir: PathBuf,
    ) -> AppState {
        AppState {
            open: Mutex::new(None),
            saver: Condvar::new(),
            skip_close_flush: AtomicBool::new(false),
            close_owed: AtomicBool::new(false),
            close_since: Mutex::new(None),
            intake_busy: AtomicBool::new(false),
            typing: AtomicBool::new(false),
            exporting: AtomicUsize::new(0),
            place: Mutex::new(None),
            import_cancel: AtomicBool::new(false),
            import_gate: Mutex::new(()),
            gate_waiting: AtomicUsize::new(0),
            opens: AtomicU64::new(0),
            settings: Mutex::new(()),
            config_dir,
            cache_dir,
            seed_taxonomy,
            demo_dir,
            similar: Mutex::new(similar::SimilarState::default()),
            similar_start: Mutex::new(()),
            similar_download: Mutex::new(()),
            verify_running: AtomicBool::new(false),
            verify_cancel: AtomicBool::new(false),
        }
    }

    /// What a close waits for, apart from the import gate.
    fn busy(&self) -> bool {
        self.intake_busy.load(Ordering::SeqCst)
            || self.typing.load(Ordering::SeqCst)
            || self.exporting.load(Ordering::SeqCst) > 0
    }
}

/// A reference plus its thumbnail paths, built here so the UI never joins paths itself.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceView {
    #[serde(flatten)]
    reference: Reference,
    thumb256: PathBuf,
    thumb1024: PathBuf,
}

impl ReferenceView {
    /// `Err` for a hash Horus did not write: that reference is hidden (see `visible`).
    pub fn new(root: &Path, r: Reference) -> Result<ReferenceView, LibraryError> {
        Ok(ReferenceView {
            thumb256: thumb_path_in(root, &r.hash, 256)?,
            thumb1024: thumb_path_in(root, &r.hash, 1024)?,
            reference: r,
        })
    }

    /// The image hash (R9): Find similar's embedding key.
    pub fn hash(&self) -> &str {
        &self.reference.hash
    }
}

/// A picture in the Trash, and the names of the boards it returns to.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    reference: ReferenceView,
    removed_at: String,
    boards: Vec<String>,
}

/// Newest first; a hidden reference (see `visible`) is never sent.
fn trash_view(lib: &Library) -> Vec<TrashItem> {
    let name = |id: &String| {
        let b = lib.data.boards.iter().find(|b| b.id == *id);
        b.map(|b| b.name.clone())
    };
    let items = lib.data.trash.iter().rev().filter_map(|t| {
        Some(TrashItem {
            reference: ReferenceView::new(&lib.root, t.reference.clone()).ok()?,
            removed_at: t.removed_at.clone(),
            boards: t.boards.iter().filter_map(|p| name(&p.board_id)).collect(),
        })
    });
    items.collect()
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LibraryView {
    root: PathBuf,
    references: Vec<ReferenceView>,
    links: Vec<Link>,
    boards: Vec<Board>,
    trash: Vec<TrashItem>,
    warning: Option<String>,
    /// Demo-seed problems (unknown names, skipped images); also joined into `warning`.
    seed_warnings: Vec<String>,
    /// The taxonomy is the bundled seed, shown because the library's files are damaged and can't
    /// be written.
    taxonomy_read_only: bool,
    /// Plan 6 Task 2: what the open found on disk; `None` when nothing.
    integrity: Option<IntegrityReport>,
}

/// What a mutating command changed, so the UI never re-reads the whole library.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub references: Vec<ReferenceView>,
    pub removed: Vec<String>,
    /// Every reference's id in library order, only when one came back before the end of it.
    pub order: Option<Vec<String>>,
    /// Only when the taxonomy changed.
    pub taxonomy: Option<Taxonomy>,
    /// The new item's id (technique, operation or domain).
    pub created: Option<String>,
    /// Tags an operation or domain move could not re-point, because their technique or branch
    /// was already missing (dangling ids, R16): they became partial tags in the same undo step.
    /// 0 for every other command.
    pub made_partial: usize,
    /// Plan 4: the full lists, only when a link or a board changed. Both stay small.
    pub links: Option<Vec<Link>>,
    pub boards: Option<Vec<Board>>,
    /// The full Trash, only when it changed (or a board it names did).
    pub trash: Option<Vec<TrashItem>>,
    /// What an undo took back or a redo did again, for the footer (`history::name`).
    pub step: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub report: ImportReport,
    pub change: Change,
}

/// A tag as the UI sends it; Rust gives it an id and `suggested: false`.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NewTag {
    pub operation_id: String,
    pub technique_id: Option<String>,
    pub branch_id: Option<String>,
    pub region: Option<Region>,
}

impl NewTag {
    fn into_tag(self, id: String) -> Tag {
        Tag {
            id,
            operation_id: self.operation_id,
            technique_id: self.technique_id,
            branch_id: self.branch_id,
            region: self.region,
            suggested: false,
        }
    }
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NewTechnique {
    pub name: String,
    pub description: String,
    pub operation_id: String,
    pub domain_id: String,
}

/// Tag this reference with the new technique, in the same undo step.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TagFor {
    pub ref_id: String,
    pub region: Option<Region>,
}

/// Absent keeps the field, `null` clears it. Values are trimmed, and `""` clears too (the
/// title can't be cleared: `EmptyTitle`). Plan 6 Task 3c adds title, creator, year and credit.
#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct FieldPatch {
    #[serde(default, deserialize_with = "double_option")]
    pub note: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub source_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub title: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub creator: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub year: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub credit: Option<Option<String>>,
}

/// A present key, `null` included, is `Some`; `default` makes an absent key `None`.
fn double_option<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(d).map(Some)
}

// Plan 3 Task 9: taxonomy edits. Patches: an absent key keeps the field.
#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TechniquePatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub synonyms: Option<Vec<String>>,
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DomainPatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OperationPatch {
    pub name: Option<String>,
    pub plain_label: Option<String>,
    pub description: Option<String>,
    /// Absent keeps it, `null` resets it (the seed ink by id, or neutral), a name sets it.
    #[serde(default, deserialize_with = "double_option")]
    pub color: Option<Option<String>>,
}

/// Where the tags of a removed technique or link go (Review Focus 4).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TagMove {
    Technique {
        technique_id: String,
        branch_id: String,
    },
    /// Keep them as partial tags: their operation and region stay.
    Partial,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OpMove {
    Operation { operation_id: String },
    Delete,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DomainMove {
    Domain { domain_id: String },
    Delete,
}

/// The most operations a taxonomy may hold (`constants.ts` MAX_OPS).
pub const MAX_OPS: usize = 9;
/// Inks for added operations, in order (`ops.ts` EXTRA_INKS; values in Task 10 / DESIGN.md).
pub const EXTRA_INKS: [&str; 5] = ["teal", "olive", "rose", "indigo", "umber"];
/// C8: the six seed domain icons verbatim, then two plain ones.
pub const DOMAIN_ICONS: [&str; 8] = [
    "a short strip of three swatches, dark to light",
    "three short bars tied together by one bracket",
    "a horizon line with two lines running to a vanishing point",
    "a simple head in profile",
    "an empty speech bubble",
    "a classical column",
    PLAIN_ICON,
    "a dot inside a ring",
];
/// The icon of a new operation or domain (C8).
const PLAIN_ICON: &str = "a plain square";

/// What the window does with a close request (B5).
#[derive(Debug, PartialEq)]
pub enum CloseDecision {
    Close,
    /// The flush failed with this reason: keep the window open and ask.
    Prevent(String),
    /// An import or an export is running, the UI's intake queue has work, or a field holds text
    /// that is not saved: keep the window open; whichever of them ends last closes it.
    Wait,
}

const NO_LIBRARY: &str = "No library is open.";
const TAX_BACKUP: &str = "taxonomy.json could not be read, so Horus opened its backup \
     (taxonomy.bak.json). Your most recent technique changes may be missing.";
const TAX_SEED: &str = "The library's technique list (taxonomy.json) was missing or damaged and \
     had no usable backup, so Horus put its starting list back. Techniques you made yourself are \
     not in it. If the file was damaged, it is kept as taxonomy.damaged.json.";
const TAX_READ_ONLY: &str = "The library's technique list (taxonomy.json) is missing or damaged, \
     and Horus can't write a new one in the library folder. You see the starting technique list, \
     and techniques can't be changed until the folder can be written to.";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The import gate, held by an import, a create or an open. Dropping it releases the gate,
/// then takes a close that came meanwhile (I1).
struct Gate<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    guard: Option<MutexGuard<'a, ()>>,
}

fn hold_gate<R: Runtime>(app: &AppHandle<R>) -> Gate<'_, R> {
    let st = app.state::<AppState>().inner();
    st.gate_waiting.fetch_add(1, Ordering::SeqCst);
    let guard = Some(lock(&st.import_gate));
    st.gate_waiting.fetch_sub(1, Ordering::SeqCst);
    Gate { app, guard }
}

impl<R: Runtime> Drop for Gate<'_, R> {
    fn drop(&mut self) {
        self.guard.take();
        take_owed_close(self.app);
    }
}

/// Takes a close owed meanwhile, unless the UI's intake queue still has work (R2), an export
/// runs, typed text is not saved or somebody holds the import gate: the end of that takes it
/// instead. `close()` re-raises CloseRequested, so the normal flush (and the B5 dialog if it
/// fails) applies. Callers clear their own busy state first and hold no lock.
fn take_owed_close<R: Runtime>(app: &AppHandle<R>) {
    let st = app.state::<AppState>();
    let gate = st.import_gate.try_lock();
    let held = matches!(gate, Err(TryLockError::WouldBlock));
    drop(gate);
    if !st.busy()
        && !held
        && st.close_owed.swap(false, Ordering::SeqCst)
        && let Some(w) = app.get_webview_window("main")
    {
        let _ = w.close();
    }
}

pub(crate) fn library_error(e: LibraryError) -> String {
    match e {
        LibraryError::AlreadyALibrary => {
            "That folder already contains a Horus library. Open it instead, or choose another folder.".into()
        }
        LibraryError::NotALibrary => "That folder is not a Horus library.".into(),
        LibraryError::SubfolderNotEmpty => concat!(
            "That folder has other files in it, so Horus would put the library in its ",
            "\"Horus Library\" subfolder, but that subfolder already holds other files. ",
            "Choose an empty folder."
        )
        .into(),
        LibraryError::NewerVersion => "This library was saved by a newer version of Horus.".into(),
        LibraryError::Corrupt { .. } => {
            "The library file (library.json) is damaged and its backup could not be read either. Your pictures are still in the library's \"images\" folder. To go on, create a new library in another folder and add that \"images\" folder to it. Names, tags and boards are lost, unless library.json can be repaired.".into()
        }
        // Plan 6 D13: a plain hint for the artist; the OS text goes to stderr only.
        LibraryError::Io(e) => {
            eprintln!("Library I/O error: {e}");
            "Could not read or write the library. Check that the library folder isn't read-only, that the disk has space and that no other program is using the library's files.".into()
        }
        LibraryError::Gone(root) => format!(
            "Your library folder is not at {} any more. If you renamed or moved it, or took its drive out, put it back. Or close Horus and open the library from its new place.",
            root.display()
        ),
        LibraryError::InvalidFile(_) => "That image file name is not valid.".into(),
    }
}

/// Absolute without `canonicalize`, so paths stay free of the Windows `\?\` prefix.
fn absolute(path: &str) -> Result<PathBuf, String> {
    std::path::absolute(path).map_err(|e| format!("That folder path is not usable: {e}"))
}

fn update_settings(st: &AppState, patch: SettingsPatch) -> Result<(), String> {
    let _guard = lock(&st.settings);
    let mut s = settings::load(&st.config_dir);
    s.merge(patch);
    settings::save(&st.config_dir, &s).map_err(|e| format!("Could not save settings: {e}"))
}

/// Rule: a reference whose hash fails the path guard (a hand-edited library.json) is hidden
/// from the window: no `ReferenceView`, no `related` score, no search hit or technique count.
/// It stays in `lib.data` so saves keep it. Every index build and search reads this view.
fn visible(lib: &Library) -> Cow<'_, LibraryData> {
    let shown = |r: &Reference| thumb_path_in(&lib.root, &r.hash, 256).is_ok();
    if lib.data.references.iter().all(shown) {
        return Cow::Borrowed(&lib.data); // the usual case: nothing hidden, nothing copied
    }
    let mut data = lib.data.clone();
    data.references.retain(shown);
    Cow::Owned(data)
}

/// Saves what is pending. Callers hold the state lock: every save of the open library runs
/// under it, because the tmp names are fixed.
fn flush_open(o: &mut Open) -> Result<(), String> {
    let writable = o.tax_source != TaxSource::SeedReadOnly;
    saver::flush(&mut o.lib, &o.tax, writable, &mut o.debounce)
}

/// The saver thread's `flush_open`: the write itself runs with the state lock free.
fn begin_save(o: &mut Open) -> Result<Option<saver::Write>, String> {
    let writable = o.tax_source != TaxSource::SeedReadOnly;
    saver::begin(&o.lib, &o.tax, writable, &mut o.debounce)
}

/// `number`: the open the write belongs to.
fn finish_save(st: &AppState, number: u64, write: saver::Write) -> Result<(), String> {
    let saved = write.run();
    let mut open = lock(&st.open);
    let Some(o) = open.as_mut().filter(|o| o.number == number) else {
        return Ok(()); // the switch waited for the write, and saved what it could not
    };
    match saved {
        Ok(library) => o.lib.recovered_from_backup &= !library,
        Err(e) if saver::failed(&mut o.debounce) => return Err(e),
        Err(_) => {} // a close or an import has saved them meanwhile
    }
    Ok(())
}

/// Before another library replaces the open one. On `Err` the open one stays.
fn flush_for_switch(open: &mut Option<Open>) -> Result<(), String> {
    match open.as_mut() {
        // The flush's own copy already says what failed and what to check (3b review).
        Some(o) => flush_open(o),
        None => Ok(()),
    }
}

/// Adds what a newer Horus ships to an older library's techniques, once (A18), and saves it.
/// Not an undo step. If it can't be saved the library stays as it was, for the next open.
fn upgrade_taxonomy(tax: &mut Taxonomy, root: &Path, seed: &Path) {
    let mut new = tax.clone();
    let done = Taxonomy::load(seed).and_then(|seed| {
        if new.upgrade(&seed) {
            new.save(&root.join("taxonomy.json"))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    });
    match done {
        Ok(()) => *tax = new,
        Err(e) => eprintln!("Couldn't add the new techniques: {e}"),
    }
}

/// Shared tail of create and open, under the state lock: load the taxonomy (falling back to
/// its backup, then to the seed), index, allow the library's image folders in the
/// asset scope, flush the library it replaces, and make it the open one with a fresh history.
fn install<R: Runtime>(
    app: &AppHandle<R>,
    open: &mut Option<Open>,
    lib: Library,
    seed_warnings: Vec<String>,
    report: IntegrityReport,
) -> Result<LibraryView, String> {
    let st = app.state::<AppState>();
    let mut warnings = seed_warnings.clone();
    // Kept by the next save (`keep_damaged`).
    let kept = |name: &str| {
        if lib.root.join(format!("{name}.json")).is_file() {
            format!(" Horus keeps the damaged file as {name}.damaged.json.")
        } else {
            String::new()
        }
    };
    if lib.recovered_from_backup {
        warnings.push(format!(
            "library.json could not be read, so Horus opened its backup (library.bak.json). \
             Your most recent changes may be missing.{}",
            kept("library")
        ));
    }
    // A damaged taxonomy never blocks opening.
    let (mut tax, tax_source) = Taxonomy::load_with_fallback(&lib.root, &st.seed_taxonomy)?;
    match tax_source {
        TaxSource::File => {}
        TaxSource::Backup => warnings.push(format!("{TAX_BACKUP}{}", kept("taxonomy"))),
        TaxSource::Seed => warnings.push(TAX_SEED.into()),
        TaxSource::SeedReadOnly => warnings.push(TAX_READ_ONLY.into()),
    }
    if let Err(errs) = tax.validate() {
        warnings.push(format!("The taxonomy has problems: {}.", errs.join("; ")));
    } else if tax_source == TaxSource::File {
        upgrade_taxonomy(&mut tax, &lib.root, &st.seed_taxonomy);
    }
    // Only the thumbnails: the window never needs library.json, taxonomy.json or anything
    // else in or beside the root, and an original only when `for_window` lets it through.
    // ponytail: a previously opened library stays in the scope until restart; forbid it on
    // switch if that ever matters.
    app.asset_protocol_scope()
        .allow_directory(lib.root.join("thumbs"), true)
        .map_err(|e| format!("Could not give the window access to the library: {e}"))?;
    let references: Vec<ReferenceView> = lib
        .data
        .references
        .iter()
        .filter_map(|r| ReferenceView::new(&lib.root, r.clone()).ok())
        .collect();
    let hidden = lib.data.references.len() - references.len();
    if hidden > 0 {
        warnings.push(format!(
            "{hidden} references in library.json have an image name Horus did not write, so they are hidden."
        ));
    }
    let view = LibraryView {
        root: lib.root.clone(),
        references,
        links: lib.data.links.clone(),
        boards: lib.data.boards.clone(),
        trash: trash_view(&lib),
        warning: (!warnings.is_empty()).then(|| warnings.join(" ")),
        seed_warnings,
        taxonomy_read_only: tax_source == TaxSource::SeedReadOnly,
        integrity: report.found_anything().then_some(report),
    };
    // Again here: an edit can land after the caller's first flush (edits skip the gate).
    flush_for_switch(open)?;
    *open = Some(Open {
        number: st.opens.fetch_add(1, Ordering::SeqCst),
        index: Index::build(&visible(&lib)),
        lib,
        tax,
        history: History::new(),
        debounce: Debounce::new(Duration::from_millis(SAVE_DEBOUNCE_MS)),
        tax_source,
    });
    Ok(view)
}

/// After the state lock is released (lock order: gate, settings, state): writes the new root
/// to lastLibrary on every open and create.
fn remember(st: &AppState, view: &mut LibraryView) {
    let last = SettingsPatch {
        last_library: Some(view.root.to_string_lossy().into_owned()),
        ..SettingsPatch::default()
    };
    if let Err(e) = update_settings(st, last) {
        view.warning = Some(match view.warning.take() {
            Some(w) => format!("{w} {e}"),
            None => e,
        });
    }
}

// Create and open hold the import gate from the disk read to the state swap, so they wait
// for an in-flight import to save (else its references would be swapped away) and no import
// starts mid-open. Lock order everywhere: import gate, then settings, then state.
// `async` keeps that wait off the main thread.
// The demo seed runs on the new, not yet installed library: no state lock is held while it
// copies files, and `install` swaps it in under the lock, as `run_import` commits.
// `path` is the picked folder; the library may land in its "Horus Library" subfolder, and
// `LibraryView.root` (also saved as lastLibrary) is where it went.
// IPC args: `{ path, seedDemo }` (Tauri camelCases `seed_demo`).
#[tauri::command(async)]
pub fn create_library<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    seed_demo: bool,
) -> Result<LibraryView, String> {
    let r = create_inner(&app, &path, seed_demo);
    // B4: with no lock held, Ok or Err, for whichever library is open now.
    trace_step("start_hook");
    similar::start_hook(&app);
    if r.is_ok() {
        spawn_rebuild(&app);
    }
    r
}

fn create_inner<R: Runtime>(
    app: &AppHandle<R>,
    path: &str,
    seed_demo: bool,
) -> Result<LibraryView, String> {
    let app = app.clone();
    let root = absolute(path)?;
    let st = app.state::<AppState>();
    let _gate = hold_gate(&app);
    // Before anything is created on disk, so a refused switch leaves no new library behind.
    trace_step("flush");
    flush_for_switch(&mut lock(&st.open))?;
    trace_step("create");
    let mut lib = Library::create(&root, &st.seed_taxonomy).map_err(library_error)?;
    let mut seed_warnings = vec![];
    if seed_demo {
        // From here the library exists, so a seed problem is a warning, except a failed
        // save: then the error is returned and `lib`, never installed, drops with its unsaved
        // demo references (the in-memory rollback). The empty library stays on disk.
        match Taxonomy::load(&lib.root.join("taxonomy.json")) {
            Ok(tax) => {
                let (refs, warnings) = demo::seed(&lib.root, &tax, &st.demo_dir);
                seed_warnings = warnings;
                lib.data.references.extend(refs);
                if let Err(e) = lib.save() {
                    return Err(format!(
                        "The library was created at {}, but the demo set could not be saved. \
                         Open the library to use it without the demo set. {}",
                        lib.root.display(),
                        library_error(e)
                    ));
                }
            }
            Err(e) => seed_warnings.push(format!("The demo set was not added: {e}")),
        }
    }
    // Plan 6 Task 2: under the import gate only; the new library has no other writer yet.
    let report = scan(&lib);
    // B4: under the state guard, right before the swap (state then `similar`); the join waits
    // for the state guard to drop (the import gate is still held; the worker never takes it).
    let (installed, old) = {
        let mut open = lock(&st.open);
        trace_step("detach");
        let old = similar::detach_indexer(&st);
        trace_step("install");
        (install(&app, &mut open, lib, seed_warnings, report), old)
    };
    trace_step("join");
    if let Some(i) = old {
        i.stop();
    }
    let mut view = installed?;
    trace_step("remember");
    remember(&st, &mut view);
    Ok(view)
}

/// `path` may also be the folder that holds a "Horus Library" subfolder (first run's "Open an
/// existing library" and the Library menu pick either).
#[tauri::command(async)]
pub fn open_library<R: Runtime>(app: AppHandle<R>, path: String) -> Result<LibraryView, String> {
    let mut old = None;
    let r = open_inner(&app, &path, &mut old);
    // B4: an install that failed after the stop point still joins the old indexer here.
    if let Some(i) = old {
        i.stop();
    }
    // B4: with no lock held, Ok or Err, for whichever library is open now.
    trace_step("start_hook");
    similar::start_hook(&app);
    if r.is_ok() {
        spawn_rebuild(&app);
    }
    r
}

fn open_inner<R: Runtime>(
    app: &AppHandle<R>,
    path: &str,
    old: &mut Option<similar::Indexer>,
) -> Result<LibraryView, String> {
    let root = absolute(path)?;
    let st = app.state::<AppState>();
    let _gate = hold_gate(app);
    let mut view = {
        // The state lock is held from the flush to the swap: reopening the same library must
        // read what the flush wrote, and no edit may land in between.
        let mut open = lock(&st.open);
        trace_step("flush");
        flush_for_switch(&mut open)?;
        trace_step("open");
        let lib = match Library::open(&root) {
            Err(LibraryError::NotALibrary) => Library::open(&root.join(SUBFOLDER)),
            other => other,
        }
        .map_err(library_error)?;
        library_edit::resume_emptying(&lib, &st.cache_dir);
        // Plan 6 Task 2: under the gate and the state guard, so no library writer is live.
        let report = scan(&lib);
        // B4: state then `similar` is the legal order; the join waits for the state guard.
        trace_step("detach");
        *old = similar::detach_indexer(&st);
        trace_step("install");
        install(app, &mut open, lib, vec![], report)?
    };
    // Joined with the state guard dropped, before remember(). The import gate is still held:
    // safe, the worker never takes it.
    trace_step("join");
    if let Some(i) = old.take() {
        i.stop();
    }
    trace_step("remember");
    remember(&st, &mut view);
    Ok(view)
}

#[cfg(test)]
thread_local! {
    /// The steps of a library switch on this thread, in order (`open_pipeline_order`).
    static STEPS: std::cell::RefCell<Vec<&'static str>> = const { std::cell::RefCell::new(vec![]) };
}

fn trace_step(_step: &'static str) {
    #[cfg(test)]
    STEPS.with(|v| v.borrow_mut().push(_step));
}

/// Plan 6 Task 2: the `.tmp` sweep, then the existence report. The caller holds the import
/// gate (and, for an open, the state lock), so no live writer owns a swept file.
fn scan(lib: &Library) -> IntegrityReport {
    trace_step("sweep");
    let swept = integrity::sweep_tmp(&lib.root);
    trace_step("check");
    pending::settle(&lib.root, &lib.data);
    let report = IntegrityReport {
        swept_tmp: swept,
        ..integrity::check_and_tidy(lib)
    };
    // What is offered now is found by its date, or because the backup was opened. The next save
    // ends both, so it goes on the list and stays on offer until it is in the library.
    pending::offer(&lib.root, &report.orphans);
    report
}

/// One picture file for the rebuild: every reference with this hash, the Trash's too, shows it.
struct Stale {
    hash: String,
    file: String,
}

/// After an `Ok` switch: makes missing thumbnails again, and all of them in a library whose
/// thumbnails an older version made (`previews`), on a thread of its own. Per image it takes
/// the import gate (so a reopen's sweep never meets its `.tmp`, and a close waits one image at
/// most) after whoever waits for it, checks under the state lock that the library is still
/// open, and decodes under the gate only. Nothing joins it; a stopped one goes on at the next
/// open.
fn spawn_rebuild<R: Runtime>(app: &AppHandle<R>) {
    let st = app.state::<AppState>();
    let (root, number, items, missing) = {
        let open = lock(&st.open);
        let Some(o) = open.as_ref() else {
            return;
        };
        let root = o.lib.root.clone();
        // An original that is gone may be found again, so its preview is not given up: the
        // library stays behind, and only what is not done yet is made at the next open.
        let mut missing = false;
        let old = !previews::current(&root);
        let done = if old {
            previews::done(&root)
        } else {
            HashSet::new()
        };
        let on_disk = integrity::Files::list(&root);
        let mut seen = HashSet::new();
        let trash = o.lib.data.trash.iter().map(|t| &t.reference);
        let all = o.lib.data.references.iter().chain(trash);
        let items: Vec<Stale> = all
            // A name Horus did not write, or no original: nothing to make it from.
            .filter(|r| {
                o.lib.image_path(r).is_ok_and(|_| {
                    let there = on_disk.has_image(&r.file);
                    missing |= !there;
                    there
                })
            })
            .filter(|r| (old && !done.contains(&r.hash)) || !on_disk.has_thumbs(&r.hash))
            .filter(|r| seen.insert(&r.hash))
            .map(|r| Stale {
                hash: r.hash.clone(),
                file: r.file.clone(),
            })
            .collect();
        if items.is_empty() && (!old || missing) {
            return;
        }
        (root, o.number, items, missing)
    };
    let app = app.clone();
    trace_step("rebuild");
    let spawned = std::thread::Builder::new()
        .name("horus-thumbs".into())
        .spawn(move || rebuild(&app, &root, number, items, missing));
    if let Err(e) = spawned {
        eprintln!("Couldn't start rebuilding the thumbnails: {e}");
    }
}

/// How many new thumbnails the window and Find similar hear about at once.
const REBUILD_BATCH: usize = 64;

/// Where Find similar has a file, it is written (whole: 3 KB a picture) once in this many
/// batches, and only then are their pictures noted as done.
// ponytail: a stop in between makes up to 512 thumbnails again; note less at once if that hurts.
const NOTE_BATCHES: usize = 8;

/// What the window has wrong about a picture: id, width, height, animated.
type Size = (String, u32, u32, bool);

/// `library://thumbs-rebuilt`.
#[derive(Serialize, Clone)]
struct Rebuilt {
    ids: Vec<String>,
    sizes: Vec<Size>,
}

/// `missing`: some originals were not there to make thumbnails from.
fn rebuild<R: Runtime>(
    app: &AppHandle<R>,
    root: &Path,
    number: u64,
    items: Vec<Stale>,
    missing: bool,
) {
    let st = app.state::<AppState>();
    let is_open = || lock(&st.open).as_ref().is_some_and(|o| o.number == number);
    let all = !previews::current(root);
    let mut complete = !missing;
    let batches = items.len().div_ceil(REBUILD_BATCH);
    let (mut unnoted, mut unread) = (vec![], similar::Unread::default()); // since the last note
    for (n, batch) in items.chunks(REBUILD_BATCH).enumerate() {
        let (mut ids, mut sizes, mut hashes, mut made) = (vec![], vec![], vec![], vec![]);
        for item in batch {
            while st.gate_waiting.load(Ordering::SeqCst) > 0 {
                std::thread::sleep(Duration::from_millis(1));
            }
            let _gate = hold_gate(app);
            if !is_open() {
                // Switched meanwhile: that library's open checks its own thumbnails, and these
                // ids and hashes are not its to hear about (AGY #2).
                return;
            }
            let thumb = || {
                let path = crate::library::thumb_path_in(root, &item.hash, 1024).ok()?;
                std::fs::read(path).ok()
            };
            let before = thumb();
            match integrity::rebuild_thumbs(root, &item.hash, &item.file) {
                Ok(d) => {
                    ids.extend(correct(&st, number, &item.hash, &d, &mut sizes));
                    // The first ones may be those a stop cut short: their files are new
                    // already, but Find similar never heard of them.
                    if (all && n < NOTE_BATCHES) || before != thumb() {
                        hashes.push(item.hash.clone());
                    }
                    made.push((&item.hash, previews::pixel_hash(&d)));
                }
                Err(integrity::RebuildError::Decode(e)) => {
                    made.push((&item.hash, previews::NO_PIXELS.into()));
                    eprintln!("Couldn't make the thumbnails of {} again: {e}", item.file);
                }
                Err(integrity::RebuildError::Io(e)) => {
                    complete = false;
                    eprintln!("Couldn't read {} or write its thumbnails: {e}", item.file);
                }
            }
            // A close waits for the gate and would find it taken for the next one each time.
            // The next open goes on from here.
            if st.close_owed.load(Ordering::SeqCst) && !st.busy() {
                return;
            }
        }
        // The new sizes are saved before the batch counts as done: a stop in between only
        // means it is made again.
        let saved = match lock(&st.open).as_mut().filter(|o| o.number == number) {
            Some(o) => flush_open(o),
            None => return,
        };
        match saved {
            Ok(()) => unnoted.append(&mut made),
            Err(e) => {
                complete = false;
                eprintln!("Couldn't save the new sizes: {e}");
            }
        }
        if !ids.is_empty() {
            let _ = app.emit("library://thumbs-rebuilt", Rebuilt { ids, sizes });
        }
        let note =
            n + 1 == batches || (n + 1).is_multiple_of(NOTE_BATCHES) || !similar::has_file(root);
        unread.hashes.extend_from_slice(&hashes);
        let mut clean = true;
        if !hashes.is_empty() || (note && !unread.hashes.is_empty()) {
            clean = similar::forget(app, root, &mut unread, note);
            similar::retry(app, &hashes);
            similar::start_hook(app);
        }
        if note && clean {
            for (hash, pixels) in unnoted.drain(..) {
                previews::record(root, hash, &pixels);
            }
        }
    }
    complete &= unnoted.is_empty();
    if all
        && complete
        && is_open()
        && let Err(e) = previews::set_current(root)
    {
        eprintln!("Couldn't write thumbs/version: {e}");
    }
}

/// What a new decode found out about the picture, on every reference that has it: in the
/// library, in the Trash and in the undo steps, which compare whole references. No undo step
/// of its own, and nothing else on them changes. Returns the library's ids.
fn correct(
    st: &AppState,
    number: u64,
    hash: &str,
    d: &crate::decode::Decoded,
    sizes: &mut Vec<Size>,
) -> Vec<String> {
    let mut open = lock(&st.open);
    let Some(o) = open.as_mut().filter(|o| o.number == number) else {
        return vec![];
    };
    let before = sizes.len();
    let mut fix = |r: &mut Reference| {
        let new = (d.width, d.height, d.animated);
        if r.hash == hash && (r.width, r.height, r.animated) != new {
            (r.width, r.height, r.animated) = new;
            sizes.push((r.id.clone(), d.width, d.height, d.animated));
        }
    };
    o.lib.data.references.iter_mut().for_each(&mut fix);
    let trash = o.lib.data.trash.iter_mut();
    trash.for_each(|t| fix(&mut t.reference));
    o.history.each_reference(&mut fix);
    if sizes.len() > before {
        o.debounce.touch(Instant::now(), true, false);
    }
    let data = &o.lib.data;
    let refs = data.references.iter();
    let trash = data.trash.iter().map(|t| &t.reference);
    let same = refs.chain(trash).filter(|r| r.hash == hash);
    same.map(|r| r.id.clone()).collect()
}

/// Plan 6 Task 4: the open library's folder, for File > "Open library folder".
pub fn open_root<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let st = app.state::<AppState>();
    lock(&st.open).as_ref().map(|o| o.lib.root.clone())
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    /// Reference ids whose original no longer matches its hash.
    pub changed: Vec<String>,
    /// Reference ids whose original is not there or can't be read.
    pub missing: Vec<String>,
    pub checked: usize,
    pub total: usize,
}

/// Plan 6 Task 4, Help > "Verify image files…": hashes every original on a snapshot, with no
/// lock held, emitting `verify://progress` `{ done, total }` at most every 100 ms. One run at a
/// time; `checked < total` means it was cancelled. Never changes the library.
#[tauri::command(async)]
pub fn verify_image_files<R: Runtime>(app: AppHandle<R>) -> Result<VerifyReport, String> {
    let st = app.state::<AppState>();
    if st.verify_running.swap(true, Ordering::SeqCst) {
        return Err("Horus is already verifying the image files.".into());
    }
    /// Clears `verify_running` on every exit, a panic included.
    struct Running<'a>(&'a AtomicBool);
    impl Drop for Running<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _running = Running(&st.verify_running);
    st.verify_cancel.store(false, Ordering::SeqCst);
    let snapshot = {
        let open = lock(&st.open);
        open.as_ref().map(|o| Library {
            root: o.lib.root.clone(),
            data: visible(&o.lib).into_owned(),
            recovered_from_backup: false,
        })
    };
    let Some(lib) = snapshot else {
        return Err(NO_LIBRARY.into());
    };
    let mut last: Option<Instant> = None;
    let found = integrity::verify_with(&lib, &st.verify_cancel, &mut |done, total| {
        if done == total || last.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) {
            last = Some(Instant::now());
            let _ = app.emit(
                "verify://progress",
                serde_json::json!({ "done": done, "total": total }),
            );
        }
    });
    Ok(VerifyReport {
        changed: found.changed,
        missing: found.missing,
        checked: found.checked,
        total: lib.data.references.len(),
    })
}

#[tauri::command]
pub fn cancel_verify<R: Runtime>(app: AppHandle<R>) {
    app.state::<AppState>()
        .verify_cancel
        .store(true, Ordering::SeqCst);
}

/// Plan 6 Task 2, "Add them": the open library's orphans (image files no reference points
/// to) as new Inbox references, in one undo step. Saved at once, like an import.
#[tauri::command(async)]
pub fn recover_orphans<R: Runtime>(app: AppHandle<R>) -> Result<Change, String> {
    let st = app.state::<AppState>();
    let gate = hold_gate(&app); // no import adds or writes these files meanwhile
    let snapshot = {
        let open = lock(&st.open);
        let lib = &open.as_ref().ok_or(NO_LIBRARY)?.lib;
        Library {
            root: lib.root.clone(),
            data: lib.data.clone(),
            recovered_from_backup: lib.recovered_from_backup,
        }
    };
    // The file checks and decodes run with the state lock released.
    let root = snapshot.root.clone();
    let names = pending::unfinished(&root).map_err(|e| {
        eprintln!("The list of unfinished imports: {e}");
        "The names of these pictures can't be read now. Try again in a moment."
    })?;
    let (mut refs, mut never) = (vec![], vec![]);
    for p in integrity::check(&snapshot).orphans {
        match integrity::recovered_reference(&root, &p, &names) {
            Ok(r) => refs.push(r),
            Err(e) => {
                eprintln!("Couldn't recover {}: {e:?}", p.display());
                if matches!(e, integrity::RebuildError::Decode(_)) {
                    never.push(p);
                }
            }
        }
    }
    pending::withdraw(&root, &never);
    let change = {
        let mut open = lock(&st.open);
        let Some(o) = open.as_mut().filter(|o| o.lib.root == root) else {
            return Err("Another library was opened meanwhile, so nothing was added to it.".into());
        };
        let refs = refs
            .into_iter()
            .filter(|r| {
                let trashed = o.lib.data.trash.iter().map(|t| &t.reference);
                let mut all = o.lib.data.references.iter().chain(trashed);
                !all.any(|x| x.id == r.id || x.hash == r.hash)
            })
            .collect();
        add_saved(&st, o, Edit::AddReferences { refs })?
    };
    drop(gate); // hooks run with no lock held, as in `commit`
    hooks::after_change(&app, &change);
    Ok(change)
}

/// An edit that adds images, as one undo step, saved at once; on a failed save memory is rolled
/// back to match disk (B3). Adding nothing saves nothing and records no step. Under the state
/// lock.
fn add_saved(st: &AppState, o: &mut Open, add: Edit) -> Result<Change, String> {
    let applied = edit::apply(&mut o.lib.data, &mut o.tax, add).map_err(|e| e.to_string())?;
    if !is_noop(&applied.inverse) {
        // Through `flush`, not a bare `lib.save()`: a pending custom technique is written
        // to taxonomy.json before library.json holds tags that use it. The save also
        // writes any pending tag edits.
        let pending = o.debounce.library_dirty();
        o.debounce.touch(Instant::now(), true, false);
        if let Err(e) = flush_open(o) {
            // Memory must match disk: take back what was not saved. The index is rebuilt
            // only after a good save, so it still describes the rolled-back references.
            edit::apply_inverse(&mut o.lib.data, &mut o.tax, applied.inverse)
                .expect("the inverse of an edit just applied applies");
            if !pending {
                o.debounce.clear_library(); // the rollback left nothing to save
            }
            // A close that waited for this would now flush nothing and close, losing it
            // unseen: drop it, so the artist sees why (R1).
            st.close_owed.store(false, Ordering::SeqCst);
            return Err(e);
        }
        pending::settle(&o.lib.root, &o.lib.data);
        o.history.record(applied.inverse);
    }
    reindex(o, &applied.touched);
    Ok(change(o, &applied.touched, None))
}

#[tauri::command]
pub fn get_taxonomy<R: Runtime>(app: AppHandle<R>) -> Result<Taxonomy, String> {
    let st = app.state::<AppState>();
    let open = lock(&st.open);
    Ok(open.as_ref().ok_or(NO_LIBRARY)?.tax.clone())
}

/// `async`: off the main thread, which draws the window.
#[tauri::command(async)]
pub fn related<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Vec<Scored>, String> {
    let st = app.state::<AppState>();
    let open = lock(&st.open);
    let o = open.as_ref().ok_or(NO_LIBRARY)?;
    Ok(o.index.related(&visible(&o.lib), &id))
}

/// Galaxy edges over the visible references (hidden ones never appear). `async` runs it off
/// the main thread, and the scoring runs on a clone, outside the state lock, so it blocks
/// neither the saver nor other commands. The index is rebuilt from the clone (O(tags)).
/// IPC args: `{ k }`.
#[tauri::command(async)]
pub fn graph_edges<R: Runtime>(app: AppHandle<R>, k: u32) -> Result<Vec<Edge>, String> {
    let st = app.state::<AppState>();
    let data = {
        let open = lock(&st.open);
        visible(&open.as_ref().ok_or(NO_LIBRARY)?.lib).into_owned()
    };
    Ok(Index::build(&data).graph_edges(&data, k as usize))
}

/// The delta for `touched`, read after the edit. An id both changed and removed counts as
/// removed, and a hidden reference (see `visible`) is never sent.
fn change(o: &Open, touched: &Touched, created: Option<String>) -> Change {
    let removed = touched.removed_ref_ids.clone();
    let wanted: HashSet<&String> = touched
        .ref_ids
        .iter()
        .filter(|id| !removed.contains(id))
        .collect();
    let references = o
        .lib
        .data
        .references
        .iter()
        .filter(|r| wanted.contains(&r.id))
        .filter_map(|r| ReferenceView::new(&o.lib.root, r.clone()).ok())
        .collect();
    // A board's new name shows in the Trash too.
    let named = || o.lib.data.trash.iter().any(|t| !t.boards.is_empty());
    let trash = touched.trash || (touched.boards && named());
    let order = || {
        let all = visible(&o.lib);
        all.references.iter().map(|r| r.id.clone()).collect()
    };
    Change {
        references,
        removed,
        order: touched.order.then(order),
        taxonomy: touched.taxonomy.then(|| o.tax.clone()),
        created,
        made_partial: 0,
        links: touched.links.then(|| o.lib.data.links.clone()),
        boards: touched.boards.then(|| o.lib.data.boards.clone()),
        trash: trash.then(|| trash_view(&o.lib)),
        step: None,
        can_undo: o.history.can_undo(),
        can_redo: o.history.can_redo(),
    }
}

/// Rebuilds the index when tags or references changed (a note too; cheap enough).
fn reindex(o: &mut Open, touched: &Touched) {
    if !touched.ref_ids.is_empty() || !touched.removed_ref_ids.is_empty() {
        o.index = Index::build(&visible(&o.lib));
    }
}

/// After an edit, undo or redo: reindex, mark what to save, and build the `Change`.
fn settle(o: &mut Open, touched: &Touched, created: Option<String>) -> Change {
    reindex(o, touched);
    // B2: links and boards live in library.json too; without them no save is due.
    let library = !touched.ref_ids.is_empty()
        || !touched.removed_ref_ids.is_empty()
        || touched.links
        || touched.boards
        || touched.trash;
    o.debounce.touch(Instant::now(), library, touched.taxonomy);
    change(o, touched, created)
}

/// An inverse that changes nothing: its edit is not an undo step (ruling 6).
fn is_noop(e: &Edit) -> bool {
    match e {
        Edit::RemoveTags { removed, .. } => removed.is_empty(),
        Edit::RemoveReferences { removed } => removed.is_empty(),
        Edit::ReplaceTag { before, after, .. } => before == after,
        Edit::SetField { before, after, .. } => before == after,
        Edit::UpdateTechnique { before, after } => before == after,
        Edit::UpdateDomain { before, after } => before == after,
        Edit::UpdateOperation { before, after } => before == after,
        Edit::ReplaceLink { before, after } => before == after,
        Edit::ReplaceBoard { before, after } => before == after,
        Edit::Batch(parts) => parts.iter().all(is_noop),
        _ => false,
    }
}

/// The one recipe for every mutating command except imports. `build` makes the edit (and the
/// `created` id) from the open library, under the lock.
fn commit<R: Runtime>(
    app: &AppHandle<R>,
    build: impl FnOnce(&Open) -> Result<(Edit, Option<String>), String>,
) -> Result<Change, String> {
    commit_counted(app, |o| build(o).map(|(e, created)| (e, created, 0)))
}

/// `commit`, where `build` also returns `Change.made_partial` (the operation and domain moves).
fn commit_counted<R: Runtime>(
    app: &AppHandle<R>,
    build: impl FnOnce(&Open) -> Result<(Edit, Option<String>, usize), String>,
) -> Result<Change, String> {
    let st = app.state::<AppState>();
    let change = {
        let mut open = lock(&st.open);
        let o = open.as_mut().ok_or(NO_LIBRARY)?;
        let (edit, created, made_partial) = build(o)?;
        // The single read-only check; it covers Plan 3's taxonomy edits too.
        if edit.touches_taxonomy() && o.tax_source == TaxSource::SeedReadOnly {
            return Err("TaxonomyReadOnly".into());
        }
        // R13: a taxonomy edit may not add `validate()` problems. Ones the library opened with
        // stay warnings, so they do not block it.
        let checked = edit.touches_taxonomy();
        let problems = |t: &Taxonomy| t.validate().err().unwrap_or_default();
        let before = if checked { problems(&o.tax) } else { vec![] };
        let applied = edit::apply(&mut o.lib.data, &mut o.tax, edit).map_err(|e| e.to_string())?;
        if checked {
            let new: Vec<String> = problems(&o.tax)
                .into_iter()
                .filter(|e| !before.contains(e))
                .collect();
            if !new.is_empty() {
                edit::apply_inverse(&mut o.lib.data, &mut o.tax, applied.inverse)
                    .expect("the inverse of an edit just applied applies");
                return Err(new.join("; "));
            }
        }
        if !is_noop(&applied.inverse) {
            o.history.record(applied.inverse);
        }
        Change {
            made_partial,
            ..settle(o, &applied.touched, created)
        }
    };
    st.saver.notify_one();
    hooks::after_change(app, &change);
    Ok(change)
}

/// Undo or redo. Nothing to step is not an error: the `Change` is empty.
fn step<R: Runtime>(app: &AppHandle<R>, redo: bool) -> Result<Change, String> {
    let st = app.state::<AppState>();
    let change = {
        let mut open = lock(&st.open);
        let o = open.as_mut().ok_or(NO_LIBRARY)?;
        // Named in the state the step left: before it is undone, or once it is done again.
        let name = |o: &Open| {
            let last = o.history.last()?;
            Some(history::name(last, &o.lib.data, &o.tax))
        };
        let undone = name(o).filter(|_| !redo);
        let (data, tax) = (&mut o.lib.data, &mut o.tax);
        let touched = if redo {
            o.history.redo(data, tax)
        } else {
            o.history.undo(data, tax)
        };
        match touched.map_err(|e| e.to_string())? {
            Some(t) => Change {
                step: undone.or_else(|| name(o)),
                ..settle(o, &t, None)
            },
            None => return Ok(change(o, &Touched::default(), None)),
        }
    };
    st.saver.notify_one();
    hooks::after_change(app, &change);
    Ok(change)
}

fn find_tag<'a>(o: &'a Open, ref_id: &str, tag_id: &str) -> Result<(usize, &'a Tag), String> {
    let r = o.lib.data.references.iter().find(|r| r.id == ref_id);
    let r = r.ok_or_else(|| EditError::UnknownReference(ref_id.into()).to_string())?;
    let t = r.tags.iter().enumerate().find(|(_, t)| t.id == tag_id);
    t.ok_or_else(|| EditError::UnknownTag(tag_id.into()).to_string())
}

/// Trimmed; empty is `None`.
fn clean(v: Option<&str>) -> Option<String> {
    v.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// One undo step for the whole list ("Tag like this").
#[tauri::command]
pub fn add_tags<R: Runtime>(
    app: AppHandle<R>,
    ref_id: String,
    tags: Vec<NewTag>,
) -> Result<Change, String> {
    commit(&app, |_| {
        let tags = tags.into_iter().map(|t| t.into_tag(new_id("t"))).collect();
        Ok((Edit::AddTags { ref_id, tags }, None))
    })
}

/// Replaces the tag, keeping its id. Editing confirms it, so `suggested` becomes false.
#[tauri::command]
pub fn update_tag<R: Runtime>(
    app: AppHandle<R>,
    ref_id: String,
    tag_id: String,
    tag: NewTag,
) -> Result<Change, String> {
    commit(&app, |o| {
        let before = find_tag(o, &ref_id, &tag_id)?.1.clone();
        let after = tag.into_tag(tag_id);
        Ok((
            Edit::ReplaceTag {
                ref_id,
                before,
                after,
            },
            None,
        ))
    })
}

#[tauri::command]
pub fn remove_tag<R: Runtime>(
    app: AppHandle<R>,
    ref_id: String,
    tag_id: String,
) -> Result<Change, String> {
    commit(&app, |o| {
        let (i, t) = find_tag(o, &ref_id, &tag_id)?;
        let removed = vec![(i, t.clone())];
        Ok((Edit::RemoveTags { ref_id, removed }, None))
    })
}

/// One undo step for every id and field.
#[tauri::command]
pub fn set_field<R: Runtime>(
    app: AppHandle<R>,
    ref_ids: Vec<String>,
    patch: FieldPatch,
) -> Result<Change, String> {
    commit(&app, |_| {
        let mut parts = vec![];
        for ref_id in &ref_ids {
            for (field, value) in [
                (Field::Note, &patch.note),
                (Field::SourceUrl, &patch.source_url),
                (Field::Title, &patch.title),
                (Field::Creator, &patch.creator),
                (Field::Year, &patch.year),
                (Field::Credit, &patch.credit),
            ] {
                if let Some(v) = value {
                    let after = clean(v.as_deref());
                    // Task 3c: the caps, in characters, on what the artist typed.
                    if let (Some((name, max)), Some(a)) = (field.cap(), &after)
                        && a.chars().count() > max
                    {
                        return Err(EditError::TooLong(name, max).to_string());
                    }
                    parts.push(Edit::SetField {
                        ref_id: ref_id.clone(),
                        field,
                        before: None, // `apply` reads the real one
                        after,
                    });
                }
            }
        }
        Ok((Edit::Batch(parts), None))
    })
}

/// With `tag`, the technique and the tag are one undo step. `Change.created` is the new id.
/// A name already in use (ignoring case and spacing) is `Err("NameTaken:<id>")`.
#[tauri::command]
pub fn add_technique<R: Runtime>(
    app: AppHandle<R>,
    t: NewTechnique,
    tag: Option<TagFor>,
) -> Result<Change, String> {
    commit(&app, |o| {
        let add = o
            .tax
            .custom_technique(&t.name, &t.description, &t.operation_id, &t.domain_id)
            .map_err(|e| match e {
                CustomError::NameTaken(id) => format!("NameTaken:{id}"),
                e => e.to_string(),
            })?;
        let Edit::AddTechnique { technique, links } = &add else {
            unreachable!("custom_technique builds an AddTechnique");
        };
        let (id, branch_id) = (technique.id.clone(), links[0].branch_id.clone());
        let edit = match tag {
            None => add,
            Some(TagFor { ref_id, region }) => {
                let tag = Tag {
                    id: new_id("t"),
                    operation_id: t.operation_id,
                    technique_id: Some(id.clone()),
                    branch_id: Some(branch_id),
                    region,
                    suggested: false,
                };
                let tags = vec![tag];
                Edit::Batch(vec![add, Edit::AddTags { ref_id, tags }])
            }
        };
        Ok((edit, Some(id)))
    })
}

// ---------- Plan 4 Task 3: links, boards, export, pair score, lightbox ----------
// Edits go through `commit`, so each is one undo step, and `edit::apply`'s errors reach the UI
// as Task 1's wire codes. Each command keeps a link's pair and a board's id, so the
// `InvalidTag` an identity-changing `Replace*` gives is unreachable from here.

fn find_link<'a>(o: &'a Open, id: &str) -> Result<(usize, &'a Link), String> {
    let mut links = o.lib.data.links.iter().enumerate();
    let found = links.find(|(_, l)| l.id == id);
    found.ok_or_else(|| EditError::UnknownLink(id.into()).to_string())
}

fn find_board<'a>(o: &'a Open, id: &str) -> Result<(usize, &'a Board), String> {
    let mut boards = o.lib.data.boards.iter().enumerate();
    let found = boards.find(|(_, b)| b.id == id);
    found.ok_or_else(|| EditError::UnknownBoard(id.into()).to_string())
}

/// `Change.created` is the link id; `Err("DuplicateLink:<id>")` when the pair is linked, in
/// either direction. IPC args: `{ fromRef, toRef, why }`.
#[tauri::command]
pub fn add_link<R: Runtime>(
    app: AppHandle<R>,
    from_ref: String,
    to_ref: String,
    why: String,
) -> Result<Change, String> {
    commit(&app, |_| {
        let id = new_id("link");
        let link = Link {
            id: id.clone(),
            from_ref,
            to_ref,
            why,
        };
        Ok((Edit::AddLink { link }, Some(id)))
    })
}

/// IPC args: `{ linkId, why }`.
#[tauri::command]
pub fn update_link<R: Runtime>(
    app: AppHandle<R>,
    link_id: String,
    why: String,
) -> Result<Change, String> {
    commit(&app, |o| {
        let (_, before) = find_link(o, &link_id)?;
        let after = Link {
            why,
            ..before.clone()
        };
        let before = before.clone();
        Ok((Edit::ReplaceLink { before, after }, None))
    })
}

/// IPC args: `{ linkId }`.
#[tauri::command]
pub fn remove_link<R: Runtime>(app: AppHandle<R>, link_id: String) -> Result<Change, String> {
    commit(&app, |o| {
        let (index, link) = find_link(o, &link_id)?;
        let link = link.clone();
        Ok((Edit::RemoveLink { index, link }, None))
    })
}

/// `Change.created` is the board id; `Err("BoardNameTaken:<id>")` for a name in use (any
/// case). IPC args: `{ name, referenceIds }`.
#[tauri::command]
pub fn create_board<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    reference_ids: Vec<String>,
) -> Result<Change, String> {
    commit(&app, |_| {
        let id = new_id("board");
        let board = Board {
            id: id.clone(),
            name,
            reference_ids,
        };
        Ok((Edit::AddBoard { board }, Some(id)))
    })
}

/// IPC args: `{ boardId, name }`.
#[tauri::command]
pub fn rename_board<R: Runtime>(
    app: AppHandle<R>,
    board_id: String,
    name: String,
) -> Result<Change, String> {
    commit(&app, |o| {
        let (_, before) = find_board(o, &board_id)?;
        let after = Board {
            name,
            ..before.clone()
        };
        let before = before.clone();
        Ok((Edit::ReplaceBoard { before, after }, None))
    })
}

/// Add, remove and reorder are all this one call: one undo step. IPC args:
/// `{ boardId, referenceIds }`.
#[tauri::command]
pub fn set_board_members<R: Runtime>(
    app: AppHandle<R>,
    board_id: String,
    reference_ids: Vec<String>,
) -> Result<Change, String> {
    commit(&app, |o| {
        let (_, before) = find_board(o, &board_id)?;
        // D19: a hand-edited board can name a reference that is gone; the UI sends its list back
        // whole, so drop those ids rather than refuse the reorder or remove.
        let known: HashSet<&str> = o
            .lib
            .data
            .references
            .iter()
            .map(|r| r.id.as_str())
            .collect();
        let reference_ids = reference_ids
            .into_iter()
            .filter(|id| known.contains(id.as_str()))
            .collect();
        let after = Board {
            reference_ids,
            ..before.clone()
        };
        let before = before.clone();
        Ok((Edit::ReplaceBoard { before, after }, None))
    })
}

/// IPC args: `{ boardId }`.
#[tauri::command]
pub fn delete_board<R: Runtime>(app: AppHandle<R>, board_id: String) -> Result<Change, String> {
    commit(&app, |o| {
        let (index, board) = find_board(o, &board_id)?;
        let board = board.clone();
        Ok((Edit::RemoveBoard { index, board }, None))
    })
}

/// Copies the board's images and a credits file into a new dated folder in `dest`. The board and its visible
/// members are cloned under the lock; the copying runs off it, off the main thread. A
/// refusal and the skipped reasons carry the OS's text (Task 5 words them).
/// IPC args: `{ boardId, dest }`.
#[tauri::command(async)]
pub fn export_board<R: Runtime>(
    app: AppHandle<R>,
    board_id: String,
    dest: String,
) -> Result<ExportReport, String> {
    let st = app.state::<AppState>();
    let _busy = Exporting::start(&app);
    let (root, board, refs) = {
        let open = lock(&st.open);
        let o = open.as_ref().ok_or(NO_LIBRARY)?;
        let (_, board) = find_board(o, &board_id)?;
        let members: HashSet<&String> = board.reference_ids.iter().collect();
        let data = visible(&o.lib);
        let refs = data.references.iter().filter(|r| members.contains(&r.id));
        (
            o.lib.root.clone(),
            board.clone(),
            refs.cloned().collect::<Vec<_>>(),
        )
    };
    let out = export::export_board(&root, &board, &refs, &absolute(&dest)?, &export::today());
    // A close that waited would take away the word that something is missing (as R1).
    if !out.as_ref().is_ok_and(|r| r.skipped.is_empty()) {
        drop_owed_close(&app);
    }
    out
}

/// A running export. Its end takes a close owed meanwhile.
struct Exporting<'a, R: Runtime>(&'a AppHandle<R>);

impl<'a, R: Runtime> Exporting<'a, R> {
    fn start(app: &'a AppHandle<R>) -> Self {
        let st = app.state::<AppState>();
        st.exporting.fetch_add(1, Ordering::SeqCst);
        Exporting(app)
    }
}

impl<R: Runtime> Drop for Exporting<'_, R> {
    fn drop(&mut self) {
        let st = self.0.state::<AppState>();
        st.exporting.fetch_sub(1, Ordering::SeqCst);
        take_owed_close(self.0);
    }
}

/// The score of any two visible references, with no `MIN_SCORE` cut (Compare). A hidden or
/// unknown id is refused. IPC args: `{ a, b }`.
#[tauri::command]
pub fn score_pair<R: Runtime>(app: AppHandle<R>, a: String, b: String) -> Result<Scored, String> {
    let st = app.state::<AppState>();
    let open = lock(&st.open);
    let o = open.as_ref().ok_or(NO_LIBRARY)?;
    let data = visible(&o.lib);
    let find = |id: &str| {
        let r = data.references.iter().find(|r| r.id == id);
        r.ok_or_else(|| EditError::UnknownReference(id.into()).to_string())
    };
    Ok(o.index.score(find(&a)?, find(&b)?))
}

/// The longest side of a preview the lightbox makes: of a picture the webview can't read, or
/// of one that is too large for it.
pub const LIGHTBOX_MAX_SIDE: u32 = 8192;

/// How large a picture the webview shows itself: any camera's, at about half a GB for the
/// largest. Making a preview of one takes many seconds.
fn webview_shows(width: u32, height: u32) -> bool {
    width.max(height) <= 16_384 && u64::from(width) * u64::from(height) <= 120_000_000
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LightboxSource {
    pub path: String,
    /// The original itself; `false` for a cached PNG preview.
    pub full: bool,
    /// Of the picture at `path`.
    pub width: u32,
    pub height: u32,
    /// Upright, like `Reference.width` and `height`.
    pub original_width: u32,
    pub original_height: u32,
    pub note: Option<Note>,
    /// Some of it is really transparent.
    pub alpha: bool,
}

/// Why the lightbox does not show the file itself.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Note {
    RawPreview,
    Reduced,
    Converted,
}

/// What the lightbox loads: the original when the webview shows it right (`Decoded.browser` and
/// `webview_shows`) or it moves, else an sRGB PNG decoded once into
/// `<cache_dir>/lightbox/`, outside the library. The reference is resolved under the lock; the
/// decode runs off it, off the main thread. IPC args: `{ refId }`.
#[tauri::command(async)]
pub fn lightbox_source<R: Runtime>(
    app: AppHandle<R>,
    ref_id: String,
) -> Result<LightboxSource, String> {
    let st = app.state::<AppState>();
    let (original, r) = {
        let open = lock(&st.open);
        let o = open.as_ref().ok_or(NO_LIBRARY)?;
        // Through `visible`: a hidden reference's hash never names a cache file.
        let data = visible(&o.lib);
        let r = data.references.iter().find(|r| r.id == ref_id);
        let r = r.ok_or_else(|| EditError::UnknownReference(ref_id.clone()).to_string())?;
        let original = o.lib.image_path(r).map_err(library_error)?;
        (original, r.clone())
    };
    let source = lightbox_from(&original, &r, &st.cache_dir.join("lightbox"))?;
    if source.full {
        for_window(&app, &original)?;
    }
    Ok(source)
}

/// Lets the window read one original. Never a type a webview would run or guess at: SVG and
/// PDF are only ever seen as the picture made from them.
fn for_window<R: Runtime>(app: &AppHandle<R>, original: &Path) -> Result<(), String> {
    let ext = original.extension().and_then(|e| e.to_str());
    if !matches!(ext, Some("jpg" | "png" | "webp" | "gif")) {
        return Err("This file is only shown as a converted picture.".into());
    }
    let scope = app.asset_protocol_scope();
    if scope.is_allowed(original) {
        return Ok(());
    }
    scope
        .allow_file(original)
        .map_err(|e| format!("Could not give the window access to the picture: {e}"))
}

fn lightbox_from(original: &Path, r: &Reference, cache: &Path) -> Result<LightboxSource, String> {
    let original_path = original.to_string_lossy().into_owned();
    // The version is in the name: what an older Horus decoded wrong is not shown again. The
    // hash comes first: deleting the picture removes everything that starts with it.
    let version = previews::VERSION;
    let png = cache.join(format!("{}.{version}.png", r.hash));
    let facts = cache.join(format!("{}.{version}.json", r.hash));
    // Only the facts are believed from the cache; the path is always worked out here.
    let known = std::fs::read(&facts).ok();
    let known = known.and_then(|b| serde_json::from_slice::<LightboxSource>(&b).ok());
    if let Some(s) = known
        && (s.full || png.is_file())
    {
        let path = if s.full {
            original_path
        } else {
            png.to_string_lossy().into_owned()
        };
        return Ok(LightboxSource { path, ..s });
    }
    // Most pictures are plain JPEGs: their header says enough.
    if original.extension().is_some_and(|e| e == "jpg")
        && let Ok(bytes) = std::fs::read(original)
        && let Some((width, height)) = crate::decode::browser_jpeg(&bytes)
        && webview_shows(width, height)
    {
        return Ok(LightboxSource {
            path: original_path,
            full: true,
            width,
            height,
            original_width: width,
            original_height: height,
            note: None,
            alpha: false,
        });
    }

    let d = import::decode_srgb(original).map_err(|s| format!("{s:?}"))?;
    let (w, h) = import::fit(d.width, d.height, LIGHTBOX_MAX_SIDE);
    let whole = (w, h) == (d.width, d.height);
    let full = d.animated || (d.browser && webview_shows(d.width, d.height));
    let io = |e: std::io::Error| e.to_string();
    std::fs::create_dir_all(cache).map_err(io)?;
    // Through a temp file and a rename: a crash never leaves a half-written preview.
    let write = |to: &Path, fill: &dyn Fn(&mut dyn Sink) -> Result<(), String>| {
        let tmp = tempfile::Builder::new()
            .suffix(".tmp")
            .tempfile_in(cache)
            .map_err(io)?;
        let mut w = std::io::BufWriter::new(tmp.as_file());
        fill(&mut w)?;
        std::io::Write::flush(&mut w).map_err(io)?;
        drop(w);
        tmp.persist(to).map(drop).map_err(|e| e.error.to_string())
    };
    // An older version's preview of this picture is of no more use.
    let _ = std::fs::remove_file(cache.join(format!("{}.png", r.hash)));
    if !full {
        let rgba = if whole {
            d.rgba
        } else {
            // Less than half the time of Lanczos, for a picture that is only made a little smaller.
            image::imageops::resize(&d.rgba, w, h, image::imageops::FilterType::Triangle)
        };
        write(&png, &|mut to| {
            rgba.write_to(&mut to, image::ImageFormat::Png)
                .map_err(|e| e.to_string())
        })?;
    }
    let shown = if full {
        &original_path
    } else {
        &png.to_string_lossy().into_owned()
    };
    let source = LightboxSource {
        path: shown.clone(),
        full,
        width: if full { d.width } else { w },
        height: if full { d.height } else { h },
        original_width: d.width,
        original_height: d.height,
        note: match (full, d.raw, whole) {
            (true, ..) => None,
            (_, true, _) => Some(Note::RawPreview),
            (_, _, false) => Some(Note::Reduced),
            _ => Some(Note::Converted),
        },
        alpha: d.alpha,
    };
    let bytes = serde_json::to_vec(&source).map_err(|e| e.to_string())?;
    write(&facts, &|to| to.write_all(&bytes).map_err(io))?;
    Ok(source)
}

/// What `image` needs to write a PNG.
trait Sink: std::io::Write + std::io::Seek {}
impl<T: std::io::Write + std::io::Seek> Sink for T {}

/// Lets the webview read the lightbox previews. From `setup`, and from the tests' mock app.
pub fn allow_lightbox_cache<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let dir = app.state::<AppState>().cache_dir.join("lightbox");
    app.asset_protocol_scope().allow_directory(dir, true)
}

#[tauri::command]
pub fn undo<R: Runtime>(app: AppHandle<R>) -> Result<Change, String> {
    step(&app, false)
}

#[tauri::command]
pub fn redo<R: Runtime>(app: AppHandle<R>) -> Result<Change, String> {
    step(&app, true)
}

/// Absolute, for a picture that plays: the original itself, so only a type `for_window` allows.
#[tauri::command]
pub fn image_path<R: Runtime>(app: AppHandle<R>, ref_id: String) -> Result<String, String> {
    let st = app.state::<AppState>();
    let open = lock(&st.open);
    let o = open.as_ref().ok_or(NO_LIBRARY)?;
    let r = o.lib.data.references.iter().find(|r| r.id == ref_id);
    let r = r.ok_or_else(|| EditError::UnknownReference(ref_id).to_string())?;
    let path = o.lib.image_path(r).map_err(library_error)?;
    for_window(&app, &path)?;
    Ok(path.to_string_lossy().into_owned())
}

/// SPEC §6.2: the demo-set images that use each technique, resolved against this library.
#[tauri::command]
pub fn demo_examples<R: Runtime>(app: AppHandle<R>) -> Result<Vec<DemoExample>, String> {
    let st = app.state::<AppState>();
    let open = lock(&st.open);
    let o = open.as_ref().ok_or(NO_LIBRARY)?;
    Ok(demo::examples(&o.tax, &st.demo_dir))
}

/// The import notice's "Importing N of M" (Plan 6 D15), on `import://progress`.
#[derive(Serialize, Clone, Copy)]
pub struct ImportProgress {
    pub done: usize,
    pub total: usize,
}
const IMPORT_PROGRESS: &str = "import://progress";

/// Plan 6 D15: Cancel. The running import stops before its next file and keeps what it added.
#[tauri::command]
pub fn cancel_import<R: Runtime>(app: AppHandle<R>) {
    app.state::<AppState>()
        .import_cancel
        .store(true, Ordering::SeqCst);
}

/// Runs off the main thread. The state lock is held only to read the known hashes and,
/// afterwards, to append, save and reindex; never while files are copied.
#[tauri::command]
pub async fn import_paths<R: Runtime>(
    app: AppHandle<R>,
    paths: Vec<String>,
    note: Option<String>,
    source_url: Option<String>,
) -> Result<ImportResult, String> {
    let paths = paths.into_iter().map(PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || run_import(&app, paths, note, source_url))
        .await
        .map_err(|e| format!("The import stopped unexpectedly: {e}"))?
}

/// Hash to id. The library's own last, so it wins over a copy in the Trash.
fn known_hashes(lib: &Library) -> HashMap<String, String> {
    let trashed = lib.data.trash.iter().map(|t| &t.reference);
    trashed
        .chain(&lib.data.references)
        .map(|r| (r.hash.clone(), r.id.clone()))
        .collect()
}

/// Saves at once and rolls back on failure (B3); an import that added something is one undo
/// step, and one that added nothing is none. A picture that is only in the Trash comes back from
/// there, in the same step.
fn run_import<R: Runtime>(
    app: &AppHandle<R>,
    paths: Vec<PathBuf>,
    note: Option<String>,
    source_url: Option<String>,
) -> Result<ImportResult, String> {
    let st = app.state::<AppState>();
    // Taken before the hash snapshot, so a queued import sees the previous one's results.
    // Every exit releases it and takes a close owed meanwhile (I1).
    let gate = hold_gate(app);
    let (root, number, known, stored) = {
        let open = lock(&st.open);
        let o = open.as_ref().ok_or(NO_LIBRARY)?;
        let trashed = o.lib.data.trash.iter().map(|t| &t.reference);
        let files = trashed.chain(&o.lib.data.references);
        let files = files.map(|r| (r.hash.clone(), r.file.clone())).collect();
        (o.lib.root.clone(), o.number, known_hashes(&o.lib), files)
    };
    if !root.is_dir() {
        return Err(library_error(LibraryError::Gone(root)));
    }
    // A Cancel from before this import (or for an earlier one) never stops it.
    st.import_cancel.store(false, Ordering::SeqCst);
    let mut last: Option<Instant> = None;
    let mut intake = import::Intake {
        note: clean(note.as_deref()),
        source_url: clean(source_url.as_deref()),
        pending: Some(Pending::open(&root)),
        stored,
        ..Default::default()
    };
    let mut out =
        import::import_paths_with(&root, &known, &paths, &mut intake, &mut |done, total| {
            // At most ten a second, plus the first and the last.
            if done == 0
                || done == total
                || last.is_none_or(|t| t.elapsed() >= Duration::from_millis(100))
            {
                last = Some(Instant::now());
                let _ = app.emit(IMPORT_PROGRESS, ImportProgress { done, total });
            }
            !st.import_cancel.load(Ordering::SeqCst)
        });
    // What was shown of a file that has been put right can come from the damaged one.
    for (hash, d) in std::mem::take(&mut intake.mended) {
        for file in library_edit::lightbox_files(&st.cache_dir.join("lightbox"), &hash) {
            let _ = std::fs::remove_file(file);
        }
        let mut sizes = vec![];
        let ids = correct(&st, number, &hash, &d, &mut sizes);
        st.saver.notify_one(); // a corrected size is saved with nothing else to save
        let _ = app.emit("library://thumbs-rebuilt", Rebuilt { ids, sizes });
    }
    let change = loop {
        let mut open = lock(&st.open);
        let Some(o) = open.as_mut().filter(|o| o.lib.root == root) else {
            return Err(
                "Another library was opened during the import, so nothing was added to it.".into(),
            );
        };
        // An undo or a redo does not wait for the import, so what the library has may differ
        // from what the import was told. First, copies of pictures that are gone since:
        // imported after all, with the lock free.
        let now = known_hashes(&o.lib);
        let ids: HashSet<&String> = now.values().chain(&out.report.added).collect();
        let lost = |id: &String| !ids.contains(id);
        if out.report.duplicates.iter().any(|(_, id)| lost(id)) {
            let duplicates = std::mem::take(&mut out.report.duplicates);
            let (gone, kept): (Vec<_>, Vec<_>) = duplicates.into_iter().partition(|d| lost(&d.1));
            out.report.duplicates = kept;
            drop(open);
            let mut known = now;
            let added = out.references.iter();
            known.extend(added.map(|r| (r.hash.clone(), r.id.clone())));
            let files = gone.into_iter().map(|d| d.0).collect();
            let go = &mut |_, _| true;
            let more = import::import_files(&root, &known, files, &paths, &mut intake, go);
            out.references.extend(more.references);
            out.report.added.extend(more.report.added);
            out.report.duplicates.extend(more.report.duplicates);
            out.report.skipped.extend(more.report.skipped);
            out.report.warnings.extend(more.report.warnings);
            out.report.similar.extend(more.report.similar);
            continue;
        }
        // Then, new pictures the library has got back meanwhile.
        out.references.retain(|r| {
            let Some(id) = now.get(&r.hash) else {
                return true;
            };
            out.report.added.retain(|a| *a != r.id);
            out.report.similar.retain(|s| s.0 != r.id);
            let path = out.sources.get(&r.id).cloned().unwrap_or_default();
            out.report.duplicates.push((path, id.clone()));
            false
        });
        // The Trash is out of sight: a copy of something there is no news.
        let live: HashSet<&String> = o.lib.data.references.iter().map(|r| &r.id).collect();
        let added: HashSet<String> = out.report.added.iter().cloned().collect();
        let seen = |id: &String| live.contains(id) || added.contains(id);
        out.report.similar.retain(|s| seen(&s.1));
        let trash: HashSet<&String> = o.lib.data.trash.iter().map(|t| &t.reference.id).collect();
        let mut back: Vec<String> = vec![];
        out.report.duplicates.retain(|(_, id)| {
            let restore = trash.contains(id) && !back.contains(id);
            if restore {
                back.push(id.clone());
            }
            !restore
        });
        let mut add = Edit::AddReferences {
            refs: out.references,
        };
        if !back.is_empty() {
            let restore = edit::restore(&o.lib.data, library_edit::own_taxonomy(o), &back)
                .map_err(|e| e.to_string())?;
            add = Edit::Batch(vec![restore, add]);
        }
        out.report.restored = back;
        // Nothing added (duplicates or skips only): nothing to save and no undo step.
        break add_saved(&st, o, add)?;
    };
    drop(gate); // hooks run with no lock held, as in `commit`
    hooks::after_change(app, &change);
    Ok(ImportResult {
        report: out.report,
        change,
    })
}

/// A pasted image: the raw body is the image, and the `x-meta` header holds
/// `encodeURIComponent(JSON.stringify({ name, note?, sourceUrl? }))` (headers are ASCII only).
#[tauri::command]
pub async fn import_bytes<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportResult, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The pasted image did not arrive as image data.".into());
    };
    let meta = request.headers().get("x-meta").map(|v| v.to_str());
    let meta = meta.and_then(Result::ok).unwrap_or_default().to_owned();
    let bytes = bytes.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || paste(&app, &std::env::temp_dir(), &bytes, &meta))
        .await
        .map_err(|e| {
            drop_owed_close(&app2);
            format!("The import stopped unexpectedly: {e}")
        })?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasteMeta {
    name: String,
    note: Option<String>,
    source_url: Option<String>,
}

/// Stages the bytes in a fresh temp dir under `staging`, outside the library (B1: the import
/// refuses anything inside it), under the pasted name so the title is its stem, imports them,
/// and drops the dir.
fn paste<R: Runtime>(
    app: &AppHandle<R>,
    staging: &Path,
    bytes: &[u8],
    meta: &str,
) -> Result<ImportResult, String> {
    let out = (|| {
        let unreadable = |e: String| format!("The pasted image's details could not be read: {e}");
        let meta = percent_decode(meta).map_err(unreadable)?;
        let meta: PasteMeta = serde_json::from_str(&meta).map_err(|e| unreadable(e.to_string()))?;
        let staged = |e: std::io::Error| format!("The pasted image could not be staged: {e}");
        let dir = tempfile::tempdir_in(staging).map_err(staged)?;
        let path = dir.path().join(paste_name(&meta.name));
        std::fs::write(&path, bytes).map_err(staged)?;
        run_import(app, vec![path], meta.note, meta.source_url)
    })();
    let lost = match &out {
        Err(_) => true,
        Ok(r) => r
            .report
            .skipped
            .iter()
            .any(|(_, s)| matches!(s, import::Skip::WriteFailed(_))),
    };
    if lost {
        drop_owed_close(app);
    }
    out
}

/// A paste's bytes exist nowhere else: when it fails, a close owed meanwhile is dropped, so the
/// window stays open on the failure (R1, round 2). The intake is busy during a paste, so no gate
/// has taken the close yet.
fn drop_owed_close<R: Runtime>(app: &AppHandle<R>) {
    let st = app.state::<AppState>();
    st.close_owed.store(false, Ordering::SeqCst);
    *lock(&st.close_since) = None;
}

/// The last path component, with `< > : " / \ | ? *` and control characters as `_`. Nothing
/// left (or only dots, as in `..`) is `pasted.png`.
fn paste_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let safe: String = last
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    if safe.chars().all(|c| c == '.' || c.is_whitespace()) {
        "pasted.png".into()
    } else {
        safe
    }
}

/// `%XX` escapes to bytes, then UTF-8. A malformed escape or invalid UTF-8 is an `Err`.
fn percent_decode(s: &str) -> Result<String, String> {
    let hex = |b: Option<u8>| b.and_then(|b| char::from(b).to_digit(16));
    let mut out = Vec::with_capacity(s.len());
    let mut bytes = s.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        match (hex(bytes.next()), hex(bytes.next())) {
            (Some(hi), Some(lo)) => out.push((hi * 16 + lo) as u8),
            _ => return Err("a % is not followed by two hex digits".into()),
        }
    }
    String::from_utf8(out).map_err(|_| "it is not UTF-8 text".into())
}

/// With `board_id`, only that board's pictures are searched and counted. IPC args:
/// `{ q, boardId }`. `async`: off the main thread, which draws the window.
#[tauri::command(async)]
pub fn search<R: Runtime>(
    app: AppHandle<R>,
    q: String,
    board_id: Option<String>,
) -> Result<SearchResult, String> {
    let st = app.state::<AppState>();
    let open = lock(&st.open);
    let o = open.as_ref().ok_or(NO_LIBRARY)?;
    let board = board_id.map(|id| find_board(o, &id)).transpose()?;
    let board = board.map(|(_, b)| b);
    Ok(search::search(&o.tax, &visible(&o.lib), &q, board))
}

#[tauri::command]
pub fn get_settings<R: Runtime>(app: AppHandle<R>) -> Result<Settings, String> {
    Ok(load_settings(&app.state::<AppState>()))
}

/// `s` is a patch: absent or null fields keep their stored value.
#[tauri::command]
pub fn set_settings<R: Runtime>(app: AppHandle<R>, s: SettingsPatch) -> Result<(), String> {
    let theme = s.theme;
    update_settings(&app.state::<AppState>(), s)?;
    if let (Some(theme), Some(w)) = (theme, app.get_webview_window("main")) {
        place::dress(&w, theme);
    }
    Ok(())
}

/// Total physical memory in whole GB, for the first-run Find similar step. `None` if unknown.
#[tauri::command]
pub fn system_ram_gb() -> Option<u64> {
    let mut sys = sysinfo::System::new().ok()?;
    sys.refresh_memory();
    let bytes = sys.total_memory();
    (bytes > 0).then(|| (bytes + (1 << 29)) >> 30)
}

/// The background saver: flushes the open library once its debounce is due. It waits on the
/// `saver` Condvar, with the deadline as the timeout, and with none when idle, so it never spins.
/// Emits `save-status`, but not for another try that fails too: that says nothing new, and a
/// notice that was closed stays closed.
pub fn start_saver<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let st = app.state::<AppState>();
        let mut told = false; // that it can't save
        let mut open = lock(&st.open);
        loop {
            let now = Instant::now();
            open = match open.as_ref().and_then(|o| o.debounce.deadline()) {
                // An import, say, saved what this one could not: what the window says is over.
                None if told => {
                    drop(open);
                    let _ = app.emit("save-status", serde_json::json!({ "ok": true }));
                    told = false;
                    lock(&st.open)
                }
                None => st.saver.wait(open).unwrap_or_else(PoisonError::into_inner),
                // A newer edit moves the deadline, so it is re-read after every wake.
                Some(due) if due > now => {
                    let woke = st.saver.wait_timeout(open, due - now);
                    woke.unwrap_or_else(PoisonError::into_inner).0
                }
                Some(_) => {
                    // The first try may have been another's (a rebuild), which tells nobody.
                    told &= open.as_ref().is_some_and(|o| o.debounce.retrying());
                    let begun = open.as_mut().map(|o| (o.number, begin_save(o)));
                    drop(open); // never write library.json or emit under the state lock
                    let saved = match begun {
                        Some((number, Ok(Some(write)))) => finish_save(&st, number, write),
                        Some((_, Err(e))) => Err(e),
                        _ => Ok(()),
                    };
                    let failed = saved.is_err();
                    let status = match saved {
                        Ok(()) => serde_json::json!({ "ok": true }),
                        Err(message) => serde_json::json!({ "ok": false, "message": message }),
                    };
                    if !failed || !told {
                        let _ = app.emit("save-status", status);
                    }
                    told = failed;
                    lock(&st.open)
                }
            };
        }
    });
}

/// B5, as a pure decision: flush unless the artist chose to quit without saving. While an
/// import runs it waits instead (I1): the close is owed, and the import's end takes it. Never
/// blocks, so the UI thread is not held for the import's length.
pub fn close_decision(st: &AppState) -> CloseDecision {
    if st.skip_close_flush.load(Ordering::SeqCst) {
        return CloseDecision::Close;
    }
    // Owed before the try: an import that ends in between still sees it (no lost wake-up).
    st.close_owed.store(true, Ordering::SeqCst);
    if st.busy() {
        return CloseDecision::Wait; // a paste queued in the UI has not reached Rust yet (R2)
    }
    let _gate = match st.import_gate.try_lock() {
        Err(TryLockError::WouldBlock) => return CloseDecision::Wait,
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
        Ok(g) => g,
    };
    st.close_owed.store(false, Ordering::SeqCst);
    flush_to_close(st)
}

fn flush_to_close(st: &AppState) -> CloseDecision {
    match lock(&st.open).as_mut().map(flush_open) {
        Some(Err(reason)) => CloseDecision::Prevent(reason),
        _ => CloseDecision::Close,
    }
}

/// How long a close waits before another one goes ahead.
const PATIENCE: Duration = Duration::from_secs(5);

/// The window's close button. A copy to a drive that is gone, or a window that hangs, would keep
/// Horus open for good: after `PATIENCE` another close waits for nothing. But never past the
/// window's question about typed text (`set_typing`).
pub fn window_close(st: &AppState) -> CloseDecision {
    let mut since = lock(&st.close_since);
    if !st.close_owed.load(Ordering::SeqCst) {
        *since = None; // no close waits: an import that could not save gave it up (`add_saved`)
    }
    if since.is_some_and(|at| at.elapsed() >= PATIENCE) {
        *since = None;
        return exit_decision(st);
    }
    let decision = close_decision(st);
    let waits = decision == CloseDecision::Wait;
    *since = waits.then(|| since.unwrap_or_else(Instant::now));
    decision
}

/// The UI's intake queue went busy (`true`) or drained (`false`). A close owed while it was
/// busy is taken once it drains (R2).
#[tauri::command]
pub fn intake_busy<R: Runtime>(app: AppHandle<R>, busy: bool) {
    app.state::<AppState>()
        .intake_busy
        .store(busy, Ordering::SeqCst);
    take_owed_close(&app);
}

/// A field got or lost text that is saved nowhere. Losing the last of it takes an owed close.
/// With text there the window says so again at every close: it asks about it, and only from its
/// answer on is the time that the close waits counted. IPC args: `{ on }`.
#[tauri::command]
pub fn set_typing<R: Runtime>(app: AppHandle<R>, on: bool) {
    let st = app.state::<AppState>();
    st.typing.store(on, Ordering::SeqCst);
    let waits = !on && st.close_owed.load(Ordering::SeqCst);
    let mut since = lock(&st.close_since);
    *since = waits.then(|| since.unwrap_or_else(Instant::now));
    drop(since);
    take_owed_close(&app);
}

/// "Keep writing", to the question whether typed text may be lost: the window stays.
#[tauri::command]
pub fn stay_open<R: Runtime>(app: AppHandle<R>) {
    drop_owed_close(&app);
}

/// The app ends without its window (macOS, or a sign-out), or without waiting any longer: what
/// can be saved is saved, at once. The next open offers an import that this cuts short.
pub fn exit_decision(st: &AppState) -> CloseDecision {
    keep_place(st);
    if st.skip_close_flush.load(Ordering::SeqCst) {
        return CloseDecision::Close;
    }
    flush_to_close(st)
}

/// Remembers where the window is for the next start. Not worth a word when it fails.
pub fn keep_place(st: &AppState) {
    let window = *lock(&st.place);
    if window.is_some() && window != load_settings(st).window {
        let patch = SettingsPatch {
            window,
            ..SettingsPatch::default()
        };
        if let Err(e) = update_settings(st, patch) {
            eprintln!("Couldn't remember the window's place: {e}");
        }
    }
}

/// Where the window was when Horus closed.
pub fn last_place(st: &AppState) -> Option<Place> {
    load_settings(st).window
}

pub fn theme(st: &AppState) -> settings::Theme {
    load_settings(st).theme
}

fn load_settings(st: &AppState) -> Settings {
    let _guard = lock(&st.settings);
    settings::load(&st.config_dir)
}

/// The menu bar would stand above a picture that fills the screen, so Present takes it away and
/// puts it back. IPC args: `{ on }`.
#[tauri::command]
pub fn show_menu<R: Runtime>(window: tauri::WebviewWindow<R>, on: bool) -> Result<(), String> {
    let done = match on {
        true => window.show_menu(),
        false => window.hide_menu(),
    };
    done.map_err(|e| e.to_string())
}

/// The save-failure dialog's "Try again". On a good flush Rust closes the window itself, so
/// the UI needs no window-destroy permission. It waits for no copy: one that hangs may be why the
/// dialog is there (`window_close`), and nothing in it would say so.
#[tauri::command]
pub fn retry_save<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let st = app.state::<AppState>();
    if let CloseDecision::Prevent(reason) = exit_decision(&st) {
        return Err(reason);
    }
    st.skip_close_flush.store(true, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        w.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The save-failure dialog's "Quit without saving".
#[tauri::command]
pub fn exit_without_saving<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.state::<AppState>()
        .skip_close_flush
        .store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::taxonomy_edit::{add_operation, delete_domain, update_technique};
    use super::*;
    use crate::search::Hit;
    use crate::settings::{FindSimilar, Theme};
    use std::fs;
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;
    use tauri::Listener;
    use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

    #[test]
    fn a_library_write_failure_gives_a_hint_not_the_os_text() {
        // Plan 6 D13: "Access is denied. (os error 5)" goes to stderr only.
        let s = library_error(LibraryError::Io(std::io::Error::from_raw_os_error(5)));
        assert!(s.starts_with("Could not read or write the library"), "{s}");
        assert!(s.contains("read-only"), "{s}");
        assert!(!s.contains("os error"), "{s}");
    }

    pub(super) struct Env {
        _dir: tempfile::TempDir,
        pub(super) app: tauri::App<MockRuntime>,
        pub(super) lib: String,
    }

    impl Env {
        pub(super) fn handle(&self) -> AppHandle<MockRuntime> {
            self.app.handle().clone()
        }
        pub(super) fn import(&self, name: &str) -> Result<ImportReport, String> {
            import_with(self.handle(), name).map(|r| r.report)
        }
        pub(super) fn settings(&self) -> Settings {
            get_settings(self.handle()).unwrap()
        }
    }

    pub(super) fn import_with(
        h: AppHandle<MockRuntime>,
        name: &str,
    ) -> Result<ImportResult, String> {
        let p = fixture(name).to_string_lossy().into_owned();
        tauri::async_runtime::block_on(import_paths(h, vec![p], None, None))
    }

    pub(super) fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    /// A mock app whose config dir is a tempdir, so tests never touch the real settings.
    fn env() -> Env {
        let dir = tempfile::tempdir().unwrap();
        let res = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![
                create_library,
                import_bytes,
                graph_edges,
                taxonomy_edit::delete_technique
            ])
            .manage(AppState::new(
                dir.path().join("config"),
                dir.path().join("cache"),
                res.join("taxonomy.json"),
                res.join("demo"),
            ))
            .build(mock_context(noop_assets()))
            .unwrap();
        start_saver(app.handle());
        allow_lightbox_cache(app.handle()).unwrap();
        let lib = dir.path().join("lib").to_string_lossy().into_owned();
        Env {
            _dir: dir,
            app,
            lib,
        }
    }

    pub(super) fn created() -> Env {
        let e = env();
        create_library(e.handle(), e.lib.clone(), false).unwrap();
        e
    }

    #[test]
    fn seed_demo_imports_manifest_tags() {
        let e = env();
        let started = std::time::Instant::now();
        let view = create_library(e.handle(), e.lib.clone(), true).unwrap();
        eprintln!("seeded in {:?}", started.elapsed());
        let manifest: serde_json::Value = serde_json::from_slice(
            &fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/demo/manifest.json"))
                .unwrap(),
        )
        .unwrap();
        let records = manifest.as_array().unwrap();
        assert_eq!(view.seed_warnings, Vec::<String>::new());
        assert_eq!(view.warning, None);
        assert_eq!(view.references.len(), records.len());
        let tax = get_taxonomy(e.handle()).unwrap();
        let mut ids = std::collections::HashSet::new();
        for (rec, r) in records.iter().zip(&view.references) {
            let r = &r.reference;
            assert_eq!(r.title, rec["title"].as_str().unwrap());
            assert_eq!(r.creator.as_deref(), rec["creator"].as_str());
            assert_eq!(r.source_url.as_deref(), rec["sourceUrl"].as_str());
            let sugg = rec["suggestedTechniques"].as_array().unwrap();
            assert_eq!(r.tags.len(), sugg.len(), "{}", r.title);
            for (s, t) in sugg.iter().zip(&r.tags) {
                assert!(t.suggested);
                assert!(ids.insert(t.id.clone()), "duplicate tag id {}", t.id);
                let tech = tax
                    .techniques
                    .iter()
                    .find(|x| Some(&x.id) == t.technique_id.as_ref());
                assert_eq!(tech.unwrap().name, s["technique"].as_str().unwrap());
                let branch = t.branch_id.as_deref().unwrap();
                assert!(tax.branches.iter().any(|b| b.id == branch), "{branch}");
                assert_eq!(t.region.is_some(), s.get("region").is_some());
            }
        }
        // Saved, not just returned.
        let again = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(again.references.len(), records.len());
        assert_eq!(
            again.references[0].reference.tags,
            view.references[0].reference.tags
        );
    }

    #[test]
    fn create_with_seed_demo_arg_name_is_camel() {
        let e = env();
        let webview = tauri::WebviewWindowBuilder::new(&e.app, "main", Default::default())
            .build()
            .unwrap();
        let call = |args: serde_json::Value| {
            tauri::test::get_ipc_response(
                &webview,
                tauri::webview::InvokeRequest {
                    cmd: "create_library".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: webview.url().unwrap(), // the app's own origin on every platform (Linux CI)
                    body: args.into(),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.to_string(),
                },
            )
        };
        let snake = call(serde_json::json!({"path": e.lib, "seed_demo": false}));
        let err = snake.unwrap_err().to_string();
        assert!(err.contains("seedDemo"), "{err}");
        let ok = call(serde_json::json!({"path": e.lib, "seedDemo": false}));
        let view: serde_json::Value = ok.unwrap().deserialize().unwrap();
        assert_eq!(view["seedWarnings"], serde_json::json!([]));
    }

    #[test]
    fn system_ram_is_reported() {
        let gb = system_ram_gb().expect("RAM detected");
        assert!((1..=4096).contains(&gb), "{gb}");
    }

    #[test]
    fn create_then_related_roundtrip() {
        let e = created();
        let first = e.import("small.jpg").unwrap();
        assert_eq!(first.added.len(), 1);
        let second = e.import("small.jpg").unwrap();
        assert!(second.added.is_empty());
        assert_eq!(second.duplicates.len(), 1);
        assert_eq!(related(e.handle(), first.added[0].clone()), Ok(vec![]));
        assert!(get_taxonomy(e.handle()).unwrap().operations.len() > 1);
        assert!(search(e.handle(), "small".into(), None).is_ok());
    }

    #[test]
    fn settings_default_find_similar_unset() {
        let s = env().settings();
        assert_eq!(s.find_similar, FindSimilar::Unset);
        assert_eq!(s.theme, Theme::System);
        assert_eq!(s.last_library, None);
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "lastLibrary": null, "theme": "system", "findSimilar": "unset",
                "findSimilarPaused": false, "introSeen": false, "window": null
            })
        );
    }

    #[test]
    fn set_settings_patch_keeps_last_library() {
        let e = created();
        let lib = e.settings().last_library.expect("create sets lastLibrary");
        assert!(Path::new(&lib).is_absolute());

        let patch = serde_json::from_value(serde_json::json!({"theme": "dark"})).unwrap();
        set_settings(e.handle(), patch).unwrap();
        let s = e.settings();
        assert_eq!(
            (s.theme, s.last_library.as_deref()),
            (Theme::Dark, Some(&*lib))
        );

        // api.ts sends a whole Settings; `lastLibrary: null` means "leave it".
        let full = serde_json::json!({"lastLibrary": null, "theme": "light", "findSimilar": "on"});
        set_settings(e.handle(), serde_json::from_value(full).unwrap()).unwrap();
        let s = e.settings();
        assert_eq!(s.last_library.as_deref(), Some(&*lib));
        assert_eq!((s.theme, s.find_similar), (Theme::Light, FindSimilar::On));
    }

    #[test]
    fn open_recovered_library_returns_warning() {
        let e = created();
        e.import("small.jpg").unwrap(); // second save: library.bak.json now exists
        let ok = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(ok.warning, None);

        fs::write(Path::new(&e.lib).join("library.json"), "{").unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.warning.unwrap().contains("backup"));
    }

    #[test]
    fn open_reports_taxonomy_problems_without_failing() {
        let e = created();
        let path = Path::new(&e.lib).join("taxonomy.json");
        let mut tax: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let first = tax["operations"][0].clone();
        tax["operations"].as_array_mut().unwrap().push(first);
        fs::write(&path, serde_json::to_vec(&tax).unwrap()).unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.warning.unwrap().contains("duplicate operation id"));
    }

    #[test]
    fn errors_are_readable() {
        let e = created();
        assert_eq!(
            create_library(e.handle(), e.lib.clone(), false).unwrap_err(),
            "That folder already contains a Horus library. Open it instead, or choose another folder."
        );
        let empty = Path::new(&e.lib)
            .join("images")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            open_library(e.handle(), empty).unwrap_err(),
            "That folder is not a Horus library."
        );
        let fresh = env();
        assert_eq!(
            fresh.import("small.jpg").unwrap_err(),
            "No library is open."
        );
    }

    /// A picked folder that already holds the user's own files: `<tmp>/Pictures/mine.jpg` and
    /// `<tmp>/Pictures/Photos/small.jpg`.
    fn pictures(e: &Env) -> PathBuf {
        let pics = Path::new(&e.lib).with_file_name("Pictures");
        fs::create_dir_all(pics.join("Photos")).unwrap();
        fs::copy(fixture("small.jpg"), pics.join("mine.jpg")).unwrap();
        fs::copy(fixture("rotated.jpg"), pics.join("Photos/small.jpg")).unwrap();
        pics
    }

    #[test]
    fn create_refuses_existing_library_with_open_hint() {
        let e = created();
        let hint = "That folder already contains a Horus library. Open it instead, or choose another folder.";
        assert_eq!(
            create_library(e.handle(), e.lib.clone(), false).unwrap_err(),
            hint
        );
        // The same answer when the library sits in the "Horus Library" subfolder.
        let pics = pictures(&e).to_string_lossy().into_owned();
        let new = create_library(e.handle(), pics.clone(), false).unwrap();
        assert_eq!(
            create_library(e.handle(), pics.clone(), false).unwrap_err(),
            hint
        );
        // One that can't be opened: the way on, not "open it" (S8-2).
        for name in ["library.json", "library.bak.json"] {
            fs::write(new.root.join(name), "{").unwrap();
        }
        let why = create_library(e.handle(), pics, false).unwrap_err();
        assert!(why.contains("library in another folder"), "{why}");
    }

    #[test]
    fn scope_allows_only_thumbs_and_shown_originals() {
        let e = env();
        let pics = pictures(&e);
        let view = create_library(e.handle(), pics.to_string_lossy().into_owned(), false).unwrap();
        e.import("small.jpg").unwrap();
        let view = open_library(e.handle(), view.root.to_string_lossy().into_owned()).unwrap();
        let r = &view.references[0];
        let scope = e.app.asset_protocol_scope();
        assert!(scope.is_allowed(&r.thumb256) && scope.is_allowed(&r.thumb1024));
        let original = view.root.join("images").join(&r.reference.file);
        assert!(!scope.is_allowed(&original));
        lightbox_source(e.handle(), r.reference.id.clone()).unwrap();
        assert!(scope.is_allowed(&original));
        for denied in [
            view.root.join("library.json"),
            view.root.join("library.bak.json"),
            view.root.join("taxonomy.json"),
            pics.join("mine.jpg"),
            pics.join("Photos/small.jpg"),
        ] {
            assert!(denied.is_file(), "{}", denied.display());
            assert!(!scope.is_allowed(&denied), "{}", denied.display());
        }
    }

    #[test]
    fn import_from_parent_of_subfolder_library_works() {
        let e = env();
        let pics = pictures(&e);
        let view = create_library(e.handle(), pics.to_string_lossy().into_owned(), false).unwrap();
        assert_eq!(view.root, pics.join("Horus Library"));
        let sibling = pics.join("Photos").to_string_lossy().into_owned();
        let r = tauri::async_runtime::block_on(import_paths(e.handle(), vec![sibling], None, None))
            .unwrap()
            .report;
        assert_eq!(r.added.len(), 1, "{:?}", r.skipped);
        // The picked folder itself: its own image is added, the library inside is not walked.
        let parent = pics.to_string_lossy().into_owned();
        let r = tauri::async_runtime::block_on(import_paths(e.handle(), vec![parent], None, None))
            .unwrap()
            .report;
        assert_eq!((r.added.len(), r.duplicates.len()), (1, 1));
        assert!(r.skipped.is_empty(), "{:?}", r.skipped);
        let settings_root = e.settings().last_library.unwrap();
        assert_eq!(Path::new(&settings_root), view.root);
    }

    #[test]
    fn open_refuses_newer_version() {
        let e = created();
        e.import("small.jpg").unwrap(); // a good library.bak.json now exists
        let path = Path::new(&e.lib).join("library.json");
        let mut data: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        data["version"] = 3.into();
        data["references"] = "a shape this version cannot read".into();
        fs::write(&path, serde_json::to_vec(&data).unwrap()).unwrap();
        assert_eq!(
            open_library(e.handle(), e.lib.clone()).unwrap_err(),
            "This library was saved by a newer version of Horus."
        );
    }

    #[test]
    fn import_save_failure_rolls_back_memory() {
        let e = created();
        // A folder squatting on the fixed temp name makes `save` fail.
        let blocker = Path::new(&e.lib).join("library.json.tmp");
        fs::create_dir(&blocker).unwrap();
        let err = e.import("small.jpg").unwrap_err();
        assert!(
            err.starts_with("Could not read or write the library"),
            "{err}"
        );
        {
            let st = e.app.state::<AppState>();
            let open = lock(&st.open);
            assert!(open.as_ref().unwrap().lib.data.references.is_empty());
        }
        let found = search(e.handle(), "small".into(), None).unwrap();
        assert!(found.references.is_empty(), "{found:?}");
        // Once the disk is writable again the same file imports cleanly, once.
        fs::remove_dir(&blocker).unwrap();
        assert_eq!(e.import("small.jpg").unwrap().added.len(), 1);
        assert_eq!(
            open_library(e.handle(), e.lib.clone())
                .unwrap()
                .references
                .len(),
            1
        );
    }

    /// `import_bytes` over the wire, as `api.ts` sends it: a raw body plus the `x-meta` header.
    fn paste_ipc(
        webview: &tauri::WebviewWindow<MockRuntime>,
        bytes: Vec<u8>,
        meta: &str,
    ) -> Result<ImportReport, String> {
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert("x-meta", meta.parse().unwrap());
        let res = tauri::test::get_ipc_response(
            webview,
            tauri::webview::InvokeRequest {
                cmd: "import_bytes".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: webview.url().unwrap(), // the app's own origin on every platform (Linux CI)
                body: tauri::ipc::InvokeBody::Raw(bytes),
                headers,
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        );
        let v: serde_json::Value = res.map_err(|e| e.to_string())?.deserialize().unwrap();
        assert!(v["change"]["canUndo"].is_boolean(), "{v}"); // camelCase on the wire
        Ok(ImportReport {
            added: serde_json::from_value(v["report"]["added"].clone()).unwrap(),
            duplicates: serde_json::from_value(v["report"]["duplicates"].clone()).unwrap(),
            ..ImportReport::default()
        })
    }

    #[test]
    fn import_twice_is_serialised_and_deduped() {
        let e = created();
        let webview = tauri::WebviewWindowBuilder::new(&e.app, "paste", Default::default())
            .build()
            .unwrap();
        let bytes = fs::read(fixture("small.jpg")).unwrap();
        let (a, b) = std::thread::scope(|s| {
            let h = e.handle();
            let a = s.spawn(move || import_with(h, "small.jpg"));
            let b = s.spawn(|| paste_ipc(&webview, bytes, "%7B%22name%22%3A%22pasted.jpg%22%7D"));
            (
                a.join().unwrap().unwrap().report,
                b.join().unwrap().unwrap(),
            )
        });
        assert_eq!(a.added.len() + b.added.len(), 1);
        assert_eq!(a.duplicates.len() + b.duplicates.len(), 1);
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.references.len(), 1);
    }

    #[test]
    fn graph_edges_command_roundtrip() {
        let e = created();
        let webview = tauri::WebviewWindowBuilder::new(&e.app, "main", Default::default())
            .build()
            .unwrap();
        let res = tauri::test::get_ipc_response(
            &webview,
            tauri::webview::InvokeRequest {
                cmd: "graph_edges".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: webview.url().unwrap(), // the app's own origin on every platform (Linux CI)
                body: serde_json::json!({ "k": 8 }).into(),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        );
        let edges: serde_json::Value = res.unwrap().deserialize().unwrap();
        assert_eq!(edges, serde_json::json!([]));
    }

    #[test]
    fn graph_edges_skip_hidden() {
        let e = created();
        e.import("small.jpg").unwrap();
        e.import("p3_red.png").unwrap();
        // Two good references and a hidden one (bad hash), all sharing Chiaroscuro.
        let path = Path::new(&e.lib).join("library.json");
        let mut json: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let tag = serde_json::json!([{ "id": "t1", "operationId": "differentiate",
            "techniqueId": "chiaroscuro", "branchId": "differentiate.feature", "suggested": false }]);
        json["references"][0]["tags"] = tag.clone();
        json["references"][1]["tags"] = tag.clone();
        let mut bad = json["references"][0].clone();
        bad["id"] = "bad".into();
        bad["hash"] = "../../evil".into();
        json["references"].as_array_mut().unwrap().push(bad);
        fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();
        open_library(e.handle(), e.lib.clone()).unwrap();

        let edges = graph_edges(e.handle(), 8).unwrap();
        assert_eq!(edges.len(), 1, "{edges:?}"); // the two good ones still link
        assert!(
            edges.iter().all(|x| x.a != "bad" && x.b != "bad"),
            "{edges:?}"
        );
    }

    #[test]
    fn bad_hash_is_hidden_not_fatal() {
        let e = created();
        e.import("small.jpg").unwrap();
        // A hand-edited library.json: one more reference whose hash would point outside thumbs/.
        let path = Path::new(&e.lib).join("library.json");
        let mut json: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        // Both share Chiaroscuro, so the hidden one would score as related and count in search.
        let tag = serde_json::json!([{ "id": "t1", "operationId": "differentiate",
            "techniqueId": "chiaroscuro", "branchId": "differentiate.feature", "suggested": false }]);
        json["references"][0]["tags"] = tag.clone();
        let good = json["references"][0]["id"].as_str().unwrap().to_string();
        let mut bad = json["references"][0].clone();
        bad["id"] = "bad".into();
        bad["hash"] = "../../evil".into();
        bad["title"] = "Evil plate".into();
        bad["tags"] = tag;
        json["references"].as_array_mut().unwrap().push(bad);
        fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();

        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.references.len(), 1);
        assert_ne!(view.references[0].reference.id, "bad");
        let warning = view.warning.unwrap();
        assert!(
            warning.contains(
                "1 references in library.json have an image name Horus did not write, so they are hidden."
            ),
            "{warning}"
        );
        // Hidden everywhere the window can reach: related, search hits and technique counts.
        let rel = related(e.handle(), good.clone()).unwrap();
        assert!(rel.iter().all(|x| x.id != "bad"), "{rel:?}");
        let hits = search(e.handle(), "chiaroscuro".into(), None).unwrap().hits;
        assert!(
            hits.contains(&Hit::Technique {
                id: "chiaroscuro".into(),
                operation_id: "differentiate".into(),
                count: 1,
            }),
            "{hits:?}"
        );
        let hits = search(e.handle(), "evil plate".into(), None).unwrap().hits;
        assert!(
            !hits
                .iter()
                .any(|h| matches!(h, Hit::Reference { id, .. } if id == "bad")),
            "{hits:?}"
        );
        // Hidden, not dropped: the next save (an import) keeps the entry.
        e.import("p3_red.png").unwrap();
        // Still hidden after an edit's reindex (ruling 8), and never sent in a Change.
        let rel = related(e.handle(), good.clone()).unwrap();
        assert!(rel.iter().all(|x| x.id != "bad"), "{rel:?}");
        let patch = serde_json::from_value(serde_json::json!({"note": "n"})).unwrap();
        let c = set_field(e.handle(), vec!["bad".into()], patch).unwrap();
        assert!(c.references.is_empty(), "{c:?}");
        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let refs = saved["references"].as_array().unwrap();
        assert_eq!(refs.len(), 3);
        assert!(
            refs.iter()
                .any(|r| r["id"] == "bad" && r["hash"] == "../../evil")
        );
    }

    #[test]
    fn thumb_paths_are_absolute_and_exist() {
        let e = created();
        e.import("small.jpg").unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        let r = &view.references[0];
        for thumb in [&r.thumb256, &r.thumb1024] {
            assert!(
                thumb.is_absolute() && thumb.is_file(),
                "{}",
                thumb.display()
            );
            assert!(e.app.asset_protocol_scope().is_allowed(thumb));
        }
        let json = serde_json::to_value(&view).unwrap();
        let r = &json["references"][0];
        assert!(r["thumb256"].is_string() && r["addedAt"].is_string());
        assert!(json["root"].is_string());
    }

    #[test]
    fn open_waits_for_inflight_import() {
        let e = created();
        // small.jpg first (its thumbnail is the "import has started" signal), then a big
        // image that keeps the import busy long after that.
        let src = tempfile::tempdir().unwrap();
        fs::copy(fixture("small.jpg"), src.path().join("a_small.jpg")).unwrap();
        image::RgbImage::from_fn(1500, 1500, |x, y| image::Rgb([x as u8, y as u8, 7]))
            .save(src.path().join("b_big.png"))
            .unwrap();
        let thumbs = Path::new(&e.lib).join("thumbs/256");
        let view = std::thread::scope(|s| {
            let (h, p) = (e.handle(), src.path().to_string_lossy().into_owned());
            let import = s.spawn(move || {
                tauri::async_runtime::block_on(import_paths(h, vec![p], None, None))
                    .unwrap()
                    .report
            });
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
            while fs::read_dir(&thumbs).unwrap().next().is_none() {
                assert!(std::time::Instant::now() < deadline, "import never started");
                std::thread::yield_now();
            }
            let view = open_library(e.handle(), e.lib.clone()).unwrap();
            assert_eq!(import.join().unwrap().added.len(), 2);
            view
        });
        assert_eq!(view.references.len(), 2, "open read the library mid-import");
        let st = e.app.state::<AppState>();
        let open = lock(&st.open);
        assert_eq!(open.as_ref().unwrap().lib.data.references.len(), 2);
    }

    // ---------- Plan 2 Task 5: tagging, undo, intake and close ----------

    /// A technique tag on the seed taxonomy (seed ids are allowed in seed-fixture tests).
    pub(super) fn chiaroscuro() -> NewTag {
        NewTag {
            operation_id: "differentiate".into(),
            technique_id: Some("chiaroscuro".into()),
            branch_id: Some("differentiate.feature".into()),
            region: None,
        }
    }

    pub(super) fn st(e: &Env) -> tauri::State<'_, AppState> {
        e.app.state::<AppState>()
    }

    /// A created library with `small.jpg` imported; returns its id.
    pub(super) fn with_small() -> (Env, String) {
        let e = created();
        let id = e.import("small.jpg").unwrap().added[0].clone();
        (e, id)
    }

    fn tags_of<'a>(c: &'a Change, id: &str) -> &'a [Tag] {
        let r = c.references.iter().find(|r| r.reference.id == id).unwrap();
        &r.reference.tags
    }

    pub(super) fn saved(e: &Env) -> serde_json::Value {
        serde_json::from_slice(&fs::read(Path::new(&e.lib).join("library.json")).unwrap()).unwrap()
    }

    fn saved_tag_count(e: &Env) -> usize {
        saved(e)["references"][0]["tags"]
            .as_array()
            .map_or(0, Vec::len)
    }

    /// Waits for the saver to take the pending save, without touching library.json meanwhile:
    /// on Windows an open read handle makes the save's rename fail.
    pub(super) fn wait_saved(e: &Env) {
        let state = st(e);
        poll("the debounced save never ran", || {
            let mut open = lock(&state.open);
            let d = &mut open.as_mut().unwrap().debounce;
            d.deadline().is_none() && !d.library_dirty() // which waits for the write itself
        });
    }

    fn poll(what: &str, mut ok: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !ok() {
            assert!(Instant::now() < deadline, "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn add_tags_then_undo_redo() {
        let (e, id) = with_small();
        let c = add_tags(e.handle(), id.clone(), vec![chiaroscuro()]).unwrap();
        assert!(c.can_undo && !c.can_redo);
        let tag = tags_of(&c, &id)[0].clone();
        assert!(tag.id.starts_with("t-") && !tag.suggested);
        let c = undo(e.handle()).unwrap();
        assert!(tags_of(&c, &id).is_empty());
        assert!(c.can_redo);
        let c = redo(e.handle()).unwrap();
        assert_eq!(tags_of(&c, &id), [tag]);
    }

    #[test]
    fn update_tag_confirms_suggestion() {
        let (e, id) = with_small();
        let c = add_tags(e.handle(), id.clone(), vec![chiaroscuro()]).unwrap();
        let tag_id = tags_of(&c, &id)[0].id.clone();
        lock(&st(&e).open).as_mut().unwrap().lib.data.references[0].tags[0].suggested = true;
        let c = update_tag(e.handle(), id.clone(), tag_id.clone(), chiaroscuro()).unwrap();
        let t = &tags_of(&c, &id)[0];
        assert_eq!((t.id.as_str(), t.suggested), (tag_id.as_str(), false));
    }

    #[test]
    fn invalid_tag_is_err_and_no_history() {
        let (e, id) = with_small();
        let bad = NewTag {
            operation_id: "group".into(),
            technique_id: Some("pop-out".into()),
            branch_id: Some("group.grouping".into()),
            region: None,
        };
        assert!(add_tags(e.handle(), id.clone(), vec![bad]).is_err());
        // An empty list is not an undo step either (ruling 6).
        add_tags(e.handle(), id, vec![]).unwrap();
        // The one step left is the import's: neither call above recorded one.
        assert!(!undo(e.handle()).unwrap().can_undo);
    }

    pub(super) fn halo() -> NewTechnique {
        NewTechnique {
            name: "Halo glow".into(),
            description: "A soft light around the subject.".into(),
            operation_id: "differentiate".into(),
            domain_id: "feature".into(),
        }
    }

    #[test]
    fn custom_technique_then_undo_restores_taxonomy() {
        let (e, id) = with_small();
        let tag = TagFor {
            ref_id: id.clone(),
            region: None,
        };
        let c = add_technique(e.handle(), halo(), Some(tag)).unwrap();
        assert_eq!(c.created.as_deref(), Some("halo-glow"));
        let tax = c.taxonomy.as_ref().expect("the taxonomy changed");
        assert!(
            tax.techniques
                .iter()
                .any(|t| t.id == "halo-glow" && t.custom)
        );
        assert_eq!(
            tags_of(&c, &id)[0].technique_id.as_deref(),
            Some("halo-glow")
        );
        // The same name again, spaced and cased differently, is refused with the existing id.
        let again = NewTechnique {
            name: "  halo   GLOW ".into(),
            ..halo()
        };
        assert_eq!(
            add_technique(e.handle(), again, None).unwrap_err(),
            "NameTaken:halo-glow"
        );
        // One undo removes both the tag and the technique.
        let c = undo(e.handle()).unwrap();
        assert!(tags_of(&c, &id).is_empty());
        let tax = c.taxonomy.unwrap();
        assert!(!tax.techniques.iter().any(|t| t.id == "halo-glow"));
        assert!(c.can_undo, "the import is still undoable");
        assert!(c.can_redo);
    }

    #[test]
    fn set_field_patch_is_one_step() {
        let (e, a) = with_small();
        let b = e.import("p3_red.png").unwrap().added[0].clone();
        let patch: FieldPatch = serde_json::from_value(
            serde_json::json!({"note": " harbour ", "sourceUrl": "https://x"}),
        )
        .unwrap();
        let c = set_field(e.handle(), vec![a.clone(), b.clone()], patch).unwrap();
        assert_eq!(c.references.len(), 2);
        for r in &c.references {
            assert_eq!(r.reference.note.as_deref(), Some("harbour"));
            assert_eq!(r.reference.source_url.as_deref(), Some("https://x"));
        }
        let c = undo(e.handle()).unwrap();
        assert_eq!(c.references.len(), 2);
        for r in &c.references {
            assert_eq!((&r.reference.note, &r.reference.source_url), (&None, &None));
        }
        // Absent keeps, null clears ("" is trimmed to a clear when applied).
        let keep: FieldPatch = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(keep.note.is_none() && keep.source_url.is_none());
        let clear: FieldPatch =
            serde_json::from_value(serde_json::json!({"note": null, "sourceUrl": ""})).unwrap();
        assert_eq!(clear.note, Some(None));
        assert_eq!(clear.source_url, Some(Some(String::new())));
        let c = set_field(e.handle(), vec![a], clear).unwrap();
        let r = &c.references[0].reference;
        assert_eq!((&r.note, &r.source_url), (&None, &None));
    }

    #[test]
    fn import_with_note_and_undo() {
        let e = created();
        let p = fixture("small.jpg").to_string_lossy().into_owned();
        let r = tauri::async_runtime::block_on(import_paths(
            e.handle(),
            vec![p],
            Some("rim light ref".into()),
            Some("https://example.org/a".into()),
        ))
        .unwrap();
        let id = r.report.added[0].clone();
        let made = &r.change.references[0].reference;
        assert_eq!(made.note.as_deref(), Some("rim light ref"));
        assert_eq!(made.source_url.as_deref(), Some("https://example.org/a"));
        assert!(r.change.can_undo);
        // On disk at once: imports are not debounced (B3).
        let disk = &saved(&e)["references"][0];
        assert_eq!(disk["note"], "rim light ref");
        assert_eq!(disk["sourceUrl"], "https://example.org/a");
        let c = undo(e.handle()).unwrap();
        assert_eq!(c.removed, [id]);
        assert!(c.references.is_empty());
        let image = Path::new(&e.lib).join("images").join(&made.file);
        assert!(image.is_file(), "undo keeps the image file (Decision 2)");
    }

    /// AGY #3: a rolled-back import leaves nothing pending, so close does not ask.
    #[test]
    fn failed_import_leaves_nothing_to_save() {
        let e = created();
        fs::create_dir(Path::new(&e.lib).join("library.json.tmp")).unwrap();
        assert!(e.import("small.jpg").is_err());
        assert_eq!(close_decision(&st(&e)), CloseDecision::Close);
    }

    #[test]
    fn duplicate_only_import_does_not_rewrite() {
        let e = created();
        e.import("small.jpg").unwrap();
        let path = Path::new(&e.lib).join("library.json");
        let mtime = fs::metadata(&path).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(e.import("small.jpg").unwrap().duplicates.len(), 1);
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), mtime);
    }

    #[test]
    fn duplicate_only_import_records_no_step() {
        let e = created();
        assert!(
            import_with(e.handle(), "small.jpg")
                .unwrap()
                .change
                .can_undo
        );
        let second = import_with(e.handle(), "small.jpg").unwrap();
        assert_eq!(second.report.duplicates.len(), 1);
        assert!(second.change.can_undo); // the first import's step
        assert!(
            !undo(e.handle()).unwrap().can_undo,
            "the second import added no step"
        );
    }

    /// Everything under `root` except `images/` and `thumbs/`, as relative paths.
    fn outside_media(root: &Path) -> Vec<PathBuf> {
        walkdir::WalkDir::new(root)
            .into_iter()
            .map(|e| e.unwrap().path().strip_prefix(root).unwrap().to_path_buf())
            .filter(|p| !p.starts_with("images") && !p.starts_with("thumbs"))
            .collect()
    }

    /// `encodeURIComponent(JSON.stringify(json))`, close enough for these names.
    fn meta(json: serde_json::Value) -> String {
        json.to_string()
            .bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => {
                    char::from(b).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    }

    #[test]
    fn import_bytes_roundtrip() {
        let e = created();
        let staging = tempfile::tempdir().unwrap();
        let root = Path::new(&e.lib);
        let before = outside_media(root);
        let bytes = fs::read(fixture("small.jpg")).unwrap();
        let header = meta(serde_json::json!({"name": "pasted.jpg", "note": "from the web"}));
        let r = paste(&e.handle(), staging.path(), &bytes, &header).unwrap();
        assert_eq!(r.report.added.len(), 1);
        let made = &r.change.references[0].reference;
        assert_eq!(made.title, "pasted");
        assert_eq!(made.note.as_deref(), Some("from the web"));
        assert!(r.change.can_undo);
        let left = fs::read_dir(staging.path()).unwrap().count();
        assert_eq!(left, 0, "the staging dir is gone");
        // library.json was rewritten and its backup rotated; nothing else appeared.
        let mut after = outside_media(root);
        after.retain(|p| !before.contains(p) && p != Path::new("library.bak.json"));
        assert!(after.is_empty(), "{after:?}");
    }

    #[test]
    fn import_bytes_name_is_contained() {
        let e = created();
        let jpg = fs::read(fixture("small.jpg")).unwrap();
        let png = fs::read(fixture("p3_red.png")).unwrap();
        let outer = tempfile::tempdir().unwrap();
        let staging = outer.path().join("staging");
        fs::create_dir(&staging).unwrap();
        for (name, bytes) in [("../../evil.jpg", &jpg), ("C:\\x\\evil.jpg", &png)] {
            let header = meta(serde_json::json!({ "name": name }));
            let r = paste(&e.handle(), &staging, bytes, &header).unwrap();
            assert_eq!(r.change.references[0].reference.title, "evil", "{name}");
        }
        let around = fs::read_dir(outer.path()).unwrap().count();
        assert_eq!(around, 1, "only the staging dir: nothing escaped it");
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
        assert_eq!(paste_name(".."), "pasted.png");
        assert_eq!(paste_name(""), "pasted.png");
        assert_eq!(paste_name("a<b>:c|d?*\u{7}.png"), "a_b__c_d___.png");
    }

    #[test]
    fn import_bytes_unicode_name() {
        let e = created();
        let staging = tempfile::tempdir().unwrap();
        let bytes = fs::read(fixture("small.jpg")).unwrap();
        let header = "%7B%22name%22%3A%22%C3%89tude.png%22%7D"; // {"name":"Étude.png"}
        let r = paste(&e.handle(), staging.path(), &bytes, header).unwrap();
        assert_eq!(r.change.references[0].reference.title, "Étude");
        assert!(paste(&e.handle(), staging.path(), &bytes, "%ZZ").is_err());
        assert!(paste(&e.handle(), staging.path(), &bytes, "not%20json").is_err());
    }

    #[test]
    fn percent_decode_cases() {
        assert_eq!(percent_decode("%C3%89tude").as_deref(), Ok("Étude"));
        assert_eq!(percent_decode("a%20b").as_deref(), Ok("a b"));
        assert!(percent_decode("%E").is_err());
        assert!(percent_decode("%ZZ").is_err());
        assert!(percent_decode("%FF").is_err(), "not UTF-8");
    }

    #[test]
    fn after_change_hook_fires() {
        let (e, id) = with_small(); // before the hook: not counted
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        hooks::register(&e.handle(), move |_| {
            seen.fetch_add(1, Ordering::SeqCst);
        });
        let c = add_tags(e.handle(), id.clone(), vec![chiaroscuro()]).unwrap();
        let tag_id = tags_of(&c, &id)[0].id.clone();
        update_tag(e.handle(), id.clone(), tag_id.clone(), chiaroscuro()).unwrap();
        remove_tag(e.handle(), id.clone(), tag_id).unwrap();
        let patch = serde_json::from_value(serde_json::json!({"note": "n"})).unwrap();
        set_field(e.handle(), vec![id], patch).unwrap();
        add_technique(e.handle(), halo(), None).unwrap();
        undo(e.handle()).unwrap();
        redo(e.handle()).unwrap();
        e.import("p3_red.png").unwrap();
        let staging = tempfile::tempdir().unwrap();
        let bytes = fs::read(fixture("rotated.jpg")).unwrap();
        let header = meta(serde_json::json!({"name": "r.jpg"}));
        paste(&e.handle(), staging.path(), &bytes, &header).unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 9);
    }

    /// Ruling 5: an id both changed and removed is sent as removed only.
    #[test]
    fn removed_wins_in_change() {
        let (e, id) = with_small();
        let state = st(&e);
        let open = lock(&state.open);
        let touched = Touched {
            trash: false,
            ref_ids: vec![id.clone()],
            removed_ref_ids: vec![id.clone()],
            taxonomy: false,
            links: false,
            boards: false,
            order: false,
        };
        let c = change(open.as_ref().unwrap(), &touched, None);
        assert!(c.references.is_empty());
        assert_eq!(c.removed, [id]);
    }

    // ---------- Plan 4 Task 3: link, board, export, pair-score and lightbox commands ----------

    /// Two imported references, `small.jpg` then `p3_red.png`.
    pub(super) fn two_refs() -> (Env, String, String) {
        let e = created();
        let a = e.import("small.jpg").unwrap().added[0].clone();
        let b = e.import("p3_red.png").unwrap().added[0].clone();
        (e, a, b)
    }

    pub(super) fn links_now(e: &Env) -> Vec<Link> {
        lock(&st(e).open).as_ref().unwrap().lib.data.links.clone()
    }

    pub(super) fn boards_now(e: &Env) -> Vec<Board> {
        lock(&st(e).open).as_ref().unwrap().lib.data.boards.clone()
    }

    /// Decision 2: one link per unordered pair.
    #[test]
    fn add_link_reverse_pair_refused() {
        let (e, a, b) = two_refs();
        let c = add_link(e.handle(), a.clone(), b.clone(), "x".into()).unwrap();
        let id = c.created.unwrap();
        let err = add_link(e.handle(), b, a, "y".into()).unwrap_err();
        assert_eq!(err, format!("DuplicateLink:{id}"));
        assert_eq!(links_now(&e).len(), 1);
    }

    #[test]
    fn link_crud_and_undo() {
        let (e, a, b) = two_refs();
        let original = links_now(&e);
        let c = add_link(e.handle(), a, b, "Same light.".into()).unwrap();
        let id = c.created.clone().unwrap();
        assert_eq!(c.links.as_ref().map(Vec::len), Some(1));
        let added = links_now(&e);
        let c = update_link(e.handle(), id.clone(), "Both backlit.".into()).unwrap();
        assert_eq!(c.links.unwrap()[0].why, "Both backlit.");
        let updated = links_now(&e);
        let c = remove_link(e.handle(), id.clone()).unwrap();
        assert_eq!(c.links, Some(vec![]));
        let err = remove_link(e.handle(), id.clone()).unwrap_err();
        assert_eq!(err, format!("UnknownLink:{id}"));
        for want in [updated, added, original] {
            let c = undo(e.handle()).unwrap();
            assert!(c.links.is_some());
            assert_eq!(links_now(&e), want);
        }
    }

    #[test]
    fn a_hand_edited_board_with_a_missing_reference_still_reorders_and_removes() {
        // D19: library.json names a reference id that is gone; the UI sends it back with the rest.
        let (e, a, b) = two_refs();
        let c = create_board(e.handle(), "Harbour".into(), vec![a.clone(), b.clone()]).unwrap();
        let id = c.created.unwrap();
        {
            let st = e.app.state::<AppState>();
            let mut open = lock(&st.open);
            let board = &mut open.as_mut().unwrap().lib.data.boards[0];
            board.reference_ids.push("gone".into());
        }
        set_board_members(
            e.handle(),
            id.clone(),
            vec![b.clone(), "gone".into(), a.clone()],
        )
        .unwrap();
        assert_eq!(boards_now(&e)[0].reference_ids, [b.clone(), a.clone()]);
        set_board_members(e.handle(), id, vec!["gone".into(), a.clone()]).unwrap();
        assert_eq!(boards_now(&e)[0].reference_ids, [a]);
    }

    #[test]
    fn board_crud_and_undo() {
        let (e, a, b) = two_refs();
        let mut states = vec![boards_now(&e)];
        let c = create_board(e.handle(), " Harbour ".into(), vec![a.clone(), b.clone()]).unwrap();
        let id = c.created.unwrap();
        assert_eq!(c.boards.as_ref().unwrap()[0].name, "Harbour");
        states.push(boards_now(&e));
        let err = create_board(e.handle(), "harbour".into(), vec![]).unwrap_err();
        assert_eq!(err, format!("BoardNameTaken:{id}"));
        set_board_members(e.handle(), id.clone(), vec![b.clone(), a.clone()]).unwrap();
        assert_eq!(boards_now(&e)[0].reference_ids, [b, a]);
        states.push(boards_now(&e));
        rename_board(e.handle(), id.clone(), "Night".into()).unwrap();
        states.push(boards_now(&e));
        let c = delete_board(e.handle(), id.clone()).unwrap();
        assert_eq!(c.boards, Some(vec![]));
        let err = rename_board(e.handle(), id.clone(), "x".into()).unwrap_err();
        assert_eq!(err, format!("UnknownBoard:{id}"));
        for want in states.into_iter().rev() {
            let c = undo(e.handle()).unwrap();
            assert!(c.boards.is_some());
            assert_eq!(boards_now(&e), want);
        }
    }

    #[test]
    fn score_pair_matches_related() {
        let e = created();
        let a = e.import("small.jpg").unwrap().added[0].clone();
        let b = e.import("p3_red.png").unwrap().added[0].clone();
        let c = e.import("rotated.jpg").unwrap().added[0].clone();
        add_tags(e.handle(), a.clone(), vec![chiaroscuro()]).unwrap();
        add_tags(e.handle(), b.clone(), vec![chiaroscuro()]).unwrap();
        let rel = related(e.handle(), a.clone()).unwrap();
        let want = rel.iter().find(|s| s.id == b).unwrap();
        let got = score_pair(e.handle(), a.clone(), b.clone()).unwrap();
        assert!((got.score - want.score).abs() < 1e-9);
        assert_eq!(got.shared_techniques, want.shared_techniques);
        // An untagged pair is under MIN_SCORE: related leaves it out, score_pair still scores.
        assert!(!rel.iter().any(|s| s.id == c));
        assert_eq!(score_pair(e.handle(), a.clone(), c).unwrap().score, 0.0);

        // A hidden reference (a bad hash) gets no score.
        let path = Path::new(&e.lib).join("library.json");
        let mut json: serde_json::Value = {
            flush_open(lock(&st(&e).open).as_mut().unwrap()).unwrap();
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap()
        };
        let mut bad = json["references"][0].clone();
        bad["id"] = "bad".into();
        bad["hash"] = "../../evil".into();
        json["references"].as_array_mut().unwrap().push(bad);
        fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();
        open_library(e.handle(), e.lib.clone()).unwrap();
        let err = score_pair(e.handle(), a, "bad".into()).unwrap_err();
        assert_eq!(err, "unknown reference: bad");
    }

    #[test]
    fn export_board_command() {
        let (e, a, b) = two_refs();
        let c = create_board(e.handle(), "Harbour".into(), vec![a, b]).unwrap();
        let dest = tempfile::tempdir().unwrap();
        let dest_s = dest.path().to_string_lossy().into_owned();
        let id = c.created.unwrap();
        let report = export_board(e.handle(), id, dest_s).unwrap();
        assert_eq!(report.written.len(), 2, "{report:?}");
        assert!(report.credits.is_some());
        assert!(report.skipped.is_empty());
        let folder = Path::new(&report.folder);
        assert_eq!(
            folder.parent(),
            Some(dest.path()),
            "as picked, no \\\\?\\ prefix"
        );
        assert!(folder.join(&report.written[0]).is_file());
    }

    pub(super) fn cache_of(e: &Env) -> PathBuf {
        st(e).cache_dir.join("lightbox")
    }

    #[test]
    fn lightbox_source_full_for_jpeg() {
        let (e, a, _) = two_refs();
        let got = lightbox_source(e.handle(), a.clone()).unwrap();
        let state = st(&e);
        let open = lock(&state.open);
        let o = open.as_ref().unwrap();
        let r = o.lib.data.references.iter().find(|r| r.id == a).unwrap();
        let original = o.lib.image_path(r).unwrap();
        assert_eq!(
            got,
            LightboxSource {
                path: original.to_string_lossy().into_owned(),
                full: true,
                width: r.width,
                height: r.height,
                original_width: r.width,
                original_height: r.height,
                note: None,
                alpha: false,
            }
        );
        assert!(!cache_of(&e).exists(), "nothing decoded");
    }

    #[test]
    fn lightbox_source_preview_for_tiff() {
        let e = created();
        let outside = tempfile::tempdir().unwrap();
        let tiff = outside.path().join("plate.tif");
        image::RgbImage::from_pixel(64, 48, image::Rgb([200, 40, 40]))
            .save_with_format(&tiff, image::ImageFormat::Tiff)
            .unwrap();
        let p = tiff.to_string_lossy().into_owned();
        let res = tauri::async_runtime::block_on(import_paths(e.handle(), vec![p], None, None));
        let id = res.unwrap().report.added[0].clone();

        let got = lightbox_source(e.handle(), id.clone()).unwrap();
        assert!(!got.full);
        assert_eq!((got.width, got.height), (64, 48));
        let png = PathBuf::from(&got.path);
        assert!(png.starts_with(cache_of(&e)) && png.is_file());
        assert_eq!(png.extension().unwrap(), "png");
        let files: Vec<_> = fs::read_dir(cache_of(&e)).unwrap().collect();
        assert_eq!(
            files.len(),
            2,
            "the preview and its facts, no temp file left"
        );
        assert_eq!(got.note, Some(Note::Converted));
        let mtime = || fs::metadata(&png).unwrap().modified().unwrap();
        let first = mtime();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(lightbox_source(e.handle(), id).unwrap(), got);
        assert_eq!(mtime(), first, "the cache hit is not decoded again");
    }

    /// Review I1: an original over `LIGHTBOX_MAX_SIDE` is downscaled into a preview, and the
    /// webview may load it although `lightbox/` was made after the scope grant (a first run).
    #[test]
    fn lightbox_source_downscales_oversized_png() {
        let e = created();
        assert!(!cache_of(&e).exists(), "the grant came before the folder");
        let outside = tempfile::tempdir().unwrap();
        let wide = outside.path().join("wide.png");
        let shown = |side: u32| {
            image::RgbImage::from_pixel(side, 4, image::Rgb([10, 120, 200]))
                .save(&wide)
                .unwrap();
            let p = wide.to_string_lossy().into_owned();
            let res = tauri::async_runtime::block_on(import_paths(e.handle(), vec![p], None, None));
            lightbox_source(e.handle(), res.unwrap().report.added[0].clone()).unwrap()
        };
        let got = shown(17_000);
        assert!(!got.full, "a PNG over 16384 px gets a preview");
        assert_eq!((got.width, got.height), (LIGHTBOX_MAX_SIDE, 2));
        assert_eq!((got.original_width, got.original_height), (17_000, 4));
        assert_eq!(got.note, Some(Note::Reduced));
        let png = PathBuf::from(&got.path);
        assert!(png.starts_with(cache_of(&e)) && png.is_file());
        assert_eq!(image::image_dimensions(&png).unwrap(), (8192, 2));
        assert!(e.app.asset_protocol_scope().is_allowed(&png));
        // P4-1: a 60 megapixel picture took 10 seconds to be made smaller than it was.
        let got = shown(9000);
        assert_eq!((got.full, got.width, got.note), (true, 9000, None));
    }

    #[test]
    fn lightbox_cache_in_asset_scope() {
        let e = env();
        let scope = e.app.asset_protocol_scope();
        assert!(scope.is_allowed(cache_of(&e).join("abc.png")));
        assert!(!scope.is_allowed(st(&e).cache_dir.join("other.png")));
    }

    // ---------- Plan 4 Task 1: link and board edits save (B2) ----------

    /// Two references and a link between them, added through the private recipe (no link
    /// command exists before Task 3).
    fn with_link() -> (Env, Link) {
        let e = created();
        let a = e.import("small.jpg").unwrap().added[0].clone();
        let b = e.import("rotated.jpg").unwrap().added[0].clone();
        let link = Link {
            id: new_id("link"),
            from_ref: a,
            to_ref: b,
            why: "Same silhouette.".into(),
        };
        let l = link.clone();
        let c = commit(&e.handle(), |_| Ok((Edit::AddLink { link: l }, None))).unwrap();
        assert_eq!(c.links.as_deref(), Some(std::slice::from_ref(&link)));
        assert!(c.boards.is_none());
        (e, link)
    }

    #[test]
    fn link_edit_marks_library_dirty() {
        let (e, _) = with_link();
        let state = st(&e);
        let mut open = lock(&state.open);
        let o = open.as_mut().unwrap();
        assert!(o.debounce.library_dirty());
        assert!(o.debounce.deadline().is_some());
    }

    #[test]
    fn link_edit_survives_flush() {
        let (e, link) = with_link();
        assert_eq!(close_decision(&st(&e)), CloseDecision::Close);
        let links: Vec<Link> = serde_json::from_value(saved(&e)["links"].clone()).unwrap();
        assert_eq!(links, [link]);
    }

    /// Final review I1: a board edit is saved too (the `touched.boards` term in `settle`).
    #[test]
    fn board_edit_survives_flush() {
        let e = created();
        let c = create_board(e.handle(), "Harbour".into(), vec![]).unwrap();
        let id = c.created.unwrap();
        assert_eq!(close_decision(&st(&e)), CloseDecision::Close);
        let boards: Vec<Board> = serde_json::from_value(saved(&e)["boards"].clone()).unwrap();
        assert_eq!(boards.len(), 1);
        assert_eq!(
            (boards[0].id.as_str(), boards[0].name.as_str()),
            (id.as_str(), "Harbour")
        );
    }

    #[test]
    fn noop_replace_link_is_noop() {
        let (e, link) = with_link();
        let (before, after) = (link.clone(), link);
        commit(&e.handle(), |_| {
            Ok((Edit::ReplaceLink { before, after }, None))
        })
        .unwrap();
        undo(e.handle()).unwrap();
        let state = st(&e);
        let open = lock(&state.open);
        let links = &open.as_ref().unwrap().lib.data.links;
        assert!(
            links.is_empty(),
            "one undo took the add: the no-op made no step"
        );
    }

    #[test]
    fn debounced_save_lands() {
        let (e, id) = with_small();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        assert_eq!(saved_tag_count(&e), 0, "not saved at once");
        wait_saved(&e);
        assert_eq!(saved_tag_count(&e), 1);
    }

    /// Every `save-status` from now on.
    fn statuses(e: &Env) -> Arc<Mutex<Vec<serde_json::Value>>> {
        let statuses = Arc::new(Mutex::new(vec![]));
        let seen = statuses.clone();
        e.app.listen_any("save-status", move |ev| {
            let v: serde_json::Value = serde_json::from_str(ev.payload()).unwrap();
            lock(&seen).push(v);
        });
        statuses
    }

    /// Another save (a rebuild's, a switch's) failed first, and said nothing in the window.
    #[test]
    fn the_saver_says_a_failure_that_it_did_not_meet_first() {
        let (e, id) = with_small();
        wait_saved(&e);
        let statuses = statuses(&e);
        fs::create_dir(Path::new(&e.lib).join("library.json.tmp")).unwrap();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        let state = st(&e);
        assert!(flush_open(lock(&state.open).as_mut().unwrap()).is_err());
        until("a word about it", || !lock(&statuses).is_empty()); // the next try comes after seconds
        assert_eq!(lock(&statuses)[0]["ok"], false);
    }

    /// An import, a crop or Empty Trash saves at once, and with it what the saver could not.
    #[test]
    fn the_saver_says_that_another_save_worked() {
        let (e, id) = with_small();
        wait_saved(&e);
        let statuses = statuses(&e);
        let blocker = Path::new(&e.lib).join("library.json.tmp");
        fs::create_dir(&blocker).unwrap();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        until("the failure", || !lock(&statuses).is_empty());
        assert_eq!(lock(&statuses)[0]["ok"], false);
        fs::remove_dir(&blocker).unwrap();
        let state = st(&e);
        flush_open(lock(&state.open).as_mut().unwrap()).unwrap();
        until("a word that it is over", || lock(&statuses).len() > 1);
        assert_eq!(lock(&statuses)[1]["ok"], true);
    }

    /// Ruling 1: after a failed flush the saver waits for the next edit, or a few seconds (O10-2);
    /// it never spins.
    #[test]
    fn failed_background_flush_does_not_spin() {
        let (e, id) = with_small();
        let statuses = statuses(&e);
        fs::create_dir(Path::new(&e.lib).join("library.json.tmp")).unwrap();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        poll("the saver never tried", || !lock(&statuses).is_empty());
        std::thread::sleep(Duration::from_millis(1000));
        let got = lock(&statuses).clone();
        assert_eq!(got.len(), 1, "one try, then a wait: {got:?}");
        assert_eq!(got[0]["ok"], false);
        let message = got[0]["message"].as_str().unwrap();
        assert!(
            message.starts_with("Could not read or write the library"),
            "{message}"
        );
        let state = st(&e);
        let open = lock(&state.open);
        let debounce = &open.as_ref().unwrap().debounce;
        let wait = debounce.deadline().unwrap() - Instant::now();
        assert!(
            debounce.retrying() && wait > Duration::from_secs(2),
            "{wait:?}"
        );
    }

    #[test]
    fn close_flushes_pending() {
        let (e, id) = with_small();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        assert_eq!(close_decision(&st(&e)), CloseDecision::Close);
        assert_eq!(saved_tag_count(&e), 1);
    }

    #[test]
    fn close_save_failure_prevents() {
        let (e, id) = with_small();
        let blocker = Path::new(&e.lib).join("library.json.tmp");
        fs::create_dir(&blocker).unwrap();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        let CloseDecision::Prevent(reason) = close_decision(&st(&e)) else {
            panic!("the close went ahead with unsaved changes");
        };
        assert!(
            reason.starts_with("Could not read or write the library"),
            "{reason}"
        );
        eprintln!("close reason: {reason}");
        assert_eq!(retry_save(e.handle()), Err(reason));
        // "Quit without saving" sets this flag; its app.exit(0) is not run in a test.
        st(&e).skip_close_flush.store(true, Ordering::SeqCst);
        fs::remove_dir(&blocker).unwrap();
        assert_eq!(close_decision(&st(&e)), CloseDecision::Close);
        assert_eq!(saved_tag_count(&e), 0, "closed without flushing");
    }

    /// I1: a close during an import waits (and owes a close); with the gate free it flushes.
    #[test]
    fn close_waits_while_the_import_gate_is_held() {
        let e = created();
        let state = st(&e);
        {
            let _gate = lock(&state.import_gate);
            assert_eq!(close_decision(&state), CloseDecision::Wait);
            assert_eq!(
                close_decision(&state),
                CloseDecision::Wait,
                "a second close"
            );
            assert!(state.close_owed.load(Ordering::SeqCst));
        }
        assert_eq!(close_decision(&state), CloseDecision::Close);
        assert!(!state.close_owed.load(Ordering::SeqCst));
    }

    /// I1: create and open hold the gate too, off the main thread; releasing it takes the
    /// owed close, so a close during a switch is not left for the next import.
    #[test]
    fn releasing_the_gate_takes_the_owed_close() {
        let e = created();
        let state = st(&e);
        let h = e.handle();
        let gate = hold_gate(&h);
        assert_eq!(close_decision(&state), CloseDecision::Wait);
        drop(gate);
        assert!(!state.close_owed.load(Ordering::SeqCst));
    }

    /// I1: a close mid-import never loses it; once the import has saved, the owed close is
    /// taken (its `window.close()` re-runs the normal flush, which is not unit-tested here).
    #[test]
    fn close_mid_import_waits_then_closes() {
        let e = created();
        let src = tempfile::tempdir().unwrap();
        fs::copy(fixture("small.jpg"), src.path().join("a_small.jpg")).unwrap();
        image::RgbImage::from_fn(1500, 1500, |x, y| image::Rgb([x as u8, y as u8, 7]))
            .save(src.path().join("b_big.png"))
            .unwrap();
        let thumbs = Path::new(&e.lib).join("thumbs/256");
        let state = st(&e);
        std::thread::scope(|s| {
            let (h, p) = (e.handle(), src.path().to_string_lossy().into_owned());
            let import = s.spawn(move || {
                tauri::async_runtime::block_on(import_paths(h, vec![p], None, None)).unwrap()
            });
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
            while fs::read_dir(&thumbs).unwrap().next().is_none() {
                assert!(std::time::Instant::now() < deadline, "import never started");
                std::thread::yield_now();
            }
            assert_eq!(close_decision(&state), CloseDecision::Wait);
            assert_eq!(
                close_decision(&state),
                CloseDecision::Wait,
                "a second close"
            );
            assert_eq!(import.join().unwrap().report.added.len(), 2);
        });
        assert!(
            !state.close_owed.load(Ordering::SeqCst),
            "the import's end took the owed close"
        );
        assert_eq!(saved(&e)["references"].as_array().unwrap().len(), 2);
        assert_eq!(close_decision(&state), CloseDecision::Close);
    }

    /// R2: a paste still queued in the UI has not reached Rust; the close waits for the queue.
    #[test]
    fn close_waits_while_the_intake_is_busy() {
        let e = created();
        let state = st(&e);
        intake_busy(e.handle(), true);
        assert_eq!(
            close_decision(&state),
            CloseDecision::Wait,
            "the gate is free"
        );
        assert!(state.close_owed.load(Ordering::SeqCst));
    }

    /// R2: the queue draining takes the owed close.
    #[test]
    fn draining_the_intake_takes_the_owed_close() {
        let e = created();
        let state = st(&e);
        intake_busy(e.handle(), true);
        assert_eq!(close_decision(&state), CloseDecision::Wait);
        intake_busy(e.handle(), false);
        assert!(!state.close_owed.load(Ordering::SeqCst));
        assert_eq!(close_decision(&state), CloseDecision::Close);
    }

    /// R2: an import ending mid-queue leaves the close to the queue's end.
    #[test]
    fn the_gate_leaves_the_close_to_a_busy_intake() {
        let e = created();
        let state = st(&e);
        intake_busy(e.handle(), true);
        let h = e.handle();
        let gate = hold_gate(&h);
        assert_eq!(close_decision(&state), CloseDecision::Wait);
        drop(gate);
        assert!(state.close_owed.load(Ordering::SeqCst), "still owed");
        intake_busy(e.handle(), false);
        assert!(!state.close_owed.load(Ordering::SeqCst));
    }

    /// R1: a waited import whose save fails drops the owed close, so the window stays open
    /// and shows the failure; the next close is a fresh decision.
    #[test]
    fn a_failed_import_drops_the_owed_close() {
        let e = created();
        let state = st(&e);
        intake_busy(e.handle(), true); // a UI import runs inside the intake queue
        assert_eq!(close_decision(&state), CloseDecision::Wait);
        let blocker = Path::new(&e.lib).join("library.json.tmp");
        fs::create_dir(&blocker).unwrap();
        assert!(e.import("small.jpg").is_err());
        assert!(
            !state.close_owed.load(Ordering::SeqCst),
            "the failure dropped the close"
        );
        intake_busy(e.handle(), false);
        fs::remove_dir(&blocker).unwrap();
        assert_eq!(close_decision(&state), CloseDecision::Close);
    }

    /// Round 2: a paste whose copy fails exists nowhere else, so a close owed meanwhile is
    /// dropped and the skip row shows.
    #[test]
    fn a_paste_that_could_not_be_written_drops_the_owed_close() {
        let e = created();
        let state = st(&e);
        intake_busy(e.handle(), true);
        assert_eq!(close_decision(&state), CloseDecision::Wait);
        let bytes = fs::read(fixture("small.jpg")).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        // A folder squatting on the destination makes the copy fail.
        fs::create_dir_all(
            crate::library::image_path_in(Path::new(&e.lib), &format!("{hash}.jpg")).unwrap(),
        )
        .unwrap();
        let staging = tempfile::tempdir().unwrap();
        let meta = "%7B%22name%22%3A%22pasted.jpg%22%7D";
        let out = paste(&e.handle(), staging.path(), &bytes, meta).unwrap();
        assert!(matches!(
            out.report.skipped.as_slice(),
            [(_, import::Skip::WriteFailed(_))]
        ));
        assert!(!state.close_owed.load(Ordering::SeqCst));
    }

    /// Round 2: a paste that fails before it reaches the gate drops the owed close too.
    #[test]
    fn a_paste_that_could_not_be_staged_drops_the_owed_close() {
        let e = created();
        let state = st(&e);
        intake_busy(e.handle(), true);
        assert_eq!(close_decision(&state), CloseDecision::Wait);
        let gone = tempfile::tempdir().unwrap().path().join("gone");
        let meta = "%7B%22name%22%3A%22pasted.jpg%22%7D";
        assert!(paste(&e.handle(), &gone, b"x", meta).is_err());
        assert!(!state.close_owed.load(Ordering::SeqCst));
    }

    #[test]
    fn open_clears_history() {
        let (e, id) = with_small();
        assert!(
            add_tags(e.handle(), id, vec![chiaroscuro()])
                .unwrap()
                .can_undo
        );
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        let tags = &view.references[0].reference.tags;
        assert_eq!(tags.len(), 1, "flushed before reopening");
        let c = undo(e.handle()).unwrap();
        assert!(!c.can_undo && c.references.is_empty());
    }

    #[test]
    fn open_falls_back_to_horus_library_subfolder() {
        let e = env();
        let pics = pictures(&e);
        let made = create_library(e.handle(), pics.to_string_lossy().into_owned(), false).unwrap();
        assert_eq!(made.root, pics.join(SUBFOLDER));
        let view = open_library(e.handle(), pics.to_string_lossy().into_owned()).unwrap();
        assert_eq!(view.root, pics.join(SUBFOLDER));
        let photos = pics.join("Photos").to_string_lossy().into_owned();
        assert_eq!(
            open_library(e.handle(), photos).unwrap_err(),
            "That folder is not a Horus library."
        );
        let direct = open_library(e.handle(), made.root.to_string_lossy().into_owned()).unwrap();
        assert_eq!(direct.root, made.root);
    }

    #[test]
    fn damaged_taxonomy_opens() {
        let (e, id) = with_small();
        let root = Path::new(&e.lib);
        let tax_path = root.join("taxonomy.json");
        fs::copy(&tax_path, root.join("taxonomy.bak.json")).unwrap();
        fs::write(&tax_path, "{").unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(!view.taxonomy_read_only);
        let warning = view.warning.unwrap();
        assert!(warning.contains(TAX_BACKUP), "{warning}");
        assert!(warning.contains("taxonomy.damaged.json"), "{warning}");

        // No usable backup: the starting list takes its place, and the artist goes on.
        fs::write(root.join("taxonomy.bak.json"), "{").unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(!view.taxonomy_read_only);
        let warning = view.warning.unwrap();
        assert!(warning.contains(TAX_SEED), "{warning}");
        assert_eq!(fs::read(root.join("taxonomy.damaged.json")).unwrap(), b"{");
        add_technique(e.handle(), halo(), None).unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.warning.is_none(), "{:?}", view.warning);

        // The same where nothing can be written.
        for f in ["taxonomy.json", "taxonomy.bak.json"] {
            fs::write(root.join(f), "{").unwrap();
        }
        fs::create_dir(root.join("taxonomy.json.tmp")).unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.taxonomy_read_only);
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["taxonomyReadOnly"], true);
        let warning = view.warning.unwrap();
        assert!(warning.contains(TAX_READ_ONLY), "{warning}");
        assert_eq!(
            add_technique(e.handle(), halo(), None).unwrap_err(),
            "TaxonomyReadOnly"
        );
        // Any edit that touches the taxonomy, nested in a batch too, meets the same check.
        let fake = get_taxonomy(e.handle())
            .unwrap()
            .custom_technique("Fake", "", "differentiate", "feature")
            .unwrap();
        let untagged = Edit::AddTags {
            ref_id: id.clone(),
            tags: vec![],
        };
        let sent = commit(&e.handle(), |_| {
            Ok((Edit::Batch(vec![untagged, fake]), None))
        });
        assert_eq!(sent.unwrap_err(), "TaxonomyReadOnly");
        // R17: Plan 3's taxonomy edits meet the same check, with valid arguments.
        let rename = TechniquePatch {
            name: Some("Light and shadow".into()),
            ..Default::default()
        };
        let h = e.handle();
        let refused = [
            update_technique(h.clone(), "chiaroscuro".into(), rename),
            add_operation(h.clone(), "Pulse".into(), "Beat".into(), "".into(), None),
            delete_domain(h.clone(), "social".into(), Some(DomainMove::Delete)),
        ];
        for r in refused {
            assert_eq!(r.unwrap_err(), "TaxonomyReadOnly");
        }
        assert!(!undo(e.handle()).unwrap().can_undo);
        assert_eq!(fs::read(&tax_path).unwrap(), b"{");
        // Tagging still works, and taxonomy.json is never written. A flush saves the taxonomy
        // before the library, so once the tag is on disk any taxonomy write would be too.
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        wait_saved(&e);
        assert_eq!(saved_tag_count(&e), 1);
        assert_eq!(fs::read(&tax_path).unwrap(), b"{");
    }

    #[test]
    fn demo_examples_resolve() {
        let e = created();
        let tax = get_taxonomy(e.handle()).unwrap();
        let images = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/demo/images");
        let all = demo_examples(e.handle()).unwrap();
        assert!(!all.is_empty());
        for x in &all {
            assert!(
                tax.techniques.iter().any(|t| t.id == x.technique_id),
                "{x:?}"
            );
            let p = Path::new(&x.path);
            assert!(
                p.is_absolute() && p.is_file() && p.starts_with(&images),
                "{x:?}"
            );
        }
        // A name the taxonomy lacks is skipped, not panicked on; a repeat is listed once.
        let demo = tempfile::tempdir().unwrap();
        fs::create_dir(demo.path().join("images")).unwrap();
        fs::copy(fixture("small.jpg"), demo.path().join("images/a.jpg")).unwrap();
        let silhouette = serde_json::json!({"technique": "Silhouette", "operation": "Differentiate", "domain": "Feature"});
        let manifest = serde_json::json!([{"id": "a", "file": "images/a.jpg", "title": "Plate A",
        "suggestedTechniques": [
            {"technique": "Not a technique", "operation": "Differentiate", "domain": "Feature"},
            silhouette, silhouette
        ]}]);
        fs::write(demo.path().join("manifest.json"), manifest.to_string()).unwrap();
        let got = demo::examples(&tax, demo.path());
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(
            (got[0].technique_id.as_str(), got[0].title.as_str()),
            ("silhouette", "Plate A")
        );
    }

    #[test]
    fn switch_flushes_pending() {
        let e = env();
        let b = Path::new(&e.lib).with_file_name("B");
        let b = b.to_string_lossy().into_owned();
        create_library(e.handle(), b.clone(), false).unwrap();
        create_library(e.handle(), e.lib.clone(), false).unwrap();
        let id = e.import("small.jpg").unwrap().added[0].clone();
        add_tags(e.handle(), id.clone(), vec![chiaroscuro()]).unwrap();
        open_library(e.handle(), b.clone()).unwrap();
        assert_eq!(
            saved_tag_count(&e),
            1,
            "A's pending tag was saved before the switch"
        );

        open_library(e.handle(), e.lib.clone()).unwrap();
        fs::create_dir(Path::new(&e.lib).join("library.json.tmp")).unwrap();
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        let err = open_library(e.handle(), b).unwrap_err();
        eprintln!("switch refusal: {err}");
        assert!(
            err.starts_with("Could not read or write the library. Check"),
            "{err}"
        );
        let state = st(&e);
        let open = lock(&state.open);
        assert_eq!(
            open.as_ref().unwrap().lib.root,
            Path::new(&e.lib),
            "A stays open"
        );
    }

    // ---------- Plan 6 Task 2: integrity, the sweep, the rebuild, orphan recovery ----------

    pub(super) fn root_of(e: &Env) -> PathBuf {
        let st = e.app.state::<AppState>();
        lock(&st.open).as_ref().unwrap().lib.root.clone()
    }

    fn take_steps() -> Vec<&'static str> {
        STEPS.with(|v| std::mem::take(&mut *v.borrow_mut()))
    }

    /// Copies a fixture into `images/` under a made-up hash: an image no reference points to.
    fn plant_orphan(root: &Path, fixture_name: &str, hex: &str) -> PathBuf {
        let ext = Path::new(fixture_name)
            .extension()
            .unwrap()
            .to_string_lossy();
        let p = root
            .join("images")
            .join(format!("{}.{ext}", hex.repeat(32)));
        fs::copy(fixture(fixture_name), &p).unwrap();
        crate::integrity::tests::touch(&p); // newer than library.json, as a crash leaves it
        p
    }

    pub(super) fn drop_thumbs(root: &Path, hash: &str) {
        for size in [256, 1024] {
            fs::remove_file(thumb_path_in(root, hash, size).unwrap()).unwrap();
        }
    }

    pub(super) fn until(what: &str, ok: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !ok() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn open_pipeline_order() {
        let e = created();
        take_steps();
        let b = Path::new(&e.lib)
            .with_file_name("libB")
            .to_string_lossy()
            .into_owned();
        create_library(e.handle(), b, false).unwrap();
        let want = |first: &'static str| {
            vec![
                "flush",
                first,
                "sweep",
                "check",
                "detach",
                "install",
                "join",
                "remember",
                "start_hook",
            ]
        };
        assert_eq!(take_steps(), want("create"));
        open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(take_steps(), want("open"));
    }

    #[test]
    fn open_reports_integrity() {
        let e = created();
        assert!(
            open_library(e.handle(), e.lib.clone())
                .unwrap()
                .integrity
                .is_none(),
            "clean"
        );
        e.import("small.jpg").unwrap();
        let gone = e.import("p3_red.png").unwrap().added[0].clone();
        wait_saved(&e);
        let root = root_of(&e);
        let file = {
            let st = e.app.state::<AppState>();
            let open = lock(&st.open);
            let o = open.as_ref().unwrap();
            o.lib
                .data
                .references
                .iter()
                .find(|r| r.id == gone)
                .unwrap()
                .file
                .clone()
        };
        fs::remove_file(root.join("images").join(&file)).unwrap();
        let orphan = plant_orphan(&root, "rotated.jpg", "ab");
        let stale = root.join("images").join(".tmpCrash");
        fs::write(&stale, b"x").unwrap();
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        let r = view.integrity.expect("a report");
        assert_eq!(r.swept_tmp, vec![stale.clone()]);
        assert!(!stale.exists());
        assert_eq!(r.missing_originals, vec![gone.clone()]);
        assert_eq!(r.orphans, vec![orphan]);
        assert!(
            view.references.iter().any(|v| v.reference.id == gone),
            "never dropped"
        );
        let json = serde_json::to_value(&r).unwrap();
        assert!(json.get("missingOriginals").is_some(), "camelCase: {json}");
    }

    #[test]
    fn tmp_planted_after_install_survives() {
        let e = created();
        let root = root_of(&e);
        let late = root.join("images").join("late.tmp");
        fs::write(&late, b"x").unwrap();
        let id = e.import("small.jpg").unwrap().added[0].clone();
        let patch = FieldPatch {
            note: Some(Some("n".into())),
            source_url: None,
            ..FieldPatch::default()
        };
        set_field(e.handle(), vec![id], patch).unwrap();
        wait_saved(&e);
        assert!(late.exists(), "only an open sweeps");
    }

    #[test]
    fn recover_orphans_is_one_undo_step() {
        let e = created();
        let root = root_of(&e);
        let a = plant_orphan(&root, "small.jpg", "a1");
        let b = plant_orphan(&root, "p3_red.png", "b2");
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.integrity.unwrap().orphans.len(), 2);
        let c = recover_orphans(e.handle()).unwrap();
        let mut titles: Vec<&str> = c
            .references
            .iter()
            .map(|v| v.reference.title.as_str())
            .collect();
        titles.sort();
        assert_eq!(
            titles,
            ["Recovered image a1a1a1a1", "Recovered image b2b2b2b2"]
        );
        assert!(
            c.references.iter().all(|v| v.reference.tags.is_empty()),
            "Inbox items"
        );
        assert!(c.can_undo);
        let u = undo(e.handle()).unwrap();
        assert_eq!(u.removed.len(), 2);
        assert!(!u.can_undo, "one step");
        assert!(a.exists() && b.exists(), "the files stay");
        wait_saved(&e);
        // The undo's save is newer than both files: an undone recovery, like an undone
        // import, is not offered again (controller ruling).
        assert!(recover_orphans(e.handle()).unwrap().references.is_empty());
    }

    #[test]
    fn undone_import_is_not_offered_after_reopen() {
        let e = created();
        e.import("small.jpg").unwrap();
        wait_saved(&e);
        undo(e.handle()).unwrap();
        wait_saved(&e);
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.integrity.is_none(), "{:?}", view.integrity);
    }

    #[test]
    fn unreadable_orphans_add_nothing() {
        let e = created();
        let root = root_of(&e);
        let junk = root.join("images").join(format!("{}.png", "c3".repeat(32)));
        fs::write(junk, b"not an image").unwrap();
        let offered = || {
            let view = open_library(e.handle(), e.lib.clone()).unwrap();
            view.integrity.map_or(0, |i| i.orphans.len())
        };
        assert_eq!(offered(), 1);
        let c = recover_orphans(e.handle()).unwrap();
        assert!(c.references.is_empty());
        assert!(!c.can_undo, "no undo step");
        e.import("small.jpg").unwrap();
        assert_eq!(offered(), 0, "it was tried: not at every open again");
    }

    #[test]
    fn edited_taxonomy_opens() {
        let e = created();
        let h = e.handle();
        add_operation(h.clone(), "Pulse".into(), "Beat".into(), "".into(), None).unwrap();
        let rename = TechniquePatch {
            name: Some("Light and shadow".into()),
            ..Default::default()
        };
        update_technique(h.clone(), "chiaroscuro".into(), rename).unwrap();
        taxonomy_edit::add_domain(h.clone(), "Tempo".into(), "".into(), None, None).unwrap();
        wait_saved(&e);
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.warning, None);
        assert!(view.integrity.is_none(), "{:?}", view.integrity);
    }

    #[test]
    fn rebuild_is_off_lock() {
        let e = created();
        let id = e.import("small.jpg").unwrap().added[0].clone();
        wait_saved(&e);
        let root = root_of(&e);
        let thumb = thumb_path_in(&root, &id, 256).unwrap();
        drop_thumbs(&root, &id);
        crate::integrity::tests::SLOW
            .lock()
            .unwrap()
            .push((root.clone(), Duration::from_millis(1500)));
        let heard = Arc::new(Mutex::new(vec![]));
        let h2 = heard.clone();
        e.app.listen("library://thumbs-rebuilt", move |ev| {
            h2.lock().unwrap().push(ev.payload().to_string());
        });
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.integrity.unwrap().missing_thumbs, vec![id.clone()]);
        let t0 = Instant::now();
        let patch = FieldPatch {
            note: Some(Some("while rebuilding".into())),
            source_url: None,
            ..FieldPatch::default()
        };
        set_field(e.handle(), vec![id.clone()], patch).unwrap();
        assert!(
            t0.elapsed() < Duration::from_millis(1000),
            "an edit never waits for the rebuild"
        );
        assert!(!thumb.exists(), "the rebuild is still running");
        until("the rebuild", || {
            thumb.exists() && !heard.lock().unwrap().is_empty()
        });
        let want = serde_json::json!({ "ids": [id], "sizes": [] });
        assert_eq!(heard.lock().unwrap()[0], want.to_string());
    }

    #[test]
    fn rebuild_tmp_survives_reopen() {
        // The slow hook sleeps between writing a thumbnail's .tmp and renaming it: a reopen in
        // that window must wait for the gate, and its sweep must leave the live .tmp alone.
        let e = created();
        let id = e.import("small.jpg").unwrap().added[0].clone();
        wait_saved(&e);
        let root = root_of(&e);
        drop_thumbs(&root, &id);
        crate::integrity::tests::SLOW
            .lock()
            .unwrap()
            .push((root.clone(), Duration::from_millis(800)));
        open_library(e.handle(), e.lib.clone()).unwrap();
        let live = PathBuf::from(format!(
            "{}.tmp",
            thumb_path_in(&root, &id, 256).unwrap().display()
        ));
        // The rebuild holds the gate, mid-image, as soon as the .tmp is there.
        let limit = Instant::now() + Duration::from_secs(10);
        while !live.exists() && Instant::now() < limit {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(
            live.exists(),
            "the rebuild's .tmp is on disk while it holds the gate"
        );
        let t0 = Instant::now();
        let again = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(
            t0.elapsed() >= Duration::from_millis(400),
            "the reopen waited for the gate"
        );
        assert!(
            crate::integrity::has_thumbs(&root, &id),
            "the rebuild's thumbnails landed"
        );
        assert!(
            again.integrity.is_none(),
            "nothing swept, nothing left to rebuild: {:?}",
            again.integrity
        );
    }

    #[test]
    fn a_v1_taxonomy_gains_the_new_techniques_once() {
        // A18: a real 1.0.0-beta.1 taxonomy.json
        let (e, _) = with_small();
        let file = root_of(&e).join("taxonomy.json");
        std::fs::write(&file, include_str!("../tests/fixtures/taxonomy-v1.json")).unwrap();
        let has = |id: &str| {
            let tax = get_taxonomy(e.handle()).unwrap();
            tax.techniques.iter().any(|t| t.id == id)
        };
        // It can't be saved: the library opens as it was, and nothing is half done.
        let blocker = root_of(&e).join("taxonomy.json.tmp");
        std::fs::create_dir(&blocker).unwrap();
        open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(!has("high-key"));
        std::fs::remove_dir(&blocker).unwrap();

        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.warning.is_none(), "{:?}", view.warning);
        assert!(has("high-key"));
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/taxonomy.json");
        assert_eq!(
            Taxonomy::load(&file).unwrap(),
            Taxonomy::load(&seed).unwrap()
        );
        taxonomy_edit::delete_technique(e.handle(), "high-key".into(), None).unwrap();
        wait_saved(&e);
        open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(!has("high-key"), "deleted stays deleted");
    }

    // ---------- Plan 6 Task 4: Verify image files ----------

    #[test]
    fn verify_image_files_reports_changed_and_progress() {
        let e = created();
        let id = e.import("small.jpg").unwrap().added[0].clone();
        e.import("p3_red.png").unwrap();
        let file = {
            let st = e.app.state::<AppState>();
            let open = lock(&st.open);
            let o = open.as_ref().unwrap();
            o.lib
                .data
                .references
                .iter()
                .find(|r| r.id == id)
                .unwrap()
                .file
                .clone()
        };
        let path = root_of(&e).join("images").join(file);
        let mut bytes = fs::read(&path).unwrap();
        let mid = bytes.len() / 2;
        bytes[mid] ^= 0xff;
        fs::write(&path, bytes).unwrap();
        let heard = Arc::new(Mutex::new(vec![]));
        let h2 = heard.clone();
        e.app.listen("verify://progress", move |ev| {
            h2.lock().unwrap().push(ev.payload().to_string());
        });
        let r = verify_image_files(e.handle()).unwrap();
        assert_eq!((r.changed, r.checked, r.total), (vec![id], 2, 2));
        let last = heard.lock().unwrap().last().cloned().unwrap();
        assert_eq!(last, r#"{"done":2,"total":2}"#);
    }

    #[test]
    fn verify_runs_one_at_a_time_and_cancel_resets() {
        let e = created();
        e.import("small.jpg").unwrap();
        let st = e.app.state::<AppState>();
        st.verify_running.store(true, Ordering::SeqCst);
        assert!(
            verify_image_files(e.handle())
                .unwrap_err()
                .contains("already verifying")
        );
        st.verify_running.store(false, Ordering::SeqCst);
        cancel_verify(e.handle()); // a Cancel left over from an earlier run
        let r = verify_image_files(e.handle()).unwrap();
        assert_eq!(
            (r.checked, r.total),
            (1, 1),
            "a new run clears the old Cancel"
        );
        assert!(!st.verify_running.load(Ordering::SeqCst));
    }

    // ---------- Plan 6 Task 3c: metadata editing ----------

    #[test]
    fn set_details_is_one_undo_step() {
        let (e, a) = with_small();
        let patch: FieldPatch = serde_json::from_value(serde_json::json!({
            "title": "  Harbour at dusk ", "creator": "A. Painter", "year": "c. 1906", "credit": "Private collection"
        }))
        .unwrap();
        let c = set_field(e.handle(), vec![a.clone()], patch).unwrap();
        let r = &c.references[0].reference;
        assert_eq!(r.title, "Harbour at dusk", "trimmed");
        assert_eq!(
            (r.creator.as_deref(), r.year.as_deref(), r.credit.as_deref()),
            (
                Some("A. Painter"),
                Some("c. 1906"),
                Some("Private collection")
            )
        );
        assert!(c.can_undo);
        let u = undo(e.handle()).unwrap();
        let r = &u.references[0].reference;
        assert_eq!(r.title, "small");
        assert_eq!((&r.creator, &r.year, &r.credit), (&None, &None, &None));
        assert!(u.can_redo); // one undo restored all four: one step (the import below it stays)
        let rd = redo(e.handle()).unwrap();
        assert_eq!(rd.references[0].reference.title, "Harbour at dusk");
        wait_saved(&e);
        let saved = open_library(e.handle(), e.lib.clone()).unwrap();
        let r = &saved
            .references
            .iter()
            .find(|v| v.reference.id == a)
            .unwrap()
            .reference;
        assert_eq!(
            (r.title.as_str(), r.year.as_deref()),
            ("Harbour at dusk", Some("c. 1906")),
            "on disk"
        );
        // Searchable at once.
        assert!(
            search(e.handle(), "harbour".into(), None)
                .unwrap()
                .hits
                .iter()
                .any(|h| format!("{h:?}").contains(&a))
        );
    }

    #[test]
    fn refused_details_change_nothing() {
        let (e, a) = with_small();
        let patch: FieldPatch =
            serde_json::from_value(serde_json::json!({"title": "   ", "creator": "kept?"}))
                .unwrap();
        assert_eq!(
            set_field(e.handle(), vec![a.clone()], patch).unwrap_err(),
            "A title can't be empty."
        );
        let st = e.app.state::<AppState>();
        let open = lock(&st.open);
        let r = open
            .as_ref()
            .unwrap()
            .lib
            .data
            .references
            .iter()
            .find(|r| r.id == a)
            .unwrap();
        assert_eq!(
            (r.title.as_str(), &r.creator),
            ("small", &None),
            "the batch is all or nothing"
        );
    }

    #[test]
    fn details_have_caps() {
        let (e, a) = with_small();
        let long = |n: usize| "x".repeat(n);
        for (key, n, copy) in [
            (
                "title",
                201,
                "That title is too long: 200 characters at most.",
            ),
            (
                "creator",
                121,
                "That creator is too long: 120 characters at most.",
            ),
            ("year", 41, "That year is too long: 40 characters at most."),
            (
                "credit",
                401,
                "That credit is too long: 400 characters at most.",
            ),
        ] {
            let patch: FieldPatch =
                serde_json::from_value(serde_json::json!({ key: long(n) })).unwrap();
            assert_eq!(
                set_field(e.handle(), vec![a.clone()], patch).unwrap_err(),
                copy
            );
        }
        // At the caps, in characters (not bytes), and after trimming.
        let patch: FieldPatch = serde_json::from_value(serde_json::json!({
            "title": format!(" {} ", "é".repeat(200)), "creator": long(120), "year": long(40), "credit": long(400)
        }))
        .unwrap();
        set_field(e.handle(), vec![a.clone()], patch).unwrap();
        // Empty clears creator, year and credit.
        let clear: FieldPatch = serde_json::from_value(
            serde_json::json!({"creator": "", "year": null, "credit": "  "}),
        )
        .unwrap();
        let c = set_field(e.handle(), vec![a], clear).unwrap();
        let r = &c.references[0].reference;
        assert_eq!((&r.creator, &r.year, &r.credit), (&None, &None, &None));
    }

    #[test]
    fn demo_years_save_unchanged() {
        let e = env();
        let view = create_library(e.handle(), e.lib.clone(), true).unwrap();
        for v in view
            .references
            .iter()
            .filter(|v| v.reference.year.is_some())
        {
            let r = &v.reference;
            let patch: FieldPatch = serde_json::from_value(serde_json::json!({
                "title": r.title, "creator": r.creator, "year": r.year, "credit": r.credit
            }))
            .unwrap();
            set_field(e.handle(), vec![r.id.clone()], patch)
                .unwrap_or_else(|err| panic!("{}: {err}", r.title));
        }
    }
}
