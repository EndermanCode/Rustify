# Changes to librespot-connect 0.8.0

A copy of [librespot-connect 0.8.0](https://crates.io/crates/librespot-connect/0.8.0) (MIT, see `LICENSE`).
The original hides the queue, the other devices and the outcome of a command; Rustify shows all three. Every
change is marked with `Rustify:` in the source.

- `SpircNews` and `Spirc::with_observer`: an observer hears every shared state (cluster) and this device's own state.
- `Spirc::run`: runs any command another device could send, here, and says how it went.
- `ConnectConfig::silent` and `Spirc::silence`: take part without being a device that can play, for when Spotify's own
  player makes the sound.
- `play` honours `initially_paused`, and prefers the `uid` of an entry over its `uri`, so that the right one of two
  entries of the same track starts.

Bugs of the original that are fixed here, each with a test in `src/spirc.rs` unless it needs Spotify:

- `skip_next` naming a track that is not in the queue emptied the queue, and with repeat on looped for ever. It now goes
  to the entry named (`ConnectState::skip_to`), keeps what the user queued, and refuses without touching anything if
  there is no such entry.
- `play` threw the old list away before it had the new one. A list that could not be loaded therefore ended the playback
  and left this device the active one with nothing to play.
- `play` of an entry whose `uid` is unknown started the list at its beginning. It now looks for the `uri`, on later pages
  of the list as well, and plays the track asked for even if the list does not have it.
- A list that failed to load once was never asked for again (`ContextResolver::add` compared the time the wrong way
  round).
- Tracks that cannot be loaded were skipped without end, each asking for another key. Playback now stops after two
  refused keys or ten tracks gone in a row and says so (`SpircNews::Halted`).
- The end of a track, reported twice, skipped two tracks. A track that starts over is loaded anew: the rewind the player
  does instead ends the whole process if it fails.
- Without a network `Shutdown` failed on its goodbye and the task ran on; the device stayed active in its own eyes.
- A shared state from before this device took over made it give up again at once.
- "Back" on the first track stopped the playback.
- Shuffle and repeat failed while a queued track played, and could jump to another entry of the same track.
- The volume could only be set while this device is the active one.
