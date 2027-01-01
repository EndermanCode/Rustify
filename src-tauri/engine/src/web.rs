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
use std::{sync::RwLock, time::Duration};

/// How long one request may take before it counts as lost.
const TIMEOUT: Duration = Duration::from_secs(10);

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
        let session = self.session().ok_or(NOT_READY)?;
        let text = |err: librespot_core::Error| err.to_string();
        let (url, signed) = match ask.target {
            Target::Spclient(path) => (session.spclient().base_url().await.map_err(text)? + &path, true),
            Target::Signed(url) => (url, true),
            Target::Public(url) => (url, false),
        };
        let mut request = http::Request::builder().method(ask.method).uri(url).body(Bytes::from(ask.body)).map_err(|err| err.to_string())?;
        let headers = request.headers_mut();
        for (name, value) in ask.headers {
            headers.insert(HeaderName::from_static(name), HeaderValue::from_str(&value).map_err(|err| err.to_string())?);
        }
        if signed {
            let token = session.login5().auth_token().await.map_err(text)?;
            headers.insert(header::AUTHORIZATION, HeaderValue::from_str(&format!("{} {}", token.token_type, token.access_token)).map_err(|err| err.to_string())?);
            // The services answer without it as well, for now.
            if let Ok(Ok(token)) = session.spclient().client_token().await.map(|token| HeaderValue::from_str(&token)) {
                headers.insert("client-token", token);
            }
        }
        let answer = session.http_client().request_fut(request).map_err(text)?.await.map_err(|err| err.to_string())?;
        let status = answer.status().as_u16();
        let retry_after = answer.headers().get(header::RETRY_AFTER).and_then(|value| value.to_str().ok()?.parse().ok()).map(Duration::from_secs);
        let body = answer.into_body().collect().await.map_err(|err| err.to_string())?.to_bytes();
        Ok(Answer { status, retry_after, body })
    }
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
