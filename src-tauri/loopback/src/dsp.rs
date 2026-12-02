//! From raw sound to loudness readings. No part of this touches the system, so it runs anywhere.

use std::f32::consts::{FRAC_1_SQRT_2, PI};

/// Readings per second.
pub const RATE: u32 = 50;
/// The running number of a reading starts over at this.
pub const SEQ_WRAP: u32 = 1 << 20;

/// How the sound is laid out in the bytes the system hands over.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Format {
    pub rate: u32,
    pub channels: usize,
    /// Bytes per sample of one channel: 2, 3 or 4.
    pub bytes: usize,
    /// 32-bit floating point rather than integers.
    pub float: bool,
}

impl Format {
    /// Whether `mono` can read this layout.
    pub fn readable(&self) -> bool {
        self.rate >= 8000 && self.channels >= 1 && if self.float { self.bytes == 4 } else { (2..=4).contains(&self.bytes) }
    }

    pub fn frame_bytes(&self) -> usize {
        self.channels * self.bytes
    }
}

/// Reads interleaved little-endian samples and appends the average of all channels to `out`, as -1..1.
/// Bytes that do not make up a whole frame at the end are left out.
pub fn mono(bytes: &[u8], format: &Format, out: &mut Vec<f32>) {
    let scale = 1.0 / format.channels as f32;
    for frame in bytes.chunks_exact(format.frame_bytes()) {
        let mut sum = 0.0;
        for s in frame.chunks_exact(format.bytes) {
            sum += match (format.float, format.bytes) {
                (true, _) => f32::from_le_bytes([s[0], s[1], s[2], s[3]]),
                (false, 2) => i16::from_le_bytes([s[0], s[1]]) as f32 / 32_768.0,
                // The top byte carries the sign; shifted up into an i32 it comes along.
                (false, 3) => i32::from_le_bytes([0, s[0], s[1], s[2]]) as f32 / 2_147_483_648.0,
                (false, _) => i32::from_le_bytes([s[0], s[1], s[2], s[3]]) as f32 / 2_147_483_648.0,
            };
        }
        // A driver handing over nonsense must not poison every reading after it.
        out.push(if sum.is_finite() { sum * scale } else { 0.0 });
    }
}

/// A second-order filter that lets everything below or above a frequency pass.
#[derive(Clone, Copy, Default)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl Biquad {
    fn new(rate: u32, freq: f32, high_pass: bool) -> Self {
        // Kept clear of half the sample rate, where the filter stops making sense.
        let w = 2.0 * PI * freq.min(rate as f32 * 0.45) / rate as f32;
        let (sin, cos) = w.sin_cos();
        let alpha = sin / (2.0 * FRAC_1_SQRT_2);
        let a0 = 1.0 + alpha;
        let (b0, b1) = if high_pass { ((1.0 + cos) / 2.0, -(1.0 + cos)) } else { ((1.0 - cos) / 2.0, 1.0 - cos) };
        Self { b0: b0 / a0, b1: b1 / a0, b2: b0 / a0, a1: -2.0 * cos / a0, a2: (1.0 - alpha) / a0, z1: 0.0, z2: 0.0 }
    }

    fn run(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// Lower and upper edge of each band in Hz: bass, low mids, mids, highs. The highs have no upper edge.
const BANDS: [(f32, f32); 4] = [(30.0, 150.0), (150.0, 600.0), (600.0, 2500.0), (2500.0, f32::INFINITY)];

/// Collects samples and gives a reading whenever a fiftieth of a second is full.
pub struct Meter {
    hop: usize,
    filled: usize,
    seq: u32,
    filters: [(Biquad, Option<Biquad>); 4],
    sums: [f64; 5],
}

impl Meter {
    pub fn new(rate: u32) -> Self {
        Self {
            hop: (rate / RATE).max(1) as usize,
            filled: 0,
            seq: 0,
            filters: BANDS.map(|(low, high)| (Biquad::new(rate, low, true), high.is_finite().then(|| Biquad::new(rate, high, false)))),
            sums: [0.0; 5],
        }
    }

    /// Takes one sample. Every fiftieth of a second this yields a reading: its running number, then the
    /// loudness (RMS, 0..1) of everything, of the bass, the low mids, the mids and the highs.
    pub fn push(&mut self, sample: f32) -> Option<[f32; 6]> {
        self.sums[0] += f64::from(sample * sample);
        for (i, (first, second)) in self.filters.iter_mut().enumerate() {
            let mut y = first.run(sample);
            if let Some(second) = second {
                y = second.run(y);
            }
            self.sums[i + 1] += f64::from(y * y);
        }
        self.filled += 1;
        if self.filled < self.hop {
            return None;
        }
        let rms = self.sums.map(|sum| (sum / self.hop as f64).sqrt() as f32);
        let reading = [self.seq as f32, rms[0], rms[1], rms[2], rms[3], rms[4]];
        self.seq = (self.seq + 1) % SEQ_WRAP;
        self.filled = 0;
        self.sums = [0.0; 5];
        Some(reading)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const F32_STEREO: Format = Format { rate: 48_000, channels: 2, bytes: 4, float: true };

    /// The readings a meter gives for `seconds` of a sine wave.
    fn sine(rate: u32, freq: f32, amplitude: f32, seconds: f32) -> Vec<[f32; 6]> {
        let mut meter = Meter::new(rate);
        (0..(rate as f32 * seconds) as usize).filter_map(|n| meter.push(amplitude * (2.0 * PI * freq * n as f32 / rate as f32).sin())).collect()
    }

    #[test]
    fn reads_float_and_integer_samples() {
        let mut out = Vec::new();
        let bytes: Vec<u8> = [0.5f32, -0.25, 1.0, 1.0].iter().flat_map(|v| v.to_le_bytes()).collect();
        mono(&bytes, &F32_STEREO, &mut out);
        assert_eq!(out, [0.125, 1.0]);

        out.clear();
        let bytes: Vec<u8> = [16_384i16, -16_384, -32_768, -32_768].iter().flat_map(|v| v.to_le_bytes()).collect();
        mono(&bytes, &Format { bytes: 2, float: false, ..F32_STEREO }, &mut out);
        assert_eq!(out, [0.0, -1.0]);

        out.clear();
        // 24 bit: half of full scale, then minus half.
        mono(&[0x00, 0x00, 0x40, 0x00, 0x00, 0xC0], &Format { channels: 1, bytes: 3, float: false, ..F32_STEREO }, &mut out);
        assert_eq!(out, [0.5, -0.5]);

        out.clear();
        let bytes: Vec<u8> = [i32::MIN, 1 << 30].iter().flat_map(|v| v.to_le_bytes()).collect();
        mono(&bytes, &Format { channels: 1, bytes: 4, float: false, ..F32_STEREO }, &mut out);
        assert_eq!(out, [-1.0, 0.5]);
    }

    #[test]
    fn leaves_out_half_a_frame_and_nonsense() {
        let mut out = Vec::new();
        let mut bytes: Vec<u8> = [0.5f32, 0.5, f32::NAN, 0.5].iter().flat_map(|v| v.to_le_bytes()).collect();
        bytes.extend([1, 2, 3]);
        mono(&bytes, &F32_STEREO, &mut out);
        assert_eq!(out, [0.5, 0.0]);
    }

    #[test]
    fn knows_which_layouts_it_can_read() {
        assert!(F32_STEREO.readable());
        assert!(Format { bytes: 3, float: false, ..F32_STEREO }.readable());
        assert!(!Format { bytes: 8, ..F32_STEREO }.readable());
        assert!(!Format { bytes: 1, float: false, ..F32_STEREO }.readable());
        assert!(!Format { channels: 0, ..F32_STEREO }.readable());
    }

    #[test]
    fn gives_fifty_readings_a_second_at_any_rate() {
        for rate in [44_100, 48_000, 96_000, 192_000] {
            let readings = sine(rate, 440.0, 0.5, 2.0);
            assert_eq!(readings.len(), 100, "{rate} Hz");
            assert_eq!(readings[99][0], 99.0);
        }
    }

    #[test]
    fn measures_a_sine_at_its_rms() {
        let last = sine(48_000, 1000.0, 0.5, 1.0)[49];
        assert!((last[1] - 0.5 * FRAC_1_SQRT_2).abs() < 0.005, "{last:?}");
    }

    #[test]
    fn sorts_tones_into_their_bands() {
        for (band, freq) in [(2, 70.0), (3, 300.0), (4, 1200.0), (5, 8000.0)] {
            let last = sine(48_000, freq, 0.5, 1.0)[49];
            for other in 2..6 {
                if other == band {
                    assert!(last[other] > 0.25, "{freq} Hz belongs in band {band}: {last:?}");
                } else {
                    assert!(last[other] < last[band] / 3.0, "{freq} Hz leaks into band {other}: {last:?}");
                }
            }
        }
    }

    #[test]
    fn reads_nothing_from_silence_and_starts_its_count_over() {
        let mut meter = Meter::new(48_000);
        meter.seq = SEQ_WRAP - 1;
        let readings: Vec<_> = (0..1920).filter_map(|_| meter.push(0.0)).collect();
        assert_eq!(readings, [[(SEQ_WRAP - 1) as f32, 0.0, 0.0, 0.0, 0.0, 0.0], [0.0; 6]]);
    }
}
