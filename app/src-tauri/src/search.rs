//! Idea search (SPEC §5a option A): words in, techniques and the artist's own references out.

use crate::model::{Board, LibraryData, Reference};
use crate::taxonomy::Taxonomy;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

/// Over IPC: `{"kind":"technique","id","operationId","count"}` or
/// `{"kind":"reference","id","field"}`.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Hit {
    Technique {
        id: String,
        operation_id: String,
        count: usize,
    },
    Reference {
        id: String,
        field: Field,
    },
}

/// Where a reference holds the words, the most telling first: a picture by Dürer comes before
/// one whose note mentions him.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    Title,
    Creator,
    Folder,
    Year,
    Credit,
    Source,
    Note,
    /// The why of one of its links.
    Link,
}

/// Over IPC (api.ts `SearchResult`).
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// At most `MAX_TECHNIQUES`, then at most `MAX_REFERENCES`.
    pub hits: Vec<Hit>,
    /// How many techniques match in all.
    pub techniques: usize,
    /// Every matching reference, best first.
    pub references: Vec<String>,
    /// The words searched instead, when nothing matched as typed.
    pub corrected: Option<String>,
}

const MAX_TECHNIQUES: usize = 8;
const MAX_REFERENCES: usize = 4;
/// Shorter queries (after `normalise`) return nothing: one letter matches half the library.
pub const MIN_QUERY_CHARS: usize = 2;
/// Longer than any title worth typing. A pasted page is searched by its start, so it can't hold
/// up the window.
const MAX_QUERY_CHARS: usize = 100;
/// "Spacing ignored" needs this many letters, or two short words match by accident.
const MIN_SPACED_CHARS: usize = 4;
/// Close spelling: one slip from this length, two from `TWO_SLIPS_CHARS`; shorter words never.
const ONE_SLIP_CHARS: usize = 5;
const TWO_SLIPS_CHARS: usize = 8;

/// Left out when nothing fits with them: "the Hokusai with the wave".
const SMALL_WORDS: [&str; 36] = [
    "a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "the", "to", "with", //
    "avec", "de", "des", "du", "et", "la", "le", "les", "par", //
    "das", "dem", "den", "der", "die", "mit", "und", "von", //
    "con", "del", "el", "las", "los", "y",
];

/// British to American, so both find the same.
const SPELLINGS: [(&str, &str); 7] = [
    ("colour", "color"),
    ("grey", "gray"),
    ("centred", "centered"),
    ("centre", "center"),
    ("neighbour", "neighbor"),
    ("behaviour", "behavior"),
    ("recognise", "recognize"),
];

/// Lowercase text in American spelling.
pub(crate) fn american(mut s: String) -> String {
    for (british, american) in SPELLINGS {
        if s.contains(british) {
            s = s.replace(british, american);
        }
    }
    s
}

/// Letters that are not a plain letter with an accent.
fn plain_letter(c: char) -> &'static str {
    match c {
        'ß' => "ss",
        'æ' => "ae",
        'œ' => "oe",
        'ø' => "o",
        'ł' => "l",
        'đ' | 'ð' => "d",
        'þ' => "th",
        'ı' => "i",
        _ => "",
    }
}

/// Lowercase without accents, in one spelling, every run of non-alphanumeric characters to one
/// space, trimmed: not every keyboard has an É. Only accents go (U+0300 to U+036F), never the
/// marks that make another letter in Japanese or Hindi.
pub fn normalise(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    // Nearly every field is plain ASCII, and search reads all of them on every keystroke.
    if s.is_ascii() {
        for w in s.split(|c: char| !c.is_ascii_alphanumeric()) {
            if !w.is_empty() && !out.is_empty() {
                out.push(' ');
            }
            out.push_str(w);
        }
        out.make_ascii_lowercase();
    } else {
        let s = s.to_lowercase();
        let accent = |c: &char| ('\u{300}'..='\u{36f}').contains(c);
        for c in s.nfd().filter(|c| !accent(c)).nfc() {
            match plain_letter(c) {
                "" if c.is_alphanumeric() => out.push(c),
                "" if out.ends_with(' ') || out.is_empty() => {}
                "" => out.push(' '),
                plain => out.push_str(plain),
            }
        }
        out.truncate(out.trim_end().len());
    }
    american(out)
}

/// `phrase` appears in `hay` as whole words. Both are already normalised.
fn has_phrase(hay: &str, phrase: &str) -> bool {
    !phrase.is_empty() && format!(" {hay} ").contains(&format!(" {phrase} "))
}

/// How well a text matches the query, best first. A match always starts at a word's start:
/// "fog" is not in "infographic".
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Fit {
    /// The whole text.
    Exact,
    /// Whole words.
    Words,
    /// From the start of a word.
    Start,
    /// Each word of the query is somewhere in the reference (references only).
    Apart,
    /// The same words with other endings: a plural, -ing, -ed.
    Form,
    /// The same letters, spaced otherwise: "black work" and "blackwork".
    Spacing,
}

/// Scripts written without spaces: a match can start anywhere in them.
fn unspaced(c: char) -> bool {
    matches!(c, '\u{0e00}'..='\u{0eff}' | '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}')
}

/// `Words` or `Start`, or `None`. A number also starts where the letters before it end, so
/// "4471" finds "IMG4471".
fn word_start(hay: &str, q: &str) -> Option<Fit> {
    let first = q.chars().next()?;
    let mut best = None;
    for (i, _) in hay.match_indices(q) {
        let before = hay[..i].chars().next_back();
        let after = hay[i + q.len()..].chars().next();
        let at_word = before.is_none_or(|c| c == ' ');
        let at_number = first.is_ascii_digit() && !before.is_some_and(|c| c.is_ascii_digit());
        if at_word && after.is_none_or(|c| c == ' ') {
            return Some(Fit::Words);
        }
        if at_word || at_number || unspaced(first) {
            best = Some(Fit::Start);
        }
    }
    best
}

/// The word without a simple English ending, so "lines", "lined" and "lining" meet at "lin".
/// Only ever compared with another stem.
fn stem(w: &str) -> &str {
    let vowel = |s: &str| s.contains(['a', 'e', 'i', 'o', 'u', 'y']);
    let mut s = w;
    if let Some(x) = w.strip_suffix('s')
        && x.len() >= 3
        && !x.ends_with(['s', 'u', 'i'])
    {
        s = x;
    }
    for end in ["ing", "ed"] {
        if let Some(x) = s.strip_suffix(end)
            && x.len() >= 3
            && vowel(x)
        {
            // "dotted", "running"
            let b = x.as_bytes();
            let double = b[b.len() - 1] == b[b.len() - 2] && b[b.len() - 1].is_ascii_alphabetic();
            return if double { &x[..x.len() - 1] } else { x };
        }
    }
    s.strip_suffix('e').filter(|x| x.len() >= 3).unwrap_or(s)
}

fn stems(s: &str) -> String {
    s.split(' ').map(stem).collect::<Vec<_>>().join(" ")
}

/// `q`, letters only, is in `hay` without its spaces, from the start of a word.
fn spaced(hay: &str, q: &[char]) -> bool {
    let starts = std::iter::once(0).chain(hay.match_indices(' ').map(|(i, _)| i + 1));
    q.len() >= MIN_SPACED_CHARS
        && starts.into_iter().any(|i| {
            hay[i..]
                .chars()
                .filter(|c| *c != ' ')
                .take(q.len())
                .eq(q.iter().copied())
        })
}

/// The query, prepared once.
struct Query {
    text: String,
    stems: String,
    letters: Vec<char>,
}

impl Query {
    fn new(text: &str) -> Query {
        Query {
            text: text.into(),
            stems: stems(text),
            letters: text.chars().filter(|c| *c != ' ').collect(),
        }
    }

    /// `s` is normalised.
    fn fit(&self, s: &str) -> Option<Fit> {
        if s == self.text {
            return Some(Fit::Exact);
        }
        word_start(s, &self.text)
            .or_else(|| {
                // A stem starts its word, so a text without the first one can't match.
                let first = self.stems.split(' ').next()?;
                let form = s.contains(first) && has_phrase(&stems(s), &self.stems);
                form.then_some(Fit::Form)
            })
            .or_else(|| spaced(s, &self.letters).then_some(Fit::Spacing))
    }
}

/// Everything the artist can find a reference by, normalised.
fn fields(r: &Reference, whys: &[&str]) -> Vec<(Field, String)> {
    let site = r.source_url.as_deref().map(|u| {
        let u = u.split_once("://").map_or(u, |(_, rest)| rest);
        u.strip_prefix("www.").unwrap_or(u)
    });
    let more = [
        (Field::Title, Some(r.title.as_str())),
        (Field::Creator, r.creator.as_deref()),
        (Field::Folder, r.folder.as_deref()),
        (Field::Year, r.year.as_deref()),
        (Field::Credit, r.credit.as_deref()),
        (Field::Source, site),
        (Field::Note, r.note.as_deref()),
    ];
    let more = more.into_iter().filter_map(|(f, s)| Some((f, s?)));
    more.chain(whys.iter().map(|w| (Field::Link, *w)))
        .map(|(f, s)| (f, normalise(s)))
        .collect()
}

/// How a reference stands among those found, best first: a real match, not another form of the
/// words or the words here and there; then who and what it is, facts about it, and what the
/// artist wrote.
type Rank = (bool, u8, Fit, Field);

fn rank(fit: Fit, field: Field) -> Rank {
    let kind = match field {
        Field::Title | Field::Creator => 0,
        Field::Folder | Field::Year | Field::Credit | Field::Source => 1,
        Field::Note | Field::Link => 2,
    };
    (fit >= Fit::Apart, kind, fit, field)
}

/// Idea search, run on every keystroke. The query and every field are `normalise`d first. With
/// `board`, only that board's references are searched and counted.
///
/// A technique matches when its name or a synonym fits the query (`Fit`), or the query contains
/// it as whole words ("chiaroscuro lighting"), or every query word longer than 3 characters
/// is a whole word of its description. A query containing an operation's name or plain label
/// as whole words pulls in all of that operation's techniques, and one that is a domain's name
/// that domain's. A reference matches when one of its `fields` fits the query, or each word of
/// the query fits one of them.
///
/// One hit per technique. Its `operation_id` is the matched operation, if the query
/// matched one. Otherwise it is the operation the library tags it under most, and failing
/// that, the first operation it sits under in taxonomy order. Techniques are ranked by fit
/// (the name before a synonym), then description words, then operation only; then by how many
/// references are tagged with them; ties keep taxonomy order. References are ordered by `Rank`;
/// ties keep library order.
///
/// Only when nothing at all matches are the `SMALL_WORDS` left out, and if that finds nothing
/// either, the others replaced by their closest spelling in the library and the taxonomy.
/// `corrected` says so.
pub fn search(tax: &Taxonomy, data: &LibraryData, q: &str, board: Option<&Board>) -> SearchResult {
    let q = normalise(&q.chars().take(MAX_QUERY_CHARS).collect::<String>());
    // One character of a script without spaces is a word of its own.
    if q.chars().count() < MIN_QUERY_CHARS && !q.chars().any(unspaced) {
        return SearchResult::default();
    }
    let members: Option<HashSet<&str>> =
        board.map(|b| b.reference_ids.iter().map(String::as_str).collect());
    let on = |id: &str| members.as_ref().is_none_or(|m| m.contains(id));
    let refs = data.references.iter().filter(|r| on(&r.id));
    let refs: Vec<&Reference> = refs.collect();
    let mut whys: HashMap<&str, Vec<&str>> = HashMap::new();
    for l in &data.links {
        // Words about a picture that is not on the board are not the board's.
        if !(on(&l.from_ref) && on(&l.to_ref)) {
            continue;
        }
        for end in [&l.from_ref, &l.to_ref] {
            whys.entry(end).or_default().push(&l.why);
        }
    }
    let texts: Vec<Vec<(Field, String)>> = refs
        .iter()
        .map(|r| fields(r, whys.get(r.id.as_str()).map_or(&[], Vec::as_slice)))
        .collect();
    let ask = |q: &str| {
        let found = matches(tax, &refs, &texts, q);
        (found.techniques > 0 || !found.references.is_empty()).then_some(found)
    };
    if let Some(found) = ask(&q) {
        return found;
    }
    let again = |better: String| {
        let mut found = ask(&better)?;
        found.corrected = Some(better);
        Some(found)
    };
    let big = q.split(' ').filter(|w| !SMALL_WORDS.contains(w));
    let big = big.collect::<Vec<_>>().join(" ");
    let words = if big.is_empty() { &q } else { &big };
    let without = (*words != q).then(|| words.clone());
    let found = without.and_then(again);
    found
        .or_else(|| closest(tax, &texts, words).and_then(again))
        .unwrap_or_default()
}

fn matches(
    tax: &Taxonomy,
    refs: &[&Reference],
    texts: &[Vec<(Field, String)>],
    q: &str,
) -> SearchResult {
    let query = Query::new(q);
    let field = |s: &str| {
        let s = normalise(s);
        let fit = query.fit(&s);
        // The query says more than the name: "chiaroscuro lighting".
        let inside = has_phrase(q, &s).then_some(Fit::Words);
        fit.into_iter().chain(inside).min()
    };
    let words: Vec<&str> = q.split(' ').filter(|w| w.chars().count() > 3).collect();
    let op_hits: Vec<&str> = tax
        .operations
        .iter()
        .filter(|o| has_phrase(q, &normalise(&o.name)) || has_phrase(q, &normalise(&o.plain_label)))
        .map(|o| o.id.as_str())
        .collect();
    let domain = tax.domains.iter().find(|d| normalise(&d.name) == q);

    let mut techs: Vec<((u8, std::cmp::Reverse<usize>), Hit)> = Vec::new();
    for t in &tax.techniques {
        // operations this technique sits under, in taxonomy branch order
        let mut ops: Vec<&str> = Vec::new();
        let mut in_domain = None;
        for b in &tax.branches {
            let linked = tax
                .branch_techniques
                .iter()
                .any(|l| l.branch_id == b.id && l.technique_id == t.id);
            if linked && !ops.contains(&b.operation_id.as_str()) {
                ops.push(&b.operation_id);
            }
            if linked && in_domain.is_none() && domain.is_some_and(|d| d.id == b.domain_id) {
                in_domain = Some(b.operation_id.as_str());
            }
        }
        // ponytail: a technique under no branch can't be tagged, so it isn't offered
        if ops.is_empty() {
            continue;
        }
        let op_match = ops
            .iter()
            .find(|o| op_hits.contains(o))
            .copied()
            .or(in_domain);
        let name = field(&t.name).map(|f| f as u8 * 2);
        let synonym = t.synonyms.iter().filter_map(|s| field(s)).min();
        let synonym = synonym.map(|f| f as u8 * 2 + 1);
        let tier = if let Some(tier) = name.into_iter().chain(synonym).min() {
            tier
        } else if !words.is_empty() && {
            let d = normalise(&t.description);
            words.iter().all(|w| has_phrase(&d, w))
        } {
            100
        } else if op_match.is_some() {
            101
        } else {
            continue;
        };

        let tagged = |g: &crate::model::Tag| g.technique_id.as_deref() == Some(t.id.as_str());
        let count = refs.iter().filter(|r| r.tags.iter().any(tagged)).count();
        let operation_id = op_match.unwrap_or_else(|| {
            let uses = |op: &str| {
                refs.iter()
                    .flat_map(|r| &r.tags)
                    .filter(|g| tagged(g) && g.operation_id == op)
                    .count()
            };
            // first operation with the strictly highest tag count; ops[0] if none are tagged
            ops.iter().fold(
                ops[0],
                |best, &op| if uses(op) > uses(best) { op } else { best },
            )
        });
        techs.push((
            (tier, std::cmp::Reverse(count)),
            Hit::Technique {
                id: t.id.clone(),
                operation_id: operation_id.to_string(),
                count,
            },
        ));
    }
    techs.sort_by_key(|t| t.0); // stable: ties keep taxonomy order

    let each: Vec<Query> = q.split(' ').map(Query::new).collect();
    let mut found: Vec<(Rank, &str)> = vec![];
    for (r, texts) in refs.iter().zip(texts) {
        let fits = texts.iter();
        let fits = fits.filter_map(|(field, s)| Some(rank(query.fit(s)?, *field)));
        // Each word somewhere: as good as the least telling place that one of them needs.
        let apart = || {
            let place = |w: &Query| {
                let has = |s: &str| w.fit(s).is_some_and(|f| f <= Fit::Form);
                let here = texts.iter().filter(|(_, s)| has(s));
                here.map(|(field, _)| *field).min()
            };
            let all: Option<Vec<Field>> = each.iter().map(place).collect();
            Some(rank(Fit::Apart, all?.into_iter().max()?))
        };
        let best = match fits.min() {
            Some(b) if b.2 < Fit::Apart => Some(b),
            b => apart().filter(|_| each.len() > 1).or(b),
        };
        found.extend(best.map(|b| (b, r.id.as_str())));
    }
    found.sort_by_key(|f| f.0); // stable: ties keep library order

    let techniques = techs.len();
    let first = found.iter().take(MAX_REFERENCES);
    let first = first.map(|(rank, id)| Hit::Reference {
        id: id.to_string(),
        field: rank.3,
    });
    SearchResult {
        techniques,
        hits: techs
            .into_iter()
            .take(MAX_TECHNIQUES)
            .map(|(_, h)| h)
            .chain(first)
            .collect(),
        references: found.into_iter().map(|(_, id)| id.to_string()).collect(),
        corrected: None,
    }
}

/// The query with each word that is found nowhere replaced by the closest one that is. `None`
/// when a word has no close one. A word with a digit in it is a number or a shot name: its
/// neighbours are other shots, never a correction.
fn closest(tax: &Taxonomy, texts: &[Vec<(Field, String)>], q: &str) -> Option<String> {
    let names = tax.techniques.iter();
    let names = names.flat_map(|t| std::iter::once(&t.name).chain(&t.synonyms));
    let ops = tax
        .operations
        .iter()
        .flat_map(|o| [&o.name, &o.plain_label]);
    let tax_words: Vec<String> = names.chain(ops).map(|s| normalise(s)).collect();
    let all = tax_words
        .iter()
        .chain(texts.iter().flatten().map(|(_, s)| s));
    // Sorted, so the first of two equally close words is always the same one.
    let vocabulary: BTreeSet<&str> = all.flat_map(|s| s.split(' ')).collect();
    let digit = |w: &str| w.contains(|c: char| c.is_ascii_digit());
    let words = q.split(' ').map(|w| {
        let query = Query::new(w);
        if vocabulary.iter().any(|v| query.fit(v).is_some()) {
            return Some(w);
        }
        let len = w.chars().count();
        let slips = match len {
            TWO_SLIPS_CHARS.. => 2,
            ONE_SLIP_CHARS.. => 1,
            _ => return None,
        };
        if digit(w) {
            return None;
        }
        let near = vocabulary.iter().filter(|v| {
            v.chars().next() == w.chars().next()
                && v.chars().count().abs_diff(len) <= slips
                && !digit(v)
        });
        let near = near
            .map(|v| (distance(w, v), *v))
            .filter(|(d, _)| *d <= slips);
        near.min().map(|(_, v)| v)
    });
    let better = words.collect::<Option<Vec<_>>>()?.join(" ");
    (better != q).then_some(better)
}

/// Insertions, deletions, swaps of neighbours and wrong letters between two words.
fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut d = vec![vec![0; b.len() + 1]; a.len() + 1];
    for i in 0..=a.len() {
        for j in 0..=b.len() {
            d[i][j] = if i == 0 || j == 0 {
                i + j
            } else {
                let wrong = usize::from(a[i - 1] != b[j - 1]);
                let mut n = (d[i - 1][j] + 1)
                    .min(d[i][j - 1] + 1)
                    .min(d[i - 1][j - 1] + wrong);
                if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                    n = n.min(d[i - 2][j - 2] + 1);
                }
                n
            };
        }
    }
    d[a.len()][b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Link, Tag};
    use std::path::Path;

    /// The hits alone, over the whole library.
    fn search(tax: &Taxonomy, data: &LibraryData, q: &str) -> Vec<Hit> {
        super::search(tax, data, q, None).hits
    }

    fn seed() -> Taxonomy {
        Taxonomy::load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/taxonomy.json"))
            .expect("seed taxonomy loads")
    }

    fn reference(id: &str, title: &str, tags: Vec<Tag>) -> Reference {
        Reference {
            id: id.into(),
            title: title.into(),
            creator: None,
            year: None,
            source_url: None,
            credit: None,
            note: None,
            file: format!("{id}.jpg"),
            hash: id.into(),
            width: 100,
            height: 100,
            added_at: "2026-11-25T00:00:00Z".into(),
            folder: None,
            animated: false,
            tags,
        }
    }

    fn tag(op: &str, tech: &str, branch: &str) -> Tag {
        Tag {
            id: format!("{op}-{tech}"),
            operation_id: op.into(),
            technique_id: Some(tech.into()),
            branch_id: Some(branch.into()),
            region: None,
            suggested: false,
        }
    }

    fn library() -> LibraryData {
        LibraryData {
            version: 1,
            references: vec![
                reference(
                    "r1",
                    "Harbour at dusk",
                    vec![tag("differentiate", "chiaroscuro", "differentiate.feature")],
                ),
                reference(
                    "r2",
                    "Market crowd",
                    vec![tag("group", "proximity-clustering", "group.grouping")],
                ),
                reference("r3", "Untitled study", vec![]),
            ],
            links: vec![Link {
                id: "l1".into(),
                from_ref: "r2".into(),
                to_ref: "r3".into(),
                why: "both use a zigzag staircase".into(),
            }],
            boards: vec![],
            trash: vec![],
        }
    }

    fn technique_ids(hits: &[Hit]) -> Vec<&str> {
        hits.iter()
            .filter_map(|h| match h {
                Hit::Technique { id, .. } => Some(id.as_str()),
                Hit::Reference { .. } => None,
            })
            .collect()
    }

    #[test]
    fn moody_finds_chiaroscuro() {
        let hits = search(&seed(), &library(), "Moody");
        assert!(technique_ids(&hits).contains(&"chiaroscuro"), "{hits:?}");
        assert!(hits.contains(&Hit::Technique {
            id: "chiaroscuro".into(),
            operation_id: "differentiate".into(),
            count: 1,
        }));
    }

    #[test]
    fn plain_label_expands_operation() {
        let tax = seed();
        let hits = search(&tax, &library(), "stand out");
        let techs: Vec<_> = hits
            .iter()
            .filter_map(|h| match h {
                Hit::Technique { operation_id, .. } => Some(operation_id.as_str()),
                Hit::Reference { .. } => None,
            })
            .collect();
        assert_eq!(techs.len(), 8, "{hits:?}");
        assert!(techs.iter().all(|op| *op == "differentiate"), "{hits:?}");
        // Pop-out has the synonym "standout"; then the one tagged Differentiate technique
        assert_eq!(technique_ids(&hits)[..2], ["pop-out", "chiaroscuro"]);
        for id in technique_ids(&hits) {
            assert!(!tax.branches_for("differentiate", id).is_empty(), "{id}");
        }
    }

    #[test]
    fn link_note_finds_reference() {
        let hits = search(&seed(), &library(), "zigzag");
        assert_eq!(
            hits,
            vec![
                Hit::Reference {
                    id: "r2".into(),
                    field: Field::Link
                },
                Hit::Reference {
                    id: "r3".into(),
                    field: Field::Link
                }
            ]
        );
    }

    #[test]
    fn hit_json_is_tagged_camel_case() {
        let t = Hit::Technique {
            id: "chiaroscuro".into(),
            operation_id: "differentiate".into(),
            count: 2,
        };
        assert_eq!(
            serde_json::to_value(&t).unwrap(),
            serde_json::json!({"kind": "technique", "id": "chiaroscuro", "operationId": "differentiate", "count": 2})
        );
        assert_eq!(
            serde_json::to_value(Hit::Reference {
                id: "r1".into(),
                field: Field::Creator
            })
            .unwrap(),
            serde_json::json!({"kind": "reference", "id": "r1", "field": "creator"})
        );
    }

    #[test]
    fn blank_query_is_empty() {
        assert_eq!(search(&seed(), &library(), "   "), vec![]);
    }

    fn empty() -> LibraryData {
        LibraryData {
            version: 1,
            references: vec![],
            links: vec![],
            boards: vec![],
            trash: vec![],
        }
    }

    fn refs_lib(refs: Vec<Reference>) -> LibraryData {
        LibraryData {
            references: refs,
            ..empty()
        }
    }

    fn ref_ids(hits: &[Hit]) -> Vec<&str> {
        hits.iter()
            .filter_map(|h| match h {
                Hit::Reference { id, .. } => Some(id.as_str()),
                Hit::Technique { .. } => None,
            })
            .collect()
    }

    fn op_of<'a>(hits: &'a [Hit], tech: &str) -> Option<&'a str> {
        hits.iter().find_map(|h| match h {
            Hit::Technique {
                id, operation_id, ..
            } if id == tech => Some(operation_id.as_str()),
            _ => None,
        })
    }

    #[test]
    fn operation_label_needs_whole_words() {
        let tax = seed();
        let hits = search(&tax, &library(), "lead the eye");
        assert_eq!(
            technique_ids(&hits),
            [
                "chiaroscuro",
                "good-continuation",
                "size-hierarchy",
                "temporal-synthesis",
                "leading-lines",
                "gaze-cue",
                "body-vector",
                "reading-path"
            ],
            "{hits:?}"
        );
        assert!(
            technique_ids(&hits)
                .iter()
                .all(|t| op_of(&hits, t) == Some("sequence"))
        );

        let hits = search(&tax, &library(), "make it stand out");
        assert_eq!(
            technique_ids(&hits),
            [
                "chiaroscuro",
                "pop-out",
                "saturation-blocking",
                "simultaneous-contrast",
                "warm-and-cool-split",
                "semantic-contrast",
                "face-schema",
                "complementary-pairing"
            ],
            "{hits:?}"
        );
        assert!(
            technique_ids(&hits)
                .iter()
                .all(|t| op_of(&hits, t) == Some("differentiate"))
        );

        // "out" is not the whole label "stand out": text matches only, whole words first, so the tagged
        // Differentiate technique Chiaroscuro (no "out" in its text) is absent
        let hits = search(&tax, &library(), "out");
        assert_eq!(
            technique_ids(&hits),
            [
                "pop-out",
                "scale-disparity",
                "contextual-metaphor",
                "pattern-break",
                "crop-at-the-edge",
                "set-apart",
                "incongruous-object",
                "rim-light"
            ],
            "{hits:?}"
        );
    }

    #[test]
    fn min_query_length() {
        let lib = refs_lib(vec![reference("r1", "Abbey", vec![])]);
        assert_eq!(search(&seed(), &lib, "a"), vec![]);
        assert_eq!(search(&seed(), &lib, " a! "), vec![]);
        assert_eq!(ref_ids(&search(&seed(), &lib, "ab")), ["r1"]);
        // S6-3: a script without spaces has words of one character.
        let lib = refs_lib(vec![reference("r2", "神奈川沖浪裏 波", vec![])]);
        assert_eq!(ref_ids(&search(&seed(), &lib, "波")), ["r2"]);
        assert_eq!(ref_ids(&search(&seed(), &lib, "浪")), ["r2"]);
    }

    #[test]
    fn custom_operation_label() {
        let mut tax = seed();
        tax.operations.push(
            serde_json::from_value(serde_json::json!({"id": "provoke", "name": "Provoke",
                "plainLabel": "Make it sting", "color": null, "icon": "x", "description": "x"}))
            .unwrap(),
        );
        tax.branches.push(
            serde_json::from_value(serde_json::json!({"id": "provoke.feature",
                "operationId": "provoke", "domainId": "feature"}))
            .unwrap(),
        );
        tax.techniques.push(
            serde_json::from_value(serde_json::json!({"id": "barb", "name": "Barb", "icon": "x",
                "description": "x", "synonyms": [], "citation": null, "examples": [], "custom": true}))
            .unwrap(),
        );
        tax.branch_techniques.push(
            serde_json::from_value(serde_json::json!({"branchId": "provoke.feature",
                "techniqueId": "barb", "source": "user", "rationale": "x"}))
            .unwrap(),
        );
        let hits = search(&tax, &library(), "make it sting");
        assert_eq!(op_of(&hits, "barb"), Some("provoke"), "{hits:?}");

        let d = tax
            .operations
            .iter_mut()
            .find(|o| o.id == "differentiate")
            .unwrap();
        d.plain_label = "Pop".into();
        let hits = search(&tax, &library(), "stand out");
        assert_eq!(
            technique_ids(&hits),
            ["pop-out"],
            "its own synonym: {hits:?}"
        );
        let hits = search(&tax, &library(), "pop");
        assert_eq!(
            op_of(&hits, "chiaroscuro"),
            Some("differentiate"),
            "{hits:?}"
        );
    }

    #[test]
    fn punctuation_stripped() {
        for q in ["moody!", "Moody,"] {
            assert!(
                technique_ids(&search(&seed(), &library(), q)).contains(&"chiaroscuro"),
                "{q}"
            );
        }
        assert!(technique_ids(&search(&seed(), &library(), "pop out")).contains(&"pop-out"));
    }

    #[test]
    fn query_contains_name() {
        let hits = search(&seed(), &library(), "chiaroscuro lighting");
        assert!(technique_ids(&hits).contains(&"chiaroscuro"), "{hits:?}");
        // a synonym ("eyes") inside a longer word is not a match
        let hits = search(&seed(), &library(), "eyesore");
        assert!(!technique_ids(&hits).contains(&"face-schema"), "{hits:?}");
    }

    #[test]
    fn description_words_over_3() {
        let finds =
            |q| technique_ids(&search(&seed(), &library(), q)).contains(&"isolation-in-void");
        assert!(finds("the empty space"));
        assert!(!finds("vast space"));
    }

    #[test]
    fn nfc_both_sides() {
        let lib = refs_lib(vec![reference("r1", "E\u{301}tude", vec![])]);
        for q in ["\u{c9}tude", "\u{e9}tude"] {
            assert_eq!(ref_ids(&search(&seed(), &lib, q)), ["r1"], "{q:?}");
        }
    }

    #[test]
    fn note_and_title_match() {
        let mut noted = reference("r1", "Untitled", vec![]);
        noted.note = Some("Seen at the flea-market".into());
        let lib = refs_lib(vec![noted, reference("r2", "Lighthouse, Brest", vec![])]);
        assert_eq!(ref_ids(&search(&seed(), &lib, "flea market")), ["r1"]);
        assert_eq!(ref_ids(&search(&seed(), &lib, "lighthouse brest")), ["r2"]);
    }

    #[test]
    fn reference_cap_is_4() {
        let lib = refs_lib(
            (1..=6)
                .map(|i| reference(&format!("r{i}"), &format!("harbour {i}"), vec![]))
                .collect(),
        );
        assert_eq!(
            ref_ids(&search(&seed(), &lib, "harbour")),
            ["r1", "r2", "r3", "r4"]
        );
    }

    #[test]
    fn operation_id_rungs() {
        let tax = seed();
        // 1. the matched operation wins, even over the library's tags (r1 tags Differentiate)
        assert_eq!(
            op_of(&search(&tax, &library(), "lead the eye"), "chiaroscuro"),
            Some("sequence")
        );
        // 2. no operation matched: the operation the library tags it under most
        let seq = || tag("sequence", "chiaroscuro", "sequence.feature");
        let lib = refs_lib(vec![
            reference("r1", "a", vec![seq()]),
            reference("r2", "b", vec![seq()]),
            reference(
                "r3",
                "c",
                vec![tag("differentiate", "chiaroscuro", "differentiate.feature")],
            ),
        ]);
        assert_eq!(
            op_of(&search(&tax, &lib, "moody"), "chiaroscuro"),
            Some("sequence")
        );
        // 3. untagged: the first operation it sits under, in taxonomy order
        assert_eq!(
            op_of(&search(&tax, &empty(), "moody"), "chiaroscuro"),
            Some("differentiate")
        );
    }

    /// The same cases as `tagging/model.test.ts` runs through `matchesQuery`, so the picker
    /// filter and this search agree. Extra fixture techniques sit under `differentiate.feature`.
    #[test]
    fn shared_match_cases() {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../../src/tagging/match-cases.json")).unwrap();
        let mut tax = seed();
        for t in file["extraTechniques"].as_array().unwrap() {
            let t: crate::taxonomy::Technique = serde_json::from_value(t.clone()).unwrap();
            tax.branch_techniques.push(
                serde_json::from_value(serde_json::json!({"branchId": "differentiate.feature",
                    "techniqueId": t.id, "source": "user", "rationale": "fixture"}))
                .unwrap(),
            );
            tax.techniques.push(t);
        }
        for c in file["cases"].as_array().unwrap() {
            let (q, id) = (c["q"].as_str().unwrap(), c["technique"].as_str().unwrap());
            let hits = search(&tax, &empty(), q);
            assert_eq!(
                technique_ids(&hits).contains(&id),
                c["match"].as_bool().unwrap(),
                "{q:?} -> {id}"
            );
        }
        for c in file["order"].as_array().unwrap() {
            let q = c["q"].as_str().unwrap();
            let hits = search(&tax, &empty(), q);
            assert_eq!(
                technique_ids(&hits).first().copied(),
                c["first"].as_str(),
                "{q:?}"
            );
        }
    }

    /// QA F1: "rim light" once tagged Chiaroscuro, whose description has "light". An exact
    /// name ranks first, above description hits with more uses, and survives MAX_TECHNIQUES.
    #[test]
    fn exact_name_outranks_count_and_survives_cap() {
        let mut tax = seed();
        let mut refs = Vec::new();
        for i in 0..MAX_TECHNIQUES + 1 {
            let id = format!("lit-{i}");
            tax.techniques.push(
                serde_json::from_value(serde_json::json!({"id": id, "name": format!("Lit {i}"),
                    "icon": "", "description": "a pool of light", "synonyms": [],
                    "citation": null, "examples": [], "custom": true}))
                .unwrap(),
            );
            tax.branch_techniques.push(
                serde_json::from_value(serde_json::json!({"branchId": "differentiate.feature",
                    "techniqueId": id, "source": "user", "rationale": "fixture"}))
                .unwrap(),
            );
            let tags = vec![tag("differentiate", &id, "differentiate.feature")];
            refs.push(reference(&format!("r{i}"), "x", tags.clone()));
            refs.push(reference(&format!("s{i}"), "x", tags));
        }
        let hits = search(&tax, &refs_lib(refs), "rim light");
        let ids = technique_ids(&hits);
        assert_eq!(ids.len(), MAX_TECHNIQUES);
        assert_eq!(ids[0], "rim-light");
    }

    fn lib_of(titles: &[&str]) -> LibraryData {
        let refs = titles.iter().enumerate();
        refs_lib(
            refs.map(|(i, t)| reference(&format!("r{i}"), t, vec![]))
                .collect(),
        )
    }

    fn found(data: &LibraryData, q: &str) -> SearchResult {
        super::search(&seed(), data, q, None)
    }

    fn finds(q: &str, id: &str) {
        let hits = search(&seed(), &empty(), q);
        assert!(technique_ids(&hits).contains(&id), "{q}: {hits:?}");
    }

    #[test]
    fn every_match_is_listed_and_only_four_are_hits() {
        // s10, e7
        let titles: Vec<String> = (1..=28).map(|i| format!("sq010_sh{:04}", i * 10)).collect();
        let lib = lib_of(&titles.iter().map(String::as_str).collect::<Vec<_>>());
        let r = found(&lib, "sq010");
        assert_eq!((r.references.len(), ref_ids(&r.hits).len()), (28, 4));
        assert_eq!(r.references[..2], ["r0", "r1"]);
        assert_eq!(r.corrected, None);
    }

    #[test]
    fn a_board_is_searched_before_the_list_is_cut() {
        // d3: the fifth to eighth Aurora logo, and Silhouette tagged off the board
        let mut lib = lib_of(&["Aurora logo 01"; 8]);
        for r in &mut lib.references[..7] {
            r.tags = vec![tag("differentiate", "silhouette", "differentiate.feature")];
        }
        let board = Board {
            id: "b".into(),
            name: "Identity".into(),
            reference_ids: vec!["r7".into(), "r6".into()],
        };
        let r = super::search(&seed(), &lib, "Aurora", Some(&board));
        assert_eq!(r.references, ["r6", "r7"]);
        assert_eq!(ref_ids(&r.hits), ["r6", "r7"]);
        let r = super::search(&seed(), &lib, "silhouette", Some(&board));
        assert!(
            matches!(&r.hits[0], Hit::Technique { count: 1, .. }),
            "{r:?}"
        );
        // A link's words: only when both its pictures are on the board.
        lib.links = [("r6", "r7", "same curve"), ("r7", "r0", "other client")]
            .map(|(from, to, why)| crate::model::Link {
                id: why.into(),
                from_ref: from.into(),
                to_ref: to.into(),
                why: why.into(),
            })
            .into();
        let hits = |q: &str| super::search(&seed(), &lib, q, Some(&board)).references;
        assert_eq!(hits("same curve"), ["r6", "r7"]);
        assert!(hits("other client").is_empty());
        assert_eq!(found(&lib, "other client").references, ["r0", "r7"]);
    }

    #[test]
    fn every_detail_finds_the_picture() {
        // d9 and e6
        let mut r = reference("r1", "beauty.0001", vec![]);
        r.creator = Some("Henri de Toulouse-Lautrec".into());
        r.credit = Some("Rijksmuseum".into());
        r.year = Some("1893".into());
        r.folder = Some("Textures/sandstone".into());
        r.source_url = Some("https://www.archive.org/details/x".into());
        let lib = refs_lib(vec![reference("r0", "Other", vec![]), r]);
        for q in [
            "Toulouse-Lautrec",
            "rijks",
            "1893",
            "sandstone",
            "archive.org",
            "lautrec 1893",
        ] {
            assert_eq!(found(&lib, q).references, ["r1"], "{q}");
        }
        assert!(found(&lib, "https").references.is_empty());
    }

    #[test]
    fn a_match_starts_at_a_word() {
        // e15, d13
        for (q, id) in [
            ("fog", "arrow-cue"),
            ("tile", "texture-against-flat"),
            ("red", "center-placement"),
        ] {
            let hits = search(&seed(), &empty(), q);
            assert!(!technique_ids(&hits).contains(&id), "{q}: {hits:?}");
        }
        assert_eq!(
            technique_ids(&search(&seed(), &empty(), "red"))[0],
            "pop-out"
        );
        assert!(found(&lib_of(&["Wildlife"]), "life").references.is_empty());
        assert_eq!(found(&lib_of(&["IMG4471"]), "4471").references, ["r0"]);
        assert_eq!(
            found(
                &lib_of(&["\u{590f}\u{76ee}\u{6f31}\u{77f3}"]),
                "\u{6f31}\u{77f3}"
            )
            .references,
            ["r0"]
        );
    }

    #[test]
    fn order_is_exact_start_form_then_spacing() {
        let lib = lib_of(&[
            "Black works",
            "Blackworker",
            "Big blackwork",
            "Blackwork",
            "Blackworks",
            "Black work",
        ]);
        let r = found(&lib, "blackwork");
        assert_eq!(r.references, ["r3", "r2", "r1", "r4", "r0", "r5"]);
        let mut lib = lib_of(&["Harbour night", "Pier", "Harbour"]);
        lib.references[1].note = Some("harbour".into());
        assert_eq!(found(&lib, "harbour").references, ["r2", "r0", "r1"]);
    }

    #[test]
    fn who_made_it_comes_before_who_is_only_mentioned() {
        let mut lib = lib_of(&[
            "Young man",
            "Harbour",
            "Melencolia",
            "Study",
            "D\u{fc}rer's hare",
        ]);
        lib.references[0].note = Some("colours as in D\u{fc}rer".into());
        lib.references[1].folder = Some("After D\u{fc}rer".into());
        lib.references[2].creator = Some("Albrecht D\u{fc}rer".into());
        let r = found(&lib, "durer");
        assert_eq!(r.references, ["r4", "r2", "r1", "r0"]);
        let places: Vec<Field> = r
            .hits
            .iter()
            .filter_map(|h| match h {
                Hit::Reference { field, .. } => Some(*field),
                Hit::Technique { .. } => None,
            })
            .collect();
        assert_eq!(
            places,
            [Field::Title, Field::Creator, Field::Folder, Field::Note]
        );
        // Here and there: as good as the least telling place that is needed.
        lib.references[3].creator = Some("Hokusai".into());
        lib.references[3].note = Some("a wave".into());
        lib.references[0].title = "The wave".into();
        lib.references[0].creator = Some("Hokusai".into());
        assert_eq!(found(&lib, "hokusai wave").references, ["r0", "r3"]);
    }

    #[test]
    fn accents_and_spelling_make_no_difference() {
        for (a, b) in [
            ("\u{c9}douard Manet", "Edouard  manet"),
            ("G\u{e9}r\u{f4}me", "gerome"),
            ("caf\u{e9}", "Cafe\u{301}"),
            ("Stra\u{df}e", "strasse"),
            ("S\u{f8}ren \u{c6}gidius", "soren aegidius"),
            ("complementary colours", "Complementary-colors"),
            ("greyscale, centred", "grayscale centered"),
            ("city centre", "city center"),
            ("its neighbours' behaviour", "its neighbors behavior"),
        ] {
            assert_eq!(normalise(a), normalise(b));
        }
        // A mark that makes another letter stays: ga is not ka, nor is ki kaa.
        assert_ne!(normalise("\u{304c}"), normalise("\u{304b}"));
        assert_ne!(normalise("\u{915}\u{93f}"), normalise("\u{915}\u{93e}"));
        assert_eq!(normalise("\u{304b}\u{3099}"), "\u{304c}");
        assert_eq!(normalise(" \u{ab}\u{c9}t\u{e9}\u{bb} \u{2026}"), "ete");
        for (q, id) in [
            ("complementary colours", "complementary-pairing"),
            ("warm colors", "warm-and-cool-split"),
            ("selective colour", "saturation-blocking"),
        ] {
            assert!(
                technique_ids(&search(&seed(), &empty(), q)).contains(&id),
                "{q}"
            );
        }
    }

    #[test]
    fn small_words_never_stop_a_search() {
        let mut lib = lib_of(&["Under the Wave", "The Bedroom"]);
        lib.references[0].creator = Some("Katsushika Hokusai".into());
        lib.references[1].creator = Some("Vincent van Gogh".into());
        for (q, id, corrected) in [
            ("the Hokusai with the wave", "r0", Some("hokusai wave")),
            ("wave by Hokusai", "r0", Some("wave hokusai")),
            ("the bedroom by van Gogh", "r1", Some("bedroom van gogh")),
            ("the bedrom by van Gogh", "r1", Some("bedroom van gogh")),
            ("under the wave", "r0", None),
        ] {
            let r = found(&lib, q);
            assert_eq!(r.references, [id], "{q}");
            assert_eq!(r.corrected.as_deref(), corrected, "{q}");
        }
        assert_eq!(found(&lib, "with by").references, Vec::<String>::new());
    }

    #[test]
    fn endings_and_spacing_are_ignored() {
        // t8
        for (q, id) in [
            ("stippling", "dotwork"),
            ("stippled", "dotwork"),
            ("black work", "blackwork"),
            ("fineline", "fine-line"),
            ("fine lines", "fine-line"),
            ("silhouettes", "silhouette"),
        ] {
            finds(q, id);
            assert_eq!(found(&empty(), q).corrected, None, "{q}");
        }
    }

    #[test]
    fn only_the_start_of_a_pasted_page_is_searched() {
        let title = "harbour at night ".repeat(10);
        let page = format!("{title} {}", "and another thing ".repeat(100_000));
        assert_eq!(found(&lib_of(&[&title]), &page).references, ["r0"]);
    }

    #[test]
    fn close_spelling_only_when_nothing_matched_and_it_says_so() {
        // t8
        for (q, id, words) in [
            ("stippel", "dotwork", "stipple"),
            ("blckwork", "blackwork", "blackwork"),
            ("chiarscuro", "chiaroscuro", "chiaroscuro"),
        ] {
            finds(q, id);
            assert_eq!(found(&empty(), q).corrected.as_deref(), Some(words));
        }
        // A picture matches as typed: no technique is guessed.
        let r = found(&lib_of(&["Stippel study"]), "stippel");
        assert_eq!((r.techniques, r.corrected), (0, None));
        assert_eq!(
            found(&lib_of(&["Hokusai wave"]), "hokusia wave")
                .corrected
                .as_deref(),
            Some("hokusai wave")
        );
        // Numbered shots and short words are never corrected.
        assert_eq!(
            found(&lib_of(&["sq010_sh0010"]), "sq011"),
            SearchResult::default()
        );
        assert_eq!(found(&empty(), "tilf"), SearchResult::default());
        assert_eq!(found(&empty(), "zzzzzz"), SearchResult::default());
    }

    #[test]
    fn the_words_the_testers_typed_find_a_technique() {
        // e9, p15, d6
        for (q, id) in [
            ("depth", "atmospheric-perspective"),
            ("depth", "occlusion"),
            ("depth", "repoussoir"),
            ("haze", "atmospheric-perspective"),
            ("fog", "atmospheric-perspective"),
            ("aerial perspective", "atmospheric-perspective"),
            ("golden hour", "warm-and-cool-split"),
            ("high key", "high-key"),
            ("soft light", "high-key"),
            ("long exposure", "temporal-synthesis"),
            ("typography", "type-hierarchy"),
            ("type", "type-contrast"),
            ("lettering", "type-hierarchy"),
            ("serif", "type-contrast"),
            ("font", "type-contrast"),
            ("kerning", "type-hierarchy"),
            ("grid", "grid-system"),
            ("margins", "grid-system"),
            ("whitespace", "isolation-in-void"),
            ("white space", "isolation-in-void"),
            ("negative space", "isolation-in-void"),
            ("analogous", "limited-palette"),
            ("monochrome", "limited-palette"),
            ("color palette", "limited-palette"),
            ("colour palette", "limited-palette"),
        ] {
            finds(q, id);
        }
    }

    #[test]
    fn a_domain_name_finds_its_techniques() {
        // t8, "needlework": a domain the artist made
        let mut tax = seed();
        let d = tax.domains.iter_mut().find(|d| d.id == "cultural").unwrap();
        d.name = "Needlework".into();
        let hits = search(&tax, &empty(), "needlework");
        assert_eq!(op_of(&hits, "reading-path"), Some("sequence"), "{hits:?}");
        assert_eq!(op_of(&hits, "visual-quotation"), Some("infer"), "{hits:?}");
    }

    #[test]
    fn result_json_is_camel_case() {
        let json = serde_json::to_value(SearchResult::default()).unwrap();
        let want =
            serde_json::json!({"hits": [], "techniques": 0, "references": [], "corrected": null});
        assert_eq!(json, want);
    }

    /// `cargo test --lib search_speed -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn search_speed_at_10000() {
        let mut lib = lib_of(&["Canyon dusk DSC_4210 beauty pass"; 10_000]);
        for r in &mut lib.references {
            r.folder = Some("Canyon/dusk/Renders v012".into());
            r.creator = Some("Katsushika Hokusai".into());
            r.source_url = Some("https://www.example.org/a/b/c".into());
            r.note = Some("The light comes in low from the left, over the ridge.".into());
        }
        let tax = seed();
        let pasted = "canyon dusk ridge light ".repeat(1_000);
        for q in ["canyon", "ridge light", "nothing here", "hokusia", &pasted] {
            let t = std::time::Instant::now();
            let n = super::search(&tax, &lib, q, None).references.len();
            eprintln!("{:.30}: {n} in {:?}", q, t.elapsed());
        }
    }
}
