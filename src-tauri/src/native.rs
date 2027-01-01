//! Connects Rustify's own engine (the crate `rustify-engine`) to the app. It takes the place of the
//! hidden window with Spotify's web player: the hub asks it instead, and hears the same news from it.

use crate::{append, autostart, hub, store::Store};
use rustify_engine::{
    protocol::{EngineStatus, PlayerState},
    Config, Engine, Listener,
};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};

/// How long quitting may wait for Spotify to hear that this device is gone.
const GOODBYE: Duration = Duration::from_secs(2);

/// Present in the app's state while this engine is the one in use.
pub struct Native(pub Arc<Engine>);

/// Which engine to start: the one chosen in the settings, this one unless Spotify's web player was
/// asked for. `RUSTIFY_ENGINE=web` or `native` decides for one run, whatever the settings say.
pub fn wanted(store: &Store) -> bool {
    chosen(std::env::var("RUSTIFY_ENGINE").ok().as_deref(), &store.read("settings"))
}

fn chosen(asked: Option<&str>, settings: &serde_json::Value) -> bool {
    match asked {
        Some("web") => false,
        Some("native") => true,
        _ => settings["engine"] != "web",
    }
}

struct ToHub {
    app: AppHandle,
    log: PathBuf,
}

impl Listener for ToHub {
    fn status(&self, status: &EngineStatus) {
        if let Ok(json) = serde_json::to_string(status) {
            hub::heard_status(&self.app, &json);
        }
    }

    fn state(&self, state: &PlayerState) {
        if let Ok(json) = serde_json::to_string(state) {
            hub::heard_state(&self.app, &json);
        }
    }

    fn log(&self, message: &str, data: serde_json::Value) {
        append(&self.log, &serde_json::json!({ "message": message, "data": data }).to_string());
    }
}

/// `silent` if Spotify's own player makes the sound.
pub fn start(app: &AppHandle, log: PathBuf, silent: bool) -> tauri::Result<()> {
    let config = Config { data_dir: app.path().app_data_dir()?, cache_dir: app.path().app_cache_dir()?, device_name: "Rustify".into(), silent };
    let listener = Arc::new(ToHub { app: app.clone(), log });
    // The engine lives on the runtime it is started in.
    let engine = tauri::async_runtime::block_on(async { Engine::start(config, listener) });
    app.manage(Native(engine));
    Ok(())
}

pub fn of(app: &AppHandle) -> Option<Arc<Engine>> {
    app.try_state::<Native>().map(|native| native.0.clone())
}

/// Lets go of the sound and of Spotify when the app quits.
pub fn stop(app: &AppHandle) {
    if let Some(engine) = of(app) {
        tauri::async_runtime::block_on(async { tokio::time::timeout(GOODBYE, engine.shutdown()).await.ok() });
    }
}

/// Starts the app anew, as after choosing the other engine. Goes through the regular way out, which ends
/// the engine and lets go of the lock that allows only one instance.
pub fn restart(app: &AppHandle) {
    // A start into the tray was Windows' doing; whoever asks for this one is looking at the window.
    std::env::set_var(autostart::SHOWN_ENV, "1");
    app.request_restart();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn starts_its_own_engine_unless_the_web_player_is_asked_for() {
        assert!(chosen(None, &json!(null)));
        assert!(chosen(None, &json!({"engine": "native"})));
        assert!(!chosen(None, &json!({"engine": "web"})));
        assert!(chosen(Some("native"), &json!({"engine": "web"})));
        assert!(!chosen(Some("web"), &json!(null)));
        assert!(!chosen(Some("nonsense"), &json!({"engine": "web"})));
    }
}
