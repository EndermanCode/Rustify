//! Contract between the UI and the engine: the same types as `src/core/protocol.ts`, in the same JSON.

use serde::{Deserialize, Serialize};

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Track {
    pub uri: String,
    /// Tells one entry of a list from another of the same track.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uid: Option<String>,
    pub name: String,
    /// The names of the artists, joined.
    pub artists: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_uri: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub artist_list: Vec<Artist>,
    pub album: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_uri: Option<String>,
    pub cover: Option<String>,
    /// A small version of the cover, for rows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb: Option<String>,
    pub duration_ms: u64,
    /// In the queue: put there by the user, not by the list that is playing.
    #[serde(skip_serializing_if = "is_false")]
    pub queued: bool,
    /// In the queue: where the entry comes from ("context", "queue", "autoplay").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Artist {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
}

/// What tells one entry of the queue from the others.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct QueueEntry {
    pub uri: String,
    pub uid: Option<String>,
    pub provider: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RepeatMode {
    #[default]
    Off,
    Context,
    Track,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    Computer,
    Phone,
    Speaker,
    Tv,
    Other,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: DeviceKind,
    pub active: bool,
    pub here: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    pub track: Option<Track>,
    pub is_playing: bool,
    pub position_ms: u64,
    /// The clock (ms since 1970) at which `position_ms` was valid.
    pub at: u64,
    pub shuffle: bool,
    pub repeat: RepeatMode,
    /// 0..1, or none when unknown.
    pub volume: Option<f64>,
    pub queue: Vec<Track>,
    pub context_uri: Option<String>,
    pub dj_speaking: bool,
    pub active_here: bool,
    pub active_device: Option<String>,
    pub devices: Vec<Device>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// None until the engine knows.
    pub logged_in: Option<bool>,
    pub ready: bool,
    /// Spotify refuses this session the keys to its music; the engine has paused.
    pub blocked: bool,
    /// Different for every start of the engine.
    pub boot: String,
    /// Always true here: tells the UI that it talks to this engine and not to Spotify's web player.
    pub native: bool,
    /// Why there is no connection or the login failed, in words for the user.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EntityKind {
    Track,
    Artist,
    Album,
    Playlist,
    Collection,
}

impl EntityKind {
    pub fn of(uri: &str) -> Option<Self> {
        match uri.split(':').nth(1)? {
            "user" | "collection" => Some(Self::Collection),
            "track" => Some(Self::Track),
            "artist" => Some(Self::Artist),
            "album" => Some(Self::Album),
            "playlist" => Some(Self::Playlist),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entity {
    pub uri: String,
    pub kind: EntityKind,
    pub name: String,
    pub subtitle: String,
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editable: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct SearchResults {
    pub tracks: Vec<Track>,
    pub artists: Vec<Entity>,
    pub albums: Vec<Entity>,
    pub playlists: Vec<Entity>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackList {
    pub uri: String,
    /// What to hand to the player to play this list.
    pub context_uri: String,
    pub kind: EntityKind,
    pub name: String,
    pub subtitle: String,
    pub image: Option<String>,
    pub tracks: Vec<Track>,
    /// How many entries the list has at Spotify, including ones that cannot be shown.
    pub total: usize,
    /// How many of those entries `tracks` stands for; where loading more carries on.
    pub covered: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editable: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct TrackPage {
    pub tracks: Vec<Track>,
    pub covered: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistPage {
    pub uri: String,
    pub name: String,
    pub image: Option<String>,
    pub top_tracks: Vec<Track>,
    pub albums: Vec<Entity>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LyricLine {
    pub t: u64,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Lyrics {
    pub synced: bool,
    pub lines: Vec<LyricLine>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct JamMember {
    pub id: String,
    pub name: String,
    pub image: Option<String>,
    pub host: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Jam {
    pub id: String,
    pub token: String,
    pub link: String,
    pub code: String,
    pub mine: bool,
    pub members: Vec<JamMember>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlayRequest {
    pub context_uri: String,
    pub track_uri: Option<String>,
    pub track_uid: Option<String>,
    pub index: Option<u32>,
}

/// An entry to take out of a playlist; without a uid every entry of the track is meant.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct PlaylistItem {
    pub uri: String,
    pub uid: Option<String>,
}

pub const LIKED_URI: &str = "spotify:collection:tracks";
pub const DJ_URI: &str = "spotify:playlist:37i9dQZF1EYkqdzj48dyYq";
