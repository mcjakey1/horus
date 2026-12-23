use super::*;
use image::{GrayImage, Luma, Rgb, RgbImage, Rgba};
use std::path::Path;

pub(crate) fn fixture(name: &str) -> Vec<u8> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/decode");
    std::fs::read(dir.join(name)).unwrap()
}

fn ok(bytes: impl Into<Vec<u8>>, ext: &str) -> Decoded {
    decode(bytes.into(), ext).unwrap_or_else(|e| panic!("{ext}: {e:?}"))
}

fn err(bytes: impl Into<Vec<u8>>, ext: &str) -> Skip {
    match decode(bytes.into(), ext) {
        Ok(d) => panic!("{ext} decoded to {} x {}", d.width, d.height),
        Err(e) => e,
    }
}

fn near(d: &Decoded, x: u32, y: u32, want: [u8; 3], by: u8) {
    let p = d.rgba.get_pixel(x, y).0;
    let close = p.iter().zip(want).all(|(a, b)| a.abs_diff(b) <= by);
    assert!(close, "at {x},{y}: {p:?}, not {want:?}");
}

pub(crate) fn encode(img: impl Into<DynamicImage>, format: ImageFormat) -> Vec<u8> {
    let mut out = Cursor::new(vec![]);
    img.into().write_to(&mut out, format).unwrap();
    out.into_inner()
}

/// Left half red, right half blue: shows a turn, a flip and a swapped channel.
fn two_tone(w: u32, h: u32) -> RgbImage {
    let half = |x| {
        if x < w / 2 {
            [220, 30, 20]
        } else {
            [20, 40, 210]
        }
    };
    RgbImage::from_fn(w, h, |x, _| Rgb(half(x)))
}

/// A little-endian TIFF directory: (tag, kind, count, value or offset), then `rest`.
fn tiff_head(magic: &[u8; 4], entries: &[(u16, u16, u32, u32)], rest: &[u8]) -> Vec<u8> {
    let mut b = magic.to_vec();
    b.extend(8u32.to_le_bytes());
    b.extend((entries.len() as u16).to_le_bytes());
    for (tag, kind, count, value) in entries {
        b.extend(tag.to_le_bytes());
        b.extend(kind.to_le_bytes());
        b.extend(count.to_le_bytes());
        b.extend(value.to_le_bytes());
    }
    b.extend([0; 4]);
    b.extend(rest);
    b
}

const II: &[u8; 4] = b"II*\0";

/// A camera's RAW as far as Horus looks: turned a quarter, a small and a large JPEG inside.
pub(crate) fn fake_raw(w: u32, h: u32) -> Vec<u8> {
    let small = encode(two_tone(160, 120), ImageFormat::Jpeg);
    let large = encode(two_tone(w, h), ImageFormat::Jpeg);
    let sensor = [(262, 3, 1, 32803), (274, 3, 1, 6)];
    let rest = [small, vec![7; 500], large, vec![9; 3000]].concat();
    tiff_head(II, &sensor, &rest)
}

// ---------- colour ----------

#[test]
fn cmyk_jpeg_by_its_profile() {
    // The fixture's profile makes full cyan a mid grey (LittleCMS agrees); the plain formula
    // would show cyan.
    let d = ok(fixture("cmyk_icc.jpg"), "jpg");
    near(&d, 4, 8, [119, 119, 119], 3);
    near(&d, 28, 8, [255, 255, 255], 3);
    assert!(d.warnings.is_empty(), "{:?}", d.warnings);
    assert!(!d.browser && !d.alpha);
}

#[test]
fn cmyk_and_ycck_jpeg_without_a_profile_are_approximate() {
    for name in ["cmyk.jpg", "ycck.jpg"] {
        let d = ok(fixture(name), "jpg");
        near(&d, 4, 8, [0, 255, 255], 6);
        near(&d, 28, 8, [255, 255, 255], 6);
        assert_eq!(d.warnings, [colour::APPROXIMATE], "{name}");
        assert!(!d.browser);
    }
}

fn cmyk_tiff(icc: Option<&[u8]>) -> Vec<u8> {
    use ::tiff::encoder::{TiffEncoder, colortype::CMYK8};
    let mut out = Cursor::new(vec![]);
    let mut enc = TiffEncoder::new(&mut out).unwrap();
    let mut img = enc.new_image::<CMYK8>(2, 1).unwrap();
    if let Some(icc) = icc {
        let tag = ::tiff::tags::Tag::IccProfile;
        img.encoder().write_tag(tag, icc).unwrap();
    }
    img.write_data(&[255, 0, 0, 0, 0, 0, 0, 0]).unwrap();
    out.into_inner()
}

#[test]
fn cmyk_tiff_by_its_profile_and_without() {
    let d = ok(cmyk_tiff(Some(&fixture("cmyk.icc"))), "tif");
    near(&d, 0, 0, [119, 119, 119], 2);
    near(&d, 1, 0, [255, 255, 255], 2);
    assert!(d.warnings.is_empty() && !d.browser);
    assert_eq!(d.ext, "tiff");
    let d = ok(cmyk_tiff(None), "tif");
    near(&d, 0, 0, [0, 255, 255], 0);
    assert_eq!(d.warnings, [colour::APPROXIMATE]);
}

fn png_with(icc: &[u8], img: DynamicImage) -> Vec<u8> {
    use image::ImageEncoder;
    let mut out = vec![];
    let mut enc = image::codecs::png::PngEncoder::new(&mut out);
    enc.set_icc_profile(icc.to_vec()).unwrap();
    let (w, h, kind) = (img.width(), img.height(), img.color().into());
    enc.write_image(img.as_bytes(), w, h, kind).unwrap();
    out
}

#[test]
fn grey_profile_is_used_and_kept_from_the_webview() {
    let icc = fixture("grey.icc");
    let d = ok(
        png_with(&icc, GrayImage::from_pixel(4, 4, Luma([128])).into()),
        "png",
    );
    near(&d, 1, 1, [188, 188, 188], 1); // linear light
    assert!(d.warnings.is_empty() && !d.browser, "{:?}", d.warnings);
    // Its transparency survives.
    let clear = image::GrayAlphaImage::from_pixel(4, 4, image::LumaA([128, 40]));
    let d = ok(png_with(&icc, clear.into()), "png");
    assert_eq!(d.rgba.get_pixel(0, 0).0[3], 40);
    near(&d, 1, 1, [188, 188, 188], 1);
}

#[test]
fn a_profile_that_does_not_fit_is_a_warning() {
    let rgb = || DynamicImage::from(RgbImage::from_pixel(4, 4, Rgb([10, 200, 30])));
    for icc in [
        fixture("grey.icc"),
        fixture("cmyk.icc"),
        b"nonsense".to_vec(),
    ] {
        let d = ok(png_with(&icc, rgb()), "png");
        near(&d, 0, 0, [10, 200, 30], 0);
        assert_eq!(d.warnings.len(), 1);
    }
}

#[test]
fn each_warning_reaches_the_line_the_window_has_for_it() {
    // `WARNED` in importer.ts, first match wins.
    let colour = |s: &str| {
        let s = s.to_lowercase();
        ["icc", "color", "colour", "profile", "cmyk", "ycck"]
            .iter()
            .any(|w| s.contains(w))
    };
    assert!(colour(colour::APPROXIMATE));
    let cut = fixture("baseline.jpg");
    let d = ok(&cut[..cut.len() / 2], "jpg");
    assert!(!colour(&d.warnings[0]) && d.warnings[0].contains("cut"));
}

// ---------- JPEG that ends early ----------

#[test]
fn a_cut_off_jpeg_is_shown_with_a_warning() {
    for name in ["baseline.jpg", "progressive.jpg"] {
        let b = fixture(name);
        let d = ok(&b[..b.len() * 6 / 10], "jpg");
        assert_eq!((d.width, d.height), (200, 160));
        assert_eq!(d.warnings.len(), 1, "{name}");
        assert!(d.warnings[0].contains("cut off"), "{name}");
    }
}

#[test]
fn a_whole_jpeg_gives_no_false_alarm() {
    for name in ["baseline.jpg", "progressive.jpg"] {
        let b = fixture(name);
        let whole = ok(b.clone(), "jpg");
        assert!(whole.warnings.is_empty() && whole.browser, "{name}");
        // Cameras and phones leave other data after the picture.
        let d = ok([&b[..], &[0; 4096], b"trailer"].concat(), "jpg");
        assert!(d.warnings.is_empty(), "{name}: {:?}", d.warnings);
    }
    // Every block is there; only the two bytes that say "the end" are not.
    let b = fixture("baseline.jpg");
    let d = ok(&b[..b.len() - 2], "jpg");
    assert!(d.warnings.is_empty(), "{:?}", d.warnings);
    assert_eq!(d.rgba, ok(b, "jpg").rgba);
}

// ---------- transparency, animation, orientation ----------

#[test]
fn alpha_only_when_something_is_transparent() {
    let mut img = RgbaImage::from_pixel(4, 4, Rgba([9, 9, 9, 255]));
    assert!(!ok(encode(img.clone(), ImageFormat::Png), "png").alpha);
    img.put_pixel(2, 2, Rgba([9, 9, 9, 254]));
    assert!(ok(encode(img, ImageFormat::Png), "png").alpha);
}

pub(crate) fn gif(frames: usize) -> Vec<u8> {
    let mut out = vec![];
    let mut enc = image::codecs::gif::GifEncoder::new(&mut out);
    for i in 0..frames {
        let img = RgbaImage::from_pixel(6, 4, Rgba([(i as u8).wrapping_mul(90), 40, 40, 255]));
        enc.encode_frame(image::Frame::new(img)).unwrap();
    }
    drop(enc);
    out
}

/// A still PNG made into an APNG with `frames` equal frames.
fn apng(frames: u32) -> Vec<u8> {
    fn chunk(out: &mut Vec<u8>, name: &[u8], data: &[u8]) {
        let body = [name, data].concat();
        out.extend((data.len() as u32).to_be_bytes());
        out.extend(&body);
        let mut crc = !0u32;
        for b in body {
            crc ^= u32::from(b);
            for _ in 0..8 {
                crc = if crc & 1 == 1 {
                    crc >> 1 ^ 0xedb8_8320
                } else {
                    crc >> 1
                };
            }
        }
        out.extend((!crc).to_be_bytes());
    }
    let png = encode(two_tone(6, 4), ImageFormat::Png);
    let (mut out, mut at, mut data) = (png[..8].to_vec(), 8, vec![]);
    while at < png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        let (name, body) = (&png[at + 4..at + 8], &png[at + 8..at + 8 + len]);
        match name {
            b"IHDR" => {
                chunk(&mut out, name, body);
                chunk(&mut out, b"acTL", &[frames.to_be_bytes(), [0; 4]].concat());
            }
            b"IDAT" => data.extend_from_slice(body),
            _ => {}
        }
        at += 12 + len;
    }
    let control = |seq: u32| {
        let head = [seq, 6, 4, 0, 0].map(u32::to_be_bytes).concat();
        [&head[..], &[0, 1, 0, 10, 0, 0]].concat()
    };
    chunk(&mut out, b"fcTL", &control(0));
    chunk(&mut out, b"IDAT", &data);
    for i in 1..frames {
        chunk(&mut out, b"fcTL", &control(2 * i - 1));
        chunk(
            &mut out,
            b"fdAT",
            &[&(2 * i).to_be_bytes()[..], &data].concat(),
        );
    }
    chunk(&mut out, b"IEND", &[]);
    out
}

#[test]
fn animated_means_more_than_one_frame() {
    assert!(ok(gif(2), "gif").animated);
    assert!(!ok(gif(1), "gif").animated);
    assert!(ok(apng(2), "png").animated);
    assert!(!ok(apng(1), "png").animated);
    assert!(!ok(encode(two_tone(4, 4), ImageFormat::Png), "png").animated);
    // One lossless frame, as `image` writes it, wrapped by hand into an animation.
    let still = encode(two_tone(6, 4), ImageFormat::WebP);
    assert!(!ok(still.clone(), "webp").animated);
    let frame = [&[0; 6][..], &[5, 0, 0, 3, 0, 0, 100, 0, 0, 0], &still[12..]].concat();
    let part = |name: &[u8], body: &[u8]| [name, &(body.len() as u32).to_le_bytes(), body].concat();
    let webp = |n: usize| {
        let mut b = b"WEBP".to_vec();
        b.extend(part(b"VP8X", &[2, 0, 0, 0, 5, 0, 0, 3, 0, 0]));
        b.extend(part(b"ANIM", &[0; 6]));
        (0..n).for_each(|_| b.extend(part(b"ANMF", &frame)));
        part(b"RIFF", &b)
    };
    assert!(ok(webp(2), "webp").animated);
    assert!(!ok(webp(1), "webp").animated);
}

#[test]
fn a_turned_webp_or_png_is_upright_and_kept_from_the_webview() {
    use image::ImageEncoder;
    let exif = tiff_head(b"II*\0", &[(0x0112, 3, 1, 6)], &[]); // a quarter turn clockwise
    let img = two_tone(6, 4);
    let (mut webp, mut png) = (vec![], vec![]);
    let rgb = image::ExtendedColorType::Rgb8;
    let mut e = image::codecs::webp::WebPEncoder::new_lossless(&mut webp);
    e.set_exif_metadata(exif.clone()).unwrap();
    e.write_image(&img, 6, 4, rgb).unwrap();
    let mut e = image::codecs::png::PngEncoder::new(&mut png);
    e.set_exif_metadata(exif).unwrap();
    e.write_image(&img, 6, 4, rgb).unwrap();
    for (bytes, ext) in [(webp, "webp"), (png, "png")] {
        let d = ok(bytes, ext);
        assert_eq!((d.width, d.height, d.browser), (4, 6, false), "{ext}");
        near(&d, 2, 0, [220, 30, 20], 0);
        near(&d, 2, 5, [20, 40, 210], 0);
    }
}

// ---------- RAW, HEIC, AVIF ----------

#[test]
fn raw_shows_the_large_preview_upright() {
    let d = ok(fake_raw(1200, 800), "nef");
    assert_eq!(
        (d.width, d.height),
        (800, 1200),
        "turned by the RAW's own tag"
    );
    near(&d, 400, 100, [220, 30, 20], 6);
    near(&d, 400, 1100, [20, 40, 210], 6);
    assert_eq!((d.ext, d.raw, d.browser), ("nef", true, false));
    assert!(d.warnings.is_empty());
}

#[test]
fn raw_with_only_a_small_preview_is_skipped() {
    assert_eq!(err(fake_raw(999, 700), "nef"), Skip::Raw("nef".into()));
    // Not the TIFF decoder's reading of its first, tiny picture.
    assert_eq!(err(fake_raw(300, 200), "tif"), Skip::Raw("dng".into()));
}

#[test]
fn raw_types_by_content() {
    let kind = |b: &[u8], ext| detect(b, ext).unwrap();
    assert_eq!(kind(b"FUJIFILMCCD-RAW 0201", ""), Kind::Raw("raf"));
    assert_eq!(
        kind(b"\0\0\0\x18ftypcrx \0\0\0\x01crx isom", ""),
        Kind::Raw("cr3")
    );
    assert_eq!(kind(b"IIRO\x08\0\0\0\0\0", ""), Kind::Raw("orf"));
    assert_eq!(kind(b"IIU\0\x08\0\0\0\0\0", ""), Kind::Raw("rw2"));
    assert_eq!(
        kind(b"II*\0\x10\0\0\0CR\x02\0\0\0\0\0", ""),
        Kind::Raw("cr2")
    );
    let dng = tiff_head(II, &[(50706, 1, 4, 1)], &[]);
    assert_eq!(kind(&dng, "tif"), Kind::Raw("dng"));
    // The sensor's picture is often in a second directory.
    let sub = tiff_head(
        II,
        &[(330, 4, 1, 26)],
        &tiff_head(II, &[(262, 3, 1, 32803)], &[])[8..],
    );
    assert_eq!(kind(&sub, "arw"), Kind::Raw("arw"));
    // A scan stays a TIFF.
    let scan = tiff_head(II, &[(262, 3, 1, 2)], &[]);
    assert_eq!(kind(&scan, "tif"), Kind::Raster(ImageFormat::Tiff, "tiff"));
}

#[test]
fn heic_is_named_and_avif_is_not_heic() {
    let ftyp = |brands: &[u8]| {
        let len = 8 + brands.len() as u32;
        [&len.to_be_bytes()[..], b"ftyp", brands, b"later mif1"].concat()
    };
    let heic = |ext: &str| Skip::Heic(ext.into());
    assert_eq!(err(ftyp(b"heic\0\0\0\0mif1heic"), "heic"), heic("heic"));
    assert_eq!(err(ftyp(b"mif1\0\0\0\0mif1heic"), "jpg"), heic("heic"));
    assert_eq!(err(ftyp(b"mif1\0\0\0\0"), "heif"), heic("heif"));
    for avif in [&b"avif\0\0\0\0mif1miaf"[..], b"mif1\0\0\0\0avifmif1"] {
        assert!(matches!(err(ftyp(avif), "avif"), Skip::Unsupported(_)));
    }
    assert!(matches!(
        err(ftyp(b"isom\0\0\x02\0isomiso2"), "mp4"),
        Skip::Unsupported(_)
    ));
}

// ---------- the other formats ----------

#[test]
fn bmp_and_tga() {
    let bmp = ok(encode(two_tone(8, 4), ImageFormat::Bmp), "bmp");
    let tga = ok(encode(two_tone(8, 4), ImageFormat::Tga), "tga");
    for (d, ext) in [(bmp, "bmp"), (tga, "tga")] {
        near(&d, 0, 0, [220, 30, 20], 0);
        near(&d, 7, 3, [20, 40, 210], 0);
        assert_eq!((d.ext, d.browser, d.alpha), (ext, false, false));
    }
    // A fourth channel nobody filled in is not transparency.
    let empty = RgbaImage::from_pixel(4, 4, Rgba([50, 60, 70, 0]));
    let d = ok(encode(empty, ImageFormat::Tga), "tga");
    assert!(!d.alpha);
    near(&d, 0, 0, [50, 60, 70], 0);
    // Only its name says TGA, so nothing else is taken for one.
    let tga = encode(two_tone(8, 4), ImageFormat::Tga);
    assert!(matches!(err(tga, "dat"), Skip::Unsupported(_)));
}

#[test]
fn hdr_and_exr_keep_the_exposure() {
    // 0.2140 of the light is sRGB 128.
    let half = image::Rgb32FImage::from_pixel(4, 4, Rgb([0.214, 0.214, 0.0]));
    for (format, ext) in [(ImageFormat::Hdr, "hdr"), (ImageFormat::OpenExr, "exr")] {
        let d = ok(encode(half.clone(), format), ext);
        near(&d, 1, 1, [128, 128, 0], 2);
        assert_eq!((d.ext, d.browser, d.alpha), (ext, false, false));
    }
    let mut odd = image::Rgba32FImage::from_pixel(6, 1, Rgba([0.214, 0.214, 0.214, 1.0]));
    odd.put_pixel(0, 0, Rgba([f32::NAN, -3.0, f32::INFINITY, 1.0]));
    odd.put_pixel(1, 0, Rgba([2.0, 1.0, 0.9, 1.0]));
    odd.put_pixel(2, 0, Rgba([0.107, 0.107, 0.107, 0.5])); // colour times alpha
    let d = ok(encode(odd, ImageFormat::OpenExr), "exr");
    near(&d, 0, 0, [0, 0, 255], 0);
    let [r, g, b, _] = d.rgba.get_pixel(1, 0).0;
    assert!(
        r > g && g > b && b > 220,
        "lights bend and stay apart: {r} {g} {b}"
    );
    near(&d, 5, 0, [128, 128, 128], 1);
    near(&d, 2, 0, [128, 128, 128], 1);
    assert_eq!(d.rgba.get_pixel(2, 0).0[3], 128);
}

#[test]
fn exr_shows_the_finished_layer_not_the_first() {
    use ::exr::prelude::*;
    let named = |names: &[(&str, f32)]| {
        let channel = |&(n, v): &(&str, f32)| AnyChannel::new(n, FlatSamples::F32(vec![v; 6]));
        let layer = Layer::new(
            (3, 2),
            LayerAttributes::named("render"),
            Encoding::SMALL_LOSSLESS,
            AnyChannels::sort(names.iter().map(channel).collect()),
        );
        let mut out = Cursor::new(vec![]);
        let image = Image::from_layer(layer);
        image.write().to_buffered(&mut out).unwrap();
        ok(out.into_inner(), "exr")
    };
    for last in ["Combined", "beauty", "RGBA"] {
        let names = ["R", "G", "B", "A"].map(|c| format!("V.{last}.{c}"));
        let d = named(&[
            ("V.AO.R", 1.0),
            ("V.AO.G", 1.0),
            ("V.AO.B", 1.0),
            ("V.AO.A", 0.25),
            (&names[0], 0.214),
            (&names[1], 0.0),
            (&names[2], 0.0),
            (&names[3], 1.0),
        ]);
        near(&d, 1, 1, [128, 0, 0], 1);
        assert!(!d.alpha, "{last}: the alpha is the same layer's");
    }
    // No such name: the first whole set, never a mix of two.
    let d = named(&[("a.R", 1.0), ("b.R", 0.214), ("b.G", 0.214), ("b.B", 0.0)]);
    near(&d, 1, 1, [128, 128, 0], 1);
}

#[test]
fn hdr_with_the_other_signature_opens() {
    let half = image::Rgb32FImage::from_pixel(4, 4, Rgb([0.214, 0.214, 0.0]));
    let b = encode(half, ImageFormat::Hdr);
    let b = [b"#?RGBE", &b[b"#?RADIANCE".len()..]].concat();
    near(&ok(b, "hdr"), 1, 1, [128, 128, 0], 2);
}

#[test]
fn exr_with_one_channel_is_grey() {
    use ::exr::prelude::*;
    let channel = AnyChannel::new("Y", FlatSamples::F32(vec![0.214; 6]));
    let layer = Layer::new(
        (3, 2),
        LayerAttributes::named("rough"),
        Encoding::SMALL_LOSSLESS,
        AnyChannels::sort(vec![channel].into()),
    );
    let mut out = Cursor::new(vec![]);
    Image::from_layer(layer)
        .write()
        .to_buffered(&mut out)
        .unwrap();
    let d = ok(out.into_inner(), "exr");
    assert_eq!((d.width, d.height), (3, 2));
    near(&d, 2, 1, [128, 128, 128], 1);
}

pub(crate) struct Psd<'a> {
    pub mode: u16,
    pub depth: u16,
    pub big: bool,
    pub rle: bool,
    /// Transparency of the flat picture in the first extra channel.
    pub alpha: bool,
    pub icc: Option<&'a [u8]>,
    pub flat: bool,
}

pub(crate) const PSD: Psd = Psd {
    mode: 3,
    depth: 8,
    big: false,
    rle: false,
    alpha: false,
    icc: None,
    flat: true,
};

/// `planes`: 3 x 2 pixels each, 8 bit.
pub(crate) fn psd(p: &Psd, planes: &[[u8; 6]]) -> Vec<u8> {
    let mut b = b"8BPS".to_vec();
    b.extend([0, if p.big { 2 } else { 1 }, 0, 0, 0, 0, 0, 0]);
    b.extend((planes.len() as u16).to_be_bytes());
    b.extend([0, 0, 0, 2, 0, 0, 0, 3]);
    b.extend(p.depth.to_be_bytes());
    b.extend(p.mode.to_be_bytes());
    b.extend([0; 4]);
    let mut res = vec![];
    let mut add = |id: u16, data: &[u8]| {
        res.extend(b"8BIM");
        res.extend(id.to_be_bytes());
        res.extend([0, 0]);
        res.extend((data.len() as u32).to_be_bytes());
        res.extend(data);
        res.extend(vec![0; data.len() % 2]);
    };
    add(1057, &[0, 0, 0, 1, u8::from(p.flat), 0, 0]);
    add(1028, b"\x1c\x02\x50\0\x03Ana\x1c\x02\x74\0\x05(c) A");
    if let Some(icc) = p.icc {
        add(1039, icc);
    }
    b.extend((res.len() as u32).to_be_bytes());
    b.extend(res);
    // Layer info: its length, then the layer count.
    let count = if p.alpha { -1i16 } else { 1 }.to_be_bytes();
    if p.big {
        b.extend(10u64.to_be_bytes());
        b.extend(2u64.to_be_bytes());
    } else {
        b.extend(6u32.to_be_bytes());
        b.extend(2u32.to_be_bytes());
    }
    b.extend(count);
    b.extend([0, u8::from(p.rle)]);
    let rows: Vec<Vec<u8>> = planes
        .iter()
        .flat_map(|p| p.chunks(3))
        .map(|row| match p.depth {
            16 => row.iter().flat_map(|&v| [v, 0x55]).collect(),
            _ => row.to_vec(),
        })
        .collect();
    if p.rle {
        // A run of one, then the rest as they are.
        let packed = |r: &Vec<u8>| [&[0, r[0], r.len() as u8 - 2], &r[1..]].concat();
        for r in &rows {
            let len = packed(r).len() as u32;
            let len = len.to_be_bytes();
            b.extend(&len[if p.big { 0 } else { 2 }..]);
        }
        rows.iter().for_each(|r| b.extend(packed(r)));
    } else {
        rows.iter().for_each(|r| b.extend(r));
    }
    b
}

#[test]
fn psd_rgb_in_every_packing() {
    let planes = [[200; 6], [10, 20, 30, 40, 50, 60], [5; 6]];
    for depth in [8, 16] {
        for big in [false, true] {
            for rle in [false, true] {
                let p = Psd {
                    depth,
                    big,
                    rle,
                    ..PSD
                };
                let d = ok(psd(&p, &planes), "psd");
                assert_eq!((d.width, d.height), (3, 2));
                near(&d, 0, 0, [200, 10, 5], 0);
                near(&d, 2, 1, [200, 60, 5], 0);
                assert_eq!((d.ext, d.alpha), (if big { "psb" } else { "psd" }, false));
                assert_eq!(d.meta.creator.as_deref(), Some("Ana"));
                assert_eq!(d.meta.copyright.as_deref(), Some("(c) A"));
            }
        }
    }
}

#[test]
fn psd_grey_cmyk_and_transparent() {
    let d = ok(psd(&Psd { mode: 1, ..PSD }, &[[90; 6]]), "psd");
    near(&d, 1, 1, [90, 90, 90], 0);
    // Inks are stored inverted: 0 is full cyan.
    let inks = [[0, 255, 255, 255, 255, 255], [255; 6], [255; 6], [255; 6]];
    let icc = fixture("cmyk.icc");
    let d = ok(
        psd(
            &Psd {
                mode: 4,
                icc: Some(&icc),
                ..PSD
            },
            &inks,
        ),
        "psd",
    );
    near(&d, 0, 0, [119, 119, 119], 2);
    near(&d, 1, 0, [255, 255, 255], 2);
    let d = ok(psd(&Psd { mode: 4, ..PSD }, &inks), "psd");
    near(&d, 0, 0, [0, 255, 255], 0);
    assert_eq!(d.warnings, [colour::APPROXIMATE]);
    // Half transparent red, which Photoshop stores blended with white.
    let planes = [[255; 6], [127; 6], [127; 6], [128, 128, 0, 255, 255, 255]];
    let d = ok(psd(&Psd { alpha: true, ..PSD }, &planes), "psd");
    near(&d, 0, 0, [255, 0, 0], 1);
    assert_eq!(
        (d.rgba.get_pixel(0, 0).0[3], d.rgba.get_pixel(2, 0).0[3]),
        (128, 0)
    );
    // The same extra channel in a file with an opaque background is a saved selection.
    assert!(!ok(psd(&PSD, &planes), "psd").alpha);
}

#[test]
fn psd_with_16_bit_layers_keeps_its_transparency() {
    for (big, key) in [(false, b"Lr16"), (true, b"Lr16")] {
        let p = Psd {
            depth: 16,
            big,
            alpha: true,
            ..PSD
        };
        let mut b = psd(
            &p,
            &[[200; 6], [10; 6], [5; 6], [0, 255, 255, 255, 255, 255]],
        );
        // Photoshop leaves the layer info empty at this depth; the layers are in a block of
        // their own, after the global mask (here with 3 bytes) and any other block.
        let len = |n: usize| match big {
            true => (n as u64).to_be_bytes().to_vec(),
            false => (n as u32).to_be_bytes().to_vec(),
        };
        let old = [len(if big { 10 } else { 6 }), len(2), vec![0xff, 0xff]].concat();
        let at = b.windows(old.len()).position(|w| w == old).unwrap();
        let mask = [&3u32.to_be_bytes()[..], &[1, 2, 3]].concat();
        let other = [&b"8BIMPatt"[..], &1u32.to_be_bytes(), &[9, 0, 0, 0]].concat();
        let layers = [&b"8BIM"[..], key, &len(2), &[0xff, 0xff, 0, 0]].concat();
        let section = [len(0), mask, other, layers].concat();
        b.splice(at..at + old.len(), [len(section.len()), section].concat());
        let d = ok(b, "psd");
        assert!(d.alpha, "big: {big}");
        assert_eq!(d.rgba.get_pixel(0, 0).0[3], 0);
        near(&d, 1, 0, [200, 10, 5], 0);
    }
}

#[test]
fn psd_without_a_flat_picture_says_what_to_do() {
    let Skip::Unsupported(why) = err(psd(&Psd { flat: false, ..PSD }, &[[1; 6]; 3]), "psd") else {
        panic!("not the right reason");
    };
    assert!(why.contains("Maximize Compatibility"), "{why}");
    assert!(matches!(
        err(psd(&Psd { mode: 9, ..PSD }, &[[1; 6]; 3]), "psd"),
        Skip::Unsupported(_)
    ));
    assert!(matches!(
        err(psd(&Psd { depth: 32, ..PSD }, &[[1; 6]; 3]), "psd"),
        Skip::Unsupported(_)
    ));
}

pub(crate) const SVG: &str = r##"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"
width="40" height="20"><rect width="20" height="20" fill="#cc2010"/></svg>"##;

#[test]
fn svg_is_drawn_large_and_keeps_its_transparency() {
    let d = ok(SVG, "svg");
    assert_eq!((d.width, d.height), (2048, 1024));
    near(&d, 500, 500, [0xcc, 0x20, 0x10], 0);
    assert_eq!(d.rgba.get_pixel(1500, 500).0[3], 0);
    assert_eq!((d.ext, d.alpha, d.browser), ("svg", true, false));
}

#[test]
fn svg_text_shows() {
    let text = r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60">
        <text x="10" y="45" font-size="40" font-family="sans-serif">Horus</text></svg>"#;
    let d = ok(text, "svg");
    let ink = d.rgba.pixels().filter(|p| p.0[3] > 128).count();
    assert!(ink > 5000, "only {ink} pixels of text");
}

#[test]
fn every_font_family_has_a_font_on_a_computer_without_any() {
    use resvg::usvg::fontdb::{Database, Family::*, Query};
    let mut db = Database::new();
    vector::fill_families(&mut db);
    for family in [SansSerif, Serif, Monospace, Cursive, Fantasy] {
        let families = &[Name("Not installed"), family];
        assert!(
            db.query(&Query {
                families,
                ..Query::default()
            })
            .is_some(),
            "{family:?}"
        );
    }
}

#[test]
fn svg_reads_nothing_outside_itself() {
    let dir = tempfile::tempdir().unwrap();
    let secret = dir.path().join("secret.png");
    let red = RgbImage::from_pixel(8, 8, Rgb([255, 0, 0]));
    red.save(&secret).unwrap();
    let path = secret.to_string_lossy().replace('\\', "/");
    for href in [
        path.clone(),
        format!("file:///{path}"),
        "http://127.0.0.1:9/x.png".into(),
    ] {
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
            width="8" height="8"><image width="8" height="8" xlink:href="{href}"/></svg>"#
        );
        let d = ok(svg, "svg");
        assert!(d.rgba.pixels().all(|p| p.0[3] == 0), "{href} was read");
    }
    let entity = format!(
        r#"<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///{path}">]>
        <svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><text>&x;</text></svg>"#
    );
    let _ = decode(entity.into_bytes(), "svg"); // refused or blank; it must only not hang
}

#[test]
fn deep_and_endless_svg_does_not_end_the_app() {
    let nested = |n: usize, open: &str| {
        let head = r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8">"#;
        format!(
            "{head}{}<rect width=\"8\" height=\"8\"/>{}</svg>",
            open.repeat(n),
            "</g>".repeat(n)
        )
    };
    near(&ok(nested(60, "<g>"), "svg"), 900, 900, [0, 0, 0], 0);
    // Reaching the next line at all is the test: an overflow would end the process.
    for n in [1000, 100_000] {
        let _ = decode(nested(n, "<g opacity=\"0.99\">").into_bytes(), "svg");
    }
    // Ten levels of "ten of the one before".
    let mut defs = String::from(r#"<g id="a0"><rect width="8" height="8"/></g>"#);
    for i in 1..10 {
        let uses = format!(r##"<use href="#a{}"/>"##, i - 1).repeat(10);
        defs += &format!(r#"<g id="a{i}">{uses}</g>"#);
    }
    let bomb = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><defs>{defs}</defs>
        <use href="#a9"/></svg>"##
    );
    let _ = decode(bomb.into_bytes(), "svg");
}

/// A one-page PDF drawing `content`, `size` points large.
pub(crate) fn pdf(size: &str, content: &str) -> Vec<u8> {
    let objects = [
        "<</Type/Catalog/Pages 2 0 R>>".to_string(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".to_string(),
        format!(
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 {size}]/Contents 4 0 R/Resources<</Font<</F \
             <</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>/XObject<</X 5 0 R>>>>>>"
        ),
        format!("<</Length {}>>stream\n{content}\nendstream", content.len()),
        // It draws itself.
        "<</Type/XObject/Subtype/Form/BBox[0 0 100 100]/Resources<</XObject<</X 5 0 R>>>>\
         /Length 5>>stream\n/X Do\nendstream"
            .to_string(),
    ];
    let (mut out, mut at) = (String::from("%PDF-1.4\n"), vec![]);
    for (i, o) in objects.iter().enumerate() {
        at.push(out.len());
        out += &format!("{} 0 obj\n{o}\nendobj\n", i + 1);
    }
    let xref = out.len();
    out += "xref\n0 6\n0000000000 65535 f \n";
    at.iter()
        .for_each(|a| out += &format!("{a:010} 00000 n \n"));
    out += &format!("trailer<</Size 6/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF");
    out.into_bytes()
}

#[test]
fn pdf_first_page_on_white() {
    let d = ok(pdf("200 100", "0.8 0.1 0.1 rg 0 0 100 100 re f"), "pdf");
    assert_eq!((d.width, d.height), (2048, 1024));
    near(&d, 500, 500, [204, 26, 26], 2);
    near(&d, 1500, 500, [255, 255, 255], 0);
    assert_eq!((d.ext, d.alpha, d.browser), ("pdf", false, false));
    let d = ok(pdf("200 100", "BT /F 60 Tf 10 30 Td (Horus) Tj ET"), "pdf");
    let ink = d.rgba.pixels().filter(|p| p.0[0] < 100).count();
    assert!(ink > 20_000, "only {ink} pixels of text");
}

#[test]
fn no_new_drawing_starts_while_two_late_ones_run() {
    let late: Late = Mutex::new(vec![]);
    let release = std::sync::Arc::new(std::sync::Barrier::new(3));
    let picture = || Ok(Decoded::new(RgbaImage::new(1, 1), "svg"));
    let why = |r: Result<Decoded, Skip>| match r {
        Err(Skip::Unreadable(why)) => why,
        other => panic!("{other:?}"),
    };
    for _ in 0..2 {
        let r = release.clone();
        let slow = move || {
            r.wait();
            picture()
        };
        let got = draw(&late, Duration::from_millis(20), slow);
        let got = why(got);
        assert!(got == TOO_SLOW && may_work_later(&got));
    }
    let limit = Duration::from_secs(20);
    assert_eq!(why(draw(&late, limit, picture)), BUSY);
    assert!(may_work_later(BUSY) && !may_work_later("not a picture"));
    release.wait();
    let until = std::time::Instant::now() + limit;
    while draw(&late, limit, picture).is_err() {
        assert!(std::time::Instant::now() < until, "still refused");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn odd_pdf_does_not_end_the_app() {
    for size in ["0 0", "100000000 1", "1 100000000", "-5 -5", "1e40 1e40"] {
        let _ = decode(pdf(size, "0 0 5 5 re f"), "pdf");
    }
    let _ = decode(pdf("100 100", "/X Do"), "pdf");
    let deep = format!("{}{}", "q ".repeat(200_000), "[".repeat(200_000));
    let _ = decode(pdf("100 100", &deep), "pdf");
}

// ---------- metadata ----------

fn exif(entries: &[(u16, &str)], photo: bool) -> Vec<u8> {
    // The strings go after the directory; the EXIF directory after them.
    let n = entries.len() as u32 + 1;
    let mut rest = vec![];
    let start = 8 + 2 + 12 * n + 4;
    let mut dir: Vec<_> = entries
        .iter()
        .filter(|e| e.0 != 0x9003)
        .map(|(tag, s)| {
            let at = start - 12 * u32::from(entries.iter().any(|e| e.0 == 0x9003));
            let entry = (*tag, 2, s.len() as u32 + 1, at + rest.len() as u32);
            rest.extend([s.as_bytes(), b"\0\0\0\0\0"].concat());
            entry
        })
        .collect();
    let at = start - 12 * u32::from(entries.iter().any(|e| e.0 == 0x9003));
    let sub_at = at + rest.len() as u32;
    dir.push((0x8769, 4, 1, sub_at));
    let date = entries.iter().find(|e| e.0 == 0x9003).map_or("", |e| e.1);
    let mut sub = vec![
        (0x9003, 2, 20, sub_at + 2 + 12 * 3 + 4),
        (0x8827, 3, 1, 400),
    ];
    sub.push((0xa300, 7, 1, if photo { 3 } else { 1 }));
    let sub = tiff_head(II, &sub, format!("{date:<19}\0").as_bytes());
    rest.extend(&sub[8..]);
    tiff_head(II, &dir, &rest)
}

const CAMERA: &[(u16, &str)] = &[
    (0x010f, "NIKON CORPORATION"),
    (0x013b, "  Zoë\u{1}Marsh "),
    (0x8298, "(c) Zoë Marsh"),
    (0x9003, "2019:05:04 10:11:12"),
];

#[test]
fn exif_of_a_photograph() {
    let m = meta::read(&[&exif(CAMERA, true)], None, None);
    assert_eq!(m.creator.as_deref(), Some("Zoë Marsh"));
    assert_eq!(m.copyright.as_deref(), Some("(c) Zoë Marsh"));
    assert_eq!(m.year.as_deref(), Some("2019"));
    // A scanner's date is the scan's; without a camera's name it may be anything's.
    assert_eq!(meta::read(&[&exif(CAMERA, false)], None, None).year, None);
    assert_eq!(
        meta::read(&[&exif(&CAMERA[1..], true)], None, None).year,
        None
    );
    let blank = [
        CAMERA[0],
        (0x013b, "        "),
        (0x9003, "0000:00:00 00:00:00"),
    ];
    assert_eq!(
        meta::read(&[&exif(&blank, true)], None, None),
        Meta::default()
    );
}

#[test]
fn xmp_wins_and_damaged_metadata_is_ignored() {
    let xmp = r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
    <x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:creator><rdf:Seq><rdf:li>Ana Ruiz</rdf:li><rdf:li>Li Wei</rdf:li></rdf:Seq></dc:creator>
    <dc:rights><rdf:Alt><rdf:li xml:lang="de">Alle</rdf:li>
    <rdf:li xml:lang="x-default">All rights &amp; more</rdf:li></rdf:Alt></dc:rights>
    </rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>"#;
    let m = meta::read(&[&exif(CAMERA, true)], Some(xmp.as_bytes()), None);
    assert_eq!(m.creator.as_deref(), Some("Ana Ruiz, Li Wei"));
    assert_eq!(m.copyright.as_deref(), Some("All rights & more"));
    let m = meta::read(
        &[&exif(CAMERA, true)],
        Some(b"<x:xmpmeta \xff"),
        Some(b"8BIM\x04"),
    );
    assert_eq!(m.creator.as_deref(), Some("Zoë Marsh"));
    let b = exif(CAMERA, true);
    for cut in 0..b.len() {
        meta::read(&[&b[..cut]], None, None);
    }
}

#[test]
fn latin_1_names_are_read() {
    let iptc = b"8BIM\x04\x04\0\0\0\0\0\x09\x1c\x02\x50\0\x04Jos\xe9\0";
    let m = meta::read(&[], None, Some(iptc));
    assert_eq!(m.creator.as_deref(), Some("José"));
}

// ---------- damaged files ----------

#[test]
fn cut_and_scrambled_files_of_every_type_only_fail() {
    let red = || two_tone(64, 48);
    let float = || DynamicImage::from(red()).into_rgb32f();
    let files: Vec<(&str, Vec<u8>)> = vec![
        ("jpg", fixture("baseline.jpg")),
        ("jpg", fixture("cmyk_icc.jpg")),
        ("png", encode(red(), ImageFormat::Png)),
        ("gif", gif(3)),
        ("webp", encode(red(), ImageFormat::WebP)),
        ("tif", encode(red(), ImageFormat::Tiff)),
        ("tif", cmyk_tiff(Some(&fixture("cmyk.icc")))),
        ("bmp", encode(red(), ImageFormat::Bmp)),
        ("tga", encode(red(), ImageFormat::Tga)),
        ("hdr", encode(float(), ImageFormat::Hdr)),
        ("exr", encode(float(), ImageFormat::OpenExr)),
        ("psd", psd(&Psd { rle: true, ..PSD }, &[[1; 6]; 3])),
        ("svg", SVG.into()),
        ("pdf", pdf("200 100", "0 0 100 100 re f")),
        ("nef", fake_raw(1200, 800)),
    ];
    for (ext, whole) in files {
        assert!(decode(whole.clone(), ext).is_ok(), "{ext} is good at first");
        for k in 0..12 {
            let _ = decode(whole[..whole.len() * k / 12].to_vec(), ext);
        }
        // A plain pseudo-random walk, the same on every run.
        let mut seed = 7u32;
        for _ in 0..12 {
            let mut bad = whole.clone();
            for _ in 0..6 {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let at = (seed >> 8) as usize % bad.len();
                bad[at] = seed as u8;
            }
            let _ = decode(bad, ext);
        }
    }
}

#[test]
fn a_huge_claim_is_refused_before_it_takes_memory() {
    let mut b = psd(&PSD, &[[1; 6]; 3]);
    b[14..22].copy_from_slice(&[0, 0, 0x75, 0x30, 0, 0, 0x75, 0x30]); // 30,000 x 30,000
    let pixels = |b: Vec<u8>, ext| match err(b, ext) {
        Skip::Unreadable(why) => assert!(why.contains("pixels"), "{ext}: {why}"),
        e => panic!("{ext}: {e:?}"),
    };
    pixels(b, "psd");
    let mut b = encode(two_tone(8, 4), ImageFormat::Bmp);
    b[18..26].copy_from_slice(&[0x60, 0xea, 0, 0, 0x60, 0xea, 0, 0]);
    pixels(b, "bmp");

    // The others may be stopped by their own decoder's limit: it only has to be an error.
    let big = [0x60, 0xea]; // 60,000, the low byte first
    let two = [big, big].concat();
    let patch = |format, at: usize, with: &[u8]| {
        let mut b = encode(two_tone(8, 4), format);
        b[at..at + with.len()].copy_from_slice(with);
        b
    };
    err(patch(ImageFormat::Gif, 6, &two), "gif");
    err(patch(ImageFormat::Tga, 12, &two), "tga");
    let jpeg = |mut b: Vec<u8>| {
        let sof = b.windows(2).rposition(|w| w == [0xff, 0xc0]).unwrap();
        b[sof + 5..sof + 9].copy_from_slice(&[0xea, 0x60, 0xea, 0x60]);
        b
    };
    err(jpeg(fixture("baseline.jpg")), "jpg");
    err(jpeg(fake_raw(1200, 800)), "nef"); // the large preview's size
    let strip = [
        (256, 4, 1, 60_000),
        (257, 4, 1, 60_000),
        (258, 3, 1, 8),
        (259, 3, 1, 1),
    ];
    let strip = [
        &strip[..],
        &[(262, 3, 1, 1), (273, 4, 1, 8), (279, 4, 1, 4)],
    ]
    .concat();
    err(tiff_head(II, &strip, &[]), "tif");
    let head = "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 60000 +X 60000\n";
    err(head, "hdr");
    let mut b = encode(two_tone(8, 4), ImageFormat::WebP);
    let body = [&[0; 4][..], &[0x5f, 0xea, 0, 0x5f, 0xea, 0]].concat();
    b.splice(12..12, [&b"VP8X\x0a\0\0\0"[..], &body].concat());
    let len = b.len() as u32 - 8;
    b[4..8].copy_from_slice(&len.to_le_bytes());
    err(b, "webp");
    let mut b = encode(
        DynamicImage::from(two_tone(8, 4)).into_rgb32f(),
        ImageFormat::OpenExr,
    );
    let last = [&7i32.to_le_bytes()[..], &3i32.to_le_bytes()].concat(); // both windows' far corner
    let far = [59_999i32.to_le_bytes(), 59_999i32.to_le_bytes()].concat();
    let mut found = 0;
    for at in 0..b.len() - 8 {
        if b[at..at + 8] == last[..] {
            b[at..at + 8].copy_from_slice(&far);
            found += 1;
        }
    }
    assert_eq!(found, 2);
    err(b, "exr");
}

/// Every file of a folder: `HORUS_REAL=<folder> cargo test real_files -- --ignored --nocapture`.
#[test]
#[ignore = "needs a folder of real files"]
fn real_files() {
    let dir = std::env::var("HORUS_REAL").unwrap();
    let out = std::env::var("HORUS_REAL_OUT").unwrap();
    for e in walkdir::WalkDir::new(dir).sort_by_file_name() {
        let e = e.unwrap();
        if !e.file_type().is_file() {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        let start = std::time::Instant::now();
        match crate::import::decode_srgb(e.path()) {
            Ok(d) => {
                println!(
                    "{name}: {} x {} .{} alpha={} animated={} browser={} raw={} {:?} {:?} {} ms",
                    d.width,
                    d.height,
                    d.ext,
                    d.alpha,
                    d.animated,
                    d.browser,
                    d.raw,
                    d.meta,
                    d.warnings,
                    start.elapsed().as_millis()
                );
                let rgb = crate::import::on_card(&d.rgba);
                let (w, h) = crate::import::fit(d.width, d.height, 512);
                let small = image::imageops::thumbnail(&rgb, w, h);
                small
                    .save(Path::new(&out).join(format!("{name}.png")))
                    .unwrap();
            }
            Err(why) => println!("{name}: {why:?}"),
        }
    }
}
