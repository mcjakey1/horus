//! Every picture to sRGB, by its own colour profile (moxcms). A profile that cannot be used
//! is a warning, never a reason to lose the picture.

use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};

/// Pixels converted at a time, so a conversion needs no second full copy.
const CHUNK: usize = 1 << 16;

/// `importer.ts` looks for these words; they stay fixed.
pub const APPROXIMATE: &str = "CMYK without a usable colour profile; colours are approximate";

fn kind(icc: &[u8]) -> Option<[u8; 4]> {
    icc.get(16..20)?.try_into().ok()
}

/// A picture with a grey profile is not left to the webview: browsers differ on those.
pub fn is_grey(icc: &[u8]) -> bool {
    kind(icc) == Some(*b"GRAY")
}

/// Converts RGBA8 in place to sRGB. `grey`: the picture itself is grey (R = G = B). On any
/// failure the pixels are left untouched.
pub fn to_srgb(icc: &[u8], rgba: &mut [u8], grey: bool) -> Result<(), String> {
    let layout = match kind(icc).as_ref() {
        Some(b"RGB ") => Layout::Rgba,
        Some(b"GRAY") if grey => Layout::GrayAlpha,
        Some(b"GRAY") => {
            return Err("ICC profile is not an RGB profile; colours left unconverted".into());
        }
        _ => return Err("ICC profile could not be parsed; colours left unconverted".into()),
    };
    let src = ColorProfile::new_from_slice(icc)
        .map_err(|_| "ICC profile could not be parsed; colours left unconverted")?;
    let t = src
        .create_transform_8bit(
            layout,
            &ColorProfile::new_srgb(),
            Layout::Rgba,
            TransformOptions::default(),
        )
        .map_err(|_| "ICC profile could not be converted to sRGB; colours left unconverted")?;
    let mut from = vec![];
    for chunk in rgba.chunks_mut(CHUNK * 4) {
        from.clear();
        if layout == Layout::GrayAlpha {
            from.extend(chunk.as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[3]]));
        } else {
            from.extend_from_slice(chunk);
        }
        t.transform(&from, chunk)
            .map_err(|_| "ICC profile failed; some colours left unconverted")?;
    }
    Ok(())
}

/// CMYK (255 = full ink) to opaque RGBA in sRGB. Without a usable CMYK profile a simple
/// formula answers, with a warning.
pub fn cmyk(icc: Option<&[u8]>, ink: &[u8]) -> (Vec<u8>, Option<String>) {
    let mut out = vec![255; ink.len() / 4 * 4];
    let done = icc
        .and_then(|b| ColorProfile::new_from_slice(b).ok())
        .filter(|p| p.color_space == DataColorSpace::Cmyk)
        .and_then(|p| {
            let srgb = ColorProfile::new_srgb();
            let options = TransformOptions::default();
            // A CMYK pixel is four channels: `Layout::Rgba`.
            p.create_transform_8bit(Layout::Rgba, &srgb, Layout::Rgba, options)
                .ok()
        })
        .is_some_and(|t| {
            let pairs = ink.chunks(CHUNK * 4).zip(out.chunks_mut(CHUNK * 4));
            pairs.into_iter().all(|(a, b)| t.transform(a, b).is_ok())
        });
    if done {
        for p in out.as_chunks_mut::<4>().0 {
            p[3] = 255;
        }
        return (out, None);
    }
    let paper = |ink: u8, k: u8| {
        let (c, k) = (u32::from(255 - ink), u32::from(255 - k));
        ((c * k + 127) / 255) as u8
    };
    for (p, &[c, m, y, k]) in out
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(ink.as_chunks::<4>().0)
    {
        *p = [paper(c, k), paper(m, k), paper(y, k), 255];
    }
    (out, Some(APPROXIMATE.into()))
}

/// Linear light (EXR, HDR, float TIFF) to 8-bit sRGB, exposure untouched: values up to 0.8
/// keep their exact sRGB tone. Only a picture that has values above 1 bends the rest softly,
/// so its lights do not all clip to white. NaN and negative count as black.
pub fn tone_map(linear: &[f32]) -> Vec<u8> {
    const KNEE: f32 = 0.8;
    let bright = |p: &[f32; 4]| p[3] > 0.0 && p[..3].iter().any(|&v| v > 1.0);
    let bend = linear.as_chunks::<4>().0.iter().any(bright);
    let tone = |v: f32| {
        let v = if v > 0.0 { v } else { 0.0 }; // NaN fails the test
        let v = if bend && v > KNEE {
            KNEE + (1.0 - KNEE) * (1.0 - (-(v - KNEE) / (1.0 - KNEE)).exp())
        } else {
            v.min(1.0)
        };
        let s = if v <= 0.003_130_8 {
            v * 12.92
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        };
        (s * 255.0 + 0.5) as u8
    };
    let pixel = |p: &[f32; 4]| {
        let a = if p[3] > 0.0 { p[3].min(1.0) } else { 0.0 };
        [tone(p[0]), tone(p[1]), tone(p[2]), (a * 255.0 + 0.5) as u8]
    };
    linear.as_chunks::<4>().0.iter().flat_map(pixel).collect()
}
