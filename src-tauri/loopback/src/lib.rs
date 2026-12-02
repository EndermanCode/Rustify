//! Measures how loud the sound is that the computer is playing right now, overall and in four frequency
//! bands, fifty times a second. The sound itself never leaves this crate, only those few numbers do.
//!
//! Listening works on Windows only; elsewhere `run` reports that and returns.

mod capture;
pub mod dsp;

pub use capture::run;
