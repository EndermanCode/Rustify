//! Reads the web player's public scripts. Spotify's GraphQL operations are only known by a hash each,
//! and those are written in there. The web player comes in many pieces, loaded as its pages are opened;
//! the main script lists the others by number, name and hash of their content.

use regex::Regex;
use serde_json::Value;
use std::{collections::HashMap, sync::LazyLock};

pub const PAGE: &str = "https://open.spotify.com/";

static DEFINITION: LazyLock<Regex> = LazyLock::new(|| pattern(r#""([A-Za-z0-9_]+)","(?:query|mutation)","([0-9a-f]{64})""#));
static SOURCE: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?:src|href)=["']?([^"'\s<>]+\.js)["'\s>?]"#));
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| pattern(r"^https://([a-z0-9.-]+)/[A-Za-z0-9._~%/+-]+\.js$"));
/// `{12:"xpui-routes-album",34:"xpui-routes-artist"}`
static TABLE: LazyLock<Regex> = LazyLock::new(|| pattern(r#"\{(?:"?[\w-]+"?:"[^"\\]+",?)+\}"#));
static ENTRY: LazyLock<Regex> = LazyLock::new(|| pattern(r#""?([\w-]+)"?:"([^"\\]+)""#));
static CONTENT_HASH: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[0-9a-f]{8,32}$"));
/// What follows the table of hashes: the lookup in it, and the ending of a script (and not of a style sheet).
static LOOKUP: LazyLock<Regex> = LazyLock::new(|| pattern(r#"^\)?\[\w+\]\s*\+\s*"(?:\.chunk)?\.js""#));
/// What stands between the table of names and that of hashes.
static BETWEEN: LazyLock<Regex> = LazyLock::new(|| pattern(r#"^\)?\[\w+\](?:\s*\|\|\s*\w+)?\)?\s*\+\s*"([.~-])"\s*\+\s*\(?$"#));

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("the pattern is valid")
}

/// A piece of the web player that is loaded when it is needed.
#[derive(Clone, Debug, PartialEq)]
pub struct Chunk {
    pub url: String,
    pub name: String,
}

/// Whether this is a script of the web player, on a host Spotify keeps its scripts on.
pub fn is_script(url: &str) -> bool {
    ADDRESS.captures(url).is_some_and(|found| {
        let host = &found[1];
        host == "open.spotify.com" || [".spotifycdn.com", ".scdn.co"].iter().any(|domain| host.ends_with(domain))
    })
}

/// The scripts a page names, each once.
pub fn in_page(html: &str) -> Vec<String> {
    let mut urls = Vec::new();
    for found in SOURCE.captures_iter(html) {
        let url = match &found[1] {
            url if url.starts_with("//") => format!("https:{url}"),
            path if path.starts_with('/') => format!("https://open.spotify.com{path}"),
            url => url.to_string(),
        };
        if is_script(&url) && !urls.contains(&url) {
            urls.push(url);
        }
    }
    urls
}

/// The operations a script defines: name and hash.
pub fn operations(script: &str) -> impl Iterator<Item = (String, String)> + '_ {
    DEFINITION.captures_iter(script).map(|found| (found[1].to_string(), found[2].to_string()))
}

/// The further pieces a script knows how to load. They lie next to it.
pub fn chunks(script: &str, url: &str) -> Vec<Chunk> {
    let Some((folder, _)) = url.rsplit_once('/') else { return Vec::new() };
    let tables: Vec<_> = TABLE.find_iter(script).collect();
    let read = |text: &str| ENTRY.captures_iter(text).map(|entry| (entry[1].to_string(), entry[2].to_string())).collect::<HashMap<_, _>>();
    for (at, table) in tables.iter().enumerate() {
        if !LOOKUP.is_match(&script[table.end()..]) {
            continue;
        }
        let hashes = read(table.as_str());
        if !hashes.values().all(|hash| CONTENT_HASH.is_match(hash)) {
            continue;
        }
        let before = at.checked_sub(1).map(|at| tables[at]);
        let between = before.and_then(|names| BETWEEN.captures(&script[names.end()..table.start()]));
        let names = before.filter(|_| between.is_some()).map(|names| read(names.as_str())).unwrap_or_default();
        let joint = between.map_or(".".into(), |found| found[1].to_string());
        let mut found: Vec<_> = hashes
            .into_iter()
            .map(|(id, hash)| {
                // A round number may be written short, 1e3 for 1000.
                let plain = id.parse::<f64>().map_or_else(|_| id.clone(), |number| number.to_string());
                let name = names.get(&id).cloned().unwrap_or(plain);
                Chunk { url: format!("{folder}/{name}{joint}{hash}.js"), name }
            })
            .filter(|chunk| is_script(&chunk.url))
            .collect();
        found.sort_by(|a, b| a.name.cmp(&b.name));
        return found;
    }
    Vec::new()
}

/// Words in the names of the pieces an operation is likely to be found in.
fn words(operation: &str) -> &'static [&'static str] {
    match operation {
        "searchTopResultsList" | "searchTracks" => &["search"],
        "fetchPlaylist" | "addToPlaylist" | "removeFromPlaylist" => &["playlist"],
        "getAlbum" => &["album"],
        "queryArtistOverview" => &["artist"],
        "canvas" => &["canvas", "now-playing", "npv"],
        _ => &["library", "collection"],
    }
}

/// How late a piece is to be looked at in the search for an operation; the smaller, the earlier.
pub fn lateness(chunk: &Chunk, operation: &str) -> u8 {
    let name = chunk.name.to_ascii_lowercase();
    if words(operation).iter().any(|word| name.contains(word)) {
        0
    } else if name.contains("routes") {
        1
    } else if name.contains("vendor") || name.contains("i18n") || name.contains("locale") {
        3
    } else {
        2
    }
}

/// The operations kept from an earlier start; anything that does not look like one is left out.
pub fn kept(text: &str) -> HashMap<String, String> {
    let known: HashMap<String, Value> = serde_json::from_str(text).unwrap_or_default();
    let valid = |hash: &str| hash.len() == 64 && hash.bytes().all(|char| char.is_ascii_hexdigit());
    known.into_iter().filter_map(|(name, hash)| Some((name, hash.as_str().filter(|hash| valid(hash))?.to_string()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::testing::HASH;

    const MAIN: &str = "https://open.spotifycdn.com/cdn/build/web-player/web-player.0a1b2c3d.js";

    #[test]
    fn finds_the_scripts_of_the_page_on_spotifys_hosts_only() {
        let html = format!(
            r#"<link rel="preload" href="{MAIN}" as="script"><script defer src="{MAIN}"></script><script src='/static/a.js'></script>
            <script src="//open.scdn.co/b.js"></script><script src="https://evilspotifycdn.com/x.js"></script>
            <script src="https://open.spotifycdn.com.evil.org/x.js"></script><script src="http://open.spotifycdn.com/x.js"></script>
            <script src="https://api.spotify.com/x.js"></script><script src="https://open.spotifycdn.com@evil.org/x.js"></script><img src="x.png">"#
        );
        assert_eq!(in_page(&html), [MAIN, "https://open.spotify.com/static/a.js", "https://open.scdn.co/b.js"]);
    }

    #[test]
    fn reads_operations() {
        let script = format!(r#"a=new x.l("searchTracks","query","{HASH}",null),b=new x.l("addToLibrary","mutation","{HASH}",null),c=("x","query","short")"#);
        let names: Vec<_> = operations(&script).map(|(name, _)| name).collect();
        assert_eq!(names, ["searchTracks", "addToLibrary"]);
    }

    #[test]
    fn reads_the_list_of_pieces() {
        let script = r#"l.u=e=>""+({12:"xpui-routes-album",34:"xpui-routes-search"}[e]||e)+"."+{12:"0123abcd",34:"deadbeef",5e3:"00000000"}[e]+".js",l.miniCssF=e=>({12:"xpui-routes-album"}[e]||e)+"."+{12:"11111111"}[e]+".css""#;
        let found = chunks(script, MAIN);
        let urls: Vec<_> = found.iter().map(|chunk| chunk.url.trim_start_matches("https://open.spotifycdn.com/cdn/build/web-player/")).collect();
        assert_eq!(urls, ["5000.00000000.js", "xpui-routes-album.0123abcd.js", "xpui-routes-search.deadbeef.js"]);
        // With the tables in brackets, as the web player has them today.
        let script = r#"u.u=e=>""+(({1328:"xpui-pip-mini-player",4406:"xpui-routes-search"})[e]||e)+"."+({1328:"8b388c21",4406:"57c7d794"})[e]+".js",u.miniCssF=e=>""+(({1328:"xpui-pip-mini-player"})[e]||e)+"."+({1328:"3b73b3ec"})[e]+".css""#;
        let names: Vec<_> = chunks(script, MAIN).into_iter().map(|chunk| chunk.url.rsplit('/').next().unwrap().to_string()).collect();
        assert_eq!(names, ["xpui-pip-mini-player.8b388c21.js", "xpui-routes-search.57c7d794.js"]);
        assert_eq!(chunks(r#"x={a:"b"}"#, MAIN), []);
        // Names cannot lead anywhere else.
        assert_eq!(chunks(r#"({1:"https://evil.org/x?"}[e]||e)+"."+{1:"0123abcd"}[e]+".js""#, MAIN), []);
    }

    #[test]
    fn looks_first_where_an_operation_is_likely_to_be() {
        let chunk = |name: &str| Chunk { url: String::new(), name: name.into() };
        let order = ["xpui-routes-search", "xpui-routes-album", "77", "vendor~x"].map(|name| lateness(&chunk(name), "searchTracks"));
        assert_eq!(order, [0, 1, 2, 3]);
    }

    #[test]
    fn takes_nothing_from_a_broken_cache() {
        assert!(kept("no json").is_empty());
        assert_eq!(kept(&format!(r#"{{"a":"{HASH}","b":"x","c":5}}"#)).len(), 1);
    }
}
