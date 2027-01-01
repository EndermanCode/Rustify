# Changes to librespot-connect 0.8.0

A copy of [librespot-connect 0.8.0](https://crates.io/crates/librespot-connect/0.8.0) (MIT, see `LICENSE`).
The original hides the queue, the other devices and the outcome of a command; Rustify shows all three. Every
change is marked with `Rustify:` in the source.

- `SpircNews` and `Spirc::with_observer`: an observer hears every shared state (cluster) and this device's own state.
- `Spirc::run`: runs any command another device could send, here, and says how it went.
- `skip_next` naming a track that is not in the queue ended in an endless loop.
- `play` honours `initially_paused`, and prefers the `uid` of an entry over its `uri`, so that the right one of two
  entries of the same track starts.
