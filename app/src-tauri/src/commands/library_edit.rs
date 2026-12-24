//! Commands on whole references: the Trash, tags for several at once, repeats, crops and merges.

use super::*;
use crate::duplicates::{self, DupGroup};
use crate::edit::{same_tag, validate_region};
use crate::library::image_path_in;
use std::fs;
use std::io::ErrorKind;

/// One undo step for every reference; a tag a reference already has is not added again.
/// IPC args: `{ refIds, tags }`.
#[tauri::command]
pub fn add_tags_to<R: Runtime>(
    app: AppHandle<R>,
    ref_ids: Vec<String>,
    tags: Vec<NewTag>,
) -> Result<Change, String> {
    commit(&app, |o| {
        let refs: HashMap<&str, &Reference> = by_id(&o.lib.data);
        let mut seen = HashSet::new();
        let mut parts = vec![];
        for ref_id in ref_ids.iter().filter(|id| seen.insert(id.as_str())) {
            let r = refs.get(ref_id.as_str());
            let r = r.ok_or_else(|| EditError::UnknownReference(ref_id.clone()).to_string())?;
            let mut new: Vec<Tag> = vec![];
            for t in &tags {
                let t = t.clone().into_tag(new_id("t"));
                if !r.tags.iter().chain(&new).any(|have| same_tag(have, &t)) {
                    new.push(t);
                }
            }
            if !new.is_empty() {
                parts.push(Edit::AddTags {
                    ref_id: ref_id.clone(),
                    tags: new,
                });
            }
        }
        Ok((Edit::Batch(parts), None))
    })
}

fn by_id(data: &LibraryData) -> HashMap<&str, &Reference> {
    data.references.iter().map(|r| (r.id.as_str(), r)).collect()
}

/// The region of these tags, moved or drawn anew: one undo step. IPC args:
/// `{ refId, tagIds, region }`.
#[tauri::command]
pub fn move_region<R: Runtime>(
    app: AppHandle<R>,
    ref_id: String,
    tag_ids: Vec<String>,
    region: Region,
) -> Result<Change, String> {
    commit(&app, |o| {
        let parts = tag_ids.iter().map(|id| {
            let before = find_tag(o, &ref_id, id)?.1.clone();
            let after = Tag {
                region: Some(region.clone()),
                ..before.clone()
            };
            Ok(Edit::ReplaceTag {
                ref_id: ref_id.clone(),
                before,
                after,
            })
        });
        Ok((Edit::Batch(parts.collect::<Result<_, String>>()?), None))
    })
}

/// Off every board and out of every link, in one undo step. IPC args: `{ ids }`.
#[tauri::command]
pub fn trash_references<R: Runtime>(app: AppHandle<R>, ids: Vec<String>) -> Result<Change, String> {
    commit(&app, |o| {
        if ids.is_empty() {
            return Ok((Edit::Batch(vec![]), None));
        }
        let e = edit::to_trash(&o.lib.data, &ids, &import::now_iso());
        Ok((e.map_err(|e| e.to_string())?, None))
    })
}

/// The taxonomy to check a trashed picture's tags against. One that stands in for a lost one may
/// lack techniques the artist still uses: then `None`.
pub(super) fn own_taxonomy(o: &Open) -> Option<&Taxonomy> {
    (!o.tax.stands_in()).then_some(&o.tax)
}

/// Back with tags, note, links and board places, in one undo step. IPC args: `{ ids }`.
#[tauri::command]
pub fn restore_references<R: Runtime>(
    app: AppHandle<R>,
    ids: Vec<String>,
) -> Result<Change, String> {
    commit(&app, |o| {
        if ids.is_empty() {
            return Ok((Edit::Batch(vec![]), None));
        }
        let e = edit::restore(&o.lib.data, own_taxonomy(o), &ids);
        Ok((e.map_err(|e| e.to_string())?, None))
    })
}

/// `keep_id` gains what the others have; the others go to the Trash. One undo step.
/// IPC args: `{ keepId, dropIds }`.
#[tauri::command]
pub fn merge_references<R: Runtime>(
    app: AppHandle<R>,
    keep_id: String,
    drop_ids: Vec<String>,
) -> Result<Change, String> {
    commit(&app, |o| {
        let (data, now) = (&o.lib.data, import::now_iso());
        let e = edit::merge_references(data, &o.tax, &keep_id, &drop_ids, &now);
        Ok((e.map_err(|e| e.to_string())?, None))
    })
}

/// Deletes those of `ids` that are in the Trash for good. library.json is saved first; the
/// files go after, and only those no other reference uses, here or in the Trash. What can't be
/// deleted now (a crash, a file in use) stays on a list for the next open. Undo history
/// is cleared: it could bring back a reference whose file is gone. Waits for a running import,
/// which may be about to restore one of them. IPC args: `{ ids }`.
#[tauri::command(async)]
pub fn empty_trash<R: Runtime>(app: AppHandle<R>, ids: Vec<String>) -> Result<Change, String> {
    let st = app.state::<AppState>();
    let ids: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let gate = hold_gate(&app);
    let (change, root, used) = {
        let mut open = lock(&st.open);
        let o = open.as_mut().ok_or(NO_LIBRARY)?;
        let before = o.lib.data.trash.clone();
        let (gone, mut kept): (Vec<Trashed>, Vec<Trashed>) =
            (before.iter().cloned()).partition(|t| ids.contains(t.reference.id.as_str()));
        if gone.is_empty() {
            return Ok(change(o, &Touched::default(), None));
        }
        // A link that waited for a picture now gone for good goes too: the same file imported
        // again has the same id, and is a new picture.
        let gone_ids: HashSet<&String> = gone.iter().map(|t| &t.reference.id).collect();
        for t in &mut kept {
            t.links
                .retain(|l| !gone_ids.contains(&l.from_ref) && !gone_ids.contains(&l.to_ref));
        }
        edit::close_gaps(&mut kept, &gone);
        // Before the save: after it, nothing else remembers these files.
        let listed = pending::load(&o.lib.root, DELETING).and_then(|mut list| {
            list.extend(gone.iter().map(|t| Doomed {
                hash: t.reference.hash.clone(),
                file: t.reference.file.clone(),
            }));
            pending::store(&o.lib.root, DELETING, &list)
        });
        if let Err(e) = listed {
            eprintln!("Couldn't update {DELETING}: {e}");
            return Err("The Trash could not be emptied. Check that the library folder isn't read-only and that the disk has space, then try again.".into());
        }
        o.lib.data.trash = kept;
        let pending = o.debounce.library_dirty();
        o.debounce.touch(Instant::now(), true, false);
        if let Err(e) = flush_open(o) {
            o.lib.data.trash = before;
            if !pending {
                o.debounce.clear_library();
            }
            finish_emptying(&o.lib.root, &st.cache_dir, &in_use(&o.lib.data)); // off the list
            return Err(e);
        }
        o.history.clear();
        // The save before this one is the backup, and it still lists the pictures.
        if let Err(e) = o.lib.save() {
            eprintln!("The backup still lists the emptied pictures: {e}");
        }
        let touched = Touched {
            trash: true,
            ..Touched::default()
        };
        (
            change(o, &touched, None),
            o.lib.root.clone(),
            in_use(&o.lib.data),
        )
    };
    finish_emptying(&root, &st.cache_dir, &used);
    drop(gate);
    hooks::after_change(&app, &change);
    similar::start_hook(&app); // forgets what Find similar knew of them
    Ok(change)
}

/// The files of emptied pictures that are still to be deleted.
const DELETING: &str = "trash.deleting.json";

#[derive(Serialize, Deserialize)]
struct Doomed {
    hash: String,
    file: String,
}

/// The hashes and file names every reference uses, the Trash included.
fn in_use(data: &LibraryData) -> HashSet<String> {
    let trashed = data.trash.iter().map(|t| &t.reference);
    let all = data.references.iter().chain(trashed);
    all.flat_map(|r| [r.hash.clone(), r.file.clone()]).collect()
}

/// On open, under the import gate: deletes what an earlier Empty Trash could not. Not when the
/// backup was opened: it can lack a picture that was imported again since.
pub(super) fn resume_emptying(lib: &Library, cache: &Path) {
    if !lib.recovered_from_backup {
        finish_emptying(&lib.root, cache, &in_use(&lib.data));
    }
}

/// Deletes the files on the list and takes them off it. One that is in use again (or that an
/// unfinished import has just stored) is only taken off. Under the import gate.
fn finish_emptying(root: &Path, cache: &Path, used: &HashSet<String>) {
    let done = pending::load::<Doomed>(root, DELETING).and_then(|mut list| {
        if list.is_empty() {
            return Ok(());
        }
        let unfinished = pending::unfinished(root)?;
        let unfinished: HashSet<&str> = unfinished.iter().map(|e| e.hash.as_str()).collect();
        list.retain(|d| {
            let keep = used.contains(&d.hash)
                || used.contains(&d.file)
                || unfinished.contains(d.hash.as_str());
            !keep && !delete_files(root, &cache.join("lightbox"), d)
        });
        pending::store(root, DELETING, &list)
    });
    if let Err(e) = done {
        eprintln!("Couldn't finish emptying the Trash: {e}");
    }
}

/// What the lightbox has made of the picture `hash`.
pub(super) fn lightbox_files(cache: &Path, hash: &str) -> impl Iterator<Item = PathBuf> {
    let all = fs::read_dir(cache).into_iter().flatten().flatten();
    let mine = all.filter(move |e| e.file_name().to_string_lossy().starts_with(hash));
    mine.map(|e| e.path())
}

/// The image, its thumbnails and its lightbox previews. Paths come from the guards that name
/// every library file, so a hand-edited list can't point this anywhere else. `false` when one
/// is still there.
fn delete_files(root: &Path, cache: &Path, r: &Doomed) -> bool {
    let Ok(thumb) = thumb_path_in(root, &r.hash, 256) else {
        return true; // not a hash Horus wrote
    };
    let mut paths = vec![thumb];
    paths.extend(thumb_path_in(root, &r.hash, 1024));
    if r.file.starts_with(&r.hash) {
        paths.extend(image_path_in(root, &r.file));
    }
    paths.extend(lightbox_files(cache, &r.hash));
    let mut gone = true;
    for p in paths {
        if let Err(e) = fs::remove_file(&p)
            && e.kind() != ErrorKind::NotFound
        {
            eprintln!("Couldn't delete {}: {e}", p.display());
            gone = false;
        }
    }
    gone
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Repeat {
    pub ref_id: String,
    pub title: String,
    pub folder: Option<String>,
}

/// The first free `<hash>-2`, `<hash>-3`...; a trashed reference keeps its id.
fn repeat_id(taken: &HashSet<String>, hash: &str) -> String {
    (2..)
        .map(|n| format!("{hash}-{n}"))
        .find(|id| !taken.contains(id))
        .expect("an unbounded sequence always finds a free id")
}

fn taken_ids(data: &LibraryData) -> HashSet<String> {
    let trashed = data.trash.iter().map(|t| &t.reference);
    let all = data.references.iter().chain(trashed);
    all.map(|r| r.id.clone()).collect()
}

/// `r`'s picture as a new reference: the same file and the facts about it, none of what the
/// artist wrote about this use of it (tags, note).
fn again(r: &Reference, id: String, title: String, folder: Option<String>) -> Reference {
    Reference {
        id,
        title,
        folder,
        note: None,
        tags: vec![],
        added_at: import::now_iso(),
        ..r.clone()
    }
}

/// The region of `source` that was saved as `<hash>.png`, as a new reference. It gets an id of
/// its own when the same region is a picture already, here or in the Trash.
fn cropped(
    data: &LibraryData,
    source: &Reference,
    hash: String,
    (width, height): (u32, u32),
    title: String,
) -> Reference {
    let taken = taken_ids(data);
    let id = match taken.contains(&hash) {
        true => repeat_id(&taken, &hash),
        false => hash.clone(),
    };
    Reference {
        file: format!("{hash}.png"),
        hash,
        width,
        height,
        animated: false,
        ..again(source, id, title, source.folder.clone())
    }
}

/// The same picture again as a reference of its own, sharing the file: a repeated frame. One
/// undo step. A blank title keeps the original's. IPC args: `{ items }`.
#[tauri::command]
pub fn add_repeats<R: Runtime>(app: AppHandle<R>, items: Vec<Repeat>) -> Result<Change, String> {
    commit(&app, |o| {
        let mut taken = taken_ids(&o.lib.data);
        let have = by_id(&o.lib.data);
        let mut refs = vec![];
        for item in items {
            let r = have.get(item.ref_id.as_str());
            let r =
                r.ok_or_else(|| EditError::UnknownReference(item.ref_id.clone()).to_string())?;
            let id = repeat_id(&taken, &r.hash);
            taken.insert(id.clone());
            let title = clean(Some(&item.title)).unwrap_or_else(|| r.title.clone());
            refs.push(again(r, id, title, clean(item.folder.as_deref())));
        }
        Ok((Edit::AddReferences { refs }, None))
    })
}

/// Saves the region as a picture of its own, linked to its source ("Detail of <the source's
/// title>"), in one undo step. `Change.created` is its id. The decode runs with no state lock.
/// IPC args: `{ refId, region, title }`.
#[tauri::command(async)]
pub fn crop_reference<R: Runtime>(
    app: AppHandle<R>,
    ref_id: String,
    region: Region,
    title: String,
) -> Result<Change, String> {
    let st = app.state::<AppState>();
    let title = clean(Some(&title)).ok_or_else(|| EditError::EmptyTitle.to_string())?;
    if let Some((name, max)) = Field::Title.cap()
        && title.chars().count() > max
    {
        return Err(EditError::TooLong(name, max).to_string());
    }
    if !validate_region(&region) {
        return Err("The region must lie inside the picture.".into());
    }
    let gate = hold_gate(&app); // writes an image, as an import does
    let (root, source, hashes) = {
        let open = lock(&st.open);
        let lib = &open.as_ref().ok_or(NO_LIBRARY)?.lib;
        let r = lib.data.references.iter().find(|r| r.id == ref_id);
        let r = r.ok_or_else(|| EditError::UnknownReference(ref_id.clone()).to_string())?;
        let trashed = lib.data.trash.iter().map(|t| &t.reference);
        let hashes: HashSet<String> = (lib.data.references.iter().chain(trashed))
            .map(|r| r.hash.clone())
            .collect();
        (lib.root.clone(), r.clone(), hashes)
    };
    let original = image_path_in(&root, &source.file).map_err(library_error)?;
    let d = import::decode_srgb(&original).map_err(|e| {
        eprintln!("Crop: {}: {e:?}", original.display());
        "The picture's file is missing or can't be read.".to_string()
    })?;
    // The pixels the region touches: at least one, never past the edge.
    let span = |from: f32, len: f32, max: u32| {
        let max_f = f64::from(max);
        let a = ((f64::from(from) * max_f).round() as u32).min(max - 1);
        let b = (((f64::from(from) + f64::from(len)) * max_f).round() as u32).clamp(a + 1, max);
        (a, b - a)
    };
    let (x, w) = span(region.x, region.w, d.width);
    let (y, h) = span(region.y, region.h, d.height);
    let crop = image::imageops::crop_imm(&d.rgba, x, y, w, h).to_image();
    drop(d);
    let mut intake = import::Intake {
        title: Some(title.clone()),
        folder: source.folder.clone(),
        source_url: source.source_url.clone(),
        pending: Some(Pending::open(&root)),
        ..Default::default()
    };
    let stored = import::store_pixels(&root, &crop, &|h| hashes.contains(h), &mut intake);
    let (hash, _) = stored.map_err(|e| {
        eprintln!("Crop: {e:?}");
        "Could not save the new picture. Check that the library folder isn't read-only and that the disk has space.".to_string()
    })?;
    let change = {
        let mut open = lock(&st.open);
        let o = open.as_mut().filter(|o| o.lib.root == root);
        let o = o.ok_or("Another library was opened meanwhile, so nothing was added to it.")?;
        let data = &o.lib.data;
        let new = cropped(data, &source, hash, (w, h), title);
        let id = new.id.clone();
        let mut parts = vec![Edit::AddReferences { refs: vec![new] }];
        // The source can have gone to the Trash while the crop was saved.
        if data.references.iter().any(|r| r.id == source.id) {
            let link = Link {
                id: new_id("link"),
                from_ref: id.clone(),
                to_ref: source.id.clone(),
                why: format!("Detail of {}", source.title),
            };
            parts.push(Edit::AddLink { link });
        }
        Change {
            created: Some(id),
            ..add_saved(&st, o, Edit::Batch(parts))?
        }
    };
    drop(gate);
    hooks::after_change(&app, &change);
    Ok(change)
}

/// Pictures that look the same, for the artist to review. Reads files with no state lock, off
/// the main thread, and changes nothing.
#[tauri::command(async)]
pub fn find_duplicates<R: Runtime>(app: AppHandle<R>) -> Result<Vec<DupGroup>, String> {
    let st = app.state::<AppState>();
    let (root, refs) = {
        let open = lock(&st.open);
        let lib = &open.as_ref().ok_or(NO_LIBRARY)?.lib;
        (lib.root.clone(), visible(lib).references.clone())
    };
    Ok(duplicates::find(&root, &refs))
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    fn ids(c: &Change) -> Vec<&str> {
        c.references
            .iter()
            .map(|v| v.reference.id.as_str())
            .collect()
    }

    fn live(e: &Env) -> Vec<Reference> {
        let st = e.app.state::<AppState>();
        lock(&st.open).as_ref().unwrap().lib.data.references.clone()
    }

    fn files(e: &Env) -> usize {
        let root = root_of(e);
        ["images", "thumbs/256", "thumbs/1024"]
            .iter()
            .map(|d| fs::read_dir(root.join(d)).unwrap().count())
            .sum()
    }

    fn repeat(id: &str, title: &str) -> Repeat {
        Repeat {
            ref_id: id.into(),
            title: title.into(),
            folder: Some("sq010".into()),
        }
    }

    #[test]
    fn trash_and_restore_are_one_step_each_and_survive_a_reopen() {
        // e4, p3, t3
        let (e, a, b) = two_refs();
        add_tags(e.handle(), a.clone(), vec![chiaroscuro()]).unwrap();
        add_link(e.handle(), a.clone(), b.clone(), "same light".into()).unwrap();
        create_board(e.handle(), "Harbour".into(), vec![b.clone(), a.clone()]).unwrap();
        let c = trash_references(e.handle(), vec![a.clone()]).unwrap();
        assert_eq!(c.removed, std::slice::from_ref(&a));
        assert_eq!(c.links.as_ref().unwrap().len(), 0);
        let t = c.trash.as_ref().unwrap();
        assert_eq!(t[0].reference.reference.id, a);
        assert_eq!(t[0].boards, ["Harbour"]);
        let json = serde_json::to_value(&c).unwrap();
        assert!(
            json["trash"][0]["reference"]["thumb256"].is_string(),
            "{json}"
        );
        assert!(
            json["trash"][0]["removedAt"]
                .as_str()
                .unwrap()
                .ends_with('Z')
        );
        assert_eq!(related(e.handle(), a.clone()), Ok(vec![]));
        wait_saved(&e);
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!((view.references.len(), view.trash.len()), (1, 1));
        assert!(view.integrity.is_none(), "{:?}", view.integrity);
        let c = restore_references(e.handle(), vec![a.clone()]).unwrap();
        assert_eq!(ids(&c), [a.as_str()]);
        assert_eq!(c.references[0].reference.tags.len(), 1);
        assert_eq!(c.links.as_ref().unwrap().len(), 1);
        assert_eq!(c.boards.as_ref().unwrap()[0].reference_ids, [b, a]);
        assert!(c.trash.unwrap().is_empty());
        let u = undo(e.handle()).unwrap();
        assert_eq!(u.trash.unwrap().len(), 1);
        assert!(!u.can_undo, "one step");
        // Only a change to the Trash sends it.
        let note = serde_json::from_value(serde_json::json!({"note": "x"})).unwrap();
        let id = live(&e)[0].id.clone();
        assert!(
            set_field(e.handle(), vec![id], note)
                .unwrap()
                .trash
                .is_none()
        );
    }

    #[test]
    fn the_trash_is_newest_first_and_hides_a_bad_hash() {
        let (e, a, b) = two_refs();
        trash_references(e.handle(), vec![a.clone()]).unwrap();
        trash_references(e.handle(), vec![b.clone()]).unwrap();
        {
            let st = e.app.state::<AppState>();
            let mut open = lock(&st.open);
            let trash = &mut open.as_mut().unwrap().lib.data.trash;
            let mut bad = trash[0].clone();
            bad.reference.id = "bad".into();
            bad.reference.hash = "../../evil".into();
            trash.push(bad);
        }
        wait_saved(&e);
        let c = create_board(e.handle(), "New".into(), vec![]).unwrap();
        assert!(c.trash.is_none());
        let st = e.app.state::<AppState>();
        let open = lock(&st.open);
        let view = trash_view(&open.as_ref().unwrap().lib);
        let got: Vec<&str> = view
            .iter()
            .map(|t| t.reference.reference.id.as_str())
            .collect();
        assert_eq!(got, [b, a]);
    }

    #[test]
    fn emptying_the_trash_deletes_only_what_nothing_uses() {
        let (e, a, b) = two_refs();
        let root = root_of(&e);
        add_repeats(e.handle(), vec![repeat(&a, "sh0080")]).unwrap();
        let cache = cache_of(&e);
        fs::create_dir_all(&cache).unwrap();
        let (preview, other) = (cache.join(format!("{b}.png")), cache.join("other.png"));
        fs::write(&preview, b"x").unwrap();
        fs::write(&other, b"x").unwrap();
        trash_references(e.handle(), vec![a.clone(), b.clone()]).unwrap();
        assert_eq!(files(&e), 6);
        // A live id and an unknown one are not in the Trash: nothing happens to them.
        let twin = format!("{a}-2");
        let c = empty_trash(e.handle(), vec![twin.clone(), "x".into()]).unwrap();
        assert!(c.trash.is_none() && c.can_undo);
        let c = empty_trash(e.handle(), vec![a.clone(), twin.clone()]).unwrap();
        assert_eq!(c.trash.unwrap().len(), 1);
        assert!(!c.can_undo && !c.can_redo);
        assert_eq!(files(&e), 6, "the repeat still uses the picture");
        let c = empty_trash(e.handle(), vec![b.clone()]).unwrap();
        assert!(c.trash.unwrap().is_empty());
        assert_eq!(files(&e), 3);
        assert!(!preview.exists() && other.exists());
        let saved = fs::read_to_string(root.join("library.json")).unwrap();
        assert!(!saved.contains(&format!("\"{b}\"")), "saved at once");
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.references[0].reference.id, twin);
        assert!(view.integrity.is_none(), "{:?}", view.integrity);
    }

    #[test]
    fn a_restore_while_the_taxonomy_is_damaged_keeps_every_tag() {
        let (e, a, b) = two_refs();
        let halo = serde_json::from_value(serde_json::json!({"name": "Halo", "description": "x",
            "operationId": "differentiate", "domainId": "feature"}));
        let id = add_technique(e.handle(), halo.unwrap(), None)
            .unwrap()
            .created
            .unwrap();
        let mut own = chiaroscuro();
        own.technique_id = Some(id);
        for r in [&a, &b] {
            add_tags(e.handle(), r.clone(), vec![own.clone()]).unwrap();
        }
        let before = live(&e);
        trash_references(e.handle(), vec![a.clone(), b.clone()]).unwrap();
        wait_saved(&e);
        for f in ["taxonomy.json", "taxonomy.bak.json"] {
            fs::write(root_of(&e).join(f), "{").unwrap();
        }
        // The second open finds a whole file: the starting list, saved by the first.
        for _ in 0..2 {
            open_library(e.handle(), e.lib.clone()).unwrap();
        }
        let own_list = get_taxonomy(e.handle()).unwrap();
        assert!(own_list.techniques.iter().all(|t| t.name != "Halo"));
        restore_references(e.handle(), vec![a.clone()]).unwrap();
        // The other one by importing its file again.
        let file = root_of(&e).join("images").join(&before[1].file);
        let copy = Path::new(&e.lib).with_file_name(&before[1].file);
        fs::copy(file, &copy).unwrap();
        let r = import_paths(
            e.handle(),
            vec![copy.to_string_lossy().into_owned()],
            None,
            None,
        );
        let r = tauri::async_runtime::block_on(r).unwrap();
        assert_eq!(r.report.restored, [b]);
        let tags = |refs: &[Reference]| refs.iter().map(|r| r.tags.clone()).collect::<Vec<_>>();
        assert_eq!(tags(&live(&e)), tags(&before));
    }

    /// `images/<file>` can't be deleted while a folder has its name.
    fn block(image: &Path) {
        fs::remove_file(image).unwrap();
        fs::create_dir(image).unwrap();
    }

    fn unblock(image: &Path) {
        fs::remove_dir(image).unwrap();
        fs::write(image, b"still here").unwrap();
    }

    #[test]
    fn a_file_that_could_not_be_deleted_goes_at_the_next_open() {
        let (e, a, b) = two_refs();
        let root = root_of(&e);
        let image = |id: &str| {
            let file = live(&e).iter().find(|r| r.id == id).unwrap().file.clone();
            root.join("images").join(file)
        };
        let (gone, again) = (image(&a), image(&b));
        block(&gone);
        block(&again);
        trash_references(e.handle(), vec![a.clone(), b.clone()]).unwrap();
        empty_trash(e.handle(), vec![a.clone(), b.clone()]).unwrap();
        assert!(gone.exists() && again.exists());
        // One of them is imported again before the retry: it is a new picture now.
        fs::remove_dir(&again).unwrap();
        let name = ["small.jpg", "p3_red.png"]
            .into_iter()
            .find(|n| {
                blake3::hash(&fs::read(fixture(n)).unwrap())
                    .to_hex()
                    .to_string()
                    == b
            })
            .unwrap();
        e.import(name).unwrap();
        unblock(&gone);
        for _ in 0..2 {
            let view = open_library(e.handle(), e.lib.clone()).unwrap();
            assert!(view.integrity.is_none(), "{:?}", view.integrity);
            assert!(!gone.exists());
            assert!(again.is_file());
            assert_eq!(files(&e), 3);
        }
        let left: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|f| f.file_name())
            .collect();
        assert!(!left.iter().any(|f| f == "trash.deleting.json"), "{left:?}");
    }

    #[test]
    fn a_crash_before_the_deletes_is_finished_at_the_next_open() {
        let (e, a, b) = two_refs();
        let root = root_of(&e);
        let refs = live(&e);
        // As the crash left it: both off the library and on the list, b stored again by an
        // import that never finished.
        let list: Vec<_> = refs
            .iter()
            .map(|r| serde_json::json!({"hash": r.hash, "file": r.file}))
            .chain([serde_json::json!({"hash": "../../mine", "file": "../../mine.jpg"})])
            .collect();
        let outside = Path::new(&e.lib).with_file_name("mine.jpg");
        fs::write(&outside, b"mine").unwrap();
        undo(e.handle()).unwrap();
        undo(e.handle()).unwrap();
        wait_saved(&e);
        fs::write(
            root.join("trash.deleting.json"),
            serde_json::to_vec(&list).unwrap(),
        )
        .unwrap();
        let mut unfinished = Pending::open(&root);
        unfinished.add(refs.iter().find(|r| r.id == b).unwrap());
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(
            view.integrity.unwrap().orphans.len(),
            1,
            "b is offered back"
        );
        assert!(!root.join("images").join(&refs[0].file).exists(), "{a}");
        assert_eq!(files(&e), 3);
        assert_eq!(fs::read(&outside).unwrap(), b"mine");
    }

    #[test]
    fn the_backup_forgets_an_emptied_picture() {
        let (e, a, b) = two_refs();
        trash_references(e.handle(), vec![b.clone()]).unwrap();
        wait_saved(&e);
        empty_trash(e.handle(), vec![b.clone()]).unwrap();
        for f in ["library.json", "library.bak.json"] {
            let json = fs::read_to_string(root_of(&e).join(f)).unwrap();
            assert!(json.contains(&a) && !json.contains(&b), "{f}");
        }
    }

    #[test]
    fn a_failed_save_empties_nothing() {
        let (e, a, _) = two_refs();
        trash_references(e.handle(), vec![a.clone()]).unwrap();
        wait_saved(&e);
        let blocker = root_of(&e).join("library.json.tmp");
        fs::create_dir(&blocker).unwrap();
        assert!(empty_trash(e.handle(), vec![a.clone()]).is_err());
        assert_eq!(files(&e), 6);
        fs::remove_dir(&blocker).unwrap();
        assert_eq!(
            ids(&undo(e.handle()).unwrap()),
            [a.as_str()],
            "history is kept"
        );
    }

    #[test]
    fn emptying_never_leaves_the_library() {
        let (e, a, b) = two_refs();
        let outside = Path::new(&e.lib).with_file_name("mine.jpg");
        fs::write(&outside, b"mine").unwrap();
        trash_references(e.handle(), vec![a.clone(), b.clone()]).unwrap();
        {
            let st = e.app.state::<AppState>();
            let mut open = lock(&st.open);
            for t in &mut open.as_mut().unwrap().lib.data.trash {
                if t.reference.id == a {
                    t.reference.file = "../../mine.jpg".into();
                } else {
                    t.reference.hash = "../../mine".into();
                }
            }
        }
        empty_trash(e.handle(), vec![a, b]).unwrap();
        assert_eq!(fs::read(&outside).unwrap(), b"mine");
        assert_eq!(files(&e), 4, "only the first one's thumbnails went");
    }

    #[test]
    fn importing_a_trashed_picture_brings_it_back() {
        let (e, id) = with_small();
        add_tags(e.handle(), id.clone(), vec![chiaroscuro()]).unwrap();
        trash_references(e.handle(), vec![id.clone()]).unwrap();
        let paths = ["small.jpg", "p3_red.png"].map(|n| fixture(n).to_string_lossy().into_owned());
        let r = import_paths(e.handle(), paths.to_vec(), None, None);
        let r = tauri::async_runtime::block_on(r).unwrap();
        assert_eq!(r.report.restored, std::slice::from_ref(&id));
        assert_eq!((r.report.added.len(), r.report.duplicates.len()), (1, 0));
        assert_eq!(r.change.references.len(), 2);
        assert_eq!(r.change.references[0].reference.tags.len(), 1);
        assert!(r.change.trash.unwrap().is_empty());
        let u = undo(e.handle()).unwrap();
        assert_eq!(
            (u.removed.len(), u.trash.unwrap().len()),
            (2, 1),
            "one step"
        );
    }

    #[test]
    fn tags_go_to_several_pictures_in_one_step() {
        // s5, e5, p11
        let (e, a, b) = two_refs();
        add_tags(e.handle(), a.clone(), vec![chiaroscuro()]).unwrap();
        let mut on_part = chiaroscuro();
        on_part.region = Some(Region {
            x: 0.0,
            y: 0.0,
            w: 0.5,
            h: 0.5,
        });
        let both = vec![chiaroscuro(), chiaroscuro(), on_part];
        let c = add_tags_to(
            e.handle(),
            vec![a.clone(), b.clone(), a.clone()],
            both.clone(),
        );
        c.unwrap();
        let count = || live(&e).iter().map(|r| r.tags.len()).collect::<Vec<_>>();
        assert_eq!(count(), [2, 2]);
        let again = add_tags_to(e.handle(), vec![a.clone(), b.clone()], both).unwrap();
        assert!(again.references.is_empty());
        undo(e.handle()).unwrap();
        assert_eq!(count(), [1, 0], "one step, and the repeat was none");
        let err = add_tags_to(e.handle(), vec![a, "x".into()], vec![chiaroscuro()]);
        assert_eq!(err.unwrap_err(), "unknown reference: x");
        assert_eq!(count(), [1, 0]);
    }

    #[test]
    fn a_repeat_is_its_own_reference_on_the_same_file() {
        // s1
        let (e, a) = with_small();
        let c = add_repeats(e.handle(), vec![repeat(&a, "sh0080"), repeat(&a, " ")]).unwrap();
        assert_eq!(ids(&c), [format!("{a}-2"), format!("{a}-3")]);
        let r = &c.references[0].reference;
        assert_eq!(
            (r.title.as_str(), r.folder.as_deref()),
            ("sh0080", Some("sq010"))
        );
        assert_eq!(r.hash, a);
        assert_eq!(c.references[1].reference.title, "small");
        trash_references(e.handle(), vec![format!("{a}-2")]).unwrap();
        let c = add_repeats(e.handle(), vec![repeat(&format!("{a}-3"), "x")]).unwrap();
        assert_eq!(ids(&c), [format!("{a}-4")], "a trashed id is not free");
        assert_eq!(files(&e), 3);
    }

    #[test]
    fn a_region_becomes_its_own_linked_picture() {
        // t11. rotated.jpg is stored on its side: the crop is of the upright picture.
        let e = created();
        let a = e.import("rotated.jpg").unwrap().added[0].clone();
        let credit =
            serde_json::json!({"credit": "Studio", "creator": "Ada", "title": "Flash sheet"});
        set_field(
            e.handle(),
            vec![a.clone()],
            serde_json::from_value(credit).unwrap(),
        )
        .unwrap();
        let whole = &live(&e)[0];
        let region = || Region {
            x: 0.0,
            y: 0.5,
            w: 1.0,
            h: 0.5,
        };
        let c = crop_reference(e.handle(), a.clone(), region(), " No. 7 ".into()).unwrap();
        let id = c.created.clone().unwrap();
        let r = &c.references[0].reference;
        assert_eq!((r.id.as_str(), r.title.as_str()), (id.as_str(), "No. 7"));
        assert_eq!(r.credit.as_deref(), Some("Studio"));
        assert_eq!(r.creator.as_deref(), Some("Ada"));
        assert_eq!(
            (r.width, r.height),
            (whole.width, whole.height - whole.height / 2)
        );
        let root = root_of(&e);
        let full = import::decode_srgb(&root.join("images").join(&whole.file)).unwrap();
        let crop = import::decode_srgb(&root.join("images").join(&r.file)).unwrap();
        assert_eq!(
            crop.rgba.get_pixel(1, 1),
            full.rgba.get_pixel(1, whole.height / 2 + 1)
        );
        let l = &c.links.as_ref().unwrap()[0];
        assert_eq!(
            (l.from_ref.as_str(), l.to_ref.as_str()),
            (id.as_str(), a.as_str())
        );
        assert_eq!(l.why, "Detail of Flash sheet");
        assert!(!root.join("imports.pending.json").exists());
        // The same region again shares the file.
        let c = crop_reference(e.handle(), a.clone(), region(), "Again".into()).unwrap();
        assert_eq!(c.created.unwrap(), format!("{id}-2"));
        assert_eq!(files(&e), 6);
        undo(e.handle()).unwrap();
        let u = undo(e.handle()).unwrap();
        assert_eq!(
            (u.removed, u.links.unwrap().len()),
            (vec![id], 0),
            "one step"
        );
        let bad = Region { w: 2.0, ..region() };
        assert!(crop_reference(e.handle(), a.clone(), bad, "x".into()).is_err());
        assert!(crop_reference(e.handle(), a, region(), " ".into()).is_err());
    }

    #[test]
    fn a_crop_whose_twin_was_undone_meanwhile_is_added() {
        // The earlier crop's file is there, but undo took its reference while this one was saved.
        let (e, a) = with_small();
        let half = || Region {
            x: 0.0,
            y: 0.0,
            w: 0.5,
            h: 0.5,
        };
        crop_reference(e.handle(), a.clone(), half(), "One".into()).unwrap();
        let one = live(&e)[1].clone();
        undo(e.handle()).unwrap();
        let st = e.app.state::<AppState>();
        let data = lock(&st.open).as_ref().unwrap().lib.data.clone();
        let size = (one.width, one.height);
        let again = cropped(
            &data,
            &data.references[0],
            one.hash.clone(),
            size,
            "One".into(),
        );
        let same = Reference {
            added_at: again.added_at.clone(),
            ..one
        };
        assert_eq!(again, same);
    }

    #[test]
    fn merge_command_is_one_step() {
        // p12
        let (e, a, b) = two_refs();
        add_tags(e.handle(), b.clone(), vec![chiaroscuro()]).unwrap();
        create_board(e.handle(), "Harbour".into(), vec![b.clone()]).unwrap();
        let c = merge_references(e.handle(), a.clone(), vec![b.clone()]).unwrap();
        assert_eq!(ids(&c), [a.as_str()]);
        assert_eq!(c.references[0].reference.tags.len(), 1);
        assert_eq!(c.removed, std::slice::from_ref(&b));
        assert_eq!(c.boards.unwrap()[0].reference_ids, [a]);
        assert_eq!(c.trash.unwrap()[0].boards, ["Harbour"]);
        let u = undo(e.handle()).unwrap();
        assert_eq!(ids(&u).len(), 2);
        assert_eq!(boards_now(&e)[0].reference_ids, [b]);
    }

    #[test]
    fn find_duplicates_command_changes_nothing() {
        // p12: the same pixels in another file
        let (e, a) = with_small();
        let copy = Path::new(&e.lib).with_file_name("copy.png");
        import::decode_srgb(&fixture("small.jpg"))
            .unwrap()
            .rgba
            .save(&copy)
            .unwrap();
        let r = import_paths(
            e.handle(),
            vec![copy.to_string_lossy().into_owned()],
            None,
            None,
        );
        let r = tauri::async_runtime::block_on(r).unwrap();
        let groups = find_duplicates(e.handle()).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].ids, [a, r.report.added[0].clone()]);
        assert_eq!(live(&e).len(), 2);
    }

    #[test]
    fn a_crash_after_an_edit_mid_import_loses_no_picture_or_name() {
        // e2, e3, through the commands: the import's own commit never happened.
        let (e, id) = with_small();
        let root = root_of(&e);
        let mut intake = import::Intake {
            pending: Some(Pending::open(&root)),
            ..Default::default()
        };
        let paths = ["p3_red.png", "rotated.jpg"].map(fixture);
        import::import_paths_with(&root, &HashMap::new(), &paths, &mut intake, &mut |_, _| {
            true
        });
        std::thread::sleep(Duration::from_millis(20));
        add_tags(e.handle(), id, vec![chiaroscuro()]).unwrap();
        wait_saved(&e);
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert_eq!(view.integrity.unwrap().orphans.len(), 2);
        let c = recover_orphans(e.handle()).unwrap();
        let mut titles: Vec<&str> = c
            .references
            .iter()
            .map(|v| v.reference.title.as_str())
            .collect();
        titles.sort();
        assert_eq!(titles, ["p3_red", "rotated"]);
        undo(e.handle()).unwrap();
        wait_saved(&e);
        let view = open_library(e.handle(), e.lib.clone()).unwrap();
        assert!(view.integrity.is_none(), "undone: not offered again");
    }

    #[test]
    fn ipc_argument_names() {
        // What api.ts sends; each argument is missing first, so the error names it.
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                add_tags_to,
                trash_references,
                restore_references,
                empty_trash,
                add_repeats,
                crop_reference,
                merge_references,
                move_region
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let w = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        for (cmd, args) in [
            ("add_tags_to", vec!["refIds", "tags"]),
            ("trash_references", vec!["ids"]),
            ("restore_references", vec!["ids"]),
            ("empty_trash", vec!["ids"]),
            ("add_repeats", vec!["items"]),
            ("crop_reference", vec!["refId", "region", "title"]),
            ("merge_references", vec!["keepId", "dropIds"]),
            ("move_region", vec!["refId", "region", "tagIds"]),
        ] {
            let region = serde_json::json!({"x": 0, "y": 0, "w": 1, "h": 1});
            for missing in &args {
                let body: serde_json::Map<String, serde_json::Value> = (args.iter())
                    .filter(|a| a != &missing)
                    .map(|a| {
                        let v = match *a {
                            "region" => region.clone(),
                            "refId" | "title" | "keepId" => "x".into(),
                            _ => serde_json::json!([]),
                        };
                        (a.to_string(), v)
                    })
                    .collect();
                let r = tauri::test::get_ipc_response(
                    &w,
                    tauri::webview::InvokeRequest {
                        cmd: cmd.into(),
                        callback: tauri::ipc::CallbackFn(0),
                        error: tauri::ipc::CallbackFn(1),
                        url: w.url().unwrap(),
                        body: serde_json::Value::from(body).into(),
                        headers: Default::default(),
                        invoke_key: tauri::test::INVOKE_KEY.to_string(),
                    },
                );
                let err = r.unwrap_err().to_string();
                assert!(err.contains(missing), "{cmd} without {missing}: {err}");
            }
        }
    }
}
