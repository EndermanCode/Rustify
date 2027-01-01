//! Login, connection, sound and everything that changes what is playing, here or on another device.
//!
//! - `login` gets a token through the user's browser.
//! - `connection` keeps the connection to Spotify and owns the player; `output` is its loudspeaker.
//! - `view` holds what is known about the playback and tells the UI; `state`, `news` and `names` help it.
//! - `desk` carries out what the user asks for; `command`, `queue` and `pace` help it.

mod command;
mod connection;
mod desk;
mod login;
mod names;
mod news;
mod output;
mod pace;
mod queue;
mod state;
mod view;

use crate::{
    catalog::{Catalog, Report},
    protocol::*,
    web::SpotifyWeb,
    Config, Listener,
};
use connection::{Connection, Order, Setup};
use desk::Desk;
use http_body_util::BodyExt;
use librespot_core::{authentication::Credentials, Session, SessionConfig};
use login::{Exchange, Login};
use std::{fs, future::Future, io, path::Path, sync::Arc, time::Duration};
use tokio::{
    sync::oneshot,
    time::{interval, sleep, timeout},
};
use view::View;

type Result<T> = std::result::Result<T, String>;

/// Where a track goes in the queue: see `QueuePlace` in `src/core/queue.ts`.
pub type QueuePlace = serde_json::Value;

/// After a command the state is told once more, this much later, when it should show the effect.
const EFFECT: Duration = Duration::from_millis(150);
/// Quitting does not wait for Spotify any longer than this.
const GOODBYE: Duration = Duration::from_millis(1800);

pub struct Playback {
    view: Arc<View>,
    connection: Arc<Connection>,
    desk: Desk,
    login: Login,
}

impl Playback {
    /// Starts connecting in the background. `web` is given the session as soon as there is one; `catalog`
    /// knows the names of tracks Spotify only mentions by uri.
    pub fn start(config: Config, listener: Arc<dyn Listener>, web: Arc<SpotifyWeb>, catalog: Arc<Catalog>, report: Report) -> Arc<Self> {
        let dir = config.data_dir.join("spotify");
        fs::create_dir_all(&dir).ok();
        connection::private(&dir);
        let session = SessionConfig { device_id: device_id(&dir), ..Default::default() };
        let browser = Arc::new(|page: &str| open::that_detached(page).map_err(|err| err.kind().to_string()));
        let login = Login::new(session.client_id.clone(), login::PORT, browser, exchange());
        let view = View::new(session.device_id.clone(), listener, catalog.clone(), report);
        let connection = Connection::start(Setup {
            view: view.clone(),
            web: web.clone(),
            catalog,
            session,
            name: config.device_name,
            silent: config.silent,
            dir,
            audio: config.cache_dir.join("audio"),
            speakers: Arc::new(|| Box::new(output::open_default)),
        })
        .expect("nothing in the software mixer can fail");
        let desk = Desk::new(view.clone(), web, connection.clone());

        // While a track plays nothing else may happen; this notices when the UI's idea of it is off.
        let watched = Arc::downgrade(&view);
        tokio::spawn(async move {
            let mut second = interval(Duration::from_secs(1));
            loop {
                second.tick().await;
                let Some(view) = watched.upgrade() else { return };
                view.announce(false);
            }
        });
        Arc::new(Self { view, connection, desk, login })
    }

    /// Carries out a command and shows its effect without waiting for the next news. Said even if nothing
    /// changed: the UI shows play and pause before Spotify confirms, and has to hear when it was wrong.
    async fn act(&self, command: impl Future<Output = Result<()>>) -> Result<()> {
        let outcome = command.await;
        let view = self.view.clone();
        tokio::spawn(async move {
            sleep(EFFECT).await;
            view.announce(true);
        });
        outcome
    }

    /// Has the user log in, in their browser. Returns once the browser is asked to open.
    pub async fn login(&self) -> Result<()> {
        self.view.set_problem(|problems| problems.login = None);
        let (view, connection) = (self.view.clone(), self.connection.clone());
        let begun = self.login.begin(move |result| match result {
            Ok(token) => connection.order(Order::Login(Credentials::with_access_token(token))),
            Err(problem) => view.set_problem(|problems| problems.login = Some(problem)),
        });
        let begun = begun.await;
        if let Err(problem) = &begun {
            self.view.set_problem(|problems| problems.login = Some(problem.clone()));
        }
        begun
    }

    /// Ends the session and forgets the login.
    pub async fn logout(&self) -> Result<()> {
        self.login.stop().await;
        let (done, ended) = oneshot::channel();
        self.connection.order(Order::Logout(done));
        ended.await.map_err(|_| "Das Abmelden hat nicht geklappt.".to_string())
    }

    pub async fn play(&self, request: PlayRequest) -> Result<()> {
        self.act(self.desk.play(request)).await
    }
    pub async fn queue_add(&self, track_uri: &str) -> Result<()> {
        self.act(self.desk.queue_add(track_uri)).await
    }
    pub async fn queue_move(&self, entry: QueueEntry, place: QueuePlace) -> Result<()> {
        self.act(self.desk.queue_move(entry, read(place)?)).await
    }
    pub async fn queue_insert(&self, track_uri: &str, place: Option<QueuePlace>) -> Result<()> {
        self.act(self.desk.queue_insert(track_uri, place.map(read).transpose()?)).await
    }
    pub async fn skip_to(&self, entry: QueueEntry) -> Result<()> {
        self.act(self.desk.skip_to(entry)).await
    }
    pub async fn toggle(&self) -> Result<()> {
        self.act(self.desk.toggle()).await
    }
    pub async fn pause(&self) -> Result<()> {
        self.act(self.desk.pause()).await
    }
    pub async fn resume(&self) -> Result<()> {
        self.act(self.desk.resume()).await
    }
    pub async fn next(&self) -> Result<()> {
        self.act(self.desk.next()).await
    }
    pub async fn previous(&self) -> Result<()> {
        self.act(self.desk.previous()).await
    }
    pub async fn seek(&self, ms: u64) -> Result<()> {
        self.act(self.desk.seek(ms)).await
    }
    pub async fn set_shuffle(&self, on: bool) -> Result<()> {
        self.act(self.desk.set_shuffle(on)).await
    }
    pub async fn set_repeat(&self, mode: RepeatMode) -> Result<()> {
        self.act(self.desk.set_repeat(mode)).await
    }
    pub async fn set_volume(&self, volume: f64, here: bool) -> Result<()> {
        self.act(self.desk.set_volume(volume, here)).await
    }
    pub async fn take_over(&self) -> Result<()> {
        self.act(self.desk.take_over()).await
    }
    pub async fn transfer_to(&self, device_id: &str) -> Result<()> {
        self.act(self.desk.transfer_to(device_id)).await
    }

    pub fn silence(&self) {
        self.connection.silence();
    }

    /// Stops the sound and says goodbye to Spotify; called when the app quits.
    pub async fn shutdown(&self) {
        let (done, ended) = oneshot::channel();
        self.connection.order(Order::Shutdown(done));
        timeout(GOODBYE, async { tokio::join!(self.login.stop(), ended) }).await.ok();
    }
}

fn read(place: QueuePlace) -> Result<queue::Place> {
    serde_json::from_value(place).map_err(|err| format!("Ungültiger Aufruf: {err}"))
}

/// What Spotify knows this installation by. It stays the same, so that Spotify does not list the app as
/// another device after every start.
fn device_id(dir: &Path) -> String {
    let path = dir.join("device_id");
    let known = fs::read_to_string(&path).unwrap_or_default();
    if known.len() == 40 && known.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return known;
    }
    let random = || uuid::Uuid::new_v4().simple().to_string();
    let id = (random() + &random())[..40].to_string();
    fs::write(&path, &id).ok();
    id
}

/// Hands the code from the browser to Spotify, the way librespot sends its own requests.
fn exchange() -> Exchange {
    Arc::new(|request| {
        Box::pin(async move {
            let session = Session::new(SessionConfig::default(), None);
            // The words of an error could repeat what was sent.
            let wrong = |what: &str| io::Error::other(what.to_string());
            let answer = session.http_client().request(request.map(Into::into)).await.map_err(|_| wrong("request"))?;
            let (head, body) = answer.into_parts();
            let body = body.collect().await.map_err(|_| wrong("answer"))?.to_bytes();
            Ok(http::Response::from_parts(head, body.to_vec()))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Engine;
    use serde_json::json;
    use view::tests::Ear;

    #[tokio::test(flavor = "multi_thread")]
    async fn the_engine_starts_without_a_login_and_ends_quickly() {
        let dir = connection::tests::empty_dir();
        let ear = Arc::new(Ear::default());
        let config = || Config { data_dir: dir.join("data"), cache_dir: dir.join("cache"), device_name: "Rustify".into(), silent: false };
        let engine = Engine::start(config(), ear.clone());
        let status = ear.last_status();
        assert_eq!((status.logged_in, status.ready, status.native, status.boot.is_empty()), (Some(false), false, true, false));
        assert_eq!(engine.call("toggle", &json!([])).await, Err("Du bist nicht bei Spotify angemeldet.".into()));
        assert!(engine.call("queueMove", &json!([{ "uri": "x" }, { "beside": 1 }])).await.unwrap_err().starts_with("Ungültiger Aufruf"));
        timeout(Duration::from_secs(2), engine.shutdown()).await.unwrap();

        let id = fs::read_to_string(dir.join("data/spotify/device_id")).unwrap();
        let again = Arc::new(Ear::default());
        let _second = Engine::start(config(), again.clone());
        assert_ne!(again.last_status().boot, status.boot);
        assert_eq!(fs::read_to_string(dir.join("data/spotify/device_id")).unwrap(), id);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(dir.join("data/spotify")).unwrap().permissions().mode() & 0o777, 0o700);
        }
        fs::remove_dir_all(dir).ok();
    }
}
