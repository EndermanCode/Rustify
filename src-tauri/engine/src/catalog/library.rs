//! The user's library: liked songs, playlists, albums and artists in one list.

use super::{
    ask::{read, Again, Fail, NO_ANSWER},
    ids,
    liked::ARTISTS,
    lists::{editable, playlist_pictures},
    map, Account, Catalog, Result, AT_ONCE,
};
use crate::{
    protocol::*,
    web::{Ask, Target},
};
use futures_util::{stream, StreamExt};
use librespot_protocol::{metadata as proto, playlist4_external as playlist4};
use serde_json::json;
use std::collections::{HashMap, HashSet};

type Tried<T> = std::result::Result<T, Fail>;

const LIBRARY_PAGE: usize = 100;
/// The library is loaded in this many pages at most; nobody's is longer, and a mistake must not loop for ever.
const LIBRARY_PAGES: usize = 15;
/// The names of this many owners of playlists are looked up, each of which takes a request.
const MOST_OWNERS: usize = 30;
/// Albums and artists beyond this are left out if GraphQL does not work.
const MOST_SAVED: usize = 500;

/// A playlist of the root list, which is the list of the user's playlists.
struct Listed {
    entity: Entity,
    owner: String,
}

impl Catalog {
    pub async fn library(&self) -> Result<Vec<Entity>> {
        let account = self.account();
        let mut ways = self.ask.ways("library");
        let mut found = ways.took("graphql", self.library_by_gql().await);
        if found.is_none() {
            found = ways.took("service", self.library_by_service(&account).await);
        }
        let Some(mut all) = found else { return Err(ways.none(NO_ANSWER)) };
        // The liked songs are there even if Spotify does not list them.
        if !all.iter().any(|entity| entity.uri == LIKED_URI) {
            all.insert(0, map::liked_entity(None));
        }
        Ok(all)
    }

    async fn library_by_gql(&self) -> Tried<Vec<Entity>> {
        let (mut all, mut seen) = (Vec::new(), HashSet::new());
        for page in 0..LIBRARY_PAGES {
            let variables = json!({
                "filters": [], "order": null, "textFilter": "", "features": ["LIKED_SONGS"],
                "limit": LIBRARY_PAGE, "offset": page * LIBRARY_PAGE,
                // What is in folders is shown beside everything else, and the folders themselves are not.
                "flatten": true, "expandedFolders": [], "folderUri": null, "includeFoldersWhenFlattening": false
            });
            let data = match self.gql.query("libraryV3", variables).await {
                Ok(data) => data,
                Err(fail) if page == 0 => return Err(fail),
                // The start of the library is better than none of it.
                Err(_) => break,
            };
            let library = &data["me"]["libraryV3"];
            let Some(items) = library["items"].as_array() else {
                if page == 0 {
                    return Err(Fail::Unreadable("no library"));
                }
                break;
            };
            let before = all.len();
            all.extend(map::library_from_gql(&data).into_iter().filter(|entity| seen.insert(entity.uri.clone())));
            // A page that is not full, or brings nothing new, was the last one.
            let end = library["totalCount"].as_u64().is_some_and(|total| ((page + 1) * LIBRARY_PAGE) as u64 >= total);
            if items.len() < LIBRARY_PAGE || all.len() == before || end {
                break;
            }
        }
        Ok(all)
    }

    async fn library_by_service(&self, account: &Account) -> Tried<Vec<Entity>> {
        let (playlists, songs, artists) = tokio::join!(self.root_list(), self.collection(account), self.read_collection(ARTISTS));
        // Without the playlists it would be no library; the rest may be missing.
        let mut playlists = playlists?;
        let saved = |uris: &[String], kind: &str| -> Vec<String> { uris.iter().filter(|uri| ids::of(uri, kind).is_some()).take(MOST_SAVED).cloned().collect() };
        let albums = songs.as_ref().map(|songs| saved(&songs.uris, "album")).unwrap_or_default();
        let artists = artists.map(|artists| saved(&artists.uris, "artist")).unwrap_or_default();
        let (owners, by_album, by_artist) =
            tokio::join!(self.names_of_owners(account, &playlists), self.extended::<proto::Album>(&albums), self.extended::<proto::Artist>(&artists));
        for listed in &mut playlists {
            if let Some(name) = owners.get(&listed.owner) {
                listed.entity.subtitle = name.clone();
            }
        }
        let count = songs.ok().map(|songs| songs.uris.iter().filter(|uri| ids::is_track(uri)).count());
        let mut all = vec![map::liked_entity(count)];
        all.extend(playlists.into_iter().map(|listed| listed.entity));
        all.extend(albums.iter().filter_map(|uri| map::album_entity(by_album.by_uri.get(uri)?, uri)));
        all.extend(artists.iter().filter_map(|uri| map::artist_entity(by_artist.by_uri.get(uri)?, uri)));
        Ok(all)
    }

    /// The user's playlists, in their order. Folders are left out, what is in them is not.
    async fn root_list(&self) -> Tried<Vec<Listed>> {
        let user = self.ask.username().await?;
        let (mut all, mut seen, mut offset) = (Vec::new(), HashSet::new(), 0);
        for _ in 0..LIBRARY_PAGES {
            let path = format!(
                "/playlist/v2/user/{}/rootlist?decorate=revision,attributes,length,owner,capabilities,status_code&from={offset}&length={LIBRARY_PAGE}",
                ids::encode(&user)
            );
            let answer = match self.ask.get(Ask::get(Target::Spclient(path)), Again::Always).await {
                Err(fail) if offset == 0 => return Err(fail),
                Err(_) => break,
                Ok(answer) => answer,
            };
            let list: playlist4::SelectedListContent = read(&answer.body)?;
            let Some(contents) = list.contents.as_ref() else {
                if offset == 0 && list.length.is_none() {
                    return Err(Fail::Unreadable("no list"));
                }
                break;
            };
            all.extend(contents.items.iter().zip(&contents.meta_items).filter_map(|(item, about)| listed(item, about, &user)).filter(|listed| seen.insert(listed.entity.uri.clone())));
            offset += contents.items.len();
            if contents.items.is_empty() || offset >= usize::try_from(list.length()).unwrap_or(0) {
                break;
            }
        }
        Ok(all)
    }

    async fn names_of_owners(&self, account: &Account, playlists: &[Listed]) -> HashMap<String, String> {
        let mut seen = HashSet::new();
        let owners: Vec<_> = playlists.iter().map(|listed| listed.owner.clone()).filter(|owner| !owner.is_empty() && seen.insert(owner.clone())).take(MOST_OWNERS).collect();
        let name = |owner: String| async move {
            let name = self.display_name(account, &owner).await?;
            Some((owner, name))
        };
        stream::iter(owners).map(name).buffer_unordered(AT_ONCE).filter_map(|found| async { found }).collect().await
    }
}

fn listed(item: &playlist4::Item, about: &playlist4::MetaItem, user: &str) -> Option<Listed> {
    // An older form of the uri names the owner as well.
    let uri = format!("spotify:playlist:{}", ids::of_playlist(item.uri())?);
    let attributes = about.attributes.get_or_default();
    // One that was deleted or is no longer shared has no name.
    if attributes.name().trim().is_empty() {
        return None;
    }
    let owner = about.owner_username().to_string();
    let (image, thumb) = map::card(&playlist_pictures(attributes));
    let editable = editable(&about.capabilities, &owner, attributes.collaborative(), Some(user));
    Some(Listed { entity: Entity { uri, kind: EntityKind::Playlist, name: attributes.name().into(), subtitle: "Playlist".into(), image, thumb, editable }, owner })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::{
            gql::fake::{knows_operations, operation},
            liked::fake::{item as liked, keeps_collection},
            lists::fake::{bytes, part_of},
            metadata::{
                answer_about,
                fake::{album, asked_about},
            },
            testing::{catalog, track},
            wire,
        },
        web::testing::{answer, url, FakeWeb},
    };

    fn entry(n: usize) -> serde_json::Value {
        json!({ "item": { "data": { "uri": format!("spotify:playlist:p{n}"), "name": format!("PL {n}") } } })
    }

    #[tokio::test]
    async fn reads_the_library_from_graphql_to_its_end() {
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "libraryV3", |variables| {
            let offset = variables["offset"].as_u64().unwrap() as usize;
            let mut items: Vec<_> = (offset..230.min(offset + 100)).map(entry).collect();
            if offset == 0 {
                items[0] = json!({ "item": { "data": { "uri": "spotify:collection:tracks", "name": "Liked Songs", "count": 12 } } });
            }
            json!({ "me": { "libraryV3": { "totalCount": 230, "items": items } } })
        });
        let library = catalog(&web).library().await.unwrap();
        assert_eq!(library.len(), 230);
        assert_eq!((library[0].name.as_str(), library[0].subtitle.as_str(), library[0].uri.as_str()), ("Lieblingssongs", "12 Songs", LIKED_URI));
        assert_eq!(library[229].uri, "spotify:playlist:p229");
    }

    #[tokio::test]
    async fn stops_when_a_page_brings_nothing_new_and_keeps_what_there_is() {
        let web = FakeWeb::new();
        knows_operations(&web);
        operation(&web, "libraryV3", |_| json!({ "me": { "libraryV3": { "items": (0..100).map(entry).collect::<Vec<_>>() } } }));
        let library = catalog(&web).library().await.unwrap();
        // The liked songs were missing and are put in front.
        assert_eq!((library.len(), library[0].uri.as_str()), (101, LIKED_URI));
        assert_eq!(web.asked.lock().unwrap().iter().filter(|ask| url(ask).contains("pathfinder")).count(), 2);
    }

    const NAMES: [(&str, &str, &str); 6] = [
        ("spotify:playlist:aaa", "Meine", "tester"),
        ("spotify:start-group:123:Ordner", "", ""),
        ("spotify:user:freundin:playlist:bbb", "Ihre", "freundin"),
        ("spotify:end-group:123", "", ""),
        ("spotify:playlist:ccc", "", "jemand"),
        ("spotify:playlist:ddd", "Top 50", "spotify"),
    ];

    /// Three entries at a time, whatever is asked for.
    fn knows_root_list(web: &FakeWeb) {
        web.on(|ask| {
            let url = url(ask).strip_prefix("/playlist/v2/user/tester/rootlist?")?;
            let from = part_of(url).0;
            let some = &NAMES[from..NAMES.len().min(from + 3)];
            let about = |(_, name, owner): &(&str, &str, &str)| {
                let attributes = playlist4::ListAttributes { name: Some((*name).into()), picture: Some(vec![5; 20]), ..Default::default() };
                playlist4::MetaItem { attributes: Some(attributes).into(), owner_username: Some((*owner).into()), ..Default::default() }
            };
            let contents = playlist4::ListItems {
                pos: Some(from as i32),
                truncated: Some(true),
                items: some.iter().map(|(uri, ..)| playlist4::Item { uri: Some((*uri).into()), ..Default::default() }).collect(),
                meta_items: some.iter().map(about).collect(),
                ..Default::default()
            };
            Some(answer(200, bytes(&playlist4::SelectedListContent { length: Some(NAMES.len() as i32), contents: Some(contents).into(), ..Default::default() })))
        });
    }

    #[tokio::test]
    async fn puts_the_library_together_from_the_services() {
        let web = FakeWeb::new();
        knows_root_list(&web);
        web.json("/profile/tester?", json!({ "name": "Ich" }));
        web.json("/profile/freundin?", json!({ "name": "Freundin" }));
        let (album_uri, artist_uri) = ("spotify:album:0000000000000000000001", "spotify:artist:0000000000000000000002");
        web.on(move |ask| {
            let (texts, _) = wire::fake::request(&ask.body);
            let artists = url(ask) == "/collection/v2/paging" && texts.contains(&(2, ARTISTS.into()));
            artists.then(|| answer(200, wire::fake::page_answer(&[liked(artist_uri, 1)], "", "")))
        });
        keeps_collection(&web, vec![liked(&track(1), 1), liked(album_uri, 2), liked(&track(2), 3)]);
        web.on(move |ask| {
            let about = url(ask).starts_with("/extended-metadata/").then(|| asked_about(ask))?;
            let artist = proto::Artist { name: Some("Band".into()), ..Default::default() };
            Some(answer(200, if about[0].0 == album_uri { answer_about(&[(album_uri.to_string(), album("Alb"))]) } else { answer_about(&[(artist_uri.to_string(), artist)]) }))
        });
        let library = catalog(&web).library().await.unwrap();
        let short: Vec<_> = library.iter().map(|entity| (entity.uri.as_str(), entity.name.as_str(), entity.subtitle.as_str(), entity.editable)).collect();
        assert_eq!(
            short,
            [
                (LIKED_URI, "Lieblingssongs", "2 Songs", None),
                ("spotify:playlist:aaa", "Meine", "Ich", Some(true)),
                ("spotify:playlist:bbb", "Ihre", "Freundin", Some(false)),
                ("spotify:playlist:ddd", "Top 50", "Spotify", Some(false)),
                (album_uri, "Alb", "Album", None),
                (artist_uri, "Band", "Künstler", None),
            ]
        );
        assert_eq!(library[1].image, Some(format!("https://i.scdn.co/image/{}", "05".repeat(20))));
    }

    #[tokio::test]
    async fn playlists_alone_are_a_library_but_nothing_is_not() {
        let web = FakeWeb::new();
        knows_root_list(&web);
        let library = catalog(&web).library().await.unwrap();
        assert_eq!((library.len(), library[0].subtitle.as_str(), library[1].subtitle.as_str()), (4, "Playlist", "Playlist"));
        assert_eq!(catalog(&FakeWeb::new()).library().await, Err(NO_ANSWER.into()));
    }
}
