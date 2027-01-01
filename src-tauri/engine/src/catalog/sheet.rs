//! What goes along with a track on the stage: its lyrics, and the short looping clip many tracks have.

use super::{
    ask::{Again, Fail},
    ids, lock, map, Catalog, Result,
};
use crate::{
    protocol::Lyrics,
    web::{Ask, Target, NOT_READY},
};
use http::Method;
use regex::bytes::Regex;
use serde_json::json;
use std::sync::LazyLock;

/// How many clips are remembered.
const MOST_CLIPS: usize = 300;
/// The address of a clip is plain text in every form an answer has. Still pictures are not clips.
static CLIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u)https://[a-z0-9.-]+\.(?:scdn\.co|spotifycdn\.com)/[\x21-\x7e]*?\.mp4").expect("the pattern is valid"));

/// The address of a clip in an answer.
fn clip_in(answer: &[u8]) -> Option<String> {
    String::from_utf8(CLIP.find(answer)?.as_bytes().to_vec()).ok()
}

/// The question for the clip of one track: `EntityCanvazRequest { repeated Entity entities = 1 { string entity_uri = 1 } }`.
/// librespot knows only the answer.
fn clip_request(track_uri: &str) -> std::result::Result<Vec<u8>, Fail> {
    let uri = track_uri.as_bytes();
    // Both lengths fit in a single byte for any track uri.
    let length = u8::try_from(uri.len()).ok().filter(|length| *length <= 120).ok_or(Fail::Impossible("uri too long"))?;
    Ok([&[0x0a, length + 2, 0x0a, length], uri].concat())
}

impl Catalog {
    pub async fn lyrics(&self, track_uri: &str) -> Result<Option<Lyrics>> {
        let Some(id) = ids::of(track_uri, "track") else { return Ok(None) };
        let mut ways = self.ask.ways("lyrics");
        let path = format!("/color-lyrics/v2/track/{id}?format=json&vocalRemoval=false&market=from_token");
        // The service wants to know which of Spotify's apps is asking.
        let ask = Ask::get(Target::Spclient(path)).header("accept", "application/json").header("app-platform", "WebPlayer");
        let asked = match self.ask.get(ask, Again::Always).await {
            Ok(answer) => answer.json().map(|json| map::lyrics_from_json(&json)).map_err(|_| Fail::Unreadable("json")),
            // That is how it says that there are none.
            Err(Fail::Status(404)) => Ok(None),
            Err(fail) => Err(fail),
        };
        let refused = matches!(asked, Err(Fail::Status(400..=428)));
        match ways.took("service", asked) {
            Some(lyrics) => Ok(lyrics),
            // To whoever listens, lyrics that are withheld are the same as none.
            None => match ways.none("Die Lyrics konnten nicht geladen werden.") {
                message if refused && message != NOT_READY => Ok(None),
                message => Err(message),
            },
        }
    }

    /// The address of the track's clip, or none if it has none.
    pub async fn clip(&self, track_uri: &str) -> Result<Option<String>> {
        if !ids::is_track(track_uri) {
            return Ok(None);
        }
        let account = self.account();
        if let Some(known) = lock(&account.clips).get(track_uri) {
            return Ok(known.clone());
        }
        let mut ways = self.ask.ways("clip");
        let mut found = ways.took("service", self.clip_by_service(track_uri).await);
        if found.is_none() {
            let by_gql = self.gql.query("canvas", json!({ "trackUri": track_uri, "uri": track_uri })).await;
            found = ways.took("graphql", by_gql.map(|data| clip_in(data.to_string().as_bytes())));
        }
        let Some(url) = found else { return Err(ways.none("Der Clip konnte nicht geladen werden.")) };
        let mut clips = lock(&account.clips);
        if clips.len() >= MOST_CLIPS {
            clips.clear();
        }
        clips.insert(track_uri.into(), url.clone());
        Ok(url)
    }

    async fn clip_by_service(&self, track_uri: &str) -> std::result::Result<Option<String>, Fail> {
        let ask = Ask::protobuf(Method::POST, Target::Spclient("/canvaz-cache/v0/canvases".into()), clip_request(track_uri)?);
        Ok(clip_in(&self.ask.get(ask.header("accept", "application/protobuf"), Again::Always).await?.body))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::{
            gql::fake::{knows_operations, operation},
            testing::{catalog, track},
        },
        web::testing::{answer, url, FakeWeb},
    };

    const URL: &str = "https://canvaz.scdn.co/upload/artist/abc/video/0123abcd.cnvs.mp4";

    #[test]
    fn wraps_the_uri_in_two_length_prefixed_fields() {
        let uri = "spotify:track:4uLU6hMCjMI75M1A2tKUQC";
        let bytes = clip_request(uri).unwrap();
        assert_eq!(bytes[..4], [0x0a, uri.len() as u8 + 2, 0x0a, uri.len() as u8]);
        assert_eq!(&bytes[4..], uri.as_bytes());
        assert!(clip_request(&"x".repeat(200)).is_err());
    }

    #[test]
    fn finds_the_clip_in_either_form_of_answer() {
        let binary = [b"\n\x7f\xff\n\x20id\x12\x40", URL.as_bytes(), b"\x1a\x10fileid\x20\x01"].concat();
        assert_eq!(clip_in(&binary).as_deref(), Some(URL));
        assert_eq!(clip_in(json!({ "trackUnion": { "canvas": { "type": "VIDEO_LOOPING", "url": URL } } }).to_string().as_bytes()).as_deref(), Some(URL));
    }

    #[test]
    fn ignores_still_pictures_and_other_hosts() {
        for other in ["https://canvaz.scdn.co/upload/artist/abc/image/0123.cnvs.jpg", "https://example.com/clip.mp4", ""] {
            assert_eq!(clip_in(other.as_bytes()), None);
        }
    }

    #[tokio::test]
    async fn looks_up_a_clip_once() {
        let web = FakeWeb::new();
        web.on(|ask| {
            let found = if ask.body.ends_with(track(1).as_bytes()) { URL } else { "" };
            (url(ask) == "/canvaz-cache/v0/canvases").then(|| answer(200, found))
        });
        let catalog = catalog(&web);
        for _ in 0..2 {
            assert_eq!(catalog.clip(&track(1)).await, Ok(Some(URL.into())));
            assert_eq!(catalog.clip(&track(2)).await, Ok(None));
        }
        assert_eq!(web.asked.lock().unwrap().len(), 2);
        assert_eq!(catalog.clip("spotify:episode:x").await, Ok(None));
    }

    #[tokio::test]
    async fn asks_graphql_if_the_service_refuses() {
        let web = FakeWeb::new();
        assert!(catalog(&web).clip(&track(1)).await.is_err());
        knows_operations(&web);
        operation(&web, "canvas", |variables| {
            assert_eq!(variables["trackUri"], track(1));
            json!({ "trackUnion": { "canvas": { "url": URL } } })
        });
        assert_eq!(catalog(&web).clip(&track(1)).await, Ok(Some(URL.into())));
    }

    #[tokio::test]
    async fn reads_lyrics() {
        let web = FakeWeb::new();
        let wanted = format!("/color-lyrics/v2/track/{}?format=json&vocalRemoval=false&market=from_token", ids::of(&track(1), "track").unwrap());
        web.on(move |ask| (url(ask) == wanted).then(|| answer(200, json!({ "lyrics": { "syncType": "LINE_SYNCED", "lines": [{ "startTimeMs": "1200", "words": "Hi" }] } }).to_string())));
        let catalog = catalog(&web);
        let lyrics = catalog.lyrics(&track(1)).await.unwrap().unwrap();
        assert_eq!((lyrics.synced, lyrics.lines[0].t, lyrics.lines[0].text.as_str()), (true, 1200, "Hi"));
        assert_eq!(catalog.lyrics(&track(2)).await, Ok(None));
        assert_eq!(catalog.lyrics("spotify:episode:x").await, Ok(None));
    }

    #[tokio::test(start_paused = true)]
    async fn trouble_with_lyrics_is_not_the_same_as_none() {
        for (status, none) in [(403, true), (500, false)] {
            let web = FakeWeb::new();
            web.on(move |_| Some(answer(status, "")));
            assert_eq!(catalog(&web).lyrics(&track(1)).await.is_ok(), none);
        }
    }
}
