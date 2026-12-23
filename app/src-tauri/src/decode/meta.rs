//! Who made the picture, its rights and the year it was taken, from EXIF, XMP and IPTC.

use super::ifd::Ifd;

/// Untrimmed to the library's field lengths: `import` does that with `edit::Field::cap`.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Meta {
    pub creator: Option<String>,
    pub copyright: Option<String>,
    /// Only for a camera photograph: a scan or an export has the date of the file, not of the
    /// work.
    pub year: Option<String>,
}

/// `exif`: TIFF structures, the better one first. XMP wins over EXIF over IPTC: it is what
/// the desktop tools write, and always UTF-8.
pub fn read(exif: &[&[u8]], xmp: Option<&[u8]>, iptc: Option<&[u8]>) -> Meta {
    let (x_creator, x_rights) = xmp.map(from_xmp).unwrap_or_default();
    let (i_creator, i_rights) = iptc.map(from_iptc).unwrap_or_default();
    let exif: Vec<Exif> = exif.iter().filter_map(|b| Exif::read(b)).collect();
    let from_exif = |tag| exif.iter().find_map(|e| e.text(tag));
    let year = || {
        let photo = exif.iter().any(Exif::is_photo);
        let date = photo.then(|| exif.iter().find_map(|e| e.text(0x9003)))??;
        let year = date.get(..4)?;
        let ok = year.bytes().all(|b| b.is_ascii_digit()) && ("1980".."2200").contains(&year);
        ok.then(|| year.to_string())
    };
    Meta {
        creator: x_creator.or_else(|| from_exif(0x013b)).or(i_creator),
        copyright: x_rights.or_else(|| from_exif(0x8298)).or(i_rights),
        year: year(),
    }
}

/// UTF-8, else Latin-1 (every byte is a letter there), on one line.
fn text(raw: &[u8]) -> Option<String> {
    let s = match std::str::from_utf8(raw) {
        Ok(s) => s.to_string(),
        Err(_) => raw.iter().map(|&b| char::from(b)).collect(),
    };
    clean(&s)
}

fn clean(s: &str) -> Option<String> {
    let s = s.replace(char::is_control, " ");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    (!s.is_empty()).then_some(s)
}

/// Tag, numbers, text.
type Entry<'a> = (u16, Vec<u32>, Option<&'a [u8]>);
struct Exif<'a>(Vec<Entry<'a>>);

impl<'a> Exif<'a> {
    fn read(b: &'a [u8]) -> Option<Self> {
        let t = Ifd::parse(b)?;
        let mut entries = t.entries(t.first);
        let sub = entries.iter().find(|e| e.tag == 0x8769).copied();
        if let Some(&at) = sub.and_then(|e| t.ints(e).first().copied()).as_ref() {
            entries.extend(t.entries(at as usize));
        }
        let keep = |e: &super::ifd::Entry| (e.tag, t.ints(*e), t.bytes(*e));
        Some(Exif(entries.iter().map(keep).collect()))
    }

    fn has(&self, tag: u16) -> bool {
        self.0.iter().any(|e| e.0 == tag)
    }

    /// The parts of a string value (a copyright is "photographer NUL editor").
    fn text(&self, tag: u16) -> Option<String> {
        let raw = self.0.iter().find(|e| e.0 == tag)?.2?;
        let parts: Vec<_> = raw.split(|&b| b == 0).filter_map(text).collect();
        (!parts.is_empty()).then(|| parts.join("; "))
    }

    /// A camera, by name and exposure; not a scanner (FileSource 1 or 2).
    fn is_photo(&self) -> bool {
        let scanner = self
            .0
            .iter()
            .any(|e| e.0 == 0xa300 && matches!(e.2, Some([1 | 2, ..])));
        let named = self.text(0x010f).or_else(|| self.text(0x0110)).is_some();
        let exposed = [0x829a, 0x829d, 0x8827].iter().any(|&t| self.has(t));
        named && exposed && !scanner
    }
}

/// `dc:creator` (a list) and `dc:rights` (one text per language).
fn from_xmp(xmp: &[u8]) -> (Option<String>, Option<String>) {
    const DC: &str = "http://purl.org/dc/elements/1.1/";
    let Ok(xml) = std::str::from_utf8(xmp) else {
        return (None, None);
    };
    let xml = xml.trim_matches(|c: char| c == '\0' || c == '\u{feff}' || c.is_whitespace());
    // A DTD is refused by default, so an entity bomb is too.
    let Ok(doc) = resvg::usvg::roxmltree::Document::parse(xml) else {
        return (None, None);
    };
    let texts = |name| -> Vec<(bool, String)> {
        let Some(el) = doc.descendants().find(|n| n.has_tag_name((DC, name))) else {
            return vec![];
        };
        let default = |n: &resvg::usvg::roxmltree::Node| {
            n.attributes()
                .any(|a| a.name() == "lang" && a.value() == "x-default")
        };
        let texts = el.descendants().filter(|n| n.is_element());
        texts
            .filter_map(|n| Some((default(&n), clean(n.text()?)?)))
            .collect()
    };
    let creators: Vec<_> = texts("creator").into_iter().map(|t| t.1).collect();
    let rights = texts("rights");
    let one = rights.iter().find(|t| t.0).or(rights.first());
    (
        (!creators.is_empty()).then(|| creators.join(", ")),
        one.map(|t| t.1.clone()),
    )
}

/// By-line (2:80) and copyright notice (2:116) from Photoshop's resource blocks.
fn from_iptc(blocks: &[u8]) -> (Option<String>, Option<String>) {
    let Some(mut b) = super::psd::resource(blocks, 1028) else {
        return (None, None);
    };
    let (mut creators, mut rights) = (vec![], None);
    while let [0x1c, record, set, hi, lo, rest @ ..] = b {
        let len = usize::from(u16::from_be_bytes([*hi, *lo]));
        let Some((value, next)) = rest.split_at_checked(len) else {
            break;
        };
        match (record, set) {
            (2, 80) => creators.extend(text(value)),
            (2, 116) => rights = rights.or_else(|| text(value)),
            _ => {}
        }
        b = next;
    }
    ((!creators.is_empty()).then(|| creators.join(", ")), rights)
}
