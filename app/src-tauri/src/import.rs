use crate::decode::{self, Decoded};
use crate::duplicates;
use crate::edit::Field;
use crate::integrity::blake3_of;
use crate::library::{image_path_in, images_dir, make_dir, thumb_path_in};
use crate::model::Reference;
use crate::pending::Pending;
use crate::previews;
use image::codecs::jpeg::JpegEncoder;
use image::{ImageFormat, Rgb, RgbImage, RgbaImage, imageops};
use serde::Serialize;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};
use tempfile::NamedTempFile;
use walkdir::WalkDir;

pub const MAX_BYTES: u64 = 500 * 1024 * 1024;

/// Over IPC: `{"kind": "tooLarge", "detail": 123}`; `{"kind": "insideLibrary"}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum Skip {
    Unsupported(String),
    /// The path is the library itself or inside it.
    InsideLibrary,
    Unreadable(String),
    TooLarge(u64),
    WriteFailed(String),
    /// A camera RAW without a preview worth showing: its extension.
    Raw(String),
    /// Its extension.
    Heic(String),
    /// A RAW left out for the JPEG of the same shot: the JPEG's file name.
    RawPaired(String),
}

/// Paths serialise as strings, tuples as arrays: `duplicates: [[path, existingId]]`.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub added: Vec<String>,
    pub duplicates: Vec<(PathBuf, String)>,
    pub skipped: Vec<(PathBuf, Skip)>,
    pub warnings: Vec<(PathBuf, String)>,
    /// Were in the Trash: brought back with their tags (`commands::run_import`).
    pub restored: Vec<String>,
    /// Cancel stopped it between files (Plan 6 D15); what was imported before stays.
    pub cancelled: bool,
    /// How many files that left out.
    pub left: usize,
    /// `(new, existing)` reference ids: the same pixels in a different file. Both are kept.
    pub similar: Vec<(String, String)>,
}

#[derive(Debug)]
pub struct ImportOutcome {
    pub references: Vec<Reference>,
    pub report: ImportReport,
    /// The file each new reference came from, by id.
    pub sources: HashMap<String, PathBuf>,
}

/// What an import sets on every reference it makes, and the crash list it keeps.
#[derive(Default)]
pub struct Intake {
    /// In place of the file's name (a crop).
    pub title: Option<String>,
    /// For a file that was not found in a picked folder.
    pub folder: Option<String>,
    pub note: Option<String>,
    pub source_url: Option<String>,
    /// `None` where a crash leaves no library worth recovering (the demo set).
    pub pending: Option<Pending>,
    /// The stored file name of each known hash: a file that is gone or damaged is put back when
    /// the same picture is imported again.
    pub stored: HashMap<String, String>,
    /// Filled by the import: the hashes of those that were, and the pictures, without pixels.
    pub mended: Vec<(String, Decoded)>,
}

const THUMB_SIZES: [u32; 2] = [256, 1024];
/// How many files are made ready together, on how many threads. Cancel waits for a round, so
/// it is short. A decode takes 7 bytes a pixel, so a bigger picture waits for its own turn.
const AHEAD: usize = 8;
const THREADS: usize = 4;
const AHEAD_PIXELS: u64 = 50_000_000;

/// Imports files and folders (recursively) into `root`. Never touches `LibraryData`: the
/// caller appends `references` under its lock afterwards, so intake never blocks the UI.
pub fn import_paths(
    root: &Path,
    known_hashes: &HashMap<String, String>,
    paths: &[PathBuf],
) -> ImportOutcome {
    let mut intake = Intake::default();
    import_paths_with(root, known_hashes, paths, &mut intake, &mut |_, _| true)
}

/// `import_paths`, reporting `progress(done, total)` before each file and once at the end
/// (Plan 6 D15). The files are listed first, so `total` is known; `progress` returning false
/// cancels before the next file, and the report says so.
pub fn import_paths_with(
    root: &Path,
    known_hashes: &HashMap<String, String>,
    paths: &[PathBuf],
    intake: &mut Intake,
    progress: &mut dyn FnMut(usize, usize) -> bool,
) -> ImportOutcome {
    let mut skipped = vec![];
    // Never walk into the library itself (e.g. the user drops its parent folder), or its
    // thumbnails get imported as new references on every run. Both sides are compared canonical
    // (`\\?\` on Windows).
    let library = fs::canonicalize(root).ok();
    let inside = |p: &Path| {
        library
            .as_ref()
            .is_some_and(|lib| fs::canonicalize(p).is_ok_and(|c| c.starts_with(lib)))
    };
    let mut picked: Vec<&PathBuf> = paths.iter().collect();
    picked.sort_by(|a, b| natural(&a.to_string_lossy(), &b.to_string_lossy()));
    let mut files = vec![];
    for path in picked {
        if inside(path) {
            skipped.push((path.clone(), Skip::InsideLibrary));
            continue;
        }
        // Only folders need the check: a file can only be inside the library via a pruned one.
        let name = |e: &walkdir::DirEntry| e.file_name().to_string_lossy().into_owned();
        let walk = WalkDir::new(path)
            .follow_links(true)
            .sort_by(move |a, b| natural(&name(a), &name(b)))
            .into_iter()
            .filter_entry(|e| !(e.file_type().is_dir() && inside(e.path())));
        for entry in walk {
            match entry {
                Ok(e) if e.file_type().is_file() => files.push(e.into_path()),
                Ok(_) => {}
                Err(e) => {
                    let p = e.path().unwrap_or(path).to_path_buf();
                    skipped.push((p, Skip::Unreadable(e.to_string())));
                }
            }
        }
    }
    let mut out = import_files(root, known_hashes, files, paths, intake, progress);
    skipped.append(&mut out.report.skipped);
    out.report.skipped = skipped;
    out
}

/// Imports `files` in this order. `picked`: the paths the artist chose, for each file's folder.
pub fn import_files(
    root: &Path,
    known_hashes: &HashMap<String, String>,
    files: Vec<PathBuf>,
    picked: &[PathBuf],
    intake: &mut Intake,
    progress: &mut dyn FnMut(usize, usize) -> bool,
) -> ImportOutcome {
    let mut out = ImportOutcome {
        references: vec![],
        report: ImportReport::default(),
        sources: HashMap::new(),
    };
    let mut batch = Batch {
        ids: HashMap::new(),
        pixels: previews::by_pixels(root),
    };
    let (files, jpegs) = pair_raw(files);
    let total = files.len();
    let mut ready = HashMap::new();
    for (done, file) in files.iter().enumerate() {
        if !progress(done, total) {
            out.report.cancelled = true;
            out.report.left = total - done;
            return out;
        }
        if done % AHEAD == 0 && total > 2 {
            let next = &files[done..total.min(done + AHEAD)];
            let next: Vec<&PathBuf> = next.iter().filter(|f| !jpegs.contains_key(*f)).collect();
            let known =
                |hash: &str| known_hashes.contains_key(hash) || batch.ids.contains_key(hash);
            ready = make_ready(root, &next, &known);
        }
        // The JPEG came first; only when it was no use is the RAW worth its place.
        if let Some(jpeg) = jpegs.get(file)
            && !out.report.skipped.iter().any(|(p, _)| p == jpeg)
        {
            let name = jpeg.file_name().unwrap_or_default().to_string_lossy();
            let why = Skip::RawPaired(name.into_owned());
            out.report.skipped.push((file.clone(), why));
            continue;
        }
        let folder = folder_of(file, picked);
        guarded_import_one(
            root,
            known_hashes,
            &mut batch,
            file,
            folder,
            ready.remove(file),
            intake,
            &mut out,
        );
    }
    progress(total, total);
    out
}

/// A file copied into the library's folder, and all of a new picture but its place there.
struct Ready {
    tmp: NamedTempFile,
    hash: String,
    made: Option<Made>,
}

/// Does the slow part of the next files' imports side by side. The import itself still takes
/// them one by one, in order. What fails here is left out and fails there, with its reason.
fn make_ready(
    root: &Path,
    files: &[&PathBuf],
    known: &dyn Fn(&str) -> bool,
) -> HashMap<PathBuf, Ready> {
    let copies = duplicates::each(files, THREADS, |src| {
        let size = image::ImageReader::open(src).ok()?.with_guessed_format();
        let (w, h) = size.ok()?.into_dimensions().ok()?;
        if u64::from(w) * u64::from(h) > AHEAD_PIXELS
            || fs::metadata(src).ok()?.len() > MAX_BYTES
            || sniff(src).is_err()
        {
            return None;
        }
        copy_and_hash(src, root).ok()
    });
    let mut seen = HashSet::new();
    let copies: Vec<_> = files
        .iter()
        .zip(copies)
        .filter_map(|(src, copy)| {
            let (tmp, hash) = copy?;
            // Only the first of two equal files, and nothing the library has.
            let new = !known(&hash) && seen.insert(hash.clone());
            Some((*src, tmp, hash, new))
        })
        .collect();
    let made = duplicates::each(&copies, THREADS, |(src, tmp, hash, new)| {
        new.then(|| make(root, src, tmp, hash).ok()).flatten()
    });
    let ready = copies.into_iter().zip(made);
    ready
        .map(|((src, tmp, hash, _), made)| (src.clone(), Ready { tmp, hash, made }))
        .collect()
}

/// What this import has added so far, and every picture's pixels.
struct Batch {
    ids: HashMap<String, String>,
    pixels: HashMap<String, Vec<String>>,
}

/// Lower case, without the dot.
pub(crate) fn ext_of(path: &Path) -> String {
    let ext = path.extension().unwrap_or_default();
    ext.to_string_lossy().to_ascii_lowercase()
}

/// Each RAW with a JPEG of the same name beside it, and that JPEG, which is moved before it.
fn pair_raw(files: Vec<PathBuf>) -> (Vec<PathBuf>, HashMap<PathBuf, PathBuf>) {
    let shot = |p: &Path| {
        let stem = p.file_stem().unwrap_or_default().to_string_lossy();
        (p.parent().map(Path::to_path_buf), stem.to_lowercase())
    };
    let is_jpeg = |p: &&PathBuf| matches!(ext_of(p).as_str(), "jpg" | "jpeg");
    let jpegs: HashMap<_, PathBuf> = files
        .iter()
        .filter(is_jpeg)
        .map(|p| (shot(p), p.clone()))
        .collect();
    let mut pairs = HashMap::new();
    let (mut order, mut placed, mut moved) = (vec![], HashSet::new(), HashSet::new());
    for file in files {
        if decode::is_raw_ext(&ext_of(&file))
            && let Some(jpeg) = jpegs.get(&shot(&file))
        {
            pairs.insert(file.clone(), jpeg.clone());
            if placed.insert(jpeg.clone()) {
                moved.insert(jpeg.clone());
                order.push(jpeg.clone());
            }
        } else if moved.remove(&file) {
            continue;
        }
        placed.insert(file.clone());
        order.push(file);
    }
    (order, pairs)
}

/// "2" before "10", capitals ignored; equal names keep one order.
fn natural(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        let (Some(&c), Some(&d)) = (x.peek(), y.peek()) else {
            return x.peek().is_some().cmp(&y.peek().is_some()).then(a.cmp(b));
        };
        let order = if c.is_ascii_digit() && d.is_ascii_digit() {
            let number = |it: &mut std::iter::Peekable<std::str::Chars>| {
                let digits: String =
                    std::iter::from_fn(|| it.next_if(char::is_ascii_digit)).collect();
                digits.trim_start_matches('0').to_string()
            };
            let (m, n) = (number(&mut x), number(&mut y));
            m.len().cmp(&n.len()).then(m.cmp(&n)) // any length: no number type can overflow
        } else {
            x.next();
            y.next();
            c.to_lowercase().cmp(d.to_lowercase())
        };
        if order != Ordering::Equal {
            return order;
        }
    }
}

/// Where a file sat inside the picked folder, its name first ("Harbour/night"), as
/// `intake.ts` reads it too. `None` for a file picked by itself.
fn folder_of(file: &Path, picked: &[PathBuf]) -> Option<String> {
    let root = picked.iter().find(|r| *r != file && file.starts_with(r))?;
    let below = file.strip_prefix(root).ok()?.parent()?;
    let names = root.file_name().into_iter().chain(below.iter()); // a whole drive has no name
    let names: Vec<_> = names.map(|n| n.to_string_lossy()).collect();
    (!names.is_empty()).then(|| names.join("/"))
}

/// A decoder panic on one file (a malformed image can trip one) skips that file and the
/// batch goes on. Unwinding drops the temp copy and `Thumbs` removes partial thumbnails.
#[allow(clippy::too_many_arguments)]
fn guarded_import_one(
    root: &Path,
    known: &HashMap<String, String>,
    batch: &mut Batch,
    src: &Path,
    folder: Option<String>,
    ready: Option<Ready>,
    intake: &mut Intake,
    out: &mut ImportOutcome,
) {
    let warned = out.report.warnings.len();
    let run = || import_one(root, known, batch, src, folder, ready, intake, out);
    // AssertUnwindSafe: on a panic nothing for this file has been pushed yet except
    // warnings (trimmed below); `batch` only changes after a successful store.
    if panic::catch_unwind(AssertUnwindSafe(run)).is_err() {
        out.report.warnings.truncate(warned);
        let why = Skip::Unreadable("the image decoder failed on this file".into());
        out.report.skipped.push((src.to_path_buf(), why));
    }
}

#[allow(clippy::too_many_arguments)]
fn import_one(
    root: &Path,
    known: &HashMap<String, String>,
    batch: &mut Batch,
    src: &Path,
    folder: Option<String>,
    ready: Option<Ready>,
    intake: &mut Intake,
    out: &mut ImportOutcome,
) {
    let report = &mut out.report;
    let skip = |report: &mut ImportReport, why| report.skipped.push((src.to_path_buf(), why));
    let copy = || {
        // Size check comes before any read, so a huge file costs nothing.
        let len = fs::metadata(src).map_err(|e| Skip::Unreadable(e.to_string()))?;
        let len = len.len();
        if len > MAX_BYTES {
            return Err(Skip::TooLarge(len));
        }
        if len == 0 {
            return Err(Skip::Unreadable("empty file".into()));
        }
        // Sniff before the copy, so a video or a HEIC costs one read, not a copy into the
        // library.
        sniff(src)?;
        let (tmp, hash) = copy_and_hash(src, root)?;
        let made = None;
        Ok(Ready { tmp, hash, made })
    };
    let Ready { tmp, hash, made } = match ready.map_or_else(copy, Ok) {
        Ok(v) => v,
        Err(why) => return skip(report, why),
    };
    // ponytail: a duplicate costs one copy into a temp file (dropped here), the price of
    // hashing exactly the bytes we store.
    if let Some(id) = known.get(&hash).or_else(|| batch.ids.get(&hash)) {
        match put_back(root, tmp, &hash, intake) {
            Ok(None) => {}
            Ok(Some(what)) => report.warnings.push((src.to_path_buf(), what)),
            Err(why) => return skip(report, why),
        }
        report.duplicates.push((src.to_path_buf(), id.clone()));
        return;
    }
    let from = Origin { src, folder };
    match store(root, from, tmp, &hash, made, intake, &mut report.warnings) {
        Ok((r, pixels)) => {
            let same = batch.pixels.entry(pixels).or_default();
            let mut ids = same
                .iter()
                .filter_map(|h| known.get(h).or_else(|| batch.ids.get(h)));
            if let Some(id) = ids.next() {
                report.similar.push((r.id.clone(), id.clone()));
            }
            if !r.animated {
                same.push(hash.clone());
            }
            batch.ids.insert(hash, r.id.clone());
            report.added.push(r.id.clone());
            out.sources.insert(r.id.clone(), src.to_path_buf());
            out.references.push(r);
        }
        Err(why) => skip(report, why),
    }
}

/// A known picture whose stored file is gone or not what it was gets it back from this copy,
/// which has the very same bytes, with its thumbnails. Returns what to tell the artist. A
/// changed file is kept beside it: somebody may have painted in it on purpose.
fn put_back(
    root: &Path,
    tmp: NamedTempFile,
    hash: &str,
    intake: &mut Intake,
) -> Result<Option<String>, Skip> {
    let write_failed = |e: io::Error| Skip::WriteFailed(e.to_string());
    let Some(file) = intake.stored.get(hash) else {
        return Ok(None);
    };
    let Ok(dest) = image_path_in(root, file) else {
        return Ok(None);
    };
    let kept = match blake3_of(&dest, &AtomicBool::new(false)) {
        Ok(Some(h)) if h != hash => Some(free_name(&dest, hash)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        _ => return Ok(None), // as it should be, or not to be read just now
    };
    tmp.as_file().sync_all().map_err(write_failed)?;
    if let Some(kept) = &kept {
        fs::rename(&dest, kept).map_err(write_failed)?;
    }
    if let Err(e) = tmp.persist(&dest) {
        if let Some(kept) = &kept {
            let _ = fs::rename(kept, &dest);
        }
        return Err(write_failed(e.error));
    }
    let mut d = decode_srgb(&dest)?;
    let rgb = on_card(&std::mem::take(&mut d.rgba));
    write_thumbs(root, hash, &rgb).map_err(write_failed)?;
    intake.mended.push((hash.to_string(), d));
    Ok(Some(match kept {
        None => "the library's own file was missing and is back in place".into(),
        Some(kept) => format!(
            "the library's own file was changed and is back in place; the changed one is kept as images/{}",
            kept.file_name().unwrap_or_default().to_string_lossy()
        ),
    }))
}

/// `<hash>-changed.<ext>` beside `file`, or the first free `<hash>-changed-2.<ext>`... No name of
/// a picture, so nothing ever takes it for one of the library's.
fn free_name(file: &Path, hash: &str) -> PathBuf {
    let ext = ext_of(file);
    let mut name = file.with_file_name(format!("{hash}-changed.{ext}"));
    let mut n = 2;
    while name.exists() {
        name.set_file_name(format!("{hash}-changed-{n}.{ext}"));
        n += 1;
    }
    name
}

/// Looks at the start of the file only, enough to refuse what no decoder here reads.
fn sniff(src: &Path) -> Result<(), Skip> {
    let mut head = vec![];
    fs::File::open(src)
        .and_then(|f| f.take(1 << 16).read_to_end(&mut head))
        .map_err(|e| Skip::Unreadable(e.to_string()))?;
    decode::detect(&head, &ext_of(src)).map(drop)
}

/// Copies `src` into a temp file beside the library's pictures, hashing exactly the bytes
/// written, so the stored file always matches its hash even if the source changes mid-import.
fn copy_and_hash(src: &Path, root: &Path) -> Result<(NamedTempFile, String), Skip> {
    let unreadable = |e: io::Error| Skip::Unreadable(e.to_string());
    let write_failed = |e: io::Error| Skip::WriteFailed(e.to_string());
    let mut input = fs::File::open(src).map_err(unreadable)?;
    make_dir(root, "images").map_err(write_failed)?;
    let mut tmp = tempfile::Builder::new()
        .suffix(".tmp")
        .tempfile_in(images_dir(root))
        .map_err(write_failed)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        let n = match input.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(unreadable(e)),
        };
        hasher.update(&buf[..n]);
        tmp.write_all(&buf[..n]).map_err(write_failed)?;
    }
    Ok((tmp, hasher.finalize().to_hex().to_string()))
}

/// Where a picture comes from.
struct Origin<'a> {
    src: &'a Path,
    folder: Option<String>,
}

/// At most the length `set_field` accepts for `field`.
pub(crate) fn capped(field: Field, v: Option<String>) -> Option<String> {
    let max = field.cap().map_or(usize::MAX, |c| c.1);
    v.map(|v| v.chars().take(max).collect())
}

/// A picture that only has to be put in place. Dropped before that, it takes its thumbnails
/// along (`Thumbs`).
struct Made {
    /// Without its pixels.
    decoded: Decoded,
    pixels: String,
    thumbs: Thumbs,
}

/// Decodes the temp copy, writes both thumbnails and fsyncs the copy.
fn make(root: &Path, src: &Path, tmp: &NamedTempFile, hash: &str) -> Result<Made, Skip> {
    let unreadable = |e: io::Error| Skip::Unreadable(e.to_string());
    let mut f: &fs::File = tmp.as_file();
    let mut bytes = vec![];
    f.seek(SeekFrom::Start(0)).map_err(unreadable)?;
    f.read_to_end(&mut bytes).map_err(unreadable)?;
    let mut decoded = decode::decode(bytes, &ext_of(src))?;
    let pixels = previews::pixel_hash(&decoded);
    let rgb = on_card(&std::mem::take(&mut decoded.rgba));
    let thumbs = Thumbs::new(root, hash);
    write_thumbs(root, hash, &rgb)
        .and_then(|()| tmp.as_file().sync_all())
        .map_err(|e| Skip::WriteFailed(e.to_string()))?;
    Ok(Made {
        decoded,
        pixels,
        thumbs,
    })
}

/// Makes the picture, unless that is done, and renames the temp copy to `images/<hash>.<ext>`.
/// Any failure or panic removes the thumbnails (`Thumbs`); the temp file deletes itself. Also
/// returns the hash of the pixels.
fn store(
    root: &Path,
    from: Origin,
    tmp: NamedTempFile,
    hash: &str,
    made: Option<Made>,
    intake: &mut Intake,
    warnings: &mut Vec<(PathBuf, String)>,
) -> Result<(Reference, String), Skip> {
    let src = from.src;
    let Made {
        decoded,
        pixels,
        mut thumbs,
    } = made.map_or_else(|| make(root, src, &tmp, hash), Ok)?;
    let warned = decoded.warnings.into_iter();
    warnings.extend(warned.map(|why| (src.to_path_buf(), why)));

    let stem = || src.file_stem().map(|s| s.to_string_lossy().into_owned());
    let reference = Reference {
        id: hash.to_string(),
        title: intake.title.clone().or_else(stem).unwrap_or_default(),
        creator: capped(Field::Creator, decoded.meta.creator),
        year: decoded.meta.year,
        source_url: intake.source_url.clone(),
        credit: capped(Field::Credit, decoded.meta.copyright),
        note: intake.note.clone(),
        file: format!("{hash}.{}", decoded.ext),
        hash: hash.to_string(),
        width: decoded.width,
        height: decoded.height,
        added_at: now_iso(),
        tags: vec![],
        folder: from.folder.or_else(|| intake.folder.clone()),
        animated: decoded.animated,
    };
    let written = image_path_in(root, &reference.file)
        .map_err(io::Error::other)
        .and_then(|dest| {
            if let Some(p) = &mut intake.pending {
                p.add(&reference); // before the image is in place: a crash knows its name
            }
            tmp.persist(dest).map(drop).map_err(|e| e.error)
        });
    if let Err(e) = written {
        return Err(Skip::WriteFailed(e.to_string()));
    }
    thumbs.keep = true;
    previews::record(root, hash, &pixels);

    Ok((reference, pixels))
}

/// Saves pixels as a PNG in the library, as an import would. Returns its hash, and the new
/// reference unless `known` says the library has that very picture.
pub fn store_pixels(
    root: &Path,
    rgba: &RgbaImage,
    known: &dyn Fn(&str) -> bool,
    intake: &mut Intake,
) -> Result<(String, Option<Reference>), Skip> {
    let write_failed = |e: io::Error| Skip::WriteFailed(e.to_string());
    let mut png = io::Cursor::new(vec![]);
    rgba.write_to(&mut png, ImageFormat::Png)
        .map_err(|e| Skip::WriteFailed(e.to_string()))?;
    let png = png.into_inner();
    let hash = blake3::hash(&png).to_hex().to_string();
    if known(&hash) {
        return Ok((hash, None));
    }
    make_dir(root, "images").map_err(write_failed)?;
    let mut tmp = tempfile::Builder::new()
        .suffix(".tmp")
        .tempfile_in(images_dir(root))
        .map_err(write_failed)?;
    tmp.write_all(&png).map_err(write_failed)?;
    let from = Origin {
        src: Path::new("crop.png"),
        folder: None,
    };
    let (r, _) = store(root, from, tmp, &hash, None, intake, &mut vec![])?;
    Ok((hash, Some(r)))
}

/// `decode::decode` on a file. A file over `MAX_BYTES` is `Skip::TooLarge` and is not read.
pub fn decode_srgb(path: &Path) -> Result<Decoded, Skip> {
    let unreadable = |e: io::Error| Skip::Unreadable(e.to_string());
    let len = fs::metadata(path).map_err(unreadable)?.len();
    if len > MAX_BYTES {
        return Err(Skip::TooLarge(len));
    }
    decode::decode(fs::read(path).map_err(unreadable)?, &ext_of(path))
}

/// Writes every `THUMB_SIZES` thumbnail of `rgb`. On failure none is new (`Thumbs`).
pub fn write_thumbs(root: &Path, hash: &str, rgb: &RgbImage) -> io::Result<()> {
    let mut thumbs = Thumbs::new(root, hash);
    let (width, height) = rgb.dimensions();
    THUMB_SIZES.iter().try_for_each(|&size| {
        let (tw, th) = fit(width, height, size);
        let small;
        let thumb = if (tw, th) == (width, height) {
            rgb
        } else {
            small = imageops::thumbnail(rgb, tw, th);
            &small
        };
        #[cfg(test)]
        if size == THUMB_SIZES[1] && tests::PANIC_HASH.with(|h| h.borrow().as_deref() == Some(hash))
        {
            panic!("injected decoder panic"); // after the first thumbnail is on disk
        }
        make_dir(root, &format!("thumbs/{size}"))?;
        write_thumb(
            &thumb_path_in(root, hash, size).map_err(io::Error::other)?,
            thumb,
        )
    })?;
    thumbs.keep = true;
    Ok(())
}

/// Removes a hash's thumbnails and their `.tmp` files when dropped, unless `keep` is set:
/// a failed write or a panic never leaves a partial thumbnail set behind. A size that was there
/// before stays: old or new, it is a whole picture, and the rebuild comes back to it.
struct Thumbs {
    root: PathBuf,
    hash: String,
    before: [bool; 2],
    keep: bool,
}

impl Thumbs {
    fn new(root: &Path, hash: &str) -> Self {
        let there = |size| thumb_path_in(root, hash, size).is_ok_and(|p| p.is_file());
        Thumbs {
            root: root.to_path_buf(),
            hash: hash.to_string(),
            before: THUMB_SIZES.map(there),
            keep: false,
        }
    }
}

impl Drop for Thumbs {
    fn drop(&mut self) {
        if self.keep {
            return;
        }
        for (size, before) in THUMB_SIZES.into_iter().zip(self.before) {
            if let Ok(thumb) = thumb_path_in(&self.root, &self.hash, size) {
                let _ = fs::remove_file(thumb.with_extension("jpg.tmp"));
                if !before {
                    let _ = fs::remove_file(thumb);
                }
            }
        }
    }
}

/// The N5 card the UI shows pictures on (`--card` in styles.css, `grey-card-n5` in DESIGN.md).
const CARD: [u8; 3] = [0x77, 0x77, 0x76];

/// JPEG has no alpha: a transparent picture lies on the grey card, where black and white marks
/// both show.
pub fn on_card(rgba: &RgbaImage) -> RgbImage {
    RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let a = u16::from(a);
        let over =
            |c: u8, card: u8| ((u16::from(c) * a + u16::from(card) * (255 - a) + 127) / 255) as u8;
        Rgb([over(r, CARD[0]), over(g, CARD[1]), over(b, CARD[2])])
    })
}

/// Longest side at most `size`; never upscales.
pub(crate) fn fit(w: u32, h: u32, size: u32) -> (u32, u32) {
    let long = w.max(h);
    if long <= size {
        return (w, h);
    }
    let scale = |v: u32| {
        ((u64::from(v) * u64::from(size) + u64::from(long) / 2) / u64::from(long)).max(1) as u32
    };
    (scale(w), scale(h))
}

/// Writes a JPEG through `dst.tmp`, fsynced, then renamed, so a crash or failure never
/// leaves a partial or empty thumbnail.
fn write_thumb(dst: &Path, thumb: &RgbImage) -> io::Result<()> {
    let mut tmp = dst.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let result = (|| {
        let file = fs::File::create(&tmp)?;
        let mut w = io::BufWriter::new(&file);
        JpegEncoder::new_with_quality(&mut w, 90)
            .encode_image(thumb)
            .map_err(io::Error::other)?;
        w.flush()?;
        drop(w);
        file.sync_all()?;
        drop(file);
        #[cfg(test)]
        crate::integrity::tests::slow(dst); // with the .tmp on disk, before the rename
        fs::rename(&tmp, dst)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// This moment, as `Reference.added_at` stores it.
pub(crate) fn now_iso() -> String {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH);
    iso_utc(since_epoch.unwrap_or_default().as_secs())
}

/// `YYYY-MM-DDTHH:MM:SSZ` from Unix seconds (Howard Hinnant's civil-from-days).
pub(crate) fn iso_utc(secs: u64) -> String {
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The source file's stem in the panic test (kept for its name only).
    pub(super) const PANIC_STEM: &str = "panic_in_decoder";

    thread_local! {
        /// `write_thumbs` panics for this hash, after its first thumbnail is written. Per
        /// thread, so a parallel test never trips it.
        pub(super) static PANIC_HASH: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    fn import(root: &Path, paths: &[PathBuf]) -> ImportOutcome {
        import_paths(root, &HashMap::new(), paths)
    }

    #[test]
    fn progress_counts_every_file_and_cancel_stops_before_the_next() {
        // Plan 6 Task 3b D15: "Importing N of M", and Cancel stops between files.
        let dir = tempfile::tempdir().unwrap();
        let files = [
            fixture("small.jpg"),
            fixture("p3_red.png"),
            fixture("rotated.jpg"),
        ];
        let mut seen = vec![];
        let mut intake = Intake::default();
        let out = import_paths_with(
            dir.path(),
            &HashMap::new(),
            &files,
            &mut intake,
            &mut |done, total| {
                seen.push((done, total));
                true
            },
        );
        assert_eq!(seen, vec![(0, 3), (1, 3), (2, 3), (3, 3)]);
        assert_eq!((out.references.len(), out.report.cancelled), (3, false));
        assert_eq!(out.report.left, 0);

        let dir = tempfile::tempdir().unwrap();
        let out = import_paths_with(
            dir.path(),
            &HashMap::new(),
            &files,
            &mut intake,
            &mut |done, _| done < 1,
        );
        assert_eq!(
            out.references.len(),
            1,
            "what was copied before the cancel is kept"
        );
        assert_eq!((out.report.cancelled, out.report.left), (true, 2));
    }

    #[test]
    fn imports_and_thumbs() {
        let dir = tempfile::tempdir().unwrap();
        let out = import(dir.path(), &[fixture("small.jpg")]);
        assert_eq!(out.references.len(), 1);
        let r = &out.references[0];
        assert_eq!((r.width, r.height), (64, 48));
        assert_eq!(r.id, r.hash);
        assert_eq!(r.file, format!("{}.jpg", r.hash));
        assert_eq!(r.title, "small");
        assert!(r.tags.is_empty());
        assert!(r.added_at.ends_with('Z') && r.added_at.len() == 20);
        assert_eq!(out.report.added, vec![r.id.clone()]);
        assert_eq!(
            fs::read(image_path_in(dir.path(), &r.file).unwrap()).unwrap(),
            fs::read(fixture("small.jpg")).unwrap()
        );
        for size in [256, 1024] {
            let thumb = image::open(thumb_path_in(dir.path(), &r.hash, size).unwrap()).unwrap();
            // never upscaled
            assert_eq!((thumb.width(), thumb.height()), (64, 48));
        }
    }

    #[test]
    fn thumbs_downscale_keeping_aspect() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap(); // sources live outside the library
        let src = outside.path().join("wide.png");
        image::RgbImage::new(1000, 500).save(&src).unwrap();
        let out = import(dir.path(), &[src]);
        let hash = &out.references[0].hash;
        let t = image::open(thumb_path_in(dir.path(), hash, 256).unwrap()).unwrap();
        assert_eq!((t.width(), t.height()), (256, 128));
        let t = image::open(thumb_path_in(dir.path(), hash, 1024).unwrap()).unwrap();
        assert_eq!((t.width(), t.height()), (1000, 500));
    }

    #[test]
    fn dedupes_same_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap(); // sources live outside the library
        let copy = outside.path().join("copy_of_small.jpg");
        fs::copy(fixture("small.jpg"), &copy).unwrap();
        let out = import(dir.path(), &[fixture("small.jpg"), copy.clone()]);
        let copy = if copy < fixture("small.jpg") {
            fixture("small.jpg")
        } else {
            copy
        }; // sorted
        assert_eq!(out.references.len(), 1);
        let id = out.references[0].id.clone();
        assert_eq!(out.report.added, vec![id.clone()]);
        assert_eq!(out.report.duplicates, vec![(copy, id.clone())]);

        let known = HashMap::from([(id, "existing".to_string())]);
        let again = import_paths(dir.path(), &known, &[fixture("small.jpg")]);
        assert!(again.references.is_empty());
        assert_eq!(
            again.report.duplicates,
            vec![(fixture("small.jpg"), "existing".to_string())]
        );
    }

    #[test]
    fn skips_with_reasons() {
        let dir = tempfile::tempdir().unwrap();
        let out = import(
            dir.path(),
            &[
                fixture("fake.psd"),
                fixture("empty.jpg"),
                fixture("small.jpg"),
            ],
        );
        assert_eq!(out.report.added.len(), 1);
        assert_eq!(out.report.skipped.len(), 2);
        let (p, why) = &out.report.skipped[1];
        assert_eq!(p, &fixture("fake.psd"));
        assert!(matches!(why, Skip::Unreadable(_)), "{why:?}");
        let (p, why) = &out.report.skipped[0];
        assert_eq!(p, &fixture("empty.jpg"));
        assert!(matches!(why, Skip::Unreadable(_)));
        let files: Vec<_> = fs::read_dir(dir.path().join("images")).unwrap().collect();
        assert_eq!(files.len(), 1);
    }

    #[test]
    fn too_large_is_skipped_without_reading() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap(); // sources live outside the library
        let big = outside.path().join("big.jpg");
        fs::File::create(&big)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        let out = import(dir.path(), std::slice::from_ref(&big));
        assert_eq!(
            out.report.skipped,
            vec![(big, Skip::TooLarge(MAX_BYTES + 1))]
        );
        assert!(out.references.is_empty());
    }

    #[test]
    fn icc_converted_to_srgb() {
        let dir = tempfile::tempdir().unwrap();
        let out = import(dir.path(), &[fixture("p3_red.png")]);
        assert!(out.report.warnings.is_empty(), "{:?}", out.report.warnings);
        let r = &out.references[0];
        let thumb = image::open(thumb_path_in(dir.path(), &r.hash, 256).unwrap())
            .unwrap()
            .to_rgb8();
        let [red, g, b] = thumb.get_pixel(32, 32).0;
        assert!(red >= 252 && g > 0 && b > 0, "{:?}", (red, g, b));
        // The fixture is P3 (255, 70, 70); LittleCMS converts it to sRGB (255, 41, 58).
        // Unconverted it would read (255, 70, 70). The tolerance covers JPEG rounding.
        assert!(
            g.abs_diff(41) <= 4 && b.abs_diff(58) <= 4,
            "{:?}",
            (red, g, b)
        );
        assert_eq!(
            fs::read(image_path_in(dir.path(), &r.file).unwrap()).unwrap(),
            fs::read(fixture("p3_red.png")).unwrap()
        );
    }

    #[test]
    fn bad_icc_falls_back() {
        let dir = tempfile::tempdir().unwrap();
        let out = import(dir.path(), &[fixture("bad_icc.png")]);
        assert_eq!(out.references.len(), 1);
        assert_eq!(out.report.warnings.len(), 1);
        assert_eq!(out.report.warnings[0].0, fixture("bad_icc.png"));
        assert!(out.report.warnings[0].1.contains("could not be parsed"));
        let r = &out.references[0];
        assert!(thumb_path_in(dir.path(), &r.hash, 256).unwrap().is_file());
    }

    #[test]
    fn folder_import_recurses_unicode() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("Été").join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::copy(fixture("small.jpg"), sub.join("small.jpg")).unwrap();
        let lib = dir.path().join("lib");
        fs::create_dir(&lib).unwrap();
        let out = import(&lib, &[dir.path().join("Été")]);
        assert_eq!(out.references.len(), 1);
        assert!(out.report.skipped.is_empty());
    }

    #[test]
    fn exif_orientation_applied() {
        let dir = tempfile::tempdir().unwrap();
        // Stored 64x48 with EXIF Orientation=6 (rotate 90 degrees clockwise to view).
        let out = import(dir.path(), &[fixture("rotated.jpg")]);
        let r = &out.references[0];
        assert_eq!((r.width, r.height), (48, 64));
        let t = image::open(thumb_path_in(dir.path(), &r.hash, 256).unwrap()).unwrap();
        assert_eq!((t.width(), t.height()), (48, 64));
    }

    #[test]
    fn transparent_png_on_the_card() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap(); // sources live outside the library
        let src = outside.path().join("cutout.png");
        image::RgbaImage::new(8, 8).save(&src).unwrap(); // all (0, 0, 0, 0)
        let out = import(dir.path(), &[src]);
        let t = image::open(thumb_path_in(dir.path(), &out.references[0].hash, 256).unwrap())
            .unwrap()
            .to_rgb8();
        let px = t.get_pixel(4, 4).0;
        assert!(px.iter().all(|&c| c.abs_diff(0x77) <= 2), "{px:?}");
    }

    #[test]
    fn write_failure_is_reported_and_cleaned_up() {
        let dir = tempfile::tempdir().unwrap();
        let hash = blake3::hash(&fs::read(fixture("small.jpg")).unwrap())
            .to_hex()
            .to_string();
        // A folder squatting on the destination makes the final rename fail.
        let blocker = image_path_in(dir.path(), &format!("{hash}.jpg")).unwrap();
        fs::create_dir_all(&blocker).unwrap();
        let out = import(dir.path(), &[fixture("small.jpg")]);
        assert!(out.references.is_empty());
        assert!(matches!(
            out.report.skipped.as_slice(),
            [(p, Skip::WriteFailed(_))] if p == &fixture("small.jpg")
        ));
        for size in [256, 1024] {
            assert!(!thumb_path_in(dir.path(), &hash, size).unwrap().exists());
        }
        let left: Vec<_> = fs::read_dir(dir.path().join("images")).unwrap().collect();
        assert_eq!(left.len(), 1, "only the blocker remains, no .tmp");
    }

    #[test]
    fn decoder_panic_is_skipped_and_batch_continues() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap(); // sources live outside the library
        let bad = outside.path().join(format!("{PANIC_STEM}.png"));
        image::RgbImage::new(300, 200).save(&bad).unwrap();
        let bad_hash = blake3::hash(&fs::read(&bad).unwrap()).to_hex().to_string();
        PANIC_HASH.with(|h| *h.borrow_mut() = Some(bad_hash.clone()));
        let out = import(dir.path(), &[bad.clone(), fixture("small.jpg")]);
        PANIC_HASH.with(|h| *h.borrow_mut() = None);
        assert_eq!(
            out.report.skipped,
            vec![(
                bad,
                Skip::Unreadable("the image decoder failed on this file".into())
            )]
        );
        assert_eq!(out.references.len(), 1);
        assert_eq!(out.references[0].title, "small");
        for size in THUMB_SIZES {
            let thumb = thumb_path_in(dir.path(), &bad_hash, size).unwrap();
            assert!(!thumb.exists(), "{}", thumb.display());
            assert!(!thumb.with_extension("jpg.tmp").exists());
            let left = fs::read_dir(thumb.parent().unwrap()).unwrap().count();
            assert_eq!(left, 1, "only small.jpg's thumbnail");
        }
        let left: Vec<_> = fs::read_dir(dir.path().join("images")).unwrap().collect();
        assert_eq!(left.len(), 1, "only small.jpg, no temp copy");
    }

    #[test]
    fn stored_file_matches_its_hash() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap(); // sources live outside the library
        let copy = outside.path().join("copy.jpg");
        fs::copy(fixture("small.jpg"), &copy).unwrap();
        let out = import(dir.path(), &[fixture("small.jpg"), copy]);
        let r = &out.references[0];
        let stored = fs::read(image_path_in(dir.path(), &r.file).unwrap()).unwrap();
        assert_eq!(blake3::hash(&stored).to_hex().as_str(), r.hash);
        // The duplicate's copy-and-hash temp file is gone.
        let left: Vec<_> = fs::read_dir(dir.path().join("images")).unwrap().collect();
        assert_eq!(left.len(), 1);
    }

    #[test]
    fn parent_folder_import_skips_library() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("Horus");
        fs::create_dir(&lib).unwrap();
        fs::copy(fixture("small.jpg"), dir.path().join("outside.jpg")).unwrap();
        let first = import(&lib, &[dir.path().to_path_buf()]);
        assert_eq!(first.references.len(), 1);
        assert!(
            first.report.skipped.is_empty(),
            "{:?}",
            first.report.skipped
        );
        let known: HashMap<_, _> = first
            .references
            .iter()
            .map(|r| (r.hash.clone(), r.id.clone()))
            .collect();
        // Second run: the library now holds images/ and thumbs/, which must not be walked.
        let second = import_paths(&lib, &known, &[dir.path().to_path_buf()]);
        assert!(second.references.is_empty(), "{:?}", second.report.added);
        assert_eq!(second.report.duplicates.len(), 1);
        assert!(
            second.report.skipped.is_empty(),
            "{:?}",
            second.report.skipped
        );
        // A file inside the library passed directly is refused.
        let thumb = thumb_path_in(&lib, &first.references[0].hash, 256).unwrap();
        let direct = import(&lib, std::slice::from_ref(&thumb));
        assert!(direct.references.is_empty());
        assert_eq!(
            direct.report.skipped,
            vec![(thumb.clone(), Skip::InsideLibrary)]
        );
    }

    #[test]
    fn inside_library_variant() {
        let dir = tempfile::tempdir().unwrap();
        import(dir.path(), &[fixture("small.jpg")]);
        let images = dir.path().join("images");
        let out = import(dir.path(), std::slice::from_ref(&images));
        assert_eq!(out.report.skipped, vec![(images, Skip::InsideLibrary)]);
        assert_eq!(
            serde_json::to_value(Skip::InsideLibrary).unwrap(),
            serde_json::json!({"kind": "insideLibrary"})
        );
    }

    #[test]
    fn sniff_skips_without_copy() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let (ico, mp4) = (outside.path().join("a.ico"), outside.path().join("b.mp4"));
        fs::write(&ico, [0, 0, 1, 0, 1, 0, 16, 16]).unwrap();
        let mp4_head = b"\0\0\0\x18ftypisom\0\0\x02\0isomiso2";
        fs::write(&mp4, mp4_head).unwrap();
        let out = import(dir.path(), &[ico.clone(), mp4.clone()]);
        assert!(out.references.is_empty());
        assert!(
            matches!(
                out.report.skipped.as_slice(),
                [(a, Skip::Unsupported(_)), (b, Skip::Unsupported(_))]
                    if a == &ico && b == &mp4
            ),
            "{:?}",
            out.report.skipped
        );
        // Sniffed before the copy: not even a temp file was made.
        let images = dir.path().join("images");
        assert!(!images.exists() || fs::read_dir(&images).unwrap().next().is_none());
    }

    #[test]
    fn sniff_accepts_an_image_shorter_than_the_sniff() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let gif = outside.path().join("dot.gif");
        image::RgbImage::new(1, 1).save(&gif).unwrap();
        assert!(fs::metadata(&gif).unwrap().len() < 64);
        let out = import(dir.path(), &[gif]);
        assert_eq!(out.references.len(), 1, "{:?}", out.report.skipped);
    }

    #[test]
    fn iso_utc_formats() {
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_utc(951_825_600), "2000-02-29T12:00:00Z");
        assert_eq!(iso_utc(1_796_000_523), "2026-11-30T01:02:03Z");
    }

    #[test]
    fn path_guards() {
        use crate::library::{LibraryError, images_dir};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let hash = "a".repeat(64);
        assert!(matches!(
            image_path_in(root, "../../evil.jpg"),
            Err(LibraryError::InvalidFile(_))
        ));
        assert!(image_path_in(root, &format!("{hash}.JPG")).is_err());
        assert!(image_path_in(root, &format!("{hash}.j")).is_err());
        assert!(image_path_in(root, &format!("{hash}.jpegxl")).is_err());
        assert!(image_path_in(root, &format!("{}.jpg", "A".repeat(64))).is_err());
        assert!(image_path_in(root, "").is_err());
        assert!(thumb_path_in(root, "../x", 256).is_err());
        assert!(thumb_path_in(root, &hash, 512).is_err());
        assert_eq!(
            thumb_path_in(root, &hash, 1024).unwrap(),
            root.join("thumbs/1024").join(format!("{hash}.jpg"))
        );
        assert_eq!(images_dir(root), root.join("images"));
        let out = import(root, &[fixture("small.jpg")]);
        let r = &out.references[0];
        assert_eq!(
            image_path_in(root, &r.file).unwrap(),
            root.join("images").join(&r.file)
        );
        assert!(thumb_path_in(root, &r.hash, 256).unwrap().is_file());
    }

    // ---------- Plan 4 Task 3: the shared decode and thumbnail helpers ----------

    #[test]
    fn write_thumbs_matches_import() {
        let lib = tempfile::tempdir().unwrap();
        let out = import(lib.path(), &[fixture("small.jpg")]);
        let hash = &out.references[0].hash;
        let mine = tempfile::tempdir().unwrap();
        let d = decode_srgb(&fixture("small.jpg")).unwrap();
        write_thumbs(mine.path(), hash, &on_card(&d.rgba)).unwrap();
        for size in THUMB_SIZES {
            let read = |root: &Path| fs::read(thumb_path_in(root, hash, size).unwrap()).unwrap();
            assert!(read(mine.path()) == read(lib.path()), "{size} px differs");
        }
    }

    #[test]
    fn decode_srgb_too_large_unread() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.jpg");
        // Sparse on most file systems: set_len writes nothing. Its bytes are not an image, so
        // only the size check can explain TooLarge.
        fs::File::create(&big)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert!(matches!(decode_srgb(&big), Err(Skip::TooLarge(n)) if n == MAX_BYTES + 1));
    }

    #[test]
    fn decode_keeps_alpha() {
        let dir = tempfile::tempdir().unwrap();
        let png = dir.path().join("clear.png");
        let mut img = RgbaImage::from_pixel(4, 3, image::Rgba([10, 20, 30, 255]));
        img.put_pixel(1, 1, image::Rgba([0, 0, 0, 0]));
        img.save(&png).unwrap();
        let d = decode_srgb(&png).unwrap();
        assert_eq!((d.width, d.height), (4, 3));
        assert_eq!((d.ext, d.alpha), ("png", true));
        assert_eq!(d.rgba.get_pixel(1, 1).0[3], 0);
        assert_eq!(d.rgba.get_pixel(0, 0).0[3], 255);
    }

    // ---------- Artist update R1 ----------

    use crate::decode::tests as made;

    /// A folder with these files, by path below it.
    fn folder(files: &[(&str, Vec<u8>)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, bytes) in files {
            let p = dir.path().join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, bytes).unwrap();
        }
        dir
    }

    /// A different small picture for each `n`.
    fn dot(n: u8) -> Vec<u8> {
        let img = RgbImage::from_pixel(4, 4, Rgb([n, 0, 0]));
        made::encode(img, ImageFormat::Png)
    }

    fn titles(out: &ImportOutcome) -> Vec<&str> {
        out.references.iter().map(|r| r.title.as_str()).collect()
    }

    #[test]
    fn natural_order_in_folders_and_of_loose_files() {
        let names = [
            "p10.png",
            "P2.png",
            "p1.png",
            "p02b.png",
            "sub/s11.png",
            "sub/s9.png",
        ];
        let files: Vec<_> = names.iter().zip(1..).map(|(n, i)| (*n, dot(i))).collect();
        let (dir, lib) = (folder(&files), tempfile::tempdir().unwrap());
        let out = import(lib.path(), &[dir.path().to_path_buf()]);
        let want = ["p1", "P2", "p02b", "p10", "s9", "s11"];
        assert_eq!(titles(&out), want);
        let loose: Vec<_> = names.iter().map(|n| dir.path().join(n)).collect();
        let out = import(tempfile::tempdir().unwrap().path(), &loose);
        assert_eq!(titles(&out), want);
        assert_eq!(
            natural("a99999999999999999999999", "a100000000000000000000000"),
            Ordering::Less
        );
        assert_eq!(natural("a", "a"), Ordering::Equal);
    }

    #[test]
    fn each_file_keeps_its_folder() {
        let files = [("a.png", dot(1)), ("night/deep/b.png", dot(2))];
        let (dir, lib) = (folder(&files), tempfile::tempdir().unwrap());
        let root = dir.path().join("night");
        let mut paths = vec![root.clone(), dir.path().join("a.png")];
        let out = import(lib.path(), &paths);
        let folders = |o: &ImportOutcome| -> Vec<_> {
            o.references
                .iter()
                .map(|r| (r.title.clone(), r.folder.clone()))
                .collect()
        };
        let want = [("a".into(), None), ("b".into(), Some("night/deep".into()))];
        assert_eq!(folders(&out), want);
        // The crash list has each one's own too.
        paths.pop();
        let lib = tempfile::tempdir().unwrap();
        fs::create_dir_all(lib.path()).unwrap();
        let mut intake = Intake {
            pending: Some(Pending::open(lib.path())),
            ..Default::default()
        };
        import_paths_with(
            lib.path(),
            &HashMap::new(),
            &paths,
            &mut intake,
            &mut |_, _| true,
        );
        let left = crate::pending::read(lib.path());
        assert_eq!(left[0].folder.as_deref(), Some("night/deep"));
        // A whole drive has no name.
        #[cfg(windows)]
        {
            let of = |f: &str| folder_of(Path::new(f), &[PathBuf::from("D:\\")]);
            assert_eq!(of("D:\\x\\a.png").as_deref(), Some("x"));
            assert_eq!(of("D:\\a.png"), None);
        }
    }

    #[test]
    fn a_raw_beside_its_jpeg_is_left_out() {
        let files = [
            ("1.ARW", made::fake_raw(1200, 800)),
            ("1.jpg", made::fixture("baseline.jpg")),
            ("2.dng", made::fake_raw(1100, 800)),
            ("3.jpg", b"\xff\xd8\xff not a picture".to_vec()),
            ("3.nef", made::fake_raw(1300, 800)),
            ("other/2.jpg", made::fixture("progressive.jpg")),
        ];
        let (dir, lib) = (folder(&files), tempfile::tempdir().unwrap());
        let out = import(lib.path(), &[dir.path().to_path_buf()]);
        let mut got = titles(&out);
        got.sort_unstable();
        assert_eq!(got, ["1", "2", "2", "3"]);
        let skipped = &out.report.skipped;
        let paired = Skip::RawPaired("1.jpg".into());
        assert!(
            skipped.contains(&(dir.path().join("1.ARW"), paired)),
            "{skipped:?}"
        );
        assert_eq!(
            skipped.len(),
            2,
            "and the bad JPEG, whose RAW is used: {skipped:?}"
        );
        let raw = out.references.iter().find(|r| r.title == "3").unwrap();
        assert_eq!(raw.file, format!("{}.nef", raw.hash));
        assert_eq!((raw.width, raw.height), (800, 1300));
        let stored = fs::read(image_path_in(lib.path(), &raw.file).unwrap()).unwrap();
        assert!(stored == files[4].1, "the RAW itself is kept untouched");
    }

    #[test]
    fn new_skips_over_ipc() {
        let json = |s: Skip| serde_json::to_value(s).unwrap();
        let want = |kind: &str, detail: &str| serde_json::json!({"kind": kind, "detail": detail});
        assert_eq!(json(Skip::Raw("nef".into())), want("raw", "nef"));
        assert_eq!(json(Skip::Heic("heic".into())), want("heic", "heic"));
        assert_eq!(
            json(Skip::RawPaired("a.jpg".into())),
            want("rawPaired", "a.jpg")
        );
    }

    #[test]
    fn metadata_fills_the_empty_fields_at_the_fields_lengths() {
        let mut long = made::psd(&made::PSD, &[[1; 6]; 3]);
        // The by-line of the made PSD, longer than `set_field` accepts.
        let at = long.windows(6).position(|w| w == b"\0\x03Ana\x1c").unwrap();
        let name = [&200u16.to_be_bytes()[..], &[b'x'; 200]].concat();
        long.splice(at..at + 5, name);
        let grow = |b: &mut [u8]| {
            let n = u32::from_be_bytes(b[..4].try_into().unwrap()) + 197;
            b[..4].copy_from_slice(&n.to_be_bytes());
        };
        grow(&mut long[30..34]); // all resources
        let iptc = long.windows(6).position(|w| w == b"8BIM\x04\x04").unwrap();
        // 197 more bytes make its length odd or even: pad as the format asks.
        let len = u32::from_be_bytes(long[iptc + 8..iptc + 12].try_into().unwrap()) as usize;
        grow(&mut long[iptc + 8..iptc + 12]);
        assert_eq!(len % 2, 0, "so one byte of padding is due");
        long.insert(iptc + 12 + len + 197, 0);
        let all = u32::from_be_bytes(long[30..34].try_into().unwrap()) + 1;
        long[30..34].copy_from_slice(&all.to_be_bytes());

        let (dir, lib) = (folder(&[("name.psd", long)]), tempfile::tempdir().unwrap());
        let out = import(lib.path(), &[dir.path().join("name.psd")]);
        let r = &out.references[0];
        assert_eq!(r.title, "name", "the title stays the file's name");
        assert_eq!(r.creator.as_deref(), Some("x".repeat(120).as_str()));
        assert_eq!(r.credit.as_deref(), Some("(c) A"));
        assert_eq!(r.year, None);
    }

    #[test]
    fn a_name_never_picks_a_type_an_import_does_not_write() {
        let hash = "a".repeat(64);
        let ok = |ext: &str| image_path_in(Path::new("x"), &format!("{hash}.{ext}")).is_ok();
        for ext in ["jpg", "tiff", "psb", "svg", "pdf", "cr3", "srw"] {
            assert!(ok(ext), "{ext}");
        }
        for ext in ["exe", "html", "js", "svgz", "heic", "json", "tmp"] {
            assert!(!ok(ext), "{ext}");
        }
    }

    #[test]
    fn many_files_side_by_side_import_as_they_do_one_by_one() {
        let (dir, from) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let mut files = vec![];
        for i in 0..40u32 {
            let p = from.path().join(format!("{i:02}.png"));
            match i {
                5 | 20 => fs::write(&p, b"\x89PNG\r\n\x1a\n and then nothing").unwrap(),
                // The same file twice in one round, and once more in a later one.
                7 | 35 => drop(fs::copy(from.path().join("06.png"), &p).unwrap()),
                _ => RgbImage::from_pixel(40 + i, 30, Rgb([i as u8, 9, 9]))
                    .save(&p)
                    .unwrap(),
            }
            files.push(p);
        }
        let side = import(dir.path(), &files);
        let one = tempfile::tempdir().unwrap();
        let (mut known, mut titles, mut dups, mut bad) = (HashMap::new(), vec![], vec![], vec![]);
        for f in &files {
            let o = import_paths(one.path(), &known, std::slice::from_ref(f));
            titles.extend(o.references.iter().map(|r| r.title.clone()));
            known.extend(o.references.into_iter().map(|r| (r.hash, r.id)));
            dups.extend(o.report.duplicates);
            bad.extend(o.report.skipped);
        }
        let got: Vec<_> = side.references.iter().map(|r| r.title.clone()).collect();
        assert_eq!((got.len(), got), (36, titles));
        assert_eq!(
            (side.report.duplicates.len(), side.report.duplicates),
            (2, dups)
        );
        assert_eq!((side.report.skipped.len(), side.report.skipped), (2, bad));
        // Cancelled at the third: nothing is left of the ones made ready after it.
        let dir = tempfile::tempdir().unwrap();
        let mut intake = Intake::default();
        let o = import_paths_with(
            dir.path(),
            &HashMap::new(),
            &files,
            &mut intake,
            &mut |n, _| n < 2,
        );
        assert!(o.report.cancelled);
        for sub in ["images", "thumbs/256", "thumbs/1024"] {
            assert_eq!(
                fs::read_dir(dir.path().join(sub)).unwrap().count(),
                2,
                "{sub}"
            );
        }
    }
}
