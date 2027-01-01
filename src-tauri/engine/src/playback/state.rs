//! Turns Spotify's "connect state", the playback state shared by all of the user's devices, into the
//! app's own. Nothing in it is documented, so a missing field yields an empty value.

use crate::protocol::{Device, DeviceKind, PlayerState, RepeatMode, Track, DJ_URI};
use librespot_protocol::{
    connect::{Cluster, DeviceInfo},
    devices::DeviceType,
    player::{PlayerState as Shared, ProvidedTrack},
};
use std::collections::HashMap;

const MAX_QUEUE: usize = 50;
/// What librespot calls an entry of the queue that cannot be played.
const UNAVAILABLE: &str = "unavailable";
/// Full volume, in Spotify's counting.
pub const LOUDEST: f64 = 65535.0;

fn image_url(value: &str) -> Option<String> {
    match value.strip_prefix("spotify:image:") {
        Some(id) => Some(format!("https://i.scdn.co/image/{id}")),
        None => (!value.is_empty()).then(|| value.to_string()),
    }
}

fn filled(value: &str) -> Option<String> {
    (!value.is_empty()).then(|| value.to_string())
}

type Metadata = HashMap<String, String>;

fn text(meta: &Metadata, key: &str) -> Option<String> {
    meta.get(key).and_then(|value| filled(value))
}

fn image(meta: &Metadata, key: &str) -> Option<String> {
    meta.get(key).and_then(|value| image_url(value))
}

fn cover(meta: &Metadata) -> Option<String> {
    image(meta, "image_large_url").or_else(|| image(meta, "image_url")).or_else(|| image(meta, "image_small_url"))
}

fn duration(meta: &Metadata, fallback: i64) -> u64 {
    meta.get("duration").and_then(|value| value.parse().ok()).filter(|ms| *ms > 0).unwrap_or(fallback.max(0) as u64)
}

fn is_song(entry: &ProvidedTrack) -> bool {
    entry.uri.starts_with("spotify:track:")
}

fn track_of(entry: &ProvidedTrack, fallback_duration: i64) -> Option<Track> {
    if !is_song(entry) {
        return None;
    }
    let meta = &entry.metadata;
    let cover = cover(meta);
    let queued = entry.provider == super::queue::QUEUED || meta.get("is_queued").is_some_and(|value| value == "true");
    Some(Track {
        uri: entry.uri.clone(),
        uid: filled(&entry.uid),
        name: text(meta, "title").unwrap_or_default(),
        artists: text(meta, "artist_name").unwrap_or_default(),
        artist_uri: text(meta, "artist_uri").or_else(|| filled(&entry.artist_uri)),
        artist_list: Vec::new(),
        album: text(meta, "album_title").unwrap_or_default(),
        album_uri: text(meta, "album_uri").or_else(|| filled(&entry.album_uri)),
        thumb: image(meta, "image_small_url").filter(|small| Some(small) != cover.as_ref()),
        cover,
        duration_ms: duration(meta, fallback_duration),
        queued,
        provider: filled(&entry.provider),
    })
}

/// Whether the entry playing in the DJ's context is the DJ talking rather than a song. Spotify does not
/// document how it marks that, so two signs count: an entry that is not a track at all, or track details
/// that mention narration.
fn is_narration(entry: &ProvidedTrack) -> bool {
    if entry.uri.is_empty() || entry.uri == "spotify:delimiter" {
        return false;
    }
    let hints = |key: &String| {
        let key = key.to_lowercase();
        key.contains("narrat") || key.contains("commentary")
    };
    !is_song(entry) || entry.metadata.iter().any(|(key, value)| hints(key) && value != "false" && !value.is_empty())
}

/// Stands in for a song while the DJ talks, so the player keeps showing something.
fn narration(entry: &ProvidedTrack, fallback_duration: i64) -> Track {
    Track {
        uri: entry.uri.clone(),
        name: "DJ Ben".into(),
        artists: "Dein DJ von Spotify".into(),
        cover: cover(&entry.metadata),
        duration_ms: duration(&entry.metadata, fallback_duration),
        ..Default::default()
    }
}

fn kind_of(device: &DeviceInfo) -> DeviceKind {
    match device.device_type.enum_value_or_default() {
        DeviceType::COMPUTER | DeviceType::CHROMEBOOK => DeviceKind::Computer,
        DeviceType::SMARTPHONE | DeviceType::TABLET => DeviceKind::Phone,
        DeviceType::SPEAKER | DeviceType::AVR | DeviceType::CAST_AUDIO | DeviceType::AUDIO_DONGLE => DeviceKind::Speaker,
        DeviceType::STB | DeviceType::TV | DeviceType::CAST_VIDEO | DeviceType::GAME_CONSOLE => DeviceKind::Tv,
        _ => DeviceKind::Other,
    }
}

/// The user's devices that can play, this app first.
fn devices(cluster: &Cluster, own: &str) -> Vec<Device> {
    let mut devices: Vec<Device> = cluster
        .device
        .iter()
        .filter(|(_, device)| device.can_play)
        .map(|(id, device)| Device {
            id: id.clone(),
            name: filled(&device.name).unwrap_or_else(|| "Unbenanntes Gerät".into()),
            kind: kind_of(device),
            active: *id == cluster.active_device_id,
            here: id == own,
        })
        .collect();
    devices.sort_by_key(|device| (!device.here, device.name.to_lowercase(), device.id.clone()));
    devices
}

/// Whether the device the shared state calls active still exists. If not, nothing is playing anywhere.
pub fn has_live_device(cluster: &Cluster, own: &str) -> bool {
    let active = &cluster.active_device_id;
    !active.is_empty() && (active == own || cluster.device.contains_key(active))
}

/// What the shared state says, whether or not a device is there to do it.
pub fn intends_to_play(player: &Shared) -> bool {
    player.is_playing && !player.is_paused
}

/// How far the track is, a state that was valid at its own timestamp now being looked at at `server_now`.
pub fn position(player: &Shared, server_now: i64, moving: bool) -> u64 {
    let age = if moving && !player.is_buffering { (server_now - player.timestamp).max(0) } else { 0 };
    let position = (player.position_as_of_timestamp + age).max(0);
    (if player.duration > 0 { position.min(player.duration) } else { position }) as u64
}

pub fn repeat_of(player: &Shared) -> RepeatMode {
    match (player.options.repeating_track, player.options.repeating_context) {
        (true, _) => RepeatMode::Track,
        (_, true) => RepeatMode::Context,
        _ => RepeatMode::Off,
    }
}

/// `own` is this app's device id, `at` the local clock. The server's clock is the cluster's own
/// `server_timestamp_ms`, which has to be the time it is now: it tells how old the position is without
/// depending on this machine's clock being in sync with Spotify's.
pub fn state_of(cluster: &Cluster, own: &str, at: u64) -> PlayerState {
    let player: &Shared = &cluster.player_state;
    let active = filled(&cluster.active_device_id);
    let device = active.as_ref().and_then(|id| cluster.device.get(id));
    // With no device playing, the volume is that of this app: it is what a command would go to.
    let heard = device.or_else(|| cluster.device.get(own));
    // After the app was closed mid-track, Spotify keeps saying "playing" for a device that is gone.
    let is_playing = intends_to_play(player) && has_live_device(cluster, own);
    let dj_speaking = player.context_uri == DJ_URI && is_narration(&player.track);
    PlayerState {
        // A talking DJ that is not a track would otherwise look like nothing playing at all.
        track: track_of(&player.track, player.duration).or_else(|| dj_speaking.then(|| narration(&player.track, player.duration))),
        is_playing,
        position_ms: position(player, cluster.server_timestamp_ms, is_playing),
        at,
        shuffle: player.options.shuffling_context,
        repeat: repeat_of(player),
        volume: heard.map(|device| (f64::from(device.volume) / LOUDEST).min(1.0)),
        queue: player.next_tracks.iter().filter(|entry| entry.provider != UNAVAILABLE).filter_map(|entry| track_of(entry, 0)).take(MAX_QUEUE).collect(),
        context_uri: filled(&player.context_uri),
        dj_speaking,
        active_here: active.as_deref() == Some(own),
        active_device: device.and_then(|device| filled(&device.name)),
        devices: devices(cluster, own),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use librespot_protocol::player::ContextPlayerOptions;
    use protobuf::MessageField;

    pub fn entry(id: &str) -> ProvidedTrack {
        let metadata = [("title", format!("T{id}")), ("artist_name", "Art".into()), ("album_title", "Alb".into()), ("image_large_url", "spotify:image:abc".into()), ("duration", "180000".into())];
        ProvidedTrack { uri: format!("spotify:track:{id}"), uid: format!("u{id}"), metadata: metadata.map(|(key, value)| (key.to_string(), value)).into(), ..Default::default() }
    }

    fn device(name: &str, volume: u32, kind: DeviceType) -> DeviceInfo {
        DeviceInfo { name: name.into(), volume, can_play: true, device_type: kind.into(), ..Default::default() }
    }

    /// Two devices, this one ("me") playing the first of three tracks.
    pub fn cluster() -> Cluster {
        let options = ContextPlayerOptions { shuffling_context: true, repeating_context: true, ..Default::default() };
        let player = Shared {
            timestamp: 10_000,
            position_as_of_timestamp: 30_000,
            duration: 180_000,
            is_playing: true,
            context_uri: "spotify:album:b".into(),
            options: MessageField::some(options),
            track: MessageField::some(entry("1")),
            next_tracks: vec![entry("2"), ProvidedTrack { uri: "spotify:delimiter".into(), ..Default::default() }, entry("3")],
            ..Default::default()
        };
        Cluster {
            active_device_id: "me".into(),
            server_timestamp_ms: 11_000,
            device: [("me".into(), device("Rustify", 32767, DeviceType::COMPUTER)), ("other".into(), device("Handy", 65535, DeviceType::SMARTPHONE))].into(),
            player_state: MessageField::some(player),
            ..Default::default()
        }
    }

    fn with(change: impl FnOnce(&mut Shared)) -> Cluster {
        let mut cluster = cluster();
        change(cluster.player_state.as_mut().unwrap());
        cluster
    }

    #[test]
    fn maps_track_options_queue_and_volume() {
        let state = state_of(&cluster(), "me", 5);
        let track = state.track.unwrap();
        assert_eq!((track.uri.as_str(), track.name.as_str(), track.cover.as_deref(), track.duration_ms), ("spotify:track:1", "T1", Some("https://i.scdn.co/image/abc"), 180_000));
        assert!(state.is_playing && state.shuffle && state.active_here);
        assert_eq!((state.repeat, state.context_uri.as_deref(), state.active_device.as_deref(), state.at), (RepeatMode::Context, Some("spotify:album:b"), Some("Rustify"), 5));
        assert!((state.volume.unwrap() - 0.5).abs() < 0.01);
        assert_eq!(state.queue.iter().map(|track| track.uri.as_str()).collect::<Vec<_>>(), ["spotify:track:2", "spotify:track:3"]);
    }

    #[test]
    fn offers_the_small_cover_for_rows_where_the_state_carries_one() {
        let small = |entry: &mut ProvidedTrack| entry.metadata.insert("image_small_url".into(), "spotify:image:tiny".into());
        let state = state_of(&with(|player| _ = small(player.track.as_mut().unwrap())), "me", 5);
        assert_eq!(state.track.unwrap().thumb.as_deref(), Some("https://i.scdn.co/image/tiny"));
        // Without one, or with nothing but the small one, there is no second picture to offer.
        assert_eq!(state.queue[0].thumb, None);
        let only = with(|player| {
            let track = player.track.as_mut().unwrap();
            track.metadata.clear();
            small(track);
        });
        let track = state_of(&only, "me", 5).track.unwrap();
        assert_eq!((track.cover.as_deref(), track.thumb), (Some("https://i.scdn.co/image/tiny"), None));
    }

    #[test]
    fn keeps_what_tells_one_queue_entry_from_another() {
        let provided = |id: &str, provider: &str| ProvidedTrack { provider: provider.into(), ..entry(id) };
        let state = state_of(&with(|player| player.next_tracks = vec![provided("2", "queue"), provided("3", "context"), entry("4"), provided("5", UNAVAILABLE)]), "me", 0);
        let seen: Vec<_> = state.queue.iter().map(|track| (track.uid.as_deref(), track.provider.as_deref(), track.queued)).collect();
        assert_eq!(seen, [(Some("u2"), Some("queue"), true), (Some("u3"), Some("context"), false), (Some("u4"), None, false)]);
    }

    #[test]
    fn advances_the_position_by_the_age_of_the_state_while_playing_not_while_paused() {
        assert_eq!(state_of(&cluster(), "me", 0).position_ms, 31_000);
        let paused = state_of(&with(|player| player.is_paused = true), "me", 0);
        assert_eq!((paused.is_playing, paused.position_ms), (false, 30_000));
        assert_eq!(state_of(&with(|player| player.is_buffering = true), "me", 0).position_ms, 30_000);
        assert_eq!(state_of(&with(|player| player.timestamp = -900_000), "me", 0).position_ms, 180_000);
    }

    #[test]
    fn knows_when_another_device_is_playing_and_repeat_one_wins_over_repeat_all() {
        let mut elsewhere = with(|player| player.options.as_mut().unwrap().repeating_track = true);
        elsewhere.active_device_id = "other".into();
        let state = state_of(&elsewhere, "me", 0);
        assert_eq!((state.active_here, state.active_device.as_deref(), state.repeat, state.volume), (false, Some("Handy"), RepeatMode::Track, Some(1.0)));
    }

    #[test]
    fn lists_the_devices_that_can_play_this_app_first() {
        let mut cluster = cluster();
        cluster.device.insert("tv".into(), DeviceInfo { can_play: false, ..device("TV", 0, DeviceType::TV) });
        let devices = state_of(&cluster, "me", 0).devices;
        assert_eq!(
            devices,
            [
                Device { id: "me".into(), name: "Rustify".into(), kind: DeviceKind::Computer, active: true, here: true },
                Device { id: "other".into(), name: "Handy".into(), kind: DeviceKind::Phone, active: false, here: false }
            ]
        );
    }

    #[test]
    fn notices_the_dj_talking_as_an_entry_that_is_no_track_or_as_a_marked_track() {
        let episode = || MessageField::some(ProvidedTrack { uri: "spotify:episode:x".into(), ..Default::default() });
        let talk = state_of(
            &with(|player| {
                player.context_uri = DJ_URI.into();
                player.duration = 9000;
                player.track = episode();
            }),
            "me",
            0,
        );
        assert!(talk.dj_speaking);
        assert_eq!(talk.track.map(|track| (track.name, track.duration_ms)), Some(("DJ Ben".into(), 9000)));
        let marked = with(|player| {
            player.context_uri = DJ_URI.into();
            player.track.as_mut().unwrap().metadata.insert("narration.intro".into(), "yes".into());
        });
        let marked = state_of(&marked, "me", 0);
        assert!(marked.dj_speaking && marked.track.unwrap().name == "T1");
        assert!(!state_of(&with(|player| player.context_uri = DJ_URI.into()), "me", 0).dj_speaking);
        // Outside the DJ an entry that is no track stays what it was: nothing to show.
        let other = state_of(&with(|player| player.track = episode()), "me", 0);
        assert!(!other.dj_speaking && other.track.is_none());
    }

    #[test]
    fn copes_with_a_device_that_is_gone_and_with_an_empty_cluster() {
        // The app was closed mid-track: the state still says "playing", on a device that no longer exists.
        for gone in ["old", ""] {
            let state = state_of(&Cluster { active_device_id: gone.into(), ..cluster() }, "me", 0);
            assert_eq!((state.is_playing, state.position_ms, state.active_here), (false, 30_000, false));
            // No device plays, so the volume is this app's own: the slider stays.
            assert!((state.volume.unwrap() - 0.5).abs() < 0.01);
        }
        assert_eq!(state_of(&Cluster::default(), "me", 7), PlayerState { at: 7, ..Default::default() });
    }
}
