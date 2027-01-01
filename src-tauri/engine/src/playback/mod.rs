//! Login, connection, sound and everything that changes what is playing, here or on another device.

use crate::{
    catalog::{Catalog, Report},
    protocol::*,
    web::SpotifyWeb,
    Config, Listener,
};
use std::sync::Arc;

type Result<T> = std::result::Result<T, String>;

const MISSING: &str = "noch nicht umgesetzt";

/// Where a track goes in the queue: see `QueuePlace` in `src/core/queue.ts`.
pub type QueuePlace = serde_json::Value;

pub struct Playback {
    #[allow(dead_code)]
    listener: Arc<dyn Listener>,
}

#[allow(unused_variables)]
impl Playback {
    /// Starts connecting in the background. `web` is given the session as soon as there is one; `catalog`
    /// knows the names of tracks Spotify only mentions by uri.
    pub fn start(config: Config, listener: Arc<dyn Listener>, web: Arc<SpotifyWeb>, catalog: Arc<Catalog>, report: Report) -> Arc<Self> {
        Arc::new(Self { listener })
    }

    /// Has the user log in, in their browser. Returns once the browser is asked to open.
    pub async fn login(&self) -> Result<()> { Err(MISSING.into()) }
    /// Ends the session and forgets the login.
    pub async fn logout(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn play(&self, request: PlayRequest) -> Result<()> { Err(MISSING.into()) }
    pub async fn queue_add(&self, track_uri: &str) -> Result<()> { Err(MISSING.into()) }
    pub async fn queue_move(&self, entry: QueueEntry, place: QueuePlace) -> Result<()> { Err(MISSING.into()) }
    pub async fn queue_insert(&self, track_uri: &str, place: Option<QueuePlace>) -> Result<()> { Err(MISSING.into()) }
    pub async fn skip_to(&self, entry: QueueEntry) -> Result<()> { Err(MISSING.into()) }
    pub async fn toggle(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn pause(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn resume(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn next(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn previous(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn seek(&self, ms: u64) -> Result<()> { Err(MISSING.into()) }
    pub async fn set_shuffle(&self, on: bool) -> Result<()> { Err(MISSING.into()) }
    pub async fn set_repeat(&self, mode: RepeatMode) -> Result<()> { Err(MISSING.into()) }
    pub async fn set_volume(&self, volume: f64, here: bool) -> Result<()> { Err(MISSING.into()) }
    pub async fn take_over(&self) -> Result<()> { Err(MISSING.into()) }
    pub async fn transfer_to(&self, device_id: &str) -> Result<()> { Err(MISSING.into()) }
    /// Stops the sound and says goodbye to Spotify; called when the app quits.
    pub async fn shutdown(&self) {}
}
