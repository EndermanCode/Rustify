//! What the app keeps from one run to the next, as files in its own data folder: the settings, the
//! library and the lists opened last, what was playing, and the background picture.
//!
//! These used to live in the window's browser storage. That storage is shared with Spotify's page and is
//! wiped whenever the Spotify session is reset, which took the settings with it; and a background
//! picture stored there as text had to be read and parsed in full at every start.

use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

/// What can be kept, and how large each may be. A name that is not here is refused: the names come
/// from a window, and a window does not get to pick files.
const KINDS: [(&str, usize); 5] = [("sound", 1 << 10), ("settings", 64 << 10), ("library", 4 << 20), ("views", 4 << 20), ("player", 1 << 20)];
/// What belongs to the account rather than to the app, and goes when the user logs out.
const OF_ACCOUNT: [&str; 4] = ["library", "views", "player", "sound"];
const BACKGROUND: &str = "background.jpg";
const BACKGROUND_AT_MOST: usize = 32 << 20;

pub struct Store {
    dir: PathBuf,
    /// Two writes of the same file at once would trip over each other's temporary file.
    writing: Mutex<()>,
}

fn refused(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, what.to_string())
}

/// Writes a file so that it is either the old one or the new one, never half of each: a crash or a
/// power cut in the middle of saving must not cost the user their settings.
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut file = fs::File::create(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, path)
}

fn gone(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, writing: Mutex::new(()) }
    }

    fn file(&self, kind: &str) -> io::Result<(PathBuf, usize)> {
        let (name, at_most) = KINDS.iter().find(|(name, _)| *name == kind).ok_or_else(|| refused("nothing of that name is kept"))?;
        Ok((self.dir.join(format!("{name}.json")), *at_most))
    }

    /// What is kept under `kind`, as JSON; `null` if there is nothing, or nothing that can be read.
    pub fn read(&self, kind: &str) -> serde_json::Value {
        self.file(kind)
            .and_then(|(path, _)| fs::read_to_string(path))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(serde_json::Value::Null)
    }

    /// Keeps `json` under `kind`. It has to be JSON, so that what is read back at the next start can be relied on.
    pub fn write(&self, kind: &str, json: &str) -> io::Result<()> {
        let (path, at_most) = self.file(kind)?;
        if json.len() > at_most {
            return Err(refused("too large to keep"));
        }
        serde_json::from_str::<serde::de::IgnoredAny>(json).map_err(|_| refused("not JSON"))?;
        let _one_at_a_time = self.writing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        fs::create_dir_all(&self.dir)?;
        replace(&path, json.as_bytes())
    }

    /// Forgets what was kept of the account, for when the user logs out.
    pub fn forget_account(&self) -> io::Result<()> {
        // Not in the middle of a write, which would put back what is being forgotten.
        let _one_at_a_time = self.writing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for kind in OF_ACCOUNT {
            gone(fs::remove_file(self.file(kind)?.0))?;
        }
        Ok(())
    }

    pub fn has_background(&self) -> bool {
        self.dir.join(BACKGROUND).is_file()
    }

    /// The background picture as it was handed in; empty if there is none.
    pub fn background(&self) -> Vec<u8> {
        fs::read(self.dir.join(BACKGROUND)).unwrap_or_default()
    }

    /// Keeps the picture, or with nothing handed in, takes away the one that is kept.
    pub fn set_background(&self, picture: &[u8]) -> io::Result<()> {
        let path = self.dir.join(BACKGROUND);
        if picture.is_empty() {
            return gone(fs::remove_file(path));
        }
        if picture.len() > BACKGROUND_AT_MOST {
            return Err(refused("too large to keep"));
        }
        let _one_at_a_time = self.writing.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        fs::create_dir_all(&self.dir)?;
        replace(&path, picture)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A store in a folder of its own that does not exist yet, gone again when the test is over.
    struct Scratch(Store);

    impl Scratch {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!("rustify-store-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            Self(Store::new(dir.join("not").join("there").join("yet")))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0.dir.ancestors().nth(3).expect("the folder made above"));
        }
    }

    #[test]
    fn gives_back_what_was_kept() {
        let scratch = Scratch::new();
        let store = &scratch.0;
        assert_eq!(store.read("settings"), serde_json::Value::Null);
        store.write("settings", r#"{"glass":0.5,"clockStyle":"serif"}"#).unwrap();
        assert_eq!(store.read("settings"), json!({"glass": 0.5, "clockStyle": "serif"}));
        store.write("settings", r#"{"glass":1}"#).unwrap();
        assert_eq!(store.read("settings"), json!({"glass": 1}));
        // Nothing of the writing is left lying about.
        assert_eq!(fs::read_dir(&store.dir).unwrap().count(), 1);
    }

    #[test]
    fn keeps_only_what_it_knows_and_only_json() {
        let scratch = Scratch::new();
        let store = &scratch.0;
        assert!(store.write("../settings", "{}").is_err());
        assert!(store.write("background", "{}").is_err());
        assert!(store.write("settings", "{not json").is_err());
        assert!(store.write("settings", &format!("\"{}\"", "x".repeat(70_000))).is_err());
        assert_eq!(store.read("../settings"), serde_json::Value::Null);
        assert!(!store.dir.exists());
    }

    #[test]
    fn reads_a_broken_file_as_nothing() {
        let scratch = Scratch::new();
        let store = &scratch.0;
        fs::create_dir_all(&store.dir).unwrap();
        fs::write(store.dir.join("library.json"), "[{\"uri\":").unwrap();
        assert_eq!(store.read("library"), serde_json::Value::Null);
    }

    #[test]
    fn forgets_the_account_and_keeps_the_settings() {
        let scratch = Scratch::new();
        let store = &scratch.0;
        store.forget_account().unwrap();
        store.write("settings", "{}").unwrap();
        store.write("library", "[1]").unwrap();
        store.write("views", "[]").unwrap();
        store.write("player", "{}").unwrap();
        store.forget_account().unwrap();
        assert_eq!(store.read("library"), serde_json::Value::Null);
        assert_eq!(store.read("views"), serde_json::Value::Null);
        assert_eq!(store.read("player"), serde_json::Value::Null);
        assert_eq!(store.read("settings"), json!({}));
    }

    #[test]
    fn keeps_and_takes_away_the_background() {
        let scratch = Scratch::new();
        let store = &scratch.0;
        assert!(!store.has_background());
        assert!(store.background().is_empty());
        store.set_background(&[]).unwrap();
        store.set_background(&[0xFF, 0xD8, 0xFF, 0x00]).unwrap();
        assert!(store.has_background());
        assert_eq!(store.background(), [0xFF, 0xD8, 0xFF, 0x00]);
        store.set_background(&[]).unwrap();
        assert!(!store.has_background());
    }
}
