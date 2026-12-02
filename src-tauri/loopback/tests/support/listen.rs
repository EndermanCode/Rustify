//! Plays sound to a stage the way the app would, through the same filters, and notes what the stage
//! made of it.

use rustify_loopback::{
    dsp::Meter,
    stage::{Signal, Stage},
};

pub struct Heard {
    /// When each beat and each pulse was counted, in milliseconds from the start.
    pub beats: Vec<f64>,
    pub pulses: Vec<f64>,
    /// The signal at the end of each second.
    pub seconds: Vec<Signal>,
    pub last: Signal,
}

pub fn listen(samples: &[f32]) -> Heard {
    listen_with(samples, 1.0, |_| false)
}

/// @param gain plays the sound louder or quieter
/// @param lost readings that never arrive, by their number
pub fn listen_with(samples: &[f32], gain: f64, lost: impl Fn(usize) -> bool) -> Heard {
    let mut meter = Meter::new(48_000);
    let mut stage = Stage::new();
    let mut heard = Heard { beats: Vec::new(), pulses: Vec::new(), seconds: Vec::new(), last: stage.sample(0.0) };
    let readings = samples.iter().filter_map(|&x| meter.push((f64::from(x) * gain) as f32));
    for (i, reading) in readings.enumerate() {
        if lost(i) {
            continue;
        }
        let t = (i as f64 + 1.0) * 20.0;
        stage.feed(&reading.map(f64::from), t);
        let now = stage.sample(t);
        if now.beats > heard.last.beats {
            heard.beats.push(t);
        }
        if now.pulses > heard.last.pulses {
            heard.pulses.push(t);
        }
        if i % 50 == 49 {
            heard.seconds.push(now);
        }
        heard.last = now;
    }
    heard
}

/// The gaps between those of `times` that are at or after `from`.
pub fn gaps(times: &[f64], from: f64) -> Vec<f64> {
    let kept: Vec<f64> = times.iter().copied().filter(|&t| t >= from).collect();
    kept.windows(2).map(|pair| pair[1] - pair[0]).collect()
}

pub fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

pub fn spread(values: &[f64]) -> f64 {
    let m = mean(values);
    mean(&values.iter().map(|v| (v - m).powi(2)).collect::<Vec<_>>()).sqrt()
}
