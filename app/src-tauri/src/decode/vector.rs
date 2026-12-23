//! SVG and PDF, drawn once at import. The webview never gets either file: only the picture.

use super::{Decoded, MAX_PIXELS};
use crate::import::Skip;
use image::RgbaImage;
use resvg::usvg::fontdb::{Database, Family, Query};
use resvg::{tiny_skia, usvg};
use std::sync::{Arc, OnceLock};

/// The long side of the drawn picture.
const SIDE: f32 = 2048.0;

/// Elements inside elements. A drawing has a few dozen; each level can need its own canvas.
const MAX_DEPTH: u32 = 128;

/// `None` for a size nothing can be drawn at.
fn fitted(w: f32, h: f32) -> Option<(f32, u32, u32)> {
    let long = w.max(h);
    if !(w > 0.0 && h > 0.0 && long.is_finite()) {
        return None;
    }
    let scale = SIDE / long;
    let side = |v: f32| ((v * scale).round() as u32).clamp(1, SIDE as u32);
    scale.is_finite().then(|| (scale, side(w), side(h)))
}

/// A text is left out when neither its font nor the general family has a font here, as on Linux
/// without Arial and Times. The app's own font is the last choice.
pub(super) fn fill_families(db: &mut Database) {
    const OWN: &[u8] = include_bytes!(
        "../../../src/fonts/vEFy2_tTDB4M7-auWDN0ahZJW3IX2ih5nk3AucvUHf6OAVIJmeUDygwjihdqrhw.ttf"
    );
    db.load_font_data(OWN.to_vec());
    let has = |db: &Database, family| {
        let families = &[family];
        db.query(&Query {
            families,
            ..Query::default()
        })
        .is_some()
    };
    let common = ["DejaVu Sans", "Liberation Sans", "Noto Sans"];
    let found = common.into_iter().find(|n| has(db, Family::Name(n)));
    let name = found.unwrap_or("Source Serif 4");
    if !has(db, Family::SansSerif) {
        db.set_sans_serif_family(name);
    }
    if !has(db, Family::Serif) {
        db.set_serif_family(name);
    }
    if !has(db, Family::Monospace) {
        db.set_monospace_family(name);
    }
    if !has(db, Family::Cursive) {
        db.set_cursive_family(name);
    }
    if !has(db, Family::Fantasy) {
        db.set_fantasy_family(name);
    }
}

pub fn svg(bytes: &[u8]) -> Result<Decoded, Skip> {
    // Read once: a font collection takes a moment to list, and only text needs it.
    static FONTS: OnceLock<Arc<Database>> = OnceLock::new();
    let fonts = usvg::FontdbResolver::new(|| {
        let load = || {
            let mut db = Database::new();
            db.load_system_fonts();
            fill_families(&mut db);
            Arc::new(db)
        };
        FONTS.get_or_init(load).clone()
    });
    let resolvers = usvg::Resolvers {
        image_href: usvg::ImageHrefResolver {
            // Pictures inside the file, unless one would unpack to an absurd size.
            resolve_data: Box::new(|mime, data, options, resolvers| {
                let reader = image::ImageReader::new(std::io::Cursor::new(&**data));
                let size = reader.with_guessed_format().ok()?.into_dimensions();
                if size.is_ok_and(|(w, h)| u64::from(w) * u64::from(h) > MAX_PIXELS / 4) {
                    return None;
                }
                usvg::ImageHrefResolver::default_data_resolver()(mime, data, options, resolvers)
            }),
            // Never a file or an address outside it.
            resolve_string: Box::new(|_, _, _| None),
        },
        font: &fonts,
    };
    let options = usvg::Options {
        max_depth: MAX_DEPTH,
        ..Default::default()
    };
    let tree = usvg::Tree::from_data(bytes, &options, &resolvers)
        .map_err(|e| Skip::Unreadable(format!("SVG: {e}")))?;
    let empty = || Skip::Unreadable("the SVG has no size".into());
    let size = tree.size();
    let (scale, w, h) = fitted(size.width(), size.height()).ok_or_else(empty)?;
    let mut canvas = tiny_skia::Pixmap::new(w, h).ok_or_else(empty)?;
    let transform = tiny_skia::Transform::from_scale(scale, scale);
    resvg::render(&tree, transform, &mut canvas.as_mut());
    let rgba = RgbaImage::from_raw(w, h, canvas.take_demultiplied()).ok_or_else(empty)?;
    Ok(Decoded::new(rgba, "svg"))
}

pub fn pdf(bytes: Vec<u8>) -> Result<Decoded, Skip> {
    use hayro::hayro_syntax::{LoadPdfError, Pdf};
    use hayro::vello_cpu::color::palette::css::WHITE;
    let pdf = Pdf::new(bytes).map_err(|e| {
        Skip::Unreadable(match e {
            LoadPdfError::Decryption(_) => "the PDF is protected with a password".into(),
            LoadPdfError::Invalid => "the PDF is damaged".into(),
        })
    })?;
    let page = pdf.pages().first();
    let page = page.ok_or_else(|| Skip::Unreadable("the PDF has no pages".into()))?;
    let (w, h) = page.render_dimensions();
    let (scale, ..) =
        fitted(w, h).ok_or_else(|| Skip::Unreadable("the PDF page has no size".into()))?;
    let canvas = hayro::render(
        page,
        &hayro::RenderCache::default(),
        &Default::default(),
        &Default::default(),
        &hayro::PixmapSettings {
            x_scale: scale,
            y_scale: scale,
            bg_color: WHITE,
        },
    );
    // Opaque: the page is white paper, so premultiplied and plain are the same.
    let rgba = RgbaImage::from_raw(
        u32::from(canvas.width()),
        u32::from(canvas.height()),
        canvas.data_as_u8_slice().to_vec(),
    );
    let rgba = rgba.ok_or_else(|| Skip::Unreadable("the PDF could not be drawn".into()))?;
    Ok(Decoded::new(rgba, "pdf"))
}
