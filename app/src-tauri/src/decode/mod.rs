//! One way from a file's bytes to the picture an artist sees: upright, in sRGB, with its
//! transparency, its true size and what could not be read right. Thumbnails, crops, the
//! lightbox, the rebuild and Find similar's file search all come through `decode`.
//!
//! The files are untrusted. Each one is decoded on a thread of its own: a panic there is a
//! skipped file, and the thread has a stack that deeply nested SVG and PDF cannot overflow
//! (an overflow would end the app; nothing catches it).

mod colour;
mod ifd;
mod jpeg;
mod meta;
mod openexr;
mod psd;
mod raw;
mod tiff;
mod vector;

use crate::import::Skip;
use image::metadata::Orientation;
use image::{
    AnimationDecoder, DynamicImage, ImageDecoder, ImageError, ImageFormat, ImageReader, RgbaImage,
};
pub use meta::Meta;
use std::io::Cursor;
use std::sync::mpsc;
use std::time::Duration;

/// About 16,000 x 16,000 pixels, and what they may take unpacked in the file's own depth.
const MAX_PIXELS: u64 = 1 << 28;
const MAX_UNPACKED: u64 = 2 << 30;

const STACK: usize = 256 << 20; // reserved, not used: pages are only taken when touched

/// SVG and PDF are programs: a small file can ask for hours of drawing.
const DRAW_LIMIT: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub struct Decoded {
    pub rgba: RgbaImage,
    /// Of `rgba`, so upright. For a RAW this is the camera's preview.
    pub width: u32,
    pub height: u32,
    /// `images/<hash>.<ext>`.
    pub ext: &'static str,
    /// Some pixel lets the background through.
    pub alpha: bool,
    /// More than one frame. `rgba` is the first.
    pub animated: bool,
    /// The webview shows the original file exactly like `rgba`.
    pub browser: bool,
    /// The camera's preview inside a RAW.
    pub raw: bool,
    pub meta: Meta,
    /// Problems that did not stop the decode.
    pub warnings: Vec<String>,
}

impl Decoded {
    fn new(rgba: RgbaImage, ext: &'static str) -> Self {
        Decoded {
            width: rgba.width(),
            height: rgba.height(),
            ext,
            alpha: rgba.pixels().any(|p| p.0[3] < 255),
            animated: false,
            browser: false,
            raw: false,
            meta: Meta::default(),
            warnings: vec![],
            rgba,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Jpeg,
    /// What `image` decodes, and the stored extension.
    Raster(ImageFormat, &'static str),
    Psd,
    Svg,
    Pdf,
    Raw(&'static str),
}

pub fn is_raw_ext(ext: &str) -> bool {
    raw::EXTS.contains(&ext)
}

/// The type by content; `ext` (lower case) only helps where content does not say. The start
/// of a file is enough for all but some RAW files, which then look like a TIFF.
pub fn detect(b: &[u8], ext: &str) -> Result<Kind, Skip> {
    use ImageFormat::{Bmp, Gif, Hdr, OpenExr, Png, Tga, Tiff, WebP};
    // Before TIFF: most RAW files are TIFF files.
    if let Some(raw) = raw::detect(b, ext) {
        return Ok(Kind::Raw(raw));
    }
    let starts = |magic: &[u8]| b.starts_with(magic);
    if starts(b"\xff\xd8\xff") {
        return Ok(Kind::Jpeg);
    }
    if starts(b"8BPS\0\x01") || starts(b"8BPS\0\x02") {
        return Ok(Kind::Psd);
    }
    if b.get(4..8) == Some(b"ftyp") {
        let len = b
            .get(..4)
            .map_or(0, |v| u32::from_be_bytes([v[0], v[1], v[2], v[3]]));
        let brands = b.get(8..b.len().min(len as usize)).unwrap_or_default();
        let brands = brands.as_chunks::<4>().0;
        let any = |names: &[&[u8; 4]]| brands.iter().any(|b| names.contains(&b));
        // An AVIF also claims `mif1`, so it is asked first.
        if any(&[b"avif", b"avis"]) {
            return Err(Skip::Unsupported("AVIF".into()));
        }
        if any(&[
            b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1",
            b"msf1",
        ]) {
            let name = if ext == "heif" { "heif" } else { "heic" };
            return Err(Skip::Heic(name.into()));
        }
    }
    let raster = |format, ext| Ok(Kind::Raster(format, ext));
    match image::guess_format(b) {
        Ok(Png) => return raster(Png, "png"),
        Ok(Gif) => return raster(Gif, "gif"),
        Ok(WebP) => return raster(WebP, "webp"),
        Ok(Tiff) => return raster(Tiff, "tiff"),
        Ok(Bmp) => return raster(Bmp, "bmp"),
        Ok(Hdr) => return raster(Hdr, "hdr"),
        Ok(OpenExr) => return raster(OpenExr, "exr"),
        _ => {}
    }
    let head = &b[..b.len().min(1024)];
    let has = |what: &[u8]| head.windows(what.len()).any(|w| w == what);
    if has(b"%PDF-") {
        return Ok(Kind::Pdf);
    }
    let xml = String::from_utf8_lossy(head);
    let xml = xml.trim_start_matches(|c: char| c == '\u{feff}' || c.is_whitespace());
    if xml.starts_with('<') && (ext == "svg" || has(b"<svg")) {
        return Ok(Kind::Svg);
    }
    // TGA has no mark at its start: its name, and a header that can be one.
    if ext == "tga" && matches!(b, [_, 0 | 1, 1..=3 | 9..=11, ..]) {
        return raster(Tga, "tga");
    }
    Err(Skip::Unsupported("unrecognised file type".into()))
}

/// Decodes a whole file. `ext` is its extension, lower case, without the dot.
pub fn decode(bytes: Vec<u8>, ext: &str) -> Result<Decoded, Skip> {
    let kind = detect(&bytes, ext)?;
    let failed = || Skip::Unreadable("the image decoder failed on this file".into());
    let (send, done) = mpsc::sync_channel(1);
    // Nobody listens any more after the time limit, which is no error here.
    let work = move || send.send(run(bytes, kind)).unwrap_or_default();
    std::thread::Builder::new()
        .name("decode".into())
        .stack_size(STACK)
        .spawn(work)
        .map_err(|e| Skip::Unreadable(e.to_string()))?;
    if !matches!(kind, Kind::Svg | Kind::Pdf) {
        return done.recv().unwrap_or_else(|_| Err(failed()));
    }
    // ponytail: past the limit the thread is left to finish by itself (neither crate can be
    // stopped); a child process would be needed to end it.
    match done.recv_timeout(DRAW_LIMIT) {
        Ok(got) => got,
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(failed()),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            Err(Skip::Unreadable("the drawing takes too long".into()))
        }
    }
}

fn run(bytes: Vec<u8>, kind: Kind) -> Result<Decoded, Skip> {
    match kind {
        Kind::Jpeg => jpeg::decode(&bytes, None),
        Kind::Raster(format, ext) => raster(&bytes, format, ext),
        Kind::Psd => psd::decode(&bytes),
        Kind::Svg => vector::svg(&bytes),
        Kind::Pdf => vector::pdf(bytes),
        Kind::Raw(ext) => raw::decode(&bytes, ext),
    }
}

/// The upright size of a JPEG the webview can show by itself, from its header alone.
pub fn browser_jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    let jpeg = matches!(detect(bytes, "jpg"), Ok(Kind::Jpeg));
    let size = || jpeg::safe_size(bytes);
    jpeg.then(|| std::panic::catch_unwind(size).ok().flatten())?
}

fn check_size(w: u64, h: u64, pixel_bytes: u64) -> Result<(), Skip> {
    if w == 0 || h == 0 {
        return Err(Skip::Unreadable("the picture has no size".into()));
    }
    let bytes = w.saturating_mul(h).saturating_mul(pixel_bytes);
    if w.saturating_mul(h) > MAX_PIXELS || bytes > MAX_UNPACKED {
        // Not `TooLarge`, which the window words as the size of the file.
        return Err(Skip::Unreadable(
            "too many pixels to open; save a smaller copy".into(),
        ));
    }
    Ok(())
}

fn decode_skip(e: ImageError) -> Skip {
    match e {
        ImageError::Unsupported(_) => Skip::Unsupported(e.to_string()),
        _ => Skip::Unreadable(e.to_string()),
    }
}

fn raster(bytes: &[u8], format: ImageFormat, ext: &'static str) -> Result<Decoded, Skip> {
    let mut found = Found::default();
    let mut own = None;
    if format == ImageFormat::Tiff {
        own = tiff::cmyk(bytes, &mut found)?;
    }
    if format == ImageFormat::OpenExr {
        own = openexr::without_rgb(bytes)?;
    }
    let img = match own {
        Some(img) => img,
        None => found.read(bytes, format)?,
    };
    let grey = matches!(
        img,
        DynamicImage::ImageLuma8(_)
            | DynamicImage::ImageLuma16(_)
            | DynamicImage::ImageLumaA8(_)
            | DynamicImage::ImageLumaA16(_)
    );
    let mut rgba = match img {
        DynamicImage::ImageRgb32F(_) | DynamicImage::ImageRgba32F(_) => {
            let mut linear = img.into_rgba32f();
            if format == ImageFormat::OpenExr {
                for p in linear.pixels_mut() {
                    let a = p.0[3]; // EXR stores colour times alpha
                    if a > 0.0 && a < 1.0 {
                        p.0[..3].iter_mut().for_each(|v| *v /= a);
                    }
                }
            }
            let (w, h) = linear.dimensions();
            RgbaImage::from_raw(w, h, colour::tone_map(&linear)).expect("as many pixels")
        }
        img => img.into_rgba8(),
    };
    // Old programs leave the fourth channel at zero and mean nothing by it.
    if matches!(format, ImageFormat::Tga | ImageFormat::Bmp) && rgba.pixels().all(|p| p.0[3] == 0) {
        rgba.pixels_mut().for_each(|p| p.0[3] = 255);
    }
    let mut browser = matches!(
        format,
        ImageFormat::Png | ImageFormat::Gif | ImageFormat::WebP
    );
    if let Some(icc) = &found.icc {
        browser &= !colour::is_grey(icc);
        found
            .warnings
            .extend(colour::to_srgb(icc, &mut rgba, grey).err());
    }
    let mut upright = DynamicImage::from(rgba);
    upright.apply_orientation(found.orientation);
    // Only JPEG is turned the same way by every webview.
    browser &= found.orientation == Orientation::NoTransforms;
    let exif = found.exif.as_deref();
    let exif = exif.or((format == ImageFormat::Tiff).then_some(bytes));
    Ok(Decoded {
        animated: animated(bytes, format),
        browser,
        meta: meta::read(exif.as_slice(), found.xmp.as_deref(), found.iptc.as_deref()),
        warnings: found.warnings,
        ..Decoded::new(upright.into_rgba8(), ext)
    })
}

/// What came with the pixels.
struct Found {
    icc: Option<Vec<u8>>,
    exif: Option<Vec<u8>>,
    xmp: Option<Vec<u8>>,
    iptc: Option<Vec<u8>>,
    orientation: Orientation,
    warnings: Vec<String>,
}

impl Default for Found {
    fn default() -> Self {
        Found {
            icc: None,
            exif: None,
            xmp: None,
            iptc: None,
            orientation: Orientation::NoTransforms,
            warnings: vec![],
        }
    }
}

impl Found {
    fn read(&mut self, bytes: &[u8], format: ImageFormat) -> Result<DynamicImage, Skip> {
        let reader = ImageReader::with_format(Cursor::new(bytes), format);
        let mut d = reader.into_decoder().map_err(decode_skip)?;
        let (w, h) = d.dimensions();
        check_size(w.into(), h.into(), d.color_type().bytes_per_pixel().into())?;
        let mut limits = image::Limits::no_limits();
        limits.max_alloc = Some(2 * MAX_UNPACKED);
        d.set_limits(limits).map_err(decode_skip)?;
        self.icc = d.icc_profile().unwrap_or_else(|_| {
            let why = "ICC profile could not be read; colours left unconverted";
            self.warnings.push(why.into());
            None
        });
        self.orientation = d.orientation().unwrap_or_else(|_| {
            self.warnings
                .push("EXIF orientation could not be read".into());
            Orientation::NoTransforms
        });
        self.exif = d.exif_metadata().ok().flatten();
        self.xmp = d.xmp_metadata().ok().flatten();
        if format == ImageFormat::Tiff {
            // `image` reads a TIFF's profile but not its orientation in every version.
            let t = ifd::Ifd::parse(bytes);
            let turn = t.and_then(|t| t.ints(t.tag(274)?).first().copied());
            let turn = turn.and_then(|v| Orientation::from_exif(v.try_into().ok()?));
            self.orientation = turn.unwrap_or(self.orientation);
        }
        DynamicImage::from_decoder(d).map_err(decode_skip)
    }
}

/// Two frames that can be shown make an animation.
fn animated(bytes: &[u8], format: ImageFormat) -> bool {
    use image::codecs::{gif::GifDecoder, png::PngDecoder, webp::WebPDecoder};
    fn two<'a>(d: impl AnimationDecoder<'a>) -> bool {
        d.into_frames().take(2).filter(Result::is_ok).count() == 2
    }
    let r = Cursor::new(bytes);
    match format {
        ImageFormat::Gif => GifDecoder::new(r).is_ok_and(two),
        ImageFormat::WebP => WebPDecoder::new(r).is_ok_and(|d| d.has_animation() && two(d)),
        ImageFormat::Png => PngDecoder::new(r)
            .is_ok_and(|d| d.is_apng().unwrap_or(false) && d.apng().is_ok_and(two)),
        _ => false,
    }
}

#[cfg(test)]
pub(crate) mod tests;
