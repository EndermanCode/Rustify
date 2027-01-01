//! What can be looked up and changed at Spotify apart from playback: search, library, lists, lyrics,
//! clips, liked songs, playlists and Jams. Asks through `Web` only.
//!
//! There is no page here to learn from, so for everything that matters there are two ways to ask: the
//! services librespot uses as well ("service"), and the web player's GraphQL operations ("graphql").
//! Whichever is the surer one goes first, the other takes over if it fails.

mod ask;
mod changes;
mod gql;
pub(crate) mod ids;
mod jam;
mod library;
mod liked;
mod lists;
pub mod map;
mod membership;
mod metadata;
mod scripts;
mod search;
mod sheet;
#[cfg(test)]
mod testing;
mod wire;

use crate::{protocol::*, web::Web};
use ask::Asker;
use gql::Gql;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};
use tokio::time::Instant;

type Result<T> = std::result::Result<T, String>;

/// Writes a line for the diagnosis log: what happened, and details without anything personal in them.
pub type Report = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

/// How many entries of a list are loaded at a time.
const PAGE: usize = 100;
/// How many requests for the same thing are under way at once.
const AT_ONCE: usize = 3;

pub struct Catalog {
    ask: Arc<Asker>,
    gql: Gql,
    account: Mutex<Arc<Account>>,
}

/// Everything known of the account that is logged in. Logging out puts an empty one in its place; what
/// is still under way then finishes with the old one, and nobody sees it.
#[derive(Default)]
struct Account {
    tracks: Mutex<metadata::Known>,
    /// What people call themselves, by the name of their account.
    names: Mutex<HashMap<String, String>>,
    /// Clips already looked up; none means the track has none.
    clips: Mutex<HashMap<String, Option<String>>>,
    liked: tokio::sync::Mutex<Option<Arc<liked::Collection>>>,
    /// What this app itself just changed, which Spotify's answers may take a moment to reflect.
    just_set: Mutex<HashMap<String, (bool, Instant)>>,
    members: membership::Members,
    /// The Jam as last heard of; leaving needs to know which it is and whose.
    jam: Mutex<Option<Jam>>,
}

/// A lock whose holder panicked is taken all the same: nothing here is left half done.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Catalog {
    pub fn new(web: Arc<dyn Web>, report: Report) -> Self {
        Self::with_cache_dir(web, report, None)
    }

    /// Like `new`, but keeps in `cache_dir` what identifies Spotify's GraphQL operations, so that the next
    /// start need not read it out of the web player's scripts again. It is the same for everyone.
    pub fn with_cache_dir(web: Arc<dyn Web>, report: Report, cache_dir: Option<PathBuf>) -> Self {
        let ask = Arc::new(Asker::new(web, report));
        Self { gql: Gql::new(ask.clone(), cache_dir), ask, account: Mutex::default() }
    }

    /// Forgets everything that belongs to the account; called at logout.
    pub fn forget(&self) {
        *lock(&self.account) = Arc::default();
    }

    /// Finds out ahead of time what the first search needs, which takes some megabytes of scripts. Need not
    /// be called; worth it once the login stands and nothing else is going on.
    pub async fn prepare(&self) {
        self.gql.prepare().await;
    }

    fn account(&self) -> Arc<Account> {
        lock(&self.account).clone()
    }
}

#[cfg(test)]
mod tests {
    use super::{testing::*, *};
    use crate::web::{
        testing::{answer, url, FakeWeb},
        Target,
    };

    /// The shell answers the UI from tasks of its own, so every question has to be able to move there.
    #[test]
    fn questions_can_be_asked_from_any_task() {
        fn sendable<T: Send>(_: T) {}
        let catalog = catalog(&FakeWeb::new());
        let (uri, uris) = (track(1), [track(1)]);
        sendable(catalog.search(&uri));
        sendable(catalog.library());
        sendable(catalog.playlist(&uri));
        sendable(catalog.album(&uri));
        sendable(catalog.more_tracks(&uri, 0));
        sendable(catalog.artist(&uri));
        sendable(catalog.lyrics(&uri));
        sendable(catalog.clip(&uri));
        sendable(catalog.tracks(&uris));
        sendable(catalog.playlist_add(&uri, &uris));
        sendable(catalog.playlist_remove(&uri, &[]));
        sendable(catalog.liked_add(&uris));
        sendable(catalog.liked_remove(&uris));
        sendable(catalog.liked(&uris));
        sendable(catalog.containing(&uri, &uris));
        sendable(catalog.jam());
        sendable(catalog.jam_start());
        sendable(catalog.jam_join(&uri));
        sendable(catalog.jam_leave());
        sendable(catalog.prepare());
    }

    /// Whatever Spotify answers, and with whatever status: an error at worst, and never a panic.
    #[tokio::test(start_paused = true)]
    async fn no_answer_makes_it_fall_over() {
        let bodies: [&'static [u8]; 9] = [b"", b"null", b"[]", b"{}", b"\"x\"", b"{\"data\":[]}", b"{\"data\":{\"lookup\":{}},\"errors\":5}", b"\x0a\xff\xff\xff\xff\xff\xff\xff\xff\x7f", &[0xff; 64]];
        let (playlist, album, artist) = ("spotify:playlist:aaa", "spotify:album:0000000000000000000001", "spotify:artist:0000000000000000000001");
        for status in [200, 403, 500] {
            for body in bodies {
                let web = FakeWeb::new();
                gql::fake::knows_operations(&web);
                web.on(move |_| Some(answer(status, body)));
                let catalog = catalog(&web);
                let item = PlaylistItem { uri: track(1), uid: Some("01".into()) };
                let _ = catalog.search("x").await;
                let _ = catalog.library().await;
                let _ = (catalog.playlist(playlist).await, catalog.playlist(LIKED_URI).await, catalog.album(album).await, catalog.artist(artist).await);
                let _ = (catalog.more_tracks(playlist, 100).await, catalog.more_tracks(LIKED_URI, 100).await, catalog.more_tracks(album, 100).await);
                let _ = (catalog.lyrics(&track(1)).await, catalog.clip(&track(1)).await, catalog.tracks(&[track(1)]).await);
                let _ = (catalog.playlist_add(playlist, &[track(1)]).await, catalog.playlist_remove(playlist, &[item]).await);
                let _ = (catalog.liked_add(&[track(1)]).await, catalog.liked_remove(&[track(1)]).await, catalog.liked(&[track(2)]).await);
                let _ = catalog.containing(&track(1), &[playlist.into()]).await;
                let _ = (catalog.jam().await, catalog.jam_start().await, catalog.jam_join("token1").await, catalog.jam_leave().await);
                // And wherever it asked: never Spotify's public Web API, and with the login only its GraphQL.
                for ask in web.asked.lock().unwrap().iter() {
                    assert!(!url(ask).contains("api.spotify.com"));
                    assert!(!matches!(&ask.target, Target::Signed(url) if !url.starts_with("https://api-partner.spotify.com/pathfinder/")));
                    assert!(!matches!(&ask.target, Target::Spclient(path) if !path.starts_with('/')));
                }
            }
        }
    }
}
