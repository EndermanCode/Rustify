//! The way to the loudspeaker. librespot's own gives up, or takes the whole app with it, when there is no
//! sound device or the one in use goes away. This one looks for another, and if there is none the player
//! pauses and the user is told why.

use librespot_playback::{
    audio_backend::{Sink, SinkError, SinkResult},
    convert::Converter,
    decoder::AudioPacket,
    NUM_CHANNELS, SAMPLE_RATE,
};
use rodio::cpal::{
    self,
    traits::{DeviceTrait, HostTrait},
};
use std::{
    collections::VecDeque,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::sleep,
    time::{Duration, Instant},
};

/// How much sound is kept ready. A change of the volume is heard after this long.
const AHEAD: usize = (SAMPLE_RATE as usize / 1000) * 250 * NUM_CHANNELS as usize;
/// A device that has not played anything for this long is as good as gone.
const STALLED: Duration = Duration::from_secs(3);
/// How often to look whether the system now plays through another device.
const LOOK_AGAIN: Duration = Duration::from_secs(2);
const MOMENT: Duration = Duration::from_millis(5);

/// An open sound device.
pub trait Speaker {
    fn append(&mut self, samples: &[f32]);
    /// How many of the samples handed over have not been played yet.
    fn left(&mut self) -> usize;
    fn play(&mut self);
    fn pause(&mut self);
    /// Whether this is no longer the device to play through.
    fn is_gone(&mut self) -> bool;
}

pub type Open = Box<dyn Fn() -> Result<Box<dyn Speaker>, String> + Send>;
/// Told of a problem in words for the user, and with none once there is sound again.
pub type Tell = Arc<dyn Fn(Option<String>) + Send + Sync>;

pub struct Output {
    open: Open,
    tell: Tell,
    speaker: Option<Box<dyn Speaker>>,
}

impl Output {
    pub fn new(open: Open, tell: Tell) -> Self {
        Self { open, tell, speaker: None }
    }

    /// The device to play through, opened if need be.
    fn speaker(&mut self) -> SinkResult<&mut Box<dyn Speaker>> {
        if self.speaker.as_mut().is_some_and(|speaker| speaker.is_gone()) {
            self.speaker = None;
        }
        if self.speaker.is_none() {
            // Sound drivers fail in many ways; none of them may take the player's thread along.
            let opened = catch_unwind(AssertUnwindSafe(|| (self.open)())).unwrap_or_else(|_| Err("panic".into()));
            match opened {
                Ok(mut speaker) => {
                    speaker.play();
                    self.speaker = Some(speaker);
                    (self.tell)(None);
                }
                Err(err) => {
                    log::warn!("no sound device: {err}");
                    (self.tell)(Some("Kein Gerät für die Tonausgabe gefunden. Schließ Lautsprecher oder Kopfhörer an und drück auf Wiedergabe.".into()));
                    // The player answers this by pausing.
                    return Err(SinkError::NotConnected(err));
                }
            }
        }
        self.speaker.as_mut().ok_or_else(|| SinkError::NotConnected(String::new()))
    }

    /// Waits until at most `samples` are left. False if the device stopped playing.
    fn wait(speaker: &mut Box<dyn Speaker>, samples: usize) -> bool {
        let (mut left, mut moved) = (speaker.left(), Instant::now());
        while left > samples {
            sleep(MOMENT);
            let now = speaker.left();
            if now < left {
                (left, moved) = (now, Instant::now());
            } else if moved.elapsed() > STALLED {
                return false;
            }
        }
        true
    }
}

impl Sink for Output {
    /// Never fails, and neither does `stop`: to that the player has no answer but to end the process. It
    /// does have one when writing fails, so that is where the device is opened.
    fn start(&mut self) -> SinkResult<()> {
        if let Some(speaker) = &mut self.speaker {
            speaker.play();
        }
        Ok(())
    }

    fn stop(&mut self) -> SinkResult<()> {
        if let Some(mut speaker) = self.speaker.take() {
            let played = Self::wait(&mut speaker, 0);
            speaker.pause();
            if played {
                self.speaker = Some(speaker);
            }
        }
        Ok(())
    }

    fn write(&mut self, packet: AudioPacket, converter: &mut Converter) -> SinkResult<()> {
        let samples = packet.samples().map_err(|err| SinkError::OnWrite(err.to_string()))?;
        let samples = converter.f64_to_f32(samples);
        let speaker = self.speaker()?;
        speaker.append(&samples);
        if !Self::wait(speaker, AHEAD) {
            self.speaker = None;
            // Tried at once, so that what comes next is heard from another device if there is one.
            self.speaker()?;
        }
        Ok(())
    }
}

/// The system's default device, whichever that is at the moment.
struct Loudspeaker {
    sink: rodio::Sink,
    _stream: rodio::OutputStream,
    /// How long the pieces are that the sink has not finished.
    pieces: VecDeque<usize>,
    failed: Arc<AtomicBool>,
    name: Option<String>,
    looked: Instant,
}

fn default_name() -> Option<String> {
    cpal::default_host().default_output_device()?.name().ok()
}

pub fn open_default() -> Result<Box<dyn Speaker>, String> {
    let device = cpal::default_host().default_output_device().ok_or("none")?;
    let name = device.name().ok();
    let usual = device.default_output_config().map_err(|err| err.to_string())?;
    // As the music is, if the device can do that, so that nothing has to be converted.
    let config = device
        .supported_output_configs()
        .map_err(|err| err.to_string())?
        .filter(|range| range.channels() == u16::from(NUM_CHANNELS) && range.sample_format() == usual.sample_format())
        .find_map(|range| range.try_with_sample_rate(cpal::SampleRate(SAMPLE_RATE)))
        .unwrap_or(usual);
    let failed = Arc::new(AtomicBool::new(false));
    let on_error = {
        let failed = failed.clone();
        move |_| failed.store(true, Ordering::Relaxed)
    };
    let builder = rodio::OutputStreamBuilder::from_device(device).map_err(|err| err.to_string())?;
    let mut stream = builder.with_supported_config(&config).with_error_callback(on_error).open_stream().map_err(|err| err.to_string())?;
    stream.log_on_drop(false);
    let sink = rodio::Sink::connect_new(stream.mixer());
    Ok(Box::new(Loudspeaker { sink, _stream: stream, pieces: VecDeque::new(), failed, name, looked: Instant::now() }))
}

impl Speaker for Loudspeaker {
    fn append(&mut self, samples: &[f32]) {
        self.sink.append(rodio::buffer::SamplesBuffer::new(u16::from(NUM_CHANNELS), SAMPLE_RATE, samples));
        self.pieces.push_back(samples.len());
    }

    fn left(&mut self) -> usize {
        while self.pieces.len() > self.sink.len() {
            self.pieces.pop_front();
        }
        self.pieces.iter().sum()
    }

    fn play(&mut self) {
        self.sink.play();
    }

    fn pause(&mut self) {
        self.sink.pause();
    }

    fn is_gone(&mut self) -> bool {
        if self.failed.load(Ordering::Relaxed) {
            return true;
        }
        if self.looked.elapsed() < LOOK_AGAIN {
            return false;
        }
        self.looked = Instant::now();
        // None for a moment while devices are being switched; what is open plays on until there is one.
        default_name().is_some_and(|name| Some(name) != self.name)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use librespot_playback::dither::{mk_ditherer, TriangularDitherer};
    use std::sync::Mutex;

    /// The samples of one second.
    const SECOND: usize = SAMPLE_RATE as usize * NUM_CHANNELS as usize;

    /// Plays nothing and keeps everything, as fast as it comes.
    #[derive(Default, Clone)]
    pub struct Tape {
        pub samples: Arc<Mutex<Vec<f32>>>,
        /// plays what it gets, or never does
        pub stuck: Arc<AtomicBool>,
        pub gone: Arc<AtomicBool>,
        pub missing: Arc<AtomicBool>,
        pub opened: Arc<Mutex<u32>>,
        /// plays no faster than one could listen
        pub in_time: bool,
        /// until when that takes, for what it was given so far
        until: Arc<Mutex<Option<Instant>>>,
    }

    impl Speaker for Tape {
        fn append(&mut self, samples: &[f32]) {
            self.samples.lock().unwrap().extend_from_slice(samples);
            let mut until = self.until.lock().unwrap();
            let length = Duration::from_secs_f64(samples.len() as f64 / SECOND as f64);
            *until = Some(until.unwrap_or_else(Instant::now).max(Instant::now()) + length);
        }
        fn left(&mut self) -> usize {
            if self.stuck.load(Ordering::Relaxed) {
                return usize::MAX;
            }
            let left = self.until.lock().unwrap().map_or(Duration::ZERO, |until| until.saturating_duration_since(Instant::now()));
            if self.in_time { (left.as_secs_f64() * SECOND as f64) as usize } else { 0 }
        }
        fn play(&mut self) {}
        fn pause(&mut self) {}
        fn is_gone(&mut self) -> bool {
            self.gone.swap(false, Ordering::Relaxed)
        }
    }

    impl Tape {
        pub fn opener(&self) -> Open {
            let tape = self.clone();
            Box::new(move || {
                if tape.missing.load(Ordering::Relaxed) {
                    panic!("as some drivers do");
                }
                *tape.opened.lock().unwrap() += 1;
                tape.stuck.store(false, Ordering::Relaxed);
                Ok(Box::new(tape.clone()))
            })
        }
    }

    struct Scene {
        output: Output,
        tape: Tape,
        told: Arc<Mutex<Vec<bool>>>,
        converter: Converter,
    }

    fn scene() -> Scene {
        let (tape, told) = (Tape::default(), Arc::new(Mutex::new(Vec::new())));
        let tell: Tell = {
            let told = told.clone();
            Arc::new(move |problem| told.lock().unwrap().push(problem.is_some()))
        };
        Scene { output: Output::new(tape.opener(), tell), tape, told, converter: Converter::new(Some(mk_ditherer::<TriangularDitherer>)) }
    }

    impl Scene {
        fn write(&mut self) -> bool {
            self.output.write(AudioPacket::Samples(vec![0.25; 64]), &mut self.converter).is_ok()
        }
    }

    #[test]
    fn without_a_device_it_says_so_and_goes_on_once_there_is_one() {
        let mut scene = scene();
        scene.tape.missing.store(true, Ordering::Relaxed);
        assert!(scene.output.start().is_ok());
        assert!(!scene.write());
        assert!(scene.output.stop().is_ok());
        scene.tape.missing.store(false, Ordering::Relaxed);
        assert!(scene.output.start().is_ok() && scene.write());
        assert_eq!(*scene.told.lock().unwrap(), [true, false]);
        assert_eq!(scene.tape.samples.lock().unwrap().len(), 64);
    }

    #[test]
    fn changes_to_another_device_when_the_one_in_use_goes_away() {
        let mut scene = scene();
        assert!(scene.write());
        scene.tape.gone.store(true, Ordering::Relaxed);
        assert!(scene.write());
        assert_eq!(*scene.tape.opened.lock().unwrap(), 2);
        assert_eq!(scene.tape.samples.lock().unwrap().len(), 128);
    }

    #[test]
    fn does_not_wait_for_ever_for_a_device_that_stopped_playing() {
        let mut scene = scene();
        assert!(scene.write());
        scene.tape.stuck.store(true, Ordering::Relaxed);
        let began = Instant::now();
        assert!(scene.write());
        assert_eq!(*scene.tape.opened.lock().unwrap(), 2);
        scene.tape.stuck.store(true, Ordering::Relaxed);
        assert!(scene.output.stop().is_ok());
        assert!(began.elapsed() < STALLED * 3);
    }

    /// The whole way of the sound but for Spotify at its one end and the loudspeaker at the other: a file
    /// of three seconds of a tone and three of silence goes through the player.
    mod sound {
        use super::*;
        use librespot_core::{Session, SessionConfig, SpotifyUri};
        use librespot_playback::{
            config::{PlayerConfig, VolumeCtrl},
            mixer::{softmixer::SoftMixer, Mixer, MixerConfig},
            player::{Player, PlayerEvent, PlayerEventChannel},
        };

        struct Scene {
            player: Arc<Player>,
            events: PlayerEventChannel,
            mixer: SoftMixer,
            tape: Tape,
            problems: Arc<Mutex<Vec<bool>>>,
        }

        fn scene() -> Scene {
            let tape = Tape { in_time: true, ..Default::default() };
            let mixer = SoftMixer::open(MixerConfig { volume_ctrl: VolumeCtrl::Linear, ..Default::default() }).unwrap();
            mixer.set_volume(u16::MAX);
            let config = PlayerConfig { local_file_directories: vec![concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures").into()], ..Default::default() };
            let (open, problems) = (tape.opener(), Arc::new(Mutex::new(Vec::new())));
            let tell = problems.clone();
            let player = Player::new(config, Session::new(SessionConfig::default(), None), mixer.get_soft_volume(), move || {
                Box::new(Output::new(open, Arc::new(move |problem| tell.lock().unwrap().push(problem.is_some()))))
            });
            let events = player.get_player_event_channel();
            Scene { player, events, mixer, tape, problems }
        }

        fn tone() -> SpotifyUri {
            SpotifyUri::Local { artist: "Test".into(), album_title: "Fixture".into(), track_title: "Ton".into(), duration: Duration::from_secs(6) }
        }

        impl Scene {
            async fn wait_for(&mut self, wanted: fn(&PlayerEvent) -> bool) {
                let look = async {
                    while let Some(event) = self.events.recv().await {
                        if wanted(&event) {
                            return;
                        }
                    }
                    panic!("the player ended");
                };
                tokio::time::timeout(Duration::from_secs(10), look).await.expect("it never happened");
            }

            fn heard(&self) -> usize {
                self.tape.samples.lock().unwrap().len()
            }

            /// How loud the last moment was.
            fn level(&self) -> f32 {
                let samples = self.tape.samples.lock().unwrap();
                samples[samples.len().saturating_sub(SECOND / 20)..].iter().fold(0.0, |most, sample| most.max(sample.abs()))
            }
        }

        async fn listen(ms: u64) {
            tokio::time::sleep(Duration::from_millis(ms)).await;
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn plays_pauses_seeks_and_changes_the_volume() {
            let mut scene = scene();
            scene.player.load(tone(), true, 0);
            scene.wait_for(|event| matches!(event, PlayerEvent::Playing { .. })).await;
            listen(700).await;
            assert!(scene.heard() > SECOND / 2, "{} samples", scene.heard());
            assert!((0.4..0.6).contains(&scene.level()), "level {}", scene.level());

            scene.mixer.set_volume(u16::MAX / 4);
            listen(400).await;
            assert!((0.08..0.16).contains(&scene.level()), "level {}", scene.level());

            scene.player.pause();
            scene.wait_for(|event| matches!(event, PlayerEvent::Paused { .. })).await;
            listen(100).await;
            let before = scene.heard();
            listen(300).await;
            assert_eq!(scene.heard(), before);

            scene.player.play();
            scene.player.seek(4000);
            scene.wait_for(|event| matches!(event, PlayerEvent::Seeked { position_ms: 3900..=4100, .. })).await;
            listen(500).await;
            assert!(scene.heard() > before);
            assert!(scene.level() < 0.01, "level {}", scene.level());
            scene.wait_for(|event| matches!(event, PlayerEvent::EndOfTrack { .. })).await;
            assert!(!scene.player.is_invalid());
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn without_a_device_the_player_pauses_and_lives_on() {
            let mut scene = scene();
            scene.tape.missing.store(true, Ordering::Relaxed);
            scene.player.load(tone(), true, 0);
            scene.wait_for(|event| matches!(event, PlayerEvent::Paused { .. })).await;
            assert!(!scene.player.is_invalid());
            assert_eq!((scene.heard(), scene.problems.lock().unwrap().last()), (0, Some(&true)));
            // The headphones are plugged in, and the user presses play.
            scene.tape.missing.store(false, Ordering::Relaxed);
            scene.player.play();
            scene.wait_for(|event| matches!(event, PlayerEvent::Playing { .. })).await;
            listen(300).await;
            assert!(scene.heard() > 0);
            assert_eq!(scene.problems.lock().unwrap().last(), Some(&false));
            // And out again, with no other device to go to.
            scene.tape.missing.store(true, Ordering::Relaxed);
            scene.tape.gone.store(true, Ordering::Relaxed);
            scene.wait_for(|event| matches!(event, PlayerEvent::Paused { .. })).await;
            assert!(!scene.player.is_invalid());
        }
    }

    #[test]
    fn looking_for_the_real_device_never_panics() {
        // There is none where the tests run, usually.
        let told = Arc::new(Mutex::new(Vec::new()));
        let tell = told.clone();
        let mut output = Output::new(Box::new(open_default), Arc::new(move |problem| tell.lock().unwrap().push(problem.is_some())));
        assert!(output.start().is_ok());
        let opened = output.write(AudioPacket::Samples(vec![0.0; 64]), &mut Converter::new(Some(mk_ditherer::<TriangularDitherer>))).is_ok();
        assert_eq!(*told.lock().unwrap(), [!opened]);
        assert!(output.stop().is_ok());
    }
}
