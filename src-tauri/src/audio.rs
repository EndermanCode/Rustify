//! Lets the UI listen to what the computer is playing, so that its lights can follow the music. The
//! listening itself is in the `rustify-loopback` crate; only loudness readings ever reach the UI.

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, State, WebviewWindow};

pub struct Audio {
    /// Tells the listening thread to end. Each start gets its own, so an old thread that is still
    /// winding down cannot be kept alive by a new start.
    stop: Mutex<Option<Arc<AtomicBool>>>,
    log: PathBuf,
}

impl Audio {
    pub fn new(log: PathBuf) -> Self {
        Self { stop: Mutex::new(None), log }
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

/// Starts sending loudness readings to `on_frame`, fifty a second while there is sound: a running
/// number, then the loudness of everything, the bass, the low mids, the mids and the highs.
#[tauri::command]
pub fn audio_start(window: WebviewWindow, audio: State<'_, Audio>, on_frame: Channel<[f32; 6]>) -> Result<(), String> {
    crate::own_window(&window)?;
    let stop = Arc::new(AtomicBool::new(false));
    audio.replace(Some(stop.clone()))?;
    let log = audio.log.clone();
    std::thread::Builder::new()
        .name("loopback".into())
        .spawn(move || {
            // A reading that cannot be delivered means the window is gone, and with it the reason to listen.
            rustify_loopback::run(&stop, |reading| on_frame.send(reading).is_ok(), |line| crate::append(&log, &format!("[audio] {line}")));
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn audio_stop(window: WebviewWindow, audio: State<'_, Audio>) -> Result<(), String> {
    crate::own_window(&window)?;
    audio.replace(None)
}
