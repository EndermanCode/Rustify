//! Listens to what the default output device is playing ("loopback").

/// Listens until `stop` is set or `on_poll` returns false. `on_poll` is called every few milliseconds
/// with the readings that became complete since the last call: fifty a second while there is sound,
/// none in silence or while the device cannot be reached. Blocks, so it wants a thread of its own.
/// Trouble (no device, a device that went away) is reported to `log` and tried again; the output device
/// being switched is followed.
#[cfg(not(windows))]
pub fn run(_stop: &std::sync::atomic::AtomicBool, _on_poll: impl FnMut(&[[f32; 6]]) -> bool, mut log: impl FnMut(&str)) {
    log("listening to the output is only possible on Windows");
}

#[cfg(windows)]
pub use windows::run;

#[cfg(windows)]
mod windows {
    use crate::dsp::{mono, Format, Meter};
    use std::{
        collections::VecDeque,
        error::Error,
        sync::atomic::{AtomicBool, Ordering},
        thread::sleep,
        time::{Duration, Instant},
    };
    use wasapi::{initialize_mta, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

    const POLL: Duration = Duration::from_millis(10);
    const DEVICE_CHECK: Duration = Duration::from_secs(2);
    /// Half a second, in units of 100 ns: room enough if this thread is ever held up.
    const BUFFER_HNS: i64 = 5_000_000;
    /// Below this a reading is silence.
    const SILENCE: f32 = 1e-7;
    /// This many silent readings are still passed on, so that the listener sees the sound end.
    const SILENT_READINGS: u32 = 5;
    const RETRY_FIRST: Duration = Duration::from_secs(1);
    const RETRY_MAX: Duration = Duration::from_secs(5);
    /// A stream that held this long was working; trouble after it is new trouble.
    const SETTLED: Duration = Duration::from_secs(10);

    enum End {
        Stopped,
        DeviceChanged,
    }

    pub fn run(stop: &AtomicBool, mut on_poll: impl FnMut(&[[f32; 6]]) -> bool, mut log: impl FnMut(&str)) {
        // Already initialised is fine too; a real failure shows up in the first call below.
        let _ = initialize_mta();
        let mut reported = String::new();
        let mut wait = RETRY_FIRST;
        while !stop.load(Ordering::Relaxed) {
            let started = Instant::now();
            match listen(stop, &mut on_poll, &mut log) {
                Ok(End::Stopped) => break,
                Ok(End::DeviceChanged) => {
                    log("output device changed");
                    reported.clear();
                    wait = RETRY_FIRST;
                }
                Err(err) => {
                    if started.elapsed() > SETTLED {
                        reported.clear();
                        wait = RETRY_FIRST;
                    }
                    // The same trouble every few seconds is said once.
                    let text = err.to_string();
                    if text != reported {
                        log(&format!("cannot listen: {text}"));
                        reported = text;
                    }
                    // Whoever is listening goes on being asked, so that what they show dies away
                    // instead of standing still.
                    let until = Instant::now() + wait;
                    let mut wanted = true;
                    while wanted && Instant::now() < until && !stop.load(Ordering::Relaxed) {
                        wanted = on_poll(&[]);
                        sleep(POLL);
                    }
                    if !wanted {
                        break;
                    }
                    wait = (wait * 2).min(RETRY_MAX);
                }
            }
        }
        log("stopped listening");
    }

    fn listen(stop: &AtomicBool, on_poll: &mut impl FnMut(&[[f32; 6]]) -> bool, log: &mut impl FnMut(&str)) -> Result<End, Box<dyn Error>> {
        let enumerator = DeviceEnumerator::new()?;
        let device = enumerator.get_default_device(Direction::Render)?;
        let id = device.get_id()?;
        let mut client = device.get_iaudioclient()?;
        let mode = |autoconvert| StreamMode::PollingShared { autoconvert, buffer_duration_hns: BUFFER_HNS };

        // Asking for the format the device mixes in always works; a device with a format this code
        // cannot read is asked to convert instead.
        let mix = client.get_mixformat()?;
        let mut layout = layout_of(&mix);
        if layout.is_some_and(|l| l.readable()) {
            client.initialize_client(&mix, Direction::Capture, mode(false), None)?;
        } else {
            let plain = WaveFormat::new(32, 32, SampleType::Float, 48_000, 2, None);
            client.initialize_client(&plain, Direction::Capture, mode(true), None)?;
            layout = layout_of(&plain);
        }
        let layout = layout.filter(|l| l.readable()).ok_or("the device's sound format cannot be read")?;

        let capture = client.get_audiocaptureclient()?;
        client.start_stream()?;
        log(&format!("listening: {} Hz, {} channels, {} bit {}", layout.rate, layout.channels, layout.bytes * 8, if layout.float { "float" } else { "integer" }));

        let mut bytes = VecDeque::new();
        let mut samples = Vec::new();
        let mut readings = Vec::new();
        let mut meter = Meter::new(layout.rate);
        let mut silent = 0u32;
        let mut checked = Instant::now();
        let end = loop {
            if stop.load(Ordering::Relaxed) {
                break End::Stopped;
            }
            // While nothing plays, the system hands over nothing at all.
            while capture.get_next_packet_size()?.unwrap_or(0) > 0 {
                capture.read_from_device_to_deque(&mut bytes)?;
            }
            let whole = bytes.len() - bytes.len() % layout.frame_bytes();
            samples.clear();
            mono(&bytes.make_contiguous()[..whole], &layout, &mut samples);
            bytes.drain(..whole);
            readings.clear();
            for &sample in &samples {
                if let Some(reading) = meter.push(sample) {
                    silent = if reading[1] < SILENCE { silent + 1 } else { 0 };
                    if silent <= SILENT_READINGS {
                        readings.push(reading);
                    }
                }
            }
            if !on_poll(&readings) {
                break End::Stopped;
            }
            if checked.elapsed() >= DEVICE_CHECK {
                checked = Instant::now();
                if enumerator.get_default_device(Direction::Render)?.get_id()? != id {
                    break End::DeviceChanged;
                }
            }
            sleep(POLL);
        };
        let _ = client.stop_stream();
        Ok(end)
    }

    fn layout_of(format: &WaveFormat) -> Option<Format> {
        Some(Format {
            rate: format.get_samplespersec(),
            channels: usize::from(format.get_nchannels()),
            bytes: usize::from(format.get_bitspersample() / 8),
            float: matches!(format.get_subformat().ok()?, SampleType::Float),
        })
    }
}
