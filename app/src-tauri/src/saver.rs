//! Debounced saves (SPEC §6.8, Plan 2 decision B3). Tag and technique edits mark the library
//! or the taxonomy dirty; the saver thread (`commands::start_saver`) writes them after a quiet
//! spell.
//! Imports save at once and call `clear_library`.

use crate::commands::library_error;
use crate::library::{self, Library, LibraryError, Writer};
use crate::taxonomy::Taxonomy;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const SAVE_DEBOUNCE_MS: u64 = 500;
/// Tagging at speed leaves no quiet spell: then the save comes this long after the first edit.
const LONGEST_WAIT: Duration = Duration::from_secs(3);

/// What is waiting to be saved, and since when. Pure: the caller passes the clock.
pub struct Debounce {
    delay: Duration,
    /// The first edit since the last save, and the newest.
    touched: Option<(Instant, Instant)>,
    dirty_library: bool,
    dirty_taxonomy: bool,
    /// The last flush failed: wait for the next edit instead of retrying in a loop.
    failed: bool,
    /// A background save took the library's edits and has not got them on disk (yet).
    writing: Arc<AtomicBool>,
}

impl Debounce {
    pub fn new(delay: Duration) -> Debounce {
        Debounce {
            delay,
            touched: None,
            dirty_library: false,
            dirty_taxonomy: false,
            failed: false,
            writing: Arc::default(),
        }
    }

    /// An edit happened. Also clears `failed`, so a new edit retries a failed save.
    pub fn touch(&mut self, now: Instant, library: bool, taxonomy: bool) {
        let first = self.touched.filter(|_| self.waiting());
        self.touched = Some((first.map_or(now, |(first, _)| first), now));
        self.dirty_library |= library;
        self.dirty_taxonomy |= taxonomy;
        self.failed = false;
    }

    fn waiting(&self) -> bool {
        (self.dirty_library || self.dirty_taxonomy) && !self.failed
    }

    pub fn due(&self, now: Instant) -> bool {
        self.deadline().is_some_and(|d| now >= d)
    }

    /// When `due` turns true, for the saver thread's `Condvar` timeout. `None` when idle.
    pub fn deadline(&self) -> Option<Instant> {
        let (first, last) = self.touched.filter(|_| self.waiting())?;
        Some((last + self.delay).min(first + LONGEST_WAIT))
    }

    /// Returns and clears the dirty flags, as `(library, taxonomy)`.
    pub fn take(&mut self) -> (bool, bool) {
        let flags = (self.dirty_library, self.dirty_taxonomy);
        self.dirty_library = false;
        self.dirty_taxonomy = false;
        flags
    }

    /// Re-marks what a failed save did not write, and holds until the next `touch`.
    pub fn restore(&mut self, library: bool, taxonomy: bool) {
        self.dirty_library |= library;
        self.dirty_taxonomy |= taxonomy;
        self.failed = true;
    }

    /// Waits for a background save that is under way, and takes back what it could not save.
    fn settle(&mut self) {
        drop(library::writer());
        self.dirty_library |= self.writing.swap(false, Ordering::SeqCst);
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
/// can only leave an unused technique behind. After a removal (a delete or a re-key, R16) no
/// order is safe: a failed library.json save, or "Quit without saving", can leave tags on disk
/// naming a technique or branch taxonomy.json no longer has. Plan 3 accepts these dangling ids:
/// they are kept (SPEC §9), the UI shows the id and a neutral ink, and Plan 6's integrity check
/// reports them. Never writes
/// taxonomy.json when `!tax_writable` (the read-only seed fallback). On `Err` the unsaved parts
/// stay dirty, and `d` waits for the next edit. Errors are worded as `library_error` words them.
pub fn flush(
    lib: &mut Library,
    tax: &Taxonomy,
    tax_writable: bool,
    d: &mut Debounce,
) -> Result<(), String> {
    d.settle();
    if flush_taxonomy(lib, tax, tax_writable, d)? {
        if let Err(e) = lib.save() {
            d.restore(true, false);
            return Err(library_error(e));
        }
        // library.json is good again, so the "opened from the backup" warning no longer applies.
        lib.recovered_from_backup = false;
    }
    Ok(())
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
        && let Err(e) = tax.save(&lib.root.join("taxonomy.json"))
    {
        d.restore(library, true);
        return Err(library_error(match lib.root.is_dir() {
            true => LibraryError::Io(e),
            false => LibraryError::Gone(lib.root.clone()),
        }));
    }
    Ok(library)
}

/// library.json as it was when the save began, to be written with the state lock free: at
/// 10,000 pictures that takes half a second, and every click would wait for it.
pub struct Write {
    writer: Writer,
    root: PathBuf,
    json: Vec<u8>,
    writing: Arc<AtomicBool>,
}

/// `flush`, up to the writing of library.json. Until `Write::run` has succeeded, `flush` and
/// `library_dirty` wait for it and count the edits as unsaved, so a close, an import or another
/// library never misses them.
pub fn begin(
    lib: &Library,
    tax: &Taxonomy,
    tax_writable: bool,
    d: &mut Debounce,
) -> Result<Option<Write>, String> {
    d.settle();
    if !flush_taxonomy(lib, tax, tax_writable, d)? {
        return Ok(None);
    }
    let writer = library::writer();
    let json = lib.json().map_err(|e| {
        d.restore(true, false);
        library_error(e)
    })?;
    d.writing.store(true, Ordering::SeqCst);
    Ok(Some(Write {
        writer,
        root: lib.root.clone(),
        json,
        writing: d.writing.clone(),
    }))
}

impl Write {
    pub fn run(self) -> Result<(), String> {
        library::write(&self.writer, &self.root, &self.json).map_err(library_error)?;
        self.writing.store(false, Ordering::SeqCst); // before the writer is let go
        Ok(())
    }
}

/// After a failed `Write::run`, under the state lock again. `false` when a later flush has saved
/// those edits. An edit made during the write still saves in its time, and these with it.
pub fn failed(d: &mut Debounce) -> bool {
    if d.writing.swap(false, Ordering::SeqCst) {
        let newer = d.deadline().is_some();
        d.restore(true, false);
        d.failed = !newer;
    }
    d.dirty_library
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Library;
    use crate::taxonomy::Taxonomy;
    use std::fs;
    use std::path::{Path, PathBuf};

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
    fn failed_flush_waits_for_touch() {
        let t0 = Instant::now();
        let mut d = Debounce::new(500 * MS);
        d.touch(t0, true, false);
        let (l, t) = d.take();
        d.restore(l, t);
        assert!(!d.due(t0 + 1_000_000 * MS), "a failed save must not spin");
        assert_eq!(d.deadline(), None);
        d.touch(t0 + 2_000 * MS, false, false);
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
        // Seen to by the saver itself: held until the next edit, not lost.
        fs::create_dir(&blocked).unwrap();
        d.touch(Instant::now(), true, false);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        assert!(write.run().is_err());
        assert!(failed(&mut d));
        assert_eq!(d.deadline(), None);
        // An edit during the write that fails is a new edit: it tries again.
        d.touch(Instant::now(), true, false);
        let write = begin(&lib, &tax, true, &mut d).unwrap().unwrap();
        d.touch(Instant::now(), true, false);
        assert!(write.run().is_err());
        assert!(failed(&mut d));
        assert!(d.deadline().is_some());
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
        assert!(!d.due(t0 + 10_000 * MS)); // held until the next touch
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
