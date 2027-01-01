//! Stands between the two windows. It knows what the player is doing, hands that to the UI, and carries
//! the UI's questions and commands to the engine and the answers back.
//!
//! The windows used to talk to each other directly, with events both of them broadcast. That left two
//! things undone, which is what this is for: a command given before the engine listened was lost (the
//! tray's always were), and a UI that came up later had to ask the engine to repeat itself.
//!
//! News is passed on to the UI also while its window is hidden. There is little of it, since the engine
//! only reports changes, and what runs in a hidden UI needs it: the sleep timer for one.
//!
//! Spotify does not give every account's music to Rustify's own engine. Where it refuses, there are two
//! engines: Spotify's web player in its hidden window makes the sound, and with that carries out every
//! command about playing and says what is playing (`Player` below); everything else stays with Rustify's
//! own. To the UI the two look like one.
//!
//! `Core` is the bookkeeping, free of Tauri so that it can be tested; the functions below it do what
//! it decides.

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

/// How long the engine has to answer.
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// The same for a call made before the engine listens at all: Spotify's page has to come up first.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(45);
/// Windows cuts a tooltip off after this many characters.
const TOOLTIP_AT_MOST: usize = 120;

const NO_ANSWER: &str = "Spotify antwortet nicht.";
const RELOADED: &str = "Spotify wurde neu geladen.";
const NO_PLAYER_LOGIN: &str = "Für den Ton fehlt noch die Anmeldung bei Spotifys Player.";

/// What goes to the player where there is one beside Rustify's own engine. Jams are about playing
/// together, so they are its business too.
const OF_PLAYER: [&str; 20] = [
    "play", "queueAdd", "queueMove", "queueInsert", "skipTo", "toggle", "pause", "resume", "next", "previous", "seek", "setShuffle", "setRepeat", "setVolume", "takeOver", "transferTo",
    "jam", "jamStart", "jamJoin", "jamLeave",
];
/// A refused `play` this recent is what the user is still waiting for.
const STILL_WANTED: Duration = Duration::from_secs(60);

/// What the engine answered: the result as the JSON it sent, or what went wrong.
type Answer = Result<Box<RawValue>, String>;

/// A question or command for the engine, in the form its script expects. Id 0 means nobody waits for the reply.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Call {
    id: u64,
    method: String,
    args: serde_json::Value,
}

/// A piece of news for the UI. The number lets the UI tell which of two is the later one: an update and
/// the answer to "what is the state" travel separately and may overtake each other.
#[derive(Clone, Debug, Serialize)]
pub struct News {
    seq: u64,
    data: Box<RawValue>,
}

/// Something `Core` wants done.
#[derive(Debug)]
enum Out {
    Status(News),
    State(News),
    ToEngine(Call),
    /// For the player beside Rustify's own engine.
    ToPlayer(Call),
    /// Spotify refuses its music to Rustify's own engine: its own player is needed.
    OpenPlayer,
    /// The login in the player's window is done.
    HidePlayer,
    Tooltip(String),
    /// Whether something is playing, for the button in the taskbar that pauses or plays.
    Playing(bool),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusLine {
    boot: Option<String>,
    #[serde(default)]
    native: bool,
    #[serde(default)]
    ready: bool,
    #[serde(default)]
    blocked: bool,
    logged_in: Option<bool>,
}

#[derive(Deserialize)]
struct StateLine {
    track: Option<TrackLine>,
    #[serde(default, rename = "isPlaying")]
    is_playing: bool,
}

#[derive(Deserialize)]
struct TrackLine {
    #[serde(default)]
    name: String,
    #[serde(default)]
    artists: String,
}

#[derive(Deserialize)]
struct Reply<'a> {
    id: u64,
    ok: bool,
    #[serde(borrow)]
    result: Option<&'a RawValue>,
    error: Option<String>,
}

fn raw(json: &str) -> Option<Box<RawValue>> {
    RawValue::from_string(json.to_string()).ok()
}

/// A call waiting for the engine to listen.
struct Held {
    call: Call,
    since: Instant,
}

/// Spotify's web player beside Rustify's own engine.
#[derive(Default)]
struct Player {
    boot: Option<String>,
    /// It knows what is playing and takes commands.
    up: bool,
    logged_in: Option<bool>,
    blocked: bool,
    /// It has said what is playing; from then on that is what counts.
    has_state: bool,
    /// Its window could not be opened.
    failed: bool,
    /// Calls made before it was up.
    held: Vec<Held>,
}

/// Someone who waits for an answer.
struct Asker {
    answer: oneshot::Sender<Answer>,
    of_player: bool,
}

struct Core {
    seq: u64,
    /// What the main engine last said of itself.
    engine: Option<Box<RawValue>>,
    player: Option<Player>,
    /// The last thing that was to be played.
    play: Option<(serde_json::Value, Instant)>,
    /// What the UI was told last.
    status: Option<Box<RawValue>>,
    state: Option<Box<RawValue>>,
    /// Tells one run of the engine script from the next.
    boot: Option<String>,
    /// The engine has announced itself, which it does once it listens.
    up: bool,
    next_id: u64,
    waiting: HashMap<u64, Asker>,
    /// Calls made before the engine listened, in the order they were made.
    held: Vec<Held>,
    tooltip: String,
    playing: bool,
}

impl Default for Core {
    fn default() -> Self {
        Self {
            seq: 0,
            engine: None,
            player: None,
            play: None,
            status: None,
            state: None,
            boot: None,
            up: false,
            next_id: 1,
            waiting: HashMap::new(),
            held: Vec::new(),
            tooltip: String::new(),
            playing: false,
        }
    }
}

impl Core {
    fn news(&mut self, data: &RawValue) -> News {
        self.seq += 1;
        News { seq: self.seq, data: data.to_owned() }
    }

    /// The engine said how it is: logged in, ready, blocked.
    fn heard_status(&mut self, json: &str) -> Vec<Out> {
        let Some(status) = raw(json) else { return Vec::new() };
        let mut out = Vec::new();
        let line = serde_json::from_str::<StatusLine>(json).ok();
        // Spotify refuses its music to Rustify's own engine. That is the account's fate and not a thing
        // that passes, so its own player takes over.
        if line.as_ref().is_some_and(|line| line.native && line.blocked) && self.player.is_none() {
            self.add_player();
            let again = match self.play.take().filter(|(_, at)| at.elapsed() < STILL_WANTED) {
                Some((args, _)) => ("play", args),
                None => ("resume", serde_json::json!([])),
            };
            self.hold_for_player(Call { id: 0, method: again.0.into(), args: again.1 });
            out.push(Out::OpenPlayer);
        }
        let boot = line.and_then(|line| line.boot);
        if let (Some(before), Some(now)) = (&self.boot, &boot) {
            if before != now {
                // Spotify's page was loaded anew, as after a fresh login: what it was asked before is
                // lost with the old page. Saying so at once lets the askers ask again.
                self.reloaded(false);
            }
        }
        if boot.is_some() {
            self.boot = boot;
        }
        if !self.up {
            self.up = true;
            // What was asked too long ago is not wanted any more. Nobody is waiting for it, and music that
            // starts by itself minutes after a click in the tray would only be a fright.
            out.extend(self.held.drain(..).filter(|held| held.since.elapsed() < STARTUP_TIMEOUT).map(|held| Out::ToEngine(held.call)));
        }
        self.engine = Some(status);
        out.extend(self.tell_status());
        out
    }

    /// Those who asked the page that is gone are not going to hear from it.
    fn reloaded(&mut self, player: bool) {
        let lost: Vec<u64> = self.waiting.iter().filter(|(_, asker)| asker.of_player == player).map(|(id, _)| *id).collect();
        for id in lost {
            if let Some(asker) = self.waiting.remove(&id) {
                let _ = asker.answer.send(Err(RELOADED.into()));
            }
        }
    }

    /// Tells the UI how things are, both engines taken together, if that is news.
    fn tell_status(&mut self) -> Option<Out> {
        let engine = self.engine.clone()?;
        let status = match &self.player {
            None => engine,
            Some(player) => {
                let mut all: serde_json::Map<_, _> = serde_json::from_str(engine.get()).ok()?;
                all.insert("blocked".into(), player.blocked.into());
                let sound = match player.logged_in {
                    _ if player.failed => "failed",
                    Some(false) => "login",
                    _ if player.up => "ready",
                    _ => "starting",
                };
                all.insert("sound".into(), sound.into());
                // The page comes up at full volume each time; a new name has the UI set it again.
                if let (Some(boot), Some(own)) = (&player.boot, all.get("boot").and_then(|boot| boot.as_str())) {
                    let both = format!("{own}+{boot}");
                    all.insert("boot".into(), both.into());
                }
                serde_json::value::to_raw_value(&all).ok()?
            }
        };
        if self.status.as_deref().map(RawValue::get) == Some(status.get()) {
            return None;
        }
        let news = self.news(&status);
        self.status = Some(status);
        Some(Out::Status(news))
    }

    /// From now on Spotify's web player makes the sound.
    fn add_player(&mut self) {
        self.player.get_or_insert_with(Player::default);
    }

    fn hold_for_player(&mut self, call: Call) {
        if let Some(player) = &mut self.player {
            player.held.push(Held { call, since: Instant::now() });
        }
    }

    fn player_failed(&mut self) -> Option<Out> {
        self.player.as_mut()?.failed = true;
        self.tell_status()
    }

    /// The player beside the engine said how it is.
    fn heard_player_status(&mut self, json: &str) -> Vec<Out> {
        let Ok(line) = serde_json::from_str::<StatusLine>(json) else { return Vec::new() };
        let Some(player) = &mut self.player else { return Vec::new() };
        let mut out = Vec::new();
        let anew = player.boot.is_some() && line.boot.is_some() && player.boot != line.boot;
        if line.boot.is_some() {
            player.boot = line.boot;
        }
        if anew {
            player.up = false;
        }
        if player.logged_in == Some(false) && line.logged_in == Some(true) {
            out.push(Out::HidePlayer);
        }
        player.logged_in = line.logged_in.or(player.logged_in);
        player.blocked = line.blocked;
        // A page of the login listens too, but what it is told is lost with it.
        if line.ready && !player.up {
            player.up = true;
            out.extend(player.held.drain(..).filter(|held| held.since.elapsed() < STARTUP_TIMEOUT).map(|held| Out::ToPlayer(held.call)));
        }
        if anew {
            self.reloaded(true);
        }
        out.extend(self.tell_status());
        out
    }

    /// The player beside the engine said what is playing.
    fn heard_player_state(&mut self, json: &str) -> Vec<Out> {
        let Some(player) = &mut self.player else { return Vec::new() };
        player.has_state = true;
        self.take_state(json)
    }

    /// The engine said what is playing. Where the player has, that is the one who knows.
    fn heard_state(&mut self, json: &str) -> Vec<Out> {
        if self.player.as_ref().is_some_and(|player| player.has_state) {
            return Vec::new();
        }
        self.take_state(json)
    }

    fn take_state(&mut self, json: &str) -> Vec<Out> {
        let Some(state) = raw(json) else { return Vec::new() };
        if self.state.as_deref().map(RawValue::get) == Some(state.get()) {
            return Vec::new();
        }
        let mut out = vec![Out::State(self.news(&state))];
        self.state = Some(state);
        let tooltip = tooltip_of(json);
        if tooltip != self.tooltip {
            self.tooltip = tooltip.clone();
            out.push(Out::Tooltip(tooltip));
        }
        let playing = serde_json::from_str::<StateLine>(json).is_ok_and(|line| line.is_playing);
        if playing != self.playing {
            self.playing = playing;
            out.push(Out::Playing(playing));
        }
        out
    }

    /// The engine answered a call.
    fn heard_reply(&mut self, json: &str) {
        let Ok(reply) = serde_json::from_str::<Reply>(json) else { return };
        let Some(asker) = self.waiting.remove(&reply.id) else { return };
        let answer = if reply.ok {
            // A command that gives nothing back answers without a result.
            Ok(reply.result.map(RawValue::to_owned).unwrap_or_else(|| raw("null").expect("null is JSON")))
        } else {
            Err(reply.error.unwrap_or_else(|| "Unbekannter Fehler".into()))
        };
        let _ = asker.answer.send(answer);
    }

    /// Asks the engine something. Gives the call if it can go out now (otherwise it is held until the
    /// engine listens), where the answer will arrive, and how long to wait for it.
    fn ask(&mut self, method: String, args: serde_json::Value) -> (u64, Option<Out>, oneshot::Receiver<Answer>, Duration) {
        let id = self.next_id;
        self.next_id += 1;
        let (asker, answer) = oneshot::channel();
        if method == "play" {
            self.play = Some((args.clone(), Instant::now()));
        }
        let call = Call { id, method, args };
        if let Some(player) = self.player.as_mut().filter(|_| OF_PLAYER.contains(&call.method.as_str())) {
            if player.logged_in == Some(false) {
                let _ = asker.send(Err(NO_PLAYER_LOGIN.into()));
                return (id, None, answer, CALL_TIMEOUT);
            }
            self.waiting.insert(id, Asker { answer: asker, of_player: true });
            if player.up {
                return (id, Some(Out::ToPlayer(call)), answer, CALL_TIMEOUT);
            }
            player.held.push(Held { call, since: Instant::now() });
            return (id, None, answer, STARTUP_TIMEOUT);
        }
        self.waiting.insert(id, Asker { answer: asker, of_player: false });
        if self.up {
            (id, Some(Out::ToEngine(call)), answer, CALL_TIMEOUT)
        } else {
            self.held.push(Held { call, since: Instant::now() });
            (id, None, answer, STARTUP_TIMEOUT)
        }
    }

    /// Tells the engine to do something without waiting for how it went, as the tray does.
    fn tell(&mut self, method: &str) -> Option<Out> {
        let call = Call { id: 0, method: method.into(), args: serde_json::Value::Array(Vec::new()) };
        if let Some(player) = self.player.as_mut().filter(|_| OF_PLAYER.contains(&method)) {
            if player.up {
                return Some(Out::ToPlayer(call));
            }
            player.held.push(Held { call, since: Instant::now() });
            None
        } else if self.up {
            Some(Out::ToEngine(call))
        } else {
            self.held.push(Held { call, since: Instant::now() });
            None
        }
    }

    /// Logging out of the engine logs out of the player beside it as well.
    fn log_out_player(&mut self) -> Option<Out> {
        let player = self.player.as_mut()?;
        player.held.clear();
        player.up.then(|| Out::ToPlayer(Call { id: 0, method: "logout".into(), args: serde_json::json!([]) }))
    }

    /// Nobody waits for this answer any more.
    fn give_up(&mut self, id: u64) {
        self.waiting.remove(&id);
        self.held.retain(|held| held.call.id != id);
        if let Some(player) = &mut self.player {
            player.held.retain(|held| held.call.id != id);
        }
    }

    /// Whether what is missing is the login of the player, and not that of the engine.
    fn player_wants_login(&self) -> bool {
        let engine = self.engine.as_ref().and_then(|status| serde_json::from_str::<StatusLine>(status.get()).ok());
        self.player.as_ref().is_some_and(|player| player.logged_in == Some(false)) && engine.is_some_and(|line| line.logged_in == Some(true))
    }

    /// Everything the UI needs to know when it starts.
    fn snapshot(&self) -> Snapshot {
        Snapshot { seq: self.seq, status: self.status.clone(), state: self.state.clone() }
    }
}

/// What the tray icon says when pointed at: the track that is playing, or the name of the app.
fn tooltip_of(state: &str) -> String {
    let track = serde_json::from_str::<StateLine>(state).ok().and_then(|line| line.track);
    let text = match track {
        Some(TrackLine { name, artists }) if !name.is_empty() && !artists.is_empty() => format!("{name} – {artists}"),
        Some(TrackLine { name, .. }) if !name.is_empty() => name,
        _ => "Rustify".into(),
    };
    if text.chars().count() <= TOOLTIP_AT_MOST {
        text
    } else {
        text.chars().take(TOOLTIP_AT_MOST - 1).chain(['…']).collect()
    }
}

#[derive(Serialize)]
pub struct Snapshot {
    seq: u64,
    status: Option<Box<RawValue>>,
    state: Option<Box<RawValue>>,
}

#[derive(Default)]
pub struct Hub {
    core: Mutex<Core>,
}

impl Hub {
    fn core(&self) -> std::sync::MutexGuard<'_, Core> {
        self.core.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn carry_out(app: &AppHandle, out: Vec<Out>) {
    for what in out {
        // Only the UI listens for `ui:*` and only the engine for `engine:call`; that, not the address,
        // is what keeps each from being bothered with the other's.
        let _ = match what {
            Out::Status(news) => app.emit("ui:status", news),
            Out::State(news) => app.emit("ui:state", news),
            Out::ToEngine(call) => match crate::native::of(app) {
                Some(engine) => {
                    run_native(app.clone(), engine, call);
                    Ok(())
                }
                None => app.emit("engine:call", call),
            },
            Out::ToPlayer(call) => app.emit("engine:call", call),
            Out::OpenPlayer => {
                crate::player::take_over(app);
                Ok(())
            }
            Out::HidePlayer => match app.get_webview_window("engine") {
                Some(window) => window.hide(),
                None => Ok(()),
            },
            Out::Tooltip(text) => match app.tray_by_id("main") {
                Some(tray) => tray.set_tooltip(Some(text)),
                None => Ok(()),
            },
            Out::Playing(playing) => {
                crate::thumbbar::set_playing(app, playing);
                Ok(())
            }
        };
    }
}

/// Has Rustify's own engine carry out a call, and brings its answer back the way the web player's comes.
fn run_native(app: AppHandle, engine: std::sync::Arc<rustify_engine::Engine>, call: Call) {
    tauri::async_runtime::spawn(async move {
        let reply = match engine.call(&call.method, &call.args).await {
            Ok(result) => serde_json::json!({ "id": call.id, "ok": true, "result": result }),
            Err(error) => serde_json::json!({ "id": call.id, "ok": false, "error": error }),
        };
        heard_reply(&app, &reply.to_string());
    });
}

pub fn heard_status(app: &AppHandle, json: &str) {
    let out = app.state::<Hub>().core().heard_status(json);
    carry_out(app, out);
}

pub fn heard_state(app: &AppHandle, json: &str) {
    let out = app.state::<Hub>().core().heard_state(json);
    carry_out(app, out);
}

/// What the page in the engine window says of itself: the engine, or the player beside Rustify's own.
pub fn heard_page_status(app: &AppHandle, json: &str) {
    if crate::native::of(app).is_none() {
        return heard_status(app, json);
    }
    let out = app.state::<Hub>().core().heard_player_status(json);
    carry_out(app, out);
}

pub fn heard_page_state(app: &AppHandle, json: &str) {
    if crate::native::of(app).is_none() {
        return heard_state(app, json);
    }
    let out = app.state::<Hub>().core().heard_player_state(json);
    carry_out(app, out);
}

/// Known from an earlier run: Spotify's web player makes the sound.
pub fn add_player(app: &AppHandle) {
    app.state::<Hub>().core().add_player();
}

/// The player's window could not be opened: there will be no sound in this run.
pub fn player_failed(app: &AppHandle) {
    let out = app.state::<Hub>().core().player_failed();
    carry_out(app, out.into_iter().collect());
}

pub fn player_wants_login(app: &AppHandle) -> bool {
    app.state::<Hub>().core().player_wants_login()
}

pub fn heard_reply(app: &AppHandle, json: &str) {
    app.state::<Hub>().core().heard_reply(json);
}

/// Has the engine do something and gives what it answers, as the JSON it sent.
pub async fn ask(app: &AppHandle, method: String, args: serde_json::Value) -> Result<String, String> {
    if method == "logout" {
        let out = app.state::<Hub>().core().log_out_player();
        carry_out(app, out.into_iter().collect());
    }
    let (id, call, answer, patience) = app.state::<Hub>().core().ask(method, args);
    carry_out(app, call.into_iter().collect());
    match tokio::time::timeout(patience, answer).await {
        Ok(Ok(answer)) => answer.map(|result| result.get().to_string()),
        // The asker was dropped without an answer, or none came in time.
        Ok(Err(_)) => Err(NO_ANSWER.into()),
        Err(_) => {
            app.state::<Hub>().core().give_up(id);
            Err(NO_ANSWER.into())
        }
    }
}

/// Has the engine do something without waiting for how it went.
pub fn tell(app: &AppHandle, method: &str) {
    let call = app.state::<Hub>().core().tell(method);
    carry_out(app, call.into_iter().collect());
}

pub fn snapshot(app: &AppHandle) -> Snapshot {
    app.state::<Hub>().core().snapshot()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const STATUS: &str = r#"{"loggedIn":true,"ready":true,"blocked":false,"boot":"a"}"#;
    const STATE: &str = r#"{"track":{"uri":"spotify:track:1","name":"Song","artists":"Band"},"isPlaying":true,"positionMs":10,"at":5}"#;

    fn kinds(out: &[Out]) -> Vec<&'static str> {
        out.iter()
            .map(|what| match what {
                Out::Status(_) => "status",
                Out::State(_) => "state",
                Out::ToEngine(_) => "call",
                Out::ToPlayer(_) => "player call",
                Out::OpenPlayer => "open player",
                Out::HidePlayer => "hide player",
                Out::Tooltip(_) => "tooltip",
                Out::Playing(_) => "playing",
            })
            .collect()
    }

    #[test]
    fn hands_news_to_the_ui_numbered_and_only_when_it_changed() {
        let mut core = Core::default();
        let out = core.heard_status(STATUS);
        assert_eq!(kinds(&out), ["status"]);
        let out = core.heard_state(STATE);
        assert_eq!(kinds(&out), ["state", "tooltip", "playing"]);
        let Out::State(news) = &out[0] else { panic!() };
        assert_eq!((news.seq, news.data.get()), (2, STATE));
        assert!(core.heard_state(STATE).is_empty());
        assert!(core.heard_status(STATUS).is_empty());
        assert!(core.heard_state("not json").is_empty());
        let snapshot = core.snapshot();
        assert_eq!(snapshot.seq, 2);
        assert_eq!(snapshot.state.unwrap().get(), STATE);
    }

    #[test]
    fn holds_calls_until_the_engine_listens_and_sends_them_in_order() {
        let mut core = Core::default();
        let (_, now, _first, patience) = core.ask("library".into(), json!([]));
        assert!(now.is_none());
        assert_eq!(patience, STARTUP_TIMEOUT);
        assert!(core.tell("toggle").is_none());
        let out = core.heard_status(STATUS);
        assert_eq!(kinds(&out), ["call", "call", "status"]);
        let Out::ToEngine(call) = &out[0] else { panic!() };
        assert_eq!(serde_json::to_value(call).unwrap(), json!({"id": 1, "method": "library", "args": []}));
        let Out::ToEngine(told) = &out[1] else { panic!() };
        assert_eq!(told.id, 0);
        // From here on calls go straight out.
        let (_, now, _second, patience) = core.ask("lyrics".into(), json!(["spotify:track:1"]));
        let Some(Out::ToEngine(now)) = now else { panic!() };
        assert_eq!(now.id, 2);
        assert_eq!(patience, CALL_TIMEOUT);
        let Some(Out::ToEngine(told)) = core.tell("next") else { panic!() };
        assert_eq!(told.method, "next");
    }

    #[test]
    fn brings_each_answer_to_the_one_who_asked() {
        let mut core = Core::default();
        core.heard_status(STATUS);
        let (_, _, mut first, _) = core.ask("library".into(), json!([]));
        let (_, _, mut second, _) = core.ask("play".into(), json!([{}]));
        let (_, _, mut third, _) = core.ask("lyrics".into(), json!(["x"]));
        core.heard_reply(r#"{"id":2,"ok":true}"#);
        core.heard_reply(r#"{"id":1,"ok":true,"result":[{"uri":"a"}]}"#);
        core.heard_reply(r#"{"id":3,"ok":false,"error":"Nein."}"#);
        core.heard_reply(r#"{"id":9,"ok":true}"#);
        core.heard_reply("nonsense");
        assert_eq!(first.try_recv().unwrap().unwrap().get(), r#"[{"uri":"a"}]"#);
        assert_eq!(second.try_recv().unwrap().unwrap().get(), "null");
        assert_eq!(third.try_recv().unwrap().unwrap_err(), "Nein.");
        assert!(core.waiting.is_empty());
    }

    #[test]
    fn tells_those_waiting_when_the_page_was_loaded_anew() {
        let mut core = Core::default();
        core.heard_status(STATUS);
        let (_, _, mut asked, _) = core.ask("library".into(), json!([]));
        // The same page saying something else about itself is not a new page.
        core.heard_status(&STATUS.replace("\"ready\":true", "\"ready\":false"));
        assert!(asked.try_recv().is_err());
        core.heard_status(&STATUS.replace("\"boot\":\"a\"", "\"boot\":\"b\""));
        assert_eq!(asked.try_recv().unwrap().unwrap_err(), RELOADED);
        // The new page listens; calls go straight to it.
        assert!(core.ask("library".into(), json!([])).1.is_some());
    }

    #[test]
    fn does_not_carry_out_what_was_asked_of_the_tray_long_ago() {
        let mut core = Core::default();
        core.tell("toggle");
        // Spotify only came up minutes later, say because there was no network.
        core.held[0].since -= STARTUP_TIMEOUT + Duration::from_secs(1);
        core.tell("next");
        let out = core.heard_status(STATUS);
        assert_eq!(kinds(&out), ["call", "status"]);
        let Out::ToEngine(call) = &out[0] else { panic!() };
        assert_eq!(call.method, "next");
    }

    #[test]
    fn forgets_a_call_nobody_waits_for_any_more() {
        let mut core = Core::default();
        let (id, _, _answer, _) = core.ask("library".into(), json!([]));
        core.give_up(id);
        assert_eq!(kinds(&core.heard_status(STATUS)), ["status"]);
        assert!(core.waiting.is_empty());
    }

    const OWN: &str = r#"{"loggedIn":true,"ready":true,"blocked":false,"boot":"n","native":true}"#;
    const PAGE: &str = r#"{"loggedIn":true,"ready":true,"blocked":false,"boot":"p"}"#;

    /// What the UI was told last, as (sound, blocked, boot, loggedIn).
    fn told(core: &Core) -> (String, bool, String, bool) {
        let status: serde_json::Value = serde_json::from_str(core.status.as_ref().unwrap().get()).unwrap();
        let text = |name: &str| status[name].as_str().unwrap_or_default().to_string();
        (text("sound"), status["blocked"] == true, text("boot"), status["loggedIn"] == true)
    }

    #[test]
    fn has_spotifys_player_take_over_when_its_music_is_refused() {
        let mut core = Core::default();
        core.heard_status(OWN);
        core.ask("play".into(), json!([{"contextUri": "spotify:album:1"}]));
        let out = core.heard_status(&OWN.replace("\"blocked\":false", "\"blocked\":true"));
        assert_eq!(kinds(&out), ["open player", "status"]);
        // Nothing for the user to do about it, so nothing that says so.
        assert_eq!(told(&core), ("starting".into(), false, "n".into(), true));
        // Said again, it does not open a second one.
        assert!(core.heard_status(&OWN.replace("\"blocked\":false", "\"blocked\":true")).is_empty());

        assert_eq!(kinds(&core.heard_player_status(&PAGE.replace("\"ready\":true", "\"ready\":false"))), ["status"]);
        let out = core.heard_player_status(PAGE);
        assert_eq!(kinds(&out), ["player call", "status"]);
        let Out::ToPlayer(call) = &out[0] else { panic!() };
        assert_eq!((call.id, call.method.as_str(), &call.args), (0, "play", &json!([{"contextUri": "spotify:album:1"}])));
        assert_eq!(told(&core), ("ready".into(), false, "n+p".into(), true));
    }

    #[test]
    fn with_two_engines_each_is_asked_what_is_its_business() {
        let mut core = Core::default();
        core.add_player();
        core.heard_status(OWN);
        // The lists do not wait for the page.
        assert!(matches!(core.ask("library".into(), json!([])).1, Some(Out::ToEngine(_))));
        assert!(core.ask("toggle".into(), json!([])).1.is_none());
        assert_eq!(kinds(&core.heard_state(STATE)), ["state", "tooltip", "playing"]);
        assert_eq!(kinds(&core.heard_player_status(PAGE)), ["player call", "status"]);
        assert!(matches!(core.ask("play".into(), json!([])).1, Some(Out::ToPlayer(_))));
        assert!(matches!(core.ask("search".into(), json!(["x"])).1, Some(Out::ToEngine(_))));
        assert!(matches!(core.tell("next"), Some(Out::ToPlayer(_))));
        assert!(matches!(core.ask("logout".into(), json!([])).1, Some(Out::ToEngine(_))));
        assert!(matches!(core.log_out_player(), Some(Out::ToPlayer(call)) if call.method == "logout"));
        // Once the player has said what is playing, the engine's idea of it does not count.
        let paused = STATE.replace("\"isPlaying\":true", "\"isPlaying\":false");
        assert_eq!(kinds(&core.heard_player_state(&paused)), ["state", "playing"]);
        assert!(core.heard_state(STATE).is_empty());
    }

    #[test]
    fn says_when_the_player_has_no_login_and_goes_on_once_it_has() {
        let mut core = Core::default();
        core.add_player();
        core.heard_status(OWN);
        assert!(!core.player_wants_login());
        let (_, _, mut early, _) = core.ask("library".into(), json!([]));
        core.heard_player_status(&PAGE.replace("true", "false"));
        assert_eq!(told(&core), ("login".into(), false, "n+p".into(), true));
        assert!(core.player_wants_login());
        let (_, out, mut answer, _) = core.ask("play".into(), json!([]));
        assert!(out.is_none());
        assert_eq!(answer.try_recv().unwrap().unwrap_err(), NO_PLAYER_LOGIN);
        // The page comes back from the login as a new one. Who asked the engine is not bothered by that.
        let out = core.heard_player_status(&PAGE.replace("\"p\"", "\"q\""));
        assert_eq!(kinds(&out), ["hide player", "status"]);
        assert!(early.try_recv().is_err());
        assert!(!core.player_wants_login());
        let (_, _, mut asked, _) = core.ask("pause".into(), json!([]));
        core.heard_player_status(&PAGE.replace("\"p\"", "\"r\""));
        assert_eq!(asked.try_recv().unwrap().unwrap_err(), RELOADED);
    }

    #[test]
    fn names_the_track_in_the_tooltip() {
        assert_eq!(tooltip_of(STATE), "Song – Band");
        assert_eq!(tooltip_of(r#"{"track":{"name":"Solo","artists":""}}"#), "Solo");
        assert_eq!(tooltip_of(r#"{"track":null}"#), "Rustify");
        assert_eq!(tooltip_of("broken"), "Rustify");
        let long = format!(r#"{{"track":{{"name":"{}","artists":"B"}}}}"#, "ä".repeat(200));
        let tip = tooltip_of(&long);
        assert_eq!(tip.chars().count(), TOOLTIP_AT_MOST);
        assert!(tip.ends_with('…'));
    }
}
