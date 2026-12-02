//! Listens to what the computer is playing and says what the music is doing: how loud it is, where the
//! beats fall, how much is going on. The sound itself never leaves this crate, only those few numbers do.
//!
//! `capture` reads the sound (on Windows only; elsewhere `run` reports that and returns), `dsp` measures
//! its loudness in four frequency bands fifty times a second, `stage` and `tempo` make beats, drops and
//! a mood of that, and `hearing` ties them together for the thread that listens.

mod capture;
pub mod dsp;
mod hearing;
pub mod stage;
mod tempo;

pub use capture::run;
pub use hearing::Hearing;
pub use stage::Signal;
