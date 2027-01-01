//! Which playlists already hold a track.
//!
//! Spotify has no question for that which is known to work here, so the playlists themselves are read, and
//! what was read is kept for a while.

use super::{ask::Fail, ids, lists::Entry, lock, Account, Catalog, Result, AT_ONCE, PAGE};
use crate::protocol::PlaylistItem;
use futures_util::{stream, StreamExt};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::Instant;

const KEEP: Duration = Duration::from_secs(10 * 60);
/// Longer playlists are left alone if that would take dozens of requests.
const LONGEST: usize = 3000;

/// Track uri to the uids of its entries; a track can be in a playlist more than once.
type Entries = HashMap<String, Vec<String>>;

/// Each playlist has a lock of its own, so that two who ask for the same one wait for one answer.
type Kept = Arc<tokio::sync::Mutex<Option<(Instant, Entries)>>>;

#[derive(Default)]
pub struct Members {
    playlists: Mutex<HashMap<String, Kept>>,
}

impl Members {
    fn of(&self, playlist_uri: &str) -> Kept {
        lock(&self.playlists).entry(playlist_uri.into()).or_default().clone()
    }

    /// Keeps what is known in step with a change this app made itself.
    pub async fn note_added(&self, playlist_uri: &str, track_uris: &[String]) {
        let kept = self.of(playlist_uri);
        let mut kept = kept.lock().await;
        // The new entries' uids are not known; the playlist is read again when one is needed. Or at once, if
        // the track was in there before: then one uid of several would be missing and nobody would notice.
        let Some((_, entries)) = kept.as_mut().filter(|(_, entries)| !track_uris.iter().any(|uri| entries.contains_key(uri))) else {
            *kept = None;
            return;
        };
        entries.extend(track_uris.iter().map(|uri| (uri.clone(), Vec::new())));
    }

    pub async fn note_removed(&self, playlist_uri: &str, items: &[PlaylistItem]) {
        if let Some((_, entries)) = self.of(playlist_uri).lock().await.as_mut() {
            for item in items {
                let left = entries.get_mut(&item.uri).filter(|_| item.uid.is_some());
                let empty = left.is_none_or(|uids| {
                    uids.retain(|uid| Some(uid) != item.uid.as_ref());
                    uids.is_empty()
                });
                if empty {
                    entries.remove(&item.uri);
                }
            }
        }
    }
}

fn add(entries: &mut Entries, new: impl IntoIterator<Item = Entry>) {
    for entry in new {
        entries.entry(entry.uri).or_default().extend(entry.uid);
    }
}

impl Catalog {
    /// Which of these playlists hold the track. One that could not be looked through is missing from the answer.
    pub async fn containing(&self, track_uri: &str, playlist_uris: &[String]) -> Result<BTreeMap<String, bool>> {
        let account = self.account();
        let account = &*account;
        let mut seen = HashSet::new();
        let asked: Vec<_> = playlist_uris.iter().filter(|uri| seen.insert(*uri)).cloned().collect();
        let check = |uri: String| async move {
            let holds = self.entries_of(account, &uri, |entries| entries.contains_key(track_uri)).await;
            holds.ok().map(|holds| (uri, holds))
        };
        Ok(stream::iter(asked).map(check).buffer_unordered(AT_ONCE).filter_map(|found| async { found }).collect().await)
    }

    /// The uids of a track's entries in a playlist; empty if they cannot be found out.
    pub(super) async fn uids_of(&self, account: &Account, playlist_uri: &str, track_uri: &str) -> Vec<String> {
        let uids = |entries: &Entries| entries.get(track_uri).cloned().unwrap_or_default();
        let known = self.entries_of(account, playlist_uri, uids).await.unwrap_or_default();
        if !known.is_empty() {
            return known;
        }
        // Added by this app since the playlist was read, or not in there at all.
        *account.members.of(playlist_uri).lock().await = None;
        self.entries_of(account, playlist_uri, uids).await.unwrap_or_default()
    }

    async fn entries_of<T>(&self, account: &Account, playlist_uri: &str, take: impl FnOnce(&Entries) -> T) -> std::result::Result<T, Fail> {
        let kept = account.members.of(playlist_uri);
        let mut kept = kept.lock().await;
        if let Some((_, entries)) = kept.as_ref().filter(|(at, _)| at.elapsed() < KEEP) {
            return Ok(take(entries));
        }
        let entries = self.read_entries(playlist_uri).await?;
        let out = take(&entries);
        *kept = Some((Instant::now(), entries));
        Ok(out)
    }

    async fn read_entries(&self, playlist_uri: &str) -> std::result::Result<Entries, Fail> {
        let id = ids::of_playlist(playlist_uri).ok_or(Fail::Impossible("not a playlist"))?;
        let mut ways = self.ask.ways("playlist entries");
        if let Some(entries) = ways.took("service", self.entries_by_service(id).await) {
            return Ok(entries);
        }
        if let Some(entries) = ways.took("graphql", self.entries_by_gql(playlist_uri).await) {
            return Ok(entries);
        }
        ways.none("");
        Err(Fail::Lost)
    }

    async fn entries_by_service(&self, id: &str) -> std::result::Result<Entries, Fail> {
        // Without names a playlist is small enough to come as a whole, and the service gives it so.
        let (mut entries, mut offset, mut stretch) = (Entries::new(), 0, None);
        loop {
            let (content, part) = self.playlist_part(id, stretch).await?;
            let total = usize::try_from(content.length()).unwrap_or(0);
            offset += part.len();
            let end = part.is_empty() || offset >= total;
            add(&mut entries, part);
            if end {
                return Ok(entries);
            }
            if total > LONGEST {
                return Err(Fail::Impossible("playlist too long"));
            }
            stretch = Some((offset, PAGE));
        }
    }

    async fn entries_by_gql(&self, playlist_uri: &str) -> std::result::Result<Entries, Fail> {
        let (mut entries, mut offset) = (Entries::new(), 0);
        loop {
            let list = self.playlist_by_gql(playlist_uri, offset).await?;
            if list.total > LONGEST {
                return Err(Fail::Impossible("playlist too long"));
            }
            offset += list.covered;
            let end = list.covered == 0 || offset >= list.total;
            add(&mut entries, list.tracks.into_iter().map(|track| Entry { uri: track.uri, uid: track.uid }));
            if end {
                return Ok(entries);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::{
            gql::fake::{knows_operations, operation},
            lists::fake::{bytes, content, item, part_of},
            testing::{catalog, gql_track, track},
        },
        web::testing::{answer, url, FakeWeb},
    };
    use serde_json::json;
    use tokio::time::advance;

    /// Playlists a, b, c … hold the tracks 1, 2, 3 …; the service gives a hundred entries at most.
    fn knows_playlists(web: &FakeWeb, length: usize) {
        web.on(move |ask| {
            let rest = url(ask).strip_prefix("/playlist/v2/playlist/")?;
            let number = (rest.as_bytes()[0] - b'a' + 1) as u32;
            let from = if rest.contains('?') { part_of(rest).0 } else { 0 };
            let items = (from..length.min(from + 100)).map(|n| item(&track(if n + 1 == length { number } else { 1000 + n as u32 }), 9)).collect();
            Some(answer(200, bytes(&content("x", "me", length, from, items))))
        });
    }

    fn playlists(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| format!("spotify:playlist:{id}")).collect()
    }

    #[tokio::test(start_paused = true)]
    async fn says_which_playlists_hold_a_track_and_remembers_it() {
        let web = FakeWeb::new();
        knows_playlists(&web, 250);
        let catalog = catalog(&web);
        let asked = playlists(&["a", "b", "c", "b", "d"]);
        let answer: Vec<_> = catalog.containing(&track(2), &asked).await.unwrap().into_values().collect();
        assert_eq!(answer, [false, true, false, false]);
        assert_eq!(web.asked.lock().unwrap().len(), 12);
        assert!(catalog.containing(&track(3), &asked).await.unwrap()["spotify:playlist:c"]);
        assert_eq!(web.asked.lock().unwrap().len(), 12);
        advance(Duration::from_secs(601)).await;
        catalog.containing(&track(3), &asked[..1]).await.unwrap();
        assert_eq!(web.asked.lock().unwrap().len(), 15);
        assert_eq!(catalog.containing(&track(2), &[]).await, Ok(BTreeMap::new()));
    }

    #[tokio::test]
    async fn leaves_out_what_cannot_be_read() {
        let web = FakeWeb::new();
        web.on(|ask| url(ask).ends_with("/playlist/b").then(|| answer(403, "")));
        knows_playlists(&web, 5000);
        assert_eq!(catalog(&web).containing(&track(1), &playlists(&["a", "b", "%"])).await, Ok(BTreeMap::new()));
        // The one that is too long was given up at once.
        assert_eq!(web.asked.lock().unwrap().iter().filter(|ask| url(ask).contains("/playlist/a")).count(), 1);
    }

    #[tokio::test]
    async fn two_who_ask_for_the_same_wait_for_one_answer() {
        let web = FakeWeb::new();
        knows_playlists(&web, 50);
        let catalog = catalog(&web);
        let (one, two) = (track(1), track(2));
        let uris = playlists(&["a"]);
        let (first, second) = tokio::join!(catalog.containing(&one, &uris), catalog.containing(&two, &uris));
        assert_eq!((first.unwrap()["spotify:playlist:a"], second.unwrap()["spotify:playlist:a"]), (true, false));
        assert_eq!(web.asked.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn reads_by_graphql_if_the_service_refuses() {
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "fetchPlaylist", |variables| {
            let offset = variables["offset"].as_u64().unwrap();
            let items: Vec<_> = (offset..150.min(offset + 100)).map(|n| json!({ "uid": format!("{n:x}"), "itemV2": { "data": gql_track(&track(n as u32)) } })).collect();
            json!({ "playlistV2": { "uri": variables["uri"], "content": { "totalCount": 150, "items": items } } })
        });
        let catalog = catalog(&web);
        let uri = &playlists(&["a"])[0];
        assert!(catalog.containing(&track(149), std::slice::from_ref(uri)).await.unwrap()[uri]);
        assert_eq!(catalog.uids_of(&catalog.account(), uri, &track(149)).await, ["95"]);
    }

    #[tokio::test]
    async fn keeps_in_step_with_own_changes() {
        let web = FakeWeb::new();
        knows_playlists(&web, 2);
        let catalog = catalog(&web);
        let (uri, account) = (playlists(&["a"]).remove(0), catalog.account());
        let holds = |n| {
            let (catalog, uri) = (&catalog, uri.clone());
            async move { catalog.containing(&track(n), std::slice::from_ref(&uri)).await.unwrap()[&uri] }
        };
        assert!(!holds(7).await);
        account.members.note_added(&uri, &[track(7)]).await;
        assert!(holds(7).await);
        account.members.note_removed(&uri, &[PlaylistItem { uri: track(7), uid: None }]).await;
        assert!(!holds(7).await);
        // Of two entries of a track one is left.
        account.members.of(&uri).lock().await.as_mut().unwrap().1.insert(track(8), vec!["x".into(), "y".into()]);
        account.members.note_removed(&uri, &[PlaylistItem { uri: track(8), uid: Some("x".into()) }]).await;
        assert!(holds(8).await);
        account.members.note_removed(&uri, &[PlaylistItem { uri: track(8), uid: Some("y".into()) }]).await;
        assert!(!holds(8).await);
    }
}
