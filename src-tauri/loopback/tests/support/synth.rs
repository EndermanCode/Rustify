//! Made-up music as actual sound, close enough to the real thing in the ways that matter to a beat
//! detector. Everything is repeatable; the noise comes from a fixed sequence.

use std::f64::consts::PI;

pub const SAMPLE_RATE: f64 = 48_000.0;

/// Where the first beat falls, so that beats do not happen to line up with the edges of the readings.
const START: f64 = 0.007;

/// Noise that is the same on every run.
struct Noise(u32);

impl Noise {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(self.0) / 2_147_483_648.0 - 1.0
    }
}

/// Seconds since the latest of something that happens every `period` seconds, first at `first`; negative before that.
fn since(t: f64, period: f64, first: f64) -> f64 {
    if t < first {
        -1.0
    } else {
        (t - first) % period
    }
}

fn render(seconds: f64, mut voice: impl FnMut(f64) -> f64) -> Vec<f32> {
    (0..(seconds * SAMPLE_RATE).round() as usize).map(|n| voice(n as f64 / SAMPLE_RATE) as f32).collect()
}

/// One piece after the other.
pub fn sequence(parts: &[Vec<f32>]) -> Vec<f32> {
    parts.concat()
}

pub fn silence(seconds: f64) -> Vec<f32> {
    vec![0.0; (seconds * SAMPLE_RATE).round() as usize]
}

#[derive(Clone, Copy, Default)]
pub struct Wall {
    /// Fizz on top of the kick and a ride cymbal throughout.
    pub bright: bool,
    /// A loud lead synth and noise over everything, burying the kick.
    pub masked: bool,
    /// A kick with hardly any attack: little pitch sweep, no click.
    pub soft: bool,
}

/// Hardtekk: a distorted kick on every beat whose tail lasts until the next one, so that the bass never
/// lets up, and a hi-hat between the beats.
pub fn wall(bpm: f64, seconds: f64) -> Vec<f32> {
    wall_with(bpm, seconds, Wall::default())
}

pub fn wall_with(bpm: f64, seconds: f64, Wall { bright, masked, soft }: Wall) -> Vec<f32> {
    let period = 60.0 / bpm;
    let mut noise = Noise(1);
    let mut phase = 0.0f64;
    let mut last = 0.0;
    let mut saw = 0.0f64;
    render(seconds, |t| {
        let k = since(t, period, START);
        let white = noise.next();
        let hiss = white - last;
        last = white;
        let mut kick = 0.0;
        if k >= 0.0 {
            if k < 1.0 / SAMPLE_RATE {
                phase = 0.0;
            }
            phase += (2.0 * PI * (52.0 + (if soft { 60.0 } else { 330.0 }) * (-k / 0.018).exp())) / SAMPLE_RATE;
            kick = (8.0 * (-k / 0.6).exp() * phase.sin()).tanh() + if !soft && k < 0.003 { 0.6 * white } else { 0.0 };
        }
        let h = since(t, period, START + period / 2.0);
        let mut sum = 0.8 * kick + if h >= 0.0 { 0.25 * hiss * (-h / 0.025).exp() } else { 0.0 };
        if bright {
            sum += 0.15 * hiss * phase.sin().abs() + 0.03 * hiss;
        }
        if masked {
            saw = (saw + (700.0 + 200.0 * (2.0 * PI * 0.3 * t).sin()) / SAMPLE_RATE) % 1.0;
            sum += 0.6 * (2.0 * saw - 1.0) + 0.15 * white;
        }
        0.7 * (1.2 * sum).tanh()
    })
}

/// House: a round kick on every beat, a hat and a bass note between the beats, a clap on two and four, chords.
pub fn house(bpm: f64, seconds: f64) -> Vec<f32> {
    let period = 60.0 / bpm;
    let mut noise = Noise(7);
    let mut phase = 0.0f64;
    let mut last = 0.0;
    render(seconds, |t| {
        let k = since(t, period, START);
        let white = noise.next();
        let hiss = white - last;
        last = white;
        let mut sum = 0.0;
        if k >= 0.0 {
            if k < 1.0 / SAMPLE_RATE {
                phase = 0.0;
            }
            phase += (2.0 * PI * (48.0 + 110.0 * (-k / 0.03).exp())) / SAMPLE_RATE;
            sum += 0.9 * (-k / 0.12).exp() * phase.sin();
        }
        let off = since(t, period, START + period / 2.0);
        if off >= 0.0 {
            sum += 0.18 * hiss * (-off / 0.03).exp() + 0.35 * (-off / 0.15).exp() * (2.0 * PI * 55.0 * off).sin();
        }
        let clap = since(t, 2.0 * period, START + period);
        if clap >= 0.0 {
            sum += 0.3 * white * (-clap / 0.06).exp();
        }
        for f in [220.0, 277.2, 329.6] {
            sum += 0.05 * (2.0 * PI * f * t).sin();
        }
        0.8 * sum.tanh()
    })
}

/// A breakbeat: kicks on one and the "and" of three, snares on two and four, hats on every eighth, a growling bass.
pub fn breakbeat(bpm: f64, seconds: f64) -> Vec<f32> {
    let period = 60.0 / bpm;
    let bar = 4.0 * period;
    let mut noise = Noise(3);
    let mut last = 0.0;
    let kick_at = |k: f64| if k < 0.0 { 0.0 } else { 0.9 * (-k / 0.1).exp() * (2.0 * PI * (50.0 * k + (110.0 * 0.03) * (1.0 - (-k / 0.03).exp()))).sin() };
    render(seconds, |t| {
        let white = noise.next();
        let hiss = white - last;
        last = white;
        let mut sum = kick_at(since(t, bar, START)) + kick_at(since(t, bar, START + 2.5 * period));
        let snare = since(t, 2.0 * period, START + period);
        if snare >= 0.0 {
            sum += (-snare / 0.07).exp() * (0.5 * white + 0.3 * (2.0 * PI * 200.0 * snare).sin());
        }
        let hat = since(t, period / 2.0, START);
        if hat >= 0.0 {
            sum += 0.12 * hiss * (-hat / 0.02).exp();
        }
        sum += 0.3 * (3.0 * (2.0 * PI * 55.0 * t).sin() + (2.0 * PI * 55.55 * t).sin()).tanh();
        0.8 * sum.tanh()
    })
}

/// Held chords with slightly detuned notes, which swell and fade against each other but have no beat.
pub fn pad(seconds: f64) -> Vec<f32> {
    let notes = [130.8, 164.8, 196.0, 261.6, 329.6, 392.0, 131.5, 197.0];
    render(seconds, |t| {
        let mut sum = 0.0;
        for f in notes {
            sum += (2.0 * PI * f * t).sin() + 0.3 * (4.0 * PI * f * t).sin() + 0.1 * (6.0 * PI * f * t).sin();
        }
        0.04 * sum
    })
}

/// Rumbling noise: sound without any pattern in it.
pub fn rumble(seconds: f64) -> Vec<f32> {
    let mut noise = Noise(11);
    let mut low = 0.0;
    render(seconds, |_| {
        low += 0.1 * (noise.next() - low);
        0.4 * low
    })
}

/// Kicks at irregular moments, 0.3 to 0.9 seconds apart: hits, but no tempo.
pub fn scattered(seconds: f64) -> Vec<f32> {
    let mut random = Noise(5);
    let mut next = START;
    let mut hit = -1.0;
    render(seconds, |t| {
        if t >= next {
            hit = t;
            next = t + 0.3 + 0.3 * (random.next() + 1.0);
        }
        let k = if hit < 0.0 { -1.0 } else { t - hit };
        if k < 0.0 {
            0.0
        } else {
            0.9 * (-k / 0.12).exp() * (2.0 * PI * (48.0 * k + 110.0 * 0.03 * (1.0 - (-k / 0.03).exp()))).sin()
        }
    })
}
