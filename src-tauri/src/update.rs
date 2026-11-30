//! Looks for a newer release of the app on GitHub and installs it. The UI asks the user first; once they
//! agree, the setup is downloaded and run without showing itself, and it starts the new version.

use serde::Deserialize;
use std::{fs::File, io, path::PathBuf, time::Duration};

const RELEASES: &str = "https://api.github.com/repos/EndermanCode/Rustify/releases";
/// Setups are only ever taken from the releases of this repository.
const DOWNLOADS: &str = "https://github.com/EndermanCode/Rustify/releases/download/";
const SETUP_SUFFIX: &str = "-setup.exe";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    browser_download_url: String,
}

type Version = (u64, u64, u64);

/// `1.2.3` or `v1.2.3`; anything else is not a version of this app.
pub fn parse(text: &str) -> Option<Version> {
    let mut parts = text.strip_prefix('v').unwrap_or(text).split('.').map(|part| {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        part.parse::<u64>().ok()
    });
    let version = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(version)
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(15)).timeout_read(Duration::from_secs(30)).user_agent("Rustify").build()
}

fn release(path: &str) -> Result<Release, String> {
    agent()
        .get(&format!("{RELEASES}/{path}"))
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|err| err.to_string())?
        .into_json()
        .map_err(|err| err.to_string())
}

fn setup_of(release: &Release) -> Option<&Asset> {
    release.assets.iter().find(|asset| asset.name.ends_with(SETUP_SUFFIX) && asset.browser_download_url.starts_with(DOWNLOADS))
}

/// The version of the newest release, if it is newer than `current` and comes with a setup.
pub fn newer_than(current: &str) -> Result<Option<String>, String> {
    let current = parse(current).ok_or("unknown own version")?;
    let latest = release("latest")?;
    Ok(match parse(&latest.tag_name) {
        Some(version) if version > current && setup_of(&latest).is_some() => Some(format!("{}.{}.{}", version.0, version.1, version.2)),
        _ => None,
    })
}

/// Downloads the setup of `version` and returns where it was put. Older versions are refused.
pub fn download(version: &str, current: &str) -> Result<PathBuf, String> {
    let wanted = parse(version).ok_or("not a version")?;
    if Some(wanted) <= parse(current) {
        return Err("Diese Version ist nicht neuer als die installierte.".into());
    }
    let release = release(&format!("tags/v{}.{}.{}", wanted.0, wanted.1, wanted.2))?;
    let asset = setup_of(&release).ok_or("Zu dieser Version gibt es kein Setup.")?;

    let dir = std::env::temp_dir().join("Rustify-Update");
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    // The name is fixed, so nothing in the release can choose where the file goes.
    let path = dir.join(format!("Rustify_{}.{}.{}{SETUP_SUFFIX}", wanted.0, wanted.1, wanted.2));
    let response = agent().get(&asset.browser_download_url).call().map_err(|err| err.to_string())?;
    let mut file = File::create(&path).map_err(|err| err.to_string())?;
    let written = io::copy(&mut response.into_reader(), &mut file).map_err(|err| err.to_string())?;
    drop(file);
    if written != asset.size {
        let _ = std::fs::remove_file(&path);
        return Err("Das Update wurde nicht vollständig geladen.".into());
    }
    Ok(path)
}

/// Starts the setup: silent, as an update of the installed app, and starting the app again when done.
pub fn run_setup(path: &PathBuf) -> Result<(), String> {
    std::process::Command::new(path).args(["/S", "/UPDATE", "/R"]).spawn().map(|_| ()).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn versions() {
        assert_eq!(parse("v0.2.10"), Some((0, 2, 10)));
        assert_eq!(parse("1.0.0"), Some((1, 0, 0)));
        assert!(parse("0.2.10") > parse("0.2.9"));
        for bad in ["", "1.2", "1.2.3.4", "1.2.x", "1..3", "+1.2.3", "../1.2.3"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }
}
