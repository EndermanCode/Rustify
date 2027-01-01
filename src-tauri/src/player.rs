//! The hidden window with Spotify's web player. It is either the whole engine, or, where Spotify does not
//! give an account's music to Rustify's own engine, only what makes the sound beside it (see `hub`).

use crate::{append, hub, native, store::Store, BROWSER_ARGS};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub const URL: &str = "https://open.spotify.com/";
/// The file that remembers that the sound comes from here. It goes with the login: another account may
/// have better luck.
const KEPT: &str = "sound";

/// What the window is made with, kept for when it turns out to be needed only later.
pub struct Plan {
    /// A stand-in with made-up music instead of Spotify's page, for development.
    pub fake: bool,
    /// When the app was started, in milliseconds since 1970.
    pub started_at: u128,
    pub log: PathBuf,
}

/// Where the player starts. `RUSTIFY_ENGINE_URL=/queue` tries another page of the web player, to compare
/// how long each takes to be ready; the times are in the log. Anything but a path on the player is ignored.
fn start_url() -> String {
    match std::env::var("RUSTIFY_ENGINE_URL") {
        Ok(path) if path.starts_with('/') && !path.starts_with("//") => format!("{}{}", URL.trim_end_matches('/'), path),
        _ => URL.into(),
    }
}

/// Opens the window, hidden. While the app runs this must not happen on the main thread: on Windows
/// making a window there from within an event waits for itself.
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    let plan = app.state::<Plan>();
    let (page, script) = if plan.fake {
        (WebviewUrl::App("index.html?fake-engine".into()), String::new())
    } else {
        // RUSTIFY_SELFTEST=1 makes the engine run its scripted command check after start-up.
        // RUSTIFY_PROBE=1 makes it log once what the playback state looks like, for diagnosis.
        let flags = if std::env::var("RUSTIFY_SELFTEST").is_ok() {
            "selftest"
        } else if std::env::var("RUSTIFY_PROBE").is_ok() {
            "probe"
        } else {
            ""
        };
        let script = include_str!("../../dist-engine/engine.js").replace("__RUSTIFY_FLAGS__", flags).replace("__RUSTIFY_STARTED__", &plan.started_at.to_string());
        (WebviewUrl::External(start_url().parse().expect("valid url")), script)
    };
    WebviewWindowBuilder::new(app, "engine", page)
        .title("Bei Spotify anmelden")
        .inner_size(1100.0, 800.0)
        .center()
        .visible(false)
        .additional_browser_args(BROWSER_ARGS)
        .initialization_script(&script)
        .build()?;
    Ok(())
}

/// Whether an earlier run found that Spotify's own player has to make the sound.
pub fn is_kept(store: &Store) -> bool {
    store.read(KEPT)["web"] == true
}

/// Has Spotify's own player make the sound, from now on and after the next start.
pub fn take_over(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let log = &app.state::<Plan>().log;
        append(log, "[sound] Spotify refuses its music to Rustify's own engine, its own player takes over");
        if let Some(engine) = native::of(&app) {
            engine.silence();
        }
        if app.state::<Store>().write(KEPT, r#"{"web":true}"#).is_err() {
            append(log, "[sound] this could not be kept for the next start");
        }
        if app.get_webview_window("engine").is_none() {
            if let Err(err) = open(&app) {
                append(log, &format!("[sound] the player could not be opened: {err}"));
                hub::player_failed(&app);
            }
        }
    });
}
