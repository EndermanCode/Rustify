//! Whether a playback state is worth telling the UI about, given the one it was told last.

use crate::protocol::PlayerState;

/// What the UI was last told, as far as it matters for the next time.
pub struct Told {
    /// The state but for the position and its time, which are zero.
    rest: PlayerState,
    position_ms: u64,
    at: u64,
}

/// The UI's idea of the position and the real one may be this far apart before it is corrected.
const DRIFT_MS: u64 = 300;
/// The state is told at least this often, changed or not, to be sure.
const AT_LEAST_EVERY_MS: u64 = 10_000;

/// What to remember of `state` if the UI should be told of it, none if it would be no news. The position
/// moves on by itself while a track plays, and the UI works it out from the last state it was told; that
/// alone is no news, unless the two have drifted apart, as after a stall or a seek.
pub fn news(told: Option<&Told>, state: &PlayerState) -> Option<Told> {
    let rest = PlayerState { position_ms: 0, at: 0, ..state.clone() };
    if let Some(told) = told {
        let passed = state.at.saturating_sub(told.at);
        if told.rest == rest && passed < AT_LEAST_EVERY_MS {
            let expected = told.position_ms + if rest.is_playing { passed } else { 0 };
            if state.position_ms.abs_diff(expected) < DRIFT_MS {
                return None;
            }
        }
    }
    Some(Told { rest, position_ms: state.position_ms, at: state.at })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::Track;

    fn state(position_ms: u64, at: u64) -> PlayerState {
        let track = Track { uri: "spotify:track:1".into(), name: "Song".into(), duration_ms: 200_000, ..Default::default() };
        PlayerState { track: Some(track), is_playing: true, position_ms, at, volume: Some(0.5), active_here: true, ..Default::default() }
    }

    fn paused(position_ms: u64, at: u64) -> PlayerState {
        PlayerState { is_playing: false, ..state(position_ms, at) }
    }

    #[test]
    fn tells_the_first_state_there_is() {
        assert!(news(None, &state(10_000, 1000)).is_some());
    }

    #[test]
    fn is_silent_while_a_track_simply_plays_on() {
        let told = news(None, &state(10_000, 1000));
        assert!(news(told.as_ref(), &state(11_000, 2000)).is_none());
        assert!(news(told.as_ref(), &state(14_950, 6000)).is_none());
    }

    #[test]
    fn is_silent_while_nothing_happens_to_a_paused_track() {
        let told = news(None, &paused(10_000, 1000));
        assert!(news(told.as_ref(), &paused(10_000, 5000)).is_none());
    }

    #[test]
    fn tells_of_a_seek_and_of_playback_that_fell_behind() {
        let told = news(None, &state(10_000, 1000));
        assert!(news(told.as_ref(), &state(60_000, 2000)).is_some());
        // A second passed, the track moved half of one: it stalled.
        assert!(news(told.as_ref(), &state(10_500, 2000)).is_some());
        let told = news(None, &paused(10_000, 1000));
        assert!(news(told.as_ref(), &paused(30_000, 2000)).is_some());
    }

    #[test]
    fn tells_of_anything_else_that_changed() {
        let told = news(None, &state(10_000, 1000));
        let later = || state(11_000, 2000);
        let renamed = Track { name: "Other".into(), ..later().track.unwrap() };
        for other in [
            PlayerState { is_playing: false, ..later() },
            PlayerState { volume: Some(0.6), ..later() },
            PlayerState { shuffle: true, ..later() },
            PlayerState { queue: vec![Track::default()], ..later() },
            PlayerState { track: Some(renamed), ..later() },
        ] {
            assert!(news(told.as_ref(), &other).is_some());
        }
    }

    #[test]
    fn tells_the_state_again_after_a_while_changed_or_not() {
        let told = news(None, &state(10_000, 1000));
        assert!(news(told.as_ref(), &state(19_900, 10_900)).is_none());
        assert!(news(told.as_ref(), &state(20_000, 11_000)).is_some());
    }

    #[test]
    fn measures_against_the_state_that_was_told_not_the_one_that_was_skipped() {
        let told = news(None, &state(10_000, 1000));
        // Each step is within what is allowed; together they are not.
        assert!(news(told.as_ref(), &state(10_800, 2000)).is_none());
        assert!(news(told.as_ref(), &state(11_600, 3000)).is_some());
    }
}
