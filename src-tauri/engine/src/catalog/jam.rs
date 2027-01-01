//! Jams: several people listening to the same queue together, each on their own device or all on one.
//!
//! Goes through the interface Spotify's own apps use for them. It is not documented, and nothing here was
//! ever tried against Spotify: what is known of it comes from watching those apps. So no field is taken
//! for granted, and every answer that is not understood is written to the log by its shape (names of
//! fields and the status, nothing personal).

use super::{
    ask::{Again, Fail, NO_ANSWER},
    ids, lock, Catalog, Result,
};
use crate::{
    protocol::{Jam, JamMember},
    web::{Ask, Target, NOT_READY},
};
use http::Method;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::time::{sleep, Instant};

/// The push connection is there a moment after the login.
const CONNECTING: Duration = Duration::from_secs(5);
/// What makes a Jam end for this account, of what Spotify pushes about it.
const GONE: [&str; 3] = ["SESSION_DELETED", "YOU_LEFT", "YOU_WERE_KICKED"];

/// A field of an answer, which Spotify writes now in snake_case, now in camelCase.
fn field<'a>(json: &'a Value, snake: &str) -> &'a Value {
    if !json[snake].is_null() {
        return &json[snake];
    }
    let mut camel = String::new();
    let mut words = snake.split('_');
    camel.push_str(words.next().unwrap_or_default());
    for word in words {
        camel.push_str(&word[..1].to_ascii_uppercase());
        camel.push_str(&word[1..]);
    }
    &json[camel.as_str()]
}

fn text(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| !text.is_empty())
}

/// What stands for a person in a Jam, from an entry of `session_members`.
fn member(entry: &Value, owner: Option<&str>) -> Option<JamMember> {
    let username = text(&entry["username"]);
    let id = text(&entry["id"]).or(username)?;
    let image = text(field(entry, "image_url")).or_else(|| text(field(entry, "large_image_url")));
    let owns = owner.is_some() && [&entry["id"], &entry["username"]].iter().any(|name| name.as_str() == owner);
    Some(JamMember {
        id: id.into(),
        name: text(field(entry, "display_name")).or(username).unwrap_or(id).into(),
        image: image.filter(|image| image.starts_with("https://")).map(Into::into),
        host: owns || field(entry, "is_session_owner") == &Value::Bool(true),
    })
}

/// A Jam from what Spotify answers about a session; none if the answer is none, or is of a session that
/// has ended.
pub fn jam_from_json(json: &Value) -> Option<Jam> {
    let id = text(field(json, "session_id"))?;
    let token = text(field(json, "join_session_token"))?;
    if json["active"] == Value::Bool(false) {
        return None;
    }
    let owner = text(field(json, "session_owner_id"));
    let members = field(json, "session_members").as_array().map(Vec::as_slice).unwrap_or_default();
    Some(Jam {
        id: id.into(),
        token: token.into(),
        // The link that invites into it, and Spotify's own picture of that, which its apps can scan.
        link: format!("https://open.spotify.com/socialsession/{token}"),
        code: format!("https://scannables.scdn.co/uri/plain/png/000000/white/640/spotify%3Asocialsession%3A{}", ids::encode(token)),
        mine: field(json, "is_session_owner") == &Value::Bool(true),
        members: members.iter().filter_map(|entry| member(entry, owner)).collect(),
    })
}

/// Spotify said no, or nothing.
struct Refused {
    status: Option<u16>,
    message: String,
}

impl From<Refused> for String {
    fn from(refused: Refused) -> Self {
        refused.message
    }
}

fn names_of_fields(answer: &Value) -> Value {
    match answer.as_object() {
        Some(fields) => fields.keys().cloned().collect(),
        None => "no object".into(),
    }
}

impl Catalog {
    /// Spotify delivers a Jam to the device whose push connection is named.
    async fn connection(&self) -> Option<String> {
        let begun = Instant::now();
        loop {
            match self.ask.web().connection_id() {
                None if begun.elapsed() < CONNECTING => sleep(Duration::from_millis(100)).await,
                connection => return connection,
            }
        }
    }

    async fn ask_jam(&self, what: &str, method: Method, path: &str, query: &str) -> std::result::Result<Value, Refused> {
        let silent = |message: &str| Refused { status: None, message: message.into() };
        self.ask.username().await.map_err(|_| silent(NOT_READY))?;
        let device = self.ask.web().device_id().ok_or_else(|| silent(NOT_READY))?;
        let connection = self.connection().await;
        let target = Target::Spclient(format!("/social-connect{path}?{query}local_device_id={}", ids::encode(&device)));
        // Spotify refuses a POST without a length.
        let length = (method == Method::POST).then(|| ("content-length", "0".to_string()));
        let mut ask = Ask { method, ..Ask::get(target) }.header("accept", "application/json");
        ask.headers.extend(length);
        match connection {
            Some(id) => ask.headers.push(("spotify-connection-id", id)),
            None => self.ask.report("jam: no push connection", json!({ "what": what })),
        }
        let answer = self.ask.send(ask, Again::IfRefused).await.map_err(|fail| silent(if fail == Fail::NotReady { NOT_READY } else { NO_ANSWER }))?;
        let body = answer.json().unwrap_or_default();
        if answer.ok() {
            return Ok(body);
        }
        self.ask.report("jam: refused", json!({ "what": what, "status": answer.status, "error": body["error_type"] }));
        let message = text(&body["message"]).map_or_else(|| format!("Spotify hat das abgelehnt ({}).", answer.status), Into::into);
        Err(Refused { status: Some(answer.status), message })
    }

    /// Takes an answer for the Jam it describes; says so in the log if it describes none where one was expected.
    fn jam_taken(&self, what: &str, answer: &Value, expected: bool) -> Option<Jam> {
        let jam = jam_from_json(answer);
        if jam.is_none() && expected {
            self.ask.report("jam: answer not understood", json!({ "what": what, "fields": names_of_fields(answer) }));
        }
        *lock(&self.account().jam) = jam.clone();
        jam
    }

    /// The Jam this account is in right now, if any.
    pub async fn jam(&self) -> Result<Option<Jam>> {
        match self.ask_jam("current", Method::GET, "/v2/sessions/current", "").await {
            Ok(answer) => Ok(self.jam_taken("current", &answer, false)),
            // No Jam is answered with "not found".
            Err(Refused { status: Some(404), .. }) => Ok(self.jam_taken("current", &Value::Null, false)),
            Err(refused) => Err(refused.message),
        }
    }

    /// Starts a Jam, or gives the one already running.
    pub async fn jam_start(&self) -> Result<Jam> {
        // Without `activate` the Jam does not show on the other members' devices.
        let answer = self.ask_jam("start", Method::GET, "/v2/sessions/current_or_new", "activate=true&type=REMOTE&").await?;
        self.jam_taken("start", &answer, true).ok_or_else(|| "Spotify hat keinen Jam gestartet.".into())
    }

    /// Joins the Jam a token invites to.
    pub async fn jam_join(&self, token: &str) -> Result<Jam> {
        let path = format!("/v2/sessions/join/{}", ids::encode(token));
        let answer = self.ask_jam("join", Method::POST, &path, "join_type=deeplinking&playback_control=listen_and_control&").await?;
        self.jam_taken("join", &answer, true).ok_or_else(|| "Spotify hat dich nicht in den Jam gelassen.".into())
    }

    /// Ends the Jam if it is this account's own, and leaves it otherwise.
    pub async fn jam_leave(&self) -> Result<()> {
        let known = lock(&self.account().jam).clone();
        let leaving = match known {
            Some(jam) => jam,
            None => match self.jam().await? {
                Some(jam) => jam,
                None => return Ok(()),
            },
        };
        let path = format!("/v3/sessions/{}", ids::encode(&leaving.id));
        if leaving.mine {
            self.ask_jam("end", Method::DELETE, &path, "").await?;
        } else {
            match self.ask_jam("leave", Method::POST, &format!("{path}/leave"), "").await {
                // Spotify's apps have been seen leaving by either address.
                Err(Refused { status: Some(404 | 405), .. }) => drop(self.ask_jam("leave", Method::POST, "/v2/sessions/leave", "").await?),
                done => drop(done?),
            }
        }
        *lock(&self.account().jam) = None;
        Ok(())
    }

    /// Whether this account is a guest in someone else's Jam, whose music it is to play along with.
    pub fn jam_guest(&self) -> bool {
        lock(&self.account().jam).as_ref().is_some_and(|jam| !jam.mine)
    }

    /// Takes in what Spotify pushes when something about the Jam changes (messages whose uri contains
    /// `social-connect`): people coming and going, its end.
    pub fn jam_heard(&self, update: &Value) {
        let reason = text(&update["reason"]);
        self.ask.report("jam: update", json!({ "reason": reason }));
        let account = self.account();
        if reason.is_some_and(|reason| GONE.contains(&reason)) {
            *lock(&account.jam) = None;
        } else if let Some(jam) = jam_from_json(&update["session"]) {
            *lock(&account.jam) = Some(jam);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::testing::{catalog, log},
        web::testing::{answer, url, FakeWeb},
    };
    use std::sync::Arc;

    fn session(more: Value) -> Value {
        let mut session = json!({
            "session_id": "abc123",
            "join_session_token": "Tok3nTok3n",
            "is_session_owner": true,
            "session_owner_id": "anna",
            "session_members": [
                { "id": "anna", "username": "anna", "display_name": "Anna", "image_url": "https://i.scdn.co/image/a" },
                { "username": "ben", "display_name": "" },
                { "id": "cem", "display_name": "Cem", "large_image_url": "http://insecure/c" },
                { "display_name": "Nobody" }
            ]
        });
        session.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        session
    }

    fn person(id: &str, name: &str, image: Option<&str>, host: bool) -> JamMember {
        JamMember { id: id.into(), name: name.into(), image: image.map(Into::into), host }
    }

    #[test]
    fn reads_the_session_its_link_and_who_is_in_it() {
        let jam = jam_from_json(&session(json!({}))).unwrap();
        assert_eq!((jam.id.as_str(), jam.token.as_str(), jam.mine), ("abc123", "Tok3nTok3n", true));
        assert_eq!(jam.link, "https://open.spotify.com/socialsession/Tok3nTok3n");
        assert!(jam.code.starts_with("https://scannables.scdn.co/") && jam.code.ends_with("spotify%3Asocialsession%3ATok3nTok3n"));
        assert_eq!(jam.members, [person("anna", "Anna", Some("https://i.scdn.co/image/a"), true), person("ben", "ben", None, false), person("cem", "Cem", None, false)]);
    }

    #[test]
    fn knows_a_jam_somebody_else_started() {
        let jam = jam_from_json(&session(json!({ "is_session_owner": false, "session_owner_id": "ben" }))).unwrap();
        assert!(!jam.mine);
        assert_eq!(jam.members.iter().map(|member| member.host).collect::<Vec<_>>(), [false, true, false]);
    }

    #[test]
    fn makes_nothing_of_an_answer_that_is_no_session_or_of_one_that_has_ended() {
        for answer in [Value::Null, json!({}), json!("x"), json!({ "session_id": "a" }), json!({ "join_session_token": "b" }), session(json!({ "active": false }))] {
            assert_eq!(jam_from_json(&answer), None);
        }
    }

    #[test]
    fn reads_an_answer_written_in_camel_case_the_same() {
        let members = json!([{ "id": "anna", "displayName": "Anna", "imageUrl": "https://i.scdn.co/image/a" }]);
        let jam = jam_from_json(&json!({ "sessionId": "abc123", "joinSessionToken": "Tok3nTok3n", "isSessionOwner": false, "sessionOwnerId": "anna", "sessionMembers": members })).unwrap();
        assert_eq!((jam.id.as_str(), jam.mine, jam.members), ("abc123", false, vec![person("anna", "Anna", Some("https://i.scdn.co/image/a"), true)]));
    }

    #[test]
    fn copes_with_a_session_that_names_no_members() {
        for members in [Value::Null, json!("x")] {
            assert!(jam_from_json(&session(json!({ "session_members": members }))).unwrap().members.is_empty());
        }
    }

    fn asked(web: &FakeWeb) -> Vec<(Method, String)> {
        web.asked.lock().unwrap().iter().map(|ask| (ask.method.clone(), url(ask).trim_start_matches("/social-connect").to_string())).collect()
    }

    fn in_jam(mine: bool) -> Arc<FakeWeb> {
        let web = FakeWeb::new();
        web.json("/v2/sessions/current", session(json!({ "is_session_owner": mine })));
        web
    }

    #[tokio::test]
    async fn starts_and_ends_a_jam_of_ones_own() {
        let web = in_jam(true);
        web.on(|ask| (ask.method == Method::DELETE).then(|| answer(204, "")));
        let catalog = catalog(&web);
        assert!(catalog.jam_start().await.unwrap().mine);
        assert!(!catalog.jam_guest());
        catalog.jam_leave().await.unwrap();
        assert_eq!(
            asked(&web),
            [
                (Method::GET, "/v2/sessions/current_or_new?activate=true&type=REMOTE&local_device_id=device-here".to_string()),
                (Method::DELETE, "/v3/sessions/abc123?local_device_id=device-here".to_string()),
            ]
        );
        assert!(web.asked.lock().unwrap().iter().all(|ask| ask.headers.contains(&("spotify-connection-id", "connection".into()))));
    }

    #[tokio::test]
    async fn joins_and_leaves_someone_elses() {
        let web = in_jam(false);
        web.json("/v2/sessions/join/", session(json!({ "is_session_owner": false })));
        web.on(|ask| url(ask).contains("/v3/sessions/abc123/leave").then(|| answer(405, "")));
        web.on(|ask| url(ask).contains("/v2/sessions/leave").then(|| answer(200, "")));
        let catalog = catalog(&web);
        catalog.jam_join("Tok3n/x").await.unwrap();
        assert!(catalog.jam_guest());
        catalog.jam_leave().await.unwrap();
        assert!(!catalog.jam_guest());
        let asked = asked(&web);
        assert_eq!(asked[0], (Method::POST, "/v2/sessions/join/Tok3n%2Fx?join_type=deeplinking&playback_control=listen_and_control&local_device_id=device-here".into()));
        assert_eq!(asked.len(), 3);
        assert!(web.asked.lock().unwrap()[0].headers.contains(&("content-length", "0".into())));
    }

    #[tokio::test]
    async fn no_jam_is_no_error() {
        let web = FakeWeb::new();
        let catalog = catalog(&web);
        assert_eq!(catalog.jam().await, Ok(None));
        assert_eq!(catalog.jam_leave().await, Ok(()));
    }

    #[tokio::test]
    async fn passes_on_what_spotify_says() {
        for (body, message) in [(r#"{"message":"Premium required","error_type":"X"}"#, "Premium required"), ("<html>", "Spotify hat das abgelehnt (403).")] {
            let web = FakeWeb::new();
            web.on(move |_| Some(answer(403, body)));
            assert_eq!(catalog(&web).jam_start().await.unwrap_err(), message);
        }
        let web = FakeWeb::new();
        web.json("/current_or_new", json!({ "odd": "secret" }));
        let (report, lines) = log();
        assert_eq!(Catalog::new(web, report).jam_start().await.unwrap_err(), "Spotify hat keinen Jam gestartet.");
        assert_eq!(*lines.lock().unwrap(), [("jam: answer not understood".into(), json!({ "what": "start", "fields": ["odd"] }))]);
    }

    #[tokio::test]
    async fn hears_of_changes() {
        let catalog = catalog(&FakeWeb::new());
        let guest = session(json!({ "is_session_owner": false }));
        catalog.jam_heard(&json!({ "reason": "USER_JOINED", "session": guest }));
        assert!(catalog.jam_guest());
        catalog.jam_heard(&json!({ "reason": "USER_LEFT" }));
        assert!(catalog.jam_guest());
        catalog.jam_heard(&json!({ "reason": "SESSION_DELETED", "session": guest }));
        assert!(!catalog.jam_guest());
        catalog.jam_heard(&Value::Null);
        catalog.jam_heard(&json!({ "session": guest }));
        catalog.forget();
        assert!(!catalog.jam_guest());
    }
}
