//! The Trash: the edits that take references out of the library with their links and board
//! places, put them back, and merge copies into one. Each is one `Batch`, so one undo step.

use super::*;
use crate::model::Place;
use std::collections::{BTreeMap, HashMap};

fn set(ids: &[String]) -> HashSet<&str> {
    ids.iter().map(String::as_str).collect()
}

/// A list as it was before pictures left it: `live` of them are there (`None`), and those in
/// `gone`, as `(place, number)`, stand at their places (`Some(number)`).
fn whole(live: usize, mut gone: Vec<(usize, usize)>) -> Vec<Option<usize>> {
    gone.sort_unstable();
    let mut left = live;
    let mut all = Vec::with_capacity(live + gone.len());
    for (at, number) in gone {
        let fill = at.saturating_sub(all.len()).min(left);
        all.extend(std::iter::repeat_n(None, fill));
        left -= fill;
        all.push(Some(number));
    }
    all.extend(std::iter::repeat_n(None, left));
    all
}

/// The places of the `live` pictures of a list in `whole`.
fn places(live: usize, gone: Vec<(usize, usize)>) -> impl Iterator<Item = usize> {
    let all = whole(live, gone).into_iter().enumerate();
    all.filter_map(|(at, x)| x.is_none().then_some(at))
}

/// Where the pictures in the Trash stood in the library, for `whole`.
fn gone_from_library(trash: &[Trashed]) -> Vec<(usize, usize)> {
    let all = trash.iter().enumerate();
    all.map(|(number, t)| (t.index, number)).collect()
}

/// The same for a board.
// ponytail: taking a picture off a board, or sorting it, doesn't move the places of trashed
// ones, so they can come back a few places off. Tie them to a neighbour if that ever matters.
fn gone_from_board(trash: &[Trashed], board: &Board) -> Vec<(usize, usize)> {
    let mut gone = vec![];
    for (number, t) in trash.iter().enumerate() {
        let on = t.boards.iter().filter(|p| p.board_id == board.id);
        gone.extend(on.map(|p| (p.index, number)));
    }
    gone
}

/// When `gone` left the Trash for good: the places of the others without them.
pub fn close_gaps(kept: &mut [Trashed], gone: &[Trashed]) {
    for t in kept {
        let before = gone.iter().filter(|g| g.index < t.index).count();
        t.index = t.index.saturating_sub(before);
        for p in &mut t.boards {
            let on = gone.iter().flat_map(|g| &g.boards);
            let before = on.filter(|g| g.board_id == p.board_id && g.index < p.index);
            p.index = p.index.saturating_sub(before.count());
        }
    }
}

/// The board with these members: only references in `known`, each once (a hand-edited board
/// can hold others, and `ReplaceBoard` refuses those).
fn with_members(b: &Board, ids: &[String], known: &HashSet<&str>) -> Board {
    let mut seen = HashSet::new();
    let ids = ids.iter();
    let ids = ids.filter(|id| known.contains(id.as_str()) && seen.insert(id.as_str()));
    Board {
        reference_ids: ids.cloned().collect(),
        ..b.clone()
    }
}

/// Moves `ids` to the Trash, off every board and with their links.
pub fn to_trash(data: &LibraryData, ids: &[String], at: &str) -> Result<Edit, EditError> {
    let want = set(ids);
    let refs = data.references.iter().enumerate();
    let (gone, kept): (Vec<_>, Vec<_>) = refs.partition(|(_, r)| want.contains(r.id.as_str()));
    let found: HashSet<&str> = gone.iter().map(|(_, r)| r.id.as_str()).collect();
    if let Some(id) = ids.iter().find(|id| !found.contains(id.as_str())) {
        return Err(EditError::UnknownReference(id.clone()));
    }
    let touches = |l: &Link| want.contains(l.from_ref.as_str()) || want.contains(l.to_ref.as_str());
    let mut links: Vec<&Link> = data.links.iter().filter(|l| touches(l)).collect();
    let index: Vec<usize> = places(data.references.len(), gone_from_library(&data.trash)).collect();
    let mut on_board: Vec<HashMap<&str, usize>> = data
        .boards
        .iter()
        .map(|b| {
            let at = places(b.reference_ids.len(), gone_from_board(&data.trash, b));
            b.reference_ids.iter().map(String::as_str).zip(at).collect()
        })
        .collect();
    let mut items = vec![];
    // From the last to the first: the Trash shows its newest first.
    for (i, r) in gone.iter().rev() {
        let boards = data.boards.iter().zip(&mut on_board);
        let boards = boards.filter_map(|(b, on)| {
            Some(Place {
                board_id: b.id.clone(),
                index: on.remove(r.id.as_str())?, // once, should two pictures share an id
            })
        });
        let boards = boards.collect();
        let (mine, rest): (Vec<_>, Vec<_>) = links
            .into_iter()
            .partition(|l| l.from_ref == r.id || l.to_ref == r.id);
        links = rest;
        items.push(Trashed {
            reference: (*r).clone(),
            index: index[*i],
            links: mine.into_iter().cloned().collect(),
            boards,
            removed_at: at.into(),
        });
    }

    let mut parts = vec![];
    for (index, l) in data
        .links
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, l)| touches(l))
    {
        parts.push(Edit::RemoveLink {
            index,
            link: l.clone(),
        });
    }
    let known: HashSet<&str> = kept.iter().map(|(_, r)| r.id.as_str()).collect();
    for b in &data.boards {
        if b.reference_ids.iter().any(|id| want.contains(id.as_str())) {
            parts.push(Edit::ReplaceBoard {
                before: b.clone(),
                after: with_members(b, &b.reference_ids, &known),
            });
        }
    }
    let removed = gone.into_iter().map(|(i, r)| (i, r.clone())).collect();
    parts.push(Edit::RemoveReferences { removed });
    let len = data.trash.len();
    let items = items.into_iter().enumerate();
    parts.push(Edit::InsertTrash {
        items: items.map(|(i, t)| (len + i, t)).collect(),
        sealed: Sealed(()),
    });
    Ok(Edit::Batch(parts))
}

/// Tags whose technique, branch or operation went while the picture was in the Trash become
/// partial, or are dropped when not even the operation is left. A region is left as it is, as
/// on a picture that never went.
fn with_valid_tags(tax: &Taxonomy, r: &Reference) -> Reference {
    let mut r = r.clone();
    r.tags.retain_mut(|t| {
        let region = t.region.take();
        if validate_tag(tax, t).is_err() {
            t.technique_id = None;
            t.branch_id = None;
        }
        let ok = validate_tag(tax, t).is_ok();
        t.region = region;
        ok
    });
    r
}

fn same_pair(a: &Link, b: &Link) -> bool {
    (&a.from_ref, &a.to_ref) == (&b.from_ref, &b.to_ref)
        || (&a.from_ref, &a.to_ref) == (&b.to_ref, &b.from_ref)
}

/// Puts `ids` back from the Trash, each at its place, whatever else is still in there. A board or
/// a linked picture that no longer exists is skipped; a link to one still in the Trash waits there.
/// Tags are checked against `tax`; `None`, when it is not the library's own, keeps them all.
/// A picture whose id is in use (only a hand-edited library.json has that) gets a new one.
pub fn restore(
    data: &LibraryData,
    tax: Option<&Taxonomy>,
    ids: &[String],
) -> Result<Edit, EditError> {
    let want = set(ids);
    let trash = data.trash.iter().enumerate();
    let picked: Vec<(usize, &Trashed)> = trash
        .filter(|(_, t)| want.contains(t.reference.id.as_str()))
        .collect();
    let trashed: HashSet<&str> = data.trash.iter().map(|t| t.reference.id.as_str()).collect();
    let mut live: HashSet<String> = data.references.iter().map(|r| r.id.clone()).collect();
    let mut found = HashSet::new();
    let mut new_ids = vec![];
    for (_, t) in &picked {
        let id = &t.reference.id;
        found.insert(id.as_str());
        let mut new = id.clone();
        let mut n = 2;
        while live.contains(&new) || (new != *id && trashed.contains(new.as_str())) {
            new = format!("{id}-{n}");
            n += 1;
        }
        live.insert(new.clone());
        new_ids.push(new);
    }
    if let Some(id) = ids.iter().find(|id| !found.contains(id.as_str())) {
        return Err(EditError::UnknownReference(id.clone()));
    }

    // The picked ones of `gone`, as `(new place, position in picked)` from first to last, when
    // the others stay in the Trash.
    let back = |live: usize, gone: Vec<(usize, usize)>| {
        let mut out = vec![];
        let mut at = 0;
        for number in whole(live, gone) {
            if let Some(number) = number {
                let Ok(n) = picked.binary_search_by_key(&number, |(i, _)| *i) else {
                    continue;
                };
                out.push((at, n));
            }
            at += 1;
        }
        out
    };
    let mut refs = vec![];
    for (at, n) in back(data.references.len(), gone_from_library(&data.trash)) {
        let old = &picked[n].1.reference;
        let mut r = match tax {
            Some(tax) => with_valid_tags(tax, old),
            None => old.clone(),
        };
        r.id.clone_from(&new_ids[n]);
        refs.push((at, r));
    }
    let mut members = vec![];
    for b in &data.boards {
        let mut ids = b.reference_ids.clone();
        for (at, n) in back(ids.len(), gone_from_board(&data.trash, b)) {
            if !ids.contains(&new_ids[n]) {
                ids.insert(at.min(ids.len()), new_ids[n].clone());
            }
        }
        members.push(ids);
    }
    let mut links: Vec<Link> = data.links.clone();
    let mut waiting: BTreeMap<usize, Vec<Link>> = BTreeMap::new();
    for ((_, t), id) in picked.iter().zip(&new_ids).rev() {
        let old = &t.reference.id;
        for l in &t.links {
            let mut l = l.clone();
            let (mine, other) = if l.from_ref == *old {
                (&mut l.from_ref, &l.to_ref)
            } else {
                (&mut l.to_ref, &l.from_ref)
            };
            mine.clone_from(id);
            if live.contains(other) {
                if !links.iter().any(|x| x.id == l.id || same_pair(x, &l)) {
                    links.push(l);
                }
            } else if let Some(i) = data.trash.iter().position(|x| x.reference.id == *other) {
                waiting.entry(i).or_default().push(l);
            }
        }
    }

    let mut out: Vec<(usize, Trashed)> = picked.iter().map(|(i, t)| (*i, (*t).clone())).collect();
    let mut back = vec![];
    for (i, more) in waiting {
        let before = picked.iter().filter(|(p, _)| *p < i).count();
        let mut t = data.trash[i].clone();
        out.push((i, t.clone()));
        t.links.extend(more);
        back.push((i - before, t));
    }
    out.sort_by_key(|(i, _)| *i);
    let mut parts = vec![Edit::RemoveTrash { removed: out }];
    if !back.is_empty() {
        parts.push(Edit::InsertTrash {
            items: back,
            sealed: Sealed(()),
        });
    }
    parts.push(Edit::InsertReferences {
        refs,
        sealed: Sealed(()),
    });
    let live = live.iter().map(String::as_str).collect();
    for (b, ids) in data.boards.iter().zip(&members) {
        if *ids != b.reference_ids {
            parts.push(Edit::ReplaceBoard {
                before: b.clone(),
                after: with_members(b, ids, &live),
            });
        }
    }
    for (index, link) in links.into_iter().enumerate().skip(data.links.len()) {
        parts.push(Edit::InsertRefLink {
            index,
            link,
            sealed: Sealed(()),
        });
    }
    Ok(Edit::Batch(parts))
}

/// `b` added to `a`, unless it is blank or already there between two separators.
fn joined(a: &str, b: &str, sep: &str) -> String {
    let whole = |s: &str| format!("{sep}{}{sep}", s.trim());
    if b.trim().is_empty() || whole(a).contains(&whole(b)) {
        a.into()
    } else if a.trim().is_empty() {
        b.into()
    } else {
        format!("{a}{sep}{b}")
    }
}

/// `keep_id` gains the tags, notes, links and board places of `drop_ids`, which go to the
/// Trash. Creator, year, credit and source fill `keep_id`'s only where it has none.
pub fn merge_references(
    data: &LibraryData,
    tax: &Taxonomy,
    keep_id: &str,
    drop_ids: &[String],
    at: &str,
) -> Result<Edit, EditError> {
    let keep = &data.references[ref_index(data, keep_id)?];
    let mut drops: Vec<String> = vec![];
    for id in drop_ids {
        if id != keep_id && !drops.contains(id) {
            drops.push(id.clone());
        }
    }
    if drops.is_empty() {
        return Ok(Edit::Batch(vec![]));
    }
    // Built on a scratch copy, so each step sees the state it will meet.
    let (mut now, mut scratch) = (data.clone(), tax.clone());
    let mut parts = vec![];
    let mut push = |now: &mut LibraryData, e: Edit| {
        run(now, &mut scratch, e.clone(), true)?;
        parts.push(e);
        Ok::<(), EditError>(())
    };
    // First, so the Trash records the boards and links as they were.
    push(&mut now, to_trash(data, &drops, at)?)?;

    let dropped: Vec<&Reference> = drops
        .iter()
        .map(|id| ref_index(data, id).map(|i| &data.references[i]))
        .collect::<Result<_, _>>()?;
    let len = keep.tags.len();
    let mut tags = keep.tags.clone();
    for t in dropped.iter().flat_map(|r| &r.tags) {
        match tags.iter_mut().find(|have| same_tag(have, t)) {
            Some(have) => have.suggested &= t.suggested, // confirmed on either is confirmed
            None => tags.push(Tag {
                id: new_id("t"),
                ..t.clone()
            }),
        }
    }
    let new: Vec<(usize, Tag)> = tags.iter().cloned().enumerate().skip(len).collect();
    for (before, after) in keep.tags.iter().zip(&tags) {
        // A tag whose technique is gone can't be replaced: it stays as it is.
        if before != after && validate_tag(tax, after).is_ok() {
            let e = Edit::ReplaceTag {
                ref_id: keep.id.clone(),
                before: before.clone(),
                after: after.clone(),
            };
            push(&mut now, e)?;
        }
    }
    if !new.is_empty() {
        let e = Edit::InsertTags {
            ref_id: keep.id.clone(),
            tags: new,
            sealed: Sealed(()),
        };
        push(&mut now, e)?;
    }

    let first = |get: fn(&Reference) -> &Option<String>| {
        let mut all = std::iter::once(keep).chain(dropped.iter().copied());
        all.find_map(|r| get(r).clone().filter(|s| !s.trim().is_empty()))
    };
    let mut note = keep.note.clone().unwrap_or_default();
    for r in &dropped {
        note = joined(&note, r.note.as_deref().unwrap_or_default(), "\n\n");
    }
    for (field, before, after) in [
        (
            Field::Note,
            &keep.note,
            Some(note).filter(|n| !n.is_empty()),
        ),
        (Field::SourceUrl, &keep.source_url, first(|r| &r.source_url)),
        (Field::Creator, &keep.creator, first(|r| &r.creator)),
        (Field::Year, &keep.year, first(|r| &r.year)),
        (Field::Credit, &keep.credit, first(|r| &r.credit)),
    ] {
        if after.is_some() && *before != after {
            let e = Edit::SetField {
                ref_id: keep.id.clone(),
                field,
                before: before.clone(),
                after,
            };
            push(&mut now, e)?;
        }
    }

    for l in &data.links {
        let end = |id: &String| {
            if drops.contains(id) {
                keep.id.clone()
            } else {
                id.clone()
            }
        };
        let link = Link {
            id: new_id("link"),
            from_ref: end(&l.from_ref),
            to_ref: end(&l.to_ref),
            why: l.why.clone(),
        };
        let moved = (&link.from_ref, &link.to_ref) != (&l.from_ref, &l.to_ref);
        if !moved || link.from_ref == link.to_ref {
            continue; // not a dropped picture's, or it joined two copies of one picture
        }
        let e = match now.links.iter().find(|x| same_pair(x, &link)) {
            Some(have) => {
                let why = joined(&have.why, &link.why, "; ");
                if why == have.why {
                    continue; // nothing to add, and `ReplaceLink` refuses a blank why
                }
                Edit::ReplaceLink {
                    before: have.clone(),
                    after: Link {
                        why,
                        ..have.clone()
                    },
                }
            }
            None => Edit::InsertRefLink {
                index: now.links.len(),
                link,
                sealed: Sealed(()),
            },
        };
        push(&mut now, e)?;
    }

    for (i, b) in data.boards.iter().enumerate() {
        let Some(at) = b.reference_ids.iter().position(|id| drops.contains(id)) else {
            continue;
        };
        if b.reference_ids.contains(&keep.id) {
            continue;
        }
        let before = now.boards[i].clone();
        let mut after = before.clone();
        let ahead = &b.reference_ids[..at];
        let at = ahead
            .iter()
            .filter(|id| before.reference_ids.contains(id))
            .count();
        after.reference_ids.insert(at, keep.id.clone());
        push(&mut now, Edit::ReplaceBoard { before, after })?;
    }
    Ok(Edit::Batch(parts))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::History;
    use std::path::Path;

    const AT: &str = "2026-12-23T10:00:00Z";

    fn seed() -> Taxonomy {
        Taxonomy::load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/taxonomy.json"))
            .unwrap()
    }

    fn reference(id: &str) -> Reference {
        serde_json::from_value(
            serde_json::json!({"id": id, "title": id, "file": format!("{id}.jpg"),
            "hash": id, "width": 1, "height": 1, "addedAt": AT, "tags": []}),
        )
        .unwrap()
    }

    fn tag(op: &str, tech: &str, suggested: bool) -> Tag {
        Tag {
            id: new_id("t"),
            operation_id: op.into(),
            technique_id: Some(tech.into()),
            branch_id: Some(format!("{op}.feature")),
            region: None,
            suggested,
        }
    }

    fn link(id: &str, from: &str, to: &str, why: &str) -> Link {
        Link {
            id: id.into(),
            from_ref: from.into(),
            to_ref: to.into(),
            why: why.into(),
        }
    }

    fn board(id: &str, ids: &[&str]) -> Board {
        Board {
            id: id.into(),
            name: id.into(),
            reference_ids: ids.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    /// With the library's own taxonomy.
    fn restore(d: &LibraryData, t: &Taxonomy, ids: &[String]) -> Result<Edit, EditError> {
        super::restore(d, Some(t), ids)
    }

    /// a to e; a-b, b-d and d-e linked; two boards in different orders.
    fn data() -> LibraryData {
        LibraryData {
            version: 2,
            references: ["a", "b", "c", "d", "e"].map(reference).to_vec(),
            links: vec![
                link("l1", "a", "b", "one"),
                link("l2", "b", "d", "two"),
                link("l3", "d", "e", "three"),
            ],
            boards: vec![
                board("b1", &["d", "a", "b", "e"]),
                board("b2", &["b", "c", "d"]),
            ],
            trash: vec![],
        }
    }

    fn go(d: &mut LibraryData, t: &mut Taxonomy, h: &mut History, e: Edit) -> Touched {
        let a = apply(d, t, e).unwrap();
        h.record(a.inverse);
        a.touched
    }

    fn order(d: &LibraryData) -> Vec<&str> {
        d.references.iter().map(|r| r.id.as_str()).collect()
    }

    fn members(d: &LibraryData, i: usize) -> Vec<&str> {
        d.boards[i]
            .reference_ids
            .iter()
            .map(String::as_str)
            .collect()
    }

    #[test]
    fn trash_takes_links_and_places_and_undo_redo_are_exact() {
        let (mut d, mut t, mut h) = (data(), seed(), History::new());
        let start = d.clone();
        let e = to_trash(&d, &ids(&["b", "d"]), AT).unwrap();
        let touched = go(&mut d, &mut t, &mut h, e);
        assert!(touched.trash && touched.links && touched.boards);
        assert_eq!(order(&d), ["a", "c", "e"]);
        assert!(d.links.is_empty());
        assert_eq!(
            (members(&d, 0), members(&d, 1)),
            (vec!["a", "e"], vec!["c"])
        );
        assert_eq!(d.trash.len(), 2);
        let trashed = d.clone();
        for _ in 0..2 {
            h.undo(&mut d, &mut t).unwrap().unwrap();
            assert_eq!(d, start);
            h.redo(&mut d, &mut t).unwrap().unwrap();
            assert_eq!(d, trashed);
        }
    }

    #[test]
    fn restore_puts_places_links_and_boards_back() {
        let (mut d, mut t, mut h) = (data(), seed(), History::new());
        let start = d.clone();
        // Two trips to the Trash, then everything back at once.
        for gone in [vec!["b"], vec!["a", "d"]] {
            let e = to_trash(&d, &ids(&gone), AT).unwrap();
            go(&mut d, &mut t, &mut h, e);
        }
        let trashed = d.clone();
        let e = restore(&d, &t, &ids(&["a", "b", "d"])).unwrap();
        go(&mut d, &mut t, &mut h, e);
        assert_eq!(
            (&d.references, &d.boards),
            (&start.references, &start.boards)
        );
        assert!(d.trash.is_empty());
        d.links.sort_by(|a, b| a.id.cmp(&b.id));
        assert_eq!(d.links, start.links);
        let mut d = trashed.clone();
        let e = restore(&d, &t, &ids(&["a", "b", "d"])).unwrap();
        let a = apply(&mut d, &mut t, e).unwrap();
        apply_inverse(&mut d, &mut t, a.inverse).unwrap();
        assert_eq!(d, trashed);
    }

    #[test]
    fn pictures_leave_and_come_back_in_any_order() {
        const ORDERS: [[&str; 3]; 6] = [
            ["a", "b", "d"],
            ["a", "d", "b"],
            ["b", "a", "d"],
            ["b", "d", "a"],
            ["d", "a", "b"],
            ["d", "b", "a"],
        ];
        for out in ORDERS {
            for back in ORDERS {
                let (mut d, mut t) = (data(), seed());
                let start = d.clone();
                for id in out {
                    let e = to_trash(&d, &ids(&[id]), AT).unwrap();
                    apply(&mut d, &mut t, e).unwrap();
                }
                d.references.push(reference("new")); // imported meanwhile
                for id in back {
                    let e = restore(&d, &t, &ids(&[id])).unwrap();
                    apply(&mut d, &mut t, e).unwrap();
                }
                assert_eq!(
                    order(&d),
                    ["a", "b", "c", "d", "e", "new"],
                    "{out:?} {back:?}"
                );
                assert_eq!(d.boards, start.boards, "{out:?} {back:?}");
            }
        }
    }

    #[test]
    fn places_stay_right_when_others_are_deleted_for_good() {
        for gone in ["a", "b", "d"] {
            let (mut d, mut t) = (data(), seed());
            let e = to_trash(&d, &ids(&["a", "b", "d"]), AT).unwrap();
            apply(&mut d, &mut t, e).unwrap();
            let all = std::mem::take(&mut d.trash).into_iter();
            let (gone_ones, mut kept): (Vec<_>, Vec<_>) = all.partition(|t| t.reference.id == gone);
            close_gaps(&mut kept, &gone_ones);
            d.trash = kept;
            for back in ["a", "b", "d"].iter().filter(|id| **id != gone) {
                let e = restore(&d, &t, &ids(&[back])).unwrap();
                apply(&mut d, &mut t, e).unwrap();
            }
            let without = |all: &[&'static str]| -> Vec<&str> {
                all.iter().copied().filter(|id| *id != gone).collect()
            };
            assert_eq!(order(&d), without(&["a", "b", "c", "d", "e"]));
            assert_eq!(members(&d, 0), without(&["d", "a", "b", "e"]));
            assert_eq!(members(&d, 1), without(&["b", "c", "d"]));
        }
    }

    #[test]
    fn a_link_waits_for_the_picture_still_in_the_trash() {
        let (mut d, mut t) = (data(), seed());
        for gone in ["b", "a"] {
            let e = to_trash(&d, &ids(&[gone]), AT).unwrap();
            apply(&mut d, &mut t, e).unwrap();
        }
        // b holds l1; it comes back first, so l1 waits with a.
        for back in ["b", "a"] {
            let e = restore(&d, &t, &ids(&[back])).unwrap();
            apply(&mut d, &mut t, e).unwrap();
        }
        let mut links: Vec<&str> = d.links.iter().map(|l| l.id.as_str()).collect();
        links.sort();
        assert_eq!(links, ["l1", "l2", "l3"]);
    }

    #[test]
    fn restore_skips_what_is_gone_and_keeps_only_valid_tags() {
        let (mut d, mut t) = (data(), seed());
        d.references[1].tags = vec![
            tag("differentiate", "chiaroscuro", false),
            tag("differentiate", "rim-light", false),
            Tag {
                operation_id: "gone".into(),
                ..tag("differentiate", "pop-out", false)
            },
        ];
        let e = to_trash(&d, &ids(&["b"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        d.boards.remove(1);
        d.boards[0].reference_ids.truncate(1);
        d.references.retain(|r| r.id == "c"); // both linked pictures are gone for good
        t.techniques.retain(|x| x.id != "rim-light");
        t.branch_techniques
            .retain(|l| l.technique_id != "rim-light");
        d.boards[0].reference_ids.clear();
        let e = restore(&d, &t, &ids(&["b"])).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        assert_eq!(order(&d), ["c", "b"]);
        assert_eq!(members(&d, 0), ["b"]);
        assert!(d.links.iter().all(|l| l.id == "l3"), "neither of b's");
        let tags = &d.references[1].tags;
        assert_eq!(tags.len(), 2, "{tags:?}");
        assert_eq!(tags[0].technique_id.as_deref(), Some("chiaroscuro"));
        assert_eq!((&tags[1].technique_id, &tags[1].branch_id), (&None, &None));
    }

    #[test]
    fn a_tag_with_a_bad_region_comes_back() {
        let (mut d, mut t) = (data(), seed());
        let mut bad = tag("differentiate", "chiaroscuro", false);
        bad.region = Some(Region {
            x: 0.5,
            y: 0.0,
            w: 0.9,
            h: 0.5,
        });
        d.references[1].tags = vec![bad];
        let start = d.references.clone();
        let e = to_trash(&d, &ids(&["b"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        let e = restore(&d, &t, &ids(&["b"])).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        assert_eq!(d.references, start);
    }

    #[test]
    fn two_references_with_one_id_come_back_as_two() {
        // Only a hand-edited library.json has this.
        let (mut d, mut t) = (data(), seed());
        d.references.push(reference("b"));
        d.references[5].title = "twin".into();
        let e = to_trash(&d, &ids(&["b"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        let trashed = d.clone();
        assert_eq!(trashed.trash.len(), 2);
        let e = restore(&d, &t, &ids(&["b"])).unwrap();
        let a = apply(&mut d, &mut t, e).unwrap();
        assert!(d.trash.is_empty());
        let mut got = order(&d);
        got.sort();
        assert_eq!(got, ["a", "b", "b-2", "c", "d", "e"]);
        assert!(d.references.iter().any(|r| r.title == "twin"));
        assert_eq!(d.links.len(), 3);
        for l in &d.links {
            assert!(ref_index(&d, &l.from_ref).is_ok() && ref_index(&d, &l.to_ref).is_ok());
        }
        assert_eq!(members(&d, 0), ["d", "a", "b", "e"]);
        apply_inverse(&mut d, &mut t, a.inverse).unwrap();
        assert_eq!(d, trashed);
        // The same when one of them is still in the library.
        d.references.push(reference("b"));
        let e = restore(&d, &t, &ids(&["b"])).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        assert!(d.trash.is_empty());
        assert_eq!(
            set(&d
                .references
                .iter()
                .map(|r| r.id.clone())
                .collect::<Vec<_>>())
            .len(),
            7
        );
    }

    #[test]
    fn merge_drops_only_text_that_is_there_already() {
        let (mut d, mut t) = (data(), seed());
        let notes = ["rendered in oil", "red", "red", "rendered in oil\n\nred"];
        for (r, note) in d.references.iter_mut().zip(notes) {
            r.note = Some(note.into());
        }
        d.links = vec![
            link("l1", "a", "e", "same lighting"),
            link("l2", "b", "e", "light"),
            link("l3", "c", "e", "same lighting"),
        ];
        let e = merge_references(&d, &t, "a", &ids(&["b", "c", "d"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        assert_eq!(
            d.references[0].note.as_deref(),
            Some("rendered in oil\n\nred")
        );
        assert_eq!(d.links.len(), 1);
        assert_eq!(d.links[0].why, "same lighting; light");
    }

    #[test]
    fn merge_takes_links_without_a_why() {
        for (mine, theirs, want) in [("", " ", ""), ("", "near", "near"), ("near", "", "near")] {
            let (mut d, mut t) = (data(), seed());
            d.links = vec![link("l1", "a", "e", mine), link("l2", "b", "e", theirs)];
            let e = merge_references(&d, &t, "a", &ids(&["b"]), AT).unwrap();
            apply(&mut d, &mut t, e).unwrap();
            assert_eq!(d.links, [link("l1", "a", "e", want)]);
        }
    }

    #[test]
    fn a_hand_edited_board_never_blocks_the_trash() {
        let (mut d, mut t) = (data(), seed());
        d.boards[1].name = "b1".into(); // a duplicate name
        d.boards[1].reference_ids.push("nowhere".into());
        let e = to_trash(&d, &ids(&["c"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        assert_eq!(members(&d, 1), ["b", "d"]);
        let e = restore(&d, &t, &ids(&["c"])).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        assert_eq!(members(&d, 1), ["b", "c", "d"]);
    }

    #[test]
    fn unknown_ids_are_refused() {
        let d = data();
        let gone = EditError::UnknownReference("x".into());
        assert_eq!(to_trash(&d, &ids(&["a", "x"]), AT), Err(gone.clone()));
        assert_eq!(restore(&d, &seed(), &ids(&["x"])), Err(gone));
    }

    #[test]
    fn a_new_reference_cannot_take_a_trashed_id() {
        let (mut d, mut t) = (data(), seed());
        let e = to_trash(&d, &ids(&["a"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        let refs = vec![reference("a")];
        let err = apply(&mut d, &mut t, Edit::AddReferences { refs }).unwrap_err();
        assert_eq!(err, EditError::DuplicateId("a".into()));
    }

    #[test]
    fn merge_is_a_union_and_one_step() {
        let (mut d, mut t, mut h) = (data(), seed(), History::new());
        d.references[0].note = Some("kept".into());
        d.references[0].tags = vec![tag("differentiate", "chiaroscuro", true)];
        d.references[1].note = Some("more".into());
        d.references[1].credit = Some("Studio".into());
        d.references[1].tags = vec![
            tag("differentiate", "chiaroscuro", false),
            tag("differentiate", "rim-light", true),
        ];
        d.references[3].note = Some("kept".into());
        d.links.push(link("l4", "a", "e", "near"));
        let start = d.clone();
        // a keeps; b and d go. a is on b1 already, not on b2.
        let e = merge_references(&d, &t, "a", &ids(&["b", "d", "b", "a"]), AT).unwrap();
        let touched = go(&mut d, &mut t, &mut h, e);
        assert_eq!(touched.removed_ref_ids, ["b", "d"]);
        assert_eq!(order(&d), ["a", "c", "e"]);
        let a = &d.references[0];
        assert_eq!(a.note.as_deref(), Some("kept\n\nmore"));
        assert_eq!(a.credit.as_deref(), Some("Studio"));
        assert_eq!(a.tags.len(), 2);
        assert!(!a.tags[0].suggested, "confirmed on the copy");
        assert_eq!(a.tags[1].technique_id.as_deref(), Some("rim-light"));
        assert_eq!(members(&d, 0), ["a", "e"]);
        assert_eq!(members(&d, 1), ["a", "c"], "b's place");
        // l1 and l2 joined copies of one picture; l3 meets the link a had.
        assert_eq!(d.links.len(), 1);
        assert_eq!(
            (d.links[0].id.as_str(), d.links[0].why.as_str()),
            ("l4", "near; three")
        );
        assert_eq!(d.trash.len(), 2);
        assert_eq!(d.trash.iter().map(|t| t.boards.len()).sum::<usize>(), 4);
        h.undo(&mut d, &mut t).unwrap();
        assert_eq!(d, start);
        assert!(!h.can_undo());
    }

    #[test]
    fn merge_moves_a_link_to_the_picture_that_stays() {
        let (mut d, mut t) = (data(), seed());
        let e = merge_references(&d, &t, "c", &ids(&["b"]), AT).unwrap();
        apply(&mut d, &mut t, e).unwrap();
        let ends: Vec<_> = d
            .links
            .iter()
            .map(|l| (l.from_ref.as_str(), l.to_ref.as_str()))
            .collect();
        assert_eq!(ends, [("d", "e"), ("a", "c"), ("c", "d")]);
        assert_eq!(members(&d, 0), ["d", "a", "c", "e"]);
        assert_eq!(members(&d, 1), ["c", "d"], "it was there already");
    }
}
