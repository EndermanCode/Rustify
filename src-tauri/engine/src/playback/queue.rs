//! Rearranging the queue: where an entry goes when it is dragged somewhere else in it.

use crate::protocol::QueueEntry;
use librespot_protocol::player::ProvidedTrack;
use serde::Deserialize;

/// Where in the queue something is to go: in front of one entry, or right behind one.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Before(QueueEntry),
    After(QueueEntry),
}

/// What Spotify calls the part of the queue the user put there.
pub const QUEUED: &str = "queue";

/// Whether an entry of Spotify's queue is the one meant. The uid tells entries apart; without one, the
/// track and where it comes from have to do.
pub fn is_entry(raw: &ProvidedTrack, entry: &QueueEntry) -> bool {
    match entry.uid.as_deref().filter(|uid| !uid.is_empty()) {
        Some(uid) => raw.uid == uid,
        None => raw.uri == entry.uri && entry.provider.as_ref().is_none_or(|provider| &raw.provider == provider),
    }
}

/// Spotify's list of what comes next, with `entry` moved to `place`. None if either is not in it.
///
/// Spotify plays what the user queued before the rest of the list, and shows it as its own part. An
/// entry put in front of one the user queued is therefore one the user queued as well.
pub fn rearranged(next: &[ProvidedTrack], entry: &QueueEntry, place: &Place) -> Option<Vec<ProvidedTrack>> {
    let mut rest = next.to_vec();
    let mut moving = rest.remove(next.iter().position(|raw| is_entry(raw, entry))?);
    let at = match place {
        Place::Before(other) => rest.iter().position(|raw| is_entry(raw, other))?,
        Place::After(other) => rest.iter().position(|raw| is_entry(raw, other))? + 1,
    };
    if moving.provider != QUEUED && rest[at..].iter().any(|raw| raw.provider == QUEUED) {
        moving.provider = QUEUED.into();
        moving.metadata.insert("is_queued".into(), "true".into());
    }
    rest.insert(at, moving);
    Some(rest)
}

/// Whether `entry` is at `place` in Spotify's list of what comes next.
pub fn is_at(next: &[ProvidedTrack], entry: &QueueEntry, place: &Place) -> bool {
    let Some(at) = next.iter().position(|raw| is_entry(raw, entry)) else { return false };
    match place {
        Place::Before(other) => next.get(at + 1).is_some_and(|raw| is_entry(raw, other)),
        Place::After(other) => at > 0 && is_entry(&next[at - 1], other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn raw(n: u32, provider: &str) -> ProvidedTrack {
        let metadata = [("title".to_string(), format!("T{n}"))].into();
        ProvidedTrack { uri: format!("spotify:track:{n}"), uid: format!("u{n}"), provider: provider.into(), metadata, ..Default::default() }
    }

    fn entry(n: u32) -> QueueEntry {
        QueueEntry { uri: format!("spotify:track:{n}"), uid: Some(format!("u{n}")), provider: None }
    }

    fn uids(list: &[ProvidedTrack]) -> Vec<&str> {
        list.iter().map(|raw| raw.uid.as_str()).collect()
    }

    fn next() -> Vec<ProvidedTrack> {
        vec![raw(1, "queue"), raw(2, "queue"), raw(3, "context"), raw(4, "context"), raw(5, "context")]
    }

    #[test]
    fn moves_an_entry_in_front_of_another_one() {
        assert_eq!(uids(&rearranged(&next(), &entry(5), &Place::Before(entry(3))).unwrap()), ["u1", "u2", "u5", "u3", "u4"]);
        assert_eq!(uids(&rearranged(&next(), &entry(1), &Place::Before(entry(4))).unwrap()), ["u2", "u3", "u1", "u4", "u5"]);
    }

    #[test]
    fn moves_an_entry_behind_another_one() {
        assert_eq!(uids(&rearranged(&next(), &entry(3), &Place::After(entry(5))).unwrap()), ["u1", "u2", "u4", "u5", "u3"]);
    }

    #[test]
    fn makes_an_entry_put_among_what_the_user_queued_one_of_those() {
        let result = rearranged(&next(), &entry(4), &Place::Before(entry(2))).unwrap();
        assert_eq!(uids(&result), ["u1", "u4", "u2", "u3", "u5"]);
        assert_eq!(result[1].provider, "queue");
        assert_eq!(result[1].metadata["title"], "T4");
        assert_eq!(result[1].metadata["is_queued"], "true");
        // Behind them, it stays what it was.
        assert_eq!(rearranged(&next(), &entry(4), &Place::Before(entry(3))).unwrap()[2].provider, "context");
    }

    #[test]
    fn leaves_the_other_entries_as_they_were() {
        let result = rearranged(&next(), &entry(5), &Place::Before(entry(1))).unwrap();
        assert_eq!(result[1], next()[0]);
        assert_eq!(result[4], next()[3]);
    }

    #[test]
    fn gives_nothing_for_an_entry_that_is_gone() {
        assert!(rearranged(&next(), &entry(9), &Place::Before(entry(1))).is_none());
        assert!(rearranged(&next(), &entry(1), &Place::Before(entry(9))).is_none());
    }

    #[test]
    fn tells_entries_of_the_same_track_apart_by_their_uid() {
        let twice = [raw(1, "context"), ProvidedTrack { uid: "again".into(), ..raw(1, "context") }, raw(2, "context")];
        let again = QueueEntry { uid: Some("again".into()), ..entry(1) };
        assert_eq!(uids(&rearranged(&twice, &again, &Place::Before(entry(1))).unwrap()), ["again", "u1", "u2"]);
    }

    #[test]
    fn says_whether_an_entry_is_where_it_was_meant_to_go() {
        let next = [raw(1, "context"), raw(2, "context"), raw(3, "context")];
        assert!(is_at(&next, &entry(2), &Place::Before(entry(3))));
        assert!(is_at(&next, &entry(2), &Place::After(entry(1))));
        assert!(!is_at(&next, &entry(1), &Place::After(entry(3))));
        assert!(!is_at(&next, &entry(9), &Place::Before(entry(1))));
    }

    #[test]
    fn reads_a_place_the_way_the_ui_writes_it() {
        let place: Place = serde_json::from_value(json!({ "before": { "uri": "spotify:track:1", "uid": "u1" } })).unwrap();
        assert_eq!(place, Place::Before(entry(1)));
        assert!(serde_json::from_value::<Place>(json!({ "after": { "uri": "x", "provider": "queue" } })).is_ok());
    }
}
