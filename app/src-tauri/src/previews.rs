//! What the thumbnails on disk were made with. `thumbs/version` is the way of decoding all of
//! them have; a library behind `VERSION` gets every one made again in the background
//! (`commands::rebuild`). `thumbs/pixels-<version>` has a line for each picture made the
//! current way: its hash and the hash of its pixels. That is where a stopped rebuild goes on,
//! and how an import knows a picture that is there already in a different file.

use crate::decode::Decoded;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Raise when a change in decoding makes other thumbnails. 1 is every library before the file.
/// `commands::lightbox_from` names its cache files with it too.
pub const VERSION: u32 = 2;

fn version_path(root: &Path) -> PathBuf {
    root.join("thumbs/version")
}

fn pixels_path(root: &Path) -> PathBuf {
    root.join(format!("thumbs/pixels-{VERSION}"))
}

/// Every thumbnail is made the current way, or a newer one.
pub fn current(root: &Path) -> bool {
    let v = fs::read_to_string(version_path(root)).unwrap_or_default();
    v.trim().parse().is_ok_and(|v: u32| v >= VERSION)
}

pub fn set_current(root: &Path) -> io::Result<()> {
    crate::library::make_dir(root, "thumbs")?;
    crate::library::write_atomic(&version_path(root), VERSION.to_string().as_bytes())
}

pub fn pixel_hash(d: &Decoded) -> String {
    if d.animated {
        return NO_PIXELS.into(); // only its first frame is decoded
    }
    let rgba = &d.rgba;
    let mut h = blake3::Hasher::new();
    h.update(&rgba.width().to_le_bytes());
    h.update(&rgba.height().to_le_bytes());
    h.update(rgba);
    h.finalize().to_hex().to_string()
}

/// In place of a pixel hash, for a file that does not decode and for an animation: it is done,
/// and equals nothing.
pub const NO_PIXELS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// One more line. A failure only means the picture is made again, or not named as a copy.
pub fn record(root: &Path, hash: &str, pixels: &str) {
    // The newline first: a line a crash cut short never spoils the next one.
    let line = format!("\n{hash} {pixels}");
    let file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(pixels_path(root));
    if let Err(e) = file.and_then(|mut f| f.write_all(line.as_bytes())) {
        eprintln!("Couldn't note the pixels of {hash}: {e}");
    }
}

/// `(hash, pixel hash)` of every whole line, in order.
fn lines(root: &Path) -> Vec<(String, String)> {
    let text = fs::read(pixels_path(root)).unwrap_or_default();
    let text = String::from_utf8_lossy(&text);
    let whole = |l: &str| {
        let (hash, pixels) = l.split_once(' ')?;
        (hash.len() == 64 && pixels.len() == 64).then(|| (hash.into(), pixels.into()))
    };
    text.lines().filter_map(whole).collect()
}

/// The hashes whose thumbnails are made the current way.
pub fn done(root: &Path) -> HashSet<String> {
    lines(root).into_iter().map(|l| l.0).collect()
}

/// Pixel hash to the hashes of the files that have those pixels, the oldest first.
// ponytail: read whole at the start of an import, 130 bytes a picture (1.3 MB at 10,000).
pub fn by_pixels(root: &Path) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for (hash, pixels) in lines(root) {
        if pixels == NO_PIXELS {
            continue;
        }
        let files = map.entry(pixels).or_default();
        if !files.contains(&hash) {
            files.push(hash);
        }
    }
    map
}
