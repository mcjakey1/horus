//! `imports.pending.json`: the images an unfinished import has stored, with their names. Written
//! before each image file and settled once library.json holds the references, so a crash loses
//! neither a picture nor its name, whatever was saved meanwhile (file dates alone can't tell).

use crate::library::{images_dir, write_atomic};
use crate::model::{LibraryData, Reference};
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
}

/// What an unfinished import left; empty when there is none, or the file is damaged.
pub fn read(root: &Path) -> Vec<Entry> {
    let bytes = fs::read(root.join(FILE)).unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write(root: &Path, entries: &[Entry]) -> io::Result<()> {
    let bytes = serde_json::to_vec(entries).map_err(io::Error::other)?;
    write_atomic(&root.join(FILE), &bytes)
}

impl Pending {
    /// Keeps what an earlier import left: those images may still be waiting to be added.
    pub fn open(root: &Path) -> Pending {
        Pending {
            root: root.to_path_buf(),
            entries: read(root),
        }
    }

    /// Call before `r`'s image file is put in place. A failure is not the import's: this only
    /// matters after a crash, and the next call writes the whole list again.
    // ponytail: the whole list again for each image (about 250 bytes an entry, so 1 MB at 4,000
    // images); one line appended per image if that ever shows up in an import's time.
    pub fn add(&mut self, r: &Reference) {
        self.entries.retain(|e| e.hash != r.hash);
        self.entries.push(Entry {
            hash: r.hash.clone(),
            title: r.title.clone(),
            folder: r.folder.clone(),
            note: r.note.clone(),
            source_url: r.source_url.clone(),
        });
        if let Err(e) = write(&self.root, &self.entries) {
            eprintln!("Couldn't write {FILE}: {e}");
        }
    }
}

/// After library.json is saved, and on open: forgets the images the library holds (the Trash
/// included) and those whose file never arrived; removes the list once it is empty.
pub fn settle(root: &Path, data: &LibraryData) {
    let path = root.join(FILE);
    if !path.exists() {
        return;
    }
    let trashed = data.trash.iter().map(|t| &t.reference);
    let known = data.references.iter().chain(trashed);
    let known: HashSet<&str> = known.map(|r| r.hash.as_str()).collect();
    let files = fs::read_dir(images_dir(root))
        .into_iter()
        .flatten()
        .flatten();
    let files: HashSet<String> = files
        .filter_map(|f| {
            Some(
                f.file_name()
                    .to_string_lossy()
                    .split_once('.')?
                    .0
                    .to_string(),
            )
        })
        .collect();
    let mut left = read(root);
    left.retain(|e| !known.contains(e.hash.as_str()) && files.contains(&e.hash));
    let done = if left.is_empty() {
        fs::remove_file(&path)
    } else {
        write(root, &left)
    };
    if let Err(e) = done {
        eprintln!("Couldn't update {FILE}: {e}");
    }
}
