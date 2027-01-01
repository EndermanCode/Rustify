//! Shell of the app: our own UI window plus the engine, which does login, audio and everything else with
//! Spotify. That is Rustify's own (`native`), or a hidden window running Spotify's web player, with a
//! script injected into it that talks to the UI through events.

mod autostart;
mod hub;
mod links;
mod native;
mod store;
mod thumbbar;
mod update;

use std::{
    fs::OpenOptions,
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Listener, LogicalSize, Manager, PhysicalPosition, PhysicalSize, RunEvent, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

/// Tauri's defaults, plus autoplay and no background throttling: the engine has to keep playing and
/// reporting while its window is hidden. Every window sharing the WebView2 profile must use identical
/// arguments, so both windows get these.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

const ENGINE_URL: &str = "https://open.spotify.com/";

/// Where the engine starts. `RUSTIFY_ENGINE_URL=/queue` tries another page of the web player, to compare
/// how long each takes to be ready; the times are in the log. Anything but a path on the player is ignored.
fn engine_start_url() -> String {
    match std::env::var("RUSTIFY_ENGINE_URL") {
        Ok(path) if path.starts_with('/') && !path.starts_with("//") => format!("{}{}", ENGINE_URL.trim_end_matches('/'), path),
        _ => ENGINE_URL.into(),
    }
}

const MIN_SIZE: (f64, f64) = (940.0, 600.0);
const MINI_SIZE: (f64, f64) = (420.0, 148.0);

#[derive(Default)]
struct Shell {
    /// Closing the main window hides it instead of quitting; the tray icon brings it back.
    close_to_tray: AtomicBool,
    /// Size, position and maximised state of the main window before it became the mini player.
    restore: Mutex<Option<(PhysicalSize<u32>, PhysicalPosition<i32>, bool)>>,
    /// The login window was asked for while the app sat in the tray. Nobody is there to log in then, so
    /// it is shown together with the main window.
    login_wanted: AtomicBool,
}

fn text(err: tauri::Error) -> String {
    err.to_string()
}

/// Shows the engine window for logging in, or hides it again. Rustify's own engine has no window: the
/// login happens in the user's browser.
#[tauri::command]
async fn engine_visible(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, visible: bool) -> Result<(), String> {
    own_window(&window)?;
    if let Some(engine) = native::of(&app) {
        return if visible { engine.login().await } else { Ok(()) };
    }
    let engine = app.get_webview_window("engine").ok_or("engine window missing")?;
    let main_shown = app.get_webview_window("main").is_some_and(|main| main.is_visible().unwrap_or(true));
    shell.login_wanted.store(visible && !main_shown, Ordering::Relaxed);
    if visible && !main_shown {
        Ok(())
    } else if visible {
        engine.show().and_then(|_| engine.set_focus())
    } else {
        engine.hide()
    }
    .map_err(text)
}

/// Forgets the Spotify login: cookies, storage and the web player's device identity. Spotify then sees a
/// brand-new session, which is what lifts a licence block. The profile is shared, so the UI's own
/// browser storage is wiped as well; that is why what the app keeps is in files of its own (`store`).
#[tauri::command]
async fn reset_session(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    own_window(&window)?;
    if let Some(engine) = native::of(&app) {
        return engine.logout().await;
    }
    let engine = app.get_webview_window("engine").ok_or("engine window missing")?;
    engine.clear_all_browsing_data().map_err(text)?;
    engine.navigate(ENGINE_URL.parse().expect("valid url")).map_err(text)
}

#[tauri::command]
fn set_close_to_tray(window: WebviewWindow, shell: State<'_, Shell>, enabled: bool) -> Result<(), String> {
    own_window(&window)?;
    shell.close_to_tray.store(enabled, Ordering::Relaxed);
    Ok(())
}

/// Shrinks the main window to a small always-on-top player, or restores it.
#[tauri::command]
async fn mini_player(window: WebviewWindow, shell: State<'_, Shell>, on: bool) -> Result<(), String> {
    own_window(&window)?;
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

/// Only the app's own window may give the shell commands, not the page running in the engine window.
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

/// Whether the app starts with Windows, in the tray.
#[tauri::command]
fn autostart_get(window: WebviewWindow) -> Result<bool, String> {
    own_window(&window)?;
    Ok(autostart::enabled())
}

#[tauri::command]
fn autostart_set(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    own_window(&window)?;
    autostart::set(enabled)
}

/// The token of the Jam that a short link (`spotify.link/…`) invites into.
#[tauri::command]
async fn jam_invitation(window: WebviewWindow, link: String) -> Result<String, String> {
    own_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || links::jam_token(&link)).await.map_err(|err| err.to_string())?
}

fn told(err: std::io::Error) -> String {
    err.to_string()
}

/// Everything the app kept from its last run, in one answer: the UI asks once, before it draws anything.
#[tauri::command(async)]
fn store_load(window: WebviewWindow, store: State<'_, store::Store>) -> Result<serde_json::Value, String> {
    own_window(&window)?;
    Ok(serde_json::json!({
        "settings": store.read("settings"),
        "library": store.read("library"),
        "views": store.read("views"),
        "player": store.read("player"),
        "background": store.has_background(),
    }))
}

/// Keeps `json` as the settings, the library or the lists opened last.
#[tauri::command(async)]
fn store_save(window: WebviewWindow, store: State<'_, store::Store>, kind: String, json: String) -> Result<(), String> {
    own_window(&window)?;
    store.write(&kind, &json).map_err(told)
}

#[tauri::command(async)]
fn store_forget_account(window: WebviewWindow, store: State<'_, store::Store>) -> Result<(), String> {
    own_window(&window)?;
    store.forget_account().map_err(told)
}

/// The background picture, as the bytes of the file; none if there is no picture.
#[tauri::command(async)]
fn background_get(window: WebviewWindow, store: State<'_, store::Store>) -> Result<tauri::ipc::Response, String> {
    own_window(&window)?;
    Ok(tauri::ipc::Response::new(store.background()))
}

/// Keeps the picture sent as the body of the request; an empty body takes the kept one away.
#[tauri::command(async)]
fn background_set(window: WebviewWindow, store: State<'_, store::Store>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    own_window(&window)?;
    match request.body() {
        tauri::ipc::InvokeBody::Raw(picture) => store.set_background(picture).map_err(told),
        tauri::ipc::InvokeBody::Json(_) => Err("the picture has to be sent as bytes".into()),
    }
}

/// Starts the app anew; the engine chosen in the settings is the one it comes up with.
#[tauri::command]
fn app_restart(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    own_window(&window)?;
    native::restart(&app);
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
    if app.state::<Shell>().login_wanted.swap(false, Ordering::Relaxed) {
        if let Some(engine) = app.get_webview_window("engine") {
            let _ = engine.show();
            let _ = engine.set_focus();
        }
    }
}

/// Asks the engine something or has it do something, and gives its answer. Everything the UI wants of
/// Spotify goes through here.
#[tauri::command]
async fn engine_call(app: AppHandle, window: WebviewWindow, method: String, args: serde_json::Value) -> Result<tauri::ipc::Response, String> {
    own_window(&window)?;
    hub::ask(&app, method, args).await.map(tauri::ipc::Response::new)
}

/// What the player is doing right now, for a UI that has just started.
#[tauri::command]
fn engine_snapshot(app: AppHandle, window: WebviewWindow) -> Result<hub::Snapshot, String> {
    own_window(&window)?;
    Ok(hub::snapshot(&app))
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
            method => hub::tell(app, method),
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
    // How long the start takes is measured from here, by this clock and by the one the windows share.
    let started = Instant::now();
    let started_at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis());
    tauri::Builder::default()
        // Two instances would mean two web players fighting over the same Spotify session.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // Windows starting the app at login while it is already running is no reason to pop up.
            if !args.iter().any(|arg| arg == autostart::HIDDEN_FLAG) {
                show_main(app)
            }
        }))
        .manage(Shell::default())
        .manage(hub::Hub::default())
        .invoke_handler(tauri::generate_handler![
            engine_visible,
            reset_session,
            set_close_to_tray,
            mini_player,
            update_check,
            update_install,
            autostart_get,
            autostart_set,
            engine_call,
            engine_snapshot,
            app_restart,
            jam_invitation,
            store_load,
            store_save,
            store_forget_account,
            background_get,
            background_set
        ])
        .setup(move |app| {
            // Diagnostics from the engine script (errors, self-test results). Never contains tokens.
            let log_dir = app.path().app_log_dir()?;
            std::fs::create_dir_all(&log_dir)?;
            let log_path = log_dir.join("engine.log");
            let _ = std::fs::remove_file(&log_path);
            app.manage(store::Store::new(app.path().app_data_dir()?));
            {
                let log_path = log_path.clone();
                app.listen_any("engine:log", move |event| append(&log_path, event.payload()));
            }
            // What the engine says goes to the hub, which passes it on to the UI.
            for (event, heard) in [("engine:status", hub::heard_status as fn(&AppHandle, &str)), ("engine:state", hub::heard_state), ("engine:reply", hub::heard_reply)] {
                let handle = app.handle().clone();
                app.listen_any(event, move |event| heard(&handle, event.payload()));
            }
            let note = |what: &str| append(&log_path, &format!("[start] {what} after {} ms", started.elapsed().as_millis()));

            // For working on the app without Spotify: in a development build, RUSTIFY_ENGINE_FAKE=1 puts
            // a stand-in with made-up music in the engine window (`src/platform/fakeEngine.ts`).
            let fake = cfg!(debug_assertions) && std::env::var("RUSTIFY_ENGINE_FAKE").is_ok();
            if !fake && native::wanted(&app.state::<store::Store>()) {
                native::start(app.handle(), log_path.clone())?;
                note("native engine");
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
                let script = include_str!("../../dist-engine/engine.js").replace("__RUSTIFY_FLAGS__", flags).replace("__RUSTIFY_STARTED__", &started_at.to_string());

                let (page, script) = if fake {
                    (WebviewUrl::App("index.html?fake-engine".into()), String::new())
                } else {
                    (WebviewUrl::External(engine_start_url().parse().expect("valid url")), script)
                };

                // The engine comes first: Spotify's page takes seconds to be ready, and every moment it
                // starts earlier is a moment the player is there sooner. The app's own window is quick.
                WebviewWindowBuilder::new(app, "engine", page)
                    .title("Bei Spotify anmelden")
                    .inner_size(1100.0, 800.0)
                    .center()
                    .visible(false)
                    .additional_browser_args(BROWSER_ARGS)
                    .initialization_script(&script)
                    .build()?;
                note("engine window");
            }

            let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Rustify")
                .inner_size(1360.0, 840.0)
                .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
                .center()
                // The UI draws its own title bar.
                .decorations(false)
                .shadow(true)
                // Started by Windows at login, the app waits in the tray until it is asked for.
                .visible(!autostart::started_hidden())
                .additional_browser_args(BROWSER_ARGS)
                .build()?;
            note("main window");
            thumbbar::install(&main);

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
        .build(tauri::generate_context!())
        .expect("error while starting the app")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                native::stop(app);
            }
        });
}
