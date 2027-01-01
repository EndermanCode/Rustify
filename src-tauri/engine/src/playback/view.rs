//! What is known about the playback: on all of the user's devices, as Spotify last said it, and on this
//! one, which knows better about itself. Tells the UI what is news.

use super::{
    command::Options,
    names::Names,
    news::{news, Told},
    state,
};
use crate::{
    catalog::{map::complete_track, Catalog, Report},
    protocol::{EngineStatus, PlayerState, Track},
    Listener,
};
use futures_util::future::BoxFuture;
use librespot_protocol::{
    connect::{Cluster, DeviceInfo},
    player::PlayerState as Shared,
};
use protobuf::MessageField;
use serde_json::json;
use std::{
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

/// Where names and covers come from.
pub trait Details: Send + Sync + 'static {
    fn tracks(&self, uris: Vec<String>) -> BoxFuture<'_, Result<Vec<Track>, String>>;
}

impl Details for Catalog {
    fn tracks(&self, uris: Vec<String>) -> BoxFuture<'_, Result<Vec<Track>, String>> {
        Box::pin(async move { Catalog::tracks(self, &uris).await })
    }
}

/// What this device says about itself.
#[derive(Clone, Debug)]
pub struct Own {
    pub active: bool,
    pub device: DeviceInfo,
    pub player: Shared,
}

/// What can be wrong, each with words for the user. The UI is told of the first that is.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Problems {
    pub login: Option<String>,
    pub connection: Option<String>,
    pub sound: Option<String>,
}

#[derive(Default)]
struct Known {
    status: EngineStatus,
    problems: Problems,
    told_status: Option<EngineStatus>,
    /// Whether there is a connection that takes commands.
    connected: bool,
    /// The shared state, and when it came.
    cluster: Option<(Cluster, u64)>,
    own: Option<Own>,
    /// How far Spotify's clock is ahead of this one.
    ahead_ms: i64,
    /// Shuffle and repeat chosen while nothing plays, for whatever is started next.
    options: Option<Options>,
    told: Option<Told>,
    names: Names,
}

pub struct View {
    known: Mutex<Known>,
    changed: watch::Sender<()>,
    listener: Arc<dyn Listener>,
    details: Arc<dyn Details>,
    report: Report,
    pub device_id: String,
}

pub fn clock() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

impl Known {
    /// The state of things now: Spotify's, with what this device knows better put in its place.
    fn now(&self, own_id: &str, at: u64) -> Option<Cluster> {
        if self.cluster.is_none() && self.own.is_none() {
            return None;
        }
        let (mut cluster, came) = self.cluster.clone().unwrap_or_default();
        cluster.server_timestamp_ms += at.saturating_sub(came) as i64;
        let active = self.own.as_ref().is_some_and(|own| own.active);
        if let Some(own) = &self.own {
            cluster.device.insert(own_id.to_string(), own.device.clone());
            if active {
                cluster.active_device_id = own_id.to_string();
                cluster.player_state = MessageField::some(own.player.clone());
                cluster.server_timestamp_ms = at as i64 + self.ahead_ms;
            }
        }
        // Left over from the last time the app ran: this device is not playing.
        if !active && cluster.active_device_id == own_id {
            cluster.active_device_id.clear();
        }
        if let (Some(options), false) = (self.options, state::has_live_device(&cluster, own_id)) {
            options.apply(cluster.player_state.mut_or_insert_default().options.mut_or_insert_default());
        }
        Some(cluster)
    }
}

impl View {
    pub fn new(device_id: String, listener: Arc<dyn Listener>, details: Arc<dyn Details>, report: Report) -> Arc<Self> {
        let status = EngineStatus { boot: uuid::Uuid::new_v4().to_string(), native: true, ..Default::default() };
        Arc::new(Self { known: Mutex::new(Known { status, ..Default::default() }), changed: watch::Sender::new(()), listener, details, report, device_id })
    }

    fn known(&self) -> MutexGuard<'_, Known> {
        self.known.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn report(&self, message: &str, data: serde_json::Value) {
        (self.report)(message, data);
    }

    /// Changes something and tells the UI of whatever became of it.
    fn change(self: &Arc<Self>, change: impl FnOnce(&mut Known)) {
        change(&mut self.known());
        self.changed.send_replace(());
        self.announce_status();
        self.announce(false);
    }

    pub fn announce_status(&self) {
        let mut known = self.known();
        let problems = &known.problems;
        let status = EngineStatus {
            ready: known.connected && (known.cluster.is_some() || known.own.is_some()),
            problem: problems.login.clone().or_else(|| problems.connection.clone()).or_else(|| problems.sound.clone()),
            ..known.status.clone()
        };
        if known.told_status.as_ref() != Some(&status) {
            // Told while the state is held, so that no older news can overtake it.
            self.listener.status(&status);
            known.told_status = Some(status);
        }
    }

    /// Tells the UI the playback state if it is news, or in any case if `always`.
    pub fn announce(self: &Arc<Self>, always: bool) {
        let wanted = {
            let mut known = self.known();
            let Some(state) = self.state(&known) else { return };
            // Titles and covers are loaded separately. The whole queue is asked for, nearest track
            // first: the lists in the UI scroll through all of it.
            let bare = |track: &&Track| track.uri.starts_with("spotify:track:") && (track.name.is_empty() || track.cover.is_none() || known.names.is_provisional(&track.uri));
            let wanted: Vec<String> = state.track.iter().chain(&state.queue).filter(bare).map(|track| track.uri.clone()).collect();
            let told = if always { None } else { known.told.as_ref() };
            if let Some(worth) = news(told, &state) {
                self.listener.state(&state);
                known.told = Some(worth);
            }
            known.names.want(wanted, Instant::now())
        };
        if !wanted.is_empty() {
            self.load(wanted);
        }
    }

    fn state(&self, known: &Known) -> Option<PlayerState> {
        let at = clock();
        let mut state = state::state_of(&known.now(&self.device_id, at)?, &self.device_id, at);
        for track in state.track.iter_mut().chain(&mut state.queue) {
            let details = known.names.lookup(&track.uri);
            *track = complete_track(std::mem::take(track), details);
        }
        Some(state)
    }

    fn load(self: &Arc<Self>, uris: Vec<String>) {
        let view = self.clone();
        tokio::spawn(async move {
            let answer = view.details.tracks(uris.clone()).await;
            if let Err(err) = &answer {
                view.report("track details failed", json!({ "error": err, "tracks": uris.len() }));
            }
            if view.known().names.answered(uris, answer.ok(), Instant::now()) {
                view.announce(false);
            }
        });
    }

    /// The shared state as it is now; none before the first one came.
    pub fn now(&self) -> Option<Cluster> {
        self.known().now(&self.device_id, clock())
    }

    pub fn own(&self) -> Option<Own> {
        self.known().own.clone()
    }

    pub fn is_connected(&self) -> bool {
        self.known().connected
    }

    pub fn is_logged_in(&self) -> Option<bool> {
        self.known().status.logged_in
    }

    pub fn heard_cluster(self: &Arc<Self>, cluster: Cluster) {
        self.change(|known| known.cluster = Some((cluster, clock())));
    }

    pub fn heard_own(self: &Arc<Self>, own: Own, ahead_ms: i64) {
        self.change(|known| {
            // What was chosen for the next start has gone into it.
            if own.active {
                known.options = None;
            }
            known.own = Some(own);
            known.ahead_ms = ahead_ms;
        });
    }

    /// This device was paused without the connection knowing.
    pub fn paused_here(self: &Arc<Self>) {
        self.change(|known| {
            let server_now = clock() as i64 + known.ahead_ms;
            if let Some(own) = known.own.as_mut().filter(|own| own.active) {
                let moving = state::intends_to_play(&own.player);
                own.player.position_as_of_timestamp = state::position(&own.player, server_now, moving) as i64;
                own.player.timestamp = server_now;
                own.player.is_paused = true;
            }
        });
    }

    pub fn volume_here(self: &Arc<Self>, volume: u16) {
        self.change(|known| {
            if let Some(own) = &mut known.own {
                own.device.volume = volume.into();
            }
        });
    }

    pub fn heard_track(self: &Arc<Self>, track: Track) {
        self.change(|known| known.names.playing(track));
    }

    pub fn set_connected(self: &Arc<Self>, connected: bool) {
        self.change(|known| {
            known.connected = connected;
            if connected {
                known.status.logged_in = Some(true);
                known.status.blocked = false;
                known.problems.connection = None;
                known.problems.login = None;
            }
        });
    }

    /// There is an account, but nothing is known about it yet.
    pub fn set_logged_in(self: &Arc<Self>, logged_in: bool) {
        self.change(|known| known.status.logged_in = Some(logged_in));
    }

    /// Forgets everything about the account that was logged in.
    pub fn logged_out(self: &Arc<Self>) {
        self.change(|known| {
            let status = EngineStatus { logged_in: Some(false), boot: std::mem::take(&mut known.status.boot), native: true, ..Default::default() };
            let problems = std::mem::take(&mut known.problems);
            *known = Known { status, problems, told_status: known.told_status.take(), ..Default::default() };
            known.problems.connection = None;
        });
        // Nothing is known any more, and the UI must not go on showing what was.
        self.listener.state(&PlayerState { at: clock(), ..Default::default() });
    }

    pub fn set_blocked(self: &Arc<Self>, blocked: bool) {
        self.change(|known| known.status.blocked = blocked);
    }

    pub fn set_problem(self: &Arc<Self>, change: impl FnOnce(&mut Problems)) {
        self.change(|known| change(&mut known.problems));
    }

    pub fn choose(self: &Arc<Self>, change: impl FnOnce(&mut Options)) {
        self.change(|known| {
            let from_state = || known.cluster.as_ref().map(|(cluster, _)| Options::of(&cluster.player_state)).unwrap_or_default();
            let mut options = known.options.unwrap_or_else(from_state);
            change(&mut options);
            known.options = Some(options);
        });
    }

    /// Waits until `done` finds what it looks for. None if that takes longer than `limit`.
    pub async fn until<T>(&self, limit: Duration, mut done: impl FnMut(&Self) -> Option<T>) -> Option<T> {
        let mut changed = self.changed.subscribe();
        let look = async {
            loop {
                changed.borrow_and_update();
                if let Some(found) = done(self) {
                    return found;
                }
                if changed.changed().await.is_err() {
                    return std::future::pending().await;
                }
            }
        };
        tokio::time::timeout(limit, look).await.ok()
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::playback::state::tests::cluster;

    /// Hears everything and keeps it.
    #[derive(Default)]
    pub struct Ear {
        pub statuses: Mutex<Vec<EngineStatus>>,
        pub states: Mutex<Vec<PlayerState>>,
        pub log: Mutex<Vec<String>>,
    }

    impl Listener for Ear {
        fn status(&self, status: &EngineStatus) {
            self.statuses.lock().unwrap().push(status.clone());
        }
        fn state(&self, state: &PlayerState) {
            self.states.lock().unwrap().push(state.clone());
        }
        fn log(&self, message: &str, data: serde_json::Value) {
            self.log.lock().unwrap().push(format!("{message} {data}"));
        }
    }

    impl Ear {
        pub fn last_status(&self) -> EngineStatus {
            self.statuses.lock().unwrap().last().cloned().unwrap_or_default()
        }
        pub fn last_state(&self) -> PlayerState {
            self.states.lock().unwrap().last().cloned().unwrap_or_default()
        }
    }

    /// Knows a name for every track.
    pub struct Namer;
    impl Details for Namer {
        fn tracks(&self, uris: Vec<String>) -> BoxFuture<'_, Result<Vec<Track>, String>> {
            let track = |uri: String| Track { name: format!("Name of {uri}"), cover: Some("cover".into()), uri, ..Default::default() };
            Box::pin(async move { Ok(uris.into_iter().map(track).collect()) })
        }
    }

    pub fn view() -> (Arc<View>, Arc<Ear>) {
        let ear = Arc::new(Ear::default());
        let log = ear.clone();
        (View::new("me".into(), ear.clone(), Arc::new(Namer), Arc::new(move |message, data| log.log(message, data))), ear)
    }

    pub fn own(active: bool) -> Own {
        let cluster = cluster();
        Own { active, device: cluster.device["me"].clone(), player: cluster.player_state.unwrap() }
    }

    #[tokio::test]
    async fn is_ready_once_connected_and_told_what_is_playing() {
        let (view, ear) = view();
        view.announce_status();
        assert_eq!((ear.last_status().logged_in, ear.last_status().ready, ear.last_status().native), (None, false, true));
        view.set_connected(true);
        assert_eq!((ear.last_status().logged_in, ear.last_status().ready), (Some(true), false));
        view.heard_cluster(cluster());
        assert!(ear.last_status().ready);
        let told = ear.statuses.lock().unwrap().len();
        view.heard_cluster(cluster());
        assert_eq!(ear.statuses.lock().unwrap().len(), told);
    }

    #[tokio::test]
    async fn trusts_this_device_about_itself_and_spotify_about_the_others() {
        let (view, ear) = view();
        // Spotify still believes that this app plays, from the last time it ran.
        view.heard_cluster(cluster());
        view.heard_own(own(false), 0);
        assert_eq!((ear.last_state().is_playing, ear.last_state().active_here), (false, false));
        let mut playing = own(true);
        playing.player.timestamp = clock() as i64 + 5000;
        view.heard_own(playing, 5000);
        let state = ear.last_state();
        assert!(state.is_playing && state.active_here && state.position_ms.abs_diff(30_000) < 1000);
        view.heard_own(own(false), 0);
        view.heard_cluster(Cluster { active_device_id: "other".into(), ..cluster() });
        assert_eq!((ear.last_state().active_here, ear.last_state().active_device.as_deref()), (false, Some("Handy")));
    }

    #[tokio::test]
    async fn fills_in_names_and_covers() {
        let (view, ear) = view();
        let mut bare = cluster();
        bare.player_state.as_mut().unwrap().track.as_mut().unwrap().metadata.clear();
        view.heard_cluster(Cluster { active_device_id: "other".into(), ..bare });
        assert_eq!(ear.last_state().track.unwrap().name, "");
        view.until(Duration::from_secs(1), |_| (ear.last_state().track?.name == "Name of spotify:track:1").then_some(())).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(ear.last_state().track.unwrap().name, "Name of spotify:track:1");
        assert_eq!(ear.last_state().queue[0].name, "T2");
    }

    #[tokio::test]
    async fn remembers_shuffle_and_repeat_while_nothing_plays() {
        let (view, ear) = view();
        view.heard_cluster(Cluster { active_device_id: String::new(), ..cluster() });
        assert!(ear.last_state().shuffle);
        view.choose(|options| options.shuffle = false);
        let state = ear.last_state();
        assert_eq!((state.shuffle, state.repeat), (false, crate::protocol::RepeatMode::Context));
    }

    #[tokio::test]
    async fn forgets_the_account_at_logout_but_not_why() {
        let (view, ear) = view();
        view.set_connected(true);
        view.heard_cluster(cluster());
        let boot = ear.last_status().boot;
        view.set_problem(|problems| problems.login = Some("darum".into()));
        view.logged_out();
        let status = ear.last_status();
        assert_eq!((status.logged_in, status.ready, status.problem.as_deref(), status.boot), (Some(false), false, Some("darum"), boot));
        assert!(ear.last_state().track.is_none() && view.now().is_none());
    }
}
