//! Turns the answers of Spotify's internal interfaces into the app's own types. These shapes are
//! undocumented and may change, so every access is defensive: a missing field yields an empty value.

use super::ids;
use crate::protocol::*;
use librespot_protocol::metadata as proto;
use serde_json::Value;
use std::collections::HashSet;

/// What the liked songs are called in the app.
pub const LIKED_NAME: &str = "Lieblingssongs";
/// A row shows its picture at 36 to 48 pixels; this is the least that still looks sharp there.
const THUMB_PX: u64 = 64;
/// Sharp enough for a card, without loading the largest file.
const CARD_PX: u64 = 300;

fn text(value: &Value) -> Option<String> {
    value.as_str().filter(|text| !text.is_empty()).map(Into::into)
}

fn items(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

/// A number, also if it is written as text.
fn number(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_str()?.trim().parse().ok())
}

fn millis(value: &Value) -> u64 {
    number(value).map_or(0, |ms| ms.round() as u64)
}

/// One size of a picture.
#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    pub url: String,
    pub width: u64,
}

fn pictures(sources: &Value) -> Vec<Picture> {
    let width = |source: &Value| source["width"].as_f64().or(source["maxWidth"].as_f64()).unwrap_or(0.0) as u64;
    items(sources).iter().filter_map(|source| Some(Picture { url: text(&source["url"])?, width: width(source) })).collect()
}

/// The smallest of the pictures that is at least that wide, or the largest there is.
fn pick(pictures: &[Picture], at_least: u64) -> Option<String> {
    let mut sorted: Vec<_> = pictures.iter().collect();
    sorted.sort_by_key(|picture| picture.width);
    sorted.iter().find(|picture| picture.width >= at_least).or(sorted.last()).map(|picture| picture.url.clone())
}

/// A picture for a card, and a small version of it for rows where Spotify offers one: a few kilobytes
/// instead of the tens or hundreds of the other.
pub fn card(pictures: &[Picture]) -> (Option<String>, Option<String>) {
    let main = pick(pictures, CARD_PX);
    let small = pick(pictures, THUMB_PX).filter(|small| Some(small) != main.as_ref());
    (main, small)
}

/// The artists, and their names joined; the artists one by one only if any of them has a page to link to.
fn artists(list: Vec<Artist>) -> (String, Vec<Artist>) {
    let names = list.iter().map(|artist| artist.name.as_str()).collect::<Vec<_>>().join(", ");
    let linked = list.iter().any(|artist| artist.uri.is_some());
    (names, if linked { list } else { Vec::new() })
}

fn artists_from_gql(value: &Value) -> Vec<Artist> {
    items(&value["items"]).iter().filter_map(|artist| Some(Artist { name: text(&artist["profile"]["name"])?, uri: text(&artist["uri"]) })).collect()
}

fn artist_names(value: &Value) -> String {
    artists(artists_from_gql(value)).0
}

/// What is known of a track's album from around it, for answers that do not repeat it with every track.
#[derive(Default)]
pub struct AlbumAround {
    pub cover: Option<String>,
    pub thumb: Option<String>,
    pub name: String,
    pub uri: Option<String>,
}

pub fn track_from_gql(data: &Value, around: &AlbumAround, uid: Option<String>) -> Option<Track> {
    let uri = text(&data["uri"]).filter(|uri| uri.starts_with("spotify:track:"))?;
    let album = &data["albumOfTrack"];
    let (cover, thumb) = card(&pictures(&album["coverArt"]["sources"]));
    let (names, artist_list) = artists(artists_from_gql(&data["artists"]));
    let duration = &data["duration"]["totalMilliseconds"];
    Some(Track {
        uri,
        uid,
        name: text(&data["name"]).unwrap_or_default(),
        artists: names,
        artist_uri: text(&data["artists"]["items"][0]["uri"]),
        artist_list,
        album: text(&album["name"]).unwrap_or_else(|| around.name.clone()),
        album_uri: text(&album["uri"]).or_else(|| around.uri.clone()),
        thumb: if cover.is_some() { thumb } else { around.thumb.clone() },
        cover: cover.or_else(|| around.cover.clone()),
        duration_ms: millis(if duration.is_null() { &data["trackDuration"]["totalMilliseconds"] } else { duration }),
        ..Track::default()
    })
}

fn can_edit(playlist: &Value) -> Option<bool> {
    playlist["currentUserCapabilities"]["canEditItems"].as_bool()
}

/// Whether this is an address of the liked songs, by whichever of their names.
pub fn is_liked(uri: &str) -> bool {
    uri == LIKED_URI || (uri.starts_with("spotify:user:") && uri.ends_with(":collection"))
}

/// The liked songs as an entry of the library.
pub fn liked_entity(count: Option<usize>) -> Entity {
    Entity {
        uri: LIKED_URI.into(),
        kind: EntityKind::Collection,
        name: LIKED_NAME.into(),
        subtitle: count.map_or_else(|| "Playlist".into(), |count| format!("{count} Songs")),
        image: Some(liked_picture(300)),
        thumb: Some(liked_picture(64)),
        editable: None,
    }
}

/// Spotify's own picture for the liked songs, which comes in 64, 300 and 640 pixels.
pub fn liked_picture(size: u32) -> String {
    format!("https://misc.scdn.co/liked-songs/liked-songs-{size}.png")
}

pub fn entity_from_gql(wrapper: &Value) -> Option<Entity> {
    let data = if wrapper["data"].is_null() { wrapper } else { &wrapper["data"] };
    let uri = text(&data["uri"]).or_else(|| text(&wrapper["_uri"]))?;
    let kind = EntityKind::of(&uri)?;
    let name = text(&data["name"]).unwrap_or_default();
    let (name, subtitle, sources, editable) = match kind {
        EntityKind::Artist => (text(&data["profile"]["name"]).unwrap_or_default(), "Künstler".into(), &data["visuals"]["avatarImage"]["sources"], None),
        EntityKind::Album => {
            let by = artist_names(&data["artists"]);
            (name, if by.is_empty() { "Album".into() } else { by }, &data["coverArt"]["sources"], None)
        }
        EntityKind::Playlist => (name, text(&data["ownerV2"]["data"]["name"]).unwrap_or_else(|| "Playlist".into()), &data["images"]["items"][0]["sources"], can_edit(data)),
        // Folders and saved episodes are addressed like the liked songs, but are nothing that could be shown.
        EntityKind::Collection if is_liked(&uri) => {
            let (image, thumb) = card(&pictures(&data["image"]["sources"]));
            let plain = liked_entity(data["count"].as_u64().map(|count| count as usize));
            return Some(if image.is_some() { Entity { image, thumb, ..plain } } else { plain });
        }
        _ => return None,
    };
    let (image, thumb) = card(&pictures(sources));
    Some(Entity { uri, kind, name, subtitle, image, thumb, editable })
}

/// `top` is the answer of `searchTopResultsList` (mixed hits), `tracks` that of `searchTracks`.
pub fn search_from_gql(top: &Value, tracks: &Value) -> SearchResults {
    let mut out = SearchResults::default();
    let mut seen = HashSet::new();
    let none = AlbumAround::default();
    let mut add = |data: &Value, list: &mut Vec<Track>| {
        if let Some(track) = track_from_gql(data, &none, None).filter(|track| seen.insert(track.uri.clone())) {
            list.push(track);
        }
    };
    for hit in items(&top["searchV2"]["topResultsV2"]["itemsV2"]) {
        add(&hit["item"]["data"], &mut out.tracks);
        let Some(entity) = entity_from_gql(&hit["item"]) else { continue };
        match entity.kind {
            EntityKind::Artist => out.artists.push(entity),
            EntityKind::Album => out.albums.push(entity),
            EntityKind::Playlist => out.playlists.push(entity),
            _ => {}
        }
    }
    for hit in items(&tracks["searchV2"]["tracksV2"]["items"]) {
        add(&hit["item"]["data"], &mut out.tracks);
    }
    out
}

pub fn library_from_gql(data: &Value) -> Vec<Entity> {
    // An entry Spotify can no longer describe (a deleted playlist, say) arrives without a name.
    items(&data["me"]["libraryV3"]["items"]).iter().filter_map(|entry| entity_from_gql(&entry["item"])).filter(|entity| !entity.name.trim().is_empty()).collect()
}

/// How many entries a list has in all: what Spotify says, or what came.
fn total(value: &Value, came: usize) -> usize {
    value.as_u64().map_or(came, |total| total as usize)
}

pub fn playlist_from_gql(data: &Value, uri: &str) -> TrackList {
    let list = &data["playlistV2"];
    let entries = items(&list["content"]["items"]);
    let kind = EntityKind::of(uri).unwrap_or(EntityKind::Playlist);
    let own = text(&list["uri"]).unwrap_or_else(|| uri.into());
    let none = AlbumAround::default();
    TrackList {
        uri: own.clone(),
        context_uri: own,
        kind,
        name: text(&list["name"]).unwrap_or_else(|| if kind == EntityKind::Collection { LIKED_NAME.into() } else { String::new() }),
        subtitle: text(&list["ownerV2"]["data"]["name"]).unwrap_or_default(),
        image: pick(&pictures(&list["images"]["items"][0]["sources"]), CARD_PX),
        tracks: entries.iter().filter_map(|entry| track_from_gql(&entry["itemV2"]["data"], &none, text(&entry["uid"]))).collect(),
        total: total(&list["content"]["totalCount"], entries.len()),
        covered: entries.len(),
        editable: can_edit(list),
    }
}

pub fn album_from_gql(data: &Value) -> TrackList {
    let album = &data["albumUnion"];
    let entries = items(&album["tracksV2"]["items"]);
    let uri = text(&album["uri"]);
    let name = text(&album["name"]).unwrap_or_default();
    let (cover, thumb) = card(&pictures(&album["coverArt"]["sources"]));
    let around = AlbumAround { cover: cover.clone(), thumb, name: name.clone(), uri: uri.clone() };
    TrackList {
        uri: uri.clone().unwrap_or_default(),
        context_uri: uri.unwrap_or_default(),
        kind: EntityKind::Album,
        name,
        subtitle: album_subtitle(&artist_names(&album["artists"]), &year_of(&album["date"])),
        image: cover,
        tracks: entries.iter().filter_map(|entry| track_from_gql(&entry["track"], &around, text(&entry["uid"]))).collect(),
        total: total(&album["tracksV2"]["totalCount"], entries.len()),
        covered: entries.len(),
        editable: None,
    }
}

fn year_of(date: &Value) -> String {
    match &date["year"] {
        Value::Number(year) => year.to_string(),
        Value::String(year) => year.clone(),
        _ => date["isoString"].as_str().and_then(|iso| iso.get(..4)).unwrap_or_default().into(),
    }
}

fn album_subtitle(artists: &str, year: &str) -> String {
    [artists, year].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// An album on the page of its artist, where its year says more than the artist again.
fn release(uri: String, name: String, year: String, image: Option<String>) -> Entity {
    Entity { uri, kind: EntityKind::Album, name, subtitle: if year.is_empty() { "Album".into() } else { year }, image, thumb: None, editable: None }
}

pub fn artist_from_gql(data: &Value) -> ArtistPage {
    let artist = &data["artistUnion"];
    let disco = &artist["discography"];
    let popular = items(&disco["popularReleasesAlbums"]["items"]).iter();
    let rest = items(&disco["albums"]["items"]).iter().flat_map(|group| items(&group["releases"]["items"]));
    let mut seen = HashSet::new();
    let albums = popular
        .chain(rest)
        .filter_map(|album| {
            let uri = text(&album["uri"]).filter(|uri| seen.insert(uri.clone()))?;
            Some(release(uri, text(&album["name"]).unwrap_or_default(), year_of(&album["date"]), pick(&pictures(&album["coverArt"]["sources"]), CARD_PX)))
        })
        .collect();
    ArtistPage {
        uri: text(&artist["uri"]).unwrap_or_default(),
        name: text(&artist["profile"]["name"]).unwrap_or_default(),
        image: pick(&pictures(&artist["visuals"]["avatarImage"]["sources"]), CARD_PX),
        top_tracks: items(&disco["topTracks"]["items"]).iter().filter_map(|item| track_from_gql(&item["track"], &AlbumAround::default(), None)).collect(),
        albums,
    }
}

pub fn lyrics_from_json(json: &Value) -> Option<Lyrics> {
    let lyrics = &json["lyrics"];
    // Spotify marks instrumental gaps with a lone note sign.
    let words = |line: &Value| line["words"].as_str().filter(|words| *words != "♪").unwrap_or_default().to_string();
    let lines: Vec<_> = items(&lyrics["lines"]).iter().map(|line| LyricLine { t: millis(&line["startTimeMs"]), text: words(line) }).collect();
    let synced = matches!(lyrics["syncType"].as_str(), Some("LINE_SYNCED" | "SYLLABLE_SYNCED"));
    (!lines.is_empty()).then_some(Lyrics { synced, lines })
}

fn cover_url(file_id: &str) -> String {
    format!("https://i.scdn.co/image/{file_id}")
}

/// What the metadata service says about a track, in whichever form.
struct Details {
    name: String,
    artists: Vec<Artist>,
    album: String,
    album_uri: Option<String>,
    covers: Vec<Picture>,
    duration_ms: u64,
}

impl Details {
    fn track(self, uri: &str) -> Option<Track> {
        if self.name.is_empty() {
            return None;
        }
        // The stage shows the cover of what is playing, so the largest is taken here.
        let largest = self.covers.iter().rev().max_by_key(|picture| picture.width).map(|picture| picture.url.clone());
        let thumb = pick(&self.covers, THUMB_PX).filter(|small| Some(small) != largest.as_ref());
        let artist_uri = self.artists.first().and_then(|artist| artist.uri.clone());
        let (names, artist_list) = artists(self.artists.into_iter().filter(|artist| !artist.name.is_empty()).collect());
        Some(Track {
            uri: uri.into(),
            name: self.name,
            artists: names,
            artist_uri,
            artist_list,
            album: self.album,
            album_uri: self.album_uri,
            cover: largest,
            thumb,
            duration_ms: self.duration_ms,
            ..Track::default()
        })
    }
}

/// `json` is the metadata service's answer for one track, `uri` the track that was asked for.
pub fn track_from_json(json: &Value, uri: &str) -> Option<Track> {
    let linked = |kind: &str, gid: &Value| Some(format!("spotify:{kind}:{}", ids::from_hex(gid.as_str()?)?));
    let album = &json["album"];
    let cover = |image: &Value| Some(Picture { url: cover_url(image["file_id"].as_str().filter(|id| !id.is_empty())?), width: image["width"].as_f64().unwrap_or(0.0) as u64 });
    Details {
        name: text(&json["name"])?,
        artists: items(&json["artist"]).iter().map(|artist| Artist { name: text(&artist["name"]).unwrap_or_default(), uri: linked("artist", &artist["gid"]) }).collect(),
        album: text(&album["name"]).unwrap_or_default(),
        album_uri: linked("album", &album["gid"]),
        covers: items(&album["cover_group"]["image"]).iter().filter_map(cover).collect(),
        duration_ms: millis(&json["duration"]),
    }
    .track(uri)
}

pub fn uri_of(kind: &str, gid: &[u8]) -> Option<String> {
    Some(format!("spotify:{kind}:{}", ids::from_gid(gid)?))
}

fn pictures_of<'a>(images: impl IntoIterator<Item = &'a proto::Image>) -> Vec<Picture> {
    use proto::image::Size;
    let width = |image: &proto::Image| match u64::try_from(image.width()).unwrap_or(0) {
        0 => match image.size() {
            Size::SMALL => 64,
            Size::DEFAULT => 300,
            Size::LARGE => 640,
            Size::XLARGE => 1000,
        },
        width => width,
    };
    images.into_iter().filter(|image| !image.file_id().is_empty()).map(|image| Picture { url: cover_url(&ids::hex(image.file_id())), width: width(image) }).collect()
}

fn artists_of(list: &[proto::Artist]) -> Vec<Artist> {
    list.iter().map(|artist| Artist { name: artist.name().into(), uri: uri_of("artist", artist.gid()) }).collect()
}

pub fn track_from_proto(track: &proto::Track, uri: &str) -> Option<Track> {
    let album = track.album.get_or_default();
    Details {
        name: track.name().into(),
        artists: artists_of(&track.artist),
        album: album.name().into(),
        album_uri: uri_of("album", album.gid()),
        covers: pictures_of(&album.cover_group.get_or_default().image),
        duration_ms: u64::try_from(track.duration()).unwrap_or(0),
    }
    .track(uri)
}

fn proto_year(album: &proto::Album) -> String {
    match album.date.get_or_default().year() {
        year if year > 0 => year.to_string(),
        _ => String::new(),
    }
}

/// An album without its tracks.
pub fn album_from_proto(album: &proto::Album, uri: &str) -> Option<TrackList> {
    if album.name().is_empty() {
        return None;
    }
    Some(TrackList {
        uri: uri.into(),
        context_uri: uri.into(),
        kind: EntityKind::Album,
        name: album.name().into(),
        subtitle: album_subtitle(&artists(artists_of(&album.artist)).0, &proto_year(album)),
        image: card(&pictures_of(&album.cover_group.get_or_default().image)).0,
        tracks: Vec::new(),
        total: 0,
        covered: 0,
        editable: None,
    })
}

/// An album as an entry of the library.
pub fn album_entity(album: &proto::Album, uri: &str) -> Option<Entity> {
    let (image, thumb) = card(&pictures_of(&album.cover_group.get_or_default().image));
    let by = artists(artists_of(&album.artist)).0;
    let subtitle = if by.is_empty() { "Album".into() } else { by };
    (!album.name().is_empty()).then(|| Entity { uri: uri.into(), kind: EntityKind::Album, name: album.name().into(), subtitle, image, thumb, editable: None })
}

/// An album as an entry of its artist's page.
pub fn release_from_proto(album: &proto::Album, uri: &str) -> Option<Entity> {
    (!album.name().is_empty()).then(|| release(uri.into(), album.name().into(), proto_year(album), card(&pictures_of(&album.cover_group.get_or_default().image)).0))
}

/// An artist as an entry of the library.
pub fn artist_entity(artist: &proto::Artist, uri: &str) -> Option<Entity> {
    let (image, thumb) = card(&pictures_of(artist.portrait_group.get_or_default().image.iter().chain(&artist.portrait)));
    (!artist.name().is_empty()).then(|| Entity { uri: uri.into(), kind: EntityKind::Artist, name: artist.name().into(), subtitle: "Künstler".into(), image, thumb, editable: None })
}

/// Fills in what another device left out about a track it plays, from separately loaded details.
pub fn complete_track(track: Track, details: Option<&Track>) -> Track {
    let Some(details) = details else { return track };
    let or = |own: String, other: &String| if own.is_empty() { other.clone() } else { own };
    Track {
        name: or(track.name, &details.name),
        artists: or(track.artists, &details.artists),
        artist_uri: track.artist_uri.or_else(|| details.artist_uri.clone()),
        artist_list: if track.artist_list.is_empty() { details.artist_list.clone() } else { track.artist_list },
        album: or(track.album, &details.album),
        album_uri: track.album_uri.or_else(|| details.album_uri.clone()),
        cover: track.cover.or_else(|| details.cover.clone()),
        thumb: track.thumb.or_else(|| details.thumb.clone()),
        duration_ms: if track.duration_ms == 0 { details.duration_ms } else { track.duration_ms },
        ..track
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::testing::{gql_track, pictures};
    use serde_json::json;

    fn plain(data: Value) -> Option<Track> {
        track_from_gql(&data, &AlbumAround::default(), None)
    }

    fn with(mut track: Value, name: &str, value: Value) -> Value {
        track[name] = value;
        track
    }

    fn some(text: &str) -> Option<String> {
        Some(text.into())
    }

    #[test]
    fn maps_a_track_with_a_mid_sized_cover_and_a_small_one_for_rows() {
        let track = plain(gql_track("spotify:track:t1")).unwrap();
        // As the UI gets it, which is what counts.
        assert_eq!(
            serde_json::to_value(track).unwrap(),
            json!({
                "uri": "spotify:track:t1",
                "name": "Song t1",
                "artists": "One, Two",
                "artistUri": "spotify:artist:a1",
                "artistList": [{ "name": "One", "uri": "spotify:artist:a1" }, { "name": "Two" }],
                "album": "Album",
                "albumUri": "spotify:album:al1",
                "cover": "mid",
                "thumb": "small",
                "durationMs": 200_000
            })
        );
    }

    #[test]
    fn names_no_artists_one_by_one_where_none_has_a_page() {
        let track = plain(with(gql_track("spotify:track:t1"), "artists", json!({ "items": [{ "profile": { "name": "One" } }] }))).unwrap();
        assert_eq!((track.artists.as_str(), track.artist_list.len()), ("One", 0));
    }

    #[test]
    fn offers_no_small_cover_where_there_is_only_one_picture_or_none() {
        let single = plain(with(gql_track("spotify:track:t1"), "albumOfTrack", json!({ "name": "Album", "coverArt": { "sources": [{ "url": "only" }] } }))).unwrap();
        assert_eq!((single.cover, single.thumb), (some("only"), None));
        let around = AlbumAround { cover: some("c"), ..Default::default() };
        let none = track_from_gql(&json!({ "uri": "spotify:track:t2", "name": "X" }), &around, None).unwrap();
        assert_eq!((none.cover, none.thumb), (some("c"), None));
    }

    #[test]
    fn reads_the_playlist_duration_and_falls_back_to_the_given_album() {
        let around = AlbumAround { cover: some("c"), name: "A".into(), uri: some("u"), thumb: None };
        let track = track_from_gql(&json!({ "uri": "spotify:track:t2", "name": "X", "trackDuration": { "totalMilliseconds": 5 } }), &around, some("uid9")).unwrap();
        assert_eq!((track.duration_ms, track.cover, track.album.as_str(), track.album_uri, track.uid, track.artists.as_str()), (5, some("c"), "A", some("u"), some("uid9"), ""));
    }

    #[test]
    fn rejects_episodes_missing_data_and_non_tracks() {
        for data in [json!({ "uri": "spotify:episode:e1" }), Value::Null, json!({}), json!([1]), json!({ "uri": 5 })] {
            assert_eq!(plain(data), None);
        }
    }

    #[test]
    fn maps_each_kind_of_entity() {
        let artist = entity_from_gql(&json!({ "data": { "uri": "spotify:artist:a", "profile": { "name": "Art" }, "visuals": { "avatarImage": { "sources": pictures() } } } })).unwrap();
        assert_eq!(serde_json::to_value(artist).unwrap(), json!({ "uri": "spotify:artist:a", "kind": "artist", "name": "Art", "subtitle": "Künstler", "image": "mid", "thumb": "small" }));
        let album = entity_from_gql(&json!({ "data": { "uri": "spotify:album:b", "name": "Alb", "artists": { "items": [{ "profile": { "name": "Art" } }] }, "coverArt": { "sources": pictures() } } })).unwrap();
        assert_eq!((album.kind, album.subtitle.as_str()), (EntityKind::Album, "Art"));
        let playlist = json!({ "uri": "spotify:playlist:p", "name": "PL", "ownerV2": { "data": { "name": "Me" } }, "images": { "items": [{ "sources": [{ "url": "only" }] }] } });
        let playlist = entity_from_gql(&json!({ "data": playlist })).unwrap();
        assert_eq!((playlist.kind, playlist.subtitle.as_str(), playlist.image), (EntityKind::Playlist, "Me", some("only")));
    }

    #[test]
    fn the_liked_songs_have_one_address_and_name() {
        for uri in ["spotify:collection:tracks", "spotify:user:somebody:collection"] {
            let liked = entity_from_gql(&json!({ "data": { "uri": uri, "name": "Liked Songs", "count": 12 } })).unwrap();
            assert_eq!((liked.uri.as_str(), liked.kind, liked.name.as_str(), liked.subtitle.as_str()), (LIKED_URI, EntityKind::Collection, "Lieblingssongs", "12 Songs"));
        }
        // Folders and saved episodes are addressed alike and are something else.
        for uri in ["spotify:user:somebody:folder:abc", "spotify:collection:your-episodes"] {
            assert_eq!(entity_from_gql(&json!({ "data": { "uri": uri, "name": "X" } })), None);
        }
    }

    #[test]
    fn uses_the_uri_of_the_wrapper_and_skips_unknown_things() {
        assert_eq!(entity_from_gql(&json!({ "_uri": "spotify:artist:z", "data": { "profile": { "name": "Z" } } })).unwrap().uri, "spotify:artist:z");
        assert_eq!(entity_from_gql(&json!({ "data": { "uri": "spotify:show:s" } })), None);
        assert_eq!(entity_from_gql(&Value::Null), None);
    }

    #[test]
    fn groups_mixed_hits_and_merges_the_tracks_without_duplicates() {
        let hit = |data: Value| json!({ "item": { "data": data } });
        let (one, two) = (gql_track("spotify:track:t1"), gql_track("spotify:track:t2"));
        let top = json!({ "searchV2": { "topResultsV2": { "itemsV2": [
            hit(json!({ "uri": "spotify:artist:a", "profile": { "name": "Art" } })),
            hit(one.clone()),
            hit(json!({ "uri": "spotify:album:b", "name": "Alb" })),
            hit(json!({ "uri": "spotify:playlist:p", "name": "PL" })),
            hit(json!({ "uri": "spotify:show:s" })),
            { "item": null }
        ] } } });
        let tracks = json!({ "searchV2": { "tracksV2": { "items": [hit(one), hit(two)] } } });
        let found = search_from_gql(&top, &tracks);
        assert_eq!(found.tracks.iter().map(|track| track.uri.as_str()).collect::<Vec<_>>(), ["spotify:track:t1", "spotify:track:t2"]);
        assert_eq!((found.artists.len(), found.albums.len(), found.playlists.len()), (1, 1, 1));
        assert_eq!(search_from_gql(&Value::Null, &Value::Null), SearchResults::default());
        assert_eq!(search_from_gql(&top, &Value::Null).tracks.len(), 1);
    }

    #[test]
    fn maps_the_library_and_drops_unknown_entries() {
        let data = json!({ "me": { "libraryV3": { "items": [
            { "item": { "data": { "uri": "spotify:playlist:p", "name": "PL" } } },
            { "item": { "data": { "uri": "spotify:show:s" } } },
            { "item": { "__typename": "NotFound", "_uri": "spotify:playlist:gone" } },
            {}
        ] } } });
        assert_eq!(library_from_gql(&data).iter().map(|entity| entity.uri.as_str()).collect::<Vec<_>>(), ["spotify:playlist:p"]);
        assert!(library_from_gql(&Value::Null).is_empty());
    }

    #[test]
    fn maps_a_playlist_with_uids_and_total() {
        let entries = json!([{ "uid": "u1", "itemV2": { "data": gql_track("spotify:track:t1") } }, { "uid": "u2", "itemV2": { "data": { "uri": "spotify:episode:e" } } }]);
        let data = json!({ "playlistV2": { "uri": "spotify:playlist:p", "name": "PL", "ownerV2": { "data": { "name": "Me" } }, "content": { "totalCount": 40, "items": entries } } });
        let list = playlist_from_gql(&data, "spotify:playlist:p");
        assert_eq!((list.context_uri.as_str(), list.kind, list.name.as_str(), list.subtitle.as_str(), list.total, list.covered), ("spotify:playlist:p", EntityKind::Playlist, "PL", "Me", 40, 2));
        assert_eq!((list.tracks.len(), list.tracks[0].uid.as_deref()), (1, Some("u1")));
        let json = serde_json::to_value(&list).unwrap();
        assert_eq!((&json["contextUri"], &json["covered"], &json["image"]), (&json!("spotify:playlist:p"), &json!(2), &Value::Null));
        // What Spotify did not say is left out, not null.
        assert!(json.get("editable").is_none());
    }

    #[test]
    fn names_the_liked_songs_when_spotify_sends_no_name() {
        let list = playlist_from_gql(&json!({ "playlistV2": { "content": { "items": [] } } }), LIKED_URI);
        assert_eq!((list.kind, list.name.as_str(), list.total), (EntityKind::Collection, "Lieblingssongs", 0));
    }

    #[test]
    fn gives_album_tracks_the_cover_and_name_of_the_album() {
        let entry = json!({ "uid": "x", "track": { "uri": "spotify:track:t", "name": "S", "artists": { "items": [] }, "duration": { "totalMilliseconds": 9 } } });
        let data = json!({ "albumUnion": {
            "uri": "spotify:album:b", "name": "Alb", "date": { "isoString": "2001-03-12T00:00:00Z" }, "artists": { "items": [{ "profile": { "name": "Art" } }] },
            "coverArt": { "sources": pictures() }, "tracksV2": { "totalCount": 1, "items": [entry] }
        } });
        let album = album_from_gql(&data);
        assert_eq!((album.subtitle.as_str(), album.image, album.total), ("Art · 2001", some("mid"), 1));
        let track = &album.tracks[0];
        assert_eq!((track.cover.as_deref(), track.thumb.as_deref(), track.album.as_str(), track.album_uri.as_deref(), track.uid.as_deref()), (Some("mid"), Some("small"), "Alb", Some("spotify:album:b"), Some("x")));
    }

    #[test]
    fn collects_an_artist_page_and_removes_duplicate_releases() {
        let release = json!({ "uri": "spotify:album:b", "name": "Alb", "date": { "year": 2001 }, "coverArt": { "sources": pictures() } });
        let data = json!({ "artistUnion": { "uri": "spotify:artist:a", "profile": { "name": "Art" }, "discography": {
            "topTracks": { "items": [{ "track": gql_track("spotify:track:t1") }] },
            "popularReleasesAlbums": { "items": [release] },
            "albums": { "items": [{ "releases": { "items": [release, { "uri": "spotify:album:c", "name": "C" }] } }] }
        } } });
        let page = artist_from_gql(&data);
        assert_eq!(page.top_tracks.len(), 1);
        assert_eq!(page.albums.iter().map(|album| (album.uri.as_str(), album.subtitle.as_str())).collect::<Vec<_>>(), [("spotify:album:b", "2001"), ("spotify:album:c", "Album")]);
        let none = artist_from_gql(&Value::Null);
        assert!(none.name.is_empty() && none.top_tracks.is_empty() && none.albums.is_empty());
    }

    #[test]
    fn maps_synced_lyrics_and_turns_the_note_sign_into_a_gap() {
        let lines = json!([{ "startTimeMs": "1200", "words": "Hi" }, { "startTimeMs": 5000, "words": "♪" }]);
        let lyrics = lyrics_from_json(&json!({ "lyrics": { "syncType": "LINE_SYNCED", "lines": lines } })).unwrap();
        assert_eq!(serde_json::to_value(lyrics).unwrap(), json!({ "synced": true, "lines": [{ "t": 1200, "text": "Hi" }, { "t": 5000, "text": "" }] }));
        let unsynced = lyrics_from_json(&json!({ "lyrics": { "syncType": "UNSYNCED", "lines": [{ "startTimeMs": "0", "words": "a" }] } })).unwrap();
        assert!(!unsynced.synced);
        assert_eq!(lyrics_from_json(&json!({ "lyrics": { "lines": [] } })), None);
        assert_eq!(lyrics_from_json(&Value::Null), None);
    }

    #[test]
    fn reads_whether_a_playlist_may_be_changed_and_leaves_it_open_when_spotify_does_not_say() {
        let playlist = |may: Value| entity_from_gql(&json!({ "data": { "uri": "spotify:playlist:p", "name": "P", "currentUserCapabilities": may } })).unwrap().editable;
        assert_eq!([playlist(json!({ "canEditItems": true })), playlist(json!({ "canEditItems": false })), playlist(Value::Null)], [Some(true), Some(false), None]);
        let list = playlist_from_gql(&json!({ "playlistV2": { "currentUserCapabilities": { "canEditItems": false } } }), "spotify:playlist:p");
        assert_eq!(list.editable, Some(false));
    }

    fn from_service() -> Value {
        let gid = format!("{:032x}", 1);
        let images = json!([{ "file_id": "small", "width": 64 }, { "file_id": "big", "width": 640 }, { "width": 300 }]);
        json!({ "name": "Song", "duration": 200_000, "artist": [{ "gid": gid, "name": "A" }, { "name": "B" }], "album": { "gid": gid, "name": "Alb", "cover_group": { "image": images } } })
    }

    #[test]
    fn maps_the_metadata_services_answer_with_the_largest_cover_and_a_small_one() {
        assert_eq!(
            serde_json::to_value(track_from_json(&from_service(), "spotify:track:x")).unwrap(),
            json!({
                "uri": "spotify:track:x", "name": "Song", "artists": "A, B",
                "artistUri": "spotify:artist:0000000000000000000001",
                "artistList": [{ "name": "A", "uri": "spotify:artist:0000000000000000000001" }, { "name": "B" }],
                "album": "Alb", "albumUri": "spotify:album:0000000000000000000001",
                "cover": "https://i.scdn.co/image/big", "thumb": "https://i.scdn.co/image/small", "durationMs": 200_000
            })
        );
    }

    #[test]
    fn copes_with_missing_parts_and_rejects_an_answer_without_a_name() {
        let solo = track_from_json(&json!({ "name": "Solo" }), "u").unwrap();
        assert_eq!(solo, Track { uri: "u".into(), name: "Solo".into(), ..Default::default() });
        assert_eq!(track_from_json(&json!({}), "u"), None);
        assert_eq!(track_from_json(&Value::Null, "u"), None);
        assert_eq!(track_from_proto(&Default::default(), "u"), None);
    }

    #[test]
    fn takes_the_width_of_a_picture_from_its_size_if_it_is_not_told() {
        let image = |size, id| proto::Image { file_id: Some(vec![id]), size: Some(proto::image::Size::into(size)), ..Default::default() };
        let found = pictures_of(&[image(proto::image::Size::SMALL, 1), image(proto::image::Size::DEFAULT, 2), image(proto::image::Size::LARGE, 3), Default::default()]);
        assert_eq!(found.iter().map(|picture| picture.width).collect::<Vec<_>>(), [64, 300, 640]);
        assert_eq!(card(&found), (some("https://i.scdn.co/image/02"), some("https://i.scdn.co/image/01")));
    }

    #[test]
    fn completes_a_bare_track_without_overwriting_what_is_known() {
        let details = track_from_json(&from_service(), "spotify:track:x");
        let bare = Track { uri: "spotify:track:x".into(), uid: some("u1"), duration_ms: 218_000, ..Default::default() };
        let full = complete_track(bare.clone(), details.as_ref());
        assert_eq!((full.uid.as_deref(), full.name.as_str(), full.artists.as_str(), full.cover.as_deref(), full.duration_ms), (Some("u1"), "Song", "A, B", Some("https://i.scdn.co/image/big"), 218_000));
        assert_eq!(full.thumb.as_deref(), Some("https://i.scdn.co/image/small"));
        assert_eq!(complete_track(Track { name: "Own".into(), ..bare.clone() }, details.as_ref()).name, "Own");
        assert_eq!(complete_track(bare.clone(), None), bare);
    }
}
