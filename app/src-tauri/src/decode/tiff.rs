//! CMYK TIFF. `image` would answer with its own rough RGB, so the inks are read here.

use super::{Found, check_size, colour};
use crate::import::Skip;
use image::metadata::Orientation;
use image::{DynamicImage, RgbaImage};
use std::io::Cursor;
use tiff::decoder::{Decoder, DecodingResult, Limits};
use tiff::tags::Tag;
use tiff::{ColorType, TiffError};

/// The picture in sRGB, or `None` for a TIFF that is not CMYK (`image` reads those).
pub fn cmyk(bytes: &[u8], found: &mut Found) -> Result<Option<DynamicImage>, Skip> {
    let unreadable = |e: TiffError| match e {
        TiffError::UnsupportedError(_) => Skip::Unsupported(e.to_string()),
        _ => Skip::Unreadable(e.to_string()),
    };
    let mut d = Decoder::new(Cursor::new(bytes)).map_err(unreadable)?;
    let kind = d.colortype().map_err(unreadable)?;
    let channels = match kind {
        ColorType::CMYK(8 | 16) => 4,
        ColorType::CMYKA(8 | 16) => 5,
        _ => return Ok(None),
    };
    let (w, h) = d.dimensions().map_err(unreadable)?;
    check_size(
        w.into(),
        h.into(),
        channels * u64::from(kind.bit_depth() / 8),
    )?;
    if d.find_tag_unsigned::<u16>(Tag::PlanarConfiguration)
        .is_ok_and(|v| v == Some(2))
    {
        let why = "a CMYK TIFF with separate planes; save it with interleaved channels";
        return Err(Skip::Unsupported(why.into()));
    }
    let mut limits = Limits::default();
    limits.decoding_buffer_size = super::MAX_UNPACKED as usize;
    limits.intermediate_buffer_size = super::MAX_UNPACKED as usize;
    let mut d = d.with_limits(limits);
    let samples: Vec<u8> = match d.read_image().map_err(unreadable)? {
        DecodingResult::U8(v) => v,
        DecodingResult::U16(v) => v.iter().map(|v| (v >> 8) as u8).collect(),
        _ => return Err(Skip::Unsupported("a CMYK TIFF of an unusual depth".into())),
    };
    // Full ink is 255 here, unlike in a JPEG. The fifth channel is not shown.
    let ink: Vec<u8> = if channels == 5 {
        let pixels = samples.as_chunks::<5>().0;
        pixels
            .iter()
            .flat_map(|p| [p[0], p[1], p[2], p[3]])
            .collect()
    } else {
        samples
    };
    let icc = d.get_tag_u8_vec(Tag::IccProfile).ok();
    let (rgba, why) = colour::cmyk(icc.as_deref(), &ink);
    found.warnings.extend(why);
    found.xmp = d.get_tag_u8_vec(Tag::Unknown(700)).ok();
    let turn = d.find_tag_unsigned::<u8>(Tag::Orientation).ok().flatten();
    let turn = turn.and_then(Orientation::from_exif);
    found.orientation = turn.unwrap_or(Orientation::NoTransforms);
    let short = || Skip::Unreadable("the TIFF has fewer pixels than it says".into());
    let rgba = RgbaImage::from_raw(w, h, rgba).ok_or_else(short)?;
    Ok(Some(rgba.into()))
}
