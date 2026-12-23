//! A small reader for TIFF directories: enough to tell a camera RAW from a scan, to find a
//! RAW's orientation and to read EXIF. Every offset comes from the file, so every read is
//! checked and answers "not there" instead of failing.

pub struct Ifd<'a> {
    b: &'a [u8],
    le: bool,
    /// Offset of the first directory.
    pub first: usize,
}

#[derive(Clone, Copy)]
pub struct Entry {
    pub tag: u16,
    kind: u16,
    count: usize,
    /// Where the value is: in the entry itself, or where the entry points.
    at: usize,
}

impl<'a> Ifd<'a> {
    /// The header of a TIFF, or of the RAW files built like one (Olympus, Panasonic).
    pub fn parse(b: &'a [u8]) -> Option<Self> {
        let le = match b.get(..2)? {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        let mut t = Ifd { b, le, first: 0 };
        if ![42, 0x4f52, 0x5352, 0x55].contains(&t.u16(2)?) {
            return None;
        }
        t.first = t.u32(4)? as usize;
        Some(t)
    }

    fn u16(&self, at: usize) -> Option<u16> {
        let v = self.b.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if self.le {
            u16::from_le_bytes(v)
        } else {
            u16::from_be_bytes(v)
        })
    }

    fn u32(&self, at: usize) -> Option<u32> {
        let v = self.b.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if self.le {
            u32::from_le_bytes(v)
        } else {
            u32::from_be_bytes(v)
        })
    }

    /// The entries of the directory at `at`; none when it lies outside the file.
    pub fn entries(&self, at: usize) -> Vec<Entry> {
        let n = usize::from(self.u16(at).unwrap_or(0));
        let entry = |i: usize| {
            let e = at + 2 + i * 12;
            let (tag, kind) = (self.u16(e)?, self.u16(e + 2)?);
            let count = self.u32(e + 4)? as usize;
            let size = match kind {
                1 | 2 | 6 | 7 => 1,
                3 | 8 => 2,
                4 | 9 | 11 | 13 => 4,
                5 | 10 | 12 => 8,
                _ => return None,
            };
            let at = if count.checked_mul(size)? <= 4 {
                e + 8
            } else {
                self.u32(e + 8)? as usize
            };
            Some(Entry {
                tag,
                kind,
                count,
                at,
            })
        };
        (0..n).filter_map(entry).collect()
    }

    /// The first few whole numbers of an entry.
    pub fn ints(&self, e: Entry) -> Vec<u32> {
        let get = |i: usize| match e.kind {
            3 => self.u16(e.at.checked_add(i * 2)?).map(u32::from),
            4 | 13 => self.u32(e.at.checked_add(i * 4)?),
            _ => None,
        };
        (0..e.count.min(16)).map_while(get).collect()
    }

    /// The bytes of an entry whose values are single bytes.
    pub fn bytes(&self, e: Entry) -> Option<&'a [u8]> {
        if !matches!(e.kind, 1 | 2 | 6 | 7) {
            return None;
        }
        self.b.get(e.at..e.at.checked_add(e.count)?)
    }

    /// One tag of the first directory.
    pub fn tag(&self, tag: u16) -> Option<Entry> {
        self.entries(self.first).into_iter().find(|e| e.tag == tag)
    }
}
