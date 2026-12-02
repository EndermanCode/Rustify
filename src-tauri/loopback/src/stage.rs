//! Turns raw loudness readings of what the computer is playing into what a lighting desk works with:
//! how loud it is, where the beats fall and how much is going on. Knows nothing about drawing.

use crate::tempo::Grid;

/// One reading is this many milliseconds of sound.
const HOP_MS: f64 = 20.0;
/// Below this a reading counts as silence.
const GATE: f64 = 2e-4;

// Starting values, to be adjusted by ear against real music. Times are in milliseconds.

mod gain {
    pub const ATTACK_MS: f64 = 250.0;
    pub const RELEASE_MS: f64 = 30_000.0;
    /// The loudest recent level is never taken to be lower than this, so that noise is not blown up into a show.
    pub const FLOOR_RMS: f64 = 0.003;
    pub const FLOOR_BAND: f64 = 0.0015;
    /// This far below the loudest recent level reads as 0.
    pub const RANGE_DB: f64 = 24.0;
    /// After a silence this long the next sound sets the level anew instead of being measured against the old one.
    pub const SNAP_AFTER_MS: f64 = 3000.0;
}

/// How fast each value rises and falls.
mod envelope {
    pub const LEVEL: [f64; 2] = [25.0, 220.0];
    pub const BASS: [f64; 2] = [15.0, 150.0];
    pub const MID: [f64; 2] = [30.0, 200.0];
    pub const HIGH: [f64; 2] = [15.0, 110.0];
}

/// An onset is a moment in which the sound grows: in the bass, the low mids, the mids or the highs. A
/// kick drum shows in all of them, and where the bass never lets up, as in hard techno, only in the
/// upper ones.
mod onset {
    /// How much each band's growth counts: bass, low mids, mids, highs. Cymbals are not the beat.
    pub const WEIGHTS: [f64; 4] = [1.0, 1.0, 0.7, 0.15];
    /// Growth of fewer dB than this is the sound wavering, not growing.
    pub const DEAD_DB: [f64; 4] = [3.0, 3.0, 2.0, 2.0];
    /// A band this far below the loudest recent level is taken to be silent; in dB.
    pub const FLOOR_DB: f64 = -34.0;
    /// An onset stands out from its recent average by this many average deviations, and by at least `LEAST`.
    pub const ABOVE: f64 = 2.0;
    pub const LEAST: f64 = 6.0;
    pub const WINDOW_MS: f64 = 1000.0;
    /// An onset as strong as this counts as full strength.
    pub const FULL: f64 = 20.0;
}

mod beat {
    /// Without a steady tempo, onsets closer together than this are one beat.
    pub const REFRACTORY_MS: f64 = 280.0;
    pub const DECAY_MS: f64 = 200.0;
    /// Pulses, the beats to flash on, are at least this far apart: three flashes a second is the limit
    /// of what is safe to look at. `PULSE_STEADY_MS` is the same for music with a steady tempo, where it
    /// decides between every beat and every second one; around it there is some play, so that music
    /// right at the limit does not switch back and forth.
    pub const PULSE_APART_MS: f64 = 345.0;
    pub const PULSE_STEADY_MS: [f64; 2] = [340.0, 350.0];
}

mod energy {
    pub const AVERAGE_MS: f64 = 2000.0;
    pub const RATE_MS: f64 = 2500.0;
    /// Beats per second that count as full.
    pub const FULL_RATE: f64 = 2.2;
    /// Growth in a band counts towards how much is going on from this many dB up, and fully 6 dB above that.
    pub const BUSY_DEAD_DB: [f64; 4] = [4.0, 3.0, 2.5, 2.5];
    /// That much growth per second, summed over the bands, counts as full.
    pub const FULL_BUSY: f64 = 8.0;
    /// Level, how much is going on, brightness of the sound. The level counts least: it is evened out by design.
    pub const WEIGHTS: [f64; 3] = [0.2, 0.5, 0.3];
    pub const RISE_MS: f64 = 600.0;
    pub const FALL_MS: f64 = 3000.0;
    /// Energy above which the mood goes up a step, and below which it comes down again.
    pub const UP: [f64; 2] = [0.4, 0.66];
    pub const DOWN: [f64; 2] = [0.3, 0.54];
    /// How long a mood lasts at least before the next step: going up is quick, coming down takes its time.
    pub const DWELL_UP_MS: f64 = 900.0;
    pub const DWELL_DOWN_MS: f64 = 2500.0;
}

/// A drop: an onset on which the music is suddenly all there, after it held back.
mod drop {
    /// A drop is looked for this long after an onset; the sound needs a moment to show what it has become.
    pub const ARMED_MS: f64 = 140.0;
    pub const APART_MS: f64 = 6000.0;
    /// Not in the first moments after a silence: a song starting is not a drop.
    pub const SETTLE_MS: f64 = 1500.0;
    /// Without bass it is an accent, not a drop.
    pub const BASS: f64 = 0.55;
    /// The bass is back: there was none to speak of for this long.
    pub const BASS_GONE_MS: f64 = 2000.0;
    /// It is much louder than anything was over the last seconds.
    pub const LEVEL_HIGH: f64 = 0.85;
    pub const LEVEL_JUMP: f64 = 0.28;
    pub const LEVEL_FADE_MS: f64 = 3000.0;
    /// It is this many times louder than the loudest there was before the onset.
    pub const SURGE: f64 = 1.8;
    /// It comes right after a gap: the music played for at least `GAP_AFTER_MS`, then fell below `GAP_LEVEL`
    /// for at least `GAP_MS`, and that ended no more than `GAP_WITHIN_MS` before the onset.
    pub const GAP_LEVEL: f64 = 0.3;
    pub const GAP_MS: f64 = 100.0;
    pub const GAP_AFTER_MS: f64 = 1500.0;
    pub const GAP_WITHIN_MS: f64 = 450.0;
    pub const GAP_STRENGTH: f64 = 0.8;
    /// What a drop lifts the energy to; the mood goes to the top at once.
    pub const ENERGY: f64 = 0.9;
}

mod starve {
    pub const AFTER_MS: f64 = 160.0;
    pub const DECAY_MS: f64 = 300.0;
    pub const ENERGY_DECAY_MS: f64 = 3000.0;
    pub const DEAD_MS: f64 = 1500.0;
}

const SEQ_WRAP: f64 = (1u32 << 20) as f64;

fn clamp01(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}

fn db(ratio: f64) -> f64 {
    20.0 * ratio.max(1e-9).log10()
}

/// What the music is doing, as of one moment.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Signal {
    /// Readings are arriving. Without them there is nothing to react to, only time passing.
    pub live: bool,
    /// All 0..1 and independent of the volume the computer is set to.
    pub level: f64,
    pub bass: f64,
    pub mid: f64,
    pub high: f64,
    /// How strong the latest pulse was, and how many milliseconds ago it fell. Together they give `beat`.
    pub pulse_strength: f64,
    pub pulse_age_ms: f64,
    /// How many beats there have been; a change means a new one. Fast music has more than three a second.
    pub beats: u32,
    /// How many of those beats were ones to flash on; a change means a new one. They are never closer
    /// together than a third of a second, however fast the music: in fast music, every second beat.
    pub pulses: u32,
    /// Beats per minute, while the music keeps a steady tempo; otherwise 0.
    pub tempo: f64,
    /// How many times the music has come crashing back in after holding back; a change means it just did.
    pub drops: u32,
    /// How much is going on, over seconds rather than moments.
    pub energy: f64,
    /// 0 is a quiet passage, 1 a song in motion, 2 everything at once.
    pub mood: u8,
}

impl Signal {
    /// Jumps up on a pulse and falls away again within a fraction of a second.
    pub fn beat(&self) -> f64 {
        if self.pulse_age_ms >= 0.0 {
            self.pulse_strength * (-self.pulse_age_ms / beat::DECAY_MS).exp()
        } else {
            0.0
        }
    }
}

/// How long the flare of a pulse takes to fall to a third; for whoever draws it.
pub const BEAT_DECAY_MS: f64 = beat::DECAY_MS;

pub struct Stage {
    grid: Grid,
    /// Loudest recent level of: overall, bass, low mids, mids, highs.
    reference: [f64; 5],
    level: f64,
    bass: f64,
    mid: f64,
    high: f64,
    last_seq: f64,
    last_feed_at: f64,
    last_sample_at: f64,
    silent_ms: f64,
    /// Time as the stage experiences it: sound heard plus time spent waiting for some.
    clock: f64,
    /// Time in readings alone. Beats are told by this, so that they fall the same however the readings arrive.
    hop_clock: f64,
    /// Each band's loudness in dB one and two readings ago, and the bass of the reading before.
    past1: [f64; 4],
    past2: [f64; 4],
    bass_before: f64,
    onset_mean: f64,
    onset_dev: f64,
    onset_before: f64,
    last_beat_hop: f64,
    last_pulse_hop: f64,
    beat_at: f64,
    beat_strength: f64,
    beats: u32,
    pulses: u32,
    /// In a steady tempo, every how-many-th beat is a pulse, and which beat of those this is.
    pulse_every: u32,
    pulse_count: u32,
    rate: f64,
    busy: f64,
    level_average: f64,
    brightness: f64,
    energy: f64,
    mood: u8,
    mood_since: f64,
    /// The loudest the level was over the last seconds. It starts out as if music had been playing, so
    /// that the first bars of a song are not taken for something new.
    level_peak: f64,
    audible_ms: f64,
    bass_gone_ms: f64,
    loud_ms: f64,
    loud_before_gap: f64,
    quiet_ms: f64,
    gap_at: f64,
    /// The latest onset, as a drop would want to know it.
    arm_at: f64,
    arm_strength: f64,
    arm_loudest: f64,
    arm_peak: f64,
    arm_bass_gone: f64,
    last_drop_hop: f64,
    drops: u32,
}

impl Default for Stage {
    fn default() -> Self {
        Self::new()
    }
}

impl Stage {
    pub fn new() -> Self {
        Self {
            grid: Grid::new(),
            reference: [0.0; 5],
            level: 0.0,
            bass: 0.0,
            mid: 0.0,
            high: 0.0,
            last_seq: -1.0,
            last_feed_at: f64::NEG_INFINITY,
            last_sample_at: f64::NEG_INFINITY,
            silent_ms: f64::INFINITY,
            clock: 0.0,
            hop_clock: 0.0,
            past1: [0.0; 4],
            past2: [0.0; 4],
            bass_before: 0.0,
            onset_mean: 0.0,
            onset_dev: 0.0,
            onset_before: 0.0,
            last_beat_hop: f64::NEG_INFINITY,
            last_pulse_hop: f64::NEG_INFINITY,
            beat_at: f64::NEG_INFINITY,
            beat_strength: 0.0,
            beats: 0,
            pulses: 0,
            pulse_every: 1,
            pulse_count: 0,
            rate: 0.0,
            busy: 0.0,
            level_average: 0.0,
            brightness: 0.0,
            energy: 0.0,
            mood: 0,
            mood_since: f64::NEG_INFINITY,
            level_peak: 1.0,
            audible_ms: 0.0,
            bass_gone_ms: 0.0,
            loud_ms: 0.0,
            loud_before_gap: 0.0,
            quiet_ms: 0.0,
            gap_at: f64::NEG_INFINITY,
            arm_at: f64::NEG_INFINITY,
            arm_strength: 0.0,
            arm_loudest: f64::INFINITY,
            arm_peak: 1.0,
            arm_bass_gone: 0.0,
            last_drop_hop: f64::NEG_INFINITY,
            drops: 0,
        }
    }

    fn settle_mood(&mut self) {
        let held = self.clock - self.mood_since;
        let mut next = self.mood;
        if self.mood < 2 && self.energy > energy::UP[usize::from(self.mood)] && held >= energy::DWELL_UP_MS {
            next = self.mood + 1;
        } else if self.mood > 0 && self.energy < energy::DOWN[usize::from(self.mood) - 1] && held >= energy::DWELL_DOWN_MS {
            next = self.mood - 1;
        }
        if next != self.mood {
            self.mood = next;
            self.mood_since = self.clock;
        }
    }

    /// Forgets what is known of the beat, after a hole in the readings or a long silence.
    fn forget_beat(&mut self) {
        self.grid.reset();
        self.onset_mean = 0.0;
        self.onset_dev = 0.0;
        self.onset_before = 0.0;
        self.pulse_every = 1;
        self.pulse_count = 0;
    }

    fn count_beat(&mut self, now_ms: f64, strength: f64) {
        self.beats += 1;
        self.last_beat_hop = self.hop_clock;
        self.rate = (self.rate + 1000.0 / energy::RATE_MS).min(1.3 * energy::FULL_RATE);
        let pulse;
        if self.grid.driving() {
            // A steady tempo: every beat if they are far enough apart, otherwise every second or third.
            let period = self.grid.period() * HOP_MS;
            if f64::from(self.pulse_every) * period < beat::PULSE_STEADY_MS[0] {
                self.pulse_every += 1;
            } else if self.pulse_every > 1 && f64::from(self.pulse_every - 1) * period >= beat::PULSE_STEADY_MS[1] {
                self.pulse_every -= 1;
            }
            pulse = self.pulse_count % self.pulse_every == 0;
            self.pulse_count += 1;
        } else {
            self.pulse_count = 0;
            pulse = true;
        }
        // The grid ticks on readings, so its beats come a reading early or late; that much play it gets.
        let apart = if self.grid.driving() { beat::PULSE_STEADY_MS[0] - HOP_MS } else { beat::PULSE_APART_MS };
        if !pulse || self.hop_clock - self.last_pulse_hop < apart {
            return;
        }
        self.pulses += 1;
        self.last_pulse_hop = self.hop_clock;
        self.beat_at = now_ms;
        self.beat_strength = strength;
    }

    /// Moves on by one reading: `strength` is how much it stood out, `candidate` whether that makes it an
    /// onset. Decides whether a beat falls on it.
    fn tick(&mut self, strength: f64, candidate: bool, quiet: bool, now_ms: f64) {
        self.hop_clock += HOP_MS;
        let on_grid = self.grid.step(strength, quiet);
        let full = 0.5 + 0.5 * clamp01(strength / onset::FULL);
        if self.grid.driving() {
            // In a steady tempo the grid says where the beats are; a kick that cannot be made out still counts.
            if on_grid {
                self.count_beat(now_ms, full.max(0.75));
            }
        } else if candidate && self.hop_clock - self.last_beat_hop >= beat::REFRACTORY_MS {
            self.grid.anchor();
            self.count_beat(now_ms, full);
        }
    }

    /// Takes a reading: its running number, then the loudness of everything, of the bass, the low mids,
    /// the mids and the highs. `now_ms` is any steadily running clock, the same one `sample` is asked with.
    pub fn feed(&mut self, frame: &[f64; 6], now_ms: f64) {
        // Counting readings instead of trusting the clock keeps the result the same whether they
        // arrive evenly or in bursts, and whether or not one got lost.
        let seq = frame[0];
        let jump = if self.last_seq < 0.0 { 1.0 } else { (seq - self.last_seq + SEQ_WRAP) % SEQ_WRAP };
        let hops = jump.clamp(1.0, 10.0);
        if jump > 10.0 || now_ms - self.last_feed_at > starve::DEAD_MS {
            self.forget_beat();
        }
        self.last_seq = seq;
        self.last_feed_at = now_ms;
        let ms = hops * HOP_MS;
        self.clock += ms;
        let k = |tau: f64| 1.0 - (-ms / tau).exp();
        let follow = |value: f64, target: f64, [attack, decay]: [f64; 2]| value + (target - value) * k(if target > value { attack } else { decay });
        // Readings that went missing are moments like any other, only without anything known of them.
        let mut missing = 1.0;
        while missing < hops {
            self.tick(0.0, false, false, now_ms);
            missing += 1.0;
        }

        let rms = frame[1];
        let mut x = [0.0; 5];
        let mut bright = 0.0;
        let mut strength = 0.0;
        let mut growth = 0.0;
        let mut candidate = false;
        let mut loudest = f64::INFINITY;
        self.rate *= (-ms / energy::RATE_MS).exp();

        if rms < GATE {
            self.silent_ms += ms;
            self.bass_before = 0.0;
            // Whatever comes after a silence grows out of nothing.
            let nothing = db(self.reference[0].max(gain::FLOOR_RMS)) + onset::FLOOR_DB;
            self.past1 = [nothing; 4];
            self.past2 = self.past1;
        } else {
            let snap = self.silent_ms >= gain::SNAP_AFTER_MS;
            self.silent_ms = 0.0;
            self.audible_ms = if snap { ms } else { self.audible_ms + ms };
            if snap {
                self.level_peak = 1.0;
                self.bass_gone_ms = 0.0;
                self.forget_beat();
            }
            loudest = self.reference[0];
            for i in 0..5 {
                let value = frame[i + 1];
                let before = self.reference[i];
                let next = if snap { value } else { before + (value - before) * k(if value > before { gain::ATTACK_MS } else { gain::RELEASE_MS }) };
                self.reference[i] = next.max(if i == 0 { gain::FLOOR_RMS } else { gain::FLOOR_BAND });
                x[i] = clamp01(1.0 + db(value / self.reference[i]) / gain::RANGE_DB);
            }

            // How much each band grew, in dB. Measured against the overall level, so that it comes out the
            // same at any volume, and with a floor, so that a band coming out of nothing is not a
            // thousandfold growth. The bass is taken over two readings: a low note is too long a wave to
            // be measured in one, and wavers.
            let floor = db(self.reference[0]) + onset::FLOOR_DB;
            let nothing = 10f64.powf(floor / 10.0);
            let mut now = [0.0; 4];
            for i in 0..4 {
                let value = frame[i + 2];
                let power = if i == 0 { (value * value + self.bass_before * self.bass_before) / 2.0 } else { value * value };
                now[i] = 10.0 * (power + nothing).log10();
                if snap {
                    self.past1[i] = floor;
                    self.past2[i] = floor;
                }
                strength += onset::WEIGHTS[i] * (now[i] - self.past1[i].min(self.past2[i]) - onset::DEAD_DB[i]).max(0.0);
                growth += clamp01((now[i] - self.past1[i] - energy::BUSY_DEAD_DB[i]) / 6.0);
            }
            self.bass_before = frame[2];
            self.past2 = self.past1;
            self.past1 = now;
            candidate = strength > onset::LEAST.max(self.onset_mean + onset::ABOVE * self.onset_dev) && strength >= self.onset_before;

            // Music with a lot going on is bright: cymbals, hi-hats, distortion. A quiet passage is not.
            bright = clamp01((db(frame[5] / rms) + 32.0) / 20.0);
        }
        // The averages learn from a reading only after it was judged against them.
        let kw = k(onset::WINDOW_MS);
        self.onset_mean += (strength - self.onset_mean) * kw;
        self.onset_dev += ((strength - self.onset_mean).abs() - self.onset_dev) * kw;
        self.onset_before = strength;

        self.level = follow(self.level, x[0], envelope::LEVEL);
        self.bass = follow(self.bass, x[1], envelope::BASS);
        self.mid = follow(self.mid, (x[2] + x[3]) / 2.0, envelope::MID);
        self.high = follow(self.high, x[4], envelope::HIGH);

        // A gap is a moment of near silence in music that was playing, and that has just ended.
        let quiet = x[0] < drop::GAP_LEVEL;
        if quiet {
            if self.quiet_ms == 0.0 {
                self.loud_before_gap = self.loud_ms;
            }
            self.quiet_ms += ms;
            self.loud_ms = 0.0;
        } else {
            if self.quiet_ms >= drop::GAP_MS && self.loud_before_gap >= drop::GAP_AFTER_MS {
                self.gap_at = self.hop_clock + HOP_MS;
            }
            self.quiet_ms = 0.0;
            self.loud_ms += ms;
        }

        self.tick(strength, candidate, quiet, now_ms);

        // One onset often shows in two readings running; what things were like before it is noted once.
        if candidate && self.hop_clock - self.arm_at > drop::ARMED_MS {
            self.arm_at = self.hop_clock;
            self.arm_strength = 0.5 + 0.5 * clamp01(strength / onset::FULL);
            self.arm_loudest = loudest;
            self.arm_peak = self.level_peak;
            self.arm_bass_gone = self.bass_gone_ms;
        }
        // Up at once, down slowly: single hits with nothing between them keep it up.
        self.level_peak = self.level.max(self.level_peak + (self.level - self.level_peak) * k(drop::LEVEL_FADE_MS));
        self.bass_gone_ms = if x[1] > drop::BASS { 0.0 } else { self.bass_gone_ms + ms };
        let armed = self.hop_clock - self.arm_at <= drop::ARMED_MS && self.hop_clock - self.last_drop_hop >= drop::APART_MS && self.audible_ms >= drop::SETTLE_MS;
        if armed && self.bass > drop::BASS {
            let bass_back = self.arm_bass_gone >= drop::BASS_GONE_MS;
            let louder = self.level > drop::LEVEL_HIGH && self.level - self.arm_peak > drop::LEVEL_JUMP;
            let surge = rms > drop::SURGE * self.arm_loudest;
            let after_gap = self.arm_at - self.gap_at <= drop::GAP_WITHIN_MS && self.arm_at >= self.gap_at && self.arm_strength >= drop::GAP_STRENGTH;
            if bass_back || louder || surge || after_gap {
                self.drops += 1;
                self.last_drop_hop = self.hop_clock;
                // The drop is a beat, and the one the grid goes by from here on.
                self.grid.anchor();
                if self.hop_clock - self.last_beat_hop > drop::ARMED_MS {
                    self.count_beat(now_ms, 1.0);
                }
                // What the energy is made of takes seconds to build up; a drop does not wait for that.
                self.energy = self.energy.max(drop::ENERGY);
                self.rate = self.rate.max(energy::FULL_RATE);
                self.level_average = self.level_average.max(self.level);
                self.brightness = self.brightness.max(bright);
                self.mood = 2;
                self.mood_since = self.clock;
            }
        }

        let ka = k(energy::AVERAGE_MS);
        self.level_average += (self.level - self.level_average) * ka;
        self.brightness += (bright - self.brightness) * ka;
        self.busy += (growth - self.busy) * ka;
        // Whether a beat was found or not, music in which a lot happens is not a quiet passage.
        let going = clamp01(self.rate / energy::FULL_RATE).max(clamp01(((1000.0 / HOP_MS) * self.busy) / energy::FULL_BUSY));
        let target = energy::WEIGHTS[0] * clamp01((self.level_average - 0.45) / 0.45) + energy::WEIGHTS[1] * going + energy::WEIGHTS[2] * self.brightness;
        self.energy += (target - self.energy) * k(if target > self.energy { energy::RISE_MS } else { energy::FALL_MS });
        self.settle_mood();
    }

    /// What the music is doing as of `now_ms`. While no readings come in, this is also what makes time
    /// pass: everything dies away instead of freezing where it stood.
    pub fn sample(&mut self, now_ms: f64) -> Signal {
        let since = now_ms - self.last_feed_at;
        if since > starve::AFTER_MS {
            let dt = (now_ms - self.last_sample_at.max(self.last_feed_at + starve::AFTER_MS)).min(1000.0);
            if dt > 0.0 {
                let fade = (-dt / starve::DECAY_MS).exp();
                self.level *= fade;
                self.bass *= fade;
                self.mid *= fade;
                self.high *= fade;
                let slow = (-dt / starve::ENERGY_DECAY_MS).exp();
                self.energy *= slow;
                self.level_average *= slow;
                self.brightness *= slow;
                self.busy *= slow;
                self.rate *= (-dt / energy::RATE_MS).exp();
                self.clock += dt;
                self.silent_ms += dt;
                self.settle_mood();
            }
        }
        self.last_sample_at = now_ms;
        Signal {
            live: since < starve::DEAD_MS,
            level: self.level,
            bass: self.bass,
            mid: self.mid,
            high: self.high,
            pulse_strength: self.beat_strength,
            pulse_age_ms: now_ms - self.beat_at,
            beats: self.beats,
            pulses: self.pulses,
            tempo: if self.grid.driving() { self.grid.bpm() } else { 0.0 },
            drops: self.drops,
            energy: self.energy,
            mood: self.mood,
        }
    }

    /// A new song begins: whatever tempo the last one had is no guide to this one.
    pub fn new_song(&mut self) {
        self.forget_beat();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Copy, Default)]
    struct Sound {
        bass: f64,
        low_mid: f64,
        mid: f64,
        high: f64,
    }

    fn frame(seq: i64, sound: Sound, gain: f64) -> [f64; 6] {
        let Sound { bass, low_mid, mid, high } = sound;
        let all = (bass * bass + low_mid * low_mid + mid * mid + high * high).sqrt();
        [seq as f64, all * gain, bass * gain, low_mid * gain, mid * gain, high * gain]
    }

    /// A kick drum every `period_ms`, over a steady bed of mids, with this much in the highs.
    fn kicks(period_ms: f64, high: f64) -> impl Fn(f64) -> Sound + Copy {
        move |ms| Sound { bass: 0.02 + 0.3 * (-(ms % period_ms) / 60.0).exp(), mid: 0.03, high, ..Sound::default() }
    }

    fn pad(_ms: f64) -> Sound {
        Sound { low_mid: 0.08, mid: 0.04, high: 0.002, ..Sound::default() }
    }

    fn nothing(_ms: f64) -> Sound {
        Sound::default()
    }

    /// Plays `sound` for `seconds` from `from` ms on, one reading every 20 ms, and says when it ended.
    fn play(stage: &mut Stage, sound: impl Fn(f64) -> Sound, seconds: f64, from: f64, gain: f64) -> f64 {
        let start = (from / 20.0).round() as i64;
        let end = start + (seconds * 50.0).round() as i64;
        for i in start..end {
            stage.feed(&frame(i, sound(i as f64 * 20.0), gain), i as f64 * 20.0);
        }
        end as f64 * 20.0
    }

    fn close(a: f64, b: f64, within: f64) -> bool {
        (a - b).abs() < within
    }

    #[test]
    fn lets_go_of_the_tempo_when_told_a_new_song_begins() {
        let mut stage = Stage::new();
        let end = play(&mut stage, kicks(500.0, 0.03), 12.0, 0.0, 1.0);
        assert!(close(stage.sample(end).tempo, 120.0, 0.5));
        stage.new_song();
        stage.feed(&frame((end / 20.0) as i64, kicks(500.0, 0.0)(end), 1.0), end);
        assert_eq!(stage.sample(end).tempo, 0.0);
    }

    #[test]
    fn stays_dark_in_silence_and_ignores_noise_below_the_gate() {
        let mut stage = Stage::new();
        play(&mut stage, |_| Sound { mid: 1e-5, ..Sound::default() }, 5.0, 0.0, 1.0);
        let s = stage.sample(5000.0);
        assert_eq!((s.level, s.beats, s.mood), (0.0, 0, 0));
    }

    #[test]
    fn reads_the_same_at_any_volume() {
        let mut loud = Stage::new();
        let mut quiet = Stage::new();
        play(&mut loud, kicks(500.0, 0.02), 10.0, 0.0, 1.0);
        play(&mut quiet, kicks(500.0, 0.02), 10.0, 0.0, 0.02);
        let a = loud.sample(10_000.0);
        let b = quiet.sample(10_000.0);
        assert_eq!(b.beats, a.beats);
        assert!(close(b.level, a.level, 5e-6));
        assert!(close(b.energy, a.energy, 5e-6));
    }

    #[test]
    fn finds_the_beats_of_a_steady_kick_drum() {
        let mut stage = Stage::new();
        play(&mut stage, kicks(500.0, 0.0), 10.0, 0.0, 1.0);
        let beats = stage.sample(10_000.0).beats;
        assert!((18..=21).contains(&beats), "{beats}");
    }

    #[test]
    fn never_pulses_more_than_three_times_a_second_however_fast_the_music() {
        let mut stage = Stage::new();
        play(&mut stage, kicks(200.0, 0.0), 10.0, 0.0, 1.0);
        assert!(stage.sample(10_000.0).beats <= 30);
    }

    #[test]
    fn lets_a_beat_flare_up_and_die_away() {
        let mut stage = Stage::new();
        let end = play(&mut stage, kicks(500.0, 0.0), 4.02, 0.0, 1.0);
        let just_after = stage.sample(end).beat();
        assert!(just_after > 0.4, "{just_after}");
        assert!(stage.sample(end + 400.0).beat() < just_after / 4.0);
    }

    #[test]
    fn reads_a_steady_dark_pad_as_calm_and_a_busy_bright_beat_as_full() {
        let mut calm = Stage::new();
        play(&mut calm, pad, 20.0, 0.0, 1.0);
        assert_eq!(calm.sample(20_000.0).mood, 0);

        let mut full = Stage::new();
        play(&mut full, kicks(460.0, 0.06), 20.0, 0.0, 1.0);
        assert_eq!(full.sample(20_000.0).mood, 2);
    }

    #[test]
    fn comes_down_for_a_quiet_passage_and_back_up_after_it_without_flapping() {
        let mut stage = Stage::new();
        let loud = kicks(460.0, 0.06);
        let mut t = 0.0;
        // Twenty seconds each, looking at the mood twice a second.
        let mut section = |stage: &mut Stage, sound: &dyn Fn(f64) -> Sound, gain: f64| -> Vec<u8> {
            let mut moods = Vec::new();
            for i in 0..1000 {
                stage.feed(&frame((t / 20.0) as i64, sound(t), gain), t);
                if i % 25 == 0 {
                    moods.push(stage.sample(t).mood);
                }
                t += 20.0;
            }
            moods
        };
        let rising = |moods: &[u8]| moods.windows(2).all(|pair| pair[1] >= pair[0]);
        let falling = |moods: &[u8]| moods.windows(2).all(|pair| pair[1] <= pair[0]);

        let up = section(&mut stage, &loud, 1.0);
        assert!(rising(&up) && up.last() == Some(&2), "{up:?}");
        let down = section(&mut stage, &pad, 0.18);
        assert!(falling(&down), "{down:?}");
        let again = section(&mut stage, &loud, 1.0);
        // It was calm when the music came back, and is full at the end.
        assert!(rising(&again) && again.first() == Some(&0) && again.last() == Some(&2), "{again:?}");
    }

    #[test]
    fn is_up_within_two_seconds_of_the_music_picking_up() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, pad, 15.0, 0.0, 1.0);
        assert_eq!(stage.sample(t).mood, 0);
        // Getting busier without a bang: the beat fades in over the pad.
        t = play(&mut stage, |ms| Sound { bass: 0.01 + 0.05 * (-(ms % 460.0) / 60.0).exp(), high: 0.03, ..pad(ms) }, 2.0, t, 1.0);
        assert!(stage.sample(t).mood >= 1);
    }

    fn beat(ms: f64) -> Sound {
        kicks(460.0, 0.06)(ms)
    }

    /// The beat without its kick drum, the way a build-up holds it back.
    fn held(ms: f64) -> Sound {
        Sound { bass: 0.004, ..beat(ms) }
    }

    #[test]
    fn finds_no_drop_in_a_beat_that_just_keeps_going() {
        let mut stage = Stage::new();
        let end = play(&mut stage, beat, 40.0, 0.0, 1.0);
        assert_eq!(stage.sample(end).drops, 0);
    }

    #[test]
    fn does_not_take_the_start_of_a_song_for_a_drop() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, nothing, 5.0, 0.0, 1.0);
        t = play(&mut stage, beat, 1.0, t, 1.0);
        assert_eq!(stage.sample(t).drops, 0);
    }

    #[test]
    fn hears_the_bass_come_back_after_a_build_up_and_is_at_full_mood_at_once() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, beat, 12.0, 0.0, 1.0);
        t = play(&mut stage, held, 8.0, t, 1.0);
        assert_eq!(stage.sample(t).drops, 0);
        t = play(&mut stage, beat, 0.3, t, 1.0);
        let after = stage.sample(t);
        assert_eq!((after.drops, after.mood), (1, 2));
        // One drop, not one per beat that follows.
        t = play(&mut stage, beat, 10.0, t, 1.0);
        assert_eq!(stage.sample(t).drops, 1);
    }

    #[test]
    fn hears_a_quiet_passage_end_with_a_bang() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, beat, 12.0, 0.0, 1.0);
        t = play(&mut stage, pad, 10.0, t, 0.2);
        assert_eq!(stage.sample(t).mood, 0);
        t = play(&mut stage, beat, 0.3, t, 1.0);
        let after = stage.sample(t);
        assert_eq!((after.drops, after.mood), (1, 2));
    }

    #[test]
    fn hears_the_beat_hit_again_after_a_short_gap() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, beat, 12.0, 0.0, 1.0);
        t = play(&mut stage, nothing, 0.3, t, 1.0);
        t = play(&mut stage, beat, 0.3, t, 1.0);
        assert_eq!(stage.sample(t).drops, 1);
    }

    #[test]
    fn hears_a_quiet_opening_give_way_to_the_full_song() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, pad, 10.0, 0.0, 0.15);
        assert_eq!(stage.sample(t).drops, 0);
        t = play(&mut stage, beat, 0.3, t, 1.0);
        assert_eq!(stage.sample(t).drops, 1);
    }

    #[test]
    fn does_not_make_a_drop_of_a_soft_song_getting_a_little_louder() {
        let mut stage = Stage::new();
        let mut t = play(&mut stage, pad, 12.0, 0.0, 0.6);
        t = play(&mut stage, pad, 5.0, t, 1.0);
        assert_eq!(stage.sample(t).drops, 0);
    }

    #[test]
    fn gives_the_same_result_whether_readings_arrive_evenly_or_in_bursts() {
        let mut even = Stage::new();
        let mut bursty = Stage::new();
        let sound = kicks(500.0, 0.03);
        for i in 0..500 {
            let reading = frame(i, sound(i as f64 * 20.0), 1.0);
            even.feed(&reading, i as f64 * 20.0);
            // Five readings at once, every 100 ms.
            bursty.feed(&reading, (i / 5) as f64 * 100.0 + 80.0);
        }
        let a = even.sample(10_000.0);
        let b = bursty.sample(10_000.0);
        assert_eq!(b.beats, a.beats);
        assert!(close(b.energy, a.energy, 5e-7));
        assert!(close(b.level, a.level, 5e-7));
    }

    #[test]
    fn lets_everything_die_away_when_the_readings_stop() {
        let mut stage = Stage::new();
        let end = play(&mut stage, kicks(500.0, 0.05), 10.0, 0.0, 1.0);
        let before = stage.sample(end);
        assert!(before.live);
        assert!(before.level > 0.3);
        let mut last = before;
        let mut t = end + 16.0;
        while t <= end + 12_000.0 {
            last = stage.sample(t);
            t += 16.0;
        }
        assert!(!last.live);
        assert!(last.level < 0.01);
        assert!(last.energy < 0.05);
        assert_eq!(last.mood, 0);
    }

    #[test]
    fn counts_a_skipped_reading_as_time_that_passed() {
        let mut whole = Stage::new();
        let mut gappy = Stage::new();
        let sound = kicks(500.0, 0.0);
        for i in 0..500 {
            let reading = frame(i, sound(i as f64 * 20.0), 1.0);
            whole.feed(&reading, i as f64 * 20.0);
            if i % 7 != 3 {
                gappy.feed(&reading, i as f64 * 20.0);
            }
        }
        assert!(gappy.sample(10_000.0).beats.abs_diff(whole.sample(10_000.0).beats) <= 3);
    }
}
