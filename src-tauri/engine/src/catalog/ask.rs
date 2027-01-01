//! How Spotify is asked: with patience for failures that may pass, and in several ways where there are
//! several. Which way worked and which did not goes to the log, with status codes only.

use super::{lock, Report};
use crate::web::{Answer, Ask, Target, Web, NOT_READY};
use protobuf::Message;
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    fmt,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::{sleep, Instant};

/// A request that failed for a reason that may pass (network, too many requests, a server error) is
/// tried again after these pauses.
const PAUSES: [Duration; 2] = [Duration::from_millis(400), Duration::from_millis(1200)];
/// The longest Spotify may have us wait before trying again.
const LONGEST_PAUSE: Duration = Duration::from_secs(5);
/// No further attempt is begun after this long. The UI does not wait for ever, and there may be another way.
const PATIENCE: Duration = Duration::from_secs(8);
/// Right after the start of the app the connection takes a moment. A question asked before waits for it.
const CONNECTING: Duration = Duration::from_secs(10);

pub const NO_ANSWER: &str = "Spotify hat nicht geantwortet.";

/// Why one way of asking led nowhere. What it prints goes to the log, so it holds nothing personal.
#[derive(Clone, Debug, PartialEq)]
pub enum Fail {
    /// Nobody is logged in yet.
    NotReady,
    /// No answer at all. Whether Spotify did what it was asked to is not known.
    Lost,
    Status(u16),
    /// Spotify answered, but not with what was asked for.
    Unreadable(&'static str),
    /// Spotify said no, in a word of its own.
    Rejected(String),
    /// This way cannot be tried for this question.
    Impossible(&'static str),
}

impl Fail {
    /// Whether what was asked for may have been done all the same.
    pub fn uncertain(&self) -> bool {
        matches!(self, Self::Lost | Self::Status(502 | 504))
    }
}

impl fmt::Display for Fail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotReady => write!(f, "not ready"),
            Self::Lost => write!(f, "no answer"),
            Self::Status(status) => write!(f, "status {status}"),
            Self::Unreadable(what) => write!(f, "unreadable: {what}"),
            Self::Rejected(what) => write!(f, "rejected: {what}"),
            Self::Impossible(why) => write!(f, "{why}"),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Again {
    /// A question may be asked as often as one likes.
    Always,
    /// A change is only sent again if it was certainly not made.
    IfRefused,
}

pub struct Asker {
    web: Arc<dyn Web>,
    report: Report,
    /// What has been seen to work, so that the log says it once and not every time.
    worked: Mutex<HashSet<(&'static str, &'static str)>>,
}

impl Asker {
    pub fn new(web: Arc<dyn Web>, report: Report) -> Self {
        Self { web, report, worked: Mutex::default() }
    }

    pub fn web(&self) -> &dyn Web {
        &*self.web
    }

    pub fn report(&self, message: &str, data: Value) {
        (self.report)(message, data);
    }

    /// The account, as soon as there is one.
    pub async fn username(&self) -> Result<String, Fail> {
        let asked = Instant::now();
        loop {
            if let Some(name) = self.web.username() {
                return Ok(name);
            }
            if asked.elapsed() >= CONNECTING {
                return Err(Fail::NotReady);
            }
            sleep(Duration::from_millis(100)).await;
        }
    }

    /// Gives Spotify's answer, whatever its status; an error only if there was none.
    pub async fn send(&self, ask: Ask, again: Again) -> Result<Answer, Fail> {
        if !matches!(ask.target, Target::Public(_)) {
            self.username().await?;
        }
        let begun = Instant::now();
        let mut pauses = PAUSES.into_iter();
        loop {
            let result = self.web.ask(ask.clone()).await;
            let (may_pass, wanted) = match &result {
                Ok(answer) => (answer.status == 429 || (answer.status >= 500 && again == Again::Always), answer.retry_after),
                Err(err) => (again == Again::Always && err != NOT_READY, None),
            };
            match pauses.next().filter(|_| may_pass && begun.elapsed() < PATIENCE) {
                Some(pause) => sleep(wanted.filter(|wait| !wait.is_zero()).map_or(pause, |wait| wait.min(LONGEST_PAUSE))).await,
                None => return result.map_err(|err| if err == NOT_READY { Fail::NotReady } else { Fail::Lost }),
            }
        }
    }

    /// Like `send`, but only an answer that says "fine" will do.
    pub async fn get(&self, ask: Ask, again: Again) -> Result<Answer, Fail> {
        let answer = self.send(ask, again).await?;
        if answer.ok() {
            Ok(answer)
        } else {
            Err(Fail::Status(answer.status))
        }
    }

    pub async fn get_json(&self, path: String) -> Result<Value, Fail> {
        let answer = self.get(Ask::get(Target::Spclient(path)).header("accept", "application/json"), Again::Always).await?;
        answer.json().map_err(|_| Fail::Unreadable("json"))
    }

    /// Several ways to the same thing, to be tried one after the other.
    pub fn ways(&self, what: &'static str) -> Ways<'_> {
        Ways { asker: self, what, failed: Map::new(), not_ready: false, uncertain: false }
    }
}

/// Keeps count of what has been tried for one question.
pub struct Ways<'a> {
    asker: &'a Asker,
    what: &'static str,
    failed: Map<String, Value>,
    not_ready: bool,
    uncertain: bool,
}

impl Ways<'_> {
    /// Takes in how one way went. What comes back is the answer, if it led to one.
    pub fn took<T>(&mut self, way: &'static str, result: Result<T, Fail>) -> Option<T> {
        match result {
            Ok(value) => {
                let first = lock(&self.asker.worked).insert((self.what, way));
                if first || !self.failed.is_empty() {
                    self.asker.report(self.what, json!({ "via": way, "failed": self.failed }));
                }
                Some(value)
            }
            Err(fail) => {
                self.not_ready |= fail == Fail::NotReady;
                self.uncertain |= fail.uncertain();
                self.failed.insert(way.into(), fail.to_string().into());
                None
            }
        }
    }

    /// Whether one of the ways that failed may have done what it was asked to all the same.
    pub fn uncertain(&self) -> bool {
        self.uncertain
    }

    /// No way worked: says so in the log, and gives what to tell the user.
    pub fn none(self, message: &str) -> String {
        self.asker.report(&format!("{} failed", self.what), Value::Object(self.failed));
        if self.not_ready { NOT_READY } else { message }.into()
    }
}

/// Reads a message, also if a field is missing that should be there: what there is will do.
pub fn read<M: Message>(bytes: &[u8]) -> Result<M, Fail> {
    let mut message = M::new();
    message.merge_from_bytes(bytes).map_err(|_| Fail::Unreadable("protobuf"))?;
    Ok(message)
}

pub fn written<M: Message>(message: &M) -> Result<Vec<u8>, Fail> {
    message.write_to_bytes().map_err(|_| Fail::Impossible("not writable"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::testing::{log, silent},
        web::testing::{answer, FakeWeb},
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn busy(times: usize, status: u16, retry_after: Option<u64>) -> Arc<FakeWeb> {
        let web = FakeWeb::new();
        let asked = AtomicUsize::new(0);
        web.on(move |_| {
            let busy = asked.fetch_add(1, Ordering::Relaxed) < times;
            Some(if busy { Answer { retry_after: retry_after.map(Duration::from_secs), ..answer(status, "") } } else { answer(200, "{}") })
        });
        web
    }

    fn question() -> Ask {
        Ask::get(Target::Spclient("/x".into()))
    }

    async fn asked(web: Arc<FakeWeb>, again: Again) -> (Result<Answer, Fail>, usize, u128) {
        let begun = Instant::now();
        let result = Asker::new(web.clone(), silent()).get(question(), again).await;
        let times = web.asked.lock().unwrap().len();
        (result, times, begun.elapsed().as_millis())
    }

    #[tokio::test(start_paused = true)]
    async fn tries_again_what_may_pass() {
        let (result, times, took) = asked(busy(2, 503, None), Again::Always).await;
        assert!(result.is_ok());
        assert_eq!((times, took), (3, 1600));

        let (result, times, _) = asked(busy(9, 500, None), Again::Always).await;
        assert_eq!((result.unwrap_err(), times), (Fail::Status(500), 3));

        let (result, times, took) = asked(busy(9, 404, None), Again::Always).await;
        assert_eq!((result.unwrap_err(), times, took), (Fail::Status(404), 1, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn waits_as_long_as_spotify_wants_within_reason() {
        assert_eq!(asked(busy(1, 429, Some(2)), Again::Always).await.2, 2000);
        assert_eq!(asked(busy(1, 429, Some(600)), Again::Always).await.2, 5000);
        assert_eq!(asked(busy(1, 429, Some(0)), Again::Always).await.2, 400);
    }

    #[tokio::test(start_paused = true)]
    async fn a_change_is_only_sent_again_if_it_was_refused() {
        assert_eq!(asked(busy(1, 500, None), Again::IfRefused).await.1, 1);
        assert_eq!(asked(busy(1, 429, None), Again::IfRefused).await.1, 2);
    }

    /// A network that loses everything, and an account that is logged in only after a while.
    struct Flaky {
        ready: Instant,
        takes: Duration,
        asked: AtomicUsize,
    }

    impl Web for Flaky {
        fn ask(&self, _: Ask) -> futures_util::future::BoxFuture<'_, Result<Answer, String>> {
            self.asked.fetch_add(1, Ordering::Relaxed);
            Box::pin(async {
                sleep(self.takes).await;
                Err("connection reset".into())
            })
        }
        fn username(&self) -> Option<String> {
            (Instant::now() >= self.ready).then(|| "tester".into())
        }
        fn device_id(&self) -> Option<String> {
            None
        }
        fn connection_id(&self) -> Option<String> {
            None
        }
    }

    async fn flaky(ready: u64, takes: u64) -> (Fail, usize, u64) {
        let web = Arc::new(Flaky { ready: Instant::now() + Duration::from_secs(ready), takes: Duration::from_secs(takes), asked: AtomicUsize::new(0) });
        let begun = Instant::now();
        let fail = Asker::new(web.clone(), silent()).get(question(), Again::Always).await.unwrap_err();
        (fail, web.asked.load(Ordering::Relaxed), begun.elapsed().as_secs())
    }

    #[tokio::test(start_paused = true)]
    async fn a_lost_request_is_repeated_but_not_for_ever() {
        assert_eq!(flaky(0, 0).await, (Fail::Lost, 3, 1));
        // One that took all the time there is leaves none for a second attempt.
        assert_eq!(flaky(0, 10).await, (Fail::Lost, 1, 10));
    }

    #[tokio::test(start_paused = true)]
    async fn waits_for_the_login_a_while() {
        assert_eq!(flaky(3, 0).await, (Fail::Lost, 3, 4));
        assert_eq!(flaky(60, 0).await, (Fail::NotReady, 0, 10));
    }

    #[tokio::test]
    async fn says_in_the_log_which_way_worked() {
        let (report, lines) = log();
        let asker = Asker::new(FakeWeb::new(), report);
        let mut ways = asker.ways("list");
        assert_eq!(ways.took::<u8>("service", Err(Fail::Status(500))), None);
        assert_eq!(ways.took("graphql", Ok(1)), Some(1));
        // Nothing new: nothing to say.
        asker.ways("list").took("graphql", Ok(1));
        let mut ways = asker.ways("list");
        ways.took::<u8>("service", Err(Fail::NotReady));
        assert_eq!(ways.none(NO_ANSWER), NOT_READY);
        assert_eq!(
            *lines.lock().unwrap(),
            [
                ("list".to_string(), json!({ "via": "graphql", "failed": { "service": "status 500" } })),
                ("list failed".to_string(), json!({ "service": "not ready" })),
            ]
        );
    }
}
