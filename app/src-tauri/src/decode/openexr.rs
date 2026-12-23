//! EXR files `image` refuses: one channel (a roughness or height map), or colour channels
//! inside a render layer ("ViewLayer.Combined.R").

use super::check_size;
use crate::import::Skip;
use exr::prelude::*;
use image::{DynamicImage, Rgba32FImage};
use std::io::Cursor;

/// `None` when the file has plain R, G and B: `image` reads those.
pub fn without_rgb(bytes: &[u8]) -> std::result::Result<Option<DynamicImage>, Skip> {
    let bad = |e: exr::error::Error| Skip::Unreadable(e.to_string());
    let headers = MetaData::read_from_buffered(Cursor::new(bytes), false).map_err(bad)?;
    for h in &headers.headers {
        let size = h.layer_size;
        let depth = 4 * h.channels.list.len().max(4) as u64;
        check_size(size.width() as u64, size.height() as u64, depth)?;
        let window = h.shared_attributes.display_window.size;
        check_size(window.width() as u64, window.height() as u64, 16)?;
    }
    let plain = |h: &exr::meta::header::Header| {
        let has = |name: &str| h.channels.list.iter().any(|c| c.name.to_string() == name);
        !h.deep && has("R") && has("G") && has("B")
    };
    if headers.headers.iter().any(plain) {
        return Ok(None);
    }
    let image = read()
        .no_deep_data()
        .largest_resolution_level()
        .all_channels()
        .first_valid_layer()
        .all_attributes()
        .from_buffered(Cursor::new(bytes))
        .map_err(bad)?;
    let (size, channels) = (image.layer_data.size, &image.layer_data.channel_data.list);
    // The part after the last dot; the first match is the first layer's.
    let named = |name: &str| {
        channels
            .iter()
            .find(|c| c.name.to_string().rsplit('.').next() == Some(name))
    };
    let grey = named("Y").or(channels.first());
    let grey = grey.ok_or_else(|| Skip::Unreadable("the EXR has no channels".into()))?;
    let [r, g, b] = match (named("R"), named("G"), named("B")) {
        (Some(r), Some(g), Some(b)) => [r, g, b],
        _ => [grey; 3],
    };
    let alpha = named("A").filter(|a| !std::ptr::eq(*a, grey));
    let mut out = Vec::with_capacity(size.area() * 4);
    for i in 0..size.area() {
        out.extend([r, g, b].map(|c| c.sample_data.value_by_flat_index(i).to_f32()));
        out.push(alpha.map_or(1.0, |a| a.sample_data.value_by_flat_index(i).to_f32()));
    }
    let img = Rgba32FImage::from_raw(size.width() as u32, size.height() as u32, out);
    Ok(img.map(Into::into))
}
