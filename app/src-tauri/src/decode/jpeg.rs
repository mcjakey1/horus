//! JPEG through zune-jpeg itself (the decoder `image` uses): `image` hides CMYK values and
//! whether the file was cut off.

use super::{Decoded, check_size, colour, meta};
use crate::import::Skip;
use image::metadata::Orientation;
use image::{DynamicImage, RgbaImage};
use zune_core::bytestream::ZCursor;
use zune_core::colorspace::ColorSpace;
use zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;
use zune_jpeg::errors::DecodeErrors;

/// `importer.ts` looks for "cut off".
const CUT: &str = "the file is cut off; part of the picture is missing";
const NO_END: &str = "the end of this file is missing, so it may be cut off";

type Reader<'a> = JpegDecoder<ZCursor<&'a [u8]>>;

fn open(bytes: &[u8], strict: bool) -> Result<Reader<'_>, DecodeErrors> {
    let options = DecoderOptions::default()
        .set_max_width(usize::MAX)
        .set_max_height(usize::MAX)
        .set_strict_mode(strict);
    let mut d = JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    d.decode_headers()?;
    let out = match d.input_colorspace() {
        Some(ColorSpace::CMYK | ColorSpace::YCCK) => ColorSpace::CMYK,
        Some(ColorSpace::Luma) => ColorSpace::Luma,
        _ => ColorSpace::RGBA,
    };
    d.set_options(options.jpeg_set_out_colorspace(out));
    Ok(d)
}

fn unreadable(e: DecodeErrors) -> Skip {
    Skip::Unreadable(e.to_string())
}

/// What the webview needs to know, without decoding: the upright size, when it will show this
/// JPEG right by itself.
pub fn safe_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let d = open(bytes, false).ok()?;
    let (w, h) = d.output_dimensions()?;
    let rgb = d.output_colorspace()? != ColorSpace::CMYK;
    let grey = d.icc_profile().is_some_and(|icc| colour::is_grey(&icc));
    if !rgb || grey {
        return None;
    }
    let turned = d.exif().is_some_and(|e| orientation(e).is_some_and(turns));
    let (w, h) = (w as u32, h as u32);
    Some(if turned { (h, w) } else { (w, h) })
}

fn turns(o: Orientation) -> bool {
    use Orientation::{Rotate90, Rotate90FlipH, Rotate270, Rotate270FlipH};
    matches!(o, Rotate90 | Rotate270 | Rotate90FlipH | Rotate270FlipH)
}

fn orientation(exif: &[u8]) -> Option<Orientation> {
    Orientation::from_exif_chunk(exif)
}

/// `turn`: a camera RAW's own orientation, which rules over its preview's.
pub fn decode(bytes: &[u8], turn: Option<Orientation>) -> Result<Decoded, Skip> {
    let headers = open(bytes, false).map_err(unreadable)?;
    let (w, h) = headers.output_dimensions().unwrap_or((0, 0));
    check_size(w as u64, h as u64, 4)?;
    let progressive = headers.info().is_some_and(|i| i.sof.is_progressive());
    drop(headers);

    // Strict first: only that says whether anything is missing. Bytes after the end are fine
    // in it. A file without its end marker is whole when it decodes with one put back: a
    // baseline picture has then every block, a progressive one may lack its last scans.
    let run = |bytes: &[u8], strict| {
        let mut d = open(bytes, strict)?;
        let pixels = d.decode()?;
        Ok::<_, DecodeErrors>((
            pixels,
            d.output_colorspace(),
            [
                d.icc_profile(),
                d.exif().cloned(),
                d.xmp().cloned(),
                d.iptc().cloned(),
            ],
        ))
    };
    let mut warnings = vec![];
    let mut whole = true;
    let got = match run(bytes, true) {
        Err(e) if e.is_recoverable_eof() => {
            let ended = [bytes, &[0xff, 0xd9]].concat();
            whole = false;
            match run(&ended, true) {
                Ok(got) => {
                    if progressive {
                        warnings.push(NO_END.to_string());
                    }
                    Ok(got)
                }
                Err(_) => {
                    warnings.push(CUT.to_string());
                    run(&ended, false)
                }
            }
        }
        // Damaged or merely odd: show what there is and claim nothing.
        Err(_) => run(bytes, false),
        ok => ok,
    };
    let (pixels, space, [icc, exif, xmp, iptc]) = got.map_err(unreadable)?;

    let mut browser = whole;
    let grey = space == Some(ColorSpace::Luma);
    let rgba = if space == Some(ColorSpace::CMYK) {
        browser = false;
        // Every CMYK JPEG in the wild stores its inks inverted, as Adobe does.
        let ink: Vec<u8> = pixels.iter().map(|v| 255 - v).collect();
        drop(pixels);
        let (rgba, why) = colour::cmyk(icc.as_deref(), &ink);
        warnings.extend(why);
        rgba
    } else {
        let mut rgba = if grey {
            pixels.iter().flat_map(|&v| [v, v, v, 255]).collect()
        } else {
            pixels
        };
        if let Some(icc) = &icc {
            browser &= !colour::is_grey(icc);
            warnings.extend(colour::to_srgb(icc, &mut rgba, grey).err());
        }
        rgba
    };
    let rgba = RgbaImage::from_raw(w as u32, h as u32, rgba)
        .ok_or_else(|| Skip::Unreadable("the JPEG has fewer pixels than it says".into()))?;
    let mut img = DynamicImage::from(rgba);
    let turn = turn.or_else(|| orientation(exif.as_deref()?));
    img.apply_orientation(turn.unwrap_or(Orientation::NoTransforms));
    Ok(Decoded {
        browser,
        meta: meta::read(exif.as_deref().as_slice(), xmp.as_deref(), iptc.as_deref()),
        warnings,
        ..Decoded::new(img.into_rgba8(), "jpg")
    })
}
