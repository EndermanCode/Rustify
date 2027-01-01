//! Requests to Spotify's services. Everything that asks Spotify something goes through `Web`, so that it
//! can be tested with made-up answers.
//!
//! IMPORTANT: never the public Web API (api.spotify.com). With a session like this one Spotify answers
//! that with refusals, in the web player even with refused playback.

use bytes::Bytes;
use futures_util::future::BoxFuture;
use http::{header, HeaderName, HeaderValue, Method};
use http_body_util::BodyExt;
use librespot_core::Session;
use std::{io::Read, sync::RwLock, time::Duration};

/// How long one request may take before it counts as lost.
const TIMEOUT: Duration = Duration::from_secs(10);

/// What Spotify's page sends depends on who asks for it, and this is who the web player is made for.
const BROWSER: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
/// The most that is read of a public answer; Spotify's largest script has a few megabytes.
const LARGEST: u64 = 20 << 20;

pub const NOT_READY: &str = "Spotify-Sitzung noch nicht bereit";

/// Where a request goes, which also decides whether it says who is asking.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// A path (starting with `/`) on the service host of this session's region; with the login.
    Spclient(String),
    /// A full address at Spotify, with the login.
    Signed(String),
    /// A full address anyone may ask for; nothing about the login is sent.
    Public(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ask {
    pub method: Method,
    pub target: Target,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

impl Ask {
    pub fn get(target: Target) -> Self {
        Self { method: Method::GET, target, headers: Vec::new(), body: Vec::new() }
    }

    pub fn json(method: Method, target: Target, body: &serde_json::Value) -> Self {
        Self { method, target, headers: vec![("content-type", "application/json;charset=UTF-8".into())], body: body.to_string().into_bytes() }.header("accept", "application/json")
    }

    pub fn protobuf(method: Method, target: Target, body: Vec<u8>) -> Self {
        Self { method, target, headers: vec![("content-type", "application/x-protobuf".into())], body }
    }

    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }
}

/// An answer, whatever its status. Only a request that got none at all is an error.
#[derive(Clone, Debug)]
pub struct Answer {
    pub status: u16,
    pub retry_after: Option<Duration>,
    pub body: Bytes,
}

impl Answer {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn json(&self) -> Result<serde_json::Value, String> {
        serde_json::from_slice(&self.body).map_err(|err| format!("unlesbare Antwort: {err}"))
    }
}

pub trait Web: Send + Sync + 'static {
    fn ask(&self, ask: Ask) -> BoxFuture<'_, Result<Answer, String>>;
    /// The account that is logged in; none before the login.
    fn username(&self) -> Option<String>;
    /// This app as a device, and its connection to Spotify's push service. Either may not be known yet.
    fn device_id(&self) -> Option<String>;
    fn connection_id(&self) -> Option<String>;
}

/// The real thing. The session changes whenever the connection had to be made anew.
#[derive(Default)]
pub struct SpotifyWeb {
    session: RwLock<Option<Session>>,
}

impl SpotifyWeb {
    pub fn set_session(&self, session: Option<Session>) {
        *self.session.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = session;
    }

    pub fn session(&self) -> Option<Session> {
        self.session.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    async fn send(&self, ask: Ask) -> Result<Answer, String> {
        let text = |err: librespot_core::Error| err.to_string();
        let (session, url) = match &ask.target {
            Target::Public(url) => {
                let url = url.clone();
                return tokio::task::spawn_blocking(move || fetch(ask, &url)).await.map_err(|err| err.to_string())?;
            }
            Target::Signed(url) if !may_be_signed(url) => return Err("Diese Adresse bekommt das Login nicht.".into()),
            Target::Signed(url) => (self.session().ok_or(NOT_READY)?, url.clone()),
            Target::Spclient(path) => {
                let session = self.session().ok_or(NOT_READY)?;
                let base = session.spclient().base_url().await.map_err(text)?;
                (session, base + path)
            }
        };
        let mut request = http::Request::builder().method(ask.method).uri(url).body(Bytes::from(ask.body)).map_err(|err| err.to_string())?;
        let headers = request.headers_mut();
        for (name, value) in ask.headers {
            headers.insert(HeaderName::from_static(name), HeaderValue::from_str(&value).map_err(|err| err.to_string())?);
        }
        let token = session.login5().auth_token().await.map_err(text)?;
        headers.insert(header::AUTHORIZATION, HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token)).map_err(|err| err.to_string())?);
        // The services answer without it as well, for now.
        if let Ok(Ok(token)) = session.spclient().client_token().await.map(|token| HeaderValue::from_str(&token)) {
            headers.insert("client-token", token);
        }
        let answer = session.http_client().request_fut(request).map_err(text)?.await.map_err(|err| err.to_string())?;
        let status = answer.status().as_u16();
        let retry_after = answer.headers().get(header::RETRY_AFTER).and_then(|value| value.to_str().ok()?.parse().ok()).map(Duration::from_secs);
        let body = answer.into_body().collect().await.map_err(|err| err.to_string())?.to_bytes();
        Ok(Answer { status, retry_after, body })
    }
}

/// Whether a request to this address may carry the login: only to Spotify, and never to its public Web API.
fn may_be_signed(url: &str) -> bool {
    let Ok(uri) = url.parse::<http::Uri>() else { return false };
    let host = uri.host().unwrap_or_default();
    uri.scheme_str() == Some("https") && host.ends_with(".spotify.com") && host != "api.spotify.com"
}

/// Asks for something public, with nothing of the login. Waits, so it must not run among the engine's tasks.
fn fetch(ask: Ask, url: &str) -> Result<Answer, String> {
    let agent = ureq::AgentBuilder::new().timeout(TIMEOUT).https_only(true).redirects(2).user_agent(BROWSER).build();
    let request = ask.headers.iter().fold(agent.request(ask.method.as_str(), url), |request, (name, value)| request.set(name, value));
    let answer = match request.send_bytes(&ask.body) {
        Ok(answer) | Err(ureq::Error::Status(_, answer)) => answer,
        Err(err) => return Err(err.to_string()),
    };
    let status = answer.status();
    let retry_after = answer.header("retry-after").and_then(|value| value.parse().ok()).map(Duration::from_secs);
    let mut body = Vec::new();
    answer.into_reader().take(LARGEST).read_to_end(&mut body).map_err(|err| err.to_string())?;
    Ok(Answer { status, retry_after, body: body.into() })
}

impl Web for SpotifyWeb {
    fn ask(&self, ask: Ask) -> BoxFuture<'_, Result<Answer, String>> {
        Box::pin(async move { tokio::time::timeout(TIMEOUT, self.send(ask)).await.map_err(|_| "Spotify antwortet nicht.".to_string())? })
    }

    fn username(&self) -> Option<String> {
        self.session().map(|session| session.username()).filter(|name| !name.is_empty())
    }

    fn device_id(&self) -> Option<String> {
        self.session().map(|session| session.device_id().to_string())
    }

    fn connection_id(&self) -> Option<String> {
        self.session().map(|session| session.connection_id()).filter(|id| !id.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_login_goes_to_spotifys_own_interfaces_only() {
        assert!(may_be_signed("https://api-partner.spotify.com/pathfinder/v2/query"));
        for url in ["https://api.spotify.com/v1/me", "http://api-partner.spotify.com/", "https://evil.org/.spotify.com", "https://x.spotify.com@evil.org/", "https://evilspotify.com/", "nonsense"] {
            assert!(!may_be_signed(url), "{url}");
        }
    }
}

/// Made-up answers for tests: the first route that matches a request answers it; anything else is a 404.
#[cfg(test)]
pub mod testing {
    use super::*;
    use std::sync::{Arc, Mutex};

    type Route = Box<dyn Fn(&Ask) -> Option<Answer> + Send + Sync>;

    #[derive(Default)]
    pub struct FakeWeb {
        routes: Mutex<Vec<Route>>,
        pub asked: Mutex<Vec<Ask>>,
    }

    pub fn url(ask: &Ask) -> &str {
        match &ask.target {
            Target::Spclient(url) | Target::Signed(url) | Target::Public(url) => url,
        }
    }

    pub fn answer(status: u16, body: impl Into<Bytes>) -> Answer {
        Answer { status, retry_after: None, body: body.into() }
    }

    impl FakeWeb {
        pub fn new() -> Arc<Self> {
            Arc::default()
        }

        pub fn on(&self, route: impl Fn(&Ask) -> Option<Answer> + Send + Sync + 'static) -> &Self {
            self.routes.lock().unwrap().push(Box::new(route));
            self
        }

        /// Answers every request whose address contains `part` with this JSON.
        pub fn json(&self, part: &'static str, body: serde_json::Value) -> &Self {
            self.on(move |ask| url(ask).contains(part).then(|| answer(200, body.to_string())))
        }
    }

    impl Web for FakeWeb {
        fn ask(&self, ask: Ask) -> BoxFuture<'_, Result<Answer, String>> {
            let found = self.routes.lock().unwrap().iter().find_map(|route| route(&ask));
            self.asked.lock().unwrap().push(ask);
            Box::pin(async move { Ok(found.unwrap_or_else(|| answer(404, ""))) })
        }

        fn username(&self) -> Option<String> {
            Some("tester".into())
        }

        fn device_id(&self) -> Option<String> {
            Some("device-here".into())
        }

        fn connection_id(&self) -> Option<String> {
            Some("connection".into())
        }
    }
}
