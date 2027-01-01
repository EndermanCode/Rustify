//! What can be looked up and changed at Spotify apart from playback: search, library, lists, lyrics,
//! clips, liked songs, playlists and Jams. Asks through `Web` only.

use crate::{protocol::*, web::Web};
use std::{collections::BTreeMap, sync::Arc};

type Result<T> = std::result::Result<T, String>;

const MISSING: &str = "noch nicht umgesetzt";

/// Writes a line for the diagnosis log: what happened, and details without anything personal in them.
pub type Report = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

pub struct Catalog {
    #[allow(dead_code)]
    web: Arc<dyn Web>,
    #[allow(dead_code)]
    report: Report,
}

#[allow(unused_variables)]
impl Catalog {
    pub fn new(web: Arc<dyn Web>, report: Report) -> Self {
        Self { web, report }
    }

    /// Forgets everything that belongs to the account; called at logout.
    pub fn forget(&self) {}

    pub async fn search(&self, query: &str) -> Result<SearchResults> { Err(MISSING.into()) }
    pub async fn library(&self) -> Result<Vec<Entity>> { Err(MISSING.into()) }
    pub async fn playlist(&self, uri: &str) -> Result<TrackList> { Err(MISSING.into()) }
    pub async fn album(&self, uri: &str) -> Result<TrackList> { Err(MISSING.into()) }
    pub async fn more_tracks(&self, uri: &str, offset: usize) -> Result<TrackPage> { Err(MISSING.into()) }
    pub async fn artist(&self, uri: &str) -> Result<ArtistPage> { Err(MISSING.into()) }
    pub async fn lyrics(&self, track_uri: &str) -> Result<Option<Lyrics>> { Err(MISSING.into()) }
    pub async fn clip(&self, track_uri: &str) -> Result<Option<String>> { Err(MISSING.into()) }
    /// Names, covers and lengths of tracks known only by their uri; ones Spotify does not know are missing.
    pub async fn tracks(&self, uris: &[String]) -> Result<Vec<Track>> { Err(MISSING.into()) }
    pub async fn playlist_add(&self, playlist_uri: &str, track_uris: &[String]) -> Result<()> { Err(MISSING.into()) }
    pub async fn playlist_remove(&self, playlist_uri: &str, items: &[PlaylistItem]) -> Result<()> { Err(MISSING.into()) }
    pub async fn liked_add(&self, uris: &[String]) -> Result<()> { Err(MISSING.into()) }
    pub async fn liked_remove(&self, uris: &[String]) -> Result<()> { Err(MISSING.into()) }
    pub async fn liked(&self, uris: &[String]) -> Result<Vec<bool>> { Err(MISSING.into()) }
    pub async fn containing(&self, track_uri: &str, playlist_uris: &[String]) -> Result<BTreeMap<String, bool>> { Err(MISSING.into()) }
    pub async fn jam(&self) -> Result<Option<Jam>> { Err(MISSING.into()) }
    pub async fn jam_start(&self) -> Result<Jam> { Err(MISSING.into()) }
    pub async fn jam_join(&self, token: &str) -> Result<Jam> { Err(MISSING.into()) }
    pub async fn jam_leave(&self) -> Result<()> { Err(MISSING.into()) }
}
