//! The login in the user's browser: Spotify sends it back to an address on this computer, with a code
//! that is then exchanged for a token (OAuth with PKCE).
//!
//! librespot has a login of its own, but that one blocks a thread until the browser comes back, and a
//! second try finds the port taken. The address, the codes and the token are secrets: none of them may
//! end up in a log or a message.

use futures_util::future::BoxFuture;
use oauth2::{
    basic::BasicClient, AsyncHttpClient, AuthUrl, AuthorizationCode, ClientId, CsrfToken, HttpRequest, HttpResponse, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse, TokenUrl,
};
use std::{
    io,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    task::JoinHandle,
};

const AUTHORIZE: &str = "https://accounts.spotify.com/authorize";
const TOKEN: &str = "https://accounts.spotify.com/api/token";
/// The one address of this computer Spotify sends the browser back to for this kind of login.
pub const PORT: u16 = 8898;
const PATH: &str = "/login";
/// What the engine does: play, show and change lists, and be a device among the user's others.
const SCOPES: [&str; 12] = [
    "streaming",
    "app-remote-control",
    "user-read-playback-state",
    "user-modify-playback-state",
    "user-read-currently-playing",
    "user-read-private",
    "user-library-read",
    "user-library-modify",
    "playlist-read-private",
    "playlist-read-collaborative",
    "playlist-modify-public",
    "playlist-modify-private",
];
/// After this long nobody is going to log in any more. The button starts it anew.
const PATIENCE: Duration = Duration::from_secs(15 * 60);
const REQUEST_LIMIT: usize = 16 * 1024;
const REQUEST_TIME: Duration = Duration::from_secs(20);

type Result<T> = std::result::Result<T, String>;
pub type Browser = Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;
pub type Exchange = Arc<dyn Fn(HttpRequest) -> BoxFuture<'static, std::result::Result<HttpResponse, io::Error>> + Send + Sync>;

/// Sends oauth2's requests by way of the exchange.
struct Client(Exchange);

impl<'c> AsyncHttpClient<'c> for Client {
    type Error = io::Error;
    type Future = BoxFuture<'static, std::result::Result<HttpResponse, io::Error>>;

    fn call(&'c self, request: HttpRequest) -> Self::Future {
        (self.0)(request)
    }
}

pub struct Login {
    client_id: String,
    port: u16,
    browser: Browser,
    exchange: Exchange,
    /// The login that waits for the browser to come back.
    waiting: Mutex<Option<JoinHandle<()>>>,
}

impl Login {
    pub fn new(client_id: String, port: u16, browser: Browser, exchange: Exchange) -> Self {
        Self { client_id, port, browser, exchange, waiting: Mutex::default() }
    }

    /// Ends a login that is still waiting, and lets go of its port.
    pub async fn stop(&self) {
        let waiting = self.waiting.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        if let Some(waiting) = waiting {
            waiting.abort();
            waiting.await.ok();
        }
    }

    /// Opens the browser at Spotify's login page and returns. `done` is given the token later, or words
    /// for the user why there is none; it is not called if the user never comes back.
    pub async fn begin(&self, done: impl FnOnce(Result<String>) + Send + 'static) -> Result<()> {
        self.stop().await;
        let listener = TcpListener::bind(("127.0.0.1", self.port)).await.map_err(|err| match err.kind() {
            io::ErrorKind::AddrInUse => format!("Port {} ist belegt, darüber läuft die Anmeldung. Bitte beende das andere Programm (etwa ein zweites Rustify) und versuch es noch einmal.", self.port),
            _ => format!("Die Anmeldung konnte nicht beginnen ({}).", err.kind()),
        })?;
        let port = listener.local_addr().map_err(|err| err.to_string())?.port();
        let wrong = |_| "Die Anmeldung konnte nicht beginnen.".to_string();
        let client = BasicClient::new(ClientId::new(self.client_id.clone()))
            .set_auth_uri(AuthUrl::new(AUTHORIZE.into()).map_err(wrong)?)
            .set_token_uri(TokenUrl::new(TOKEN.into()).map_err(wrong)?)
            .set_redirect_uri(RedirectUrl::new(format!("http://127.0.0.1:{port}{PATH}")).map_err(wrong)?);
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let (page, state) = client.authorize_url(CsrfToken::new_random).add_scopes(SCOPES.map(|scope| Scope::new(scope.into()))).set_pkce_challenge(challenge).url();

        let exchange = self.exchange.clone();
        let code_to_token = move |code: String, verifier: PkceCodeVerifier| async move {
            let answer = client.exchange_code(AuthorizationCode::new(code)).set_pkce_verifier(verifier).request_async(&Client(exchange)).await;
            answer.map(|token| token.access_token().secret().clone()).map_err(|_| "Spotify hat die Anmeldung nicht abgeschlossen. Bitte versuch es noch einmal.".to_string())
        };
        let task = tokio::spawn(async move {
            let Ok(back) = tokio::time::timeout(PATIENCE, wait_for_browser(&listener, state.secret())).await else { return };
            drop(listener);
            done(match back {
                Ok(code) => code_to_token(code, verifier).await,
                Err(problem) => Err(problem),
            });
        });
        *self.waiting.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(task);

        // Asking the system for the browser can take a moment.
        let browser = self.browser.clone();
        let opened = tokio::task::spawn_blocking(move || browser(page.as_str())).await;
        if !matches!(opened, Ok(Ok(()))) {
            self.stop().await;
            return Err("Der Browser ließ sich nicht öffnen. Die Anmeldung braucht ihn.".into());
        }
        Ok(())
    }
}

/// Answers the browser until it brings the code. Browsers open connections they then say nothing on, so
/// each is served on its own.
async fn wait_for_browser(listener: &TcpListener, state: &str) -> Result<String> {
    let (found, mut answers) = mpsc::channel(1);
    loop {
        tokio::select! {
            Some(answer) = answers.recv() => return answer,
            Ok((stream, _)) = listener.accept() => {
                let (state, found) = (state.to_string(), found.clone());
                tokio::spawn(async move { tokio::time::timeout(REQUEST_TIME, serve(stream, &state, found)).await });
            }
        }
    }
}

async fn serve(mut stream: TcpStream, state: &str, found: mpsc::Sender<Result<String>>) {
    let mut request = Vec::new();
    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
        let mut part = [0; 1024];
        match stream.read(&mut part).await {
            Ok(read) if read > 0 && request.len() < REQUEST_LIMIT => request.extend_from_slice(&part[..read]),
            _ => return,
        }
    }
    let request = String::from_utf8_lossy(&request);
    let answer = read(&request, state);
    let (status, text) = match &answer {
        Some(Ok(_)) => ("200 OK", "Fast geschafft. Du kannst dieses Fenster schließen, in Rustify geht es weiter."),
        Some(Err(_)) => ("200 OK", "Die Anmeldung wurde abgebrochen. Du kannst sie in Rustify noch einmal beginnen."),
        None => ("404 Not Found", "Hier ist nichts."),
    };
    let page = format!("<!doctype html><html lang=\"de\"><meta charset=\"utf-8\"><title>Rustify</title><body style=\"font:18px system-ui;margin:20vh auto;max-width:30em;text-align:center\">{text}</body></html>");
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", page.len());
    stream.write_all((head + &page).as_bytes()).await.ok();
    stream.shutdown().await.ok();
    if let Some(answer) = answer {
        found.send(answer).await.ok();
    }
}

/// What the browser brings back. None for anything that is not Spotify's answer to this very login: only
/// that one knows `state`.
fn read(request: &str, state: &str) -> Option<Result<String>> {
    let mut line = request.lines().next()?.split(' ');
    if line.next() != Some("GET") {
        return None;
    }
    let address = url::Url::parse("http://127.0.0.1").ok()?.join(line.next()?).ok()?;
    let value = |name: &str| address.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    if address.path() != PATH || value("state")? != state {
        return None;
    }
    match (value("code"), value("error").as_deref()) {
        (Some(code), None) => Some(Ok(code)),
        (_, Some("access_denied")) => Some(Err("Die Anmeldung wurde abgebrochen.".into())),
        _ => Some(Err("Spotify hat die Anmeldung abgelehnt. Bitte versuch es noch einmal.".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    #[derive(Default, Clone)]
    struct Seen {
        pages: Arc<Mutex<Vec<String>>>,
        exchanged: Arc<Mutex<Vec<String>>>,
    }

    fn login(port: u16, seen: &Seen) -> Login {
        let (pages, exchanged) = (seen.pages.clone(), seen.exchanged.clone());
        let browser = move |url: &str| {
            pages.lock().unwrap().push(url.to_string());
            Ok(())
        };
        let exchange = move |request: HttpRequest| -> BoxFuture<'static, _> {
            exchanged.lock().unwrap().push(String::from_utf8(request.into_body()).unwrap());
            let body = br#"{"access_token":"secret","token_type":"Bearer","expires_in":3600}"#.to_vec();
            Box::pin(async move { Ok(http::Response::builder().status(200).header("content-type", "application/json").body(body).unwrap()) })
        };
        Login::new("client".into(), port, Arc::new(browser), Arc::new(exchange))
    }

    impl Seen {
        fn param(&self, name: &str) -> String {
            let page = url::Url::parse(self.pages.lock().unwrap().last().unwrap()).unwrap();
            let value = page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
            value
        }

        /// Comes back from Spotify the way a browser does.
        async fn visit(&self, rest: &str) -> String {
            let back = url::Url::parse(&self.param("redirect_uri")).unwrap();
            let mut stream = TcpStream::connect(("127.0.0.1", back.port().unwrap())).await.unwrap();
            stream.write_all(format!("GET {rest} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).await.unwrap();
            answer
        }
    }

    async fn begin(login: &Login) -> oneshot::Receiver<Result<String>> {
        let (tx, rx) = oneshot::channel();
        login.begin(move |result| _ = tx.send(result)).await.unwrap();
        rx
    }

    #[tokio::test]
    async fn exchanges_the_code_the_browser_brings_for_a_token() {
        let seen = Seen::default();
        let login = login(0, &seen);
        let token = begin(&login).await;
        assert!(seen.pages.lock().unwrap()[0].starts_with("https://accounts.spotify.com/authorize?"));
        assert_eq!((seen.param("client_id").as_str(), seen.param("code_challenge_method").as_str()), ("client", "S256"));
        // A connection nothing is said on must not hold up the one that counts.
        let port = url::Url::parse(&seen.param("redirect_uri")).unwrap().port().unwrap();
        let _idle = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        assert!(seen.visit("/favicon.ico").await.starts_with("HTTP/1.1 404"));
        // Not the answer to this login: somebody else made it up.
        assert!(seen.visit("/login?code=evil&state=wrong").await.starts_with("HTTP/1.1 404"));
        let state = seen.param("state");
        assert!(seen.visit(&format!("/login?code=good&state={state}")).await.contains("Fast geschafft"));
        assert_eq!(token.await.unwrap(), Ok("secret".into()));
        let sent = seen.exchanged.lock().unwrap().concat();
        assert!(sent.contains("code=good") && sent.contains("code_verifier=") && !sent.contains("evil"));
    }

    #[tokio::test]
    async fn says_so_when_the_user_declines() {
        let seen = Seen::default();
        let login = login(0, &seen);
        let token = begin(&login).await;
        seen.visit(&format!("/login?error=access_denied&state={}", seen.param("state"))).await;
        assert_eq!(token.await.unwrap(), Err("Die Anmeldung wurde abgebrochen.".into()));
    }

    #[tokio::test]
    async fn a_second_try_takes_the_place_of_the_first() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let seen = Seen::default();
        let login = login(port, &seen);
        let first = begin(&login).await;
        let second = begin(&login).await;
        assert!(first.await.is_err());
        seen.visit(&format!("/login?code=good&state={}", seen.param("state"))).await;
        assert_eq!(second.await.unwrap(), Ok("secret".into()));
        // And once it is over the port is free again.
        login.stop().await;
        std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    }

    #[tokio::test]
    async fn names_the_problem_when_the_port_is_taken_or_no_browser_opens() {
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let login = login(taken.local_addr().unwrap().port(), &Seen::default());
        assert!(login.begin(|_| ()).await.unwrap_err().contains("ist belegt"));
        let none = Login::new("client".into(), 0, Arc::new(|_: &str| Err(String::new())), login.exchange.clone());
        assert!(none.begin(|_| ()).await.unwrap_err().contains("Browser"));
        assert!(none.waiting.lock().unwrap().is_none());
    }
}
