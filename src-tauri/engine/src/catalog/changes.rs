//! Changes to the user's playlists.

use super::{
    ask::{written, Again, Fail},
    ids, Account, Catalog, Result,
};
use crate::{
    protocol::PlaylistItem,
    web::{Ask, Target},
};
use http::Method;
use librespot_protocol::playlist4_external::{op::Kind, source_info::Client, Add, ChangeInfo, Delta, Item, ItemAttributes, ListChanges, Op, Rem, SourceInfo};
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

pub const REFUSED: &str = "Spotify hat die Änderung nicht angenommen.";
const NOT_CERTAIN: &str = "Spotify hat nicht geantwortet. Ob die Titel hinzugefügt wurden, zeigt die Playlist.";
const NO_PLAYLIST: &str = "Das ist keine Playlist.";

type Tried = std::result::Result<(), Fail>;

fn added(uri: &str) -> Item {
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).ok().and_then(|since| since.as_millis().try_into().ok());
    let attributes = ItemAttributes { timestamp, ..Default::default() };
    Item { uri: Some(uri.into()), attributes: Some(attributes).into(), ..Default::default() }
}

/// An entry to take out. The id of the entry is what its uid is written from; without one, every entry
/// of the track goes.
fn removed(item: &PlaylistItem) -> std::result::Result<Item, Fail> {
    let item_id = match &item.uid {
        // Left out, it would take every entry of the track with it.
        Some(uid) => Some(ids::unhex(uid).ok_or(Fail::Impossible("uid of another kind"))?),
        None => None,
    };
    let attributes = item_id.map(|id| ItemAttributes { item_id: Some(id), ..Default::default() });
    Ok(Item { uri: Some(item.uri.clone()), attributes: attributes.into(), ..Default::default() })
}

fn removal(rem: Rem) -> Op {
    Op { kind: Some(Kind::REM.into()), rem: Some(rem).into(), ..Default::default() }
}

impl Catalog {
    pub async fn playlist_add(&self, playlist_uri: &str, track_uris: &[String]) -> Result<()> {
        let id = ids::of_playlist(playlist_uri).ok_or(NO_PLAYLIST)?;
        if track_uris.is_empty() {
            return Ok(());
        }
        let account = self.account();
        let add = Add { items: track_uris.iter().map(|uri| added(uri)).collect(), add_last: Some(true), ..Default::default() };
        let op = Op { kind: Some(Kind::ADD.into()), add: Some(add).into(), ..Default::default() };
        let mut ways = self.ask.ways("playlist add");
        let mut done = ways.took("service", self.change_playlist(id, vec![op], None).await);
        // The web player has called the variable by either name.
        for (way, variable) in [("graphql", "playlistItemUris"), ("graphql-v1", "uris")] {
            // If nobody knows whether it worked, trying again could add everything twice.
            if done.is_some() || ways.uncertain() {
                break;
            }
            let variables = json!({ variable: track_uris, "playlistUri": playlist_uri, "newPosition": { "moveType": "BOTTOM_OF_PLAYLIST", "fromUid": null } });
            done = ways.took(way, self.gql.change("addToPlaylist", variables).await);
        }
        if done.is_none() {
            let uncertain = ways.uncertain();
            return Err(ways.none(if uncertain { NOT_CERTAIN } else { REFUSED }));
        }
        account.members.note_added(playlist_uri, track_uris).await;
        Ok(())
    }

    /// Takes entries out of a playlist; without a uid every entry of the track is meant.
    pub async fn playlist_remove(&self, playlist_uri: &str, items: &[PlaylistItem]) -> Result<()> {
        let id = ids::of_playlist(playlist_uri).ok_or(NO_PLAYLIST)?;
        if items.is_empty() {
            return Ok(());
        }
        let account = self.account();
        let (exact, others_stay) = self.exactly(&account, playlist_uri, items).await;
        let removed: std::result::Result<Vec<_>, Fail> = exact.iter().map(removed).collect();
        let by_service = async {
            let rem = Rem { items: removed?, items_as_key: Some(true), ..Default::default() };
            self.change_playlist(id, vec![removal(rem)], None).await
        };
        let uids: Option<Vec<_>> = exact.iter().map(|item| item.uid.clone()).collect();
        let by_gql = async {
            let uids = uids.ok_or(Fail::Impossible("uids unknown"))?;
            self.gql.change("removeFromPlaylist", json!({ "playlistUri": playlist_uri, "uids": uids })).await
        };
        let mut ways = self.ask.ways("playlist remove");
        // Taking out what is no longer there does no harm, so both ways may be tried. GraphQL goes by the
        // uid alone, which is the surer one where only some of the entries of a track are to go.
        let done = if others_stay {
            match ways.took("graphql", by_gql.await) {
                None => ways.took("service", self.remove_by_place(id, &exact).await),
                done => done,
            }
        } else {
            match ways.took("service", by_service.await) {
                None => ways.took("graphql", by_gql.await),
                done => done,
            }
        };
        if done.is_none() {
            return Err(ways.none(REFUSED));
        }
        account.members.note_removed(playlist_uri, items).await;
        Ok(())
    }

    /// The entries to take out, each with its uid as far as that can be found out, and whether other
    /// entries of the same tracks may be left behind.
    async fn exactly(&self, account: &Account, playlist_uri: &str, items: &[PlaylistItem]) -> (Vec<PlaylistItem>, bool) {
        let (mut exact, mut others_stay) = (Vec::new(), false);
        for item in items {
            let uids = self.uids_of(account, playlist_uri, &item.uri).await;
            if item.uid.is_some() {
                let going = |uid: &String| items.iter().any(|other| other.uid.as_ref() == Some(uid));
                others_stay |= uids.is_empty() || !uids.iter().all(going);
                exact.push(item.clone());
            } else if uids.is_empty() {
                exact.push(item.clone());
            } else {
                exact.extend(uids.into_iter().map(|uid| PlaylistItem { uri: item.uri.clone(), uid: Some(uid) }));
            }
        }
        (exact, others_stay)
    }

    /// Takes out entries by where they are in the playlist, counted in the version just read. It is not
    /// known for certain that the service tells two entries of one track apart by their ids; by their
    /// places it cannot take the wrong one.
    async fn remove_by_place(&self, id: &str, items: &[PlaylistItem]) -> Tried {
        let (content, entries) = self.playlist_part(id, None).await?;
        let revision = content.revision.filter(|revision| !revision.is_empty()).ok_or(Fail::Unreadable("no revision"))?;
        let place = |item: &PlaylistItem| entries.iter().position(|entry| entry.uri == item.uri && item.uid.is_some() && entry.uid == item.uid);
        let mut places = items.iter().map(place).collect::<Option<Vec<_>>>().ok_or(Fail::Impossible("entry not found"))?;
        // From the end on, so that no removal moves what is still to go.
        places.sort_unstable_by(|a, b| b.cmp(a));
        places.dedup();
        let rem = |place: usize| i32::try_from(place).map(|place| removal(Rem { from_index: Some(place), length: Some(1), ..Default::default() }));
        let ops = places.into_iter().map(rem).collect::<std::result::Result<_, _>>().map_err(|_| Fail::Impossible("playlist too long"))?;
        self.change_playlist(id, ops, Some(revision)).await
    }

    /// Changes to a playlist through the playlist service, made to the version `base` if that matters.
    async fn change_playlist(&self, id: &str, ops: Vec<Op>, base: Option<Vec<u8>>) -> Tried {
        let source = SourceInfo { client: Some(Client::WEBPLAYER.into()), ..Default::default() };
        let info = ChangeInfo { source: Some(source).into(), ..Default::default() };
        let delta = Delta { base_version: base.clone(), ops, info: Some(info).into(), ..Default::default() };
        let changes = ListChanges { base_revision: base, deltas: vec![delta], want_resulting_revisions: Some(false), want_sync_result: Some(false), ..Default::default() };
        let target = Target::Spclient(format!("/playlist/v2/playlist/{id}/changes"));
        self.ask.get(Ask::protobuf(Method::POST, target, written(&changes)?), Again::IfRefused).await.map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::{
            ask::read,
            gql::fake::{asked, knows_operations, operation},
            lists::fake::{bytes, content, item},
            testing::{catalog, track},
        },
        web::testing::{answer, url, FakeWeb},
    };
    use serde_json::Value;
    use std::sync::Arc;

    const PLAYLIST: &str = "spotify:playlist:aaa";

    /// The changes the service was sent.
    fn sent(web: &FakeWeb) -> Vec<Op> {
        let asked = web.asked.lock().unwrap();
        let changes = asked.iter().filter(|ask| url(ask) == "/playlist/v2/playlist/aaa/changes");
        changes.map(|ask| read::<ListChanges>(&ask.body).unwrap().deltas.remove(0).ops.remove(0)).collect()
    }

    /// The variables GraphQL was sent.
    fn variables(web: &FakeWeb) -> Vec<Value> {
        web.asked.lock().unwrap().iter().filter_map(asked).map(|(_, variables)| variables).collect()
    }

    /// A playlist with tracks 1, 2 and 2 again. The service takes changes with this status.
    fn playlist(status: u16) -> Arc<FakeWeb> {
        let web = FakeWeb::new();
        web.on(move |ask| url(ask).ends_with("/changes").then(|| answer(status, "")));
        let items = vec![item(&track(1), 1), item(&track(2), 2), item(&track(2), 3)];
        web.on(move |ask| url(ask).starts_with("/playlist/v2/playlist/aaa").then(|| answer(200, bytes(&content("x", "tester", 3, 0, items.clone())))));
        knows_operations(&web);
        web
    }

    fn entry(n: u32, uid: Option<&str>) -> PlaylistItem {
        PlaylistItem { uri: track(n), uid: uid.map(Into::into) }
    }

    fn ids_of(op: &Op) -> Vec<String> {
        op.rem.items.iter().map(|item| ids::hex(item.attributes.get_or_default().item_id())).collect()
    }

    #[tokio::test]
    async fn adds_at_the_end() {
        let web = playlist(200);
        let catalog = catalog(&web);
        catalog.playlist_add(PLAYLIST, &[track(7), track(8)]).await.unwrap();
        let ops = sent(&web);
        assert_eq!((ops.len(), ops[0].kind(), ops[0].add.add_last()), (1, Kind::ADD, true));
        assert_eq!(ops[0].add.items.iter().map(|item| item.uri()).collect::<Vec<_>>(), [track(7), track(8)]);
        assert!(ops[0].add.items[0].attributes.timestamp() > 1_600_000_000_000);
        assert!(variables(&web).is_empty());
        assert!(catalog.playlist_add("spotify:album:x", &[track(7)]).await.is_err());
        assert_eq!(catalog.playlist_add(PLAYLIST, &[]).await, Ok(()));
    }

    #[tokio::test]
    async fn graphql_adds_if_the_service_refuses() {
        let web = playlist(400);
        operation(&web, "addToPlaylist", |_| json!({}));
        catalog(&web).playlist_add(PLAYLIST, &[track(7)]).await.unwrap();
        assert_eq!(variables(&web), [json!({ "playlistItemUris": [track(7)], "playlistUri": PLAYLIST, "newPosition": { "moveType": "BOTTOM_OF_PLAYLIST", "fromUid": null } })]);
        // Neither of them: it is said so, after both names of the variable were tried.
        let web = playlist(400);
        assert_eq!(catalog(&web).playlist_add(PLAYLIST, &[track(7)]).await, Err(REFUSED.into()));
        assert_eq!(variables(&web).len(), 2);
    }

    #[tokio::test]
    async fn does_not_add_twice_when_nobody_knows_whether_it_worked() {
        let web = playlist(504);
        operation(&web, "addToPlaylist", |_| json!({}));
        assert_eq!(catalog(&web).playlist_add(PLAYLIST, &[track(7)]).await, Err(NOT_CERTAIN.into()));
        assert_eq!((sent(&web).len(), variables(&web).len()), (1, 0));
    }

    #[tokio::test]
    async fn removes_an_entry_by_its_uid() {
        let web = playlist(200);
        catalog(&web).playlist_remove(PLAYLIST, &[entry(1, Some("0101010101010101"))]).await.unwrap();
        let ops = sent(&web);
        assert_eq!((ops[0].kind(), ops[0].rem.items_as_key(), ids_of(&ops[0])), (Kind::REM, true, vec!["0101010101010101".into()]));
        assert!(variables(&web).is_empty());
    }

    #[tokio::test]
    async fn removes_one_of_two_entries_by_the_surer_way_first() {
        let one = [entry(2, Some("0303030303030303"))];
        let web = playlist(200);
        operation(&web, "removeFromPlaylist", |_| json!({}));
        catalog(&web).playlist_remove(PLAYLIST, &one).await.unwrap();
        assert_eq!((sent(&web).len(), variables(&web)), (0, vec![json!({ "playlistUri": PLAYLIST, "uids": ["0303030303030303"] })]));
        let web = playlist(200);
        catalog(&web).playlist_remove(PLAYLIST, &one).await.unwrap();
        // The service is told the place of the entry in the version it was read from, and nothing that
        // could mean the other entry of the track as well.
        let rem = sent(&web)[0].rem.clone().unwrap();
        assert_eq!((rem.from_index, rem.length, rem.items.len(), rem.items_as_key), (Some(2), Some(1), 0, None));
        let asked = web.asked.lock().unwrap();
        let changes = asked.iter().find(|ask| url(ask).ends_with("/changes")).unwrap();
        assert_eq!(read::<ListChanges>(&changes.body).unwrap().base_revision(), b"revision");
    }

    #[tokio::test]
    async fn an_entry_that_is_gone_takes_no_other_with_it() {
        let web = playlist(200);
        assert_eq!(catalog(&web).playlist_remove(PLAYLIST, &[entry(2, Some("0909090909090909"))]).await, Err(REFUSED.into()));
        assert!(sent(&web).is_empty());
    }

    #[tokio::test]
    async fn without_a_uid_every_entry_of_the_track_goes() {
        let web = playlist(200);
        let catalog = catalog(&web);
        catalog.playlist_remove(PLAYLIST, &[entry(2, None)]).await.unwrap();
        assert_eq!(ids_of(&sent(&web)[0]), ["0202020202020202", "0303030303030303"]);
        // That is remembered without reading the playlist again.
        assert!(!catalog.containing(&track(2), &[PLAYLIST.into()]).await.unwrap()[PLAYLIST]);
        // A track that is not known to be in there is named by its uri alone.
        catalog.playlist_remove(PLAYLIST, &[entry(9, None)]).await.unwrap();
        assert!(sent(&web)[1].rem.items[0].attributes.is_none());
    }

    #[tokio::test]
    async fn a_uid_the_service_would_not_understand_is_left_to_graphql() {
        let web = playlist(200);
        let catalog = catalog(&web);
        assert_eq!(catalog.playlist_remove(PLAYLIST, &[entry(1, Some("not hex"))]).await, Err(REFUSED.into()));
        // Above all it must not take out every entry of the track instead.
        assert!(sent(&web).is_empty());
    }
}
