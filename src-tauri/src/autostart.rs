//! Starting with Windows: an entry under the user's "Run" key, which Windows goes through at every
//! login. No administrator rights are needed, and removing the entry is all it takes to undo it.

/// What the app is started with at login, so that it comes up in the tray instead of on screen.
pub const HIDDEN_FLAG: &str = "--hidden";

/// Set when the app starts itself anew: that keeps the arguments, but the user is looking at the window.
pub const SHOWN_ENV: &str = "RUSTIFY_SHOWN";

/// Whether this run was started by Windows at login rather than by the user.
pub fn started_hidden() -> bool {
    std::env::args().any(|arg| arg == HIDDEN_FLAG) && std::env::var_os(SHOWN_ENV).is_none()
}

#[cfg(windows)]
mod system {
    use super::HIDDEN_FLAG;
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const NAME: &str = "Rustify";

    fn text(err: std::io::Error) -> String {
        err.to_string()
    }

    /// The command Windows runs: this very program, wherever it is installed.
    fn command() -> Result<String, String> {
        let exe = std::env::current_exe().map_err(text)?;
        Ok(format!("\"{}\" {HIDDEN_FLAG}", exe.display()))
    }

    pub fn enabled() -> bool {
        // An entry left behind by a copy of the app somewhere else does not start this one.
        let stored: Result<String, _> = RegKey::predef(HKEY_CURRENT_USER).open_subkey(RUN_KEY).and_then(|key| key.get_value(NAME));
        matches!((stored, command()), (Ok(stored), Ok(command)) if stored.eq_ignore_ascii_case(&command))
    }

    pub fn set(enabled: bool) -> Result<(), String> {
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN_KEY).map_err(text)?;
        if enabled {
            key.set_value(NAME, &command()?).map_err(text)
        } else {
            match key.delete_value(NAME) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(text(err)),
                _ => Ok(()),
            }
        }
    }
}

#[cfg(not(windows))]
mod system {
    pub fn enabled() -> bool {
        false
    }

    pub fn set(_enabled: bool) -> Result<(), String> {
        Err("starting with the system is only set up for Windows".into())
    }
}

pub use system::{enabled, set};
