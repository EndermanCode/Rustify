//! Commands in the form Spotify's own apps send them to each other. The same JSON goes to another
//! device through Spotify, or is read by this app's own player.

use crate::protocol::{EntityKind, RepeatMode};
use librespot_core::dealer::protocol::Command;
use librespot_protocol::player::{ContextPlayerOptions, PlayerState as Shared, ProvidedTrack};
use protobuf_json_mapping::{print_to_string_with_options, PrintOptions};
use serde_json::{json, Value};

/// Where in a list to begin, and how.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Begin {
    pub track_uri: Option<String>,
    pub track_uid: Option<String>,
    pub index: Option<u32>,
    pub position_ms: u64,
    pub paused: bool,
}

/// Shuffle and repeat.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Options {
    pub shuffle: bool,
    pub repeat: RepeatMode,
}

impl Options {
    pub fn of(player: &Shared) -> Self {
        Self { shuffle: player.options.shuffling_context, repeat: super::state::repeat_of(player) }
    }

    pub fn apply(self, options: &mut ContextPlayerOptions) {
        options.shuffling_context = self.shuffle;
        options.repeating_context = self.repeat != RepeatMode::Off;
        options.repeating_track = self.repeat == RepeatMode::Track;
    }
}

fn command(endpoint: &str, mut rest: Value) -> Value {
    rest["endpoint"] = endpoint.into();
    rest["logging_params"] = json!({ "command_id": uuid::Uuid::new_v4().simple().to_string() });
    rest
}

/// Shuffle and repeat are always said: without them the player turns both off with every new list.
pub fn play(context_uri: &str, begin: &Begin, options: Options) -> Value {
    let kind = EntityKind::of(context_uri).and_then(|kind| serde_json::to_value(kind).ok()).unwrap_or_else(|| "track".into());
    let mut skip_to = json!({});
    for (key, value) in [("track_uid", &begin.track_uid), ("track_uri", &begin.track_uri)] {
        if let Some(value) = value.as_deref().filter(|value| !value.is_empty()) {
            skip_to[key] = value.into();
        }
    }
    if let Some(index) = begin.index {
        skip_to["track_index"] = index.into();
    }
    let mut how = json!({
        "skip_to": skip_to,
        "player_options_override": {
            "shuffling_context": options.shuffle,
            "repeating_context": options.repeat != RepeatMode::Off,
            "repeating_track": options.repeat == RepeatMode::Track,
        },
    });
    if begin.position_ms > 0 {
        how["seek_to"] = begin.position_ms.min(u64::from(u32::MAX)).into();
    }
    if begin.paused {
        how["initially_paused"] = true.into();
    }
    command(
        "play",
        json!({
            "context": { "uri": context_uri, "url": format!("context://{context_uri}"), "metadata": {} },
            "play_origin": { "feature_identifier": kind, "feature_version": "reskin", "referrer_identifier": kind },
            "options": how,
        }),
    )
}

pub fn pause() -> Value {
    command("pause", json!({}))
}

pub fn resume() -> Value {
    command("resume", json!({}))
}

pub fn next() -> Value {
    command("skip_next", json!({}))
}

pub fn previous() -> Value {
    command("skip_prev", json!({}))
}

/// Goes ahead to one entry of the queue.
pub fn jump(uri: &str, uid: Option<&str>, provider: Option<&str>) -> Value {
    let mut track = json!({ "uri": uri });
    for (key, value) in [("uid", uid), ("provider", provider)] {
        if let Some(value) = value.filter(|value| !value.is_empty()) {
            track[key] = value.into();
        }
    }
    command("skip_next", json!({ "track": track }))
}

pub fn seek(ms: u64) -> Value {
    let ms = ms.min(u64::from(u32::MAX));
    command("seek_to", json!({ "value": ms, "position": ms }))
}

pub fn shuffle(on: bool) -> Value {
    command("set_shuffling_context", json!({ "value": on }))
}

pub fn repeat(mode: RepeatMode) -> Value {
    command("set_options", json!({ "repeating_context": mode != RepeatMode::Off, "repeating_track": mode == RepeatMode::Track }))
}

pub fn queue_add(track_uri: &str) -> Value {
    command("add_to_queue", json!({ "track": { "uri": track_uri, "metadata": { "is_queued": "true" }, "provider": "queue" } }))
}

/// The whole of what comes next, in the order it is to have. Spotify refuses it if the queue is no longer
/// the one `revision` names.
pub fn set_queue(next: &[ProvidedTrack], before: &[ProvidedTrack], revision: &str) -> Result<Value, String> {
    Ok(command("set_queue", json!({ "next_tracks": entries(next)?, "prev_tracks": entries(before)?, "queue_revision": revision })))
}

fn entries(tracks: &[ProvidedTrack]) -> Result<Vec<Value>, String> {
    let options = PrintOptions { proto_field_name: true, ..Default::default() };
    let entry = |track: &ProvidedTrack| serde_json::from_str(&print_to_string_with_options(track, &options).ok()?).ok();
    tracks.iter().map(entry).collect::<Option<_>>().ok_or_else(|| "Die Warteschlange ließ sich nicht lesen.".into())
}

/// The command as this app's own player takes it.
pub fn for_here(command: Value) -> Result<Command, String> {
    // A command that lacks something is not refused but read as an unknown one.
    match serde_json::from_value(command) {
        Ok(Command::Unknown(_)) | Err(_) => Err("Dieser Befehl ist dem Player unbekannt.".into()),
        Ok(command) => Ok(command),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playback::state::tests::entry;

    #[test]
    fn the_player_understands_every_command() {
        let begin = Begin { track_uri: Some("spotify:track:1".into()), track_uid: Some("u1".into()), index: Some(3), position_ms: 5000, paused: true };
        let queue = set_queue(&[entry("1"), ProvidedTrack { uri: "spotify:delimiter".into(), ..Default::default() }], &[entry("2")], "77").unwrap();
        for (name, command) in [
            ("play", play("spotify:album:a", &begin, Options { shuffle: true, repeat: RepeatMode::Context })),
            ("play", play("spotify:track:a", &Begin::default(), Options::default())),
            ("pause", pause()),
            ("resume", resume()),
            ("skip_next", next()),
            ("skip_next", jump("spotify:track:1", Some("u1"), Some("queue"))),
            ("skip_prev", previous()),
            ("seek_to", seek(61_000)),
            ("set_shuffling_context", shuffle(true)),
            ("set_options", repeat(RepeatMode::Track)),
            ("add_to_queue", queue_add("spotify:track:1")),
            ("set_queue", queue),
        ] {
            assert_eq!(command["endpoint"], name);
            assert!(!command["logging_params"]["command_id"].as_str().unwrap().is_empty());
            let read = for_here(command).unwrap_or_else(|err| panic!("{name}: {err}"));
            assert_eq!(read.to_string(), format!("endpoint: {name}"));
        }
        assert!(for_here(json!({ "endpoint": "seek_to", "value": 1 })).is_err());
    }

    #[test]
    fn a_start_says_where_how_and_with_which_options() {
        let begin = Begin { track_uri: Some("spotify:track:1".into()), track_uid: Some("u1".into()), index: Some(3), position_ms: 5000, paused: true };
        let Command::Play(play) = for_here(play("spotify:user:me:collection", &begin, Options { shuffle: true, repeat: RepeatMode::Track })).unwrap() else { panic!() };
        assert_eq!(play.context.uri.as_deref(), Some("spotify:user:me:collection"));
        assert_eq!(play.play_origin.feature_identifier, "collection");
        let skip = play.options.skip_to.unwrap();
        assert_eq!((skip.track_uri.as_deref(), skip.track_uid.as_deref(), skip.track_index), (Some("spotify:track:1"), Some("u1"), Some(3)));
        assert_eq!((play.options.seek_to, play.options.initially_paused), (Some(5000), Some(true)));
        let options = play.options.player_options_override.unwrap();
        assert_eq!((options.shuffling_context, options.repeating_context, options.repeating_track), (Some(true), Some(true), Some(true)));
    }

    #[test]
    fn a_rearranged_queue_arrives_as_it_was_sent() {
        let next = [ProvidedTrack { provider: "queue".into(), ..entry("4") }, entry("2")];
        let Command::SetQueue(queue) = for_here(set_queue(&next, &[entry("1")], "9").unwrap()).unwrap() else { panic!() };
        assert_eq!(queue.next_tracks, next);
        assert_eq!(queue.prev_tracks, [entry("1")]);
        assert_eq!(queue.queue_revision, "9");
    }
}
