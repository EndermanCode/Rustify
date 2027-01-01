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
    Tooltip(String),
    /// Whether something is playing, for the button in the taskbar that pauses or plays.
    Playing(bool),
}

#[derive(Deserialize)]
struct StatusLine {
    boot: Option<String>,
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

struct Core {
    seq: u64,
    status: Option<Box<RawValue>>,
    state: Option<Box<RawValue>>,
    /// Tells one run of the engine script from the next.
    boot: Option<String>,
    /// The engine has announced itself, which it does once it listens.
    up: bool,
    next_id: u64,
    waiting: HashMap<u64, oneshot::Sender<Answer>>,
    /// Calls made before the engine listened, in the order they were made.
    held: Vec<Held>,
    tooltip: String,
    playing: bool,
}

impl Default for Core {
    fn default() -> Self {
        Self {
            seq: 0,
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
        let boot = serde_json::from_str::<StatusLine>(json).ok().and_then(|line| line.boot);
        if let (Some(before), Some(now)) = (&self.boot, &boot) {
            if before != now {
                // Spotify's page was loaded anew, as after a fresh login: what it was asked before is
                // lost with the old page. Saying so at once lets the askers ask again.
                for (_, asker) in self.waiting.drain() {
                    let _ = asker.send(Err(RELOADED.into()));
                }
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
        let changed = self.status.as_deref().map(RawValue::get) != Some(status.get());
        if changed {
            out.push(Out::Status(self.news(&status)));
            self.status = Some(status);
        }
        out
    }

    /// The engine said what is playing.
    fn heard_state(&mut self, json: &str) -> Vec<Out> {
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
        let _ = asker.send(answer);
    }

    /// Asks the engine something. Gives the call if it can go out now (otherwise it is held until the
    /// engine listens), where the answer will arrive, and how long to wait for it.
    fn ask(&mut self, method: String, args: serde_json::Value) -> (u64, Option<Call>, oneshot::Receiver<Answer>, Duration) {
        let id = self.next_id;
        self.next_id += 1;
        let (asker, answer) = oneshot::channel();
        self.waiting.insert(id, asker);
        let call = Call { id, method, args };
        if self.up {
            (id, Some(call), answer, CALL_TIMEOUT)
        } else {
            self.held.push(Held { call, since: Instant::now() });
            (id, None, answer, STARTUP_TIMEOUT)
        }
    }

    /// Tells the engine to do something without waiting for how it went, as the tray does.
    fn tell(&mut self, method: &str) -> Option<Call> {
        let call = Call { id: 0, method: method.into(), args: serde_json::Value::Array(Vec::new()) };
        if self.up {
            Some(call)
        } else {
            self.held.push(Held { call, since: Instant::now() });
            None
        }
    }

    /// Nobody waits for this answer any more.
    fn give_up(&mut self, id: u64) {
        self.waiting.remove(&id);
        self.held.retain(|held| held.call.id != id);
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

pub fn heard_reply(app: &AppHandle, json: &str) {
    app.state::<Hub>().core().heard_reply(json);
}

/// Has the engine do something and gives what it answers, as the JSON it sent.
pub async fn ask(app: &AppHandle, method: String, args: serde_json::Value) -> Result<String, String> {
    let (id, call, answer, patience) = app.state::<Hub>().core().ask(method, args);
    if let Some(call) = call {
        carry_out(app, vec![Out::ToEngine(call)]);
    }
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
    if let Some(call) = call {
        carry_out(app, vec![Out::ToEngine(call)]);
    }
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
        assert_eq!(now.unwrap().id, 2);
        assert_eq!(patience, CALL_TIMEOUT);
        assert_eq!(core.tell("next").unwrap().method, "next");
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
