//! What the stage makes of different kinds of music. The music is made up (see support/synth.rs), but it
//! is sound, run through the same filters as in the app, so these tests stand for what a listener sees.

mod support;

use support::{
    listen::{gaps, listen, listen_with, mean, spread, Heard},
    synth::{breakbeat, house, pad, rumble, scattered, sequence, silence, wall, wall_with, Wall},
};

/// Where the first kick of the made-up music falls, in milliseconds.
const FIRST_KICK: f64 = 7.0;

/// How far each beat is from the nearest kick; negative is early.
fn offsets(beats: &[f64], bpm: f64) -> Vec<f64> {
    let period = 60_000.0 / bpm;
    beats
        .iter()
        .map(|t| {
            let late = (((t - FIRST_KICK) % period) + period) % period;
            if late > period / 2.0 {
                late - period
            } else {
                late
            }
        })
        .collect()
}

fn from(times: &[f64], start: f64) -> Vec<f64> {
    times.iter().copied().filter(|&t| t >= start).collect()
}

fn between(times: &[f64], start: f64, end: f64) -> usize {
    times.iter().filter(|&&t| t >= start && t < end).count()
}

fn longest(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::NEG_INFINITY, f64::max)
}

fn shortest(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::INFINITY, f64::min)
}

fn near(value: f64, wanted: f64, within: f64) -> bool {
    (value - wanted).abs() < within
}

// Hard techno: a kick whose bass never lets up.

fn keeps_time_at(bpm: f64) {
    let heard = listen(&wall(bpm, 16.0));
    let period = 60_000.0 / bpm;
    assert!(near(heard.seconds[5].tempo, bpm, 1.5), "{bpm}: {} after six seconds", heard.seconds[5].tempo);
    assert!(near(heard.last.tempo, bpm, 1.5), "{bpm}: {} at the end", heard.last.tempo);
    // Over the last eight seconds: every beat, evenly, and on the kick.
    let late = from(&heard.beats, 8000.0);
    assert!((late.len() as f64 - 8000.0 / period).abs() <= 1.0, "{bpm}: {} beats", late.len());
    assert!(spread(&gaps(&late, 0.0)) <= 12.0, "{bpm}");
    assert!(longest(&gaps(&late, 0.0)) <= period + 25.0, "{bpm}");
    let off = mean(&offsets(&late, bpm));
    assert!(off > -30.0 && off < 35.0, "{bpm}: {off} ms off the kick");
    // And it does not wait for the tempo to be found: there are beats from the first bar.
    assert!(between(&heard.beats, 0.0, 4000.0) as f64 >= 0.8 * (4000.0 / period), "{bpm}");
}

fn is_at_full_mood_within_six_seconds_at(bpm: f64) {
    let heard = listen(&wall(bpm, 8.0));
    assert_eq!((heard.seconds[5].mood, heard.last.mood), (2, 2), "{bpm}");
}

#[test]
fn keeps_time_at_150_bpm() {
    keeps_time_at(150.0);
}

#[test]
fn keeps_time_at_175_bpm() {
    keeps_time_at(175.0);
}

#[test]
fn keeps_time_at_190_bpm() {
    keeps_time_at(190.0);
}

#[test]
fn keeps_time_at_210_bpm() {
    keeps_time_at(210.0);
}

#[test]
fn is_at_full_mood_within_six_seconds() {
    for bpm in [150.0, 175.0, 190.0, 210.0] {
        is_at_full_mood_within_six_seconds_at(bpm);
    }
}

fn still_finds_every_beat(bpm: f64, kind: Wall) {
    let heard = listen(&wall_with(bpm, 16.0, kind));
    let late = from(&heard.beats, 8000.0);
    assert!(near(heard.last.tempo, bpm, 1.5), "{}", heard.last.tempo);
    assert!((late.len() as f64 - (8000.0 * bpm) / 60_000.0).abs() <= 1.0, "{} beats", late.len());
    assert_eq!(heard.last.mood, 2);
}

#[test]
fn still_finds_every_beat_with_a_lead_and_noise_over_it() {
    still_finds_every_beat(190.0, Wall { masked: true, ..Wall::default() });
}

#[test]
fn still_finds_every_beat_with_a_kick_that_has_hardly_any_attack() {
    still_finds_every_beat(180.0, Wall { soft: true, ..Wall::default() });
}

#[test]
fn still_finds_every_beat_with_fizz_and_a_ride_on_top() {
    still_finds_every_beat(200.0, Wall { bright: true, ..Wall::default() });
}

#[test]
fn flashes_on_every_beat_up_to_175_bpm_and_on_every_second_one_above() {
    let even = |bpm: f64| mean(&gaps(&listen(&wall(bpm, 14.0)).pulses, 7000.0));
    for (bpm, apart) in [(150.0, 400.0), (175.0, 343.0), (190.0, 632.0), (210.0, 571.0)] {
        assert!(near(even(bpm), apart, 5.0), "{bpm}: {}", even(bpm));
    }
}

#[test]
fn never_flashes_more_than_three_times_a_second() {
    let sounds = [
        wall(175.0, 14.0),
        wall(210.0, 14.0),
        wall_with(190.0, 14.0, Wall { masked: true, ..Wall::default() }),
        sequence(&[wall(150.0, 8.0), wall(200.0, 8.0)]),
        scattered(14.0),
        breakbeat(174.0, 14.0),
    ];
    for (which, sound) in sounds.iter().enumerate() {
        assert!(shortest(&gaps(&listen(sound).pulses, 0.0)) >= 320.0, "sound {which}");
    }
}

#[test]
fn reads_the_same_at_any_volume() {
    let sound = wall(190.0, 12.0);
    let loud = listen(&sound);
    let quiet = listen_with(&sound, 0.02, |_| false);
    assert_eq!(quiet.beats, loud.beats);
    assert_eq!(quiet.last.mood, loud.last.mood);
}

#[test]
fn copes_with_readings_that_go_missing() {
    let heard = listen_with(&wall(190.0, 16.0), 1.0, |i| i % 7 == 3);
    assert!(near(heard.last.tempo, 190.0, 1.5), "{}", heard.last.tempo);
    assert!((from(&heard.beats, 8000.0).len() as f64 - 25.0).abs() <= 2.0);
}

#[test]
fn follows_a_change_of_tempo_in_the_middle_of_the_music_within_eight_seconds() {
    let heard = listen(&sequence(&[wall(150.0, 12.0), wall(200.0, 9.0)]));
    assert!(near(heard.seconds[11].tempo, 150.0, 1.5));
    assert!(near(heard.seconds[19].tempo, 200.0, 1.5));
    // On the way there it lets go of the old tempo rather than beating it against the music for long,
    // and beats keep coming throughout.
    for second in [16, 17, 18] {
        let tempo = heard.seconds[second].tempo;
        assert!([0.0, 100.0, 200.0].iter().any(|&bpm| near(tempo, bpm, 1.5)), "second {second}: {tempo}");
    }
    for second in 12..21 {
        assert!(between(&heard.beats, f64::from(second) * 1000.0, f64::from(second + 1) * 1000.0) >= 1, "second {second}");
    }
}

// Other music.

#[test]
fn keeps_time_with_a_house_beat_and_is_at_full_mood() {
    let heard = listen(&house(124.0, 16.0));
    assert!(near(heard.last.tempo, 124.0, 1.5), "{}", heard.last.tempo);
    assert!(spread(&gaps(&heard.beats, 8000.0)) <= 12.0);
    assert_eq!(heard.seconds[7].mood, 2);
}

#[test]
fn does_not_take_a_slow_beat_with_a_bass_note_between_the_kicks_for_twice_the_tempo() {
    let tempo = listen(&house(100.0, 16.0)).last.tempo;
    assert!(near(tempo, 100.0, 1.5), "{tempo}");
}

#[test]
fn finds_a_steady_pulse_in_a_breakbeat_at_its_tempo_or_half_of_it() {
    let heard = listen(&breakbeat(174.0, 16.0));
    assert!([87.0, 174.0].iter().any(|&bpm| near(heard.last.tempo, bpm, 2.0)), "{}", heard.last.tempo);
    assert!(spread(&gaps(&heard.beats, 8000.0)) <= 20.0);
}

fn all(heard: &Heard, holds: impl Fn(&rustify_loopback::stage::Signal) -> bool) -> bool {
    heard.seconds.iter().all(holds)
}

#[test]
fn finds_no_beat_in_held_chords_and_stays_calm() {
    let heard = listen(&pad(20.0));
    // The chord setting in is a moment that stands out; after that nothing does.
    assert!(heard.beats.iter().all(|&t| t <= 500.0), "{:?}", heard.beats);
    assert_eq!(heard.last.drops, 0);
    assert!(all(&heard, |s| s.mood == 0));
}

#[test]
fn finds_no_tempo_in_noise() {
    let heard = listen(&rumble(20.0));
    assert!(all(&heard, |s| s.tempo == 0.0));
    assert!(heard.beats.len() <= 2, "{:?}", heard.beats);
}

#[test]
fn counts_hits_that_come_at_no_tempo_one_by_one_and_takes_none_of_them_for_a_drop() {
    let heard = listen(&scattered(20.0));
    assert!(all(&heard, |s| s.tempo == 0.0));
    assert!(heard.beats.len() > 20);
    assert_eq!(heard.last.drops, 0);
}

// When the beat goes away and comes back.

#[test]
fn stops_with_the_kick_calms_down_and_is_back_on_the_first_beat_with_a_drop() {
    let heard = listen(&sequence(&[wall(190.0, 12.0), pad(8.0), wall(190.0, 8.0)]));
    // A beat or two more than there were, at most; then none until the kick returns.
    assert!(heard.beats.iter().filter(|&&t| t > 12_050.0 && t < 20_000.0).count() <= 3);
    assert!(!heard.beats.iter().any(|&t| t > 13_500.0 && t < 20_000.0));
    assert_eq!(heard.seconds[19].mood, 0);
    let back = heard.beats.iter().find(|&&t| t >= 20_000.0).expect("a beat after the kick returned");
    assert!(back - 20_000.0 <= 60.0, "{back}");
    assert_eq!(heard.last.drops, 1);
    assert_eq!(heard.seconds[21].mood, 2);
    // After the return every beat again.
    assert!((from(&heard.beats, 22_000.0).len() as f64 - 19.0).abs() <= 1.0);
}

#[test]
fn takes_the_kick_coming_back_after_a_moment_of_silence_for_a_drop() {
    let heard = listen(&sequence(&[wall(190.0, 12.0), silence(0.4), wall(190.0, 8.0)]));
    assert_eq!(heard.seconds[11].drops, 0);
    assert_eq!(heard.last.drops, 1);
    let back = heard.beats.iter().find(|&&t| t >= 12_400.0).expect("a beat after the silence");
    assert!(back - 12_400.0 <= 60.0, "{back}");
}

#[test]
fn finds_no_drop_in_a_wall_that_just_keeps_going() {
    assert_eq!(listen(&wall(190.0, 30.0)).last.drops, 0);
}
