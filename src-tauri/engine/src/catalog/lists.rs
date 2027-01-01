//! Playlists, albums and artists' pages.

use super::{
    ask::{read, Again, Fail, NO_ANSWER},
    gql::stretch,
    ids, lock,
    map::{self, Picture},
    Account, Catalog, Result, PAGE,
};
use crate::{
    protocol::*,
    web::{Ask, Target},
};
use librespot_protocol::{metadata as proto, playlist4_external as playlist4, playlist_permission::Capabilities};
use protobuf::MessageField;
use serde_json::json;
use std::collections::HashSet;

type Tried<T> = std::result::Result<T, Fail>;

/// How many songs and how many releases an artist's page shows, where Spotify does not choose them itself.
const TOP_TRACKS: usize = 10;
const RELEASES: usize = 60;

/// One entry of a list as Spotify counts them, whether or not it can be shown.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub uri: String,
    pub uid: Option<String>,
}

impl Entry {
    fn of(item: playlist4::Item) -> Self {
        // The same marker the web player and the player's own lists call the entry's uid.
        let uid = Some(ids::hex(item.attributes.get_or_default().item_id())).filter(|uid| !uid.is_empty());
        Self { uri: item.uri.unwrap_or_default(), uid }
    }
}

/// The pictures of a playlist. Those Spotify made itself come as addresses, those people uploaded as an id.
pub fn playlist_pictures(attributes: &playlist4::ListAttributes) -> Vec<Picture> {
    let width = |name: &str| match name {
        "small" => 60,
        "default" => 300,
        "large" => 640,
        _ => 1000,
    };
    let sized = attributes.picture_size.iter().filter(|size| size.url().starts_with("https://"));
    let mut pictures: Vec<_> = sized.map(|size| Picture { url: size.url().into(), width: width(size.target_name()) }).collect();
    if pictures.is_empty() && attributes.picture().len() == 20 {
        pictures.push(Picture { url: format!("https://i.scdn.co/image/{}", ids::hex(attributes.picture())), width: 0 });
    }
    pictures
}

/// Whether the user may add and remove tracks: Spotify says so, or it is their own or a shared one.
pub fn editable(capabilities: &MessageField<Capabilities>, owner: &str, collaborative: bool, user: Option<&str>) -> Option<bool> {
    let said = capabilities.as_ref().and_then(|may| may.can_edit_items);
    said.or_else(|| (!owner.is_empty()).then(|| collaborative || Some(owner) == user))
}

impl Catalog {
    pub async fn playlist(&self, uri: &str) -> Result<TrackList> {
        if map::is_liked(uri) {
            return self.liked_songs(0).await;
        }
        self.playlist_from(uri, 0).await
    }

    pub async fn album(&self, uri: &str) -> Result<TrackList> {
        self.album_from(uri, 0).await
    }

    /// Further tracks of a playlist or album, starting at entry `offset` of the list as Spotify counts it.
    pub async fn more_tracks(&self, uri: &str, offset: usize) -> Result<TrackPage> {
        let list = if map::is_liked(uri) {
            self.liked_songs(offset).await?
        } else if ids::of(uri, "album").is_some() {
            self.album_from(uri, offset).await?
        } else {
            self.playlist_from(uri, offset).await?
        };
        Ok(TrackPage { tracks: list.tracks, covered: list.covered })
    }

    async fn playlist_from(&self, uri: &str, offset: usize) -> Result<TrackList> {
        let id = ids::of_playlist(uri).ok_or("Das ist keine Playlist.")?;
        let account = self.account();
        let mut ways = self.ask.ways("playlist");
        if let Some(list) = ways.took("service", self.playlist_by_service(&account, uri, id, offset).await) {
            return Ok(list);
        }
        if let Some(list) = ways.took("graphql", self.playlist_by_gql(uri, offset).await) {
            return Ok(list);
        }
        Err(ways.none(NO_ANSWER))
    }

    /// A stretch of a playlist as the service has it, or all there is, with what there is to say about the whole.
    pub(super) async fn playlist_part(&self, id: &str, stretch: Option<(usize, usize)>) -> Tried<(playlist4::SelectedListContent, Vec<Entry>)> {
        let which = stretch.map(|(offset, length)| format!("?from={offset}&length={length}")).unwrap_or_default();
        let (offset, length) = stretch.unwrap_or((0, usize::MAX));
        let answer = self.ask.get(Ask::get(Target::Spclient(format!("/playlist/v2/playlist/{id}{which}"))), Again::Always).await?;
        let mut content: playlist4::SelectedListContent = read(&answer.body)?;
        if content.length.is_none() && content.contents.is_none() {
            return Err(Fail::Unreadable("no list"));
        }
        let total = usize::try_from(content.length()).unwrap_or(0);
        let contents = content.contents.take().unwrap_or_default();
        let pos = usize::try_from(contents.pos()).unwrap_or(0);
        let entries = contents.items.into_iter().map(Entry::of);
        // Asked without a stretch the service gives the whole list; should it do so here as well, the
        // stretch is cut out of that.
        let whole = pos == 0 && offset > 0 && (entries.len() > length || entries.len() >= total);
        Ok((content, entries.skip(if whole { offset } else { 0 }).take(length).collect()))
    }

    /// The entries that can be shown, with names and covers.
    pub(super) async fn described(&self, account: &Account, entries: &[Entry]) -> Tried<Vec<Track>> {
        let uris: Vec<_> = entries.iter().map(|entry| entry.uri.clone()).collect();
        let details = self.details(account, &uris).await?;
        Ok(entries.iter().filter_map(|entry| Some(Track { uid: entry.uid.clone(), ..details.get(&entry.uri)?.clone() })).collect())
    }

    async fn playlist_by_service(&self, account: &Account, uri: &str, id: &str, offset: usize) -> Tried<TrackList> {
        let (content, entries) = self.playlist_part(id, Some((offset, PAGE))).await?;
        let owner = content.owner_username();
        let name = async {
            // Only the start of a list is shown with its owner.
            if offset > 0 || owner.is_empty() {
                return String::new();
            }
            self.display_name(account, owner).await.unwrap_or_default()
        };
        let (tracks, subtitle) = tokio::join!(self.described(account, &entries), name);
        let tracks = tracks?;
        let attributes = content.attributes.get_or_default();
        let user = self.ask.web().username();
        Ok(TrackList {
            uri: uri.into(),
            context_uri: uri.into(),
            kind: EntityKind::Playlist,
            name: attributes.name().into(),
            subtitle,
            // One without a picture of its own shows its first cover. Spotify would show four of them.
            image: map::card(&playlist_pictures(attributes)).0.or_else(|| tracks.first()?.cover.clone()),
            total: content.length.map_or(offset + entries.len(), |total| usize::try_from(total).unwrap_or(0)),
            covered: entries.len(),
            editable: editable(&content.capabilities, owner, attributes.collaborative(), user.as_deref()),
            tracks,
        })
    }

    pub(super) async fn playlist_by_gql(&self, uri: &str, offset: usize) -> Tried<TrackList> {
        let data = self.gql.query("fetchPlaylist", stretch(uri, offset, PAGE)).await?;
        if !data["playlistV2"]["content"].is_object() {
            return Err(Fail::Unreadable("no playlist"));
        }
        let list = map::playlist_from_gql(&data, uri);
        // An answer for some other playlist must not be taken for this one.
        if list.uri != uri {
            return Err(Fail::Unreadable("another playlist"));
        }
        Ok(list)
    }

    /// What somebody calls themselves, by the name of their account, which for most is a row of random letters.
    pub(super) async fn display_name(&self, account: &Account, username: &str) -> Option<String> {
        if username == "spotify" {
            return Some("Spotify".into());
        }
        if let Some(name) = lock(&account.names).get(username) {
            return Some(name.clone());
        }
        let profile = self.ask.get_json(format!("/user-profile-view/v3/profile/{}?playlist_limit=0&artist_limit=0", ids::encode(username))).await.ok()?;
        let name = profile["name"].as_str().filter(|name| !name.is_empty())?.to_string();
        lock(&account.names).insert(username.into(), name.clone());
        Some(name)
    }

    async fn album_from(&self, uri: &str, offset: usize) -> Result<TrackList> {
        ids::of(uri, "album").ok_or("Das ist kein Album.")?;
        let account = self.account();
        let mut ways = self.ask.ways("album");
        if let Some(list) = ways.took("service", self.album_by_service(&account, uri, offset).await) {
            return Ok(list);
        }
        let by_gql = async {
            let data = self.gql.query("getAlbum", stretch(uri, offset, PAGE)).await?;
            let list = map::album_from_gql(&data);
            if list.uri == uri { Ok(list) } else { Err(Fail::Unreadable("no album")) }
        };
        if let Some(list) = ways.took("graphql", by_gql.await) {
            return Ok(list);
        }
        Err(ways.none(NO_ANSWER))
    }

    async fn album_by_service(&self, account: &Account, uri: &str, offset: usize) -> Tried<TrackList> {
        let mut found = self.extended::<proto::Album>(&[uri.into()]).await;
        let album = match (found.by_uri.remove(uri), found.failed) {
            (Some(album), _) => album,
            (None, Some(fail)) => return Err(fail),
            (None, None) => return Err(Fail::Unreadable("no album")),
        };
        let list = map::album_from_proto(&album, uri).ok_or(Fail::Unreadable("no name"))?;
        let all: Vec<_> = album.disc.iter().flat_map(|disc| &disc.track).map(|track| Entry { uri: map::uri_of("track", track.gid()).unwrap_or_default(), uid: None }).collect();
        if all.is_empty() {
            return Err(Fail::Unreadable("no tracks"));
        }
        let entries: Vec<_> = all.iter().skip(offset).take(PAGE).cloned().collect();
        let tracks = self.described(account, &entries).await?;
        Ok(TrackList { tracks, total: all.len(), covered: entries.len(), ..list })
    }

    pub async fn artist(&self, uri: &str) -> Result<ArtistPage> {
        ids::of(uri, "artist").ok_or("Das ist kein Künstler.")?;
        let account = self.account();
        let mut ways = self.ask.ways("artist");
        let by_gql = async {
            let variables = json!({ "uri": uri, "locale": "", "includePrerelease": true, "preReleaseV2": false, "includeMusicVideoPreviews": false });
            let page = map::artist_from_gql(&self.gql.query("queryArtistOverview", variables).await?);
            if page.uri == uri && !page.name.is_empty() { Ok(page) } else { Err(Fail::Unreadable("no artist")) }
        };
        if let Some(page) = ways.took("graphql", by_gql.await) {
            return Ok(page);
        }
        if let Some(page) = ways.took("service", self.artist_by_service(&account, uri).await) {
            return Ok(page);
        }
        Err(ways.none(NO_ANSWER))
    }

    async fn artist_by_service(&self, account: &Account, uri: &str) -> Tried<ArtistPage> {
        let mut found = self.extended::<proto::Artist>(&[uri.into()]).await;
        let artist = found.by_uri.remove(uri).ok_or(found.failed.unwrap_or(Fail::Unreadable("no artist")))?;
        let described = map::artist_entity(&artist, uri).ok_or(Fail::Unreadable("no name"))?;
        // Every country has its own top tracks; Spotify is not told ours, so any will do.
        let top = artist.top_track.iter().find(|top| !top.track.is_empty()).map(|top| top.track.as_slice()).unwrap_or_default();
        let top: Vec<_> = top.iter().take(TOP_TRACKS).filter_map(|track| Some(Entry { uri: map::uri_of("track", track.gid())?, uid: None })).collect();
        // A group holds the versions of one album, the current one first.
        let groups = artist.album_group.iter().chain(&artist.single_group).chain(&artist.compilation_group);
        let mut seen = HashSet::new();
        let releases: Vec<_> = groups.filter_map(|group| map::uri_of("album", group.album.first()?.gid())).filter(|uri| seen.insert(uri.clone())).take(RELEASES).collect();
        let (top_tracks, albums) = tokio::join!(self.described(account, &top), self.extended::<proto::Album>(&releases));
        Ok(ArtistPage {
            uri: uri.into(),
            name: described.name,
            image: described.image,
            top_tracks: top_tracks.unwrap_or_default(),
            albums: releases.iter().filter_map(|uri| map::release_from_proto(albums.by_uri.get(uri)?, uri)).collect(),
        })
    }
}

#[cfg(test)]
pub mod fake {
    use super::*;
    use protobuf::Message;

    pub fn item(uri: &str, id: u8) -> playlist4::Item {
        let attributes = playlist4::ItemAttributes { item_id: (id > 0).then(|| vec![id; 8]), ..Default::default() };
        playlist4::Item { uri: Some(uri.into()), attributes: Some(attributes).into(), ..Default::default() }
    }

    /// A playlist's answer about the stretch from `pos` on.
    pub fn content(name: &str, owner: &str, total: usize, pos: usize, items: Vec<playlist4::Item>) -> playlist4::SelectedListContent {
        let attributes = playlist4::ListAttributes { name: Some(name.into()), ..Default::default() };
        let contents = playlist4::ListItems { pos: Some(pos as i32), truncated: Some(false), items, ..Default::default() };
        playlist4::SelectedListContent { revision: Some(b"revision".to_vec()), length: Some(total as i32), attributes: Some(attributes).into(), contents: Some(contents).into(), owner_username: Some(owner.into()), ..Default::default() }
    }

    pub fn bytes(message: &impl Message) -> Vec<u8> {
        message.write_to_bytes().unwrap()
    }

    /// The numbers of an address like `…?from=100&length=50`.
    pub fn part_of(url: &str) -> (usize, usize) {
        let value = |name: &str| url.split(['?', '&']).find_map(|part| part.strip_prefix(name)).unwrap().parse().unwrap();
        (value("from="), value("length="))
    }
}

#[cfg(test)]
mod tests {
    use super::{fake::*, *};
    use crate::{
        catalog::{
            gql::fake::{knows_operations, operation},
            metadata::{
                answer_about,
                fake::{album, asked_about, gid, image, knows_tracks},
            },
            testing::{catalog, gql_track, log, pictures, track},
            Catalog,
        },
        web::testing::{answer, url, FakeWeb},
    };
    use std::sync::Arc;

    const PLAYLIST: &str = "spotify:playlist:37i9dQZF1DX0000000000a";
    const ALBUM: &str = "spotify:album:0000000000000000000009";
    const ARTIST: &str = "spotify:artist:0000000000000000000008";

    /// A playlist of 230 entries: every tenth is an episode, and the service may be one that always gives all.
    fn long_playlist(whole: bool) -> Arc<FakeWeb> {
        let web = FakeWeb::new();
        web.on(move |ask| {
            let url = url(ask).strip_prefix("/playlist/v2/playlist/37i9dQZF1DX0000000000a")?;
            let (from, length) = if whole { (0, 230) } else { part_of(url) };
            let uri = |n: usize| if n % 10 == 9 { format!("spotify:episode:{n:022}") } else { track(n as u32 + 1) };
            let items = (from..230.min(from + length)).map(|n| item(&uri(n), n as u8 + 1)).collect();
            Some(answer(200, bytes(&content("Lang", "somebody", 230, from, items))))
        });
        web.json("/user-profile-view/v3/profile/somebody", json!({ "name": "Jemand" }));
        knows_tracks(&web, &[track(3)]);
        web
    }

    #[tokio::test]
    async fn reads_a_playlist_from_the_service() {
        let web = long_playlist(false);
        let list = catalog(&web).playlist(PLAYLIST).await.unwrap();
        assert_eq!((list.name.as_str(), list.subtitle.as_str(), list.total, list.covered), ("Lang", "Jemand", 230, 100));
        assert_eq!((list.context_uri.as_str(), list.kind), (PLAYLIST, EntityKind::Playlist));
        // Without ten episodes and the one track Spotify no longer knows.
        assert_eq!(list.tracks.len(), 89);
        assert_eq!((list.tracks[0].uri.clone(), list.tracks[0].uid.as_deref()), (track(1), Some("0101010101010101")));
        assert_eq!(list.editable, Some(false));
        assert!(list.image.is_some());
    }

    #[tokio::test]
    async fn goes_through_a_playlist_in_stretches() {
        for whole in [false, true] {
            let catalog = catalog(&long_playlist(whole));
            let second = catalog.more_tracks(PLAYLIST, 100).await.unwrap();
            assert_eq!((second.covered, second.tracks.len(), second.tracks[0].uri.clone()), (100, 90, track(101)), "whole: {whole}");
            let last = catalog.more_tracks(PLAYLIST, 200).await.unwrap();
            assert_eq!((last.covered, last.tracks.len()), (30, 27));
            assert_eq!(catalog.more_tracks(PLAYLIST, 230).await.unwrap().covered, 0);
        }
    }

    #[tokio::test]
    async fn knows_which_playlists_may_be_changed() {
        let may = |can| Some(Capabilities { can_edit_items: can, ..Default::default() }).into();
        assert_eq!(editable(&may(Some(true)), "other", false, Some("me")), Some(true));
        assert_eq!(editable(&may(Some(false)), "me", true, Some("me")), Some(false));
        assert_eq!(editable(&may(None), "me", false, Some("me")), Some(true));
        assert_eq!(editable(&None.into(), "other", true, Some("me")), Some(true));
        assert_eq!(editable(&None.into(), "other", false, Some("me")), Some(false));
        assert_eq!(editable(&None.into(), "", false, None), None);
    }

    #[test]
    fn finds_the_picture_of_a_playlist() {
        let size = |name: &str, url: &str| playlist4::PictureSize { target_name: Some(name.into()), url: Some(url.into()), ..Default::default() };
        let mut attributes = playlist4::ListAttributes { picture: Some(vec![7; 20]), ..Default::default() };
        assert_eq!(map::card(&playlist_pictures(&attributes)), (Some(format!("https://i.scdn.co/image/{}", "07".repeat(20))), None));
        attributes.picture_size = vec![size("large", "https://l"), size("default", "https://d"), size("small", "https://s"), size("xlarge", "http://x")];
        assert_eq!(map::card(&playlist_pictures(&attributes)).0.as_deref(), Some("https://d"));
        assert!(playlist_pictures(&Default::default()).is_empty());
    }

    fn gql_playlist(uri: &str) -> serde_json::Value {
        json!({ "playlistV2": { "uri": uri, "name": "PL", "content": { "totalCount": 1, "items": [{ "uid": "u1", "itemV2": { "data": gql_track(&track(1)) } }] } } })
    }

    #[tokio::test(start_paused = true)]
    async fn falls_back_to_graphql_for_a_playlist() {
        let web = FakeWeb::new();
        web.on(|ask| url(ask).starts_with("/playlist/").then(|| answer(503, "")));
        knows_operations(&web);
        operation(&web, "fetchPlaylist", |variables| {
            assert_eq!((&variables["uri"], &variables["offset"], &variables["limit"]), (&json!(PLAYLIST), &json!(0), &json!(100)));
            gql_playlist(PLAYLIST)
        });
        let (report, lines) = log();
        let list = Catalog::new(web, report).playlist(PLAYLIST).await.unwrap();
        assert_eq!((list.name.as_str(), list.tracks[0].uid.as_deref()), ("PL", Some("u1")));
        let lines = lines.lock().unwrap();
        assert!(lines.iter().any(|(what, data)| what == "playlist" && *data == json!({ "via": "graphql", "failed": { "service": "status 503" } })));
        // The log is read by others: nothing in it says whose or which playlist it was.
        assert!(!format!("{lines:?}").contains("37i9"));
    }

    #[tokio::test]
    async fn takes_no_other_playlist_for_this_one() {
        let web = FakeWeb::new();
        web.on(|ask| url(ask).starts_with("/playlist/").then(|| answer(200, "")));
        knows_operations(&web);
        operation(&web, "fetchPlaylist", |_| gql_playlist("spotify:playlist:other"));
        assert_eq!(catalog(&web).playlist(PLAYLIST).await.unwrap_err(), NO_ANSWER);
        assert!(catalog(&web).playlist("spotify:playlist:../../x").await.is_err());
    }

    fn details_of(web: &FakeWeb, what: &'static str, body: Vec<u8>) {
        web.on(move |ask| (url(ask).starts_with("/extended-metadata/") && asked_about(ask)[0].0.contains(what)).then(|| answer(200, body.clone())));
    }

    #[tokio::test]
    async fn reads_an_album_from_the_service() {
        let web = FakeWeb::new();
        let on_disc = |from: u32, to: u32| proto::Disc {
            track: (from..=to).map(|n| proto::Track { gid: Some(gid(&track(n))), ..Default::default() }).collect(),
            ..Default::default()
        };
        let date = proto::Date { year: Some(2001), ..Default::default() };
        let artist = proto::Artist { name: Some("One".into()), ..Default::default() };
        let described = proto::Album { disc: vec![on_disc(1, 80), on_disc(81, 120)], date: Some(date).into(), artist: vec![artist], ..album("Alb") };
        details_of(&web, ":album:", answer_about(&[(ALBUM.to_string(), described)]));
        knows_tracks(&web, &[]);
        let catalog = catalog(&web);
        let list = catalog.album(ALBUM).await.unwrap();
        assert_eq!((list.name.as_str(), list.subtitle.as_str(), list.total, list.covered), ("Alb", "One · 2001", 120, 100));
        assert_eq!((list.tracks.len(), list.tracks[99].name.as_str(), list.editable), (100, "Song 100", None));
        assert_eq!(list.image, Some(format!("https://i.scdn.co/image/{}", "02".repeat(20))));
        let rest = catalog.more_tracks(ALBUM, 100).await.unwrap();
        assert_eq!((rest.covered, rest.tracks.len(), rest.tracks[19].uri.clone()), (20, 20, track(120)));
    }

    #[tokio::test]
    async fn falls_back_to_graphql_for_an_album() {
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "getAlbum", |_| {
            let entry = json!({ "uid": "x", "track": { "uri": "spotify:track:t", "name": "S", "duration": { "totalMilliseconds": 9 } } });
            json!({ "albumUnion": { "uri": ALBUM, "name": "Alb", "coverArt": { "sources": pictures() }, "tracksV2": { "totalCount": 1, "items": [entry] } } })
        });
        let list = catalog(&web).album(ALBUM).await.unwrap();
        assert_eq!((list.name.as_str(), list.tracks[0].cover.as_deref(), list.tracks[0].uid.as_deref()), ("Alb", Some("mid"), Some("x")));
    }

    #[tokio::test]
    async fn reads_an_artist_from_graphql_or_the_service() {
        let web = FakeWeb::new();
        let group = |ids: &[u8]| proto::AlbumGroup {
            album: ids.iter().map(|id| proto::Album { gid: Some([vec![0; 15], vec![*id]].concat()), ..Default::default() }).collect(),
            ..Default::default()
        };
        let top = proto::TopTracks { track: vec![proto::Track { gid: Some(gid(&track(5))), ..Default::default() }], ..Default::default() };
        let portrait_group = proto::ImageGroup { image: vec![image(9, 640)], ..Default::default() };
        let artist = proto::Artist {
            name: Some("Art".into()),
            top_track: vec![Default::default(), top],
            album_group: vec![group(&[1, 2]), group(&[3])],
            single_group: vec![group(&[1])],
            portrait_group: Some(portrait_group).into(),
            ..Default::default()
        };
        details_of(&web, ":artist:", answer_about(&[(ARTIST.to_string(), artist)]));
        let first = "spotify:album:0000000000000000000001".to_string();
        details_of(&web, ":album:", answer_about(&[(first.clone(), album("First"))]));
        knows_tracks(&web, &[]);
        let page = catalog(&web).artist(ARTIST).await.unwrap();
        assert_eq!((page.name.as_str(), page.top_tracks[0].name.as_str()), ("Art", "Song 5"));
        assert_eq!(page.albums.iter().map(|album| (album.uri.as_str(), album.name.as_str(), album.subtitle.as_str())).collect::<Vec<_>>(), [(first.as_str(), "First", "Album")]);
        assert!(page.image.is_some());

        knows_operations(&web);
        operation(&web, "queryArtistOverview", |_| json!({ "artistUnion": { "uri": ARTIST, "profile": { "name": "By GraphQL" } } }));
        assert_eq!(catalog(&web).artist(ARTIST).await.unwrap().name, "By GraphQL");
    }

    #[tokio::test]
    async fn an_unknown_artist_is_an_error() {
        assert!(catalog(&FakeWeb::new()).artist(ARTIST).await.is_err());
        assert!(catalog(&FakeWeb::new()).artist("spotify:album:x").await.is_err());
    }
}
