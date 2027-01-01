//! The connection to Spotify and the player: made when there is a login, made anew when it breaks, for
//! as long as the app runs. A session of librespot's cannot be used again once it is over; the player
//! outlives it, so that the sound goes on meanwhile.

use super::{
    desk::{go_on, Here},
    output::{Open, Output},
    view::{Own, View},
};
use crate::{
    catalog::Catalog,
    protocol::{Artist, Track},
    web::SpotifyWeb,
};
use futures_util::{future::BoxFuture, Stream, StreamExt};
use librespot_connect::{ConnectConfig, Halt, Spirc, SpircNews};
use librespot_core::{
    authentication::Credentials,
    cache::Cache,
    config::DeviceType,
    dealer::protocol::{Command, PayloadValue},
    error::ErrorKind,
    AuthenticationError, Error, Session, SessionConfig,
};
use librespot_metadata::audio::{AudioItem, UniqueFields};
use librespot_playback::{
    config::{Bitrate, PlayerConfig, VolumeCtrl},
    mixer::{softmixer::SoftMixer, Mixer, MixerConfig},
    player::{Player, PlayerEvent},
};
use librespot_protocol::{authentication::AuthenticationType, keyexchange::ErrorCode, player::PlayerState as Shared};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, PoisonError,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, oneshot, Notify},
    task::JoinHandle,
    time::{interval, sleep, timeout},
};

const AUDIO_CACHE_LIMIT: u64 = 1 << 30;
const CREDENTIALS: &str = "credentials.json";
/// How long one try to connect may take, and how long Spotify may take to name the kind of account.
const ATTEMPT: Duration = Duration::from_secs(30);
const ACCOUNT: Duration = Duration::from_secs(10);
const LONGEST_PAUSE: Duration = Duration::from_secs(30);
/// A connection that held this long counts as a good one.
const HELD: Duration = Duration::from_secs(30);
/// How long a command may take, loading a long list included.
const COMMAND: Duration = Duration::from_secs(15);
/// How long saying goodbye to Spotify may take.
const GOODBYE: Duration = Duration::from_millis(1200);
/// After being cut off for longer than this the music does not start again by itself.
const STILL_LISTENING: Duration = Duration::from_secs(10 * 60);
/// What the first search needs is fetched this long after the login, when the UI has what it shows first.
const QUIET: Duration = Duration::from_secs(8);
/// Until the user has set one.
const FIRST_VOLUME: u16 = (u16::MAX as u32 * 8 / 10) as u16;

const NO_CONNECTION: &str = "Keine Verbindung zu Spotify. Rustify versucht es weiter.";
const REJECTED: &str = "Spotify hat die Anmeldung nicht angenommen. Bitte melde dich neu an.";
const PREMIUM: &str = "Rustify braucht ein Konto mit Spotify Premium. Mit diesem Konto lässt sich hier nichts abspielen.";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub enum Order {
    Login(Credentials),
    Logout(oneshot::Sender<()>),
    Shutdown(oneshot::Sender<()>),
}

/// Why there is no connection.
#[derive(Debug, PartialEq)]
enum Failure {
    /// Spotify does not accept this login, now or later.
    Rejected,
    NoPremium,
    /// There was one, and it broke.
    Lost,
    /// Anything else, which may be different next time.
    Trouble(String),
}

/// What ends a connection, or a try at one.
enum End {
    /// None when nobody can give orders any more.
    Ordered(Option<Order>),
    Failed(Failure),
}

fn failure(err: &Error) -> Failure {
    match err.error.downcast_ref::<AuthenticationError>() {
        Some(AuthenticationError::LoginFailed(ErrorCode::PremiumAccountRequired)) => Failure::NoPremium,
        Some(AuthenticationError::LoginFailed(ErrorCode::BadCredentials | ErrorCode::CouldNotValidateCredentials | ErrorCode::ExtraVerificationRequired)) => Failure::Rejected,
        Some(AuthenticationError::LoginFailed(code)) => Failure::Trouble(format!("{code:?}")),
        // The words of the error may contain addresses; its kind does for the log.
        _ => Failure::Trouble(format!("{:?}", err.kind)),
    }
}

/// The words for the user when a command did not work.
fn in_words(err: &Error) -> String {
    match err.kind {
        ErrorKind::FailedPrecondition => "Auf diesem Gerät läuft gerade nichts.".into(),
        ErrorKind::NotFound => "Spotify hat dazu keine abspielbaren Titel gefunden.".into(),
        kind => format!("Spotify hat den Befehl nicht ausgeführt ({kind:?})."),
    }
}

/// What the player was last heard to do. The shared state says what is wanted, this what is.
#[derive(Clone, Debug, Default)]
struct Sound {
    uri: String,
    position_ms: u64,
    playing: bool,
    /// The track came to its end, or broke off.
    ended: bool,
}

/// What was playing here when the connection broke.
struct Carry {
    player: Shared,
    since: Instant,
}

type JamNews = Pin<Box<dyn Stream<Item = Value> + Send>>;

struct Link {
    session: Session,
    spirc: Arc<Spirc>,
    task: JoinHandle<()>,
    news: mpsc::UnboundedReceiver<SpircNews>,
    jam: JamNews,
}

/// Ends a session that came to nothing, also when the try is given up halfway.
struct Unfinished(Option<Session>);

impl Drop for Unfinished {
    fn drop(&mut self) {
        if let Some(session) = self.0.take() {
            session.shutdown();
        }
    }
}

pub type Speakers = Arc<dyn Fn() -> Open + Send + Sync>;

/// What the connection is made with.
pub struct Setup {
    pub view: Arc<View>,
    pub web: Arc<SpotifyWeb>,
    pub catalog: Arc<Catalog>,
    pub session: SessionConfig,
    /// What the user's other devices call this one.
    pub name: String,
    /// Not a device to play on.
    pub silent: bool,
    /// Where the login is kept.
    pub dir: PathBuf,
    /// Where music already loaded is kept.
    pub audio: PathBuf,
    pub speakers: Speakers,
}

pub struct Connection {
    setup: Setup,
    view: Arc<View>,
    cache: Option<Cache>,
    mixer: Arc<SoftMixer>,
    player: Mutex<Option<Arc<Player>>>,
    sound: Mutex<Sound>,
    spirc: Mutex<Option<Arc<Spirc>>>,
    orders: mpsc::UnboundedSender<Order>,
    nudge: Notify,
    silent: AtomicBool,
    /// Who was logged in last.
    user: Mutex<Option<String>>,
}

/// What is kept in mind from one connection to the next.
#[derive(Default)]
struct Course {
    credentials: Option<Credentials>,
    /// The login is new: Spotify has not accepted it yet.
    fresh: bool,
    /// The catalogue has been told of the login.
    prepared: bool,
    failures: u32,
    carry: Option<Carry>,
}

impl Connection {
    pub fn start(setup: Setup) -> Result<Arc<Self>, String> {
        let view = setup.view.clone();
        let dir = Some(setup.dir.as_path());
        let cache = Cache::new(dir, dir, Some(setup.audio.as_path()), Some(AUDIO_CACHE_LIMIT)).or_else(|_| {
            view.report("no audio cache", json!({}));
            Cache::new(dir, dir, None, None)
        });
        let cache = cache.ok();
        if cache.is_none() {
            view.report("the login cannot be kept", json!({}));
        }
        let mixer = SoftMixer::open(MixerConfig { volume_ctrl: VolumeCtrl::Cubic(VolumeCtrl::DEFAULT_DB_RANGE), ..Default::default() }).map_err(|err| err.to_string())?;
        mixer.set_volume(cache.as_ref().and_then(Cache::volume).unwrap_or(FIRST_VOLUME));
        let (orders, ordered) = mpsc::unbounded_channel();
        let silent = AtomicBool::new(setup.silent);
        let connection =
            Arc::new(Self { setup, view, cache, mixer: Arc::new(mixer), player: Mutex::default(), sound: Mutex::default(), spirc: Mutex::default(), orders, nudge: Notify::new(), silent, user: Mutex::default() });
        let credentials = connection.cache.as_ref().and_then(Cache::credentials);
        match credentials {
            None => connection.view.set_logged_in(false),
            Some(_) => connection.view.announce_status(),
        }
        tokio::spawn(connection.clone().supervise(Course { credentials, ..Default::default() }, ordered));
        Ok(connection)
    }

    pub fn order(&self, order: Order) {
        self.orders.send(order).ok();
    }

    /// From now on this is no device to play on, also after the connection was made anew.
    pub fn silence(&self) {
        self.silent.store(true, Ordering::Relaxed);
        self.with_player(Player::stop);
        if let Some(spirc) = &*lock(&self.spirc) {
            spirc.silence().ok();
        }
    }

    /// As it was last set. The mixer itself knows it only after some rounding.
    fn volume(&self) -> u16 {
        self.cache.as_ref().and_then(Cache::volume).unwrap_or_else(|| self.mixer.volume())
    }

    /// Does something with the player if there is one.
    fn with_player(&self, act: impl FnOnce(&Player)) {
        if let Some(player) = &*lock(&self.player) {
            act(player);
        }
    }

    async fn supervise(self: Arc<Self>, mut course: Course, mut orders: mpsc::UnboundedReceiver<Order>) {
        loop {
            let end = match course.credentials.clone() {
                None => End::Ordered(orders.recv().await),
                Some(credentials) => {
                    let tried = tokio::select! {
                        biased;
                        order = orders.recv() => Err(End::Ordered(order)),
                        tried = self.attempt(credentials) => tried.map_err(End::Failed),
                    };
                    match tried {
                        Ok(link) => self.stay(link, &mut course, &mut orders).await,
                        Err(end) => end,
                    }
                }
            };
            let order = match end {
                End::Ordered(order) => order,
                End::Failed(failure) => match self.failed(failure, &mut course, &mut orders).await {
                    Some(End::Ordered(order)) => order,
                    _ => continue,
                },
            };
            match order {
                Some(Order::Login(credentials)) => {
                    *lock(&self.sound) = Sound::default();
                    course = Course { credentials: Some(credentials), fresh: true, ..Default::default() };
                }
                Some(Order::Logout(done)) => {
                    course = Course::default();
                    self.forget();
                    done.send(()).ok();
                }
                Some(Order::Shutdown(done)) => {
                    self.with_player(Player::pause);
                    done.send(()).ok();
                    return;
                }
                None => return,
            }
        }
    }

    /// Takes in a failure, and waits before the next try. Returns an order that came meanwhile.
    async fn failed(&self, failure: Failure, course: &mut Course, orders: &mut mpsc::UnboundedReceiver<Order>) -> Option<End> {
        let words = match failure {
            Failure::Rejected => REJECTED,
            Failure::NoPremium => PREMIUM,
            Failure::Lost | Failure::Trouble(_) => {
                course.failures += 1;
                self.view.report("no connection", json!({ "why": format!("{failure:?}"), "failures": course.failures }));
                // A connection that just broke may be back at once; that is no problem to speak of.
                if failure != Failure::Lost {
                    self.view.set_problem(|problems| problems.connection = Some(NO_CONNECTION.into()));
                    self.view.set_logged_in(!course.fresh);
                }
                return tokio::select! {
                    order = orders.recv() => Some(End::Ordered(order)),
                    // Somebody is waiting for the connection, but not every press of a button is a try.
                    _ = async { self.nudge.notified().await; sleep(Duration::from_secs(1)).await } => None,
                    _ = sleep(pause_after(course.failures)) => None,
                };
            }
        };
        self.view.report("login refused", json!({ "why": format!("{failure:?}") }));
        *course = Course::default();
        self.forget();
        self.view.set_problem(|problems| problems.login = Some(words.into()));
        None
    }

    fn forget(&self) {
        let path = self.setup.dir.join(CREDENTIALS);
        if path.exists() && fs::remove_file(&path).is_err() {
            // What cannot be removed can be emptied.
            fs::write(&path, "").ok();
        }
        self.setup.web.set_session(None);
        self.with_player(Player::stop);
        self.view.logged_out();
    }

    /// The player; made on first use, and anew should it ever break.
    fn player(self: &Arc<Self>, session: &Session) -> Arc<Player> {
        let mut slot = lock(&self.player);
        if let Some(player) = slot.as_ref().filter(|player| !player.is_invalid()) {
            player.set_session(session.clone());
            return player.clone();
        }
        let config = PlayerConfig { bitrate: Bitrate::Bitrate320, gapless: true, normalisation: false, position_update_interval: Some(Duration::from_secs(1)), ..Default::default() };
        let (open, view) = ((self.setup.speakers)(), self.view.clone());
        let player = Player::new(config, session.clone(), self.mixer.get_soft_volume(), move || {
            Box::new(Output::new(open, Arc::new(move |problem| view.set_problem(|problems| problems.sound = problem))))
        });
        let (connection, mut events) = (Arc::downgrade(self), player.get_player_event_channel());
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                let Some(connection) = connection.upgrade() else { return };
                connection.heard(event);
            }
        });
        *slot = Some(player.clone());
        player
    }

    fn heard(&self, event: PlayerEvent) {
        let (track, position, playing, ended) = match event {
            PlayerEvent::TrackChanged { audio_item } => return self.view.heard_track(track_of(&audio_item)),
            PlayerEvent::Playing { track_id, position_ms, .. } | PlayerEvent::PositionChanged { track_id, position_ms, .. } | PlayerEvent::PositionCorrection { track_id, position_ms, .. } => {
                (track_id, position_ms, true, false)
            }
            PlayerEvent::Paused { track_id, position_ms, .. } => (track_id, position_ms, false, false),
            PlayerEvent::EndOfTrack { track_id, .. } | PlayerEvent::Unavailable { track_id, .. } => (track_id, 0, true, true),
            PlayerEvent::Stopped { track_id, .. } => (track_id, 0, false, false),
            _ => return,
        };
        *lock(&self.sound) = Sound { uri: track.to_uri().unwrap_or_default(), position_ms: position.into(), playing, ended };
    }

    async fn attempt(self: &Arc<Self>, credentials: Credentials) -> Result<Link, Failure> {
        let session = Session::new(self.setup.session.clone(), self.cache.clone());
        let mut unfinished = Unfinished(Some(session.clone()));
        let jam = jam_news(&session);
        let (observer, news) = mpsc::unbounded_channel();
        let config = ConnectConfig { name: self.setup.name.clone(), device_type: DeviceType::Computer, initial_volume: self.volume(), silent: self.silent.load(Ordering::Relaxed), ..Default::default() };
        let made = Spirc::with_observer(config, session.clone(), credentials, self.player(&session), self.mixer.clone(), Some(observer));
        let (spirc, run) = match timeout(ATTEMPT, made).await {
            Err(_) => return Err(Failure::Trouble("Timeout".into())),
            Ok(Err(_)) if session.lacks_premium() => return Err(Failure::NoPremium),
            Ok(Err(err)) => return Err(failure(&err)),
            Ok(Ok(made)) => made,
        };
        // Spotify names the kind of account a moment after the login. Until then nothing may play, so
        // the part that takes commands is not started yet.
        let named = async {
            while session.get_user_attribute("type").is_none() && !session.is_invalid() {
                sleep(Duration::from_millis(50)).await;
            }
        };
        let named = timeout(ACCOUNT, named).await;
        if session.lacks_premium() {
            return Err(Failure::NoPremium);
        }
        if named.is_err() || session.is_invalid() {
            return Err(Failure::Trouble("Account".into()));
        }
        unfinished.0 = None;
        Ok(Link { session, spirc: Arc::new(spirc), task: tokio::spawn(run), news, jam })
    }

    /// Stays connected for as long as it goes.
    async fn stay(self: &Arc<Self>, mut link: Link, course: &mut Course, orders: &mut mpsc::UnboundedReceiver<Order>) -> End {
        let since = Instant::now();
        course.fresh = false;
        let user = link.session.username();
        if lock(&self.user).replace(user.clone()).is_some_and(|before| before != user) {
            // Somebody else logged in without the one before logging out.
            self.setup.catalog.forget();
        }
        course.credentials = Some(Credentials {
            username: Some(link.session.username()),
            auth_type: AuthenticationType::AUTHENTICATION_STORED_SPOTIFY_CREDENTIALS,
            auth_data: link.session.auth_data(),
        });
        private(&self.setup.dir.join(CREDENTIALS));
        self.setup.web.set_session(Some(link.session.clone()));
        *lock(&self.spirc) = Some(link.spirc.clone());
        self.view.set_connected(true);
        self.view.report("connected", json!({ "resuming": course.carry.is_some() }));
        if !std::mem::replace(&mut course.prepared, true) {
            let catalog = self.setup.catalog.clone();
            tokio::spawn(async move {
                sleep(QUIET).await;
                catalog.prepare().await;
            });
        }

        let mut look = interval(Duration::from_secs(1));
        // While the playback is being taken up again the new connection knows nothing of it yet. What it
        // says of this device is held back, so that the UI does not blink.
        let mut held: Option<(Own, i64)> = None;
        let mut resuming: Option<JoinHandle<Result<(), String>>> = None;
        let failure = loop {
            tokio::select! {
                order = orders.recv() => {
                    self.part(link).await;
                    return End::Ordered(order);
                }
                Some(news) = link.news.recv() => match news {
                    SpircNews::Cluster(cluster) => {
                        let elsewhere = cluster.active_device_id != self.view.device_id && cluster.device.contains_key(&cluster.active_device_id);
                        self.view.heard_cluster(*cluster);
                        match course.carry.take() {
                            // The user went on listening on another device.
                            Some(_) if elsewhere => self.with_player(Player::stop),
                            Some(carry) => resuming = Some(tokio::spawn(self.clone().resume(carry))),
                            None => (),
                        }
                        if resuming.is_none() {
                            if let Some((own, ahead)) = held.take() {
                                self.view.heard_own(own, ahead);
                            }
                        }
                    }
                    SpircNews::Own { active, device, player } => {
                        let (own, ahead) = (Own { active, device: *device, player: *player }, link.session.time_delta() * 1000);
                        if active || (resuming.is_none() && course.carry.is_none()) {
                            held = None;
                            self.view.heard_own(own, ahead);
                        } else {
                            held = Some((own, ahead));
                        }
                    }
                    SpircNews::Halted(halt) => self.halted(halt),
                },
                Some(update) = link.jam.next() => self.setup.catalog.jam_heard(&update),
                done = async { resuming.as_mut().expect("checked by the condition").await }, if resuming.is_some() => {
                    resuming = None;
                    if !matches!(done, Ok(Ok(()))) {
                        self.view.report("could not go on after the connection broke", json!({}));
                        self.with_player(Player::stop);
                    }
                    if let Some((own, ahead)) = held.take() {
                        self.view.heard_own(own, ahead);
                    }
                }
                _ = &mut link.task => break Failure::Lost,
                _ = look.tick() => {
                    if since.elapsed() > HELD {
                        course.failures = 0;
                    }
                    if link.session.is_invalid() || lock(&self.player).as_ref().is_some_and(|player| player.is_invalid()) {
                        break Failure::Lost;
                    }
                }
            }
        };
        *lock(&self.spirc) = None;
        link.task.abort();
        if let Some(resuming) = resuming {
            resuming.abort();
        }
        let failure = if link.session.lacks_premium() { Failure::NoPremium } else { failure };
        link.session.shutdown();
        if course.carry.is_none() {
            course.carry = self.view.own().filter(|own| own.active).map(|own| Carry { player: own.player, since: Instant::now() });
        }
        self.view.set_connected(false);
        End::Failed(failure)
    }

    fn halted(&self, halt: Option<Halt>) {
        if let Some(halt) = halt {
            self.view.report("playback stopped by itself", json!({ "why": format!("{halt:?}") }));
        }
        self.view.set_blocked(halt == Some(Halt::Refused));
        let gone = halt == Some(Halt::Unavailable);
        self.view.set_problem(|problems| problems.sound = gone.then(|| "Viele Titel hintereinander ließen sich nicht laden, darum hat Rustify angehalten.".into()));
    }

    /// Ends the connection in good order: the others hear that this device is gone.
    async fn part(&self, mut link: Link) {
        *lock(&self.spirc) = None;
        self.view.set_connected(false);
        self.with_player(Player::pause);
        link.spirc.shutdown().ok();
        if timeout(GOODBYE, &mut link.task).await.is_err() {
            link.task.abort();
        }
        link.session.shutdown();
    }

    /// Goes on with what was playing when the connection broke.
    async fn resume(self: Arc<Self>, carry: Carry) -> Result<(), String> {
        let sound = lock(&self.sound).clone();
        let Some((state, position_ms, paused)) = taken_up(carry.player, &sound, carry.since.elapsed()) else {
            return Err("the list is over".into());
        };
        if sound.ended {
            // The player would start a track it has at its end over by rewinding it, and that can end
            // the process.
            self.with_player(Player::stop);
        }
        go_on(&*self, &state, position_ms, paused).await
    }
}

/// What Spotify pushes about Jams. The part that plays listens to it as well, but makes nothing of it.
fn jam_news(session: &Session) -> JamNews {
    let pushed = session.dealer().listen_for("social-connect/v2/session_update", |message| Ok(message.payload));
    let Ok(pushed) = pushed else { return Box::pin(futures_util::stream::pending()) };
    let read = |payload: Result<PayloadValue, Error>| async move {
        match payload {
            Ok(PayloadValue::Json(json)) => serde_json::from_str(&json).ok(),
            _ => None,
        }
    };
    Box::pin(pushed.filter_map(read))
}

fn pause_after(failures: u32) -> Duration {
    LONGEST_PAUSE.min(Duration::from_secs(1 << failures.saturating_sub(1).min(10)))
}

/// What to go on with after being cut off: the state to take up, the position in the track, and whether
/// to stay paused. None if the list came to its end.
fn taken_up(mut state: Shared, sound: &Sound, away: Duration) -> Option<(Shared, u64, bool)> {
    let mut paused = !super::state::intends_to_play(&state) || away > STILL_LISTENING;
    if sound.uri != state.track.uri {
        // It was still being loaded.
        let position = state.position_as_of_timestamp.max(0) as u64;
        return Some((state, position, paused));
    }
    if !sound.ended {
        paused |= !sound.playing;
        return Some((state, sound.position_ms, paused));
    }
    if !state.options.repeating_track {
        let next = state.next_tracks.iter().position(|track| !track.uri.is_empty() && track.uri != "spotify:delimiter")?;
        let track = state.next_tracks.remove(next);
        state.next_tracks.drain(..next);
        if let Some(before) = state.track.0.replace(Box::new(track)) {
            state.prev_tracks.push(*before);
        }
        // It was that of the track before.
        state.index.clear();
    }
    Some((state, 0, paused))
}

fn track_of(item: &AudioItem) -> Track {
    let mut covers: Vec<_> = item.covers.iter().collect();
    covers.sort_by_key(|cover| cover.width);
    let at_least = |width| covers.iter().find(|cover| cover.width >= width).or(covers.last()).map(|cover| cover.url.clone());
    let (cover, thumb) = (at_least(300), at_least(64));
    let (mut artist_list, mut album) = (Vec::<Artist>::new(), String::new());
    if let UniqueFields::Track { artists, album: name, .. } = &item.unique_fields {
        album.clone_from(name);
        for artist in artists.iter() {
            if !artist_list.iter().any(|known| known.name == artist.name) {
                artist_list.push(Artist { name: artist.name.clone(), uri: artist.id.to_uri().ok() });
            }
        }
    }
    Track {
        uri: item.uri.clone(),
        name: item.name.clone(),
        artists: artist_list.iter().map(|artist| artist.name.as_str()).collect::<Vec<_>>().join(", "),
        artist_uri: artist_list.first().and_then(|artist| artist.uri.clone()),
        artist_list,
        album,
        thumb: thumb.filter(|thumb| Some(thumb) != cover.as_ref()),
        cover,
        duration_ms: item.duration_ms.into(),
        ..Default::default()
    }
}

/// Lets nobody but the user read a file or folder.
pub fn private(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if path.is_dir() { 0o700 } else { 0o600 };
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).ok();
    }
    // On Windows the folder of the app's data belongs to the user alone already.
    #[cfg(not(unix))]
    let _ = path;
}

impl Here for Connection {
    fn run(&self, command: Command) -> BoxFuture<'_, Result<(), String>> {
        let spirc = lock(&self.spirc).clone();
        Box::pin(async move {
            let spirc = spirc.ok_or("Keine Verbindung zu Spotify. Bitte versuch es gleich noch einmal.")?;
            let ran = timeout(COMMAND, spirc.run(command)).await.map_err(|_| "Spotify antwortet nicht.".to_string())?;
            ran.map_err(|err| {
                self.view.report("command failed", json!({ "kind": format!("{:?}", err.kind) }));
                in_words(&err)
            })
        })
    }

    fn set_volume(&self, volume: u16) {
        let told = lock(&self.spirc).as_ref().is_some_and(|spirc| spirc.set_volume(volume).is_ok());
        if !told {
            self.mixer.set_volume(volume);
            if let Some(cache) = &self.cache {
                cache.save_volume(volume);
            }
            self.view.volume_here(volume);
        }
    }

    fn quiet(&self) {
        self.with_player(Player::pause);
        self.view.paused_here();
    }

    fn nudge(&self) {
        self.nudge.notify_waiters();
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::{
        playback::{
            output::tests::Tape,
            state::tests::{cluster, entry},
            view::tests::{view, Ear},
        },
        web::testing::FakeWeb,
    };

    struct Scene {
        connection: Arc<Connection>,
        ear: Arc<Ear>,
        dir: PathBuf,
    }

    impl Drop for Scene {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.dir).ok();
        }
    }

    pub fn empty_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rustify-test-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A connection that cannot reach anything: its proxy is a port nobody listens on.
    fn offline(stored: bool) -> Scene {
        let dir = empty_dir();
        if stored {
            fs::write(dir.join(CREDENTIALS), r#"{"username":"somebody","auth_type":1,"auth_data":"c2VjcmV0"}"#).unwrap();
        }
        let (view, ear) = view();
        let connection = Connection::start(Setup {
            view,
            web: Arc::default(),
            catalog: Arc::new(Catalog::new(FakeWeb::new(), Arc::new(|_, _| ()))),
            session: SessionConfig { device_id: "me".into(), proxy: Some("http://127.0.0.1:9".parse().unwrap()), ..Default::default() },
            name: "Rustify".into(),
            silent: false,
            dir: dir.clone(),
            audio: dir.join("audio"),
            speakers: Arc::new(|| Tape::default().opener()),
        });
        Scene { connection: connection.unwrap(), ear, dir }
    }

    #[tokio::test]
    async fn without_a_login_it_says_so_at_once() {
        let scene = offline(false);
        let status = scene.ear.last_status();
        assert_eq!((status.logged_in, status.ready, status.problem), (Some(false), false, None));
        let (done, ended) = oneshot::channel();
        scene.connection.order(Order::Shutdown(done));
        ended.await.unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn without_a_network_it_keeps_the_login_says_so_and_tries_again_slowly() {
        let scene = offline(true);
        assert_eq!(scene.ear.last_status().logged_in, None);
        sleep(Duration::from_millis(2500)).await;
        let status = scene.ear.last_status();
        assert_eq!((status.logged_in, status.ready, status.problem.as_deref()), (Some(true), false, Some(NO_CONNECTION)));
        assert!(scene.dir.join(CREDENTIALS).exists());
        // At the start, after one second, after two more.
        let tries = scene.ear.log.lock().unwrap().iter().filter(|line| line.starts_with("no connection")).count();
        assert!((1..=2).contains(&tries), "{tries} tries");

        let (done, ended) = oneshot::channel();
        scene.connection.order(Order::Logout(done));
        ended.await.unwrap();
        assert_eq!((scene.ear.last_status().logged_in, scene.ear.last_status().problem), (Some(false), None));
        assert!(!scene.dir.join(CREDENTIALS).exists());
    }

    #[tokio::test]
    async fn a_refused_login_is_forgotten_and_not_tried_again() {
        for (failure, words) in [(Failure::Rejected, REJECTED), (Failure::NoPremium, PREMIUM)] {
            let scene = offline(true);
            let mut course = Course { credentials: Some(Credentials::with_access_token("x")), ..Default::default() };
            let (_keep, mut orders) = mpsc::unbounded_channel();
            assert!(scene.connection.failed(failure, &mut course, &mut orders).await.is_none());
            assert!(course.credentials.is_none() && !scene.dir.join(CREDENTIALS).exists());
            let status = scene.ear.last_status();
            assert_eq!((status.logged_in, status.problem.as_deref()), (Some(false), Some(words)));
        }
    }

    #[test]
    fn tells_a_refused_login_from_trouble_on_the_way() {
        let refused = |code| failure(&AuthenticationError::LoginFailed(code).into());
        assert_eq!(refused(ErrorCode::BadCredentials), Failure::Rejected);
        assert_eq!(refused(ErrorCode::PremiumAccountRequired), Failure::NoPremium);
        assert!(matches!(refused(ErrorCode::TryAnotherAP), Failure::Trouble(_)));
        assert!(matches!(failure(&Error::unavailable("away")), Failure::Trouble(_)));
    }

    #[test]
    fn waits_longer_after_every_failure_but_not_for_ever() {
        let waits: Vec<u64> = (1..8).map(|failures| pause_after(failures).as_secs()).collect();
        assert_eq!(waits, [1, 2, 4, 8, 16, 30, 30]);
    }

    /// The very thing that used to end the whole app, in librespot-core.
    #[tokio::test]
    async fn an_account_without_premium_ends_the_session_and_nothing_else() {
        let session = Session::new(SessionConfig::default(), None);
        session.set_user_attribute("type", "premium");
        assert!(!session.lacks_premium() && !session.is_invalid());
        session.set_user_attribute("type", "free");
        assert!(session.lacks_premium() && session.is_invalid());
    }

    #[test]
    fn goes_on_where_the_sound_is_after_being_cut_off() {
        let state = || cluster().player_state.unwrap();
        let sound = |position_ms, playing, ended| Sound { uri: "spotify:track:1".into(), position_ms, playing, ended };
        let short = Duration::from_secs(20);
        let (same, position, paused) = taken_up(state(), &sound(51_000, true, false), short).unwrap();
        assert_eq!((same.track.uri.as_str(), position, paused), ("spotify:track:1", 51_000, false));
        // Paused meanwhile, or gone for so long that nobody expects music any more.
        assert!(taken_up(state(), &sound(51_000, false, false), short).unwrap().2);
        assert!(taken_up(state(), &sound(51_000, true, false), STILL_LISTENING * 2).unwrap().2);
        // The track ended, so the next one is due.
        let (next, position, paused) = taken_up(state(), &sound(0, true, true), short).unwrap();
        assert_eq!((next.track.uri.as_str(), position, paused), ("spotify:track:2", 0, false));
        assert_eq!(next.next_tracks.last(), Some(&entry("3")));
        assert_eq!(next.prev_tracks, [entry("1")]);
        let mut last = state();
        last.next_tracks.clear();
        assert!(taken_up(last, &sound(0, true, true), short).is_none());
        // Still loading when it happened: what was wanted counts.
        let other = Sound { uri: "spotify:track:0".into(), ended: true, ..Default::default() };
        assert_eq!(taken_up(state(), &other, short).unwrap().1, 30_000);
    }
}
