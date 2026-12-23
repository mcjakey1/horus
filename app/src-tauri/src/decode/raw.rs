//! Camera RAW: never developed. The camera puts a finished JPEG inside; the largest one is
//! the picture.

use super::ifd::Ifd;
use super::{Decoded, jpeg, meta};
use crate::import::Skip;
use image::metadata::Orientation;

pub const EXTS: [&str; 10] = [
    "nef", "dng", "cr2", "cr3", "arw", "raf", "orf", "rw2", "pef", "srw",
];

/// Smaller than this on its long side is a thumbnail, not a preview to study.
const MIN_SIDE: u32 = 1000;

/// The RAW type by content. `ext`: the file's own extension, which names the kind where the
/// content only says "RAW", and is believed for a TIFF-like file.
pub fn detect(b: &[u8], ext: &str) -> Option<&'static str> {
    let known = EXTS.into_iter().find(|e| *e == ext);
    if b.starts_with(b"FUJIFILMCCD-RAW") {
        return Some("raf");
    }
    if b.get(4..12) == Some(b"ftypcrx ") {
        return Some("cr3");
    }
    let t = Ifd::parse(b)?;
    match b.get(2..4)? {
        b"RO" | b"RS" | b"OR" | b"SR" => return Some("orf"),
        b"U\0" => return Some("rw2"),
        _ => {}
    }
    if b.get(8..10) == Some(b"CR") {
        return Some("cr2");
    }
    let entries = t.entries(t.first);
    let first = |tag| {
        let e = entries.iter().find(|e| e.tag == tag)?;
        Some(t.ints(*e))
    };
    if entries.iter().any(|e| e.tag == 50706) {
        return Some("dng");
    }
    // A picture straight from the sensor: "colour filter array" or "linear RAW".
    let sensor = |v: Option<Vec<u32>>| v.is_some_and(|v| matches!(v[..], [32803 | 34892, ..]));
    let sub = |at: u32| {
        let entries = t.entries(at as usize);
        sensor(entries.iter().find(|e| e.tag == 262).map(|e| t.ints(*e)))
    };
    if sensor(first(262)) || first(330).unwrap_or_default().into_iter().any(sub) {
        // ponytail: a RAW under a wrong name is stored as .dng; only the name is off.
        return Some(known.unwrap_or("dng"));
    }
    known
}

pub fn decode(b: &[u8], ext: &'static str) -> Result<Decoded, Skip> {
    // CR3 keeps its EXIF in small TIFFs inside the boxes: CMT1 (camera), CMT2 (exposure).
    let boxed = |name: &[u8]| {
        let head = b.get(..b.len().min(1 << 16))?;
        let at = head.windows(4).position(|w| w == name)?;
        let len = u32::from_be_bytes(b.get(at.checked_sub(4)?..at)?.try_into().ok()?);
        b.get(at + 4..(at - 4).checked_add(len as usize)?)
    };
    let own: Vec<&[u8]> = if ext == "cr3" {
        [boxed(b"CMT1"), boxed(b"CMT2")]
            .into_iter()
            .flatten()
            .collect()
    } else {
        vec![b]
    };
    let turn = own
        .iter()
        .filter_map(|b| Ifd::parse(b))
        .find_map(|t| t.ints(t.tag(274)?).first().copied())
        .and_then(|v| Orientation::from_exif(v.try_into().ok()?));
    let mut found = previews(b);
    found.sort_by_key(|&(_, w, h)| std::cmp::Reverse(u64::from(w) * u64::from(h)));
    for (at, w, h) in found.into_iter().take(8) {
        if w.max(h) < MIN_SIDE {
            break;
        }
        let Ok(mut d) = jpeg::decode(&b[at..], turn) else {
            continue; // the RAW data itself can look like a JPEG
        };
        let theirs = std::mem::take(&mut d.meta);
        let mine = meta::read(&own, None, None);
        d.meta = meta::Meta {
            creator: mine.creator.or(theirs.creator),
            copyright: mine.copyright.or(theirs.copyright),
            year: mine.year.or(theirs.year),
        };
        d.ext = ext;
        d.raw = true;
        d.browser = false;
        d.warnings.clear(); // the bytes after the preview are the RAW, not a cut-off file
        return Ok(d);
    }
    Err(Skip::Raw(ext.into()))
}

/// Every JPEG a screen can show (8 bit, one or three channels): offset, width, height.
fn previews(b: &[u8]) -> Vec<(usize, u32, u32)> {
    let mut out = vec![];
    let mut at = 0;
    while let Some(i) = b.get(at..).and_then(|s| s.iter().position(|&v| v == 0xff)) {
        at += i;
        if b[at..].starts_with(&[0xff, 0xd8, 0xff])
            && let Some((w, h)) = frame(&b[at..])
        {
            out.push((at, w, h));
        }
        at += 1;
    }
    out
}

/// The size in a JPEG's frame header.
fn frame(b: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    // A crafted file cannot make this slow: a real header has a few dozen segments.
    for _ in 0..100 {
        let s = b.get(at..at + 10)?;
        if s[0] != 0xff {
            return None;
        }
        let len = usize::from(u16::from_be_bytes([s[2], s[3]]));
        match s[1] {
            0xff => at += 1,
            0xc0..=0xc2 => {
                let size = |i| u32::from(u16::from_be_bytes([s[i], s[i + 1]]));
                return (s[4] == 8 && matches!(s[9], 1 | 3)).then(|| (size(7), size(5)));
            }
            0xc4 | 0xdb | 0xdd | 0xe0..=0xef | 0xfe => at += 2 + len.max(2),
            _ => return None,
        }
    }
    None
}
