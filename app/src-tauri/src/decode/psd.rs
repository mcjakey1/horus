//! Photoshop PSD and PSB: the flat picture at the end of the file, which Photoshop writes
//! unless "Maximize Compatibility" is off. Layers are not read.

use super::{Decoded, check_size, colour, meta};
use crate::import::Skip;
use image::RgbaImage;

/// The data of one image resource, by its number.
pub fn resource(mut b: &[u8], id: u16) -> Option<&[u8]> {
    loop {
        let [b'8', b'B', b'I', b'M', i0, i1, name, rest @ ..] = b else {
            return None;
        };
        // A Pascal string padded to an even length, its length byte included.
        let rest = rest.get(usize::from(*name) + usize::from(*name % 2 == 0)..)?;
        let (len, rest) = rest.split_first_chunk::<4>()?;
        let len = u32::from_be_bytes(*len) as usize;
        let data = rest.get(..len)?;
        if u16::from_be_bytes([*i0, *i1]) == id {
            return Some(data);
        }
        b = rest.get(len + len % 2..)?;
    }
}

struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Skip> {
        let (a, rest) = self
            .0
            .split_at_checked(n)
            .ok_or_else(|| Skip::Unreadable("the Photoshop file ends early".into()))?;
        self.0 = rest;
        Ok(a)
    }
    /// A big-endian number of `n` bytes.
    fn int(&mut self, n: usize) -> Result<usize, Skip> {
        let v = self.take(n)?.iter();
        Ok(v.fold(0u64, |v, &b| v << 8 | u64::from(b)) as usize)
    }
}

/// From the layer info, or at 16 and 32 bit from the block Photoshop puts it in instead.
fn layer_count(section: &[u8], big: bool) -> Option<i16> {
    let count = |b: &[u8]| Some(i16::from_be_bytes(*b.first_chunk()?));
    let mut c = Cursor(section);
    if c.int(if big { 8 } else { 4 }).ok()? > 0 {
        return count(c.0);
    }
    let mask = c.int(4).ok()?;
    c.take(mask).ok()?;
    loop {
        if !matches!(c.take(4).ok()?, b"8BIM" | b"8B64") {
            return None;
        }
        let key = c.take(4).ok()?;
        // These have a long length in a PSB.
        let long = [
            b"LMsk", b"Lr16", b"Lr32", b"Layr", b"Mt16", b"Mt32", b"Mtrn", b"Alph", b"FMsk",
            b"lnk2", b"FEid", b"FXid", b"PxSD",
        ];
        let long = big && long.iter().any(|k| *k == key);
        let len = c.int(if long { 8 } else { 4 }).ok()?;
        let data = c.take(len).ok()?;
        if matches!(key, b"Lr16" | b"Lr32") {
            return count(data);
        }
        c.take(len.next_multiple_of(4) - len).ok()?;
    }
}

pub fn decode(bytes: &[u8]) -> Result<Decoded, Skip> {
    let unsupported = |s: &str| Err(Skip::Unsupported(s.into()));
    let mut c = Cursor(bytes);
    c.take(4)?;
    let big = c.int(2)? == 2;
    c.take(6)?;
    let channels = c.int(2)?;
    let (h, w) = (c.int(4)?, c.int(4)?);
    let (depth, mode) = (c.int(2)?, c.int(2)?);
    let damaged = || Err(Skip::Unreadable("the Photoshop file is damaged".into()));
    // The format's own limits: past them the numbers are no size at all.
    if w.max(h) > if big { 300_000 } else { 30_000 } {
        return damaged();
    }
    check_size(w as u64, h as u64, 4)?;
    // Duotone's one channel is a good grey picture; its ink curves are not public.
    let colours = match mode {
        1 | 8 => 1,
        3 => 3,
        4 => 4,
        _ => {
            return unsupported(
                "a Photoshop colour mode Horus does not read; save as RGB, grey or CMYK",
            );
        }
    };
    let sample = match depth {
        8 => 1,
        16 => 2,
        _ => return unsupported("a Photoshop bit depth Horus does not read; save as 8 or 16 bit"),
    };
    if channels < colours || channels > 56 {
        return damaged();
    }
    let len = c.int(4)?;
    c.take(len)?;
    let len = c.int(4)?;
    let resources = c.take(len)?;
    let wide = if big { 8 } else { 4 };
    let len = c.int(wide)?;
    let layers = c.take(len)?;
    // A negative layer count: the first extra channel is the picture's transparency.
    let has_alpha = layer_count(layers, big).is_some_and(|n| n < 0) && channels > colours;
    // VersionInfo says in its fifth byte whether the flat picture is real.
    let flat = resource(resources, 1057).and_then(|v| v.get(4)) != Some(&0);
    if !flat || c.0.is_empty() {
        return unsupported(
            "saved without a flat picture; in Photoshop turn on Maximize Compatibility and save again",
        );
    }

    let used = colours + usize::from(has_alpha);
    let row = w * sample;
    let mut planes = vec![0u8; w * h * used];
    let put = |plane: &mut [u8], src: &[u8]| {
        // 16 bit: the high byte comes first.
        for (d, s) in plane.iter_mut().zip(src.iter().step_by(sample)) {
            *d = *s;
        }
    };
    match c.int(2)? {
        0 => {
            for line in planes.chunks_exact_mut(w) {
                put(line, c.take(row)?);
            }
        }
        1 => {
            let size = if big { 4 } else { 2 };
            let mut lengths = Cursor(c.take(h * channels * size)?);
            let mut buf = vec![0u8; row];
            for line in planes.chunks_exact_mut(w) {
                unpack(c.take(lengths.int(size)?)?, &mut buf);
                put(line, &buf);
            }
        }
        _ => return unsupported("a Photoshop compression Horus does not read"),
    }

    let (icc, plane) = (resource(resources, 1039), w * h);
    let mut warnings = vec![];
    let alpha = |i: usize| {
        if has_alpha {
            planes[colours * plane + i]
        } else {
            255
        }
    };
    // Photoshop blends a transparent picture onto white; take that white out again.
    let get = |ch: usize, i: usize| {
        let (v, a) = (i32::from(planes[ch * plane + i]), i32::from(alpha(i)));
        if a == 0 || a == 255 {
            return v as u8;
        }
        ((v - (255 - a)) * 255 / a).clamp(0, 255) as u8
    };
    let mut rgba: Vec<u8> = if colours == 4 {
        // Stored inverted: 0 is full ink.
        let ink: Vec<u8> = (0..plane)
            .flat_map(|i| [0, 1, 2, 3].map(|ch| 255 - get(ch, i)))
            .collect();
        let (rgba, why) = colour::cmyk(icc, &ink);
        warnings.extend(why);
        rgba
    } else {
        (0..plane)
            .flat_map(|i| [get(0, i), get(colours / 2, i), get(colours - 1, i), 255])
            .collect()
    };
    if colours < 4
        && let Some(icc) = icc
    {
        warnings.extend(colour::to_srgb(icc, &mut rgba, colours == 1).err());
    }
    for (i, p) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        p[3] = alpha(i);
    }
    let rgba = RgbaImage::from_raw(w as u32, h as u32, rgba).expect("w * h pixels");
    Ok(Decoded {
        meta: meta::read(
            resource(resources, 1058).as_slice(),
            resource(resources, 1060),
            Some(resources),
        ),
        warnings,
        ..Decoded::new(rgba, if big { "psb" } else { "psd" })
    })
}

/// PackBits. A short row leaves the rest of `out` as it was; a long one is cut.
fn unpack(mut src: &[u8], out: &mut [u8]) {
    let mut at = 0;
    while let [n, rest @ ..] = src {
        let left = out.len() - at;
        match *n as i8 {
            -128 => src = rest,
            n if n >= 0 => {
                let len = (n as usize + 1).min(rest.len());
                let k = len.min(left);
                out[at..at + k].copy_from_slice(&rest[..k]);
                (at, src) = (at + k, &rest[len..]);
            }
            n => {
                let Some((&v, next)) = rest.split_first() else {
                    return;
                };
                let k = (1 - isize::from(n)) as usize;
                let k = k.min(left);
                out[at..at + k].fill(v);
                (at, src) = (at + k, next);
            }
        }
    }
}
