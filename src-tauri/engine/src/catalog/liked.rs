//! The liked songs.
//!
//! Spotify keeps them in a "collection", which is read as a whole, once: a few hundred uris at a time.
//! After that only what has changed is asked for. With the collection at hand it is known for every track
//! whether it is liked, and the list can be shown in any stretch.

use super::{
    ask::{Again, Fail, NO_ANSWER},
    ids,
    lists::Entry,
    lock, map, wire, Account, Catalog, Result, PAGE,
};
use crate::{
    protocol::*,
    web::{Ask, Target},
};
use http::Method;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::Instant;

type Tried<T> = std::result::Result<T, Fail>;

/// What the service calls the collection of liked songs, in which saved albums are as well, and that of
/// the artists somebody follows.
pub const SONGS: &str = "collection";
pub const ARTISTS: &str = "artist";
/// How many entries of a collection are read at a time.
const AT_A_TIME: i32 = 300;
/// Nobody's collection is longer than this many stretches, and a mistake must not loop for ever.
const MOST_PAGES: usize = 200;
/// How long what this app changed itself counts for more than what Spotify answers.
const SETTLE: Duration = Duration::from_secs(20);
/// How old the collection may be before Spotify is asked for changes. Less than `SETTLE`, so that there
/// is no moment in which a change is forgotten here and not yet known from there.
const FRESH_FOR: Duration = Duration::from_secs(15);
/// The same if Spotify does not tell changes and everything has to be read again.
const WHOLE_FOR: Duration = Duration::from_secs(5 * 60);

pub const NOT_TOLD: &str = "Spotify hat nicht verraten, ob der Titel bei den Lieblingssongs ist.";

/// A collection as Spotify had it a moment ago.
#[derive(Clone, Debug)]
pub struct Collection {
    /// Uri to when it was added.
    added: HashMap<String, i32>,
    /// Newest first.
    pub uris: Vec<String>,
    sync_token: String,
    at: Instant,
    read: Instant,
}

impl Collection {
    fn new(items: Vec<wire::Item>, sync_token: String) -> Self {
        let now = Instant::now();
        let mut new = Self { added: HashMap::new(), uris: Vec::new(), sync_token, at: now, read: now };
        new.take(items);
        new
    }

    fn take(&mut self, items: Vec<wire::Item>) {
        for item in items {
            if item.removed {
                self.added.remove(&item.uri);
                self.uris.retain(|uri| *uri != item.uri);
            } else if !item.uri.is_empty() && self.added.insert(item.uri.clone(), item.added_at).is_none() {
                self.uris.push(item.uri);
            }
        }
        // Entries added in the same second stay in the order Spotify gave them.
        let added = &self.added;
        self.uris.sort_by_key(|uri| std::cmp::Reverse(added.get(uri)));
    }
}

fn now_in_seconds() -> i32 {
    SystemTime::now().duration_since(UNIX_EPOCH).ok().and_then(|since| since.as_secs().try_into().ok()).unwrap_or(0)
}

impl Account {
    /// What this app just set for a track, as long as Spotify may not know it yet.
    fn just_set(&self, uri: &str) -> Option<bool> {
        lock(&self.just_set).get(uri).filter(|(_, at)| at.elapsed() <= SETTLE).map(|(liked, _)| *liked)
    }

    fn remember(&self, uris: &[String], liked: bool) {
        let mut set = lock(&self.just_set);
        set.retain(|_, (_, at)| at.elapsed() <= SETTLE);
        set.extend(uris.iter().map(|uri| (uri.clone(), (liked, Instant::now()))));
    }

    /// The liked songs, newest first, with what this app just changed about them.
    fn songs(&self, collection: &Collection) -> Vec<String> {
        let mut new: Vec<_> = lock(&self.just_set).iter().filter(|(uri, (liked, at))| *liked && at.elapsed() <= SETTLE && !collection.added.contains_key(*uri)).map(|(uri, (_, at))| (*at, uri.clone())).collect();
        new.sort_by(|a, b| b.cmp(a));
        let known = collection.uris.iter().filter(|uri| self.just_set(uri) != Some(false)).cloned();
        new.into_iter().map(|(_, uri)| uri).chain(known).filter(|uri| ids::is_track(uri)).collect()
    }
}

/// Something that no other change is called.
fn change_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let random = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    format!("{:016x}", random())
}

impl Catalog {
    async fn ask_collection(&self, what: &str, body: Vec<u8>, again: Again) -> Tried<bytes::Bytes> {
        let target = Target::Spclient(format!("/collection/v2/{what}"));
        let ask = Ask { method: Method::POST, target, headers: vec![("content-type", wire::KIND.into()), ("accept", wire::KIND.into())], body };
        Ok(self.ask.get(ask, again).await?.body)
    }

    /// Reads a whole collection.
    pub(super) async fn read_collection(&self, set: &str) -> Tried<Collection> {
        let username = self.ask.username().await?;
        let (mut items, mut from, mut sync_token) = (Vec::new(), String::new(), String::new());
        for _ in 0..MOST_PAGES {
            let page = wire::read_page(&self.ask_collection("paging", wire::page(&username, set, &from, AT_A_TIME)?, Again::Always).await?)?;
            if sync_token.is_empty() {
                // Of the first page, so that what changes while the others are read is not missed.
                sync_token = page.sync_token;
            }
            items.extend(page.items);
            if page.next.is_empty() || page.next == from {
                return Ok(Collection::new(items, sync_token));
            }
            from = page.next;
        }
        Ok(Collection::new(items, sync_token))
    }

    /// The liked songs and saved albums. Read once, then kept up to date.
    pub(super) async fn collection(&self, account: &Account) -> Tried<Arc<Collection>> {
        let mut kept = account.liked.lock().await;
        if let Some(have) = kept.as_ref() {
            if have.at.elapsed() < FRESH_FOR {
                return Ok(have.clone());
            }
            match self.changes_since(have).await {
                Ok(changed) => return Ok(kept.insert(Arc::new(changed)).clone()),
                // Better a little late than reading thousands of entries every few seconds.
                Err(_) if have.read.elapsed() < WHOLE_FOR => return Ok(have.clone()),
                Err(_) => {}
            }
        }
        let read = Arc::new(self.read_collection(SONGS).await?);
        *kept = Some(read.clone());
        Ok(read)
    }

    async fn changes_since(&self, have: &Collection) -> Tried<Collection> {
        if have.sync_token.is_empty() {
            return Err(Fail::Impossible("no sync token"));
        }
        let username = self.ask.username().await?;
        let changes = wire::read_delta(&self.ask_collection("delta", wire::delta(&username, SONGS, &have.sync_token)?, Again::Always).await?)?;
        if !changes.possible {
            return Err(Fail::Unreadable("no changes"));
        }
        let mut now = have.clone();
        now.take(changes.items);
        now.at = Instant::now();
        if !changes.sync_token.is_empty() {
            now.sync_token = changes.sync_token;
        }
        Ok(now)
    }

    /// The address under which the player plays the liked songs.
    fn liked_context(&self) -> String {
        self.ask.web().username().map_or_else(|| LIKED_URI.into(), |name| format!("spotify:user:{}:collection", ids::encode(&name)))
    }

    pub(super) async fn liked_songs(&self, offset: usize) -> Result<TrackList> {
        let account = self.account();
        let mut ways = self.ask.ways("liked songs");
        let by_service = async {
            let songs = account.songs(&*self.collection(&account).await?);
            self.stretch_of(&account, songs, offset).await
        };
        let mut found = ways.took("service", by_service.await);
        if found.is_none() {
            found = ways.took("graphql", self.liked_by_gql(offset).await);
        }
        if found.is_none() {
            found = ways.took("context", self.liked_by_context(&account, offset).await);
        }
        let Some((tracks, covered, total)) = found else { return Err(ways.none(NO_ANSWER)) };
        let name = match self.ask.web().username() {
            Some(username) if offset == 0 => self.display_name(&account, &username).await,
            _ => None,
        };
        Ok(TrackList {
            uri: LIKED_URI.into(),
            context_uri: self.liked_context(),
            kind: EntityKind::Collection,
            name: map::LIKED_NAME.into(),
            subtitle: name.unwrap_or_default(),
            image: Some(map::liked_picture(300)),
            tracks,
            total,
            covered,
            editable: None,
        })
    }

    async fn stretch_of(&self, account: &Account, songs: Vec<String>, offset: usize) -> Tried<(Vec<Track>, usize, usize)> {
        let total = songs.len();
        let part: Vec<_> = songs.into_iter().skip(offset).take(PAGE).map(|uri| Entry { uri, uid: None }).collect();
        Ok((self.described(account, &part).await?, part.len(), total))
    }

    async fn liked_by_gql(&self, offset: usize) -> Tried<(Vec<Track>, usize, usize)> {
        let data = self.gql.query("fetchLibraryTracks", json!({ "offset": offset, "limit": PAGE })).await?;
        let list = &data["me"]["library"]["tracks"];
        let items = list["items"].as_array().ok_or(Fail::Unreadable("no list"))?;
        let track = |item: &Value| {
            // Here the uri stands beside the track and not in it.
            let mut track = item["track"]["data"].clone();
            if track["uri"].is_null() && track.is_object() {
                track["uri"] = item["track"]["_uri"].clone();
            }
            map::track_from_gql(&track, &Default::default(), None)
        };
        let total = list["totalCount"].as_u64().map_or(offset + items.len(), |total| total as usize);
        Ok((items.iter().filter_map(track).collect(), items.len(), total))
    }

    /// The liked songs as the player gets to know them when it plays them.
    async fn liked_by_context(&self, account: &Account, offset: usize) -> Tried<(Vec<Track>, usize, usize)> {
        let songs = self.context_tracks(&self.liked_context()).await?;
        self.stretch_of(account, songs, offset).await
    }

    /// The tracks of something that can be played, as far as the service names them at once.
    pub(super) async fn context_tracks(&self, context: &str) -> Tried<Vec<String>> {
        let context = self.ask.get_json(format!("/context-resolve/v1/{context}")).await?;
        let pages = context["pages"].as_array().ok_or(Fail::Unreadable("no pages"))?;
        let tracks = pages.iter().filter_map(|page| page["tracks"].as_array()).flatten();
        // A track of a search is followed by what was searched for.
        let uris = tracks.filter_map(|track| Some(track["uri"].as_str()?.split('?').next()?.to_string()));
        Ok(uris.filter(|uri| ids::is_track(uri)).collect())
    }

    /// Whether each of the tracks is among the liked songs.
    pub async fn liked(&self, uris: &[String]) -> Result<Vec<bool>> {
        let account = self.account();
        let ask: Vec<_> = uris.iter().filter(|uri| account.just_set(uri).is_none()).cloned().collect();
        let mut answers = HashMap::new();
        if !ask.is_empty() {
            let mut ways = self.ask.ways("liked lookup");
            let by_service = self.collection(&account).await.map(|songs| ask.iter().map(|uri| songs.added.contains_key(uri)).collect::<Vec<_>>());
            let mut saved = ways.took("service", by_service);
            if saved.is_none() {
                saved = ways.took("graphql", self.saved_by_gql(&ask).await);
            }
            let Some(saved) = saved else { return Err(ways.none(NOT_TOLD)) };
            answers.extend(ask.into_iter().zip(saved));
        }
        // What was set while Spotify was being asked counts for more as well.
        Ok(uris.iter().map(|uri| account.just_set(uri).or_else(|| answers.get(uri).copied()).unwrap_or(false)).collect())
    }

    async fn saved_by_gql(&self, uris: &[String]) -> Tried<Vec<bool>> {
        let data = self.gql.query("areEntitiesInLibrary", json!({ "uris": uris })).await?;
        let lookup = data["lookup"].as_array().ok_or(Fail::Unreadable("no lookup"))?;
        let saved: Option<Vec<_>> = lookup.iter().map(|entry| entry["data"]["saved"].as_bool()).collect();
        saved.filter(|saved| saved.len() == uris.len()).ok_or(Fail::Unreadable("lookup"))
    }

    pub async fn liked_add(&self, uris: &[String]) -> Result<()> {
        self.like(uris, true).await
    }

    pub async fn liked_remove(&self, uris: &[String]) -> Result<()> {
        self.like(uris, false).await
    }

    async fn like(&self, uris: &[String], liked: bool) -> Result<()> {
        if uris.is_empty() {
            return Ok(());
        }
        let account = self.account();
        let (what, operation) = if liked { ("liked add", "addToLibrary") } else { ("liked remove", "removeFromLibrary") };
        let mut ways = self.ask.ways(what);
        // Setting the same thing twice does no harm, so every way may be tried after any failure.
        let mut done = ways.took("service", self.write_collection(uris, liked).await);
        // The web player has called the variable by either name.
        for (way, variable) in [("graphql", "libraryItemUris"), ("graphql-v1", "uris")] {
            if done.is_none() {
                done = ways.took(way, self.gql.change(operation, json!({ variable: uris })).await);
            }
        }
        if done.is_none() {
            return Err(ways.none(super::changes::REFUSED));
        }
        account.remember(uris, liked);
        Ok(())
    }

    async fn write_collection(&self, uris: &[String], liked: bool) -> Tried<()> {
        let username = self.ask.username().await?;
        let added_at = if liked { now_in_seconds() } else { 0 };
        let mut seen = HashSet::new();
        let items: Vec<_> = uris.iter().filter(|uri| seen.insert(*uri)).map(|uri| wire::Item { uri: uri.clone(), added_at, removed: !liked }).collect();
        self.ask_collection("write", wire::change(&username, SONGS, &items, &change_id())?, Again::Always).await.map(drop)
    }
}

/// A collection service for tests, which keeps what is written to it.
#[cfg(test)]
pub mod fake {
    use super::*;
    use crate::web::testing::{answer, url, FakeWeb};
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct Kept {
        /// Newest last.
        pub items: Mutex<Vec<wire::Item>>,
        /// What was changed since the start; its length is the sync token.
        pub changes: Mutex<Vec<wire::Item>>,
    }

    impl Kept {
        pub fn change(&self, item: wire::Item) {
            self.changes.lock().unwrap().push(item.clone());
            let mut items = self.items.lock().unwrap();
            items.retain(|other| other.uri != item.uri);
            if !item.removed {
                items.push(item);
            }
        }
    }

    pub fn item(uri: &str, added_at: i32) -> wire::Item {
        wire::Item { uri: uri.into(), added_at, removed: false }
    }

    /// Hands out five entries at a time.
    pub fn keeps_collection(web: &FakeWeb, items: Vec<wire::Item>) -> Arc<Kept> {
        let kept = Arc::new(Kept { items: Mutex::new(items), ..Default::default() });
        let service = kept.clone();
        web.on(move |ask| {
            let what = url(ask).strip_prefix("/collection/v2/")?;
            let (texts, written) = wire::fake::request(&ask.body);
            let text = |field| texts.iter().find(|(number, _)| *number == field).map(|(_, text)| text.as_str()).unwrap_or_default();
            assert_eq!(text(1), "tester");
            let changes = service.changes.lock().unwrap().len();
            match what {
                "paging" if text(2) == SONGS => {
                    let items = service.items.lock().unwrap();
                    let from = text(3).parse().unwrap_or(0);
                    let next = if from + 5 < items.len() { (from + 5).to_string() } else { String::new() };
                    Some(answer(200, wire::fake::page_answer(&items[from.min(items.len())..items.len().min(from + 5)], &next, &changes.to_string())))
                }
                "delta" => {
                    let since: usize = text(3).parse().unwrap();
                    Some(answer(200, wire::fake::delta_answer(true, &service.changes.lock().unwrap()[since..], &changes.to_string())))
                }
                "write" => {
                    written.into_iter().for_each(|item| service.change(item));
                    Some(answer(200, ""))
                }
                _ => None,
            }
        });
        kept
    }
}

#[cfg(test)]
mod tests {
    use super::{fake::*, *};
    use crate::{
        catalog::{
            gql::fake::{asked, knows_operations, operation},
            metadata::fake::knows_tracks,
            testing::{catalog, gql_track, track},
        },
        web::testing::{answer, url, FakeWeb},
    };
    use tokio::time::advance;

    fn times(web: &FakeWeb, part: &str) -> usize {
        web.asked.lock().unwrap().iter().filter(|ask| url(ask).contains(part)).count()
    }

    fn uris(list: &TrackList) -> Vec<String> {
        list.tracks.iter().map(|track| track.uri.clone()).collect()
    }

    fn some_songs() -> Vec<wire::Item> {
        let mut items: Vec<_> = (1..=12).map(|n| item(&track(n), n as i32)).collect();
        items.push(item("spotify:album:0000000000000000000001", 50));
        items
    }

    #[tokio::test]
    async fn lists_the_liked_songs_newest_first() {
        let web = FakeWeb::new();
        keeps_collection(&web, some_songs());
        knows_tracks(&web, &[track(4)]);
        web.json("/user-profile-view/", json!({ "name": "Ich" }));
        let list = catalog(&web).playlist(LIKED_URI).await.unwrap();
        assert_eq!((list.uri.as_str(), list.context_uri.as_str(), list.kind), (LIKED_URI, "spotify:user:tester:collection", EntityKind::Collection));
        assert_eq!((list.name.as_str(), list.subtitle.as_str(), list.total, list.covered), ("Lieblingssongs", "Ich", 12, 12));
        assert_eq!(uris(&list), (1..=12).rev().filter(|n| *n != 4).map(track).collect::<Vec<_>>());
        assert_eq!(times(&web, "/paging"), 3);
    }

    #[tokio::test]
    async fn goes_on_from_where_it_was() {
        let web = FakeWeb::new();
        keeps_collection(&web, (1..=130).map(|n| item(&track(n), 7)).collect());
        knows_tracks(&web, &[]);
        let catalog = catalog(&web);
        assert_eq!(catalog.playlist(LIKED_URI).await.unwrap().covered, 100);
        let rest = catalog.more_tracks(LIKED_URI, 100).await.unwrap();
        // All added in the same second: they stay in Spotify's order.
        assert_eq!((rest.covered, rest.tracks[0].uri.clone()), (30, track(101)));
        assert_eq!(times(&web, "/paging"), 26);
    }

    #[tokio::test(start_paused = true)]
    async fn asks_only_for_what_has_changed() {
        let web = FakeWeb::new();
        let kept = keeps_collection(&web, some_songs());
        let catalog = catalog(&web);
        assert_eq!(catalog.liked(&[track(3), track(99)]).await, Ok(vec![true, false]));
        kept.change(item(&track(99), 60));
        kept.change(wire::Item { removed: true, ..item(&track(3), 0) });
        // Just asked, so what is known will do.
        assert_eq!(catalog.liked(&[track(3), track(99)]).await, Ok(vec![true, false]));
        advance(Duration::from_secs(16)).await;
        assert_eq!(catalog.liked(&[track(3), track(99), track(5)]).await, Ok(vec![false, true, true]));
        assert_eq!((times(&web, "/paging"), times(&web, "/delta")), (3, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn reads_everything_again_now_and_then_if_changes_are_not_told() {
        let web = FakeWeb::new();
        web.on(|ask| url(ask).ends_with("/delta").then(|| answer(404, "")));
        let kept = keeps_collection(&web, vec![item(&track(1), 1)]);
        let catalog = catalog(&web);
        assert_eq!(catalog.liked(&[track(2)]).await, Ok(vec![false]));
        kept.change(item(&track(2), 2));
        advance(Duration::from_secs(30)).await;
        assert_eq!(catalog.liked(&[track(2)]).await, Ok(vec![false]));
        advance(WHOLE_FOR).await;
        assert_eq!(catalog.liked(&[track(2)]).await, Ok(vec![true]));
    }

    #[tokio::test(start_paused = true)]
    async fn what_was_just_set_counts_until_spotify_knows_it() {
        let web = FakeWeb::new();
        // A service that takes changes and goes on as if nothing had happened.
        web.on(|ask| url(ask).ends_with("/write").then(|| answer(200, "")));
        keeps_collection(&web, some_songs());
        knows_tracks(&web, &[]);
        let catalog = catalog(&web);
        catalog.liked_add(&[track(99)]).await.unwrap();
        catalog.liked_remove(&[track(12)]).await.unwrap();
        assert_eq!(catalog.liked(&[track(99), track(12)]).await, Ok(vec![true, false]));
        let list = catalog.playlist(LIKED_URI).await.unwrap();
        assert_eq!((list.total, uris(&list)[..2].to_vec()), (12, vec![track(99), track(11)]));
        advance(Duration::from_secs(21)).await;
        assert_eq!(catalog.liked(&[track(99), track(12)]).await, Ok(vec![false, true]));
    }

    #[tokio::test]
    async fn writes_changes_to_the_collection() {
        let web = FakeWeb::new();
        let kept = keeps_collection(&web, some_songs());
        let catalog = catalog(&web);
        catalog.liked_add(&[track(50), track(50)]).await.unwrap();
        catalog.liked_remove(&[track(1)]).await.unwrap();
        assert_eq!(catalog.liked_add(&[]).await, Ok(()));
        let changes = kept.changes.lock().unwrap();
        assert_eq!(changes.len(), 2);
        assert!(changes[0].uri == track(50) && changes[0].added_at > 1_600_000_000 && !changes[0].removed);
        assert!(changes[1].uri == track(1) && changes[1].removed);
    }

    #[tokio::test]
    async fn graphql_takes_over_for_looking_up_and_changing() {
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "areEntitiesInLibrary", |variables| {
            let saved = |uri: &Value| json!({ "data": { "saved": *uri == json!(track(1)) } });
            json!({ "lookup": variables["uris"].as_array().unwrap().iter().map(saved).collect::<Vec<_>>() })
        });
        // Only knows the older name of the variable.
        web.on(|ask| {
            let (_, variables) = asked(ask).filter(|(name, _)| name == "addToLibrary")?;
            Some(if variables["uris"].is_array() { answer(200, r#"{"data":{}}"#) } else { answer(400, "") })
        });
        let catalog = catalog(&web);
        assert_eq!(catalog.liked(&[track(1), track(2)]).await, Ok(vec![true, false]));
        catalog.liked_add(&[track(2)]).await.unwrap();
        assert_eq!(catalog.liked(&[track(1), track(2)]).await, Ok(vec![true, true]));
        assert_eq!(catalog.liked_remove(&[track(2)]).await, Err(super::super::changes::REFUSED.into()));
    }

    #[tokio::test]
    async fn an_answer_that_does_not_fit_the_question_is_none() {
        for lookup in [json!([]), json!([{ "data": {} }, { "data": { "saved": true } }]), json!("x")] {
            let web = FakeWeb::new();
            knows_operations(&web);
            operation(&web, "areEntitiesInLibrary", move |_| json!({ "lookup": lookup }));
            assert_eq!(catalog(&web).liked(&[track(1), track(2)]).await, Err(NOT_TOLD.into()));
        }
    }

    #[tokio::test]
    async fn other_ways_to_the_list() {
        let web = FakeWeb::new();
        let tracks: Vec<_> = (1..=120).map(|n| json!({ "uri": track(n), "uid": "" })).collect();
        web.json("/context-resolve/v1/spotify:user:tester:collection", json!({ "pages": [{ "tracks": tracks }, { "page_url": "hm://x" }] }));
        knows_tracks(&web, &[]);
        let list = catalog(&web).more_tracks(LIKED_URI, 100).await.unwrap();
        assert_eq!((list.covered, list.tracks[0].uri.clone()), (20, track(101)));

        knows_operations(&web);
        operation(&web, "fetchLibraryTracks", |variables| {
            assert_eq!(variables["offset"], 0);
            let mut data = gql_track("x");
            data.as_object_mut().unwrap().remove("uri");
            json!({ "me": { "library": { "tracks": { "totalCount": 7, "items": [{ "track": { "_uri": track(3), "data": data } }, {}] } } } })
        });
        let list = catalog(&web).playlist(LIKED_URI).await.unwrap();
        assert_eq!((list.total, list.covered, uris(&list)), (7, 2, vec![track(3)]));
    }

    #[tokio::test]
    async fn the_next_account_sees_nothing_of_this_one() {
        let web = FakeWeb::new();
        keeps_collection(&web, some_songs());
        let catalog = catalog(&web);
        catalog.liked_add(&[track(99)]).await.unwrap();
        assert!(catalog.liked(&[track(99)]).await.unwrap()[0]);
        let before = times(&web, "/paging");
        catalog.forget();
        catalog.liked(&[track(99)]).await.unwrap();
        assert!(times(&web, "/paging") > before);
    }
}
