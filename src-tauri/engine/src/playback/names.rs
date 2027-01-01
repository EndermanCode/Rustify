//! Names and covers for tracks the shared playback state only mentions by uri. That is so whenever
//! another device is the one playing, and for most of a list that plays here.

use crate::protocol::Track;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    time::{Duration, Instant},
};

const MAX_CACHED: usize = 600;
const RETRY_AFTER: Duration = Duration::from_secs(60);
/// After this many failures in a row nothing is asked for a while, instead of hammering the service.
const GIVE_UP_AFTER: u32 = 4;
const PAUSE: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub struct Names {
    known: HashMap<String, Track>,
    /// The known ones, oldest first.
    order: VecDeque<String>,
    failed: HashMap<String, Instant>,
    failures: u32,
    paused_until: Option<Instant>,
    loading: bool,
    /// What the player itself knows about the track it has loaded.
    playing: Option<Track>,
}

impl Names {
    pub fn lookup(&self, uri: &str) -> Option<&Track> {
        self.known.get(uri).or_else(|| self.playing.as_ref().filter(|track| track.uri == uri))
    }

    /// Whether only the player has told of this track, not Spotify's catalogue.
    pub fn is_provisional(&self, uri: &str) -> bool {
        !self.known.contains_key(uri) && self.playing.as_ref().is_some_and(|track| track.uri == uri)
    }

    /// The details the player has; it knows less than Spotify's catalogue, but right away.
    pub fn playing(&mut self, track: Track) {
        self.playing = Some(track);
    }

    /// Which of these tracks to ask for now. One request runs at a time, so this is empty until the
    /// answer to the last one was handed to `answered`.
    pub fn want(&mut self, uris: impl IntoIterator<Item = String>, now: Instant) -> Vec<String> {
        if self.loading || self.paused_until.is_some_and(|until| now < until) {
            return Vec::new();
        }
        self.failed.retain(|_, at| now.duration_since(*at) < RETRY_AFTER);
        let mut seen = HashSet::new();
        let wanted: Vec<String> = uris.into_iter().filter(|uri| !self.known.contains_key(uri) && !self.failed.contains_key(uri) && seen.insert(uri.clone())).collect();
        self.loading = !wanted.is_empty();
        wanted
    }

    /// Takes the answer to a request for `asked`. True if there is something new to show.
    pub fn answered(&mut self, asked: Vec<String>, answer: Option<Vec<Track>>, now: Instant) -> bool {
        self.loading = false;
        let found = answer.is_some();
        let tracks: HashMap<String, Track> = answer.unwrap_or_default().into_iter().map(|track| (track.uri.clone(), track)).collect();
        if found {
            self.failures = 0;
        } else {
            self.failures += 1;
            if self.failures >= GIVE_UP_AFTER {
                self.failures = 0;
                self.paused_until = Some(now + PAUSE);
            }
        }
        let mut news = false;
        for uri in asked {
            match tracks.get(&uri) {
                Some(track) => {
                    news = true;
                    if self.known.insert(uri.clone(), track.clone()).is_none() {
                        self.order.push_back(uri);
                    }
                }
                None => _ = self.failed.insert(uri, now),
            }
        }
        while self.order.len() > MAX_CACHED {
            if let Some(oldest) = self.order.pop_front() {
                self.known.remove(&oldest);
            }
        }
        news
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(uri: &str) -> Track {
        Track { uri: uri.into(), name: format!("T {uri}"), ..Default::default() }
    }

    fn uris(list: &[&str]) -> Vec<String> {
        list.iter().map(|uri| uri.to_string()).collect()
    }

    #[test]
    fn asks_once_for_what_it_does_not_know() {
        let (mut names, now) = (Names::default(), Instant::now());
        let asked = names.want(uris(&["a", "b", "a"]), now);
        assert_eq!(asked, ["a", "b"]);
        assert!(names.want(uris(&["c"]), now).is_empty());
        assert!(names.answered(asked, Some(vec![track("a")]), now));
        assert_eq!(names.lookup("a").unwrap().name, "T a");
        // "b" is not there; it is asked for again only after a while.
        assert_eq!(names.want(uris(&["a", "b", "c"]), now), ["c"]);
        names.answered(uris(&["c"]), Some(vec![]), now);
        assert_eq!(names.want(uris(&["a", "b"]), now + RETRY_AFTER), ["b"]);
    }

    #[test]
    fn leaves_the_service_alone_after_several_failures() {
        let (mut names, now) = (Names::default(), Instant::now());
        for n in 0..GIVE_UP_AFTER {
            let asked = names.want([n.to_string()], now);
            assert_eq!(asked.len(), 1);
            assert!(!names.answered(asked, None, now));
        }
        assert!(names.want(uris(&["x"]), now).is_empty());
        assert_eq!(names.want(uris(&["x"]), now + PAUSE), ["x"]);
    }

    #[test]
    fn forgets_the_oldest_when_there_are_too_many() {
        let (mut names, now) = (Names::default(), Instant::now());
        let many: Vec<String> = (0..MAX_CACHED + 10).map(|n| n.to_string()).collect();
        let asked = names.want(many.clone(), now);
        names.answered(asked, Some(many.iter().map(|uri| track(uri)).collect()), now);
        assert!(names.lookup("9").is_none() && names.lookup("10").is_some());
        assert_eq!(names.known.len(), MAX_CACHED);
    }

    #[test]
    fn still_asks_about_the_track_only_the_player_has_told_of() {
        let (mut names, now) = (Names::default(), Instant::now());
        names.playing(track("a"));
        assert!(names.lookup("a").is_some());
        assert_eq!(names.want(uris(&["a"]), now), ["a"]);
    }
}
