//! Follows a short link to where it leads. Invitations into a Jam are usually passed on as short links
//! (`spotify.link/…`); which Jam one invites into only shows in the address it leads to.
//!
//! This is a plain request, as a browser following the link would make it, and carries nothing of the
//! Spotify session. Only Spotify's own short links are followed, and only an invitation is taken from
//! the answer.

use std::{io::Read, time::Duration};

const SHORT_HOSTS: [&str; 2] = ["spotify.link", "spotify.app.link"];
/// No more than this is read of a page that has to be searched for the invitation.
const PAGE_AT_MOST: u64 = 512 * 1024;

/// A short link of Spotify's, and nothing else: no other host, no port, no login, nothing but https.
fn is_short_link(link: &str) -> bool {
    let Some(rest) = link.strip_prefix("https://") else { return false };
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    SHORT_HOSTS.contains(&host) && !path.is_empty() && path.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'/' | b'.'))
}

/// The token of the Jam that `text` (an address, or a page that sends the browser on) invites into.
fn invitation_in(text: &str) -> Option<&str> {
    // In a page the address may be written with its slashes escaped, as scripts and JSON do.
    ["socialsession/", "socialsession\\/", "socialsession%2F", "socialsession:", "socialsession%3A"].iter().find_map(|mark| {
        // All of them, not just the first: a page's scripts may name the path without naming a Jam.
        text.match_indices(mark).find_map(|(at, _)| {
            let after = &text[at + mark.len()..];
            let end = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')).unwrap_or(after.len());
            (end >= 6).then(|| &after[..end])
        })
    })
}

/// As much of a page as is read of it.
fn page_text(page: impl Read) -> String {
    let mut bytes = Vec::new();
    // Should the connection break off, what has arrived until then may do.
    let _ = page.take(PAGE_AT_MOST).read_to_end(&mut bytes);
    // Cut off in the middle of a letter, or not quite text in the first place: what matters is plain ASCII.
    String::from_utf8_lossy(&bytes).into_owned()
}

/// The token of the Jam a short link invites into.
pub fn jam_token(link: &str) -> Result<String, String> {
    if !is_short_link(link) {
        return Err("Das ist kein Kurzlink von Spotify.".into());
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(15))
        .redirects(8)
        // A desktop browser is sent on to the web address; a phone would be sent to the app.
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")
        .build();
    let response = agent.get(link).call().map_err(|_| "Der Link konnte nicht geöffnet werden. Besteht eine Internetverbindung?".to_string())?;
    if let Some(token) = invitation_in(response.get_url()) {
        return Ok(token.to_string());
    }
    invitation_in(&page_text(response.into_reader())).map(str::to_string).ok_or_else(|| "Dieser Link führt in keinen Jam.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_only_spotifys_short_links() {
        assert!(is_short_link("https://spotify.link/AbC123xyz"));
        assert!(is_short_link("https://spotify.app.link/a/b-c_d"));
        for other in [
            "http://spotify.link/AbC",
            "https://spotify.link",
            "https://spotify.link/",
            "https://spotify.link.evil.example/AbC",
            "https://evil.example/spotify.link/AbC",
            "https://user@spotify.link/AbC",
            "https://spotify.link:8443/AbC",
            "https://spotify.link/AbC?next=https://evil.example",
            "https://open.spotify.com/socialsession/abcdef",
            "file:///etc/passwd",
        ] {
            assert!(!is_short_link(other), "{other}");
        }
    }

    #[test]
    fn finds_the_invitation_in_an_address_or_a_page() {
        assert_eq!(invitation_in("https://open.spotify.com/socialsession/Tok3nTok3n?si=1&utm=x"), Some("Tok3nTok3n"));
        assert_eq!(invitation_in("https://open.spotify.com/intl-de/socialsession/Tok3n_Tok-3n"), Some("Tok3n_Tok-3n"));
        assert_eq!(invitation_in(r#"<script>location="https:\/\/open.spotify.com\/socialsession\/Tok3nTok3n""#), Some("Tok3nTok3n"));
        assert_eq!(invitation_in("intent://x?uri=spotify%3Asocialsession%3ATok3nTok3n&y"), Some("Tok3nTok3n"));
        assert_eq!(invitation_in("spotify:socialsession:Tok3nTok3n"), Some("Tok3nTok3n"));
        assert_eq!(invitation_in("https://open.spotify.com/playlist/abc"), None);
        assert_eq!(invitation_in("https://open.spotify.com/socialsession/"), None);
        assert_eq!(invitation_in("socialsession/ab"), None);
        // What looks like one and is not must not hide the real one further on.
        assert_eq!(invitation_in(r#"path:"/socialsession/:id" <a href="https://open.spotify.com/socialsession/Tok3nTok3n">"#), Some("Tok3nTok3n"));
    }

    #[test]
    fn reads_pages_that_are_cut_off_or_not_quite_text() {
        let page = "<a href=\"https://open.spotify.com/socialsession/Tok3nTok3n\">Grüße";
        // Cut off in the middle of the ü, as a page longer than what is read of it can be.
        let cut = &page.as_bytes()[..page.find('ü').unwrap() + 1];
        assert!(std::str::from_utf8(cut).is_err());
        assert_eq!(invitation_in(&page_text(cut)), Some("Tok3nTok3n"));
    }

    #[test]
    fn refuses_other_links_without_asking_anyone() {
        assert!(jam_token("https://example.com/x").is_err());
    }
}
