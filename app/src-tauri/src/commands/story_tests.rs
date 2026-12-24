//! What the user stories of 2026-12-24 found (docs/superpowers/qa), through the commands.

use super::library_edit::*;
use super::taxonomy_edit::*;
use super::tests::*;
use super::*;
use std::fs;
use std::sync::Arc;
use tauri::Listener;

// ---------- undo says what it took back (O8-1, E2-1) ----------

fn field(set: impl FnOnce(&mut FieldPatch)) -> FieldPatch {
    let mut patch = FieldPatch::default();
    set(&mut patch);
    patch
}

fn tag_ids(e: &Env, ref_id: &str) -> Vec<String> {
    let state = st(e);
    let open = lock(&state.open);
    let refs = &open.as_ref().unwrap().lib.data.references;
    let r = refs.iter().find(|r| r.id == ref_id).unwrap();
    r.tags.iter().map(|t| t.id.clone()).collect()
}

/// Every step gets the same name from the undo as from the redo.
#[test]
fn undo_and_redo_name_the_step() {
    let (e, a, b) = two_refs();
    let h = || e.handle();
    let both = || vec![a.clone(), b.clone()];
    let partial = NewTag {
        operation_id: "group".into(),
        technique_id: None,
        branch_id: None,
        region: None,
    };
    let area = |x| Region {
        x,
        y: 0.1,
        w: 0.3,
        h: 0.3,
    };
    let mut want = vec!["“small” added".to_string(), "“p3_red” added".to_string()];
    let mut did = |c: Result<Change, String>, name: &str| {
        want.push(name.into());
        let c = c.unwrap();
        assert_eq!(c.step, None, "only an undo or a redo says what it did");
        c.created.unwrap_or_default()
    };

    let tagged = add_tags(h(), a.clone(), vec![chiaroscuro()]);
    did(tagged, "tag “Chiaroscuro” added to “small”");
    let tagged = add_tags_to(h(), both(), vec![partial]);
    did(tagged, "tag “Hold together” added to 2 pictures");
    let ids = tag_ids(&e, &a);
    let moved = move_region(h(), a.clone(), ids.clone(), area(0.1));
    did(moved, "region changed on “small”");
    let other = NewTag {
        operation_id: "infer".into(),
        technique_id: None,
        branch_id: None,
        region: Some(area(0.1)),
    };
    let changed = update_tag(h(), a.clone(), ids[1].clone(), other);
    did(changed, "tag on “small” changed to “Make them think”");
    let gone = remove_tag(h(), a.clone(), ids[0].clone());
    did(gone, "tag “Chiaroscuro” taken off “small”");

    let title = field(|p| p.title = Some(Some("Harbour".into())));
    let named = set_field(h(), vec![a.clone()], title);
    did(named, "title of “Harbour” changed");
    let creator = field(|p| p.creator = Some(Some("Hokusai".into())));
    let made = set_field(h(), both(), creator);
    did(made, "creator of 2 pictures changed");
    let details = field(|p| {
        p.creator = Some(Some("Hokusai".into())); // as it was, so not part of the name
        p.note = Some(Some("Low light".into()));
    });
    let noted = set_field(h(), vec![b.clone()], details);
    did(noted, "note of “p3_red” changed");
    let details = field(|p| {
        p.year = Some(Some("1831".into()));
        p.credit = Some(Some("Museum".into()));
    });
    let known = set_field(h(), vec![b.clone()], details);
    did(known, "details of “p3_red” changed");

    let link = add_link(h(), a.clone(), b.clone(), "same light".into());
    let link = did(link, "link from “Harbour” to “p3_red” added");
    let why = update_link(h(), link.clone(), "same red".into());
    did(why, "link from “Harbour” to “p3_red” changed");
    let gone = remove_link(h(), link);
    did(gone, "link from “Harbour” to “p3_red” deleted");

    let board = create_board(h(), "River".into(), vec![a.clone()]);
    let board = did(board, "board “River” created");
    let put = set_board_members(h(), board.clone(), both());
    did(put, "“p3_red” put on board “River”");
    let turned = set_board_members(h(), board.clone(), vec![b.clone(), a.clone()]);
    did(turned, "board “River” put in another order");
    let renamed = rename_board(h(), board.clone(), "Lake".into());
    did(renamed, "board “River” renamed to “Lake”");
    let off = set_board_members(h(), board.clone(), vec![b.clone()]);
    did(off, "“Harbour” taken off board “Lake”");
    let gone = delete_board(h(), board);
    did(gone, "board “Lake” deleted");

    let own = add_technique(h(), halo(), None);
    let own = did(own, "technique “Halo glow” added");
    let name = TechniquePatch {
        name: Some("Halo".into()),
        ..Default::default()
    };
    let renamed = update_technique(h(), own.clone(), name);
    did(renamed, "technique “Halo glow” renamed to “Halo”");
    let words = TechniquePatch {
        synonyms: Some(vec!["glow".into()]),
        ..Default::default()
    };
    let known = update_technique(h(), own.clone(), words);
    did(known, "technique “Halo” changed");
    let gone = delete_technique(h(), own, None);
    did(gone, "technique “Halo” deleted");
    let (name, label) = ("Provoke".into(), "Make it sting".into());
    let op = add_operation(h(), name, label, "x".into(), None);
    did(op, "operation “Make it sting” added");

    let trashed = trash_references(h(), both());
    did(trashed, "2 pictures moved to the Trash");
    let back = restore_references(h(), vec![a.clone()]);
    did(back, "“Harbour” brought back from the Trash");
    let back = restore_references(h(), vec![b.clone()]);
    did(back, "“p3_red” brought back from the Trash");
    let merged = merge_references(h(), a, vec![b]);
    did(merged, "“p3_red” moved to the Trash");

    let step = |c: Result<Change, String>| c.unwrap().step;
    let mut undone: Vec<String> = std::iter::from_fn(|| step(undo(h()))).collect();
    undone.reverse();
    assert_eq!(undone, want);
    let redone: Vec<String> = std::iter::from_fn(|| step(redo(h()))).collect();
    assert_eq!(redone, want);
}

#[test]
fn a_step_names_a_long_title_short() {
    let (e, id) = with_small();
    let long = "é".repeat(60);
    let title = field(|p| p.title = Some(Some(long)));
    set_field(e.handle(), vec![id], title).unwrap();
    let step = undo(e.handle()).unwrap().step.unwrap();
    assert_eq!(step, format!("title of “{}…” changed", "é".repeat(40)));
}

/// S9-1: the window puts pictures that come back where they were, so it needs the order.
#[test]
fn a_picture_that_comes_back_brings_the_order() {
    let (e, a, b) = two_refs();
    let c = e.import("rotated.jpg").unwrap().added[0].clone();
    let all = Some(vec![a, b.clone(), c]);
    trash_references(e.handle(), vec![b.clone()]).unwrap();
    assert_eq!(undo(e.handle()).unwrap().order, all);
    trash_references(e.handle(), vec![b.clone()]).unwrap();
    assert_eq!(restore_references(e.handle(), vec![b]).unwrap().order, all);
    let more = import_with(e.handle(), "baseline.jpg").unwrap();
    assert_eq!(more.change.order, None, "new ones stand at the end");
}

// ---------- closing (E8-1, O4-1, E8-2) ----------

#[test]
fn a_close_waits_for_typed_text() {
    let e = created();
    let state = st(&e);
    let owed = || state.close_owed.load(Ordering::SeqCst);
    set_typing(e.handle(), true);
    assert_eq!(close_decision(&state), CloseDecision::Wait);
    stay_open(e.handle()); // "Keep writing"
    set_typing(e.handle(), false);
    assert!(!owed(), "that close is off");
    set_typing(e.handle(), true);
    assert_eq!(close_decision(&state), CloseDecision::Wait);
    assert!(owed());
    set_typing(e.handle(), false); // saved, or to be thrown away
    assert!(!owed(), "the close went on");
    assert_eq!(close_decision(&state), CloseDecision::Close);
}

fn first_tag(e: &Env) -> serde_json::Value {
    saved(e)["references"][0]["tags"][0]["techniqueId"].clone()
}

/// A sign-out, and Quit from the Dock on a Mac, send `Exit` alone. Nobody is left to ask, and
/// nothing is waited for.
#[test]
fn an_exit_saves_at_once_whatever_still_runs() {
    let (e, id) = with_small();
    add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
    let state = st(&e);
    set_typing(e.handle(), true);
    let _gate = lock(&state.import_gate);
    crate::on_run(&e.handle(), &tauri::RunEvent::Exit);
    assert_eq!(first_tag(&e), "chiaroscuro");
}

#[test]
fn another_close_goes_ahead_when_one_waits_too_long() {
    let (e, id) = with_small();
    let state = st(&e);
    let _gate = lock(&state.import_gate); // a copy that hangs
    add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
    let later = || {
        let mut since = lock(&state.close_since);
        *since = Some(since.unwrap() - PATIENCE);
    };
    assert_eq!(window_close(&state), CloseDecision::Wait);
    assert_eq!(window_close(&state), CloseDecision::Wait, "a double click");
    later();
    set_typing(e.handle(), true); // the window asks about typed text
    assert_eq!(window_close(&state), CloseDecision::Wait);
    later(); // and says nothing more
    assert_eq!(window_close(&state), CloseDecision::Close);
    assert_eq!(first_tag(&e), "chiaroscuro");
    // "Close without saving", to that question: from then on only the copy is waited for.
    set_typing(e.handle(), true);
    assert_eq!(window_close(&state), CloseDecision::Wait);
    set_typing(e.handle(), true);
    set_typing(e.handle(), false);
    later();
    assert_eq!(window_close(&state), CloseDecision::Close);
}

#[test]
fn a_close_that_could_not_save_is_no_longer_waited_for() {
    let (e, id) = with_small();
    let state = st(&e);
    let gate = lock(&state.import_gate);
    assert_eq!(window_close(&state), CloseDecision::Wait);
    drop(gate);
    fs::create_dir(root_of(&e).join("library.json.tmp")).unwrap();
    add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
    let decision = window_close(&state);
    assert!(matches!(decision, CloseDecision::Prevent(_)));
    assert_eq!(
        *lock(&state.close_since),
        None,
        "or a later close asks nothing"
    );
}

/// An import that can't save gives up the close that waited for it, so that the artist sees why.
/// The next close is a new one, and must not cut the next copy short.
#[test]
fn a_close_given_up_does_not_count_for_the_next_one() {
    let e = created();
    let state = st(&e);
    let gate = lock(&state.import_gate);
    assert_eq!(window_close(&state), CloseDecision::Wait);
    drop(gate);
    let blocker = root_of(&e).join("library.json.tmp");
    fs::create_dir(&blocker).unwrap();
    e.import("small.jpg").unwrap_err();
    fs::remove_dir(&blocker).unwrap();
    let mut since = lock(&state.close_since);
    *since = since.map(|at| at - PATIENCE);
    drop(since);
    let _gate = lock(&state.import_gate); // the pictures, added again
    assert_eq!(window_close(&state), CloseDecision::Wait);
}

/// The dialog after a close that went ahead past a copy that hangs: "Try again" did nothing.
#[test]
fn try_again_saves_and_waits_for_no_copy() {
    let (e, id) = with_small();
    let state = st(&e);
    let blocker = root_of(&e).join("library.json.tmp");
    fs::create_dir(&blocker).unwrap();
    add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
    let _gate = lock(&state.import_gate);
    assert!(retry_save(e.handle()).is_err());
    fs::remove_dir(&blocker).unwrap();
    assert_eq!(retry_save(e.handle()), Ok(()));
    assert_eq!(first_tag(&e), "chiaroscuro");
}

/// The end of the typing closed the window, which found the gate held and was told to wait, which
/// ended the typing again, as fast as both could.
#[test]
fn a_close_is_left_to_whoever_holds_the_gate() {
    let e = created();
    let state = st(&e);
    let owed = || state.close_owed.load(Ordering::SeqCst);
    let h = e.handle();
    let gate = hold_gate(&h);
    assert_eq!(close_decision(&state), CloseDecision::Wait);
    set_typing(e.handle(), false);
    assert!(owed(), "not tried while the gate is held");
    drop(gate);
    assert!(!owed());
}

#[test]
fn a_rebuild_stops_for_a_close() {
    let e = created();
    let names = ["small.jpg", "p3_red.png", "rotated.jpg"];
    let ids = names.map(|n| e.import(n).unwrap().added[0].clone());
    wait_saved(&e);
    let root = root_of(&e);
    ids.iter().for_each(|id| drop_thumbs(&root, id));
    let slow = &crate::integrity::tests::SLOW;
    lock(slow).push((root.clone(), Duration::from_millis(400)));
    open_library(e.handle(), e.lib.clone()).unwrap();
    let state = st(&e);
    until("the rebuild began", || {
        state.import_gate.try_lock().is_err()
    });
    assert_eq!(close_decision(&state), CloseDecision::Wait);
    until("the close was taken", || {
        !state.close_owed.load(Ordering::SeqCst)
    });
    assert!(
        !crate::integrity::has_thumbs(&root, &ids[2]),
        "it went on to the end"
    );
}

#[test]
fn a_close_waits_for_an_export() {
    let (e, id) = with_small();
    let state = st(&e);
    let owed = || state.close_owed.load(Ordering::SeqCst);
    let h = e.handle();
    let one = Exporting::start(&h);
    let two = Exporting::start(&h);
    assert_eq!(close_decision(&state), CloseDecision::Wait);
    drop(one);
    assert!(owed(), "the other still runs");
    drop(two);
    assert!(!owed());
    assert_eq!(close_decision(&state), CloseDecision::Close);
    // One that leaves something out keeps the window, which says so.
    let board = create_board(e.handle(), "River".into(), vec![id]).unwrap();
    let file = root_of(&e).join("images").join(&live(&e)[0].file);
    fs::remove_file(file).unwrap();
    set_typing(e.handle(), true);
    assert_eq!(close_decision(&state), CloseDecision::Wait);
    let dest = tempfile::tempdir().unwrap();
    let dest = dest.path().to_string_lossy().into_owned();
    let report = export_board(e.handle(), board.created.unwrap(), dest).unwrap();
    assert_eq!(report.skipped.len(), 1);
    assert!(!owed());
}

fn live(e: &Env) -> Vec<Reference> {
    let state = st(e);
    let open = lock(&state.open);
    open.as_ref().unwrap().lib.data.references.clone()
}

// ---------- settings and the window's place (E9-1, E9-2) ----------

#[test]
fn a_close_keeps_the_place_of_the_window() {
    let e = created();
    let state = st(&e);
    keep_place(&state);
    assert_eq!(last_place(&state), None, "no window, nothing to keep");
    let place = Place {
        x: -8,
        y: 0,
        width: 976,
        height: 1040,
        maximized: true,
    };
    *lock(&state.place) = Some(place);
    keep_place(&state);
    assert_eq!(last_place(&state), Some(place));
    assert_eq!(e.settings().last_library, Some(e.lib.clone()));
}

// ---------- the library folder is gone (S8-4) ----------

#[test]
fn a_moved_library_is_named_and_never_made_again_empty() {
    let (e, id) = with_small();
    wait_saved(&e);
    let (root, away) = (root_of(&e), root_of(&e).with_file_name("elsewhere"));
    fs::rename(&root, &away).unwrap();
    add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
    let CloseDecision::Prevent(why) = close_decision(&st(&e)) else {
        panic!("closed without saving");
    };
    assert!(why.contains("not at"), "{why}");
    assert!(why.contains(&*root.to_string_lossy()), "{why}");
    let import = e.import("p3_red.png").unwrap_err();
    assert_eq!(import, why);
    assert!(!root.exists());
    // Put back, the edit is saved after all.
    fs::rename(&away, &root).unwrap();
    assert_eq!(close_decision(&st(&e)), CloseDecision::Close);
    assert_eq!(
        saved(&e)["references"][0]["tags"][0]["techniqueId"],
        "chiaroscuro"
    );
}

// ---------- a damaged original (S10-2) ----------

#[test]
fn importing_a_picture_again_puts_a_changed_file_right_and_keeps_it() {
    let (e, id) = with_small();
    let root = root_of(&e);
    let hash = live(&e)[0].hash.clone();
    let file = root.join("images").join(&live(&e)[0].file);
    let good = fs::read(&file).unwrap();
    let thumb = thumb_path_in(&root, &hash, 256).unwrap();
    let small = fs::read(&thumb).unwrap();
    let heard = Arc::new(Mutex::new(vec![]));
    let h2 = heard.clone();
    e.app.listen("library://thumbs-rebuilt", move |ev| {
        lock(&h2).push(ev.payload().to_string());
    });
    let preview = cache_of(&e).join(format!("{hash}.png"));
    let preview = {
        fs::create_dir_all(preview.parent().unwrap()).unwrap();
        fs::write(&preview, b"of the changed one").unwrap();
        preview
    };
    for (n, kept) in [(1, "changed.jpg"), (2, "changed-2.jpg")] {
        // A program saved over it, and its thumbnail was made again from that.
        let other = [fixture("rotated.jpg"), fixture("p3_red.png")][n - 1].clone();
        fs::copy(&other, &file).unwrap();
        fs::write(&thumb, b"of the changed one").unwrap();
        let r = e.import("small.jpg").unwrap();
        assert_eq!(r.duplicates, [(fixture("small.jpg"), id.clone())]);
        let kept = format!("images/{hash}-{kept}");
        assert_eq!(r.warnings.len(), 1);
        assert!(
            r.warnings[0].1.contains("back in place"),
            "{:?}",
            r.warnings
        );
        assert!(r.warnings[0].1.ends_with(&kept), "{:?}", r.warnings);
        assert_eq!(fs::read(&file).unwrap(), good);
        assert_eq!(fs::read(root.join(kept)).unwrap(), fs::read(other).unwrap());
        assert_eq!(fs::read(&thumb).unwrap(), small);
        assert!(
            !preview.exists(),
            "the lightbox made it from the changed one"
        );
        assert_eq!(
            lock(&heard).len(),
            n,
            "the window loads the thumbnail again"
        );
    }
    assert!(lock(&heard)[0].contains(&id));
    assert_eq!(live(&e).len(), 1);
    assert!(e.import("small.jpg").unwrap().warnings.is_empty());
    // What was kept is no picture of the library, and no leftover of a crash either.
    let view = open_library(e.handle(), e.lib.clone()).unwrap();
    assert!(view.integrity.is_none(), "{:?}", view.integrity);
}
