//! What the tests of the catalog share.

use super::{Catalog, Report};
use crate::web::testing::FakeWeb;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

pub const HASH: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

pub type Lines = Arc<Mutex<Vec<(String, Value)>>>;

pub fn silent() -> Report {
    Arc::new(|_, _| {})
}

pub fn log() -> (Report, Lines) {
    let lines = Lines::default();
    let kept = lines.clone();
    (Arc::new(move |message, data| kept.lock().unwrap().push((message.into(), data))), lines)
}

pub fn catalog(web: &Arc<FakeWeb>) -> Catalog {
    Catalog::new(web.clone(), silent())
}

/// A track uri of the right form for a small number.
pub fn track(n: u32) -> String {
    format!("spotify:track:{n:022}")
}

pub fn pictures() -> Value {
    json!([{ "url": "small", "width": 64 }, { "url": "mid", "width": 300 }, { "url": "big", "width": 640 }])
}

pub fn gql_track(uri: &str) -> Value {
    json!({
        "uri": uri,
        "name": format!("Song {}", uri.rsplit(':').next().unwrap_or_default().trim_start_matches('0')),
        "artists": { "items": [{ "uri": "spotify:artist:a1", "profile": { "name": "One" } }, { "profile": { "name": "Two" } }] },
        "albumOfTrack": { "name": "Album", "uri": "spotify:album:al1", "coverArt": { "sources": pictures() } },
        "duration": { "totalMilliseconds": 200_000 }
    })
}
