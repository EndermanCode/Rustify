//! Carries out what the user asks for: here, or on whichever of their devices is playing.

use super::{
    command::{self, Begin, Options},
    pace::Pace,
    queue::{is_at, is_entry, rearranged, Place, QUEUED},
    state::{has_live_device, intends_to_play, LOUDEST},
    view::View,
};
use crate::{
    catalog::ids,
    protocol::{EntityKind, PlayRequest, QueueEntry, RepeatMode, LIKED_URI},
    web::{Ask, Target, Web},
};
use futures_util::future::BoxFuture;
use http::Method;
use librespot_core::dealer::protocol::Command;
use librespot_protocol::{connect::Cluster, player::PlayerState as Shared};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

type Result<T> = std::result::Result<T, String>;

/// How long a call waits for the connection. The shell gives up on it a little later.
const PATIENCE: Duration = Duration::from_secs(18);
/// How long Spotify gets to show what a jump or a new order of the queue was to bring about.
const EFFECT: Duration = Duration::from_secs(5);

/// This app's own player.
pub trait Here: Send + Sync + 'static {
    fn run(&self, command: Command) -> BoxFuture<'_, Result<()>>;
    fn set_volume(&self, volume: u16);
    /// Stops the sound right away, connected or not.
    fn quiet(&self);
    /// Somebody is waiting for the connection.
    fn nudge(&self) {}
}

pub struct Desk {
    view: Arc<View>,
    web: Arc<dyn Web>,
    here: Arc<dyn Here>,
    pace: Pace,
}

/// The device a command goes to.
#[derive(Debug, PartialEq)]
enum To {
    Here,
    Device(String),
    /// None is playing, and the state names none that is there.
    Nobody,
}

/// Takes up here what `player` describes, where it was left. Also brings back the order of the queue.
pub async fn go_on(here: &dyn Here, player: &Shared, position_ms: u64, paused: bool) -> Result<()> {
    let track = &player.track;
    if track.uri.is_empty() {
        return Err("Es gibt gerade nichts, was weiterlaufen könnte.".into());
    }
    let in_list = track.provider != QUEUED && track.provider != "autoplay";
    let begin = Begin {
        track_uri: Some(track.uri.clone()),
        track_uid: in_list.then(|| track.uid.clone()),
        index: player.index.as_ref().filter(|_| in_list).map(|index| index.track),
        position_ms,
        paused,
    };
    let options = Options::of(player);
    let list = Some(player.context_uri.as_str()).filter(|uri| !uri.is_empty());
    let started = match list {
        Some(list) => here.run(command::for_here(command::play(list, &begin, options))?).await,
        None => Err(String::new()),
    };
    if started.is_err() {
        // Some lists exist only on the device that played them; the track itself is there in any case.
        let alone = Begin { track_uid: None, index: None, ..begin };
        here.run(command::for_here(command::play(&track.uri, &alone, options))?).await?;
    }
    if !player.next_tracks.is_empty() {
        // Without it the list simply plays on in its own order.
        here.run(command::for_here(command::set_queue(&player.next_tracks, &player.prev_tracks, &player.queue_revision)?)?).await.ok();
    }
    Ok(())
}

impl Desk {
    pub fn new(view: Arc<View>, web: Arc<dyn Web>, here: Arc<dyn Here>) -> Self {
        Self { view, web, here, pace: Pace::default() }
    }

    /// Waits for the connection: a command given while the app is still starting is carried out as soon
    /// as it can be. What is playing has to be known by then, what "play" has to do depends on it.
    async fn ready(&self) -> Result<Cluster> {
        if !self.view.is_connected() {
            self.here.nudge();
        }
        let found = self.view.until(PATIENCE, |view| match view.is_logged_in() {
            Some(false) => Some(Err("Du bist nicht bei Spotify angemeldet.".to_string())),
            _ => view.is_connected().then(|| view.now()).flatten().map(Ok),
        });
        found.await.unwrap_or_else(|| Err("Keine Verbindung zu Spotify. Bitte versuch es gleich noch einmal.".into()))
    }

    fn player(&self) -> Shared {
        self.view.now().and_then(|cluster| cluster.player_state.into_option()).unwrap_or_default()
    }

    fn to(&self, cluster: &Cluster) -> To {
        let own = &self.view.device_id;
        match has_live_device(cluster, own) {
            false => To::Nobody,
            true if cluster.active_device_id == *own => To::Here,
            true => To::Device(cluster.active_device_id.clone()),
        }
    }

    /// Has Spotify pass something on to a device. Always sent as coming from this one.
    async fn connect(&self, method: Method, path: &str, device: &str, body: Value) -> Result<()> {
        let path = format!("/connect-state/v1/{path}/from/{}/to/{device}", self.view.device_id);
        let answer = self.web.ask(Ask::json(method, Target::Spclient(path), &body)).await?;
        if answer.ok() {
            return Ok(());
        }
        Err(format!("Spotify hat den Befehl abgelehnt ({})", answer.status))
    }

    async fn here(&self, command: Value) -> Result<()> {
        self.here.run(command::for_here(command)?).await
    }

    /// Sends a command to the device that is playing. If none is, this one takes up what was last
    /// playing, without a sound, so that there is something for the command to act on.
    async fn send(&self, command: Value) -> Result<()> {
        let cluster = self.ready().await?;
        match self.to(&cluster) {
            To::Device(device) => self.connect(Method::POST, "player/command", &device, json!({ "command": command })).await,
            To::Here => self.here(command).await,
            To::Nobody => {
                self.go_on(&cluster, true).await?;
                self.here(command).await
            }
        }
    }

    async fn go_on(&self, cluster: &Cluster, paused: bool) -> Result<()> {
        let player: &Shared = &cluster.player_state;
        go_on(&*self.here, player, player.position_as_of_timestamp.max(0) as u64, paused).await
    }

    /// Starting something always happens in this app, even if another device was playing.
    pub async fn play(&self, request: PlayRequest) -> Result<()> {
        let cluster = self.ready().await?;
        let list = match request.context_uri.as_str() {
            LIKED_URI => {
                let user = self.web.username().ok_or("Spotify hat das Konto noch nicht genannt.")?;
                format!("spotify:user:{}:collection", ids::encode(&user))
            }
            uri => uri.to_string(),
        };
        if EntityKind::of(&list).is_none() {
            return Err("Das lässt sich nicht abspielen.".into());
        }
        let key = format!("{request:?}");
        let begin = Begin { track_uri: request.track_uri, track_uid: request.track_uid, index: request.index, ..Default::default() };
        let command = command::play(&list, &begin, Options::of(&cluster.player_state));
        self.pace.start(key, self.here(command)).await
    }

    pub async fn queue_add(&self, track_uri: &str) -> Result<()> {
        self.send(command::queue_add(track_uri)).await
    }

    /// Moves an entry of the queue, the way Spotify's own apps do when an entry is dragged: the whole
    /// list of what comes next is sent back in its new order, together with the revision of the queue it
    /// was made from. Spotify refuses it if the queue has changed in the meantime.
    pub async fn queue_move(&self, entry: QueueEntry, place: Place) -> Result<()> {
        self.ready().await?;
        let player = self.player();
        if player.next_tracks.is_empty() {
            return Err("Die Warteschlange ist noch nicht da.".into());
        }
        if is_at(&player.next_tracks, &entry, &place) {
            return Ok(());
        }
        let wanted = rearranged(&player.next_tracks, &entry, &place).ok_or("Dieser Titel ist nicht mehr in der Warteschlange.")?;
        self.send(command::set_queue(&wanted, &player.prev_tracks, &player.queue_revision)?).await?;
        // Done once it is there, or once it is no longer to come at all because it is playing by now.
        let arranged = |_: &View| {
            let next = self.player().next_tracks;
            (is_at(&next, &entry, &place) || !next.iter().any(|raw| is_entry(raw, &entry))).then_some(())
        };
        self.view.until(EFFECT, arranged).await.ok_or_else(|| "Spotify hat die Warteschlange nicht umgestellt.".into())
    }

    /// Puts a track into the queue at `place`. Spotify only adds to the end of what the user queued, so
    /// the new entry is moved to its place once it shows up in the queue.
    pub async fn queue_insert(&self, track_uri: &str, place: Option<Place>) -> Result<()> {
        self.ready().await?;
        let there: Vec<String> = self.player().next_tracks.into_iter().filter(|raw| raw.uri == track_uri).map(|raw| raw.uid).collect();
        self.queue_add(track_uri).await?;
        let Some(place) = place else { return Ok(()) };
        let added = |_: &View| self.player().next_tracks.into_iter().find(|raw| raw.uri == track_uri && raw.provider == QUEUED && !there.contains(&raw.uid));
        match self.view.until(EFFECT, added).await {
            Some(raw) => self.queue_move(QueueEntry { uri: raw.uri, uid: Some(raw.uid), provider: Some(raw.provider) }, place).await,
            // Spotify took it in without showing where: it stays where adding put it.
            None => Ok(()),
        }
    }

    /// Jumps ahead to an entry of the queue. That is not taken on trust: what counts is that the track
    /// is playing afterwards.
    pub async fn skip_to(&self, entry: QueueEntry) -> Result<()> {
        self.ready().await?;
        let (uri, uid) = (entry.uri.as_str(), entry.uid.as_deref());
        self.pace.may_skip();
        let command = command::jump(uri, uid, entry.provider.as_deref());
        self.pace.start(format!("jump:{}:{uri}", uid.unwrap_or_default()), self.send(command)).await?;
        let there = |_: &View| (self.player().track.uri == uri).then_some(());
        self.view.until(EFFECT, there).await.ok_or_else(|| "Spotify ist nicht zu diesem Titel gesprungen.".into())
    }

    async fn skip(&self, command: Value) -> Result<()> {
        match self.pace.may_skip() {
            true => self.send(command).await,
            false => Ok(()),
        }
    }

    pub async fn next(&self) -> Result<()> {
        self.skip(command::next()).await
    }

    pub async fn previous(&self) -> Result<()> {
        self.skip(command::previous()).await
    }

    fn is_playing(&self, cluster: &Cluster) -> bool {
        self.to(cluster) != To::Nobody && intends_to_play(&cluster.player_state)
    }

    pub async fn toggle(&self) -> Result<()> {
        let cluster = self.ready().await?;
        if self.is_playing(&cluster) {
            return self.send(command::pause()).await;
        }
        self.resume().await
    }

    pub async fn pause(&self) -> Result<()> {
        // The sound goes on for a while without a connection, and must be possible to stop then.
        if !self.view.is_connected() {
            self.here.quiet();
            return Ok(());
        }
        let cluster = self.ready().await?;
        match self.is_playing(&cluster) {
            true => self.send(command::pause()).await,
            false => Ok(()),
        }
    }

    pub async fn resume(&self) -> Result<()> {
        let cluster = self.ready().await?;
        match self.to(&cluster) {
            // Left over from a device that is gone, or from the last time the app ran.
            To::Nobody => self.go_on(&cluster, false).await,
            _ if self.is_playing(&cluster) => Ok(()),
            _ => self.send(command::resume()).await,
        }
    }

    pub async fn seek(&self, ms: u64) -> Result<()> {
        self.send(command::seek(ms)).await
    }

    pub async fn set_shuffle(&self, on: bool) -> Result<()> {
        let cluster = self.ready().await?;
        if self.to(&cluster) == To::Nobody {
            self.view.choose(|options| options.shuffle = on);
            return Ok(());
        }
        self.send(command::shuffle(on)).await
    }

    pub async fn set_repeat(&self, mode: RepeatMode) -> Result<()> {
        let cluster = self.ready().await?;
        if self.to(&cluster) == To::Nobody {
            self.view.choose(|options| options.repeat = mode);
            return Ok(());
        }
        self.send(command::repeat(mode)).await
    }

    /// Sets the volume of the device that is playing, or of this one if `here`.
    pub async fn set_volume(&self, volume: f64, here: bool) -> Result<()> {
        let volume = (volume.clamp(0.0, 1.0) * LOUDEST).round() as u16;
        if let (false, true, Some(cluster)) = (here, self.view.is_connected(), self.view.now()) {
            if let To::Device(device) = self.to(&cluster) {
                return self.connect(Method::PUT, "connect/volume", &device, json!({ "volume": volume })).await;
            }
        }
        self.here.set_volume(volume);
        Ok(())
    }

    /// Goes on here with what another device is playing.
    pub async fn take_over(&self) -> Result<()> {
        let cluster = self.ready().await?;
        match self.to(&cluster) {
            To::Here => Ok(()),
            To::Nobody => self.go_on(&cluster, !intends_to_play(&cluster.player_state)).await,
            To::Device(_) => self.transfer(&self.view.device_id).await,
        }
    }

    pub async fn transfer_to(&self, device: &str) -> Result<()> {
        if device == self.view.device_id {
            return self.take_over().await;
        }
        self.ready().await?;
        self.transfer(device).await
    }

    async fn transfer(&self, device: &str) -> Result<()> {
        self.connect(Method::POST, "connect/transfer", device, json!({ "transfer_options": { "restore_paused": "restore" } })).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        playback::{
            state::tests::{cluster, entry},
            view::tests::{own, view, Ear},
        },
        web::testing::{answer, url, FakeWeb},
    };
    use librespot_protocol::player::ProvidedTrack;
    use std::sync::Mutex;

    /// Keeps the commands given to it, and can refuse some.
    #[derive(Default)]
    struct Player {
        ran: Mutex<Vec<Command>>,
        volume: Mutex<Option<u16>>,
        quiet: Mutex<bool>,
        refuses: Option<&'static str>,
    }

    impl Here for Player {
        fn run(&self, command: Command) -> BoxFuture<'_, Result<()>> {
            let refused = matches!((&command, self.refuses), (Command::Play(play), Some(uri)) if play.context.uri.as_deref() == Some(uri));
            self.ran.lock().unwrap().push(command);
            Box::pin(async move { if refused { Err("nein".into()) } else { Ok(()) } })
        }
        fn set_volume(&self, volume: u16) {
            *self.volume.lock().unwrap() = Some(volume);
        }
        fn quiet(&self) {
            *self.quiet.lock().unwrap() = true;
        }
    }

    impl Player {
        fn ran(&self) -> Vec<String> {
            self.ran.lock().unwrap().iter().map(|command| command.to_string().replace("endpoint: ", "")).collect()
        }
    }

    struct Scene {
        desk: Desk,
        view: Arc<View>,
        web: Arc<FakeWeb>,
        player: Arc<Player>,
        ear: Arc<Ear>,
    }

    /// Connected, with this device (`me`), the phone (`other`) or none (``) playing.
    fn scene(active: &str) -> Scene {
        scene_with(active, Player::default())
    }

    fn scene_with(active: &str, player: Player) -> Scene {
        let (view, ear) = view();
        let (web, player) = (FakeWeb::new(), Arc::new(player));
        web.on(|ask| url(ask).starts_with("/connect-state/v1/").then(|| answer(200, "")));
        view.set_connected(true);
        view.heard_cluster(Cluster { active_device_id: active.into(), ..cluster() });
        view.heard_own(own(active == "me"), 0);
        Scene { desk: Desk::new(view.clone(), web.clone(), player.clone()), view, web, player, ear }
    }

    impl Scene {
        fn asked(&self) -> Vec<(String, Value)> {
            self.web.asked.lock().unwrap().iter().map(|ask| (format!("{} {}", ask.method, url(ask)), serde_json::from_slice(&ask.body).unwrap())).collect()
        }

        fn played(&self) -> Box<librespot_core::dealer::protocol::PlayCommand> {
            let ran = self.player.ran.lock().unwrap();
            ran.iter().find_map(|command| if let Command::Play(play) = command { Some(play.clone()) } else { None }).unwrap()
        }
    }

    #[tokio::test]
    async fn controls_the_device_that_is_playing() {
        let scene = scene("other");
        scene.desk.toggle().await.unwrap();
        scene.desk.seek(1234).await.unwrap();
        let asked = scene.asked();
        assert_eq!(asked[0].0, "POST /connect-state/v1/player/command/from/me/to/other");
        assert_eq!(asked[0].1["command"]["endpoint"], "pause");
        assert_eq!((&asked[1].1["command"]["endpoint"], &asked[1].1["command"]["value"]), (&json!("seek_to"), &json!(1234)));
        assert!(scene.player.ran().is_empty());
    }

    #[tokio::test]
    async fn controls_itself_without_asking_spotify() {
        let scene = scene("me");
        scene.desk.pause().await.unwrap();
        scene.desk.resume().await.unwrap(); // the state still says that it plays
        scene.desk.next().await.unwrap();
        scene.desk.previous().await.unwrap(); // too soon after the other
        scene.desk.set_shuffle(false).await.unwrap();
        scene.desk.set_repeat(RepeatMode::Track).await.unwrap();
        assert_eq!(scene.player.ran(), ["pause", "skip_next", "set_shuffling_context", "set_options"]);
        assert!(scene.asked().is_empty());
    }

    #[tokio::test]
    async fn starts_here_and_keeps_shuffle_and_repeat() {
        let scene = scene("other");
        scene.desk.play(PlayRequest { context_uri: LIKED_URI.into(), track_uri: Some("spotify:track:9".into()), ..Default::default() }).await.unwrap();
        let play = scene.played();
        assert_eq!(play.context.uri.as_deref(), Some("spotify:user:tester:collection"));
        let options = play.options.player_options_override.unwrap();
        assert_eq!((options.shuffling_context, options.repeating_context, options.repeating_track), (Some(true), Some(true), Some(false)));
        assert!(scene.desk.play(PlayRequest { context_uri: "nonsense".into(), ..Default::default() }).await.is_err());
    }

    #[tokio::test]
    async fn takes_up_what_was_playing_when_no_device_is_left() {
        let scene = scene("");
        scene.desk.toggle().await.unwrap();
        assert_eq!(scene.player.ran(), ["play", "set_queue"]);
        let play = scene.played();
        assert_eq!((play.context.uri.as_deref(), play.options.seek_to, play.options.initially_paused), (Some("spotify:album:b"), Some(30_000), None));
        assert_eq!(play.options.skip_to.unwrap().track_uid.as_deref(), Some("u1"));
    }

    #[tokio::test]
    async fn takes_up_the_track_alone_when_its_list_is_not_to_be_had() {
        let scene = scene_with("", Player { refuses: Some("spotify:album:b"), ..Default::default() });
        scene.desk.next().await.unwrap();
        assert_eq!(scene.player.ran(), ["play", "play", "set_queue", "skip_next"]);
        let Command::Play(alone) = scene.player.ran.lock().unwrap()[1].clone() else { panic!() };
        assert_eq!((alone.context.uri.as_deref(), alone.options.initially_paused), (Some("spotify:track:1"), Some(true)));
    }

    #[tokio::test]
    async fn remembers_options_for_later_when_nothing_plays() {
        let scene = scene("");
        scene.desk.set_shuffle(false).await.unwrap();
        scene.desk.set_repeat(RepeatMode::Off).await.unwrap();
        assert!(scene.player.ran().is_empty() && !scene.ear.last_state().shuffle);
        scene.desk.play(PlayRequest { context_uri: "spotify:album:x".into(), ..Default::default() }).await.unwrap();
        let options = scene.played().options.player_options_override.unwrap();
        assert_eq!((options.shuffling_context, options.repeating_context), (Some(false), Some(false)));
    }

    #[tokio::test]
    async fn sets_the_volume_where_it_is_heard() {
        let scene = scene("other");
        scene.desk.set_volume(0.5, false).await.unwrap();
        assert_eq!(scene.asked(), [("PUT /connect-state/v1/connect/volume/from/me/to/other".to_string(), json!({ "volume": 32768 }))]);
        scene.desk.set_volume(7.0, true).await.unwrap();
        assert_eq!(*scene.player.volume.lock().unwrap(), Some(65535));
    }

    #[tokio::test]
    async fn moves_the_playback_between_devices() {
        let scene = scene("other");
        scene.desk.take_over().await.unwrap();
        scene.desk.transfer_to("tv").await.unwrap();
        let to: Vec<String> = scene.asked().into_iter().map(|(to, _)| to).collect();
        assert_eq!(to, ["POST /connect-state/v1/connect/transfer/from/me/to/me", "POST /connect-state/v1/connect/transfer/from/me/to/tv"]);
    }

    #[tokio::test(start_paused = true)]
    async fn jumps_and_checks_that_it_got_there() {
        let scene = scene("me");
        let entry3 = || QueueEntry { uri: "spotify:track:3".into(), uid: Some("u3".into()), provider: Some("context".into()) };
        assert_eq!(scene.desk.skip_to(entry3()).await, Err("Spotify ist nicht zu diesem Titel gesprungen.".into()));
        let arrive = async {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let mut there = own(true);
            there.player.track = protobuf::MessageField::some(entry("3"));
            scene.view.heard_own(there, 0);
        };
        assert_eq!(tokio::join!(scene.desk.skip_to(entry3()), arrive).0, Ok(()));
        assert_eq!(scene.player.ran(), ["skip_next", "skip_next"]);
    }

    #[tokio::test]
    async fn rearranges_the_queue_and_inserts_into_it() {
        let scene = scene("me");
        let at = |id: &str| QueueEntry { uri: format!("spotify:track:{id}"), uid: Some(format!("u{id}")), provider: None };
        let shown = |next: Vec<ProvidedTrack>| {
            let mut now = own(true);
            now.player.next_tracks = next;
            scene.view.heard_own(now, 0);
        };
        let queued = || ProvidedTrack { provider: "queue".into(), uid: "q1".into(), ..entry("7") };
        let arrive = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            shown(vec![entry("2"), entry("3"), queued()]);
            tokio::time::sleep(Duration::from_millis(50)).await;
            shown(vec![entry("2"), queued(), entry("3")]);
        };
        assert_eq!(tokio::join!(scene.desk.queue_insert("spotify:track:7", Some(Place::Before(at("3")))), arrive).0, Ok(()));
        assert_eq!(scene.player.ran(), ["add_to_queue", "set_queue"]);
        // Already there, or gone by now.
        assert_eq!(scene.desk.queue_move(at("2"), Place::Before(QueueEntry { uid: Some("q1".into()), ..at("7") })).await, Ok(()));
        assert!(scene.desk.queue_move(at("8"), Place::Before(at("2"))).await.is_err());
        assert_eq!(scene.player.ran().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn waits_for_the_connection_but_not_for_ever() {
        let (view, _ear) = view();
        let player = Arc::new(Player::default());
        let desk = Desk::new(view.clone(), FakeWeb::new(), player.clone());
        assert!(desk.toggle().await.unwrap_err().starts_with("Keine Verbindung"));
        // What is playing can be stopped all the same.
        desk.pause().await.unwrap();
        assert!(*player.quiet.lock().unwrap());
        let connect = async {
            tokio::time::sleep(Duration::from_secs(3)).await;
            view.set_connected(true);
            view.heard_cluster(cluster());
            view.heard_own(own(true), 0);
        };
        assert_eq!(tokio::join!(desk.toggle(), connect).0, Ok(()));
        view.logged_out();
        assert_eq!(desk.toggle().await, Err("Du bist nicht bei Spotify angemeldet.".into()));
    }
}
