//! What the listening thread does with the readings: feeds them to the stage, keeps the stage's time
//! running while there are none, and decides when there is something worth telling the UI.
//!
//! The stage outlives the listening. Listening stops while nothing plays and starts again with the next
//! song, and what the stage knew — how loud this music is, for one — must not be lost in between.

use crate::stage::{Signal, Stage};
use std::time::Instant;

/// While sound comes in there is a signal with every reading; without sound, this often, for as long
/// as it takes everything to die away.
const QUIET_EVERY_MS: f64 = 20.0;
/// Time without sound is put to the stage in steps of this length, as if it had been asked all along.
const STEP_MS: f64 = 100.0;
/// Further back than this nothing changes any more: everything has long died away.
const CATCH_UP_MS: f64 = 30_000.0;

pub struct Hearing {
    stage: Stage,
    started: Instant,
    polled_at: Option<f64>,
    sent_at: f64,
    /// The last signal handed out said that readings were arriving.
    sent_live: bool,
}

impl Default for Hearing {
    fn default() -> Self {
        Self::new()
    }
}

impl Hearing {
    pub fn new() -> Self {
        Self { stage: Stage::new(), started: Instant::now(), polled_at: None, sent_at: f64::NEG_INFINITY, sent_live: false }
    }

    /// A new song begins: whatever tempo the last one had is no guide to this one.
    pub fn new_song(&mut self) {
        self.stage.new_song();
    }

    /// Takes the readings that came in since the last call, none if there were none, and gives the
    /// signal if there is news: with every lot of readings, and while everything dies away after the
    /// last. Meant to be called every few milliseconds for as long as somebody listens.
    pub fn poll(&mut self, readings: &[[f32; 6]]) -> Option<Signal> {
        let now_ms = self.started.elapsed().as_secs_f64() * 1000.0;
        self.poll_at(readings, now_ms)
    }

    /// The same by a clock that is handed in, which has to run steadily.
    pub fn poll_at(&mut self, readings: &[[f32; 6]], now_ms: f64) -> Option<Signal> {
        // Nobody listened for a while, as during a pause. For the stage that is silence like any other:
        // its time is moved on, so that sound after a long break sets the level anew instead of being
        // measured against music from before.
        if let Some(before) = self.polled_at {
            let mut at = before.max(now_ms - CATCH_UP_MS) + STEP_MS;
            while at < now_ms {
                self.stage.sample(at);
                at += STEP_MS;
            }
        }
        self.polled_at = Some(now_ms);

        for reading in readings {
            self.stage.feed(&reading.map(f64::from), now_ms);
        }
        let signal = self.stage.sample(now_ms);
        let news = !readings.is_empty() || (self.sent_live && now_ms - self.sent_at >= QUIET_EVERY_MS);
        if news {
            self.sent_at = now_ms;
            self.sent_live = signal.live;
            Some(signal)
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reading of a kick drum every half second, at some loudness.
    fn kick(seq: u32, gain: f32) -> [f32; 6] {
        let bass = (0.02 + 0.3 * (-((seq * 20 % 500) as f32) / 60.0).exp()) * gain;
        let mid = 0.03 * gain;
        let high = 0.03 * gain;
        [seq as f32, (bass * bass + mid * mid + high * high).sqrt(), bass, 0.0, mid, high]
    }

    /// Plays readings from `from` for `seconds`, one every 20 ms the way the thread would get them,
    /// with a call in between that brings none. Gives the next reading's number and the last signal.
    fn play(hearing: &mut Hearing, from: u32, seconds: u32, at_ms: f64, gain: f32) -> (u32, Signal) {
        let mut last = None;
        for i in 0..seconds * 50 {
            let t = at_ms + f64::from(i) * 20.0;
            assert!(hearing.poll_at(&[], t - 10.0).is_none() || i == 0);
            last = hearing.poll_at(&[kick(from + i, gain)], t);
            assert!(last.is_some());
        }
        (from + seconds * 50, last.unwrap())
    }

    #[test]
    fn gives_a_signal_with_every_lot_of_readings() {
        let mut hearing = Hearing::new();
        assert!(hearing.poll_at(&[], 0.0).is_none());
        let (_, signal) = play(&mut hearing, 0, 12, 10.0, 1.0);
        assert!(signal.live);
        assert!((signal.tempo - 120.0).abs() < 0.5, "{}", signal.tempo);
        // Half a second of readings that arrived together count each for itself, and give one signal.
        let before = signal.beats;
        let burst: Vec<_> = (600..625).map(|seq| kick(seq, 1.0)).collect();
        let after = hearing.poll_at(&burst, 12_500.0).unwrap();
        assert_eq!(after.beats, before + 1);
    }

    #[test]
    fn lets_everything_die_away_when_the_sound_stops_and_then_says_no_more() {
        let mut hearing = Hearing::new();
        let (_, playing) = play(&mut hearing, 0, 5, 0.0, 1.0);
        let end = 5.0 * 1000.0;
        let mut signals = Vec::new();
        let mut t = end;
        while t < end + 5000.0 {
            signals.extend(hearing.poll_at(&[], t));
            t += 10.0;
        }
        let last = signals.last().unwrap();
        assert!(!last.live);
        assert!(last.level < 0.05 * playing.level);
        // One every 20 ms for the second and a half it takes, and nothing after it was said to be over.
        assert!((70..=80).contains(&signals.len()), "{}", signals.len());
        assert_eq!(signals.iter().filter(|signal| !signal.live).count(), 1);
        assert!(signals.windows(2).all(|pair| pair[1].level <= pair[0].level));
    }

    #[test]
    fn sets_the_level_anew_after_a_long_break_in_the_listening() {
        // Loud music, then nobody listens for a while, then much quieter music.
        let mut after_break = Hearing::new();
        let (next, _) = play(&mut after_break, 0, 5, 0.0, 1.0);
        let (_, heard) = play(&mut after_break, next, 2, 15_000.0, 0.05);
        assert!(heard.level > 0.4, "{}", heard.level);

        // Without the break the quiet music is measured against the loud, and reads as next to nothing.
        let mut straight_on = Hearing::new();
        let (next, _) = play(&mut straight_on, 0, 5, 0.0, 1.0);
        let (_, heard) = play(&mut straight_on, next, 2, 5000.0, 0.05);
        assert!(heard.level < 0.1, "{}", heard.level);
    }

    #[test]
    fn lets_go_of_the_tempo_for_a_new_song() {
        let mut hearing = Hearing::new();
        let (next, signal) = play(&mut hearing, 0, 12, 0.0, 1.0);
        assert!(signal.tempo > 0.0);
        hearing.new_song();
        assert_eq!(hearing.poll_at(&[kick(next, 1.0)], 12_000.0).unwrap().tempo, 0.0);
    }
}
