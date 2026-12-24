//! Debounced saves (SPEC §6.8, Plan 2 decision B3). Tag and technique edits mark the library
//! or the taxonomy dirty; the saver thread (`commands::start_saver`) writes them after a quiet
//! spell.
//! Imports save at once and call `clear_library`.

use crate::commands::library_error;
use crate::library::{self, Library, LibraryError, Writer};
use crate::taxonomy::Taxonomy;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

pub const SAVE_DEBOUNCE_MS: u64 = 500;
/// Tagging at speed leaves no quiet spell: then the save comes this long after the first edit.
const LONGEST_WAIT: Duration = Duration::from_secs(3);
/// A failed save is tried again after this long, or with the next edit: a sync program lets go of
/// the file, a drive comes back (O10-2).
const RETRY: Duration = Duration::from_secs(5);

/// Bits of `Debounce.writing`.
const LIBRARY: u8 = 1;
const TAXONOMY: u8 = 2;

/// What is waiting to be saved, and since when. Pure: the caller passes the clock.
pub struct Debounce {
    delay: Duration,
    /// The first edit since the last save, and the newest.
    touched: Option<(Instant, Instant)>,
    dirty_library: bool,
    dirty_taxonomy: bool,
    /// When the last flush failed, until the next edit.
    failed: Option<Instant>,
    /// What a background save took and has not got on disk (yet): `LIBRARY`, `TAXONOMY`.
    writing: Arc<AtomicU8>,
}

impl Debounce {
    pub fn new(delay: Duration) -> Debounce {
        Debounce {
            delay,
            touched: None,
            dirty_library: false,
            dirty_taxonomy: false,
            failed: None,
            writing: Arc::default(),
        }
    }

    /// An edit happened. Also clears `failed`, so a new edit retries a failed save.
    pub fn touch(&mut self, now: Instant, library: bool, taxonomy: bool) {
        let waiting = self.dirty() && self.failed.is_none();
        let first = self.touched.filter(|_| waiting);
        self.touched = Some((first.map_or(now, |(first, _)| first), now));
        self.dirty_library |= library;
        self.dirty_taxonomy |= taxonomy;
        self.failed = None;
    }

    fn dirty(&self) -> bool {
        self.dirty_library || self.dirty_taxonomy
    }

    /// The save that is due now is another try at one that failed, with no edit since.
    pub fn retrying(&self) -> bool {
        self.dirty() && self.failed.is_some()
    }

    pub fn due(&self, now: Instant) -> bool {
        self.deadline().is_some_and(|d| now >= d)
    }

    /// When `due` turns true, for the saver thread's `Condvar` timeout. `None` when idle.
    pub fn deadline(&self) -> Option<Instant> {
        let (first, last) = self.touched.filter(|_| self.dirty())?;
        Some(match self.failed {
            Some(at) => at + RETRY,
            None => (last + self.delay).min(first + LONGEST_WAIT),
        })
    }

    /// Returns and clears the dirty flags, as `(library, taxonomy)`.
    pub fn take(&mut self) -> (bool, bool) {
        let flags = (self.dirty_library, self.dirty_taxonomy);
        self.dirty_library = false;
        self.dirty_taxonomy = false;
        flags
    }

    /// Re-marks what a failed save did not write, for another try.
    pub fn restore(&mut self, library: bool, taxonomy: bool) {
        self.dirty_library |= library;
        self.dirty_taxonomy |= taxonomy;
        self.failed = Some(Instant::now());
    }

    /// Waits for a background save that is under way, and takes back what it could not save.
    fn settle(&mut self) {
        drop(library::writer());
        self.take_back();
    }

    /// Marks again what a background save has not got on disk. `false` when there is nothing.
    fn take_back(&mut self) -> bool {
        let left = self.writing.swap(0, Ordering::SeqCst);
        self.dirty_library |= left & LIBRARY != 0;
        self.dirty_taxonomy |= left & TAXONOMY != 0;
        left != 0
    }

    /// Whether a library edit is waiting, so an import can put the flag back after a rollback.
    pub fn library_dirty(&mut self) -> bool {
        self.settle();
        self.dirty_library
    }

    /// An import just saved library.json, which also wrote any pending tag edits.
    pub fn clear_library(&mut self) {
        self.dirty_library = false;
    }
}

/// Saves what is dirty: taxonomy.json first, so after an addition a failed library.json save
/// can only leave an unused technique behind. After a removal library.json is first, so no tag on
/// disk names a technique that taxonomy.json no longer has (O10-3); a re-key (R16) removes too.
/// Never writes taxonomy.json when `!tax_writable` (the read-only seed fallback). On `Err` the
/// unsaved parts stay dirty, for another try. Errors are worded as `library_error` words them.
pub fn flush(
    lib: &mut Library,
    tax: &Taxonomy,
    tax_writable: bool,
    d: &mut Debounce,
) -> Result<(), String> {
    d.settle();
    if library_first(lib, tax, tax_writable, d) {
        save_library(lib, d)?;
        d.clear_library();
    }
    if flush_taxonomy(lib, tax, tax_writable, d)? {
        save_library(lib, d)?;
    }
    Ok(())
}

fn save_library(lib: &mut Library, d: &mut Debounce) -> Result<(), String> {
    if let Err(e) = lib.save() {
        d.restore(true, false);
        return Err(library_error(e));
    }
    // library.json is good again, so the "opened from the backup" warning no longer applies.
    lib.recovered_from_backup = false;
    Ok(())
}

/// Both files are to be saved, and taxonomy.json still names something that `tax` has no more.
fn library_first(lib: &Library, tax: &Taxonomy, tax_writable: bool, d: &Debounce) -> bool {
    fn ids(t: &Taxonomy) -> HashSet<&str> {
        let operations = t.operations.iter().map(|x| x.id.as_str());
        let branches = t.branches.iter().map(|x| x.id.as_str());
        let techniques = t.techniques.iter().map(|x| x.id.as_str());
        operations.chain(branches).chain(techniques).collect()
    }
    d.dirty_library
        && d.dirty_taxonomy
        && tax_writable
        && Taxonomy::load(&lib.root.join("taxonomy.json"))
            .is_ok_and(|old| !ids(&old).is_subset(&ids(tax)))
}

/// The first half of a save; `true` when library.json is to be written next.
fn flush_taxonomy(
    lib: &Library,
    tax: &Taxonomy,
    tax_writable: bool,
    d: &mut Debounce,
) -> Result<bool, String> {
    let (library, taxonomy) = d.take();
    if taxonomy
        && tax_writable
        && let Err(e) = save_taxonomy(&lib.root, tax)
    {
        d.restore(library, true);
        return Err(e);
    }
    Ok(library)
}

fn save_taxonomy(root: &Path, tax: &Taxonomy) -> Result<(), String> {
    tax.save(&root.join("taxonomy.json")).map_err(|e| {
        library_error(match root.is_dir() {
            true => LibraryError::Io(e),
            false => LibraryError::Gone(root.into()),
        })
    })
}

/// What was to be saved, as it was when the save began, to be written with the state lock free:
/// at 10,000 pictures that takes half a second, a file that another program reads is tried again
/// for a second, and every click would wait for it.
pub struct Write {
    writer: Writer,
    root: PathBuf,
    library: Option<Vec<u8>>,
    taxonomy: Option<Taxonomy>,
    library_first: bool,
    left: Arc<AtomicU8>,
}

/// `flush`, up to the writing. Until `Write::run` has succeeded, `flush` and `library_dirty`
/// wait for it and count the edits as unsaved, so a close, an import or another library never
/// misses them.
pub fn begin(
    lib: &Library,
    tax: &Taxonomy,
    tax_writable: bool,
    d: &mut Debounce,
) -> Result<Option<Write>, String> {
    d.settle();
    let library_first = library_first(lib, tax, tax_writable, d);
    let (library, taxonomy) = d.take();
    let taxonomy = taxonomy && tax_writable;
    let left = (LIBRARY * u8::from(library)) | (TAXONOMY * u8::from(taxonomy));
    if left == 0 {
        return Ok(None);
    }
    let library = library.then(|| lib.json()).transpose().map_err(|e| {
        d.restore(true, taxonomy);
        library_error(e)
    })?;
    let writer = library::writer();
    d.writing.store(left, Ordering::SeqCst);
    Ok(Some(Write {
        writer,
        root: lib.root.clone(),
        library,
        taxonomy: taxonomy.then(|| tax.clone()),
        library_first,
        left: d.writing.clone(),
    }))
}

impl Write {
    /// In the order of `flush`. `Ok(true)` when library.json was among them.
    pub fn run(self) -> Result<bool, String> {
        // Each is off the list before the writer is let go.
        let done = |bit: u8| self.left.fetch_and(!bit, Ordering::SeqCst);
        let library = || -> Result<(), String> {
            let Some(json) = &self.library else {
                return Ok(());
            };
            library::write(&self.writer, &self.root, json).map_err(library_error)?;
            done(LIBRARY);
            Ok(())
        };
        let taxonomy = || -> Result<(), String> {
            let Some(tax) = &self.taxonomy else {
                return Ok(());
            };
            save_taxonomy(&self.root, tax)?;
            done(TAXONOMY);
            Ok(())
        };
        if self.library_first {
            library()?;
            taxonomy()?;
        } else {
            taxonomy()?;
            library()?;
        }
        Ok(self.library.is_some())
    }
}

/// After a failed `Write::run`, under the state lock again. `false` when a later flush has saved
/// those edits. An edit made during the write still saves in its time, and these with it.
pub fn failed(d: &mut Debounce) -> bool {
    let newer = d.deadline().is_some();
    if d.take_back() {
        d.failed = (!newer).then(Instant::now);
    }
    d.dirty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Library;
    use crate::taxonomy::Taxonomy;
    use std::fs;

    const MS: Duration = Duration::from_millis(1);

    fn seed() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/taxonomy.json")
    }

    fn open() -> (tempfile::TempDir, Library, Taxonomy) {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::create(dir.path(), &seed()).unwrap();
        let tax = Taxonomy::load(&dir.path().join("taxonomy.json")).unwrap();
        (dir, lib, tax)
    }

    /// A taxonomy with one more (orphan-free) technique, so its JSON differs from the file.
    fn changed(tax: &Taxonomy) -> Taxonomy {
        let mut t = tax.clone();
        let mut extra = t.techniques[0].clone();
        extra.id = "halo-glow".into();
        extra.name = "Halo glow".into();
        t.techniques.push(extra);
        t
    }

    #[test]
    fn debounce_waits_for_quiet() {
        let t0 = Instant::now();
        let mut d = Debounce::new(Duration::from_millis(SAVE_DEBOUNCE_MS));
        d.touch(t0, true, false);
        d.touch(t0 + 300 * MS, true, false);
        assert!(!d.due(t0 + 600 * MS));
        assert!(d.due(t0 + 800 * MS));
        assert_eq!(d.deadline(), Some(t0 + 800 * MS));
    }

    #[test]
    fn edits_without_a_pause_are_saved_every_few_seconds() {
        let t0 = Instant::now();
        let mut d = Debounce::new(500 * MS);
        for i in 0..10 {
            d.touch(t0 + 400 * i * MS, true, false);
        }
        assert_eq!(d.deadline(), Some(t0 + LONGEST_WAIT));
        d.take();
        d.touch(t0 + 4_000 * MS, true, false); // after the save the wait starts anew
        assert_eq!(d.deadline(), Some(t0 + 4_500 * MS));
    }

    #[test]
    fn debounce_not_due_when_clean() {
        let t0 = Instant::now();
        let mut d = Debounce::new(500 * MS);
        assert!(!d.due(t0 + 10_000 * MS));
        assert_eq!(d.deadline(), None);
        d.touch(t0, false, true);
        assert_eq!(d.take(), (false, true));
        assert!(!d.due(t0 + 10_000 * MS));
        assert_eq!(d.deadline(), None);
    }

    #[test]
    fn failed_flush_waits_for_touch_or_a_few_seconds() {
        let t0 = Instant::now();
        let mut d = Debounce::new(500 * MS);
        d.touch(t0, true, false);
        let (l, t) = d.take();
        assert!(!d.retrying());
        d.restore(l, t);
        assert!(!d.due(t0 + 4_900 * MS), "a failed save must not spin");
        assert!(d.retrying() && d.due(t0 + RETRY + 1_000 * MS));
        d.touch(t0 + 2_000 * MS, false, false);
        assert!(!d.retrying());
        assert!(d.due(t0 + 2_500 * MS));
        assert_eq!(d.take(), (true, false));
    }

    #[test]
    fn clear_library_keeps_the_taxonomy_dirty() {
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), true, true);
        d.clear_library();
        assert_eq!(d.take(), (false, true));
    }

    #[test]
    fn flush_saves_only_dirty() {
        let (dir, mut lib, tax) = open();
        let lib_path = dir.path().join("library.json");
        let before = fs::read(&lib_path).unwrap();
        let mtime = fs::metadata(&lib_path).unwrap().modified().unwrap();
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), false, true);
        flush(&mut lib, &changed(&tax), true, &mut d).unwrap();
        assert_eq!(fs::read(&lib_path).unwrap(), before);
        assert_eq!(fs::metadata(&lib_path).unwrap().modified().unwrap(), mtime);
        let saved = Taxonomy::load(&dir.path().join("taxonomy.json")).unwrap();
        assert!(saved.techniques.iter().any(|t| t.id == "halo-glow"));
        assert_eq!(d.take(), (false, false));
    }

    #[test]
    fn flush_respects_read_only() {
        let (dir, mut lib, tax) = open();
        let tax_path = dir.path().join("taxonomy.json");
        let before = fs::read(&tax_path).unwrap();
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), true, true);
        flush(&mut lib, &changed(&tax), false, &mut d).unwrap();
        assert_eq!(fs::read(&tax_path).unwrap(), before);
        assert!(!dir.path().join("taxonomy.bak.json").exists());
    }

    fn note(lib: &Library) -> usize {
        Library::open(&lib.root).unwrap().data.boards.len()
    }

    fn board(lib: &mut Library, name: &str) {
        lib.data.boards.push(crate::model::Board {
            id: name.into(),
            name: name.into(),
            reference_ids: vec![],
        });
    }

    #[test]
    fn a_close_waits_for_the_background_write_and_a_newer_save_wins() {
        let (_dir, mut lib, tax) = open();
        let mut d = Debounce::new(500 * MS);
        board(&mut lib, "a");
        d.touch(Instant::now(), true, false);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert_eq!(d.deadline(), None);
        board(&mut lib, "b"); // an edit while the first is being written
        d.touch(Instant::now(), true, false);
        std::thread::scope(|s| {
            let close = s.spawn(|| flush(&mut lib, &tax, true, &mut d).map(|()| note(&lib)));
            std::thread::sleep(50 * MS);
            assert!(!close.is_finished(), "it must wait for the write");
            write.run().unwrap();
            assert_eq!(close.join().unwrap(), Ok(2));
        });
    }

    #[test]
    fn what_a_background_write_could_not_save_is_saved_by_the_next_flush() {
        let (dir, mut lib, tax) = open();
        let blocked = dir.path().join("library.json.tmp");
        fs::create_dir(&blocked).unwrap();
        let mut d = Debounce::new(500 * MS);
        board(&mut lib, "a");
        d.touch(Instant::now(), true, false);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert!(write.run().is_err());
        assert!(d.library_dirty(), "still to be saved");
        assert!(flush(&mut lib, &tax, true, &mut d).is_err());
        assert!(failed(&mut d), "an import that failed too saved nothing");
        fs::remove_dir(&blocked).unwrap();
        flush(&mut lib, &tax, true, &mut d).unwrap();
        assert!(!failed(&mut d), "saved meanwhile");
        assert_eq!(note(&lib), 1);
        // Seen to by the saver itself: held for another try, not lost.
        fs::create_dir(&blocked).unwrap();
        d.touch(Instant::now(), true, false);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert!(write.run().is_err());
        assert!(failed(&mut d));
        assert!(d.retrying());
        // An edit during the write that fails is a new edit: it tries again.
        d.touch(Instant::now(), true, false);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        d.touch(Instant::now(), true, false);
        assert!(write.run().is_err());
        assert!(failed(&mut d));
        assert!(d.deadline().is_some() && !d.retrying());
        assert_eq!(d.take(), (true, false));
    }

    #[test]
    fn flush_failure_restores_dirty() {
        let (dir, mut lib, tax) = open();
        fs::create_dir(dir.path().join("library.json.tmp")).unwrap();
        let t0 = Instant::now();
        let mut d = Debounce::new(500 * MS);
        d.touch(t0, true, true);
        let err = flush(&mut lib, &changed(&tax), true, &mut d).unwrap_err();
        // Plain words, as `library_error` words them (Task 5 ruling 4).
        assert!(
            err.starts_with("Could not read or write the library") && !err.contains("I/O error"),
            "{err}"
        );
        assert!(!d.due(t0 + 4_000 * MS)); // held for a moment
        // taxonomy.json was saved first (ruling 3), so only the library stays dirty.
        assert_eq!(d.take(), (true, false));
    }

    #[test]
    fn taxonomy_saves_before_library() {
        let (dir, mut lib, tax) = open();
        let lib_path = dir.path().join("library.json");
        let before = fs::read(&lib_path).unwrap();
        fs::create_dir(dir.path().join("taxonomy.json.tmp")).unwrap();
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), true, true);
        let err = flush(&mut lib, &changed(&tax), true, &mut d).unwrap_err();
        assert!(
            err.starts_with("Could not read or write the library"),
            "{err}"
        );
        // No tags on disk that point at a technique taxonomy.json lacks.
        assert_eq!(fs::read(&lib_path).unwrap(), before);
        assert_eq!(d.take(), (true, true));
    }

    /// O10-3: a technique is gone and its tags are on another one.
    #[test]
    fn after_a_removal_the_library_saves_first() {
        let (dir, mut lib, tax) = open();
        let tax_path = dir.path().join("taxonomy.json");
        changed(&tax).save(&tax_path).unwrap(); // `tax` has one technique less
        let before = fs::read(&tax_path).unwrap();
        let blocked = dir.path().join("library.json.tmp");
        fs::create_dir(&blocked).unwrap();
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), true, true);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert!(write.run().is_err());
        assert!(failed(&mut d));
        assert!(flush(&mut lib, &tax, true, &mut d).is_err());
        assert_eq!(fs::read(&tax_path).unwrap(), before, "the technique stays");
        fs::remove_dir(&blocked).unwrap();
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert_eq!(write.run(), Ok(true));
        assert_ne!(fs::read(&tax_path).unwrap(), before);
        assert!(!failed(&mut d));
        assert_eq!(d.take(), (false, false));
    }

    #[test]
    fn a_technique_is_written_with_the_state_lock_free_too() {
        let (dir, lib, tax) = open();
        let tax_path = dir.path().join("taxonomy.json");
        let before = fs::read(&tax_path).unwrap();
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), false, true);
        let write = begin(&lib, &changed(&tax), true, &mut d).unwrap().unwrap();
        assert_eq!(fs::read(&tax_path).unwrap(), before, "not by `begin`");
        assert_eq!(write.run(), Ok(false), "library.json was not among them");
        assert_ne!(fs::read(&tax_path).unwrap(), before);
        // Only what is not on disk is still to be saved: here, after a removal, the list.
        fs::create_dir(dir.path().join("taxonomy.json.tmp")).unwrap();
        d.touch(Instant::now(), true, true);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert!(write.run().is_err());
        assert!(failed(&mut d) && d.retrying());
        assert_eq!(d.take(), (false, true));
    }

    #[test]
    fn recovered_flag_clears_after_flush() {
        let (_dir, mut lib, tax) = open();
        lib.recovered_from_backup = true;
        let mut d = Debounce::new(500 * MS);
        d.touch(Instant::now(), false, true);
        flush(&mut lib, &tax, true, &mut d).unwrap();
        assert!(
            lib.recovered_from_backup,
            "only a library.json save clears it"
        );
        d.touch(Instant::now(), true, false);
        flush(&mut lib, &tax, true, &mut d).unwrap();
        assert!(!lib.recovered_from_backup);
    }
}
