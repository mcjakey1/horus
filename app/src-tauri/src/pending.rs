//! `imports.pending.json`: the images an unfinished import has stored, with their names. Written
//! before each image file and settled once library.json holds the references, so a crash loses
//! neither a picture nor its name, whatever was saved meanwhile (file dates alone can't tell).
//! `load` and `store` keep any such list beside library.json.

use crate::library::{images_dir, write_atomic};
use crate::model::{LibraryData, Reference};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io;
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

pub struct Pending {
    root: PathBuf,
    entries: Vec<Entry>,
    /// `entries` holds what the file did.
    loaded: bool,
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

/// What an unfinished import left.
pub(crate) fn unfinished(root: &Path) -> io::Result<Vec<Entry>> {
    load(root, FILE)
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
            entries: vec![],
            loaded: false,
        }
    }

    /// Call before `r`'s image file is put in place. A failure is not the import's: this only
    /// matters after a crash, and the next call writes the whole list again.
    // ponytail: the whole list again for each image (about 250 bytes an entry, so 1 MB at 4,000
    // images); one line appended per image if that ever shows up in an import's time.
    pub fn add(&mut self, r: &Reference) {
        if !self.loaded {
            match unfinished(&self.root) {
                Ok(mut earlier) => {
                    earlier.append(&mut self.entries);
                    self.entries = earlier;
                    self.loaded = true;
                }
                Err(e) => eprintln!("Couldn't read {FILE}, so it is not replaced: {e}"),
            }
        }
        self.entries.retain(|e| e.hash != r.hash);
        self.entries.push(Entry {
            hash: r.hash.clone(),
            title: r.title.clone(),
            folder: r.folder.clone(),
            note: r.note.clone(),
            source_url: r.source_url.clone(),
        });
        if self.loaded
            && let Err(e) = store(&self.root, FILE, &self.entries)
        {
            eprintln!("Couldn't write {FILE}: {e}");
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
        store(root, FILE, &left)
    });
    if let Err(e) = settled {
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
