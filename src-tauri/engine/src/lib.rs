//! Rustify's own Spotify engine, in Rust from the login to the loudspeaker. It takes the place of
//! Spotify's web player in a hidden window and speaks the same protocol (`src/core/protocol.ts`).
//!
//! The crate knows nothing of Tauri: the shell gives it a `Listener` for its news and hands it the UI's
//! calls by name. `playback` is everything about what is playing, `catalog` everything else.

pub mod catalog;
pub mod playback;
pub mod protocol;
pub mod web;

use catalog::{Catalog, Report};
use playback::Playback;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{path::PathBuf, sync::Arc};

/// Hears what the engine has to say. Called from the engine's tasks; must not block.
pub trait Listener: Send + Sync + 'static {
    fn status(&self, status: &protocol::EngineStatus);
    fn state(&self, state: &protocol::PlayerState);
    /// A line for the diagnosis log: no tokens, nothing personal.
    fn log(&self, message: &str, data: Value);
}

#[derive(Clone, Debug)]
pub struct Config {
    /// Where the login is kept.
    pub data_dir: PathBuf,
    /// Where music already loaded is kept.
    pub cache_dir: PathBuf,
    /// What the user's other devices call this one.
    pub device_name: String,
    /// Somebody else makes the sound, see `Engine::silence`.
    pub silent: bool,
}

pub struct Engine {
    playback: Arc<Playback>,
    catalog: Arc<Catalog>,
}

/// One argument of a call; a missing one is null, as in JavaScript.
fn arg<T: DeserializeOwned>(args: &[Value], index: usize) -> Result<T, String> {
    T::deserialize(args.get(index).unwrap_or(&Value::Null)).map_err(|err| format!("Ungültiger Aufruf: {err}"))
}

fn answer<T: serde::Serialize>(result: T) -> Result<Value, String> {
    serde_json::to_value(result).map_err(|err| err.to_string())
}

impl Engine {
    /// Has to be called within a Tokio runtime, which the engine then lives on.
    pub fn start(config: Config, listener: Arc<dyn Listener>) -> Arc<Self> {
        let web = Arc::new(web::SpotifyWeb::default());
        let report: Report = {
            let listener = listener.clone();
            Arc::new(move |message, data| listener.log(message, data))
        };
        let catalog = Arc::new(Catalog::with_cache_dir(web.clone(), report.clone(), Some(config.cache_dir.clone())));
        let playback = Playback::start(config, listener, web, catalog.clone(), report);
        Arc::new(Self { playback, catalog })
    }

    /// Has the user log in, in their browser.
    pub async fn login(&self) -> Result<(), String> {
        self.playback.login().await
    }

    pub async fn logout(&self) -> Result<(), String> {
        let done = self.playback.logout().await;
        self.catalog.forget();
        done
    }

    /// Leaves the sound to somebody else: from now on this is no device to play on. Everything but
    /// playing goes on as before.
    pub fn silence(&self) {
        self.playback.silence();
    }

    pub async fn shutdown(&self) {
        self.playback.shutdown().await;
    }

    /// Runs one method of `EngineApi` by its name there.
    pub async fn call(&self, method: &str, args: &Value) -> Result<Value, String> {
        let args = args.as_array().map(Vec::as_slice).unwrap_or_default();
        let (playback, catalog) = (&self.playback, &self.catalog);
        let text = |index| arg::<String>(args, index);
        let texts = |index| arg::<Vec<String>>(args, index);
        match method {
            "search" => answer(catalog.search(&text(0)?).await?),
            "library" => answer(catalog.library().await?),
            "playlist" => answer(catalog.playlist(&text(0)?).await?),
            "album" => answer(catalog.album(&text(0)?).await?),
            "moreTracks" => answer(catalog.more_tracks(&text(0)?, arg(args, 1)?).await?),
            "artist" => answer(catalog.artist(&text(0)?).await?),
            "lyrics" => answer(catalog.lyrics(&text(0)?).await?),
            "clip" => answer(catalog.clip(&text(0)?).await?),
            "playlistAdd" => answer(catalog.playlist_add(&text(0)?, &texts(1)?).await?),
            "playlistRemove" => answer(catalog.playlist_remove(&text(0)?, &arg::<Vec<protocol::PlaylistItem>>(args, 1)?).await?),
            "likedAdd" => answer(catalog.liked_add(&texts(0)?).await?),
            "likedRemove" => answer(catalog.liked_remove(&texts(0)?).await?),
            "liked" => answer(catalog.liked(&texts(0)?).await?),
            "containing" => answer(catalog.containing(&text(0)?, &texts(1)?).await?),
            "jam" => answer(catalog.jam().await?),
            "jamStart" => answer(catalog.jam_start().await?),
            "jamJoin" => answer(catalog.jam_join(&text(0)?).await?),
            "jamLeave" => answer(catalog.jam_leave().await?),
            "play" => answer(playback.play(arg(args, 0)?).await?),
            "queueAdd" => answer(playback.queue_add(&text(0)?).await?),
            "queueMove" => answer(playback.queue_move(arg(args, 0)?, arg(args, 1)?).await?),
            "queueInsert" => answer(playback.queue_insert(&text(0)?, arg(args, 1)?).await?),
            "skipTo" => answer(playback.skip_to(arg(args, 0)?).await?),
            "toggle" => answer(playback.toggle().await?),
            "pause" => answer(playback.pause().await?),
            "resume" => answer(playback.resume().await?),
            "next" => answer(playback.next().await?),
            "previous" => answer(playback.previous().await?),
            // The UI works with fractions of a millisecond.
            "seek" => answer(playback.seek(arg::<f64>(args, 0)?.max(0.0).round() as u64).await?),
            "setShuffle" => answer(playback.set_shuffle(arg(args, 0)?).await?),
            "setRepeat" => answer(playback.set_repeat(arg(args, 0)?).await?),
            "setVolume" => answer(playback.set_volume(arg(args, 0)?, arg::<Option<bool>>(args, 1)?.unwrap_or(false)).await?),
            "takeOver" => answer(playback.take_over().await?),
            "transferTo" => answer(playback.transfer_to(&text(0)?).await?),
            "logout" => answer(self.logout().await?),
            _ => Err(format!("Unbekannter Befehl {method}")),
        }
    }
}
