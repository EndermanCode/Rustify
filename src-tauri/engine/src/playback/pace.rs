//! Starts at most one track per moment. Each start asks Spotify for a key, and Spotify answers a burst of
//! those by refusing keys altogether; of several requests arriving close together only the latest is sent.

use std::{
    future::Future,
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tokio::time::Instant;

const START_GAP: Duration = Duration::from_millis(1200);
const SKIP_GAP: Duration = Duration::from_millis(350);
const REPEAT_WINDOW: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Starts {
    /// What was sent last, and when.
    sent: Option<(String, Instant)>,
    /// Counts the requests; the one that has the highest number is the latest.
    asked: u64,
    waiting: bool,
    skipped: Option<Instant>,
}

#[derive(Default)]
pub struct Pace(Mutex<Starts>);

impl Pace {
    fn starts(&self) -> MutexGuard<'_, Starts> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Runs `send` once the gap since the last start has passed. `key` says what is being started.
    pub async fn start(&self, key: String, send: impl Future<Output = Result<(), String>>) -> Result<(), String> {
        let (number, wait) = {
            let mut starts = self.starts();
            let since = starts.sent.as_ref().map(|(_, at)| at.elapsed());
            // A double-click asks for the same thing twice; the second must not restart the track.
            if !starts.waiting && starts.sent.as_ref().is_some_and(|(last, _)| *last == key) && since.is_some_and(|since| since < REPEAT_WINDOW) {
                return Ok(());
            }
            starts.asked += 1;
            starts.waiting = true;
            (starts.asked, since.map_or(Duration::ZERO, |since| START_GAP.saturating_sub(since)))
        };
        tokio::time::sleep(wait).await;
        {
            let mut starts = self.starts();
            // A newer request has taken the place of this one; its caller is not told off for that.
            if starts.asked != number {
                return Ok(());
            }
            starts.waiting = false;
            starts.sent = Some((key, Instant::now()));
        }
        let outcome = send.await;
        if outcome.is_err() {
            // Trying again what failed is no double-click.
            if let Some((key, _)) = self.starts().sent.as_mut() {
                key.clear();
            }
        }
        outcome
    }

    /// Whether a skip may go out now; it then counts as sent.
    pub fn may_skip(&self) -> bool {
        let mut starts = self.starts();
        if starts.skipped.is_some_and(|at| at.elapsed() < SKIP_GAP) {
            return false;
        }
        starts.skipped = Some(Instant::now());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[derive(Default, Clone)]
    struct Sent(Arc<Mutex<Vec<(&'static str, u64)>>>, Option<Instant>);

    impl Sent {
        fn new() -> Self {
            Self(Arc::default(), Some(Instant::now()))
        }
        async fn note(self, what: &'static str) -> Result<(), String> {
            self.0.lock().unwrap().push((what, self.1.unwrap().elapsed().as_millis() as u64));
            Ok(())
        }
        fn all(&self) -> Vec<(&'static str, u64)> {
            self.0.lock().unwrap().clone()
        }
    }

    #[tokio::test(start_paused = true)]
    async fn sends_the_first_at_once_and_of_a_burst_only_the_last() {
        let (pace, sent) = (Pace::default(), Sent::new());
        pace.start("a".into(), sent.clone().note("a")).await.unwrap();
        let (b, c, d) = tokio::join!(pace.start("b".into(), sent.clone().note("b")), pace.start("c".into(), sent.clone().note("c")), pace.start("d".into(), sent.clone().note("d")));
        assert!(b.is_ok() && c.is_ok() && d.is_ok());
        assert_eq!(sent.all(), [("a", 0), ("d", 1200)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_double_click_starts_a_track_once() {
        let (pace, sent) = (Pace::default(), Sent::new());
        pace.start("a".into(), sent.clone().note("a")).await.unwrap();
        pace.start("a".into(), sent.clone().note("a")).await.unwrap();
        assert_eq!(sent.all().len(), 1);
        tokio::time::sleep(REPEAT_WINDOW).await;
        pace.start("a".into(), sent.clone().note("a")).await.unwrap();
        assert_eq!(sent.all().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn what_failed_may_be_tried_again_right_away() {
        let (pace, sent) = (Pace::default(), Sent::new());
        assert!(pace.start("a".into(), async { Err("no".into()) }).await.is_err());
        pace.start("a".into(), sent.clone().note("a")).await.unwrap();
        assert_eq!(sent.all(), [("a", 1200)]);
    }

    #[tokio::test(start_paused = true)]
    async fn skips_are_kept_apart() {
        let pace = Pace::default();
        assert!(pace.may_skip());
        assert!(!pace.may_skip());
        tokio::time::sleep(SKIP_GAP).await;
        assert!(pace.may_skip());
    }
}
