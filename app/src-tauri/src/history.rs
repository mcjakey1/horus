//! Undo and redo over the inverses `edit::apply` returns. In memory only; cleared on open and
//! create (Decision 2).

use crate::edit::{self, Edit, EditError, Field, Touched};
use crate::model::{LibraryData, Reference, Tag};
use crate::taxonomy::{Operation, Taxonomy};
use std::collections::BTreeSet;

pub const HISTORY_CAP: usize = 200;

/// Each stack holds the edit to apply next.
#[derive(Debug, Default)]
pub struct History {
    undo: Vec<Edit>,
    redo: Vec<Edit>,
}

impl History {
    pub fn new() -> History {
        History::default()
    }

    /// A new edit's inverse. Clears redo; drops the oldest past `HISTORY_CAP`.
    // The commands never record a no-op (an empty `AddTags`, an unchanged field); Task 5 ruling 6.
    pub fn record(&mut self, inverse: Edit) {
        self.redo.clear();
        self.undo.push(inverse);
        if self.undo.len() > HISTORY_CAP {
            self.undo.remove(0);
        }
    }

    pub fn undo(
        &mut self,
        data: &mut LibraryData,
        tax: &mut Taxonomy,
    ) -> Result<Option<Touched>, EditError> {
        step(&mut self.undo, &mut self.redo, data, tax)
    }

    pub fn redo(
        &mut self,
        data: &mut LibraryData,
        tax: &mut Taxonomy,
    ) -> Result<Option<Touched>, EditError> {
        step(&mut self.redo, &mut self.undo, data, tax)
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    /// The inverse of the newest step, for `name`.
    pub fn last(&self) -> Option<&Edit> {
        self.undo.last()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// Every whole reference a step holds. An undo checks that what it takes out is exactly
    /// what it put in, so a correction outside the history (`commands::correct`) comes here too.
    pub fn each_reference(&mut self, f: &mut dyn FnMut(&mut Reference)) {
        for edit in self.undo.iter_mut().chain(&mut self.redo) {
            references_in(edit, f);
        }
    }

    pub fn clear(&mut self) {
        self.undo.clear();
        self.redo.clear();
    }
}

fn references_in(edit: &mut Edit, f: &mut dyn FnMut(&mut Reference)) {
    match edit {
        Edit::AddReferences { refs } => refs.iter_mut().for_each(f),
        Edit::RemoveReferences { removed: refs } | Edit::InsertReferences { refs, .. } => {
            refs.iter_mut().for_each(|(_, r)| f(r));
        }
        Edit::RemoveTrash { removed: items } | Edit::InsertTrash { items, .. } => {
            items.iter_mut().for_each(|(_, t)| f(&mut t.reference));
        }
        Edit::Batch(edits) => edits.iter_mut().for_each(|e| references_in(e, f)),
        _ => {}
    }
}

/// What a step did, in a few words for the artist: "tag “Chiaroscuro” added to “Harbour”". It is
/// read from the step's inverse, in the state the step left: an `Insert…` there was a removal,
/// and a `Replace…` or `Update…` has the new state as its `before`. A step of many parts is
/// named after the one that says most, so a merge is called what it does to the copies.
pub fn name(inverse: &Edit, data: &LibraryData, tax: &Taxonomy) -> String {
    let mut parts = vec![];
    flatten(inverse, &mut parts);
    let best = parts.iter().map(|e| rank(e)).min();
    parts.retain(|e| Some(rank(e)) == best);
    let title = |id: &str| {
        let r = data.references.iter().find(|r| r.id == id);
        r.map_or("a picture".into(), |r| quoted(&r.title))
    };
    let pictures = |ids: BTreeSet<&str>| match ids.len() {
        1 => title(ids.first().expect("one")),
        n => format!("{n} pictures"),
    };
    let titled = |refs: Vec<&Reference>| match refs[..] {
        [r] => quoted(&r.title),
        _ => format!("{} pictures", refs.len()),
    };
    let technique = |id: &str| {
        let t = tax.techniques.iter().find(|t| t.id == id);
        t.map_or(id.to_string(), |t| t.name.clone())
    };
    let operation = |id: &str| {
        let o = tax.operations.iter().find(|o| o.id == id);
        o.map_or(id.to_string(), |o| called(o).to_string())
    };
    let domain = |id: &str| {
        let d = tax.domains.iter().find(|d| d.id == id);
        d.map_or(id.to_string(), |d| d.name.clone())
    };
    let domain_of = |branch: &str| {
        let b = tax.branches.iter().find(|b| b.id == branch);
        b.map_or(branch.into(), |b| domain(&b.domain_id))
    };
    let tag = |t: &Tag| match &t.technique_id {
        Some(id) => technique(id),
        None => operation(&t.operation_id),
    };
    let tags = |names: BTreeSet<String>| match names.len() {
        1 => format!("tag {}", quoted(names.first().expect("one"))),
        n => format!("{n} tags"),
    };
    let changed = |kind: &str, new: &str, old: &str| match new == old {
        true => format!("{kind} {} changed", quoted(new)),
        false => format!("{kind} {} renamed to {}", quoted(old), quoted(new)),
    };
    let link = |l: &crate::model::Link, done: &str| {
        let (a, b) = (title(&l.from_ref), title(&l.to_ref));
        format!("link from {a} to {b} {done}")
    };
    let Some(&first) = parts.first() else {
        return "a change".into();
    };
    match first {
        Edit::InsertReferences { refs, .. } => {
            let refs = refs.iter().map(|(_, r)| r).collect();
            format!("{} moved to the Trash", titled(refs))
        }
        Edit::RemoveReferences { .. } => {
            let mut all = vec![];
            for e in &parts {
                if let Edit::RemoveReferences { removed } = e {
                    all.extend(removed.iter().map(|(_, r)| r));
                }
            }
            let mut trashed = BTreeSet::new();
            back_in_trash(inverse, &mut trashed);
            let done = match all.iter().all(|r| trashed.contains(r.id.as_str())) {
                true => "brought back from the Trash",
                false => "added",
            };
            format!("{} {done}", titled(all))
        }
        Edit::RemoveOperation { op, .. } => {
            format!("operation {} added", quoted(called(op)))
        }
        Edit::InsertOperation { op, .. } => {
            format!("operation {} deleted", quoted(called(op)))
        }
        Edit::UpdateOperation { before, after } => {
            changed("operation", called(before), called(after))
        }
        Edit::RemoveDomain { domain, .. } => format!("domain {} added", quoted(&domain.name)),
        Edit::InsertDomain { domain, .. } => format!("domain {} deleted", quoted(&domain.name)),
        Edit::UpdateDomain { before, after } => changed("domain", &before.name, &after.name),
        Edit::RemoveTechnique { technique: t, .. } => {
            format!("technique {} added", quoted(&t.name))
        }
        Edit::InsertTechnique { technique: t, .. } => {
            format!("technique {} deleted", quoted(&t.name))
        }
        Edit::UpdateTechnique { before, after } => changed("technique", &before.name, &after.name),
        Edit::RemoveBranch { branch: b, .. } | Edit::InsertBranch { branch: b, .. } => {
            let done = match first {
                Edit::RemoveBranch { .. } => "added to",
                _ => "taken off",
            };
            let (d, o) = (domain(&b.domain_id), operation(&b.operation_id));
            format!("domain {} {done} {}", quoted(&d), quoted(&o))
        }
        Edit::UnlinkTechnique { link: l, .. } | Edit::InsertLink { link: l, .. } => {
            let done = match first {
                Edit::UnlinkTechnique { .. } => "added to",
                _ => "taken off",
            };
            let (t, d) = (technique(&l.technique_id), domain_of(&l.branch_id));
            format!("technique {} {done} {}", quoted(&t), quoted(&d))
        }
        Edit::RemoveBoard { board, .. } => format!("board {} created", quoted(&board.name)),
        Edit::InsertBoard { board, .. } => format!("board {} deleted", quoted(&board.name)),
        Edit::RemoveLink { link: l, .. } => link(l, "added"),
        Edit::InsertRefLink { link: l, .. } => link(l, "deleted"),
        Edit::ReplaceLink { before, .. } => link(before, "changed"),
        Edit::RemoveTags { .. } | Edit::InsertTags { .. } => {
            let (mut on, mut names) = (BTreeSet::new(), BTreeSet::new());
            for e in &parts {
                let (id, list) = match e {
                    Edit::RemoveTags { ref_id, removed } => (ref_id, removed),
                    Edit::InsertTags { ref_id, tags, .. } => (ref_id, tags),
                    _ => continue,
                };
                on.insert(id.as_str());
                names.extend(list.iter().map(|(_, t)| tag(t)));
            }
            let done = match first {
                Edit::RemoveTags { .. } => "added to",
                _ => "taken off",
            };
            format!("{} {done} {}", tags(names), pictures(on))
        }
        Edit::ReplaceTag { .. } => {
            let mut all = vec![];
            for e in &parts {
                if let Edit::ReplaceTag {
                    ref_id,
                    before,
                    after,
                } = e
                {
                    all.push((ref_id.as_str(), before, after));
                }
            }
            let on = pictures(all.iter().map(|t| t.0).collect());
            let same = |but: fn(&mut Tag, &Tag)| {
                all.iter().all(|(_, now, old)| {
                    let mut t = (*old).clone();
                    but(&mut t, now);
                    t == **now
                })
            };
            let names: BTreeSet<String> = all.iter().map(|t| tag(t.1)).collect();
            if same(|t, now| t.region.clone_from(&now.region)) {
                format!("region changed on {on}")
            } else if same(|t, now| t.suggested = now.suggested) {
                format!("{} confirmed on {on}", tags(names))
            } else if let [(_, now, _)] = all[..] {
                format!("tag on {on} changed to {}", quoted(&tag(now)))
            } else {
                format!("{} tags changed on {on}", all.len())
            }
        }
        Edit::SetField { field, .. } => {
            let (mut on, mut one) = (BTreeSet::new(), true);
            for e in &parts {
                if let Edit::SetField {
                    ref_id, field: f, ..
                } = e
                {
                    on.insert(ref_id.as_str());
                    one &= f == field;
                }
            }
            let what = match (one, field) {
                (false, _) => "details",
                (_, Field::Note) => "note",
                (_, Field::SourceUrl) => "source",
                (_, Field::Title) => "title",
                (_, Field::Creator) => "creator",
                (_, Field::Year) => "year",
                (_, Field::Credit) => "credit",
            };
            format!("{what} of {} changed", pictures(on))
        }
        Edit::ReplaceBoard { before, after } => {
            let (now, old) = (&before.reference_ids, &after.reference_ids);
            let not_in = |a: &[String], b: &[String]| -> Vec<String> {
                a.iter().filter(|id| !b.contains(id)).cloned().collect()
            };
            let (new, gone) = (not_in(now, old), not_in(old, now));
            let board = quoted(&before.name);
            let ids = |v: &[String]| -> String {
                match v {
                    [id] => title(id),
                    _ => format!("{} pictures", v.len()),
                }
            };
            if before.name != after.name {
                changed("board", &before.name, &after.name)
            } else if gone.is_empty() && !new.is_empty() {
                format!("{} put on board {board}", ids(&new))
            } else if new.is_empty() && !gone.is_empty() {
                format!("{} taken off board {board}", ids(&gone))
            } else {
                format!("board {board} put in another order")
            }
        }
        _ => "a change".into(),
    }
}

/// An operation as the window calls it (`opLabel` in ops.ts).
fn called(op: &Operation) -> &str {
    match op.plain_label.as_str() {
        "" => &op.name,
        plain => plain,
    }
}

/// In quotes, at a length the line in the footer has room for.
fn quoted(s: &str) -> String {
    let mut cut: String = s.chars().take(40).collect();
    if cut.len() < s.len() {
        cut.push('…');
    }
    format!("“{cut}”")
}

/// The parts of a step, without the fields that a form sent back unchanged.
fn flatten<'a>(e: &'a Edit, into: &mut Vec<&'a Edit>) {
    match e {
        Edit::Batch(parts) => parts.iter().for_each(|e| flatten(e, into)),
        Edit::SetField { before, after, .. } if before == after => {}
        e => into.push(e),
    }
}

fn back_in_trash<'a>(e: &'a Edit, into: &mut BTreeSet<&'a str>) {
    match e {
        Edit::Batch(parts) => parts.iter().for_each(|e| back_in_trash(e, into)),
        Edit::InsertTrash { items, .. } => {
            into.extend(items.iter().map(|(_, t)| t.reference.id.as_str()));
        }
        _ => {}
    }
}

/// Which part of a step names it: the lowest.
fn rank(e: &Edit) -> u8 {
    match e {
        Edit::InsertReferences { .. } | Edit::RemoveReferences { .. } => 0,
        Edit::InsertOperation { .. }
        | Edit::RemoveOperation { .. }
        | Edit::UpdateOperation { .. } => 1,
        Edit::InsertDomain { .. } | Edit::RemoveDomain { .. } | Edit::UpdateDomain { .. } => 2,
        Edit::InsertTechnique { .. }
        | Edit::RemoveTechnique { .. }
        | Edit::UpdateTechnique { .. } => 3,
        Edit::InsertBranch { .. } | Edit::RemoveBranch { .. } => 4,
        Edit::InsertLink { .. } | Edit::UnlinkTechnique { .. } => 5,
        Edit::InsertBoard { .. } | Edit::RemoveBoard { .. } => 6,
        Edit::InsertRefLink { .. } | Edit::RemoveLink { .. } | Edit::ReplaceLink { .. } => 7,
        Edit::InsertTags { .. } | Edit::RemoveTags { .. } | Edit::ReplaceTag { .. } => 8,
        Edit::SetField { .. } => 9,
        Edit::ReplaceBoard { .. } => 10,
        _ => 11,
    }
}

/// Applies the top of `from` and pushes its inverse onto `to`. Both directions restore a state
/// that existed, so both go through `apply_inverse`. On `Err` the entry stays on `from`.
fn step(
    from: &mut Vec<Edit>,
    to: &mut Vec<Edit>,
    data: &mut LibraryData,
    tax: &mut Taxonomy,
) -> Result<Option<Touched>, EditError> {
    let Some(edit) = from.last().cloned() else {
        return Ok(None);
    };
    let applied = edit::apply_inverse(data, tax, edit)?;
    from.pop();
    to.push(applied.inverse);
    Ok(Some(applied.touched))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::apply;
    use crate::model::Tag;
    use std::path::PathBuf;

    fn reference(id: &str) -> Reference {
        Reference {
            id: id.into(),
            title: id.into(),
            creator: None,
            year: None,
            source_url: None,
            credit: None,
            note: None,
            file: format!("images/{id}.jpg"),
            hash: id.into(),
            width: 10,
            height: 10,
            added_at: "2026-11-25T00:00:00Z".into(),
            folder: None,
            animated: false,
            tags: vec![],
        }
    }

    /// One untagged reference `r1` and the seed taxonomy.
    fn fixture() -> (LibraryData, Taxonomy) {
        let tax = Taxonomy::load(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/taxonomy.json"),
        )
        .expect("seed loads");
        let data = LibraryData {
            version: 1,
            references: vec![reference("r1")],
            links: vec![],
            boards: vec![],
            trash: vec![],
        };
        (data, tax)
    }

    /// Applies a one-tag `AddTags` on `r1` and records its inverse.
    fn add_tag(h: &mut History, data: &mut LibraryData, tax: &mut Taxonomy, id: &str) {
        let tag = Tag {
            id: id.into(),
            operation_id: tax.operations[0].id.clone(),
            technique_id: None,
            branch_id: None,
            region: None,
            suggested: false,
        };
        let add = Edit::AddTags {
            ref_id: "r1".into(),
            tags: vec![tag],
        };
        h.record(apply(data, tax, add).unwrap().inverse);
    }

    fn tag_ids(data: &LibraryData) -> Vec<&str> {
        data.references[0]
            .tags
            .iter()
            .map(|t| t.id.as_str())
            .collect()
    }

    #[test]
    fn undo_redo_roundtrip() {
        let (mut data, mut tax) = fixture();
        let mut h = History::new();
        let start = data.clone();
        add_tag(&mut h, &mut data, &mut tax, "a");
        add_tag(&mut h, &mut data, &mut tax, "b");
        let after = data.clone();

        for _ in 0..2 {
            let touched = h.undo(&mut data, &mut tax).unwrap().unwrap();
            assert_eq!(touched.ref_ids, ["r1"]);
        }
        assert_eq!(data, start);
        assert!(!h.can_undo() && h.can_redo());

        for _ in 0..2 {
            assert!(h.redo(&mut data, &mut tax).unwrap().is_some());
        }
        assert_eq!(data, after);
        assert!(h.can_undo() && !h.can_redo());
    }

    #[test]
    fn new_edit_clears_redo() {
        let (mut data, mut tax) = fixture();
        let mut h = History::new();
        add_tag(&mut h, &mut data, &mut tax, "a");
        h.undo(&mut data, &mut tax).unwrap();
        assert!(h.can_redo());
        add_tag(&mut h, &mut data, &mut tax, "b");
        assert!(!h.can_redo());
    }

    #[test]
    fn cap_drops_oldest() {
        let (mut data, mut tax) = fixture();
        let mut h = History::new();
        for i in 0..=HISTORY_CAP {
            add_tag(&mut h, &mut data, &mut tax, &format!("t{i}"));
        }
        for _ in 0..HISTORY_CAP {
            assert!(h.undo(&mut data, &mut tax).unwrap().is_some());
        }
        assert_eq!(h.undo(&mut data, &mut tax), Ok(None));
        // The first add's undo was the one dropped.
        assert_eq!(tag_ids(&data), ["t0"]);
    }

    #[test]
    fn empty_is_none() {
        let (mut data, mut tax) = fixture();
        let snapshot = data.clone();
        let mut h = History::new();
        assert_eq!(h.undo(&mut data, &mut tax), Ok(None));
        assert_eq!(h.redo(&mut data, &mut tax), Ok(None));
        assert_eq!(data, snapshot);
    }

    /// Pins History to `apply_inverse`: undo restores a tag whose technique has since left the
    /// taxonomy, which a checked `apply` would refuse.
    #[test]
    fn undo_restores_tag_with_removed_technique() {
        let (mut data, mut tax) = fixture();
        let link = tax.branch_techniques[0].clone();
        let branch = tax
            .branches
            .iter()
            .find(|b| b.id == link.branch_id)
            .unwrap();
        let before = Tag {
            id: "a".into(),
            operation_id: branch.operation_id.clone(),
            technique_id: Some(link.technique_id.clone()),
            branch_id: Some(link.branch_id.clone()),
            region: None,
            suggested: true,
        };
        data.references[0].tags.push(before.clone());
        let after = Tag {
            technique_id: None,
            branch_id: None,
            suggested: false,
            ..before.clone()
        };
        let mut h = History::new();
        let replace = Edit::ReplaceTag {
            ref_id: "r1".into(),
            before: before.clone(),
            after,
        };
        h.record(apply(&mut data, &mut tax, replace).unwrap().inverse);
        tax.techniques.retain(|t| t.id != link.technique_id);
        tax.branch_techniques
            .retain(|l| l.technique_id != link.technique_id);
        assert!(matches!(h.undo(&mut data, &mut tax), Ok(Some(_))));
        assert_eq!(data.references[0].tags, [before]);
    }

    #[test]
    fn failed_undo_keeps_entry() {
        let (mut data, mut tax) = fixture();
        let mut h = History::new();
        add_tag(&mut h, &mut data, &mut tax, "a");
        data.references.retain(|r| r.id != "r1");
        let snapshot = data.clone();
        assert_eq!(
            h.undo(&mut data, &mut tax),
            Err(EditError::UnknownReference("r1".into()))
        );
        assert!(h.can_undo() && !h.can_redo());
        assert_eq!(data, snapshot);
    }
}
