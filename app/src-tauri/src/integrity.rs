//! Plan 6 Task 2: what a library open checks on disk. The startup `.tmp` sweep, the existence
//! report (orphans, missing originals and thumbnails, a damaged taxonomy backup), the
//! thumbnail rebuild, orphan recovery and the on-demand hash check.
//!
//! The sweep runs under the import gate (and, in `open_library`, the state lock): every library
//! writer is excluded by one of the two, and Plan 5's indexer file is skipped by name.

use crate::decode::{self, Decoded};
use crate::edit::Field;
use crate::import::{MAX_BYTES, Skip, capped, ext_of, now_iso, on_card, write_thumbs};
use crate::library::{Library, image_path_in, images_dir, thumb_path_in};
use crate::model::Reference;
use crate::pending;
use crate::previews;
use crate::taxonomy::Taxonomy;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// Plan 5's indexer writes this while it runs; `write_atomic` clears its own leftover.
const INDEXER_TMP: &str = "embeddings.bin.tmp";

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityReport {
    /// Removed.
    pub swept_tmp: Vec<PathBuf>,
    /// Reference ids whose `images/<file>` is gone. Never deleted from library.json.
    pub missing_originals: Vec<String>,
    /// Reference ids with an original but a missing thumbnail: rebuilt after the open (B3).
    pub missing_thumbs: Vec<String>,
    /// `images/<hash>.<ext>` files no reference points to.
    pub orphans: Vec<PathBuf>,
    /// `taxonomy.bak.json` is there but does not load or validate. Reported, never deleted.
    pub taxonomy_backup_invalid: bool,
}

impl IntegrityReport {
    /// Anything the artist should hear about, or the rebuild should do.
    pub fn found_anything(&self) -> bool {
        !self.swept_tmp.is_empty()
            || !self.missing_originals.is_empty()
            || !self.missing_thumbs.is_empty()
            || !self.orphans.is_empty()
            || self.taxonomy_backup_invalid
    }
}

fn is_tmp(name: &str) -> bool {
    name != INDEXER_TMP && (name.ends_with(".tmp") || name.starts_with(".tmp"))
}

/// Removes crash leftovers in the root, `images/`, `thumbs/256/` and `thumbs/1024/` (not
/// recursive, files only): names ending ".tmp" or starting ".tmp", except `embeddings.bin.tmp`.
pub fn sweep_tmp(root: &Path) -> Vec<PathBuf> {
    let mut swept = vec![];
    for dir in [
        root.to_path_buf(),
        images_dir(root),
        root.join("thumbs/256"),
        root.join("thumbs/1024"),
    ] {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let is_file = e.file_type().is_ok_and(|t| t.is_file());
            if is_file && is_tmp(&e.file_name().to_string_lossy()) {
                let path = e.path();
                match fs::remove_file(&path) {
                    Ok(()) => swept.push(path),
                    Err(err) => eprintln!("Couldn't remove {}: {err}", path.display()),
                }
            }
        }
    }
    swept
}

/// A plain file with something in it: a power cut can leave an empty one.
fn whole(m: fs::Metadata) -> bool {
    m.is_file() && m.len() > 0
}

/// True when both thumbnails of `hash` exist (the rebuild skips those).
pub fn has_thumbs(root: &Path, hash: &str) -> bool {
    [256, 1024]
        .iter()
        .all(|&s| thumb_path_in(root, hash, s).is_ok_and(|p| fs::metadata(p).is_ok_and(whole)))
}

/// What is in the library's picture folders, from one listing of each: asking the system about
/// 10,000 pictures one by one takes many seconds. A name that is not listed, or is not a plain
/// file (a link), is still asked for by its path.
pub struct Files<'a> {
    root: &'a Path,
    /// Name, and whether it is a plain file with something in it.
    images: HashMap<String, bool>,
    thumbs: [HashMap<String, bool>; 2],
}

impl Files<'_> {
    pub fn list(root: &Path) -> Files<'_> {
        let list = |dir: PathBuf| {
            let entries = fs::read_dir(dir).into_iter().flatten().flatten();
            let name = |e: &fs::DirEntry| e.file_name().to_string_lossy().into_owned();
            entries
                .map(|e| (name(&e), e.metadata().is_ok_and(whole)))
                .collect()
        };
        Files {
            root,
            images: list(images_dir(root)),
            thumbs: ["thumbs/256", "thumbs/1024"].map(|d| list(root.join(d))),
        }
    }

    pub fn has_image(&self, file: &str) -> bool {
        self.images.get(file) == Some(&true)
            || image_path_in(self.root, file).is_ok_and(|p| fs::metadata(p).is_ok_and(whole))
    }

    /// `has_thumbs`, from the listing.
    pub fn has_thumbs(&self, hash: &str) -> bool {
        let name = format!("{hash}.jpg");
        let listed = self.thumbs.iter().all(|t| t.get(&name) == Some(&true));
        listed || has_thumbs(self.root, hash)
    }
}

/// Existence checks only: no hashing, no decoding (the taxonomy backup is parsed and validated).
/// `swept_tmp` is left empty: the caller fills it from `sweep_tmp`.
pub fn check(lib: &Library) -> IntegrityReport {
    check_files(lib, Files::list(&lib.root))
}

/// `check`, once the thumbnails of no picture are gone. For an open: the caller holds the import
/// gate, so no import is about to need them.
pub fn check_and_tidy(lib: &Library) -> IntegrityReport {
    let on_disk = Files::list(&lib.root);
    sweep_thumbs(lib, &on_disk);
    check_files(lib, on_disk)
}

/// A power cut during an import leaves thumbnails whose picture is neither in the library nor in
/// its images folder (S7-1). Only names that Horus writes.
fn sweep_thumbs(lib: &Library, on_disk: &Files) {
    let trashed = lib.data.trash.iter().map(|t| &t.reference);
    let all = lib.data.references.iter().chain(trashed);
    let mut used: HashSet<&str> = all.map(|r| r.hash.as_str()).collect();
    used.extend(on_disk.images.keys().filter_map(|n| n.split('.').next()));
    // A link in their place can lead to another library's pictures, which have such names too.
    let own = |dir: &Path| fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir());
    let thumbs = lib.root.join("thumbs");
    for (size, names) in [256, 1024].into_iter().zip(&on_disk.thumbs) {
        if !own(&thumbs) || !own(&thumbs.join(size.to_string())) {
            continue;
        }
        let hashes = names.keys().filter_map(|n| n.strip_suffix(".jpg"));
        for hash in hashes.filter(|h| !used.contains(h)) {
            if let Ok(path) = thumb_path_in(&lib.root, hash, size)
                && let Err(e) = fs::remove_file(&path)
            {
                eprintln!("Couldn't remove {}: {e}", path.display());
            }
        }
    }
}

fn check_files(lib: &Library, on_disk: Files) -> IntegrityReport {
    let root = &lib.root;
    let mut r = IntegrityReport::default();
    let mut known = HashSet::new();
    // A trashed picture shows its thumbnail in the Trash, but its file is not called lost.
    let live = lib.data.references.iter().map(|r| (r, true));
    let trash = lib.data.trash.iter().map(|t| (&t.reference, false));
    for (reference, live) in live.chain(trash) {
        known.insert(reference.file.as_str());
        // A name Horus did not write is hidden from the window already (commands::visible).
        if image_path_in(root, &reference.file).is_err() {
            continue;
        }
        if !on_disk.has_image(&reference.file) {
            if live {
                r.missing_originals.push(reference.id.clone());
            }
        } else if thumb_path_in(root, &reference.hash, 256).is_ok()
            && !on_disk.has_thumbs(&reference.hash)
        {
            r.missing_thumbs.push(reference.id.clone());
        }
    }
    let trashed = lib.data.trash.iter().map(|t| &t.reference);
    // A hash a reference already has, or a second file of one hash (another extension), is no
    // orphan to add: one reference per hash. Sorted first, so the kept file is stable.
    // Only files newer than library.json count (controller ruling): a crash leaves an image
    // written after the last save, while an undone import's image is older than the undo's
    // save, so it is not offered back on every open. An import in progress lists what it has
    // stored, and those count whatever their date: an edit may have saved library.json since.
    // A library opened from its backup lost the saves after it, and with them every import
    // since: then the date says nothing.
    let saved = fs::metadata(lib.root.join("library.json"))
        .and_then(|m| m.modified())
        .ok();
    let newer = |p: &Path| {
        lib.recovered_from_backup
            || saved.is_none_or(|t| {
                fs::metadata(p)
                    .and_then(|m| m.modified())
                    .is_ok_and(|m| m > t)
            })
    };
    let unfinished: HashSet<String> = pending::read(root).into_iter().map(|e| e.hash).collect();
    let all = lib.data.references.iter().chain(trashed);
    let mut hashes: HashSet<String> = all.map(|x| x.hash.clone()).collect();
    let mut files: Vec<String> = on_disk
        .images
        .into_keys()
        .filter(|name| !known.contains(name.as_str()))
        .collect();
    files.sort();
    for name in files {
        let Ok(path) = image_path_in(root, &name) else {
            continue;
        };
        let hash = name.split('.').next().unwrap_or_default();
        if path.is_file()
            && (unfinished.contains(hash) || newer(&path))
            && hashes.insert(hash.to_string())
        {
            r.orphans.push(path);
        }
    }
    let bak = root.join("taxonomy.bak.json");
    if bak.exists() {
        r.taxonomy_backup_invalid = Taxonomy::load(&bak).map_or(true, |t| t.validate().is_err());
    }
    r
}

/// Decodes the original `file` and writes both thumbnails of `hash`. The caller notes it as done.
pub fn rebuild_thumbs(root: &Path, hash: &str, file: &str) -> Result<Decoded, RebuildError> {
    let bad = |e: String| RebuildError::Decode(e);
    let path = image_path_in(root, file).map_err(|e| bad(e.to_string()))?;
    // Read here, not by `decode_srgb`: only what the decoder says is final.
    if fs::metadata(&path).map_err(RebuildError::Io)?.len() > MAX_BYTES {
        return Err(bad("the file is too large".into()));
    }
    let bytes = fs::read(&path).map_err(RebuildError::Io)?;
    let d = decode::decode(bytes, &ext_of(&path)).map_err(|e| match e {
        Skip::Unreadable(why) if decode::may_work_later(&why) => {
            RebuildError::Io(io::Error::other(why))
        }
        e => bad(format!("{e:?}")),
    })?;
    write_thumbs(root, hash, &on_card(&d.rgba)).map_err(RebuildError::Io)?;
    Ok(d)
}

/// A file that does not decode never will; a read or a write may work next time.
#[derive(Debug)]
pub enum RebuildError {
    Decode(String),
    Io(io::Error),
}

/// An orphan as a new Inbox reference: its hash from the file name, its size from a decode,
/// and its thumbnails written again: a crashed older version may have made the ones there are.
/// Its name and the rest come from the import that stored it (`pending`), if it left a list.
pub fn recovered_reference(
    root: &Path,
    orphan: &Path,
    pending: &[pending::Entry],
) -> Result<Reference, RebuildError> {
    let file = orphan.file_name().unwrap_or_default();
    let file = file.to_string_lossy().into_owned();
    let hash = file.split('.').next().unwrap_or_default().to_string();
    let decoded = rebuild_thumbs(root, &hash, &file)?;
    previews::record(root, &hash, &previews::pixel_hash(&decoded));
    let from = pending.iter().find(|e| e.hash == hash).cloned();
    let from = from.unwrap_or_else(|| pending::Entry::nameless(&hash));
    Ok(Reference {
        id: hash.clone(),
        title: from.title,
        creator: capped(Field::Creator, decoded.meta.creator),
        year: decoded.meta.year,
        source_url: from.source_url,
        credit: capped(Field::Credit, decoded.meta.copyright),
        note: from.note,
        file,
        hash,
        width: decoded.width,
        height: decoded.height,
        added_at: now_iso(),
        folder: from.folder,
        animated: decoded.animated,
        tags: vec![],
    })
}

pub(crate) fn blake3_of(path: &Path, cancel: &AtomicBool) -> io::Result<Option<String>> {
    let mut f = fs::File::open(path)?;
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        match f.read(&mut buf) {
            Ok(0) => return Ok(Some(h.finalize().to_hex().to_string())),
            Ok(n) => {
                h.update(&buf[..n]);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Verified {
    /// Ids whose original's BLAKE3 is not its hash.
    pub changed: Vec<String>,
    /// Ids whose original is not there or can't be read.
    pub missing: Vec<String>,
    /// How many were looked at.
    pub checked: usize,
}

/// On demand (Task 4's menu): looks at every original, calling `on(done, total)` after each.
/// `cancel` stops it early.
pub fn verify_with(
    lib: &Library,
    cancel: &AtomicBool,
    on: &mut dyn FnMut(usize, usize),
) -> Verified {
    let total = lib.data.references.len();
    let mut v = Verified::default();
    for r in &lib.data.references {
        if cancel.load(Ordering::SeqCst) {
            return v;
        }
        if let Ok(path) = image_path_in(&lib.root, &r.file) {
            match blake3_of(&path, cancel) {
                Ok(Some(h)) if h == r.hash => {}
                Ok(Some(_)) => v.changed.push(r.id.clone()),
                Ok(None) => return v,
                Err(_) => v.missing.push(r.id.clone()),
            }
        }
        v.checked += 1;
        on(v.checked, total);
    }
    v
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::import;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Duration;

    /// Library roots whose thumbnail writes sleep with the `.tmp` on disk, before the rename
    /// (`import::write_thumb`): a slow rebuild for the command tests. Per thumbnail size.
    pub(crate) static SLOW: Mutex<Vec<(PathBuf, Duration)>> = Mutex::new(vec![]);

    pub(crate) fn slow(thumb: &Path) {
        let d = SLOW
            .lock()
            .unwrap()
            .iter()
            .find(|(r, _)| thumb.starts_with(r))
            .map(|x| x.1);
        if let Some(d) = d {
            std::thread::sleep(d);
        }
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    /// `fs::copy` keeps the source's mtime (on Windows): make a planted file newer than the
    /// library's last save, as a crash leftover is.
    pub(crate) fn touch(p: &Path) {
        let now = std::time::SystemTime::now();
        fs::OpenOptions::new()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(now)
            .unwrap();
    }

    fn seed() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/taxonomy.json")
    }

    /// A saved library holding the given fixtures.
    fn library(names: &[&str]) -> (tempfile::TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let mut lib = Library::create(&dir.path().join("lib"), &seed()).unwrap();
        let paths: Vec<PathBuf> = names.iter().map(|n| fixture(n)).collect();
        let out = import::import_paths(&lib.root, &HashMap::new(), &paths);
        lib.data.references.extend(out.references);
        lib.save().unwrap();
        (dir, lib)
    }

    #[test]
    fn sweep_removes_only_tmp() {
        let (_d, lib) = library(&["small.jpg"]);
        let root = &lib.root;
        let r = &lib.data.references[0];
        let planted = [
            images_dir(root).join(".tmpAb12"),
            images_dir(root).join("x.jpg.tmp"),
            root.join("thumbs/256/.tmpZ"),
            root.join("library.json.tmp"),
        ];
        for p in &planted {
            fs::write(p, b"x").unwrap();
        }
        fs::write(root.join("library.bak.json"), b"{}").unwrap();
        fs::copy(seed(), root.join("taxonomy.bak.json")).unwrap();
        let mut swept = sweep_tmp(root);
        swept.sort();
        let mut want = planted.to_vec();
        want.sort();
        assert_eq!(swept, want);
        assert!(planted.iter().all(|p| !p.exists()));
        assert!(image_path_in(root, &r.file).unwrap().exists());
        assert!(root.join("library.bak.json").exists());
        assert!(root.join("taxonomy.bak.json").exists());
        assert!(root.join("library.json").exists());
    }

    #[test]
    fn sweep_skips_embeddings_tmp() {
        let (_d, lib) = library(&[]);
        let tmp = lib.root.join(INDEXER_TMP);
        fs::write(&tmp, b"x").unwrap();
        assert!(sweep_tmp(&lib.root).is_empty());
        assert!(tmp.exists());
    }

    #[test]
    fn check_validates_taxonomy_backup() {
        let (_d, lib) = library(&[]);
        assert!(!check(&lib).taxonomy_backup_invalid, "no backup");
        let bak = lib.root.join("taxonomy.bak.json");
        fs::copy(seed(), &bak).unwrap();
        assert!(!check(&lib).taxonomy_backup_invalid, "a valid backup");
        fs::write(&bak, b"{").unwrap();
        assert!(check(&lib).taxonomy_backup_invalid);
        sweep_tmp(&lib.root);
        assert_eq!(fs::read(&bak).unwrap(), b"{", "never deleted or changed");
    }

    #[test]
    fn check_finds_orphan_and_missing() {
        let (_d, lib) = library(&["small.jpg", "p3_red.png"]);
        let before = fs::read(lib.root.join("library.json")).unwrap();
        let gone = &lib.data.references[1];
        fs::remove_file(image_path_in(&lib.root, &gone.file).unwrap()).unwrap();
        let orphan = images_dir(&lib.root).join(format!("{}.png", "ab".repeat(32)));
        fs::copy(fixture("p3_red.png"), &orphan).unwrap();
        touch(&orphan);
        fs::write(images_dir(&lib.root).join("notes.txt"), b"not ours").unwrap();
        let r = check(&lib);
        assert_eq!(r.missing_originals, vec![gone.id.clone()]);
        assert_eq!(r.orphans, vec![orphan]);
        assert!(r.missing_thumbs.is_empty(), "{r:?}");
        assert_eq!(fs::read(lib.root.join("library.json")).unwrap(), before);
    }

    #[test]
    fn an_open_removes_the_thumbnails_of_no_picture() {
        let (_d, lib) = library(&["small.jpg"]);
        let known = &lib.data.references[0].hash;
        let [spare, orphan] = ["ab", "cd"].map(|x| x.repeat(32));
        let image = images_dir(&lib.root).join(format!("{orphan}.png"));
        fs::copy(fixture("p3_red.png"), &image).unwrap(); // to be offered back: its thumbnails stay
        let thumb = |hash: &str, size| thumb_path_in(&lib.root, hash, size).unwrap();
        for size in [256, 1024] {
            for hash in [&spare, &orphan] {
                fs::copy(thumb(known, size), thumb(hash, size)).unwrap();
            }
        }
        let other = lib.root.join("thumbs/256/notes.jpg");
        fs::write(&other, b"not ours").unwrap();
        check(&lib);
        assert!(thumb(&spare, 256).exists(), "check only looks");
        check_and_tidy(&lib);
        for size in [256, 1024] {
            assert!(!thumb(&spare, size).exists());
            assert!(thumb(&orphan, size).exists() && thumb(known, size).exists());
        }
        assert!(other.exists());
    }

    /// A folder that is another one: a junction, or a symbolic link.
    fn link(at: &Path, to: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, at).unwrap();
        #[cfg(windows)]
        {
            let at: PathBuf = at.components().collect(); // mklink takes a "/256" for a switch
            let mut cmd = std::process::Command::new("cmd");
            let made = cmd.args(["/C", "mklink", "/J"]).arg(at).arg(to).output();
            assert!(made.unwrap().status.success());
        }
    }

    #[test]
    fn an_open_removes_nothing_through_a_linked_folder() {
        let (_other, other) = library(&["small.jpg"]);
        let theirs = images_dir(&other.root).join(&other.data.references[0].file);
        for linked in ["thumbs", "thumbs/256"] {
            let (_d, lib) = library(&[]);
            let at = lib.root.join(linked);
            let _ = fs::remove_dir_all(&at);
            let to = match linked {
                "thumbs" => {
                    // Another library's folder of pictures, called 256 there.
                    let to = other.root.join("sizes");
                    fs::create_dir_all(&to).unwrap();
                    link(&to.join("256"), &images_dir(&other.root));
                    to
                }
                _ => images_dir(&other.root),
            };
            link(&at, &to);
            check_and_tidy(&lib);
            assert!(theirs.exists(), "through {linked}");
        }
    }

    #[test]
    fn one_orphan_per_hash() {
        let (_d, lib) = library(&["small.jpg"]);
        let known = &lib.data.references[0].hash;
        let dup = images_dir(&lib.root).join(format!("{known}.png"));
        fs::copy(fixture("p3_red.png"), &dup).unwrap();
        touch(&dup);
        let h = "ab".repeat(32);
        let (jpg, png) = (
            images_dir(&lib.root).join(format!("{h}.jpg")),
            images_dir(&lib.root).join(format!("{h}.png")),
        );
        fs::copy(fixture("small.jpg"), &jpg).unwrap();
        fs::copy(fixture("p3_red.png"), &png).unwrap();
        touch(&jpg);
        touch(&png);
        assert_eq!(
            check(&lib).orphans,
            vec![jpg],
            "a known hash and a second extension are skipped"
        );
    }

    #[test]
    fn only_orphans_newer_than_the_save_count() {
        let (_d, lib) = library(&[]);
        let old = images_dir(&lib.root).join(format!("{}.jpg", "aa".repeat(32)));
        fs::copy(fixture("small.jpg"), &old).unwrap();
        let past = std::time::SystemTime::now() - Duration::from_secs(60);
        fs::OpenOptions::new()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(past)
            .unwrap();
        assert!(
            check(&lib).orphans.is_empty(),
            "older than library.json: an undone import"
        );
        touch(&old);
        assert_eq!(check(&lib).orphans, vec![old], "newer: a crash leftover");
    }

    #[test]
    fn an_unfinished_import_is_offered_back_whole_with_its_names() {
        // e2, e3: an edit saved library.json in the middle of the import, then the app died.
        let (_d, lib) = library(&[]);
        let mut intake = import::Intake {
            folder: Some("Canyon/dusk".into()),
            note: Some("scouting".into()),
            source_url: Some("https://example.org".into()),
            pending: Some(pending::Pending::open(&lib.root)),
            ..Default::default()
        };
        let paths = ["small.jpg", "p3_red.png"].map(fixture);
        let go = &mut |_, _| true;
        import::import_paths_with(&lib.root, &HashMap::new(), &paths, &mut intake, go);
        std::thread::sleep(Duration::from_millis(20));
        lib.save().unwrap(); // newer than both images
        pending::settle(&lib.root, &lib.data); // the next open
        let orphans = check(&lib).orphans;
        assert_eq!(orphans.len(), 2);
        let names = pending::read(&lib.root);
        let mut back: Vec<Reference> = orphans
            .iter()
            .map(|p| recovered_reference(&lib.root, p, &names).unwrap())
            .collect();
        back.sort_by(|a, b| a.title.cmp(&b.title));
        assert_eq!(
            (back[0].title.as_str(), back[1].title.as_str()),
            ("p3_red", "small")
        );
        for r in &back {
            assert_eq!(r.folder.as_deref(), Some("Canyon/dusk"));
            assert_eq!(r.note.as_deref(), Some("scouting"));
            assert_eq!(r.source_url.as_deref(), Some("https://example.org"));
        }
        // Once they are in the library the list is gone, so an undo is not offered back.
        let mut saved = lib.data.clone();
        saved.references = back;
        pending::settle(&lib.root, &saved);
        assert!(!lib.root.join("imports.pending.json").exists());
        assert!(check(&lib).orphans.is_empty());
    }

    #[test]
    fn a_trashed_picture_is_no_orphan() {
        let (_d, mut lib) = library(&["small.jpg"]);
        let id = lib.data.references[0].id.clone();
        let mut tax = Taxonomy::load(&seed()).unwrap();
        let e = crate::edit::to_trash(&lib.data, &[id], "").unwrap();
        crate::edit::apply(&mut lib.data, &mut tax, e).unwrap();
        lib.save().unwrap();
        touch(&images_dir(&lib.root).join(&lib.data.trash[0].reference.file));
        assert!(!check(&lib).found_anything());
    }

    #[test]
    fn check_lists_missing_thumb() {
        let (_d, lib) = library(&["small.jpg"]);
        let r = &lib.data.references[0];
        let thumb = thumb_path_in(&lib.root, &r.hash, 256).unwrap();
        fs::remove_file(&thumb).unwrap();
        let report = check(&lib);
        assert_eq!(report.missing_thumbs, vec![r.id.clone()]);
        assert!(report.found_anything());
        rebuild_thumbs(&lib.root, &r.hash, &r.file).unwrap();
        assert!(thumb.exists());
        assert!(check(&lib).missing_thumbs.is_empty());
        // What a power cut leaves is no thumbnail, and no picture.
        fs::write(&thumb, b"").unwrap();
        assert_eq!(check(&lib).missing_thumbs, vec![r.id.clone()]);
        fs::write(image_path_in(&lib.root, &r.file).unwrap(), b"").unwrap();
        assert_eq!(check(&lib).missing_originals, vec![r.id.clone()]);
    }

    #[test]
    fn check_lists_a_trashed_pictures_missing_thumb() {
        let (_d, mut lib) = library(&["small.jpg"]);
        let r = lib.data.references[0].clone();
        let mut tax = Taxonomy::load(&lib.root.join("taxonomy.json")).unwrap();
        let e = crate::edit::to_trash(&lib.data, std::slice::from_ref(&r.id), "").unwrap();
        crate::edit::apply(&mut lib.data, &mut tax, e).unwrap();
        fs::remove_file(thumb_path_in(&lib.root, &r.hash, 256).unwrap()).unwrap();
        assert_eq!(check(&lib).missing_thumbs, vec![r.id.clone()]);
        fs::remove_file(images_dir(&lib.root).join(&r.file)).unwrap();
        assert!(check(&lib).missing_originals.is_empty(), "not called lost");
    }

    #[test]
    fn a_failed_rebuild_leaves_the_previews_there_were() {
        let (_d, lib) = library(&["small.jpg"]);
        let r = &lib.data.references[0];
        let thumb = |size| thumb_path_in(&lib.root, &r.hash, size).unwrap();
        let blocked = thumb(1024).with_extension("jpg.tmp");
        fs::create_dir(&blocked).unwrap();
        assert!(rebuild_thumbs(&lib.root, &r.hash, &r.file).is_err());
        assert!(has_thumbs(&lib.root, &r.hash));
        // Of a new picture nothing is left behind.
        fs::remove_file(thumb(256)).unwrap();
        fs::remove_file(thumb(1024)).unwrap();
        assert!(rebuild_thumbs(&lib.root, &r.hash, &r.file).is_err());
        assert!(!thumb(256).exists());
    }

    #[test]
    fn only_what_the_decoder_says_is_final() {
        let (_d, lib) = library(&["small.jpg"]);
        let r = &lib.data.references[0];
        let file = images_dir(&lib.root).join(&r.file);
        let again = || rebuild_thumbs(&lib.root, &r.hash, &r.file);
        fs::write(&file, b"broken").unwrap();
        assert!(matches!(again(), Err(RebuildError::Decode(_))));
        fs::remove_file(&file).unwrap();
        assert!(matches!(again(), Err(RebuildError::Io(_))));
    }

    #[test]
    fn a_recovered_picture_gets_new_previews() {
        // The crashed version may have made them the old way.
        let (_d, lib) = library(&[]);
        let hash = "ab".repeat(32);
        let orphan = images_dir(&lib.root).join(format!("{hash}.jpg"));
        fs::copy(fixture("small.jpg"), &orphan).unwrap();
        for size in [256, 1024] {
            fs::write(thumb_path_in(&lib.root, &hash, size).unwrap(), b"old").unwrap();
        }
        fs::remove_file(lib.root.join("thumbs/version")).unwrap();
        recovered_reference(&lib.root, &orphan, &[]).unwrap();
        let made = image::image_dimensions(thumb_path_in(&lib.root, &hash, 256).unwrap());
        assert_eq!(made.unwrap(), (64, 48));
        assert!(previews::done(&lib.root).contains(&hash));
    }

    #[test]
    fn after_a_backup_older_images_are_offered_too() {
        // The saves since the backup are lost, and the imports in them.
        let (_d, mut lib) = library(&[]);
        let old = images_dir(&lib.root).join(format!("{}.jpg", "aa".repeat(32)));
        fs::copy(fixture("small.jpg"), &old).unwrap();
        let past = std::time::SystemTime::now() - Duration::from_secs(60);
        let f = fs::OpenOptions::new().write(true).open(&old).unwrap();
        f.set_modified(past).unwrap();
        assert!(check(&lib).orphans.is_empty());
        lib.recovered_from_backup = true;
        assert_eq!(check(&lib).orphans, vec![old]);
    }

    #[test]
    fn clean_library_reports_nothing() {
        let (_d, lib) = library(&["small.jpg"]);
        assert!(!check(&lib).found_anything());
    }

    #[test]
    fn recovered_reference_from_orphan() {
        let (_d, lib) = library(&[]);
        let hash = "cd".repeat(32);
        let orphan = images_dir(&lib.root).join(format!("{hash}.jpg"));
        fs::copy(fixture("small.jpg"), &orphan).unwrap();
        let r = recovered_reference(&lib.root, &orphan, &[]).unwrap();
        assert_eq!(r.title, "Recovered image cdcdcdcd");
        assert_eq!(
            (r.id.as_str(), r.hash.as_str()),
            (hash.as_str(), hash.as_str())
        );
        assert!(r.width > 0 && r.height > 0);
        assert!(has_thumbs(&lib.root, &hash), "its thumbnails are written");
        let junk = images_dir(&lib.root).join(format!("{}.png", "ef".repeat(32)));
        fs::write(&junk, b"not an image").unwrap();
        assert!(recovered_reference(&lib.root, &junk, &[]).is_err());
    }

    #[test]
    fn verify_with_reports_progress_and_stops_on_cancel() {
        let (_d, lib) = library(&["small.jpg", "p3_red.png", "rotated.jpg"]);
        let cancel = AtomicBool::new(false);
        let mut seen = vec![];
        let v = verify_with(&lib, &cancel, &mut |d, t| {
            seen.push((d, t));
            if d == 1 {
                cancel.store(true, Ordering::SeqCst); // Cancel pressed after the first file
            }
        });
        assert!(v.changed.is_empty());
        assert_eq!(v.checked, 1);
        assert_eq!(seen, vec![(1, 3)]);
        let go = AtomicBool::new(false);
        assert_eq!(verify_with(&lib, &go, &mut |_, _| {}).checked, 3);
    }

    #[test]
    fn verify_tells_changed_files_from_missing_ones() {
        let (_d, lib) = library(&["small.jpg", "p3_red.png"]);
        let verify = |stop| verify_with(&lib, &AtomicBool::new(stop), &mut |_, _| {});
        let fine = Verified {
            checked: 2,
            ..Verified::default()
        };
        assert_eq!(verify(false), fine);
        let bad = &lib.data.references[0];
        let path = image_path_in(&lib.root, &bad.file).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        let mid = bytes.len() / 2;
        bytes[mid] ^= 0xff;
        fs::write(&path, bytes).unwrap();
        let gone = &lib.data.references[1];
        fs::remove_file(image_path_in(&lib.root, &gone.file).unwrap()).unwrap();
        let both = Verified {
            changed: vec![bad.id.clone()],
            missing: vec![gone.id.clone()],
            checked: 2,
        };
        assert_eq!(verify(false), both);
        let none = Verified::default();
        assert_eq!(verify(true), none, "cancelled before the first file");
    }
}
