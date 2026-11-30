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
    draft: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    browser_download_url: String,
}

/// Major, minor, patch and where the version stands among those with the same three numbers: a dev
/// release `-dev.N` is `(0, N)`, the stable release is `(1, 0)` and so newer than all its dev releases.
type Version = (u64, u64, u64, (u8, u64));

fn number(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

/// `1.2.3` or `1.2.3-dev.4`, with or without a leading `v`; anything else is not a version of this app.
pub fn parse(text: &str) -> Option<Version> {
    let text = text.strip_prefix('v').unwrap_or(text);
    let (core, stage) = match text.split_once('-') {
        Some((core, dev)) => (core, (0, number(dev.strip_prefix("dev.")?)?)),
        None => (text, (1, 0)),
    };
    let mut parts = core.split('.').map(number);
    let version = (parts.next()??, parts.next()??, parts.next()??, stage);
    parts.next().is_none().then_some(version)
}

pub fn format(version: Version) -> String {
    let (major, minor, patch, stage) = version;
    match stage {
        (0, dev) => format!("{major}.{minor}.{patch}-dev.{dev}"),
        _ => format!("{major}.{minor}.{patch}"),
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(15)).timeout_read(Duration::from_secs(30)).user_agent("Rustify").build()
}

fn release<T: serde::de::DeserializeOwned>(path: &str) -> Result<T, String> {
    agent()
        .get(&format!("{RELEASES}{path}"))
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
/// With `dev`, dev releases (GitHub's pre-releases) count as well as the stable ones.
pub fn newer_than(current: &str, dev: bool) -> Result<Option<String>, String> {
    let current = parse(current).ok_or("unknown own version")?;
    let candidates: Vec<Release> = if dev {
        // GitHub lists the newest first; the newest version is certainly among these.
        release("?per_page=30")?
    } else {
        // "Latest" never is a pre-release.
        vec![release("/latest")?]
    };
    let newest = candidates
        .iter()
        .filter(|release| !release.draft && setup_of(release).is_some())
        .filter_map(|release| parse(&release.tag_name))
        // Whoever is on a dev release and looks at the stable channel is not moved back.
        .filter(|version| dev || version.3 .0 == 1)
        .max();
    Ok(newest.filter(|version| *version > current).map(format))
}

/// Downloads the setup of `version` and returns where it was put. Older versions are refused.
pub fn download(version: &str, current: &str) -> Result<PathBuf, String> {
    let wanted = parse(version).ok_or("not a version")?;
    if Some(wanted) <= parse(current) {
        return Err("Diese Version ist nicht neuer als die installierte.".into());
    }
    let name = format(wanted);
    let release: Release = release(&format!("/tags/v{name}"))?;
    let asset = setup_of(&release).ok_or("Zu dieser Version gibt es kein Setup.")?;

    let dir = std::env::temp_dir().join("Rustify-Update");
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    // The name is fixed, so nothing in the release can choose where the file goes.
    let path = dir.join(format!("Rustify_{name}{SETUP_SUFFIX}"));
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
    use super::{format, parse};

    #[test]
    fn versions() {
        assert_eq!(parse("v0.2.10"), Some((0, 2, 10, (1, 0))));
        assert_eq!(parse("1.0.0-dev.7"), Some((1, 0, 0, (0, 7))));
        assert!(parse("0.2.10") > parse("0.2.9"));
        // Dev releases count up, and the stable release they lead to is newer than all of them.
        assert!(parse("0.2.5-dev.10") > parse("0.2.5-dev.9"));
        assert!(parse("0.2.5") > parse("0.2.5-dev.10"));
        assert!(parse("0.2.5-dev.1") > parse("0.2.4"));
        for text in ["0.2.10", "1.0.0-dev.7"] {
            assert_eq!(parse(text).map(format).as_deref(), Some(text));
        }
        for bad in ["", "1.2", "1.2.3.4", "1.2.x", "1..3", "+1.2.3", "../1.2.3", "1.2.3-dev", "1.2.3-dev.", "1.2.3-beta.1", "1.2.3-dev.1.2"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }
}
