//! Finds the tempo of music from how strongly each moment stands out, and keeps time with it: a grid of
//! beats that goes on ticking through bars in which the beat itself cannot be made out.
//!
//! Everything is counted in readings ("hops", a fiftieth of a second each), not in clock time, so the
//! result does not depend on when the readings happen to arrive.

/// How far back the strengths are kept, in hops. A power of two, so that a position wraps with a mask.
const RING: usize = 256;
const MASK: i64 = RING as i64 - 1;
/// Beats are looked for at distances up to this many hops.
const MAX_LAG: usize = 144;
/// The periods a beat may have: 13 hops is 231 BPM, 36 hops is 83 BPM.
const MIN_PERIOD: f64 = 13.0;
const MAX_PERIOD: f64 = 36.0;
const PERIOD_STEP: f64 = 0.1;
/// How strongly the past counts in the comparison of now with then: it fades over this many hops.
const MEMORY: f64 = 200.0;
/// A comparison is trusted once this many hops went into it.
const SETTLED: f64 = 25.0;
const ESTIMATE_EVERY: i64 = 10;
const ESTIMATE_FROM: i64 = 100;
/// How clearly a tempo has to stand out to be taken up, and below what it is let go of again.
const LOCK_CONFIDENCE: f64 = 0.3;
const UNLOCK_CONFIDENCE: f64 = 0.15;
/// Estimates this close together, in hops, are the same tempo.
const SAME: f64 = 0.45;
const LOCK_AFTER: u32 = 5;
/// A tempo this close to the one being kept is followed; one further away has to prove itself first.
const FOLLOW: f64 = 0.6;
/// Twice or half the tempo is the commonest mistake, so a move there needs more proof.
const RETUNE_OCTAVE_AFTER: u32 = 15;
const UNLOCK_WEAK_AFTER: u32 = 10;
/// A clear tempo that is neither the one being kept nor twice or half of it means the music has changed.
/// After this many such estimates the grid lets go, and beats are told one by one until the new tempo
/// has settled.
const UNLOCK_OTHER_AFTER: u32 = 3;
/// How far back the grid is laid against the strengths to find where its beats fall.
const PHASE_SPAN: f64 = 126.0;
const PHASE_STEP: f64 = 0.25;
const PHASE_FADE: f64 = 100.0;
/// The beats have to stand out this much from what lies between them for their place to be trusted.
const PHASE_CLEAR: f64 = 1.5;
/// The most the grid is moved per estimate, in hops; small, so that it glides instead of stumbling.
const PHASE_NUDGE: f64 = 0.6;
const REPHASE_AFTER: u32 = 5;
/// From the hop where a beat shows in the smoothed strengths back to the beat itself: the smoothing
/// centres one hop back, a reading is taken at the end of its hop, and a beat falls somewhere within.
/// One hop more makes up for the grid only ever ticking on a reading.
const SHOWS_AFTER: f64 = 2.5;
const ANCHOR_LEAD: f64 = 1.0;
/// The beat counts as gone when the strengths fall to this share of what they were, and as back at that share.
const MUTE_BELOW: f64 = 0.3;
const UNMUTE_ABOVE: f64 = 0.5;
const MUTE_FAST: f64 = 20.0;
const MUTE_SLOW: f64 = 400.0;
const QUIET_HOPS: u32 = 5;

pub(crate) struct Grid {
    /// Strength of each hop, smoothed over three, and the same with its recent average taken off.
    smooth: [f32; RING],
    swing: [f32; RING],
    /// How alike now is to each distance back, averaged over the last seconds.
    alike: [f64; MAX_LAG + 1],
    age: i64,
    before1: f64,
    before2: f64,
    mean: f64,
    locked: bool,
    period: f64,
    confidence: f64,
    candidate: f64,
    agreed: u32,
    weak: u32,
    lost: u32,
    next_beat: f64,
    last_beat: f64,
    astray: u32,
    fast: f64,
    slow: f64,
    muted: bool,
    quiet_for: u32,
}

impl Grid {
    pub fn new() -> Self {
        Self {
            smooth: [0.0; RING],
            swing: [0.0; RING],
            alike: [0.0; MAX_LAG + 1],
            age: 0,
            before1: 0.0,
            before2: 0.0,
            mean: 0.0,
            locked: false,
            period: 0.0,
            confidence: 0.0,
            candidate: 0.0,
            agreed: 0,
            weak: 0,
            lost: 0,
            next_beat: 0.0,
            last_beat: f64::NEG_INFINITY,
            astray: 0,
            fast: 0.0,
            slow: 0.0,
            muted: false,
            quiet_for: 0,
        }
    }

    fn slot(&self, hop: i64) -> usize {
        (hop & MASK) as usize
    }

    /// Smoothed strength `back` hops ago; 0 is the latest.
    fn strength_at(&self, back: f64) -> f64 {
        let whole = back.floor();
        let a = f64::from(self.smooth[self.slot(self.age - 1 - whole as i64)]);
        let b = f64::from(self.smooth[self.slot(self.age - 2 - whole as i64)]);
        a + (b - a) * (back - whole)
    }

    /// How alike now is to `lag` hops ago, made up for the little that went into it at first.
    fn alike_at(&self, lag: f64) -> f64 {
        let whole = lag.floor() as usize;
        let at = |l: usize| self.alike[l] / (1.0 - (1.0 - 1.0 / MEMORY).powf((self.age - l as i64) as f64));
        let a = at(whole);
        if whole >= MAX_LAG {
            a
        } else {
            a + (at(whole + 1) - a) * (lag - whole as f64)
        }
    }

    /// The same over a hop and a half to either side. A beat that falls between two hops shows half at one
    /// distance and half at the next; taken together it weighs as much as one that falls on a hop.
    fn around(&self, lag: f64) -> f64 {
        let mut sum = 0.0;
        let mut offset = -1.5;
        while offset <= 1.5 {
            sum += self.alike_at((lag + offset).clamp(0.0, MAX_LAG as f64));
            offset += 0.5;
        }
        sum
    }

    /// How well a beat every `p` hops fits: how alike the music is to itself one, two, three and four beats back.
    fn fit(&self, p: f64) -> f64 {
        let mut sum = 0.0;
        let mut count = 0;
        for k in 1..=4 {
            let lag = f64::from(k) * p;
            if lag > MAX_LAG as f64 || self.age as f64 - lag < SETTLED {
                break;
            }
            sum += self.alike_at(lag);
            count += 1;
        }
        if count >= 2 {
            sum / f64::from(count)
        } else {
            f64::NEG_INFINITY
        }
    }

    fn best_fit(&self, from: f64, to: f64) -> (f64, f64) {
        let mut best = 0.0;
        let mut best_fit = f64::NEG_INFINITY;
        // The step is added up rather than multiplied out: that is how the periods tried came about
        // when the thresholds were tuned, and a period a hair to one side can tip a comparison.
        let mut p = from;
        while p <= to + 1e-9 {
            let f = self.fit(p);
            if f > best_fit {
                best_fit = f;
                best = p;
            }
            p += PERIOD_STEP;
        }
        (best, best_fit)
    }

    /// Lays the grid against the recent strengths and moves it to where its beats fall, at once or by a little.
    fn place(&mut self, at_once: bool) {
        let mut best_back = 0.0;
        let mut best_sum = -1.0;
        let mut total = 0.0;
        let mut tried = 0.0;
        let mut back = 0.0;
        while back < self.period {
            let mut sum = 0.0;
            let mut at = back;
            while at < PHASE_SPAN && at < (self.age - 2) as f64 {
                sum += self.strength_at(at) * (-at / PHASE_FADE).exp();
                at += self.period;
            }
            total += sum;
            tried += 1.0;
            if sum > best_sum {
                best_sum = sum;
                best_back = back;
            }
            back += PHASE_STEP;
        }
        let latest = self.age as f64 - best_back - SHOWS_AFTER;
        if at_once {
            self.next_beat = latest;
            while self.next_beat <= self.age as f64 || self.next_beat < self.last_beat + 0.6 * self.period {
                self.next_beat += self.period;
            }
            self.astray = 0;
            return;
        }
        if best_sum < (PHASE_CLEAR * total) / tried {
            return;
        }
        let mut error = (((latest - self.next_beat) % self.period) + self.period) % self.period;
        if error > self.period / 2.0 {
            error -= self.period;
        }
        if error.abs() > self.period / 4.0 {
            // Far off for a while: the music has moved, so the grid jumps after it.
            self.astray += 1;
            if self.astray >= REPHASE_AFTER {
                self.next_beat += error;
                self.astray = 0;
            }
        } else {
            self.astray = 0;
            self.next_beat += (0.3 * error).clamp(-PHASE_NUDGE, PHASE_NUDGE);
        }
    }

    fn estimate(&mut self) {
        let zero = self.alike_at(0.0);
        let (mut best, mut best_of) = self.best_fit(MIN_PERIOD, MAX_PERIOD);
        // Nothing to go by yet: no sound to speak of, or too little of it heard.
        if zero.is_nan() || zero <= 1e-9 || !best_of.is_finite() {
            self.confidence = 0.0;
        } else {
            // A beat every p hops fits a beat every 2p just as well. If the music is as alike to itself half
            // that distance back, the shorter one is the beat.
            let half = best / 2.0;
            if half >= MIN_PERIOD && self.around(half) >= 0.9 * self.around(best) {
                (best, best_of) = self.best_fit(MIN_PERIOD.max(half - 0.5), half + 0.5);
            }
            self.confidence = best_of / zero;
        }
        let clear = self.confidence >= LOCK_CONFIDENCE;
        let same = (best - self.candidate).abs() <= SAME;

        if !self.locked {
            self.agreed = if !clear {
                0
            } else if same {
                self.agreed + 1
            } else {
                1
            };
            self.candidate = best;
            if self.agreed >= LOCK_AFTER {
                self.locked = true;
                self.period = best;
                self.agreed = 0;
                self.weak = 0;
                self.lost = 0;
                self.place(true);
            }
            return;
        }

        self.weak = if self.confidence < UNLOCK_CONFIDENCE { self.weak + 1 } else { 0 };
        if clear && (best - self.period).abs() <= FOLLOW {
            self.period += 0.3 * (best - self.period);
            self.agreed = 0;
            self.lost = 0;
        } else if clear {
            self.agreed = if same { self.agreed + 1 } else { 1 };
            let ratio = best / self.period;
            let octave = (ratio - 2.0).abs() < 0.12 || (ratio - 0.5).abs() < 0.04;
            // Twice or half the tempo still has its beats on the grid's; the grid is kept until that is certain.
            if octave && self.agreed >= RETUNE_OCTAVE_AFTER {
                self.period = best;
                self.agreed = 0;
                self.lost = 0;
                self.candidate = best;
                self.place(true);
                return;
            }
            self.lost = if octave { 0 } else { self.lost + 1 };
        } else {
            self.lost = 0;
        }
        self.candidate = best;
        if self.weak >= UNLOCK_WEAK_AFTER || self.lost >= UNLOCK_OTHER_AFTER {
            self.locked = false;
            self.period = 0.0;
            self.agreed = 0;
            self.weak = 0;
            self.lost = 0;
        } else {
            self.place(false);
        }
    }

    /// Takes how strongly this hop stood out, and whether it was near silent. Says whether a beat of the
    /// grid falls on this hop.
    pub fn step(&mut self, strength: f64, quiet: bool) -> bool {
        // One very loud hit must not outweigh everything else in the comparison.
        let now = strength.min(20.0);
        let s = (now + self.before1 + self.before2) / 3.0;
        self.before2 = self.before1;
        self.before1 = now;
        self.mean += (s - self.mean) / 100.0;
        let d = s - self.mean;
        let here = self.slot(self.age);
        self.smooth[here] = s as f32;
        self.swing[here] = d as f32;
        let lags = MAX_LAG.min(self.age as usize);
        for l in 0..=lags {
            let then = f64::from(self.swing[self.slot(self.age - l as i64)]);
            self.alike[l] += (d * then - self.alike[l]) / MEMORY;
        }
        self.age += 1;

        // Whether the music still has a beat: its strengths against what they were before they fell.
        self.fast += (s - self.fast) / MUTE_FAST;
        if !self.muted {
            self.slow += (s - self.slow) / MUTE_SLOW;
        }
        self.quiet_for = if quiet { self.quiet_for + 1 } else { 0 };
        if !self.muted && (self.fast < MUTE_BELOW * self.slow || self.quiet_for >= QUIET_HOPS) {
            self.muted = true;
        } else if self.muted && self.fast > UNMUTE_ABOVE * self.slow && self.quiet_for == 0 {
            self.muted = false;
        }

        if self.age >= ESTIMATE_FROM && self.age % ESTIMATE_EVERY == 0 {
            self.estimate();
        }
        if !self.locked || (self.age as f64) < self.next_beat {
            return false;
        }
        self.next_beat += self.period;
        // While the beat is gone the grid keeps counting to itself, to be in step when it comes back.
        if self.muted {
            return false;
        }
        self.last_beat = self.age as f64;
        true
    }

    /// A beat was heard just now: the grid is put on it.
    pub fn anchor(&mut self) {
        self.last_beat = self.age as f64;
        if self.locked {
            self.next_beat = self.age as f64 - ANCHOR_LEAD + self.period;
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// A tempo was found and is being kept.
    #[cfg(test)]
    pub fn locked(&self) -> bool {
        self.locked
    }

    /// The grid is the one to say where the beats are: a tempo is kept and the music still has a beat.
    pub fn driving(&self) -> bool {
        self.locked && !self.muted
    }

    /// Hops between two beats; 0 while no tempo is kept.
    pub fn period(&self) -> f64 {
        self.period
    }

    /// Beats per minute; 0 while no tempo is kept.
    pub fn bpm(&self) -> f64 {
        if self.locked {
            3000.0 / self.period
        } else {
            0.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Strengths with a hit every `period` hops; in between there is next to nothing.
    fn hits(period: f64, strength: f64) -> impl Fn(i64) -> f64 {
        move |hop| if (hop as f64) % period < 1.0 { strength } else { 0.3 }
    }

    /// Runs the grid over `hops` readings from hop `from` on and returns the hops on which it ticked.
    fn run(grid: &mut Grid, strength_at: impl Fn(i64) -> f64, hops: i64, from: i64) -> Vec<i64> {
        (from..from + hops).filter(|&hop| grid.step(strength_at(hop), false)).collect()
    }

    #[test]
    fn finds_the_tempo_of_evenly_spaced_hits() {
        for period in [15.0, 16.5, 20.0, 24.2, 30.0] {
            let mut grid = Grid::new();
            run(&mut grid, hits(period, 15.0), 400, 0);
            assert!(grid.locked(), "{period}");
            assert!((grid.period() - period).abs() < 0.5, "{period}: {}", grid.period());
            assert!((grid.bpm() - 3000.0 / period).abs() < 5.0, "{period}: {}", grid.bpm());
        }
    }

    #[test]
    fn ticks_once_per_hit_and_close_to_it() {
        let mut grid = Grid::new();
        run(&mut grid, hits(16.0, 15.0), 400, 0);
        let ticks = run(&mut grid, hits(16.0, 15.0), 320, 400);
        assert_eq!(ticks.len(), 20);
        for tick in ticks {
            let late = tick % 16;
            assert!(late.min(16 - late) <= 2, "{tick}");
        }
    }

    #[test]
    fn goes_for_the_beat_not_for_every_second_one() {
        let mut grid = Grid::new();
        run(&mut grid, hits(15.0, 15.0), 400, 0);
        assert!((grid.period() - 15.0).abs() < 0.5, "{}", grid.period());
    }

    #[test]
    fn keeps_the_slower_tempo_where_every_second_hit_is_a_weaker_one_of_another_kind() {
        let mut grid = Grid::new();
        // Strong hits every 30 hops with a weak one halfway: a kick and an offbeat note.
        run(&mut grid, |hop| if hop % 30 < 1 { 15.0 } else if hop % 30 == 15 { 4.0 } else { 0.3 }, 500, 0);
        assert!((grid.period() - 30.0).abs() < 0.5, "{}", grid.period());
    }

    #[test]
    fn finds_no_tempo_in_strengths_without_a_pattern() {
        let mut grid = Grid::new();
        let state = std::cell::Cell::new(1u32);
        let random = || {
            state.set(state.get().wrapping_mul(1_664_525).wrapping_add(1_013_904_223));
            f64::from(state.get()) / 4_294_967_296.0
        };
        let ticks = run(&mut grid, |_| if random() < 0.06 { 5.0 + 15.0 * random() } else { random() }, 1000, 0);
        assert!(!grid.locked());
        assert!(ticks.is_empty());
        assert_eq!(grid.bpm(), 0.0);
    }

    #[test]
    fn goes_on_ticking_through_a_few_missing_hits() {
        let mut grid = Grid::new();
        run(&mut grid, hits(16.0, 15.0), 400, 0);
        // Two bars in which the hits are a tenth as strong.
        let ticks = run(&mut grid, |hop| hits(16.0, if hop < 464 { 1.5 } else { 15.0 })(hop), 160, 400);
        assert!(ticks.len() >= 9, "{ticks:?}");
    }

    #[test]
    fn falls_silent_when_the_hits_stop_and_is_in_step_again_when_told_of_a_new_one() {
        let mut grid = Grid::new();
        run(&mut grid, hits(16.0, 15.0), 600, 0);
        let after = run(&mut grid, |_| 0.05, 300, 600);
        // A bar or two more, then nothing.
        assert!(after.iter().all(|&hop| hop <= 680), "{after:?}");
        assert!(!grid.driving());
        grid.anchor();
        let back = run(&mut grid, |hop| hits(16.0, 15.0)(hop - 900), 200, 900);
        assert!(grid.driving());
        assert!(back.len() >= 10, "{back:?}");
    }

    #[test]
    fn counts_near_silence_as_the_beat_being_gone() {
        let mut grid = Grid::new();
        run(&mut grid, hits(16.0, 15.0), 400, 0);
        let ticks = (400..460).filter(|_| grid.step(0.0, true)).count();
        assert!(ticks <= 1);
        assert!(!grid.driving());
    }

    #[test]
    fn forgets_everything_when_reset() {
        let mut grid = Grid::new();
        run(&mut grid, hits(16.0, 15.0), 400, 0);
        grid.reset();
        assert!(!grid.locked());
        assert!(run(&mut grid, hits(16.0, 15.0), 90, 0).is_empty());
    }
}
