# Changes to librespot-core 0.8.0

A copy of [librespot-core 0.8.0](https://crates.io/crates/librespot-core/0.8.0) (MIT, see `LICENSE`), used in place of
the published one through `[patch.crates-io]` in `src-tauri/Cargo.toml`. Every change is marked with `Rustify:` in the
source.

- `Session::check_catalogue` ended the whole process (`exit(1)`) when the account is not a Premium one. It now ends the
  session and notes why; `Session::lacks_premium` tells. Premium is required as before: the session is invalid from then
  on and the engine forgets the login.
- `AudioKeyManager::refused` counts the keys in a row Spotify did not give out, which is how a block of the whole
  session shows.
- `AuthenticationError` is public, to tell a login that was refused from trouble on the way.
- `build.rs` names the commit the published crate was made from instead of asking git, which would name Rustify's.
- `tests/connect.rs`, which needs Spotify, is left out.
