//! Names, covers and lengths of things known only by their uri, from the service librespot asks as well.
//! Many at once: a page of a list is one request.

use super::{
    ask::{read, written, Again, Fail},
    ids, lock, map, Account, Catalog, Result, AT_ONCE,
};
use crate::{
    protocol::Track,
    web::{Ask, Target},
};
use futures_util::{stream, StreamExt};
use http::Method;
use librespot_protocol::{
    extended_metadata::{BatchedEntityRequest, BatchedExtensionResponse, EntityRequest, ExtensionQuery},
    extension_kind::ExtensionKind,
    metadata as proto,
};
use protobuf::{EnumOrUnknown, Message};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    time::Duration,
};
use tokio::time::Instant;

/// How many are asked for in one request.
const BATCH: usize = 100;
/// How many tracks are remembered: enough for the liked songs of most people.
const MOST: usize = 10_000;
/// What Spotify did not know is not asked for again for this long.
const UNKNOWN_FOR: Duration = Duration::from_secs(60);
/// After this many failures in a row the slow way is given up.
const GIVE_UP_AFTER: usize = 4;

/// Tracks looked up before.
#[derive(Default)]
pub struct Known {
    tracks: HashMap<String, Track>,
    order: VecDeque<String>,
    unknown: HashMap<String, Instant>,
}

impl Known {
    fn add(&mut self, track: Track) {
        self.unknown.remove(&track.uri);
        if self.tracks.insert(track.uri.clone(), track.clone()).is_none() {
            self.order.push_back(track.uri);
        }
        while self.order.len() > MOST {
            self.order.pop_front().map(|oldest| self.tracks.remove(&oldest));
        }
    }

    fn worth_asking(&self, uri: &str) -> bool {
        !self.tracks.contains_key(uri) && self.unknown.get(uri).is_none_or(|at| at.elapsed() > UNKNOWN_FOR)
    }
}

/// What came of a question about many things: the answers, and what stood in the way of the others.
pub struct Found<M> {
    pub by_uri: HashMap<String, M>,
    pub failed: Option<Fail>,
}

/// The kinds of things there are details of.
pub trait Described: Message {
    const KIND: ExtensionKind;
}
impl Described for proto::Track {
    const KIND: ExtensionKind = ExtensionKind::TRACK_V4;
}
impl Described for proto::Album {
    const KIND: ExtensionKind = ExtensionKind::ALBUM_V4;
}
impl Described for proto::Artist {
    const KIND: ExtensionKind = ExtensionKind::ARTIST_V4;
}

impl Catalog {
    /// Names, covers and lengths of tracks known only by their uri, in any order; ones Spotify does not
    /// know are missing. An error only if nothing could be found out because of it.
    pub async fn tracks(&self, uris: &[String]) -> Result<Vec<Track>> {
        let found = self.details(&self.account(), uris).await.map_err(|fail| {
            let mut ways = self.ask.ways("tracks");
            ways.took::<()>("all", Err(fail));
            ways.none("Die Titel konnten nicht geladen werden.")
        })?;
        Ok(found.into_values().collect())
    }

    /// The same by uri.
    pub(super) async fn details(&self, account: &Account, uris: &[String]) -> std::result::Result<HashMap<String, Track>, Fail> {
        let wanted: HashSet<&String> = uris.iter().filter(|uri| ids::is_track(uri)).collect();
        let missing: Vec<String> = {
            let known = lock(&account.tracks);
            // In the order they were asked for.
            let mut seen = HashSet::new();
            uris.iter().filter(|uri| wanted.contains(uri) && known.worth_asking(uri) && seen.insert(*uri)).cloned().collect()
        };
        let mut failed = None;
        if !missing.is_empty() {
            let mut ways = self.ask.ways("track details");
            let found = self.extended::<proto::Track>(&missing).await;
            let mut tracks: Vec<_> = found.by_uri.iter().filter_map(|(uri, track)| map::track_from_proto(track, uri)).collect();
            let why = found.failed.clone();
            ways.took("service", found.failed.map_or(Ok(()), Err));
            // Spotify did answer, so what it left out it does not know.
            let mut answered = why.is_none();
            if let Some(why) = why {
                let have: HashSet<_> = tracks.iter().map(|track| track.uri.as_str()).collect();
                let left: Vec<_> = missing.iter().filter(|uri| !have.contains(uri.as_str())).cloned().collect();
                let one_by_one = self.one_by_one(&left).await;
                answered = one_by_one.is_ok();
                match ways.took("one by one", one_by_one) {
                    Some(more) => tracks.extend(more),
                    None => failed = Some(why),
                }
            }
            let mut known = lock(&account.tracks);
            if answered {
                known.unknown.retain(|_, at| at.elapsed() <= UNKNOWN_FOR);
                known.unknown.extend(missing.into_iter().map(|uri| (uri, Instant::now())));
            }
            tracks.into_iter().for_each(|track| known.add(track));
        }
        let known = lock(&account.tracks);
        let out: HashMap<_, _> = wanted.iter().filter_map(|uri| Some(((*uri).clone(), known.tracks.get(*uri)?.clone()))).collect();
        match failed {
            Some(fail) if out.is_empty() => Err(fail),
            _ => Ok(out),
        }
    }

    /// The details of any number of tracks, albums or artists, without looking at what is known already.
    pub(super) async fn extended<M: Described>(&self, uris: &[String]) -> Found<M> {
        let mut found = Found { by_uri: HashMap::new(), failed: None };
        let parts: Vec<Vec<String>> = uris.chunks(BATCH).map(<[String]>::to_vec).collect();
        let mut asking = stream::iter(parts).map(|part| self.batch::<M>(part)).buffer_unordered(AT_ONCE);
        while let Some(part) = asking.next().await {
            match part {
                Ok(part) => found.by_uri.extend(part),
                Err(fail) => found.failed = Some(fail),
            }
        }
        found
    }

    async fn batch<M: Described>(&self, uris: Vec<String>) -> std::result::Result<HashMap<String, M>, Fail> {
        let query = || vec![ExtensionQuery { extension_kind: EnumOrUnknown::new(M::KIND), ..Default::default() }];
        let entity_request = uris.into_iter().map(|entity_uri| EntityRequest { entity_uri, query: query(), ..Default::default() }).collect();
        let body = written(&BatchedEntityRequest { entity_request, ..Default::default() })?;
        let answer = self.ask.get(Ask::protobuf(Method::POST, Target::Spclient("/extended-metadata/v0/extended-metadata".into()), body), Again::Always).await?;
        let answer: BatchedExtensionResponse = read(&answer.body)?;
        let all = answer.extended_metadata.into_iter().filter(|part| part.extension_kind.enum_value() == Ok(M::KIND)).flat_map(|part| part.extension_data);
        // One that cannot be read must not spoil the others.
        Ok(all.filter_map(|mut entry| Some((entry.entity_uri, read(&entry.extension_data.take()?.value).ok()?))).collect())
    }

    /// The older way, which takes a request for each track.
    async fn one_by_one(&self, uris: &[String]) -> std::result::Result<Vec<Track>, Fail> {
        let ask = |uri: &String| {
            let (uri, hex) = (uri.clone(), uri.rsplit(':').next().and_then(ids::to_hex));
            async move {
                // Not an id: Spotify would not know it either.
                let Some(hex) = hex else { return Ok(None) };
                match self.ask.get_json(format!("/metadata/4/track/{hex}?market=from_token")).await {
                    Ok(json) => Ok(map::track_from_json(&json, &uri)),
                    Err(Fail::Status(404)) => Ok(None),
                    Err(fail) => Err(fail),
                }
            }
        };
        let (mut tracks, mut failures) = (Vec::new(), 0);
        let mut asking = stream::iter(uris.iter().map(ask).collect::<Vec<_>>()).buffered(AT_ONCE * 2);
        while let Some(answer) = asking.next().await {
            match answer {
                Ok(track) => {
                    failures = 0;
                    tracks.extend(track);
                }
                Err(fail) => {
                    failures += 1;
                    if failures >= GIVE_UP_AFTER.min(uris.len()) {
                        return if tracks.is_empty() { Err(fail) } else { Ok(tracks) };
                    }
                }
            }
        }
        Ok(tracks)
    }
}

/// The service's answer about these things, for tests.
#[cfg(test)]
pub fn answer_about<M: Described>(things: &[(String, M)]) -> Vec<u8> {
    use librespot_protocol::{entity_extension_data::EntityExtensionData, extended_metadata::EntityExtensionDataArray};
    use protobuf::well_known_types::any::Any;
    let data = |(uri, thing): &(String, M)| EntityExtensionData {
        entity_uri: uri.clone(),
        extension_data: Some(Any { value: thing.write_to_bytes().unwrap(), ..Default::default() }).into(),
        ..Default::default()
    };
    let part = EntityExtensionDataArray { extension_kind: M::KIND.into(), extension_data: things.iter().map(data).collect(), ..Default::default() };
    BatchedExtensionResponse { extended_metadata: vec![part], ..Default::default() }.write_to_bytes().unwrap()
}

#[cfg(test)]
pub mod fake {
    use super::*;
    use crate::web::testing::{answer, url, FakeWeb};

    pub fn gid(uri: &str) -> Vec<u8> {
        ids::unhex(&ids::to_hex(uri.rsplit(':').next().unwrap()).unwrap()).unwrap()
    }

    pub fn image(id: u8, width: i32) -> proto::Image {
        proto::Image { file_id: Some(vec![id; 20]), width: Some(width), ..Default::default() }
    }

    pub fn album(name: &str) -> proto::Album {
        let cover_group = proto::ImageGroup { image: vec![image(1, 64), image(2, 300), image(3, 640)], ..Default::default() };
        proto::Album { gid: Some(vec![0; 16]), name: Some(name.into()), cover_group: Some(cover_group).into(), ..Default::default() }
    }

    pub fn details(uri: &str) -> proto::Track {
        let artist = proto::Artist { gid: Some(vec![0; 16]), name: Some("One".into()), ..Default::default() };
        let name = format!("Song {}", uri.rsplit(':').next().unwrap().trim_start_matches('0'));
        proto::Track { gid: Some(gid(uri)), name: Some(name), artist: vec![artist], album: Some(album("Album")).into(), duration: Some(200_000), ..Default::default() }
    }

    /// The things a request asked about.
    pub fn asked_about(ask: &Ask) -> Vec<(String, ExtensionKind)> {
        let request: BatchedEntityRequest = read(&ask.body).unwrap();
        request.entity_request.into_iter().map(|entity| (entity.entity_uri, entity.query[0].extension_kind.unwrap())).collect()
    }

    /// Knows every track but those `unknown` names.
    pub fn knows_tracks(web: &FakeWeb, unknown: &[String]) {
        let unknown = unknown.to_vec();
        web.on(move |ask| {
            if !url(ask).starts_with("/extended-metadata/") || asked_about(ask).first()?.1 != ExtensionKind::TRACK_V4 {
                return None;
            }
            let known: Vec<_> = asked_about(ask).into_iter().filter(|(uri, _)| !unknown.contains(uri)).map(|(uri, _)| (uri.clone(), details(&uri))).collect();
            Some(answer(200, answer_about(&known)))
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{fake::*, *};
    use crate::{
        catalog::testing::{catalog, track},
        web::testing::{answer, url, FakeWeb},
    };
    use serde_json::json;

    fn names(tracks: &[Track]) -> Vec<&str> {
        let mut names: Vec<_> = tracks.iter().map(|track| track.name.as_str()).collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn looks_up_many_at_once_and_remembers_them() {
        let web = FakeWeb::new();
        knows_tracks(&web, &[track(2)]);
        let catalog = catalog(&web);
        let uris = [track(1), track(2), track(3), track(1), "spotify:episode:x".into(), "spotify:local:a:b:c:1".into(), "junk".into()];
        let found = catalog.tracks(&uris).await.unwrap();
        assert_eq!(names(&found), ["Song 1", "Song 3"]);
        let one = found.iter().find(|found| found.uri == track(1)).unwrap();
        assert_eq!(one.cover, Some(format!("https://i.scdn.co/image/{}", "03".repeat(20))));
        assert_eq!(one.thumb, Some(format!("https://i.scdn.co/image/{}", "01".repeat(20))));
        assert_eq!((one.artists.as_str(), one.album.as_str(), one.duration_ms), ("One", "Album", 200_000));
        assert_eq!(asked_about(&web.asked.lock().unwrap()[0]).len(), 3);

        // Neither what is known nor what Spotify does not know is asked for again.
        assert_eq!(names(&catalog.tracks(&uris).await.unwrap()), ["Song 1", "Song 3"]);
        assert_eq!(web.asked.lock().unwrap().len(), 1);
        catalog.forget();
        catalog.tracks(&uris).await.unwrap();
        assert_eq!(web.asked.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn splits_what_is_too_much_for_one_request() {
        let web = FakeWeb::new();
        knows_tracks(&web, &[]);
        let uris: Vec<_> = (1..=250).map(track).collect();
        assert_eq!(catalog(&web).tracks(&uris).await.unwrap().len(), 250);
        assert_eq!(web.asked.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn nothing_to_look_up_is_nothing_to_ask() {
        let web = FakeWeb::new();
        assert_eq!(catalog(&web).tracks(&["spotify:episode:x".into()]).await, Ok(vec![]));
        assert!(web.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn asks_one_by_one_if_the_service_for_many_refuses() {
        let web = FakeWeb::new();
        let wanted = ids::to_hex(track(7).rsplit(':').next().unwrap()).unwrap();
        web.on(move |ask| url(ask).contains(&wanted).then(|| answer(200, json!({ "name": "Seven", "duration": 5 }).to_string())));
        let found = catalog(&web).tracks(&[track(7), track(8)]).await.unwrap();
        assert_eq!(names(&found), ["Seven"]);
        assert!(web.asked.lock().unwrap().iter().any(|ask| url(ask).ends_with("?market=from_token")));
    }

    #[tokio::test(start_paused = true)]
    async fn says_so_if_nothing_works() {
        let web = FakeWeb::new();
        web.on(|_| Some(answer(500, "")));
        let uris: Vec<_> = (1..=50).map(track).collect();
        assert!(catalog(&web).tracks(&uris).await.is_err());
        // It does not go on for all fifty of them.
        assert!(web.asked.lock().unwrap().len() < 40);
    }

    #[tokio::test]
    async fn survives_garbage() {
        let web = FakeWeb::new();
        web.on(|ask| url(ask).starts_with("/extended").then(|| answer(200, vec![0xff; 30])));
        web.on(|_| Some(answer(200, "[]")));
        assert_eq!(catalog(&web).tracks(&[track(1)]).await, Ok(vec![]));
    }
}
