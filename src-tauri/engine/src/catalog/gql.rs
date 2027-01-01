//! Spotify's GraphQL interface, as its web player uses it. Operations are "persisted queries": a request
//! names one and gives the hash of its text, which is read out of the web player's scripts.
//!
//! The variables of the operations are written down from what the web player's scripts send. One that
//! Spotify requires and does not get makes it refuse the whole question.

use super::{
    ask::{Again, Asker, Fail},
    lock, scripts,
};
use crate::web::{Ask, Target};
use futures_util::{stream, StreamExt};
use http::Method;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::{timeout, Instant};

const ADDRESS: &str = "https://api-partner.spotify.com/pathfinder/v2/query";
const CACHE_FILE: &str = "spotify-operations.json";
/// What the app asks for. Everything else in the scripts is passed over.
const OPERATIONS: [&str; 13] = [
    "searchTopResultsList",
    "searchTracks",
    "libraryV3",
    "queryArtistOverview",
    "getAlbum",
    "fetchPlaylist",
    "fetchLibraryTracks",
    "areEntitiesInLibrary",
    "addToLibrary",
    "removeFromLibrary",
    "addToPlaylist",
    "removeFromPlaylist",
    "canvas",
];
/// A page read more recently than this is not read again.
const PAGE_FOR: Duration = Duration::from_secs(5 * 60);
/// The same for a page that could not be read.
const FAILED_FOR: Duration = Duration::from_secs(30);
/// At most this many scripts of the page itself, and this many further pieces, are read.
const PAGE_SCRIPTS: usize = 12;
const MOST_CHUNKS: usize = 60;
/// How many pieces the search for one operation may take; the next search goes on from there.
const CHUNKS_AT_A_TIME: usize = 20;
const CHUNKS_AT_ONCE: usize = 4;
/// How long a question waits for the scripts to be read.
const SEARCH_FOR: Duration = Duration::from_secs(8);
/// Spotify's largest script has a few megabytes.
const LARGEST: usize = 20 << 20;

/// How far the scripts have been read.
#[derive(Default)]
struct Scan {
    page: Option<(Instant, bool)>,
    seen: HashSet<String>,
    /// Pieces that have not been looked at yet.
    chunks: Vec<scripts::Chunk>,
    chunks_read: usize,
}

/// What is known of the operations, and how more is found out.
struct Operations {
    ask: Arc<Asker>,
    hashes: Mutex<HashMap<String, String>>,
    scan: tokio::sync::Mutex<Scan>,
    cache: Option<PathBuf>,
}

pub struct Gql {
    ask: Arc<Asker>,
    operations: Arc<Operations>,
}

impl Gql {
    pub fn new(ask: Arc<Asker>, cache_dir: Option<PathBuf>) -> Self {
        let cache = cache_dir.map(|dir| dir.join(CACHE_FILE));
        let kept = cache.as_ref().and_then(|path| std::fs::read_to_string(path).ok()).map(|text| scripts::kept(&text)).unwrap_or_default();
        Self { operations: Arc::new(Operations { ask: ask.clone(), hashes: Mutex::new(kept), scan: Default::default(), cache }), ask }
    }

    /// The hash of an operation, other than `not`. The scripts are read in the background: on a slow line
    /// that outlasts the question, and the next one is glad of it.
    async fn hash(&self, operation: &'static str, not: Option<String>) -> Result<String, Fail> {
        if let Some(hash) = self.operations.known(operation, not.as_deref()) {
            return Ok(hash);
        }
        let operations = self.operations.clone();
        let search = tokio::spawn(async move { operations.hash(operation, not.as_deref()).await });
        match timeout(SEARCH_FOR, search).await {
            Ok(found) => found.ok().flatten().ok_or(Fail::Impossible("operation unknown")),
            Err(_) => Err(Fail::Impossible("still looking for the operation")),
        }
    }

    /// Looks up whatever is still unknown.
    pub async fn prepare(&self) {
        if self.ask.username().await.is_err() {
            return;
        }
        for operation in OPERATIONS {
            self.operations.hash(operation, None).await;
        }
    }

    /// Asks something; gives the `data` of the answer.
    pub async fn query(&self, operation: &'static str, variables: Value) -> Result<Value, Fail> {
        let answer = self.run(operation, variables, Again::Always).await?;
        match answer {
            Value::Object(mut answer) => match answer.remove("data") {
                Some(data) if !data.is_null() => Ok(data),
                _ => Err(refusal(&Value::Object(answer)).unwrap_or(Fail::Unreadable("no data"))),
            },
            _ => Err(Fail::Unreadable("no data")),
        }
    }

    /// Changes something. Unlike with a question, an error beside an answer means that it did not work.
    pub async fn change(&self, operation: &'static str, variables: Value) -> Result<(), Fail> {
        let answer = self.run(operation, variables, Again::IfRefused).await?;
        refusal(&answer).map_or(Ok(()), Err)
    }

    async fn run(&self, operation: &'static str, variables: Value, again: Again) -> Result<Value, Fail> {
        // The scripts are public, but without a login there would be nobody to ask in the name of.
        self.ask.username().await?;
        let hash = self.hash(operation, None).await?;
        match self.request(operation, &variables, &hash, again).await {
            // Spotify's web player has moved on. Its scripts say what to ask for now.
            Err(fail) if fail == outdated() => match self.hash(operation, Some(hash)).await {
                Ok(hash) => self.request(operation, &variables, &hash, again).await,
                Err(_) => Err(fail),
            },
            done => done,
        }
    }

    async fn request(&self, operation: &str, variables: &Value, hash: &str, again: Again) -> Result<Value, Fail> {
        let body = json!({ "operationName": operation, "variables": variables, "extensions": { "persistedQuery": { "version": 1, "sha256Hash": hash } } });
        let ask = Ask::json(Method::POST, Target::Signed(ADDRESS.into()), &body).header("app-platform", "WebPlayer").header("accept-language", "de");
        let answer = self.ask.send(ask, again).await?;
        // Said with "fine" as well as with "bad request".
        if answer.body.len() < 4096 && String::from_utf8_lossy(&answer.body).to_ascii_lowercase().contains("persistedquerynotfound") {
            return Err(outdated());
        }
        if !answer.ok() {
            return Err(Fail::Status(answer.status));
        }
        answer.json().map_err(|_| Fail::Unreadable("json"))
    }
}

impl Operations {
    fn known(&self, operation: &str, not: Option<&str>) -> Option<String> {
        lock(&self.hashes).get(operation).filter(|hash| Some(hash.as_str()) != not).cloned()
    }

    /// The hash of an operation, other than `not`, which Spotify no longer knows.
    async fn hash(&self, operation: &str, not: Option<&str>) -> Option<String> {
        if let Some(hash) = self.known(operation, not) {
            return Some(hash);
        }
        let mut scan = self.scan.lock().await;
        // Somebody else may have found it in the meantime.
        if let Some(hash) = self.known(operation, not) {
            return Some(hash);
        }
        let before = lock(&self.hashes).clone();
        let fresh = scan.page.is_some_and(|(at, worked)| at.elapsed() < if worked { PAGE_FOR } else { FAILED_FOR });
        if !fresh {
            self.read_page(&mut scan).await;
        }
        let mut left = CHUNKS_AT_A_TIME;
        while self.known(operation, not).is_none() && left > 0 && scan.chunks_read < MOST_CHUNKS && !scan.chunks.is_empty() {
            scan.chunks.sort_by_key(|chunk| scripts::lateness(chunk, operation));
            let some = CHUNKS_AT_ONCE.min(left).min(scan.chunks.len());
            let next: Vec<_> = scan.chunks[..some].iter().map(|chunk| chunk.url.clone()).collect();
            self.read_scripts(&mut scan, next.clone()).await;
            // Only now: should nobody wait for the answer any longer, the search ends in the middle of this.
            scan.chunks.retain(|chunk| !next.contains(&chunk.url));
            (left, scan.chunks_read) = (left - some, scan.chunks_read + some);
        }
        let found = self.known(operation, not);
        let now = lock(&self.hashes).clone();
        if now != before {
            self.keep(&now);
        }
        if !fresh || left < CHUNKS_AT_A_TIME {
            let missing: Vec<_> = OPERATIONS.iter().filter(|name| !now.contains_key(**name)).collect();
            self.ask.report("operations", json!({ "wanted": operation, "found": found.is_some(), "scripts": scan.seen.len(), "missing": missing }));
        }
        found
    }

    async fn read_page(&self, scan: &mut Scan) {
        let page = self.ask.get(Ask::get(Target::Public(scripts::PAGE.into())).header("accept", "text/html"), Again::Always).await;
        let urls = page.as_ref().map(|page| scripts::in_page(&String::from_utf8_lossy(&page.body))).unwrap_or_default();
        let worked = !urls.is_empty();
        if let Err(fail) = page {
            self.ask.report("operations: no page", json!({ "why": fail.to_string() }));
        }
        let fresh: Vec<_> = urls.into_iter().filter(|url| !scan.seen.contains(url)).take(PAGE_SCRIPTS).collect();
        if !fresh.is_empty() {
            // The pieces of the web player as it was before are of no use any more.
            scan.chunks.clear();
            scan.chunks_read = 0;
            self.read_scripts(scan, fresh).await;
        }
        scan.page = Some((Instant::now(), worked));
    }

    /// Reads scripts, each only once: their names change with their content.
    async fn read_scripts(&self, scan: &mut Scan, urls: Vec<String>) {
        let read = |url: String| async move {
            let answer = self.ask.get(Ask::get(Target::Public(url.clone())), Again::Always).await;
            (url, answer)
        };
        let mut reading = stream::iter(urls).map(read).buffer_unordered(CHUNKS_AT_ONCE);
        while let Some((url, answer)) = reading.next().await {
            // One that cannot be read simply contributes nothing, and may be tried another time.
            let Ok(answer) = answer else { continue };
            scan.seen.insert(url.clone());
            if answer.body.len() > LARGEST {
                continue;
            }
            let script = String::from_utf8_lossy(&answer.body);
            let wanted = scripts::operations(&script).filter(|(name, _)| OPERATIONS.contains(&name.as_str()));
            lock(&self.hashes).extend(wanted);
            let more = scripts::chunks(&script, &url).into_iter().filter(|chunk| !scan.seen.contains(&chunk.url) && !scan.chunks.contains(chunk));
            let more: Vec<_> = more.collect();
            scan.chunks.extend(more);
        }
    }

    fn keep(&self, hashes: &HashMap<String, String>) {
        let Some(path) = &self.cache else { return };
        // Not being able to keep them only costs time at the next start.
        let _ = path.parent().map(std::fs::create_dir_all);
        let _ = serde_json::to_vec(hashes).map(|text| std::fs::write(path, text));
    }
}

fn outdated() -> Fail {
    Fail::Rejected("PersistedQueryNotFound".into())
}

/// What Spotify says went wrong. Only a single word is repeated, which names a kind of error; anything
/// longer might hold what was asked for.
fn refusal(answer: &Value) -> Option<Fail> {
    let first = answer["errors"].as_array()?.first()?;
    let words = [&first["extensions"]["code"], &first["extensions"]["classification"], &first["message"]];
    let word = words.iter().filter_map(|word| word.as_str()).find(|word| word.len() <= 60 && word.bytes().all(|char| char.is_ascii_alphabetic() || char == b'_'));
    Some(Fail::Rejected(word.unwrap_or("error").into()))
}

/// The variables of a question about a stretch of a list or album.
pub fn stretch(uri: &str, offset: usize, limit: usize) -> Value {
    json!({ "uri": uri, "offset": offset, "limit": limit, "locale": "", "enableWatchFeedEntrypoint": false, "includeEpisodeContentRatingsV2": false })
}


/// A web player and a GraphQL interface for tests.
#[cfg(test)]
pub mod fake {
    use super::*;
    use crate::{
        catalog::testing::HASH,
        web::testing::{answer, url, FakeWeb},
    };

    /// Answers with a web player whose script defines all operations.
    pub fn knows_operations(web: &FakeWeb) {
        let script: String = OPERATIONS.iter().map(|name| format!(r#"x.l("{name}","query","{HASH}",null),"#)).collect();
        web.on(|ask| (url(ask) == scripts::PAGE).then(|| answer(200, r#"<script src="https://open.spotifycdn.com/main.js"></script>"#)));
        web.on(move |ask| (url(ask) == "https://open.spotifycdn.com/main.js").then(|| answer(200, script.clone())));
    }

    /// What a GraphQL request asks for.
    pub fn asked(ask: &Ask) -> Option<(String, Value)> {
        if ask.target != Target::Signed(ADDRESS.into()) {
            return None;
        }
        let body: Value = serde_json::from_slice(&ask.body).ok()?;
        Some((body["operationName"].as_str()?.into(), body["variables"].clone()))
    }

    /// Answers one operation with the `data` that `reply` makes of its variables.
    pub fn operation(web: &FakeWeb, name: &'static str, reply: impl Fn(&Value) -> Value + Send + Sync + 'static) {
        web.on(move |ask| {
            let (operation, variables) = asked(ask)?;
            (operation == name).then(|| answer(200, json!({ "data": reply(&variables) }).to_string()))
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{fake::*, *};
    use crate::{
        catalog::testing::{log, silent, HASH},
        web::testing::{answer, url, FakeWeb},
    };
    use std::sync::atomic::{AtomicU32, Ordering};

    fn gql(web: &Arc<FakeWeb>, cache: Option<PathBuf>) -> Gql {
        Gql::new(Arc::new(Asker::new(web.clone(), silent())), cache)
    }

    fn times(web: &FakeWeb, part: &str) -> usize {
        web.asked.lock().unwrap().iter().filter(|ask| url(ask).contains(part)).count()
    }

    /// Against the web player as it is today, without an account:
    /// `cargo test -p rustify-engine -- --ignored --nocapture todays_web_player`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "asks Spotify"]
    async fn finds_every_operation_in_todays_web_player() {
        let report: crate::catalog::Report = Arc::new(|step, detail| println!("{step} {detail}"));
        let operations = Operations {
            ask: Arc::new(Asker::new(Arc::new(crate::web::SpotifyWeb::default()), report)),
            hashes: Default::default(),
            scan: Default::default(),
            cache: None,
        };
        let mut missing = Vec::new();
        for name in OPERATIONS {
            if operations.hash(name, None).await.is_none() {
                missing.push(name);
            }
        }
        assert!(missing.is_empty(), "not found: {missing:?}");
    }

    #[tokio::test]
    async fn asks_by_the_hash_from_the_scripts() {
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "getAlbum", |variables| variables.clone());
        let gql = gql(&web, None);
        assert_eq!(gql.query("getAlbum", json!({ "uri": "u" })).await, Ok(json!({ "uri": "u" })));
        gql.query("getAlbum", json!({})).await.unwrap();
        // The scripts are read once.
        assert_eq!((times(&web, "main.js"), times(&web, "pathfinder")), (1, 2));
        let asked = web.asked.lock().unwrap();
        let body: Value = serde_json::from_slice(&asked.last().unwrap().body).unwrap();
        assert_eq!(body["extensions"], json!({ "persistedQuery": { "version": 1, "sha256Hash": HASH } }));
        // Spotify is told who asks at its own interface and nowhere else.
        for ask in asked.iter() {
            assert_eq!(matches!(ask.target, Target::Public(_)), !url(ask).contains("pathfinder"));
        }
    }

    #[tokio::test]
    async fn follows_the_pieces_of_the_web_player() {
        let web = FakeWeb::new();
        let names: String = (0..90).map(|n| format!(r#"{n}:"piece-{n}","#)).collect();
        let hashes: String = (0..90).map(|n| format!(r#"{n}:"{n:08}","#)).collect();
        let main = format!(r#"u=e=>({{{names}91:"xpui-routes-album"}}[e]||e)+"."+{{{hashes}91:"abcdef01"}}[e]+".js""#);
        web.on(|ask| (url(ask) == scripts::PAGE).then(|| answer(200, r#"<script src="https://open.spotifycdn.com/w/main.js"></script>"#)));
        web.on(move |ask| url(ask).ends_with("/main.js").then(|| answer(200, main.clone())));
        web.on(|ask| url(ask).ends_with("/w/xpui-routes-album.abcdef01.js").then(|| answer(200, format!(r#"("getAlbum","query","{HASH}")"#))));
        operation(&web, "getAlbum", |_| json!({}));
        let gql = gql(&web, None);
        assert!(gql.query("getAlbum", json!({})).await.is_ok());
        // The likely piece came with the first few.
        assert!(times(&web, "/w/") <= 1 + CHUNKS_AT_ONCE);
        // One that is nowhere is looked for, but not without end, and nothing is read twice.
        assert_eq!(gql.query("searchTracks", json!({})).await, Err(Fail::Impossible("operation unknown")));
        gql.prepare().await;
        gql.prepare().await;
        assert!(times(&web, "/w/") <= 1 + MOST_CHUNKS);
        assert_eq!((times(&web, "/main.js"), times(&web, scripts::PAGE)), (1, 1));
    }

    #[tokio::test]
    async fn learns_the_operations_anew_when_spotify_has_forgotten_them() {
        for status in [200, 400] {
            let web = FakeWeb::new();
            let new = "b".repeat(64);
            let script = format!(r#"("getAlbum","query","{new}")"#);
            web.on(|ask| (url(ask) == scripts::PAGE).then(|| answer(200, r#"<script src="https://open.spotifycdn.com/new.js"></script>"#)));
            web.on(move |ask| url(ask).ends_with("/new.js").then(|| answer(200, script.clone())));
            web.on(move |ask| {
                asked(ask)?;
                let known = String::from_utf8_lossy(&ask.body).contains(&new);
                Some(if known { answer(200, r#"{"data":{"ok":true}}"#) } else { answer(status, r#"{"errors":[{"message":"PersistedQueryNotFound"}]}"#) })
            });
            let gql = gql(&web, None);
            // As if kept from an earlier start.
            lock(&gql.operations.hashes).insert("getAlbum".into(), HASH.into());
            assert_eq!(gql.query("getAlbum", json!({})).await, Ok(json!({ "ok": true })));
            assert_eq!(times(&web, "pathfinder"), 2);
        }
    }

    #[tokio::test]
    async fn gives_up_if_the_scripts_know_nothing_newer() {
        let web = FakeWeb::new();
        knows_operations(&web);
        web.on(|ask| asked(ask).map(|_| answer(200, r#"{"errors":[{"message":"PersistedQueryNotFound"}]}"#)));
        let gql = gql(&web, None);
        for _ in 0..3 {
            assert_eq!(gql.query("getAlbum", json!({})).await, Err(outdated()));
        }
        assert_eq!((times(&web, "pathfinder"), times(&web, scripts::PAGE)), (3, 1));
    }

    #[tokio::test]
    async fn keeps_what_it_learnt_for_the_next_start() {
        let dir = std::env::temp_dir().join(format!("rustify-operations-{}", std::process::id()));
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "getAlbum", |_| json!({}));
        gql(&web, Some(dir.clone())).query("getAlbum", json!({})).await.unwrap();
        gql(&web, Some(dir.clone())).query("getAlbum", json!({})).await.unwrap();
        assert_eq!(times(&web, "main.js"), 1);
        std::fs::write(dir.join(CACHE_FILE), "broken").unwrap();
        gql(&web, Some(dir.clone())).query("getAlbum", json!({})).await.unwrap();
        assert_eq!(times(&web, "main.js"), 2);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn says_what_kind_of_error_it_was_and_no_more() {
        let web = FakeWeb::new();
        knows_operations(&web);
        let n = AtomicU32::new(0);
        web.on(move |ask| {
            asked(ask)?;
            Some(answer(
                200,
                match n.fetch_add(1, Ordering::Relaxed) {
                    0 => r#"{"data":null,"errors":[{"message":"no such thing as spotify:user:somebody"}]}"#,
                    1 => r#"{"data":{},"errors":[{"message":"x y","extensions":{"code":"FORBIDDEN"}}]}"#,
                    2 => r#"{"data":null}"#,
                    _ => "<html>",
                },
            ))
        });
        let gql = gql(&web, None);
        assert_eq!(gql.query("getAlbum", json!({})).await, Err(Fail::Rejected("error".into())));
        assert_eq!(gql.change("addToLibrary", json!({})).await, Err(Fail::Rejected("FORBIDDEN".into())));
        assert_eq!(gql.query("getAlbum", json!({})).await, Err(Fail::Unreadable("no data")));
        assert_eq!(gql.query("getAlbum", json!({})).await, Err(Fail::Unreadable("json")));
    }

    #[tokio::test]
    async fn logs_what_it_looked_for() {
        let web = FakeWeb::new();
        let (report, lines) = log();
        let gql = Gql::new(Arc::new(Asker::new(web, report)), None);
        assert!(gql.query("getAlbum", json!({})).await.is_err());
        let lines = lines.lock().unwrap();
        assert_eq!(lines[0], ("operations: no page".into(), json!({ "why": "status 404" })));
        assert_eq!((&lines[1].1["wanted"], &lines[1].1["found"]), (&json!("getAlbum"), &json!(false)));
    }
}
