//! Shell of the app: our own UI window plus a hidden window running Spotify's web player ("engine").
//! The engine does login, DRM and audio; a script injected into it talks to the UI through events.

mod audio;
mod update;

use std::{
    fs::OpenOptions,
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Listener, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

/// Tauri's defaults, plus autoplay and no background throttling: the engine has to keep playing and
/// reporting while its window is hidden. Every window sharing the WebView2 profile must use identical
/// arguments, so both windows get these.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

const ENGINE_URL: &str = "https://open.spotify.com/";

const MIN_SIZE: (f64, f64) = (940.0, 600.0);
const MINI_SIZE: (f64, f64) = (420.0, 148.0);

#[derive(Default)]
struct Shell {
    /// Closing the main window hides it instead of quitting; the tray icon brings it back.
    close_to_tray: AtomicBool,
    /// Size, position and maximised state of the main window before it became the mini player.
    restore: Mutex<Option<(PhysicalSize<u32>, PhysicalPosition<i32>, bool)>>,
}

fn text(err: tauri::Error) -> String {
    err.to_string()
}

/// Shows the engine window for logging in, or hides it again.
#[tauri::command]
async fn engine_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    let engine = app.get_webview_window("engine").ok_or("engine window missing")?;
    if visible {
        engine.show().and_then(|_| engine.set_focus())
    } else {
        engine.hide()
    }
    .map_err(text)
}

/// Forgets the Spotify login: cookies, storage and the web player's device identity. Spotify then sees a
/// brand-new session, which is what lifts a licence block. The profile is shared, so the UI's own
/// storage is wiped as well; the UI writes its settings back afterwards.
#[tauri::command]
async fn reset_session(app: AppHandle) -> Result<(), String> {
    let engine = app.get_webview_window("engine").ok_or("engine window missing")?;
    engine.clear_all_browsing_data().map_err(text)?;
    engine.navigate(ENGINE_URL.parse().expect("valid url")).map_err(text)
}

#[tauri::command]
fn set_close_to_tray(shell: State<'_, Shell>, enabled: bool) {
    shell.close_to_tray.store(enabled, Ordering::Relaxed);
}

/// Shrinks the main window to a small always-on-top player, or restores it.
#[tauri::command]
async fn mini_player(window: WebviewWindow, shell: State<'_, Shell>, on: bool) -> Result<(), String> {
    if on {
        let maximized = window.is_maximized().map_err(text)?;
        if maximized {
            window.unmaximize().map_err(text)?;
        }
        {
            let mut restore = shell.restore.lock().map_err(|e| e.to_string())?;
            if restore.is_none() {
                *restore = Some((window.inner_size().map_err(text)?, window.outer_position().map_err(text)?, maximized));
            }
        }
        window.set_min_size(Some(LogicalSize::new(MINI_SIZE.0, MINI_SIZE.1))).map_err(text)?;
        window.set_size(LogicalSize::new(MINI_SIZE.0, MINI_SIZE.1)).map_err(text)?;
        window.set_always_on_top(true).map_err(text)?;
        // A double-click on the mini player must not blow it up to the whole screen.
        window.set_maximizable(false).map_err(text)?;
    } else {
        window.set_always_on_top(false).map_err(text)?;
        window.set_maximizable(true).map_err(text)?;
        let saved = shell.restore.lock().map_err(|e| e.to_string())?.take();
        if let Some((size, position, maximized)) = saved {
            window.set_size(size).map_err(text)?;
            window.set_position(position).map_err(text)?;
            if maximized {
                window.maximize().map_err(text)?;
            }
        }
        window.set_min_size(Some(LogicalSize::new(MIN_SIZE.0, MIN_SIZE.1))).map_err(text)?;
    }
    Ok(())
}

/// Only the app's own window may ask for updates or listen to the sound, not the page running in the engine window.
fn own_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("not allowed".into()) }
}

/// The version of a newer release on GitHub, if there is one; `dev` includes the dev releases. Builds for
/// development never update.
#[tauri::command]
async fn update_check(app: AppHandle, window: WebviewWindow, dev: bool) -> Result<Option<String>, String> {
    own_window(&window)?;
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let current = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || update::newer_than(&current, dev)).await.map_err(|err| err.to_string())?
}

/// Downloads the setup of that version, starts it silently and quits; the setup starts the new version.
#[tauri::command]
async fn update_install(app: AppHandle, window: WebviewWindow, version: String) -> Result<(), String> {
    own_window(&window)?;
    let current = app.package_info().version.to_string();
    let setup = tauri::async_runtime::spawn_blocking(move || update::download(&version, &current)).await.map_err(|err| err.to_string())??;
    update::run_setup(&setup)?;
    app.exit(0);
    Ok(())
}

fn append(path: &PathBuf, line: &str) {
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

fn show_main(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

/// Sends a player command to the engine, in the same form the UI uses. Id 0 means nobody waits for the reply.
fn engine_call(app: &AppHandle, method: &str) {
    let _ = app.emit("engine:call", serde_json::json!({ "id": 0, "method": method, "args": [] }));
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "show", "Öffnen", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "toggle", "Wiedergabe / Pause", true, None::<&str>)?,
            &MenuItem::with_id(app, "next", "Nächster Titel", true, None::<&str>)?,
            &MenuItem::with_id(app, "previous", "Vorheriger Titel", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Rustify")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "quit" => app.exit(0),
            method => engine_call(app, method),
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        // Two instances would mean two web players fighting over the same Spotify session.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .manage(Shell::default())
        .invoke_handler(tauri::generate_handler![
            engine_visible,
            reset_session,
            set_close_to_tray,
            mini_player,
            update_check,
            update_install,
            audio::audio_start,
            audio::audio_stop
        ])
        .setup(|app| {
            // Diagnostics from the engine script (errors, self-test results). Never contains tokens.
            let log_dir = app.path().app_log_dir()?;
            std::fs::create_dir_all(&log_dir)?;
            let log_path = log_dir.join("engine.log");
            let _ = std::fs::remove_file(&log_path);
            app.manage(audio::Audio::new(log_path.clone()));
            app.listen_any("engine:log", move |event| append(&log_path, event.payload()));

            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Rustify")
                .inner_size(1360.0, 840.0)
                .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
                .center()
                // The UI draws its own title bar.
                .decorations(false)
                .shadow(true)
                .additional_browser_args(BROWSER_ARGS)
                .build()?;

            // RUSTIFY_SELFTEST=1 makes the engine run its scripted command check after start-up.
            // RUSTIFY_PROBE=1 makes it log once what the playback state looks like, for diagnosis.
            let flags = if std::env::var("RUSTIFY_SELFTEST").is_ok() {
                "selftest"
            } else if std::env::var("RUSTIFY_PROBE").is_ok() {
                "probe"
            } else {
                ""
            };
            let script = include_str!("../../dist-engine/engine.js").replace("__RUSTIFY_FLAGS__", flags);

            WebviewWindowBuilder::new(app, "engine", WebviewUrl::External(ENGINE_URL.parse().expect("valid url")))
                .title("Bei Spotify anmelden")
                .inner_size(1100.0, 800.0)
                .center()
                .visible(false)
                .additional_browser_args(BROWSER_ARGS)
                .initialization_script(&script)
                .build()?;

            build_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if window.label() == "engine" {
                    // The engine must stay alive; closing its window only hides it.
                    api.prevent_close();
                    let _ = window.hide();
                } else if app.state::<Shell>().close_to_tray.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    app.exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
