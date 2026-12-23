//! `imports.pending.json`: the images an unfinished import has stored, with their names. Written
//! before each image file and settled once library.json holds the references, so a crash loses
//! neither a picture nor its name, whatever was saved meanwhile (file dates alone can't tell).
//! One line for each picture; a file from before that is one JSON list, which is read as well.
//! `load` and `store` keep any other such list beside library.json, whole.

use crate::library::{images_dir, write_atomic};
use crate::model::{LibraryData, Reference};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const FILE: &str = "imports.pending.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub hash: String,
    pub title: String,
    pub folder: Option<String>,
    pub note: Option<String>,
    pub source_url: Option<String>,
}

impl Entry {
    /// For a picture whose import is not known.
    pub fn nameless(hash: &str) -> Entry {
        Entry {
            hash: hash.into(),
            title: format!("Recovered image {}", hash.get(..8).unwrap_or(hash)),
            folder: None,
            note: None,
            source_url: None,
        }
    }
}

pub struct Pending {
    root: PathBuf,
    /// Lines that could not be written yet.
    waiting: String,
}

/// The list in `<root>/<file>`; empty only when there is no such file. One that can't be read
/// (a sync client can hold it for a moment) is an `Err`, and must not be replaced. A damaged
/// one is put aside as `<file>.damaged`, so the next can be written.
pub(crate) fn load<T: DeserializeOwned>(root: &Path, file: &str) -> io::Result<Vec<T>> {
    let path = root.join(file);
    let bytes = match fs::read(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        read => read?,
    };
    serde_json::from_slice(&bytes).or_else(|e| {
        eprintln!("{file} is damaged: {e}");
        fs::rename(&path, root.join(format!("{file}.damaged")))?;
        Ok(vec![])
    })
}

/// Writes the list, or removes the file when it is empty.
pub(crate) fn store<T: Serialize>(root: &Path, file: &str, list: &[T]) -> io::Result<()> {
    let path = root.join(file);
    if !list.is_empty() {
        let bytes = serde_json::to_vec(list).map_err(io::Error::other)?;
        return write_atomic(&path, &bytes);
    }
    match fs::remove_file(&path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// How each line begins; a crash can leave the last one short.
const LINE: &str = r#"{"hash":""#;

/// With a newline first: a line that was cut short never spoils the next one.
fn line(e: &Entry) -> String {
    let json = serde_json::to_string(e).expect("strings only");
    format!("\n{json}")
}

/// What an unfinished import left, the later one of two entries for a picture. As with `load`,
/// a file that can't be read is an `Err`; one that is damaged is copied to `<file>.damaged`,
/// and its good lines go on.
pub(crate) fn unfinished(root: &Path) -> io::Result<Vec<Entry>> {
    let path = root.join(FILE);
    let bytes = match fs::read(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        read => read?,
    };
    let (mut all, mut damaged) = (vec![], false);
    for l in String::from_utf8_lossy(&bytes).lines() {
        if let Ok(e) = serde_json::from_str::<Entry>(l) {
            all.push(e);
        } else if let Ok(mut list) = serde_json::from_str::<Vec<Entry>>(l) {
            all.append(&mut list);
        } else {
            damaged |= !(l.starts_with(LINE) || LINE.starts_with(l));
        }
    }
    let mut seen = HashSet::new();
    all.reverse();
    all.retain(|e| seen.insert(e.hash.clone()));
    all.reverse();
    if damaged {
        eprintln!("{FILE} is damaged");
        fs::copy(&path, root.join(format!("{FILE}.damaged")))?;
        write(root, &all)?;
    }
    Ok(all)
}

/// The whole list, or no file when it is empty.
fn write(root: &Path, list: &[Entry]) -> io::Result<()> {
    if list.is_empty() {
        return store(root, FILE, list);
    }
    let lines: String = list.iter().map(line).collect();
    write_atomic(&root.join(FILE), lines.as_bytes())
}

fn append(root: &Path, lines: &str) -> io::Result<()> {
    let mut f = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(root.join(FILE))?;
    f.write_all(lines.as_bytes())?;
    f.sync_data()
}

/// Lists image files an open found without a reference, so they are offered again whatever is
/// saved meanwhile. Under the import gate, as every writer here.
pub fn offer(root: &Path, orphans: &[PathBuf]) {
    let offered = unfinished(root).and_then(|listed| {
        let listed: HashSet<&str> = listed.iter().map(|e| e.hash.as_str()).collect();
        let names = orphans.iter().filter_map(|p| p.file_stem()?.to_str());
        let new = names.filter(|hash| !listed.contains(hash));
        let lines: String = new.map(|hash| line(&Entry::nameless(hash))).collect();
        if lines.is_empty() {
            return Ok(());
        }
        append(root, &lines)
    });
    if let Err(e) = offered {
        eprintln!("Couldn't update {FILE}: {e}");
    }
}

/// `unfinished`, or empty when it can't be read now.
pub fn read(root: &Path) -> Vec<Entry> {
    unfinished(root).unwrap_or_else(|e| {
        eprintln!("Couldn't read {FILE}: {e}");
        vec![]
    })
}

impl Pending {
    /// Keeps what an earlier import left: those images may still be waiting to be added.
    pub fn open(root: &Path) -> Pending {
        Pending {
            root: root.to_path_buf(),
            waiting: String::new(),
        }
    }

    /// Call before `r`'s image file is put in place. A failure is not the import's: this only
    /// matters after a crash, and the next call writes what is still waiting.
    pub fn add(&mut self, r: &Reference) {
        self.waiting += &line(&Entry {
            hash: r.hash.clone(),
            title: r.title.clone(),
            folder: r.folder.clone(),
            note: r.note.clone(),
            source_url: r.source_url.clone(),
        });
        match append(&self.root, &self.waiting) {
            Ok(()) => self.waiting.clear(),
            Err(e) => eprintln!("Couldn't write {FILE}: {e}"),
        }
    }
}

/// After library.json is saved, and on open: forgets the images the library holds (the Trash
/// included) and those whose file never arrived; removes the list once it is empty. Does
/// nothing when the list or the images can't be read: the next save or open tries again.
pub fn settle(root: &Path, data: &LibraryData) {
    let settled = unfinished(root).and_then(|mut left| {
        if left.is_empty() {
            return Ok(());
        }
        let files = image_hashes(root)?;
        let known = hashes(data);
        left.retain(|e| !known.contains(e.hash.as_str()) && files.contains(&e.hash));
        write(root, &left)
    });
    if let Err(e) = settled {
        eprintln!("Couldn't update {FILE}: {e}");
    }
}

/// Takes files that will never open off the list, or every open would offer them again.
pub fn withdraw(root: &Path, files: &[PathBuf]) {
    if files.is_empty() {
        return;
    }
    let off = unfinished(root).and_then(|mut left| {
        let never = files.iter().filter_map(|p| p.file_stem()?.to_str());
        let never: HashSet<&str> = never.collect();
        left.retain(|e| !never.contains(e.hash.as_str()));
        write(root, &left)
    });
    if let Err(e) = off {
        eprintln!("Couldn't update {FILE}: {e}");
    }
}

/// Of every reference, the Trash included.
fn hashes(data: &LibraryData) -> HashSet<&str> {
    let trashed = data.trash.iter().map(|t| &t.reference);
    let known = data.references.iter().chain(trashed);
    known.map(|r| r.hash.as_str()).collect()
}

fn image_hashes(root: &Path) -> io::Result<HashSet<String>> {
    let mut hashes = HashSet::new();
    for f in fs::read_dir(images_dir(root))? {
        if let Some((hash, _)) = f?.file_name().to_string_lossy().split_once('.') {
            hashes.insert(hash.to_string());
        }
    }
    Ok(hashes)
}

#[cfg(test)]
mod list_tests {
    use super::*;

    fn reference(hash: &str) -> Reference {
        serde_json::from_value(
            serde_json::json!({"id": hash, "title": hash, "file": format!("{hash}.jpg"),
            "hash": hash, "width": 1, "height": 1, "addedAt": "", "tags": []}),
        )
        .unwrap()
    }

    fn names(root: &Path) -> Vec<String> {
        read(root).into_iter().map(|e| e.title).collect()
    }

    #[test]
    fn each_picture_adds_a_line_and_leaves_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let (root, file) = (dir.path(), dir.path().join(FILE));
        let mut p = Pending::open(root);
        p.add(&reference("a"));
        let before = fs::read(&file).unwrap();
        p.add(&reference("b"));
        assert!(fs::read(&file).unwrap().starts_with(&before));
        p.add(&reference("a")); // again: one entry, the later one
        assert_eq!(names(root), ["b", "a"]);
    }

    #[test]
    fn an_older_versions_list_and_a_cut_line_are_understood() {
        let dir = tempfile::tempdir().unwrap();
        let (root, file) = (dir.path(), dir.path().join(FILE));
        let old = r#"[{"hash":"a","title":"a","folder":null,"note":null,"sourceUrl":null}]"#;
        fs::write(&file, old).unwrap();
        assert_eq!(names(root), ["a"]);
        Pending::open(root).add(&reference("b"));
        assert_eq!(names(root), ["a", "b"]);
        // A crash in the middle of a line, and an import after it.
        let mut bytes = fs::read(&file).unwrap();
        bytes.extend(b"\n{\"hash\":\"c\",\"ti");
        fs::write(&file, &bytes).unwrap();
        assert_eq!(names(root), ["a", "b"]);
        Pending::open(root).add(&reference("d"));
        assert_eq!(names(root), ["a", "b", "d"]);
        assert!(!root.join("imports.pending.json.damaged").exists());
    }

    #[test]
    fn a_damaged_list_is_kept_aside_and_the_good_lines_go_on() {
        let dir = tempfile::tempdir().unwrap();
        let (root, file) = (dir.path(), dir.path().join(FILE));
        fs::write(&file, b"\0\0\0 rubbish").unwrap();
        Pending::open(root).add(&reference("a"));
        assert_eq!(names(root), ["a"]);
        let aside = fs::read(root.join("imports.pending.json.damaged")).unwrap();
        assert!(aside.starts_with(b"\0\0\0 rubbish"));
        assert_eq!(names(root), ["a"]);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;

    /// Held open the way a sync client can: nobody else reads it, but it can be replaced.
    fn held(path: &Path) -> fs::File {
        let delete = 4; // FILE_SHARE_DELETE
        fs::OpenOptions::new()
            .read(true)
            .share_mode(delete)
            .open(path)
            .unwrap()
    }

    fn reference(hash: &str) -> Reference {
        serde_json::from_value(
            serde_json::json!({"id": hash, "title": hash, "file": format!("{hash}.jpg"),
            "hash": hash, "width": 1, "height": 1, "addedAt": "", "tags": []}),
        )
        .unwrap()
    }

    #[test]
    fn a_list_that_cannot_be_read_is_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(images_dir(root)).unwrap();
        fs::write(images_dir(root).join("a.jpg"), b"x").unwrap();
        Pending::open(root).add(&reference("a"));
        let before = fs::read(root.join(FILE)).unwrap();

        let lock = held(&root.join(FILE));
        let empty = serde_json::json!({"version": 2, "references": [], "links": [], "boards": []});
        settle(root, &serde_json::from_value(empty).unwrap());
        let mut next = Pending::open(root);
        next.add(&reference("b"));
        drop(lock);
        assert_eq!(fs::read(root.join(FILE)).unwrap(), before);
        // Readable again: what waited goes in with the rest.
        next.add(&reference("c"));
        let names: Vec<String> = read(root).into_iter().map(|e| e.title).collect();
        assert_eq!(names, ["a", "b", "c"]);
    }
}
