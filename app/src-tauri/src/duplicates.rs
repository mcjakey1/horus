//! Find duplicates: the same picture saved twice, resized or recompressed (A13). A scan the
//! artist starts; it changes nothing. Pictures are compared by a 64-bit difference hash of the
//! 256 px thumbnail, and only those that look identical are decoded in full.

use crate::import::decode_srgb;
use crate::library::{image_path_in, thumb_path_in};
use crate::model::Reference;
use image::RgbImage;
use image::imageops::{FilterType, grayscale, resize, thumbnail};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Bits of the 64 that may differ: a resized or recompressed copy stays within `LIKELY_BITS`.
const LIKELY_BITS: u32 = 4;
const MAYBE_BITS: u32 = 8;
/// The hash knows where a picture gets lighter, not by how much, so two different logos on
/// white can share one. No cell of the 9 x 8 reduction may differ by more than this in any
/// channel (0 to 255).
const LIKELY_COLOUR: u8 = 25;
const MAYBE_COLOUR: u8 = 80;
/// Pages of one book, or frames of one shoot, share all of the above. So the fine structure
/// must agree too: the thumbnail as `FINE` x `FINE` greys, each less the mean of its block of
/// `BLOCK` x `BLOCK`. `DETAIL` is how alike two of these are, 1 for the same. `FLAT` is the
/// energy of what JPEG adds to an even surface, so that two such surfaces count as alike.
/// Measured on 2,002 pictures and 1,164 copies of them: a copy down to a quarter at JPEG
/// quality 25 is at 0.82 or more, two pages with the same ruling at 0.76 or less. Coarser cells
/// see the ruling and not the words: at 64 x 64 less 2 x 2 such pages reached 0.93.
const FINE: u32 = 192;
const BLOCK: u32 = 3;
const DETAIL: f32 = 0.79;
const FLAT: f32 = 4.0 * (FINE * FINE) as f32;
/// How far the ratio of width to height may differ: what rounding does to a small copy.
const RATIO: f32 = 0.02;
/// Full decodes at a time: each can take several hundred MB.
const DECODES: usize = 4;
/// Pictures that `cluster` takes at a time.
const AT_ONCE: usize = 256;

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Certainty {
    /// The same pixels.
    Same,
    Likely,
    Maybe,
}

/// `ids[0]` is the one the others were compared with, the first in library order. It can lead
/// one group of each certainty.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct DupGroup {
    pub ids: Vec<String>,
    pub certainty: Certainty,
}

struct Print<'a> {
    r: &'a Reference,
    /// Of the thumbnail's bytes: the same pixels always give the same thumbnail.
    thumb: blake3::Hash,
    bits: u64,
    cells: Vec<u8>,
    /// Only where another picture is roughly alike: it takes 37 KB.
    fine: Option<Fine>,
}

/// The fine structure, and the sum of its squares.
struct Fine {
    cells: Vec<i8>,
    energy: f32,
}

/// The thumbnail, as bytes and as a picture. `None` when it is missing or damaged.
fn small(root: &Path, r: &Reference) -> Option<(Vec<u8>, RgbImage)> {
    let bytes = fs::read(thumb_path_in(root, &r.hash, 256).ok()?).ok()?;
    let img = image::load_from_memory(&bytes).ok()?.into_rgb8();
    Some((bytes, img))
}

/// `None` without a thumbnail: the picture is left out of the scan.
fn print<'a>(root: &Path, r: &'a Reference) -> Option<Print<'a>> {
    let (bytes, img) = small(root, r)?;
    let cells = thumbnail(&img, 9, 8);
    let grey = grayscale(&cells);
    let mut bits = 0;
    for y in 0..8 {
        for x in 0..8 {
            let lighter = grey.get_pixel(x, y)[0] < grey.get_pixel(x + 1, y)[0];
            bits = bits << 1 | u64::from(lighter);
        }
    }
    Some(Print {
        r,
        thumb: blake3::hash(&bytes),
        bits,
        cells: cells.into_raw(),
        fine: None,
    })
}

fn fine(root: &Path, r: &Reference) -> Option<Fine> {
    let grey = grayscale(&small(root, r)?.1);
    // An even shrink: `thumbnail` jumps by whole pixels at a size this near the thumbnail's.
    let grey = resize(&grey, FINE, FINE, FilterType::Triangle);
    let side = FINE / BLOCK;
    let block = |x: u32, y: u32| (y / BLOCK * side + x / BLOCK) as usize;
    let mut sums = vec![0; (side * side) as usize];
    for (x, y, p) in grey.enumerate_pixels() {
        sums[block(x, y)] += i32::from(p[0]);
    }
    let n = (BLOCK * BLOCK) as i32;
    let cells = grey.enumerate_pixels().map(|(x, y, p)| {
        let less = (n * i32::from(p[0]) - sums[block(x, y)]) / n;
        less.clamp(-127, 127) as i8
    });
    let cells: Vec<i8> = cells.collect();
    let energy = dot(&cells, &cells);
    Some(Fine { cells, energy })
}

fn dot(a: &[i8], b: &[i8]) -> f32 {
    let products = a.iter().zip(b).map(|(x, y)| i32::from(*x) * i32::from(*y));
    products.sum::<i32>() as f32
}

fn detail(a: &Fine, b: &Fine) -> f32 {
    (dot(&a.cells, &b.cells) + FLAT) / ((a.energy + FLAT) * (b.energy + FLAT)).sqrt()
}

/// Whether `a` and `b` can be one picture at all, by what is quick to compare: the bits they
/// differ by, and the most that a cell does.
fn rough(a: &Print, b: &Print) -> Option<(u32, u8)> {
    let bits = (a.bits ^ b.bits).count_ones();
    if bits > MAYBE_BITS {
        return None;
    }
    let ratio = |p: &Print| p.r.width as f32 / p.r.height.max(1) as f32;
    if (ratio(a) / ratio(b) - 1.0).abs() > RATIO {
        return None;
    }
    let cells = a.cells.iter().zip(&b.cells);
    let colour = cells.map(|(x, y)| x.abs_diff(*y)).max().unwrap_or(0);
    (colour <= MAYBE_COLOUR).then_some((bits, colour))
}

/// The bits that `a` and `b` differ by, if they are one picture and exactly that `certain`.
fn compare(a: &Print, b: &Print, certain: Certainty) -> Option<u32> {
    let (bits, colour) = rough(a, b)?;
    // The thumbnail of an animation is its first frame.
    let still = !a.r.animated && !b.r.animated;
    let likely = still && bits <= LIKELY_BITS && colour <= LIKELY_COLOUR;
    // The fine structure last: it is by far the slowest part.
    if likely != (certain == Certainty::Likely)
        || detail(a.fine.as_ref()?, b.fine.as_ref()?) < DETAIL
    {
        return None;
    }
    Some(bits)
}

/// `f` of every item on `threads` threads, in order. `None` also where `f` panicked: a decoder
/// can, on a damaged file, and the scan goes on without that picture.
pub(crate) fn each<T: Sync, U: Send>(
    items: &[T],
    threads: usize,
    f: impl Fn(&T) -> Option<U> + Sync,
) -> Vec<Option<U>> {
    let next = AtomicUsize::new(0);
    let work = || {
        let mut done = vec![];
        while let Some((i, item)) = {
            let i = next.fetch_add(1, Ordering::Relaxed);
            items.get(i).map(|item| (i, item))
        } {
            // AssertUnwindSafe: `f` only reads what it shares.
            let u = panic::catch_unwind(AssertUnwindSafe(|| f(item)));
            done.push((i, u.ok().flatten()));
        }
        done
    };
    let mut all: Vec<Option<U>> = items.iter().map(|_| None).collect();
    std::thread::scope(|s| {
        let running: Vec<_> = (0..threads).map(|_| s.spawn(work)).collect();
        for (i, u) in running
            .into_iter()
            .flat_map(|t| t.join().unwrap_or_default())
        {
            all[i] = u;
        }
    });
    all
}

/// Every group of two or more, the surest first. References that share a file (`Add anyway`)
/// are one picture on purpose and are not reported.
pub fn find(root: &Path, refs: &[Reference]) -> Vec<DupGroup> {
    let mut seen = HashSet::new();
    let refs: Vec<&Reference> = refs.iter().filter(|r| seen.insert(&r.hash)).collect();
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let mut prints: Vec<Print> = each(&refs, threads, |r| print(root, r))
        .into_iter()
        .flatten()
        .collect();

    // The same pixels: the same size and thumbnail, then the pictures themselves.
    let mut alike: HashMap<_, Vec<usize>> = HashMap::new();
    for (i, p) in prints.iter().enumerate() {
        let key = (p.r.width, p.r.height, p.thumb);
        alike.entry(key).or_default().push(i);
    }
    let mut check: Vec<usize> = alike
        .into_values()
        .filter(|v| v.len() > 1)
        .flatten()
        .collect();
    check.sort();
    let pixels = each(&check, DECODES, |&i| {
        let d = decode_srgb(&image_path_in(root, &prints[i].r.file).ok()?).ok()?;
        // Of an animation only the first frame is decoded, so nothing is the same for sure.
        (!d.animated).then(|| (d.width, d.height, blake3::hash(d.rgba.as_raw())))
    });
    let mut first: HashMap<_, usize> = HashMap::new();
    let mut same: Vec<(usize, usize)> = vec![]; // (leader, member)
    for (i, px) in check.into_iter().zip(pixels) {
        let Some(px) = px else { continue };
        let leader = *first.entry(px).or_insert(i);
        if leader != i {
            same.push((leader, i));
        }
    }
    let members: HashSet<usize> = same.iter().map(|(_, m)| *m).collect();
    let rest: Vec<usize> = (0..prints.len()).filter(|i| !members.contains(i)).collect();
    let fines = each(&rest, threads, |&i| {
        let near = |&k: &usize| k != i && rough(&prints[i], &prints[k]).is_some();
        let near = rest.iter().any(near);
        near.then(|| fine(root, prints[i].r)).flatten()
    });
    for (&i, fine) in rest.iter().zip(fines) {
        prints[i].fine = fine;
    }
    let (likely, rest) = cluster(&prints, rest, Certainty::Likely, threads);
    let (maybe, _) = cluster(&prints, rest, Certainty::Maybe, threads);

    let mut out = vec![];
    for (certainty, pairs) in [
        (Certainty::Same, same),
        (Certainty::Likely, likely),
        (Certainty::Maybe, maybe),
    ] {
        let mut groups: Vec<(usize, Vec<usize>)> = vec![];
        let mut at: HashMap<usize, usize> = HashMap::new();
        for (leader, member) in pairs {
            let g = *at.entry(leader).or_insert_with(|| {
                groups.push((leader, vec![leader]));
                groups.len() - 1
            });
            groups[g].1.push(member);
        }
        groups.sort_by_key(|g| g.0);
        out.extend(groups.into_iter().map(|(_, ids)| DupGroup {
            ids: ids.into_iter().map(|i| prints[i].r.id.clone()).collect(),
            certainty,
        }));
    }
    out
}

/// Each picture joins the closest leader it matches, or becomes one. It is compared with leaders
/// only: a slow pan can't chain a whole shoot into one group, and 5,000 frames of one shot don't
/// cost 12 million slow comparisons. Returns the (leader, member) pairs and the leaders.
// ponytail: every picture against every leader, about 50 million comparisons at 10,000 pictures;
// a BK-tree if libraries grow past that.
fn cluster(
    prints: &[Print],
    items: Vec<usize>,
    certainty: Certainty,
    threads: usize,
) -> (Vec<(usize, usize)>, Vec<usize>) {
    let (mut pairs, mut leaders): (Vec<(usize, usize)>, Vec<usize>) = (vec![], vec![]);
    let closest = |i: usize, leaders: &[usize]| {
        let with = |&l: &usize| Some((compare(&prints[l], &prints[i], certainty)?, l));
        leaders.iter().filter_map(with).min()
    };
    // The leaders so far on all threads, then those that the block itself brings, one by one.
    for block in items.chunks(AT_ONCE) {
        let old = leaders.len();
        let among_old = each(block, threads, |&i| closest(i, &leaders));
        for (&i, close) in block.iter().zip(among_old) {
            match close.into_iter().chain(closest(i, &leaders[old..])).min() {
                Some((_, l)) => pairs.push((l, i)),
                None => leaders.push(i),
            }
        }
    }
    (pairs, leaders)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::{import_paths, write_thumbs};
    use image::codecs::jpeg::JpegEncoder;
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::{Rgb, RgbImage, imageops};
    use std::path::PathBuf;

    /// Soft shapes, different for every `seed`.
    fn scene(seed: u32, w: u32, h: u32) -> RgbImage {
        let s = seed as f32;
        RgbImage::from_fn(w, h, |x, y| {
            let (x, y) = (x as f32 / w as f32, y as f32 / h as f32);
            let v = |a: f32, b: f32, c: f32| {
                let t = (x * a * 7.0 + (y * b * 5.0 + s * c).sin() * 2.0 + s * 1.7).sin();
                (t * 100.0 + 128.0) as u8
            };
            Rgb([v(1.0, 1.3, 0.7), v(1.1, 0.9, 1.9), v(0.8, 1.1, 2.3)])
        })
    }

    fn jpeg(path: &Path, img: &RgbImage, quality: u8) {
        let f = fs::File::create(path).unwrap();
        img.write_with_encoder(JpegEncoder::new_with_quality(f, quality))
            .unwrap();
    }

    /// The same pixels as `save` writes, in other bytes.
    fn save_fast(path: &Path, img: &RgbImage) {
        let f = fs::File::create(path).unwrap();
        let png =
            PngEncoder::new_with_quality(f, CompressionType::Uncompressed, FilterType::NoFilter);
        img.write_with_encoder(png).unwrap();
    }

    /// Imports the files in order; ids are their names without the ending.
    fn library(make: impl Fn(&Path)) -> (tempfile::TempDir, Vec<Reference>) {
        let dir = tempfile::tempdir().unwrap();
        let (src, root) = (dir.path().join("src"), dir.path().join("library"));
        fs::create_dir(&src).unwrap();
        fs::create_dir(&root).unwrap();
        make(&src);
        let mut files: Vec<PathBuf> = fs::read_dir(&src)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        files.sort();
        let mut out = import_paths(&root, &HashMap::new(), &files);
        assert_eq!(out.references.len(), files.len(), "{:?}", out.report);
        for r in &mut out.references {
            r.id = r.title.clone();
        }
        (dir, out.references)
    }

    fn got(dir: &tempfile::TempDir, refs: &[Reference]) -> Vec<(Vec<String>, Certainty)> {
        let groups = find(&dir.path().join("library"), refs);
        groups.into_iter().map(|g| (g.ids, g.certainty)).collect()
    }

    fn ids(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    #[test]
    fn a_resaved_file_and_a_small_copy_are_found() {
        // p12: only the metadata changed, or the picture was sent through a chat app
        let (dir, refs) = library(|src| {
            let img = scene(1, 900, 600);
            img.save(src.join("a.png")).unwrap();
            save_fast(&src.join("b.png"), &img);
            jpeg(&src.join("c.jpg"), &imageops::thumbnail(&img, 450, 300), 60);
            scene(2, 900, 600).save(src.join("d.png")).unwrap();
        });
        let want = [
            (ids(&["a", "b"]), Certainty::Same),
            (ids(&["a", "c"]), Certainty::Likely),
        ];
        assert_eq!(got(&dir, &refs), want);
        // The same picture added again on purpose is not a duplicate.
        let mut twice = vec![refs[0].clone(), refs[0].clone()];
        twice[1].id = "a-2".into();
        assert!(got(&dir, &twice).is_empty());
    }

    #[test]
    fn an_animation_is_at_most_maybe_its_first_frame() {
        let (dir, refs) = library(|src| {
            let gif = crate::decode::tests::gif;
            let still = crate::decode::decode(gif(2), "gif").unwrap().rgba;
            fs::write(src.join("a.gif"), gif(2)).unwrap();
            still.save(src.join("b.png")).unwrap();
            fs::write(src.join("c.gif"), gif(3)).unwrap();
            still.save(src.join("d.bmp")).unwrap();
        });
        let want = [
            (ids(&["b", "d"]), Certainty::Same),
            (ids(&["a", "b", "c"]), Certainty::Maybe),
        ];
        assert_eq!(got(&dir, &refs), want);
    }

    #[test]
    fn a_big_change_of_light_is_only_a_maybe() {
        let (dir, refs) = library(|src| {
            let img = scene(3, 600, 400);
            img.save(src.join("a.png")).unwrap();
            imageops::brighten(&img, 60)
                .save(src.join("b.png"))
                .unwrap();
        });
        assert_eq!(got(&dir, &refs), [(ids(&["a", "b"]), Certainty::Maybe)]);
    }

    #[test]
    fn pages_of_one_book_are_not_duplicates_but_a_small_copy_of_one_is() {
        // O6-1: folio 26 and folio 31 were "very likely the same picture". Every page has the same
        // soft lines, and only what is written small on them differs.
        let page = |seed: u32| {
            RgbImage::from_fn(600, 800, |x, y| {
                let (letter, line) = (x / 3, y / 5);
                let mut n = seed.wrapping_mul(374_761_393);
                n ^= letter.wrapping_mul(668_265_263) ^ line.wrapping_mul(2_246_822_519);
                n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
                let ink = !(n ^ (n >> 16)).is_multiple_of(3);
                let soft = (y % 50).abs_diff(25) * 140 / 50;
                Rgb([(120 + 60 * x / 600 + soft - if ink { 30 } else { 0 }) as u8; 3])
            })
        };
        let (dir, refs) = library(|src| {
            page(1).save(src.join("a.png")).unwrap();
            page(2).save(src.join("b.png")).unwrap();
            page(3).save(src.join("c.png")).unwrap();
            let small = imageops::thumbnail(&page(2), 300, 400);
            jpeg(&src.join("d.jpg"), &small, 40);
        });
        let root = dir.path().join("library");
        let prints: Vec<Print> = refs.iter().map(|r| print(&root, r).unwrap()).collect();
        assert_eq!(
            prints[0].bits, prints[1].bits,
            "the test needs a pair like that"
        );
        let want = [(ids(&["b", "d"]), Certainty::Likely)];
        assert_eq!(got(&dir, &refs), want);
    }

    #[test]
    fn different_marks_on_white_are_not_duplicates() {
        let (dir, refs) = library(|src| {
            let white = || RgbImage::from_pixel(600, 600, Rgb([255; 3]));
            let (mut round, mut bar) = (white(), white());
            for (x, y, p) in round.enumerate_pixels_mut() {
                if x.abs_diff(300).pow(2) + y.abs_diff(300).pow(2) < 150 * 150 {
                    *p = Rgb([20, 20, 20]);
                }
            }
            for (x, y, p) in bar.enumerate_pixels_mut() {
                if x.abs_diff(300) < 150 && y.abs_diff(300) < 40 {
                    *p = Rgb([200, 30, 30]);
                }
            }
            round.save(src.join("a.png")).unwrap();
            bar.save(src.join("b.png")).unwrap();
            white().save(src.join("c.png")).unwrap();
            RgbImage::from_pixel(600, 600, Rgb([0; 3]))
                .save(src.join("d.png"))
                .unwrap();
        });
        assert!(got(&dir, &refs).is_empty(), "{:?}", got(&dir, &refs));
    }

    #[test]
    fn a_missing_thumbnail_is_left_out() {
        let (dir, refs) = library(|src| {
            let img = scene(1, 300, 200);
            img.save(src.join("a.png")).unwrap();
            save_fast(&src.join("b.png"), &img);
            image::DynamicImage::from(img)
                .into_rgba8()
                .save(src.join("c.png"))
                .unwrap();
        });
        fs::remove_file(thumb_path_in(&dir.path().join("library"), &refs[1].hash, 256).unwrap())
            .unwrap();
        assert_eq!(got(&dir, &refs), [(ids(&["a", "c"]), Certainty::Same)]);
    }

    #[test]
    fn a_decoder_panic_skips_that_file_only() {
        let got = each(&[1, 2, 3], 2, |&i| {
            assert_ne!(i, 2, "a decoder panic");
            Some(i)
        });
        assert_eq!(got, [Some(1), None, Some(3)]);
    }

    #[test]
    fn groups_do_not_chain() {
        let r = |i: u32| Reference {
            id: i.to_string(),
            width: 3,
            height: 2,
            ..refs_of_one()
        };
        let refs: Vec<Reference> = (0..3).map(r).collect();
        // 0 to 1 and 1 to 2 are 4 bits apart, 0 to 2 is 8.
        let prints = [even(&refs[0], 0), even(&refs[1], 0xF), even(&refs[2], 0xFF)];
        let (pairs, leaders) = cluster(&prints, vec![0, 1, 2], Certainty::Likely, 2);
        assert_eq!((pairs, leaders.clone()), (vec![(0, 1)], vec![0, 2]));
        let (pairs, _) = cluster(&prints, leaders, Certainty::Maybe, 2);
        assert_eq!(pairs, [(0, 2)]);
    }

    /// A picture without detail and with that hash.
    fn even(r: &Reference, bits: u64) -> Print<'_> {
        Print {
            r,
            thumb: blake3::hash(b""),
            bits,
            cells: vec![9; 216],
            fine: Some(Fine {
                cells: vec![0],
                energy: 0.0,
            }),
        }
    }

    #[test]
    fn a_block_at_a_time_gives_what_one_by_one_does() {
        let one = refs_of_one();
        // Few bits in use, so a picture often has several leaders to choose from, in its own
        // block and in the ones before.
        let mut n = 1u64;
        let hash = |_| {
            n = n.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (n >> 40) & (n >> 20) & 0xFFFF_FFFF
        };
        let hashes: Vec<u64> = (0..4 * AT_ONCE).map(hash).collect();
        let prints: Vec<Print> = hashes.iter().map(|&bits| even(&one, bits)).collect();
        for certainty in [Certainty::Likely, Certainty::Maybe] {
            let (mut pairs, mut leaders): (Vec<_>, Vec<usize>) = (vec![], vec![]);
            for i in 0..prints.len() {
                let with = |&l: &usize| Some((compare(&prints[l], &prints[i], certainty)?, l));
                match leaders.iter().filter_map(with).min() {
                    Some((_, l)) => pairs.push((l, i)),
                    None => leaders.push(i),
                }
            }
            let far = pairs
                .iter()
                .filter(|(l, i)| l / AT_ONCE < i / AT_ONCE)
                .count();
            assert!(
                far > 100 && pairs.len() - far > 100,
                "{far} of {}",
                pairs.len()
            );
            let items = (0..prints.len()).collect();
            assert_eq!(cluster(&prints, items, certainty, 3), (pairs, leaders));
        }
    }

    fn refs_of_one() -> Reference {
        let json = serde_json::json!({"id": "", "title": "", "file": "", "hash": "",
            "width": 1, "height": 1, "addedAt": "", "tags": []});
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn json_is_what_the_window_expects() {
        let g = DupGroup {
            ids: ids(&["a", "b"]),
            certainty: Certainty::Same,
        };
        let want = serde_json::json!({"ids": ["a", "b"], "certainty": "same"});
        assert_eq!(serde_json::to_value(g).unwrap(), want);
    }

    /// `cargo test --lib scan_speed -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn scan_speed_at_10000() {
        let dir = tempfile::tempdir().unwrap();
        for size in ["256", "1024"] {
            fs::create_dir_all(dir.path().join("thumbs").join(size)).unwrap();
        }
        let numbers: Vec<u32> = (0..10_000).collect();
        let refs = each(&numbers, 8, |i| {
            let img = scene(*i, 256, 171);
            let hash = blake3::hash(&i.to_le_bytes()).to_hex().to_string();
            write_thumbs(dir.path(), &hash, &img).unwrap();
            Some(Reference {
                id: i.to_string(),
                hash,
                width: 256,
                height: 171,
                ..refs_of_one()
            })
        });
        let refs: Vec<Reference> = refs.into_iter().flatten().collect();
        let t = std::time::Instant::now();
        let groups = find(dir.path(), &refs);
        eprintln!(
            "10,000 pictures: {:?}, {} groups",
            t.elapsed(),
            groups.len()
        );
    }
}
