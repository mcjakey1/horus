//! Artist update R1: importing, showing and re-making pictures through the commands.

use super::tests::*;
use super::*;
use crate::decode::tests as made;
use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
use std::fs;
use std::sync::Arc;
use tauri::Listener;

/// Writes the files into one new folder and imports them.
fn import_made(e: &Env, files: &[(&str, Vec<u8>)]) -> (tempfile::TempDir, ImportReport) {
    let dir = tempfile::tempdir().unwrap();
    let paths = files.iter().map(|(name, bytes)| {
        let p = dir.path().join(name);
        fs::write(&p, bytes).unwrap();
        p
    });
    let paths = paths.collect();
    let r = run_import(&e.handle(), paths, None, None).unwrap().report;
    (dir, r)
}

fn live(e: &Env) -> Vec<Reference> {
    lock(&st(e).open)
        .as_ref()
        .unwrap()
        .lib
        .data
        .references
        .clone()
}

fn png(img: RgbaImage) -> Vec<u8> {
    made::encode(img, ImageFormat::Png)
}

/// Runs `act` once, when the import's last file is done and nothing is in the library yet.
fn at_the_end_of_the_import(
    e: &Env,
    act: impl Fn(AppHandle<tauri::test::MockRuntime>) + Send + Sync + 'static,
) {
    let h = e.handle();
    let once = AtomicBool::new(false);
    e.app.listen(IMPORT_PROGRESS, move |ev| {
        let p: serde_json::Value = serde_json::from_str(ev.payload()).unwrap();
        if p["done"] == p["total"] && !once.swap(true, Ordering::SeqCst) {
            act(h.clone());
        }
    });
}

// ---------- the lightbox ----------

#[test]
fn lightbox_shows_a_converted_picture_where_the_webview_would_be_wrong() {
    let e = created();
    let (_d, r) = import_made(
        &e,
        &[
            ("a.jpg", made::fixture("cmyk_icc.jpg")),
            ("b.svg", made::SVG.into()),
            ("c.pdf", made::pdf("200 100", "0 0 50 50 re f")),
            ("d.nef", made::fake_raw(1200, 800)),
        ],
    );
    assert_eq!(r.added.len(), 4, "{:?}", r.skipped);
    let want = [
        (32, 16, Note::Converted, false),
        (2048, 1024, Note::Converted, true),
        (2048, 1024, Note::Converted, false),
        (800, 1200, Note::RawPreview, false),
    ];
    for (r, (w, h, note, alpha)) in live(&e).iter().zip(want) {
        for _ in 0..2 {
            // the second time from the cache
            let s = lightbox_source(e.handle(), r.id.clone()).unwrap();
            assert_eq!(
                (s.width, s.height, s.note, s.alpha),
                (w, h, Some(note), alpha)
            );
            assert_eq!((s.original_width, s.original_height), (w, h));
            assert!(
                !s.full && Path::new(&s.path).starts_with(cache_of(&e)),
                "{s:?}"
            );
            let json = serde_json::to_value(&s).unwrap();
            assert_eq!(json["originalWidth"], w);
        }
        assert_eq!((r.width, r.height), (w, h));
        let original = root_of(&e).join("images").join(&r.file);
        assert!(
            !e.app.asset_protocol_scope().is_allowed(&original),
            "{}",
            r.file
        );
        if !r.file.ends_with("jpg") {
            assert!(image_path(e.handle(), r.id.clone()).is_err(), "{}", r.file);
        }
    }
    let cyan = lightbox_source(e.handle(), live(&e)[0].id.clone()).unwrap();
    let shown = image::open(cyan.path).unwrap().to_rgb8();
    assert!(
        shown.get_pixel(4, 8).0[0].abs_diff(119) <= 3,
        "by the CMYK profile"
    );
}

#[test]
fn lightbox_gives_the_original_when_it_is_shown_right() {
    let e = created();
    let clear = RgbaImage::from_pixel(8, 8, Rgba([1, 2, 3, 9]));
    let (_d, _) = import_made(&e, &[("a.gif", made::gif(2)), ("b.png", png(clear))]);
    e.import("rotated.jpg").unwrap();
    for (r, alpha) in live(&e).iter().zip([false, true, false]) {
        let s = lightbox_source(e.handle(), r.id.clone()).unwrap();
        assert_eq!(
            (s.full, s.note, s.alpha),
            (true, None, alpha),
            "{}",
            r.title
        );
        assert_eq!((s.original_width, s.original_height), (r.width, r.height));
        assert!(e.app.asset_protocol_scope().is_allowed(&s.path));
    }
    assert!(live(&e)[0].animated && !live(&e)[1].animated);
    assert!(
        image_path(e.handle(), live(&e)[0].id.clone()).is_ok(),
        "it plays"
    );
}

#[test]
fn an_older_versions_preview_is_not_shown_again() {
    let e = created();
    let (_d, r) = import_made(&e, &[("a.jpg", made::fixture("cmyk.jpg"))]);
    let old = cache_of(&e).join(format!("{}.png", r.added[0]));
    let other = cache_of(&e).join(format!("{}.png", "ab".repeat(32)));
    fs::create_dir_all(cache_of(&e)).unwrap();
    fs::write(&old, b"wrong colours").unwrap();
    fs::write(&other, b"another picture's").unwrap();
    let s = lightbox_source(e.handle(), r.added[0].clone()).unwrap();
    assert_ne!(Path::new(&s.path), old);
    assert!(!old.exists() && other.exists());
}

// ---------- importing ----------

#[test]
fn an_animation_is_not_the_same_picture_as_its_first_frame() {
    // Gertie: a film still, and two animations that begin with it.
    let e = created();
    let still = crate::decode::decode(made::gif(2), "gif").unwrap().rgba;
    let still = |format| made::encode(still.clone(), format);
    let files = [
        ("a.gif", made::gif(2)),
        ("b.png", still(ImageFormat::Png)),
        ("c.gif", made::gif(3)),
    ];
    let (_d, r) = import_made(&e, &files);
    assert_eq!((r.added.len(), r.similar.len()), (3, 0), "{:?}", r.similar);
    // Nor in a later import; the two stills are.
    let (_d, r2) = import_made(
        &e,
        &[("d.gif", made::gif(4)), ("e.tif", still(ImageFormat::Tiff))],
    );
    assert_eq!(r2.similar, [(r2.added[1].clone(), r.added[1].clone())]);
    // The rebuild notes them the same way.
    age(&e);
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the rebuild", || previews::current(&root_of(&e)));
    let (_d, r) = import_made(&e, &[("f.gif", made::gif(5))]);
    assert_eq!((r.added.len(), r.similar.len()), (1, 0));
}

#[test]
fn same_pixels_in_another_file_are_added_and_named() {
    // p12
    let e = created();
    let img = RgbImage::from_fn(20, 10, |x, y| Rgb([x as u8, y as u8, 7]));
    let first = made::encode(img.clone(), ImageFormat::Png);
    let (_d, r) = import_made(&e, &[("a.png", first)]);
    let a = r.added[0].clone();
    assert!(r.similar.is_empty());
    let same = || ("b.bmp", made::encode(img.clone(), ImageFormat::Bmp));
    let (_d, r) = import_made(&e, &[same()]);
    assert_eq!(r.similar, [(r.added[0].clone(), a.clone())]);
    assert_eq!((r.added.len(), r.duplicates.len()), (1, 0));
    // A copy of something in the Trash is no news.
    let b = r.added[0].clone();
    library_edit::trash_references(e.handle(), vec![a, b]).unwrap();
    let tiff = made::encode(img.clone(), ImageFormat::Tiff);
    let (_d, r) = import_made(&e, &[("c.tif", tiff)]);
    assert_eq!((r.added.len(), r.similar.len()), (1, 0));
}

#[test]
fn a_redo_during_an_import_loses_nothing() {
    let e = created();
    e.import("small.jpg").unwrap();
    undo(e.handle()).unwrap();
    at_the_end_of_the_import(&e, |h| {
        redo(h).unwrap();
    });
    let paths = vec![fixture("small.jpg"), fixture("p3_red.png")];
    let r = run_import(&e.handle(), paths, None, None).unwrap();
    assert_eq!((r.report.added.len(), r.report.duplicates.len()), (1, 1));
    assert_eq!(r.report.duplicates[0].0, fixture("small.jpg"));
    assert_eq!(live(&e).len(), 2);
}

#[test]
fn an_undo_during_an_import_does_not_swallow_the_copy() {
    let e = created();
    e.import("small.jpg").unwrap();
    at_the_end_of_the_import(&e, |h| {
        undo(h).unwrap();
    });
    let r = run_import(&e.handle(), vec![fixture("small.jpg")], None, None).unwrap();
    assert_eq!((r.report.added.len(), r.report.duplicates.len()), (1, 0));
    assert_eq!(live(&e).len(), 1);
    assert_eq!(live(&e)[0].title, "small");
}

#[test]
fn importing_a_picture_again_puts_its_missing_file_back() {
    let (e, id) = with_small();
    let root = root_of(&e);
    let file = root.join("images").join(&live(&e)[0].file);
    fs::remove_file(&file).unwrap();
    for size in [256, 1024] {
        fs::remove_file(thumb_path_in(&root, &id, size).unwrap()).unwrap();
    }
    let r = e.import("small.jpg").unwrap();
    assert_eq!(r.duplicates, [(fixture("small.jpg"), id.clone())]);
    assert_eq!(r.warnings.len(), 1);
    assert!(r.warnings[0].1.contains("back in place"));
    assert_eq!(
        fs::read(&file).unwrap(),
        fs::read(fixture("small.jpg")).unwrap()
    );
    assert!(integrity::has_thumbs(&root, &id));
    assert_eq!(live(&e).len(), 1);
    assert!(e.import("small.jpg").unwrap().warnings.is_empty());
}

// ---------- the rebuild ----------

fn until(what: &str, ok: impl Fn() -> bool) {
    let limit = Instant::now() + Duration::from_secs(30);
    while !ok() {
        assert!(Instant::now() < limit, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Makes the library look like one from before `thumbs/version`: wrong thumbnails and sizes,
/// and no animation known.
fn age(e: &Env) {
    let root = root_of(e);
    fs::remove_file(root.join("thumbs/version")).unwrap();
    fs::remove_file(root.join("thumbs/pixels-2")).unwrap();
    let wrong = made::encode(RgbImage::new(5, 5), ImageFormat::Jpeg);
    let state = st(e);
    let mut open = lock(&state.open);
    let o = open.as_mut().unwrap();
    let trash = o.lib.data.trash.iter_mut().map(|t| &mut t.reference);
    for r in o.lib.data.references.iter_mut().chain(trash) {
        (r.width, r.height, r.animated) = (1, 1, false);
        for size in [256, 1024] {
            fs::write(thumb_path_in(&root, &r.hash, size).unwrap(), &wrong).unwrap();
        }
    }
    o.lib.save().unwrap();
}

fn thumb_size(e: &Env, hash: &str) -> (u32, u32) {
    let path = thumb_path_in(&root_of(e), hash, 256).unwrap();
    image::image_dimensions(path).unwrap_or_default()
}

#[test]
fn an_older_library_is_made_new_in_the_background() {
    let (e, small) = with_small();
    let (_d, r) = import_made(&e, &[("a.gif", made::gif(2))]);
    let gif = r.added[0].clone();
    e.import("rotated.jpg").unwrap();
    let trashed = live(&e)[2].id.clone();
    library_edit::trash_references(e.handle(), vec![trashed.clone()]).unwrap();
    let repeat = library_edit::Repeat {
        ref_id: small.clone(),
        title: "Again".into(),
        folder: None,
    };
    library_edit::add_repeats(e.handle(), vec![repeat]).unwrap();
    age(&e);
    let heard = Arc::new(Mutex::new(String::new()));
    let h2 = heard.clone();
    e.app.listen("library://thumbs-rebuilt", move |ev| {
        h2.lock().unwrap().push_str(ev.payload());
    });
    open_library(e.handle(), e.lib.clone()).unwrap();
    // An edit while it runs stays.
    let patch = FieldPatch {
        title: Some(Some("Mine".into())),
        ..FieldPatch::default()
    };
    set_field(e.handle(), vec![small.clone()], patch).unwrap();
    until("the rebuild", || previews::current(&root_of(&e)));

    // The open window hears the sizes it has wrong.
    let told = format!(r#"["{gif}",6,4,true]"#);
    assert!(heard.lock().unwrap().contains(&told));

    let all = live(&e);
    let size = |r: &Reference| (r.width, r.height);
    assert_eq!(all.len(), 3);
    for r in &all {
        assert_eq!(
            size(r),
            if r.id == gif { (6, 4) } else { (64, 48) },
            "{}",
            r.title
        );
        assert_eq!(r.animated, r.id == gif);
        assert_eq!(thumb_size(&e, &r.hash), size(r));
    }
    assert_eq!(all.iter().find(|r| r.id == small).unwrap().title, "Mine");
    let trash = lock(&st(&e).open).as_ref().unwrap().lib.data.trash.clone();
    assert_eq!(size(&trash[0].reference), (48, 64));
    assert_eq!(thumb_size(&e, &trashed), (48, 64));
    // It is saved, and not an undo step: the one undo takes the title back.
    wait_saved(&e);
    assert_eq!(saved(&e)["references"][0]["width"], 64);
    undo(e.handle()).unwrap();
    assert_eq!(
        live(&e).iter().find(|r| r.id == small).unwrap().title,
        "small"
    );
    assert!(!lock(&st(&e).open).as_ref().unwrap().history.can_undo());
}

#[test]
fn undo_still_works_past_a_corrected_picture() {
    let e = created();
    e.import("small.jpg").unwrap();
    e.import("rotated.jpg").unwrap();
    let ids: Vec<String> = live(&e).iter().map(|r| r.id.clone()).collect();
    library_edit::trash_references(e.handle(), vec![ids[1].clone()]).unwrap();
    undo(e.handle()).unwrap(); // so a redo step holds a copy as well
    {
        // The library and its undo steps, as an older version would have them.
        let state = st(&e);
        let mut open = lock(&state.open);
        let o = open.as_mut().unwrap();
        let mut wrong = |r: &mut Reference| (r.width, r.height) = (1, 1);
        o.lib.data.references.iter_mut().for_each(&mut wrong);
        o.lib
            .data
            .trash
            .iter_mut()
            .for_each(|t| wrong(&mut t.reference));
        o.history.each_reference(&mut wrong);
    }
    let root = root_of(&e);
    fs::remove_file(root.join("thumbs/version")).unwrap();
    fs::remove_file(root.join("thumbs/pixels-2")).unwrap();
    // As `open_library` does, but the undo steps stay.
    spawn_rebuild(&e.handle());
    until("the rebuild", || previews::current(&root));
    let count = |e: &Env| {
        let state = st(e);
        let open = lock(&state.open);
        let d = &open.as_ref().unwrap().lib.data;
        (d.references.len(), d.trash.len())
    };
    redo(e.handle()).unwrap();
    assert_eq!(count(&e), (1, 1));
    let mut seen = vec![];
    for _ in 0..3 {
        undo(e.handle()).unwrap();
        seen.push(count(&e));
    }
    assert_eq!(seen, [(2, 0), (1, 0), (0, 0)]);
    for want in [(1, 0), (2, 0), (1, 1)] {
        redo(e.handle()).unwrap();
        assert_eq!(count(&e), want);
    }
    assert_eq!((live(&e)[0].width, live(&e)[0].height), (64, 48));
}

#[test]
fn a_stopped_rebuild_goes_on_where_it_was() {
    let (e, a, b) = two_refs();
    age(&e);
    let root = root_of(&e);
    // `a` was made before the app closed.
    previews::record(&root, &a, &"0".repeat(64));
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the rebuild", || previews::current(&root));
    assert_eq!(thumb_size(&e, &a), (5, 5), "not made twice");
    // `b` counts as done only once its size is saved.
    assert!(previews::done(&root).contains(&b));
    assert_eq!(saved(&e)["references"][1]["width"], live(&e)[1].width);
    assert_ne!(live(&e)[1].width, 1);
    assert_ne!(thumb_size(&e, &b), (5, 5));
    // A current library is left alone, and one from a newer Horus too.
    fs::write(root.join("thumbs/version"), "3").unwrap();
    assert!(previews::current(&root));
}

#[test]
fn a_trashed_pictures_missing_thumbnail_is_made_again() {
    let (e, id) = with_small();
    library_edit::trash_references(e.handle(), vec![id.clone()]).unwrap();
    let root = root_of(&e);
    fs::remove_file(thumb_path_in(&root, &id, 256).unwrap()).unwrap();
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the thumbnail", || integrity::has_thumbs(&root, &id));
}

#[test]
fn a_picture_counts_as_done_only_when_its_size_is_saved() {
    let (e, a, b) = two_refs();
    age(&e);
    let root = root_of(&e);
    let blocked = root.join("library.json.tmp");
    fs::create_dir(&blocked).unwrap(); // no save works
    let told = Arc::new(AtomicBool::new(false));
    let t = told.clone();
    e.app.listen("library://thumbs-rebuilt", move |_| {
        t.store(true, Ordering::SeqCst)
    });
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the batch", || told.load(Ordering::SeqCst));
    assert!(previews::done(&root).is_empty() && !previews::current(&root));
    fs::remove_dir(&blocked).unwrap();
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the rebuild", || previews::current(&root));
    assert_eq!(previews::done(&root), HashSet::from([a, b]));
    let sizes = saved(&e)["references"].clone();
    assert!(sizes.as_array().unwrap().iter().all(|r| r["width"] != 1));
}

/// Slows this library's thumbnails; undone when dropped.
struct Slow(PathBuf);

fn slow(root: &Path, ms: u64) -> Slow {
    let all = &crate::integrity::tests::SLOW;
    let d = Duration::from_millis(ms);
    all.lock().unwrap().push((root.to_path_buf(), d));
    Slow(root.to_path_buf())
}

impl Drop for Slow {
    fn drop(&mut self) {
        let all = &crate::integrity::tests::SLOW;
        all.lock().unwrap().retain(|s| s.0 != self.0);
    }
}

#[test]
fn whoever_waits_for_the_gate_comes_before_the_next_picture() {
    let e = created();
    let dots = (1..=8).map(|n| {
        (
            format!("{n}.png"),
            png(RgbaImage::from_pixel(9, 9, Rgba([n, 0, 0, 255]))),
        )
    });
    let dots: Vec<(String, Vec<u8>)> = dots.collect();
    let dots: Vec<(&str, Vec<u8>)> = dots.iter().map(|(n, b)| (n.as_str(), b.clone())).collect();
    import_made(&e, &dots);
    age(&e);
    let root = root_of(&e);
    let _slow = slow(&root, 50);
    let made = || {
        live(&e)
            .iter()
            .filter(|r| thumb_size(&e, &r.hash) == (9, 9))
            .count()
    };
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the first picture", || made() > 0);
    let h = e.handle();
    let gate = hold_gate(&h);
    let n = made();
    drop(gate);
    assert!(n <= 3, "{n} pictures were made first");
    until("the rebuild", || previews::current(&root));
}

#[test]
fn a_missing_original_keeps_the_library_behind_without_new_work() {
    let (e, a, b) = two_refs();
    age(&e);
    let root = root_of(&e);
    let file = root.join("images").join(&live(&e)[0].file);
    let away = root.join("away");
    fs::rename(&file, &away).unwrap();
    // A picture that will never decode is not tried at every open either.
    let broken = root.join("images").join(&live(&e)[1].file);
    let good = fs::read(&broken).unwrap();
    fs::write(&broken, b"broken").unwrap();
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the rebuild", || previews::done(&root).contains(&b));
    std::thread::sleep(Duration::from_millis(100));
    assert!(
        !previews::current(&root),
        "its preview is still the old one"
    );
    fs::write(&broken, good).unwrap();
    fs::rename(&away, &file).unwrap(); // found again
    open_library(e.handle(), e.lib.clone()).unwrap();
    until("the rest", || previews::current(&root));
    assert_ne!(thumb_size(&e, &a), (5, 5));
    assert_eq!(thumb_size(&e, &b), (5, 5), "not tried again");
}

#[test]
fn what_an_open_offers_can_be_added_after_a_save_and_a_restart() {
    let e = created();
    e.import("small.jpg").unwrap();
    let root = root_of(&e);
    let lost = root.join("images").join(format!("{}.png", "ab".repeat(32)));
    fs::copy(fixture("p3_red.png"), &lost).unwrap();
    let old = std::time::SystemTime::now() - Duration::from_secs(60);
    let f = fs::OpenOptions::new().write(true).open(&lost).unwrap();
    f.set_modified(old).unwrap();
    drop(f);
    let open = || {
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        view.integrity.map_or(0, |i| i.orphans.len())
    };
    let edit = |title: &str| {
        let id = live(&e)[0].id.clone();
        let title = Some(Some(title.into()));
        let patch = FieldPatch {
            title,
            ..FieldPatch::default()
        };
        set_field(e.handle(), vec![id], patch).unwrap();
        wait_saved(&e);
    };
    edit("one"); // so there is a backup
    assert_eq!(
        open(),
        0,
        "left out on purpose: an old file in a sound library"
    );
    assert!(!root.join("imports.pending.json").exists());
    fs::write(root.join("library.json"), b"{ damaged").unwrap();
    assert_eq!(open(), 1);
    edit("two"); // the backup is no longer what is open
    assert_eq!(open(), 1, "still offered");
    edit("three");
    let c = recover_orphans(e.handle()).unwrap();
    assert_eq!(c.references[0].reference.title, "Recovered image abababab");
    assert_eq!(open(), 0);
}

#[test]
fn a_rebuild_ends_when_its_library_was_opened_again() {
    let (e, a, _) = two_refs();
    let root = root_of(&e);
    let (number, file) = {
        let state = st(&e);
        let open = lock(&state.open);
        let o = open.as_ref().unwrap();
        (o.number, o.lib.data.references[0].file.clone())
    };
    open_library(e.handle(), e.lib.clone()).unwrap();
    let thumb = thumb_path_in(&root, &a, 256).unwrap();
    fs::write(&thumb, b"old").unwrap();
    let stale = || {
        vec![Stale {
            hash: a.clone(),
            file: file.clone(),
        }]
    };
    rebuild(&e.handle(), &root, number, stale(), false);
    assert_eq!(fs::read(&thumb).unwrap(), b"old", "the first open's");
    rebuild(&e.handle(), &root, number + 1, stale(), false);
    assert_ne!(fs::read(&thumb).unwrap(), b"old", "the one that is open");
}
