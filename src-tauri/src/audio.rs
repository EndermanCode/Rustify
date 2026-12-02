//! Lets the UI follow the music the computer is playing, so that its lights can. The listening and what
//! is made of it are in the `rustify-loopback` crate; only a handful of numbers ever reach the UI.

use rustify_loopback::{Hearing, Signal};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, State, WebviewWindow};

/// What the music is doing, as it is sent to the UI: whether readings are arriving, the level overall
/// and of the bass, the mids and the highs, how strong the latest pulse was, how many beats, pulses and
/// drops there have been, the tempo, the energy and the mood. A plain row of numbers, because there are
/// fifty of them a second.
#[derive(Clone, Serialize)]
pub struct Wire(bool, f32, f32, f32, f32, f32, u32, u32, f32, u32, f32, u8);

impl From<Signal> for Wire {
    fn from(s: Signal) -> Self {
        Self(s.live, s.level as f32, s.bass as f32, s.mid as f32, s.high as f32, s.pulse_strength as f32, s.beats, s.pulses, s.tempo as f32, s.drops, s.energy as f32, s.mood)
    }
}

pub struct Audio {
    /// Tells the listening thread to end. Each start gets its own, so an old thread that is still
    /// winding down cannot be kept alive by a new start.
    stop: Mutex<Option<Arc<AtomicBool>>>,
    /// What was made of the sound so far. It is kept from one stretch of listening to the next.
    hearing: Arc<Mutex<Hearing>>,
    log: PathBuf,
}

impl Audio {
    pub fn new(log: PathBuf) -> Self {
        Self { stop: Mutex::new(None), hearing: Arc::new(Mutex::new(Hearing::new())), log }
    }

    /// Ends the current listening, if any, and puts `next` in its place.
    fn replace(&self, next: Option<Arc<AtomicBool>>) -> Result<(), String> {
        let previous = std::mem::replace(&mut *self.stop.lock().map_err(|e| e.to_string())?, next);
        if let Some(previous) = previous {
            previous.store(true, Ordering::Relaxed);
        }
        Ok(())
    }
}

/// Starts telling `on_signal` what the music is doing: with every reading while there is sound, fifty a
/// second, and for a moment after it stops, while everything dies away.
#[tauri::command]
pub fn audio_start(window: WebviewWindow, audio: State<'_, Audio>, on_signal: Channel<Wire>) -> Result<(), String> {
    crate::own_window(&window)?;
    let stop = Arc::new(AtomicBool::new(false));
    audio.replace(Some(stop.clone()))?;
    let log = audio.log.clone();
    let hearing = audio.hearing.clone();
    std::thread::Builder::new()
        .name("loopback".into())
        .spawn(move || {
            let on_poll = |readings: &[[f32; 6]]| {
                // A thread that was told to stop no longer touches what its successor is working with.
                if stop.load(Ordering::Relaxed) {
                    return false;
                }
                let signal = hearing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).poll(readings);
                // A signal that cannot be delivered means the window is gone, and with it the reason to listen.
                signal.is_none_or(|signal| on_signal.send(signal.into()).is_ok())
            };
            let log = |line: &str| crate::append(&log, &format!("[audio] {line}"));
            if made_up() {
                made_up_music(on_poll);
            } else {
                rustify_loopback::run(&stop, on_poll, log);
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn audio_stop(window: WebviewWindow, audio: State<'_, Audio>) -> Result<(), String> {
    crate::own_window(&window)?;
    audio.replace(None)
}

/// A new song begins: whatever tempo the last one had is no guide to this one.
#[tauri::command]
pub fn audio_new_song(window: WebviewWindow, audio: State<'_, Audio>) -> Result<(), String> {
    crate::own_window(&window)?;
    audio.hearing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).new_song();
    Ok(())
}

/// With the stand-in for Spotify (see `RUSTIFY_ENGINE_FAKE` in lib.rs) there is no music to listen to, so
/// the readings are made up too. Development builds only.
fn made_up() -> bool {
    cfg!(debug_assertions) && std::env::var("RUSTIFY_ENGINE_FAKE").is_ok()
}

/// Readings of a song with a kick drum twice a second, as they would come out of the filters.
fn made_up_music(mut on_poll: impl FnMut(&[[f32; 6]]) -> bool) {
    let hop = std::time::Duration::from_millis(20);
    let started = std::time::Instant::now();
    let mut seq = 0u32;
    loop {
        let since_kick = (seq * 20 % 484) as f32;
        let bass = 0.012 + 0.16 * (-since_kick / 60.0).exp();
        let (low_mid, mid) = (0.02, 0.022);
        let high = 0.006 + 0.03 * (-((since_kick + 242.0) % 242.0) / 30.0).exp();
        let all = (bass * bass + low_mid * low_mid + mid * mid + high * high).sqrt();
        if !on_poll(&[[seq as f32, all, bass, low_mid, mid, high]]) {
            return;
        }
        seq += 1;
        std::thread::sleep((started + hop * seq).saturating_duration_since(std::time::Instant::now()));
    }
}
