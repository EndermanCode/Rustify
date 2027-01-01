//! The messages of Spotify's collection service, which keeps the liked songs. librespot carries their
//! description (`collection2v2.proto`) but makes no code of it, and they are small enough to be written
//! out by hand.

use super::ask::Fail;
use protobuf::{
    rt::{skip_field_for_tag, WireType},
    CodedInputStream, CodedOutputStream,
};

/// What the service calls its messages in the type of a request.
pub const KIND: &str = "application/vnd.collection-v2.spotify.proto";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Item {
    pub uri: String,
    /// In seconds since 1970.
    pub added_at: i32,
    pub removed: bool,
}

/// An answer about a stretch of a collection (`PageResponse`) or about what has changed in it since
/// (`DeltaResponse`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Answer {
    pub items: Vec<Item>,
    /// Where the next stretch begins; empty after the last.
    pub next: String,
    /// What to name when asking for the changes since this answer.
    pub sync_token: String,
    /// Whether the changes can be told at all, or the collection has to be read anew.
    pub possible: bool,
}

type Io<T> = protobuf::Result<T>;

fn message(write: impl FnOnce(&mut CodedOutputStream) -> Io<()>) -> Result<Vec<u8>, Fail> {
    let mut bytes = Vec::new();
    let mut out = CodedOutputStream::vec(&mut bytes);
    write(&mut out).and_then(|()| out.flush()).map_err(|_| Fail::Impossible("not writable"))?;
    drop(out);
    Ok(bytes)
}

/// `PageRequest`; `from` is empty for the start.
pub fn page(username: &str, set: &str, from: &str, limit: i32) -> Result<Vec<u8>, Fail> {
    message(|out| {
        out.write_string(1, username)?;
        out.write_string(2, set)?;
        if !from.is_empty() {
            out.write_string(3, from)?;
        }
        out.write_int32(4, limit)
    })
}

/// `DeltaRequest`
pub fn delta(username: &str, set: &str, sync_token: &str) -> Result<Vec<u8>, Fail> {
    message(|out| {
        out.write_string(1, username)?;
        out.write_string(2, set)?;
        out.write_string(3, sync_token)
    })
}

/// `WriteRequest`; `id` tells this change from others.
pub fn change(username: &str, set: &str, items: &[Item], id: &str) -> Result<Vec<u8>, Fail> {
    let items = items.iter().map(written).collect::<Result<Vec<_>, _>>()?;
    message(|out| {
        out.write_string(1, username)?;
        out.write_string(2, set)?;
        for item in &items {
            out.write_bytes(3, item)?;
        }
        out.write_string(4, id)
    })
}

fn written(item: &Item) -> Result<Vec<u8>, Fail> {
    message(|out| {
        out.write_string(1, &item.uri)?;
        if item.added_at != 0 {
            out.write_int32(2, item.added_at)?;
        }
        if item.removed {
            out.write_bool(3, true)?;
        }
        Ok(())
    })
}

/// Goes through the fields of a message. `take` reads the ones it knows and says whether it did.
fn fields(bytes: &[u8], mut take: impl FnMut(u32, WireType, &mut CodedInputStream) -> Io<bool>) -> Result<(), Fail> {
    let mut input = CodedInputStream::from_bytes(bytes);
    let mut read = || -> Io<()> {
        while let Some(tag) = input.read_raw_tag_or_eof()? {
            let taken = match WireType::new(tag & 7) {
                Some(kind) => take(tag >> 3, kind, &mut input)?,
                None => false,
            };
            if !taken {
                skip_field_for_tag(tag, &mut input)?;
            }
        }
        Ok(())
    };
    read().map_err(|_| Fail::Unreadable("protobuf"))
}

fn item(bytes: &[u8]) -> Result<Item, Fail> {
    let mut item = Item::default();
    fields(bytes, |field, kind, input| {
        match (field, kind) {
            (1, WireType::LengthDelimited) => item.uri = input.read_string()?,
            (2, WireType::Varint) => item.added_at = input.read_int32()?,
            (3, WireType::Varint) => item.removed = input.read_bool()?,
            _ => return Ok(false),
        }
        Ok(true)
    })?;
    Ok(item)
}

fn items(raw: Vec<Vec<u8>>) -> Result<Vec<Item>, Fail> {
    raw.iter().map(|bytes| item(bytes)).collect()
}

pub fn read_page(bytes: &[u8]) -> Result<Answer, Fail> {
    let (mut answer, mut raw) = (Answer::default(), Vec::new());
    fields(bytes, |field, kind, input| {
        match (field, kind) {
            (1, WireType::LengthDelimited) => raw.push(input.read_bytes()?),
            (2, WireType::LengthDelimited) => answer.next = input.read_string()?,
            (3, WireType::LengthDelimited) => answer.sync_token = input.read_string()?,
            _ => return Ok(false),
        }
        Ok(true)
    })?;
    Ok(Answer { items: items(raw)?, possible: true, ..answer })
}

pub fn read_delta(bytes: &[u8]) -> Result<Answer, Fail> {
    let (mut answer, mut raw) = (Answer::default(), Vec::new());
    fields(bytes, |field, kind, input| {
        match (field, kind) {
            (1, WireType::Varint) => answer.possible = input.read_bool()?,
            (2, WireType::LengthDelimited) => raw.push(input.read_bytes()?),
            (3, WireType::LengthDelimited) => answer.sync_token = input.read_string()?,
            _ => return Ok(false),
        }
        Ok(true)
    })?;
    Ok(Answer { items: items(raw)?, ..answer })
}

/// The service's own side, for tests.
#[cfg(test)]
pub mod fake {
    use super::*;

    pub fn page_answer(items: &[Item], next: &str, sync_token: &str) -> Vec<u8> {
        message(|out| {
            for item in items {
                out.write_bytes(1, &written(item).unwrap())?;
            }
            out.write_string(2, next)?;
            out.write_string(3, sync_token)
        })
        .unwrap()
    }

    pub fn delta_answer(possible: bool, items: &[Item], sync_token: &str) -> Vec<u8> {
        message(|out| {
            out.write_bool(1, possible)?;
            for item in items {
                out.write_bytes(2, &written(item).unwrap())?;
            }
            out.write_string(3, sync_token)
        })
        .unwrap()
    }

    /// The text and item fields of a request, in order.
    pub fn request(bytes: &[u8]) -> (Vec<(u32, String)>, Vec<Item>) {
        let (mut texts, mut raw) = (Vec::new(), Vec::new());
        fields(bytes, |field, kind, input| {
            if kind != WireType::LengthDelimited {
                return Ok(false);
            }
            let bytes = input.read_bytes()?;
            match String::from_utf8(bytes.clone()) {
                Ok(text) if text.chars().all(|char| !char.is_control()) => texts.push((field, text)),
                _ => raw.push(bytes),
            }
            Ok(true)
        })
        .unwrap();
        (texts, items(raw).unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::{fake::*, *};

    fn liked(uri: &str, added_at: i32) -> Item {
        Item { uri: uri.into(), added_at, removed: false }
    }

    #[test]
    fn writes_what_the_proto_says() {
        assert_eq!(page("me", "collection", "", 300).unwrap(), b"\x0a\x02me\x12\x0acollection\x20\xac\x02");
        assert_eq!(page("me", "c", "tok", 1).unwrap(), b"\x0a\x02me\x12\x01c\x1a\x03tok\x20\x01");
        assert_eq!(delta("me", "c", "s").unwrap(), b"\x0a\x02me\x12\x01c\x1a\x01s");
        let item = Item { uri: "u".into(), added_at: 5, removed: true };
        assert_eq!(change("me", "c", &[item], "id").unwrap(), b"\x0a\x02me\x12\x01c\x1a\x07\x0a\x01u\x10\x05\x18\x01\x22\x02id");
    }

    #[test]
    fn reads_what_it_wrote_and_skips_what_it_does_not_know() {
        let items = [liked("a", 7), Item { removed: true, ..liked("b", 0) }];
        let mut bytes = page_answer(&items, "next", "sync");
        // A field 9 with a number in it, as a later version might send.
        bytes.extend([0x48, 0x01]);
        assert_eq!(read_page(&bytes).unwrap(), Answer { items: items.to_vec(), next: "next".into(), sync_token: "sync".into(), possible: true });
        let changes = read_delta(&delta_answer(true, &items, "s2")).unwrap();
        assert_eq!((changes.possible, changes.items.len(), changes.sync_token.as_str()), (true, 2, "s2"));
        assert!(!read_delta(&[]).unwrap().possible);
    }

    #[test]
    fn garbage_is_an_error_and_nothing_worse() {
        for bytes in [&[0xff; 12][..], b"\x0a\x7fshort", b"<html>", &[0x0a, 0x02, 0x0a, 0x50]] {
            assert!(read_page(bytes).is_err());
        }
    }
}
