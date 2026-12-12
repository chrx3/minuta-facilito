//! Microphone ("Yo") and system output ("Ellos") capture with cpal.
//!
//! "Ellos" uses cpal's loopback: on Windows an output device opened for input is captured with
//! WASAPI loopback; on macOS 14.2+ cpal records the default output through a Core Audio process tap.
//! WASAPI loopback delivers no packets while nothing plays, so each track is padded with silence
//! by wall clock: otherwise the offsets of "Ellos" would drift and the backend would misorder turns.
//!
//! Streams die when the device changes under them: Bluetooth headphones switch to the hands-free
//! profile (and a lower sample rate) when their microphone opens, and the user can switch outputs
//! mid-meeting. A dead stream is rebuilt from the current default device with backoff. Each track
//! keeps the sample rate it started with (a new stream at another rate is converted to it), and the
//! gap while reconnecting is filled with silence, so offsets stay continuous across rebuilds.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{ErrorKind, FromSample, Sample, SampleFormat, SizedSample};

use super::dsp::{is_silent, resample, Chunk, SpeechSegmenter, Track, TurnMerger};

/// Extra latency tolerated before a silent gap is filled.
const GAP_SLACK_SECONDS: f64 = 0.5;
/// How far behind "now" the filler stops, so real packets still in flight land after it.
const FILL_BEHIND_SECONDS: f64 = 0.3;
/// Delays between attempts to rebuild a dead stream; after the last one the track is given up.
const RETRY_DELAYS_MS: [u64; 7] = [200, 400, 800, 1500, 2500, 4000, 6000];
/// How often the default devices are compared with the ones being recorded.
const DEVICE_POLL: Duration = Duration::from_secs(1);

pub enum AudioEvent {
    Chunk(Chunk),
    /// A stream died and is being rebuilt; the track records silence meanwhile.
    Reconnecting(Track),
    Reconnected(Track),
    /// The "Ellos" stream could not be rebuilt; recording continues with the microphone only.
    SysLost(String),
    /// The microphone stream could not be rebuilt.
    MicError(String),
}

/// Peak levels per track, written by the audio threads and read by the UI.
#[derive(Default)]
pub struct Levels {
    mic: AtomicU32,
    sys: AtomicU32,
}

impl Levels {
    fn slot(&self, track: Track) -> &AtomicU32 {
        match track {
            Track::Mic => &self.mic,
            Track::Sys => &self.sys,
        }
    }
    fn store(&self, track: Track, peak: f32) {
        self.slot(track).store(peak.to_bits(), Ordering::Relaxed);
    }
    pub fn get(&self, track: Track) -> f32 {
        f32::from_bits(self.slot(track).load(Ordering::Relaxed))
    }
}

enum Msg {
    Data { stream: u64, samples: Vec<f32>, at: Instant },
    Failed { stream: u64, kind: ErrorKind, error: String },
    Stop,
}

pub struct Recorder {
    ctl: Sender<Msg>,
    thread: Option<JoinHandle<()>>,
    pub levels: Arc<Levels>,
    pub capturing_sys: bool,
}

impl Recorder {
    /// Opens the devices and starts recording. Fails with a user-facing message.
    pub fn start(capture_sys: bool, on_event: impl Fn(AudioEvent) + Send + 'static) -> Result<Recorder, String> {
        Self::start_with(capture_sys, Box::new(cpal::default_host()), on_event)
    }

    fn start_with(
        capture_sys: bool,
        devices: Box<dyn Devices>,
        on_event: impl Fn(AudioEvent) + Send + 'static,
    ) -> Result<Recorder, String> {
        let levels = Arc::new(Levels::default());
        let (ctl, rx) = mpsc::channel::<Msg>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<bool, String>>();
        let thread_levels = levels.clone();
        let data_tx = ctl.clone();
        let thread = std::thread::Builder::new()
            .name("audio".into())
            .spawn(move || {
                let mut capture = Capture { devices, tx: data_tx, levels: thread_levels, next_stream: 0, inputs: Vec::new() };
                if let Err(e) = capture.open(capture_sys) {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
                let _ = ready_tx.send(Ok(capture.inputs.len() > 1));
                capture.run(rx, &on_event);
            })
            .map_err(|e| format!("No se pudo iniciar el audio: {e}"))?;
        match ready_rx.recv() {
            Ok(Ok(capturing_sys)) => Ok(Recorder { ctl, thread: Some(thread), levels, capturing_sys }),
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => Err("El audio se detuvo al iniciar.".into()),
        }
    }

    /// Stops the devices and emits the last blocks before returning.
    pub fn stop(mut self) {
        self.finish();
    }

    fn finish(&mut self) {
        let _ = self.ctl.send(Msg::Stop);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.finish();
    }
}

// --- Devices -------------------------------------------------------------------------------------

/// A running input stream. Dropping it stops the capture.
type LiveStream = Box<dyn Send>;

/// What the recorder needs from the audio host; a fake implements it in the tests.
trait Devices: Send {
    /// Identifies the current default device for the track, to notice when the user switches it.
    fn default_id(&self, track: Track) -> Option<String>;
    /// Opens the track's current default device. Returns the stream, its sample rate and device id.
    fn open(&self, track: Track, sink: Sink) -> Result<(LiveStream, u32, Option<String>), cpal::Error>;
    /// Waits for the output device's sample rate to settle after the microphone opens.
    fn settle_output(&self) {}
}

/// Where a stream delivers its mono samples and its errors.
#[derive(Clone)]
struct Sink {
    stream: u64,
    track: Track,
    tx: Sender<Msg>,
    levels: Arc<Levels>,
}

impl Sink {
    fn data(&self, mono: Vec<f32>) {
        let peak = mono.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        self.levels.store(self.track, peak);
        let _ = self.tx.send(Msg::Data { stream: self.stream, samples: mono, at: Instant::now() });
    }
    fn failed(&self, kind: ErrorKind, error: String) {
        let _ = self.tx.send(Msg::Failed { stream: self.stream, kind, error });
    }
}

impl Devices for cpal::Host {
    fn default_id(&self, track: Track) -> Option<String> {
        let device = match track {
            Track::Mic => self.default_input_device(),
            Track::Sys => self.default_output_device(),
        }?;
        device.id().ok().map(|id| id.to_string())
    }

    fn open(&self, track: Track, sink: Sink) -> Result<(LiveStream, u32, Option<String>), cpal::Error> {
        let (device, config) = match track {
            Track::Mic => {
                let d = self.default_input_device().ok_or(ErrorKind::DeviceNotAvailable)?;
                let c = d.default_input_config()?;
                (d, c)
            }
            Track::Sys => {
                let d = self.default_output_device().ok_or(ErrorKind::DeviceNotAvailable)?;
                let c = d.default_output_config()?;
                (d, c)
            }
        };
        let rate = config.sample_rate();
        let stream = build(&device, config, sink)?;
        stream.play()?;
        let id = device.id().ok().map(|id| id.to_string());
        Ok((Box::new(stream), rate, id))
    }

    /// Opening the microphone of Bluetooth headphones moves them to the hands-free profile, which
    /// changes the output's sample rate a moment later and would invalidate a process tap opened
    /// in between. Waiting for that change avoids an immediate rebuild of "Ellos".
    fn settle_output(&self) {
        if !cfg!(target_os = "macos") {
            return;
        }
        let rate = || self.default_output_device().and_then(|d| d.default_output_config().ok()).map(|c| c.sample_rate());
        let initial = rate();
        let started = Instant::now();
        let mut changed_at: Option<Instant> = None;
        let mut last = initial;
        while started.elapsed() < Duration::from_millis(1200) {
            std::thread::sleep(Duration::from_millis(100));
            let now = rate();
            if now != last {
                changed_at = Some(Instant::now());
                last = now;
            }
            if changed_at.is_some_and(|t| t.elapsed() >= Duration::from_millis(300)) {
                break;
            }
        }
    }
}

fn build(device: &cpal::Device, config: cpal::SupportedStreamConfig, sink: Sink) -> Result<cpal::Stream, cpal::Error> {
    match config.sample_format() {
        SampleFormat::F32 => build_typed::<f32>(device, config, sink),
        SampleFormat::I16 => build_typed::<i16>(device, config, sink),
        SampleFormat::I32 => build_typed::<i32>(device, config, sink),
        SampleFormat::U16 => build_typed::<u16>(device, config, sink),
        SampleFormat::U8 => build_typed::<u8>(device, config, sink),
        SampleFormat::F64 => build_typed::<f64>(device, config, sink),
        _ => build_typed::<i16>(device, config, sink),
    }
}

fn build_typed<T>(device: &cpal::Device, config: cpal::SupportedStreamConfig, sink: Sink) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels()).max(1);
    let err_sink = sink.clone();
    let failed = Arc::new(AtomicBool::new(false));
    device.build_input_stream(
        config.into(),
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            // Downmix to mono, as the browser does for a one-channel AudioWorklet input.
            let mono: Vec<f32> = data
                .chunks(channels)
                .map(|frame| frame.iter().map(|s| f32::from_sample(*s)).sum::<f32>() / channels as f32)
                .collect();
            sink.data(mono);
        },
        move |err: cpal::Error| {
            let kind = err.kind();
            // Glitches and scheduling warnings leave the stream running.
            if matches!(kind, ErrorKind::Xrun | ErrorKind::RealtimeDenied) {
                return;
            }
            if !failed.swap(true, Ordering::Relaxed) {
                err_sink.failed(kind, err.to_string());
            }
        },
        None,
    )
}

// --- Recording loop ------------------------------------------------------------------------------

enum Health {
    Live,
    Reconnecting { attempt: usize, next: Instant, error: String },
    Lost,
}

struct Input {
    track: Track,
    stream: Option<LiveStream>,
    stream_id: u64,
    device_id: Option<String>,
    converter: RateConverter,
    lane: Lane,
    health: Health,
}

struct Capture {
    devices: Box<dyn Devices>,
    tx: Sender<Msg>,
    levels: Arc<Levels>,
    next_stream: u64,
    inputs: Vec<Input>,
}

static STREAM_IDS: AtomicU64 = AtomicU64::new(1);

impl Capture {
    fn sink(&mut self, track: Track) -> Sink {
        self.next_stream = STREAM_IDS.fetch_add(1, Ordering::Relaxed);
        Sink { stream: self.next_stream, track, tx: self.tx.clone(), levels: self.levels.clone() }
    }

    /// Opens the microphone first, so a Bluetooth profile switch happens before the loopback opens.
    fn open(&mut self, capture_sys: bool) -> Result<(), String> {
        let sink = self.sink(Track::Mic);
        let (stream, rate, device_id) = self.devices.open(Track::Mic, sink.clone()).map_err(|e| match e.kind() {
            ErrorKind::DeviceNotAvailable => "No encontré un micrófono. Conecta uno y vuelve a intentarlo.".to_string(),
            ErrorKind::PermissionDenied => "Esta app no tiene permiso para usar el micrófono.".to_string(),
            _ => format!("No pude abrir el micrófono: {e}"),
        })?;
        self.inputs.push(Input::new(Track::Mic, stream, sink.stream, rate, device_id));
        if capture_sys {
            self.devices.settle_output();
            let sink = self.sink(Track::Sys);
            let (stream, rate, device_id) = self.devices.open(Track::Sys, sink.clone()).map_err(|e| {
                if e.kind() == ErrorKind::DeviceNotAvailable {
                    "No encontré una salida de audio para grabar a los demás.".to_string()
                } else if cfg!(target_os = "macos") {
                    format!(
                        "No pude grabar el audio del sistema ({e}). En macOS necesitas la versión 14.2 o superior \
                         y permitir \"Grabación de audio del sistema\" en Privacidad y seguridad."
                    )
                } else {
                    format!("No pude grabar el audio del sistema: {e}")
                }
            })?;
            self.inputs.push(Input::new(Track::Sys, stream, sink.stream, rate, device_id));
        }
        Ok(())
    }

    fn run(&mut self, rx: mpsc::Receiver<Msg>, on_event: &impl Fn(AudioEvent)) {
        let start = Instant::now();
        let mut merger = TurnMerger::default();
        let mut emit_chunk = |c: Chunk| on_event(AudioEvent::Chunk(c));
        let mut last_poll = Instant::now();

        loop {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(Msg::Data { stream, samples, at }) => {
                    let Some(input) = self.inputs.iter_mut().find(|i| i.stream_id == stream && matches!(i.health, Health::Live))
                    else {
                        continue;
                    };
                    let samples = input.converter.convert(&samples);
                    let rate = f64::from(input.lane.seg.rate());
                    let expected_before = (at.duration_since(start).as_secs_f64() * rate) as usize;
                    let expected_before = expected_before.saturating_sub(samples.len());
                    fill_gap(&mut input.lane, expected_before, &mut merger, &mut emit_chunk);
                    push(&mut input.lane, &samples, &mut merger, &mut emit_chunk);
                }
                Ok(Msg::Failed { stream, kind, error }) => {
                    if let Some(i) = self.inputs.iter().position(|i| i.stream_id == stream) {
                        self.stream_failed(i, kind, error, &mut merger, &mut emit_chunk, on_event);
                    }
                }
                Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
            if last_poll.elapsed() >= DEVICE_POLL {
                last_poll = Instant::now();
                self.follow_default_devices(&mut merger, &mut emit_chunk, on_event);
            }
            self.reconnect_due(&mut merger, &mut emit_chunk, on_event);

            let now = start.elapsed().as_secs_f64();
            for input in self.inputs.iter_mut().filter(|i| !matches!(i.health, Health::Lost)) {
                let rate = f64::from(input.lane.seg.rate());
                if (input.lane.seg.position() as f64) < (now - GAP_SLACK_SECONDS) * rate {
                    let target = ((now - FILL_BEHIND_SECONDS) * rate) as usize;
                    fill_gap(&mut input.lane, target, &mut merger, &mut emit_chunk);
                }
            }
        }
        self.inputs.iter_mut().for_each(|i| i.stream = None);
        for input in self.inputs.iter_mut().filter(|i| !matches!(i.health, Health::Lost)) {
            flush_lane(&mut input.lane, &mut merger, &mut emit_chunk);
        }
        merger.flush(&mut emit_chunk);
    }

    fn stream_failed(
        &mut self,
        i: usize,
        kind: ErrorKind,
        error: String,
        merger: &mut TurnMerger,
        emit: &mut impl FnMut(Chunk),
        on_event: &impl Fn(AudioEvent),
    ) {
        let input = &mut self.inputs[i];
        input.stream = None;
        self.levels.store(input.track, 0.0);
        if kind == ErrorKind::PermissionDenied {
            give_up(input, error, merger, emit, on_event);
            return;
        }
        if matches!(input.health, Health::Live) {
            on_event(AudioEvent::Reconnecting(input.track));
        }
        input.health = Health::Reconnecting { attempt: 0, next: Instant::now() + retry_delay(0), error };
    }

    /// Rebuilds a stream whose default device changed (the user picked another output or input).
    fn follow_default_devices(&mut self, merger: &mut TurnMerger, emit: &mut impl FnMut(Chunk), on_event: &impl Fn(AudioEvent)) {
        for i in 0..self.inputs.len() {
            let input = &self.inputs[i];
            if !matches!(input.health, Health::Live) || input.device_id.is_none() {
                continue;
            }
            let current = self.devices.default_id(input.track);
            if current.is_some() && current != input.device_id {
                self.stream_failed(i, ErrorKind::DeviceChanged, "cambió el dispositivo".into(), merger, emit, on_event);
                if let Health::Reconnecting { next, .. } = &mut self.inputs[i].health {
                    *next = Instant::now();
                }
            }
        }
    }

    fn reconnect_due(&mut self, merger: &mut TurnMerger, emit: &mut impl FnMut(Chunk), on_event: &impl Fn(AudioEvent)) {
        for i in 0..self.inputs.len() {
            let Health::Reconnecting { attempt, next, .. } = &self.inputs[i].health else { continue };
            if Instant::now() < *next {
                continue;
            }
            let attempt = *attempt;
            let track = self.inputs[i].track;
            let sink = self.sink(track);
            match self.devices.open(track, sink.clone()) {
                Ok((stream, rate, device_id)) => {
                    let input = &mut self.inputs[i];
                    input.stream = Some(stream);
                    input.stream_id = sink.stream;
                    input.device_id = device_id;
                    input.converter = RateConverter::new(rate, input.lane.seg.rate());
                    input.health = Health::Live;
                    on_event(AudioEvent::Reconnected(track));
                }
                Err(e) => {
                    let input = &mut self.inputs[i];
                    let error = e.to_string();
                    if e.kind() == ErrorKind::PermissionDenied || attempt + 1 >= RETRY_DELAYS_MS.len() {
                        give_up(input, error, merger, emit, on_event);
                    } else {
                        input.health =
                            Health::Reconnecting { attempt: attempt + 1, next: Instant::now() + retry_delay(attempt + 1), error };
                    }
                }
            }
        }
    }
}

impl Input {
    fn new(track: Track, stream: LiveStream, stream_id: u64, rate: u32, device_id: Option<String>) -> Self {
        Input {
            track,
            stream: Some(stream),
            stream_id,
            device_id,
            converter: RateConverter::new(rate, rate),
            lane: Lane { track, seg: SpeechSegmenter::new(rate) },
            health: Health::Live,
        }
    }
}

fn retry_delay(attempt: usize) -> Duration {
    Duration::from_millis(RETRY_DELAYS_MS[attempt.min(RETRY_DELAYS_MS.len() - 1)])
}

fn give_up(input: &mut Input, error: String, merger: &mut TurnMerger, emit: &mut impl FnMut(Chunk), on_event: &impl Fn(AudioEvent)) {
    let error = match &input.health {
        Health::Reconnecting { error: first, .. } if first != &error => format!("{first}; {error}"),
        _ => error,
    };
    input.stream = None;
    input.health = Health::Lost;
    flush_lane(&mut input.lane, merger, emit);
    on_event(match input.track {
        Track::Sys => AudioEvent::SysLost(error),
        Track::Mic => AudioEvent::MicError(error),
    });
}

/// Converts a stream to the rate its track started with, by linear interpolation across callbacks.
struct RateConverter {
    step: f64,
    /// Position of the next output sample, in input samples relative to the current buffer;
    /// between -1 and 0 it lies between the previous buffer's last sample and this one's first.
    t: f64,
    last: f32,
}

impl RateConverter {
    fn new(from: u32, to: u32) -> Self {
        RateConverter { step: f64::from(from) / f64::from(to), t: 0.0, last: 0.0 }
    }

    fn convert(&mut self, input: &[f32]) -> Vec<f32> {
        if self.step == 1.0 {
            return input.to_vec();
        }
        let Some(&tail) = input.last() else { return Vec::new() };
        let n = input.len();
        let mut out = Vec::with_capacity((n as f64 / self.step) as usize + 1);
        while self.t < (n - 1) as f64 {
            let floor = self.t.floor();
            let frac = (self.t - floor) as f32;
            let i = floor as isize;
            let a = if i < 0 { self.last } else { input[i as usize] };
            let b = input[(i + 1) as usize];
            out.push(a + (b - a) * frac);
            self.t += self.step;
        }
        self.t -= n as f64;
        self.last = tail;
        out
    }
}

struct Lane {
    track: Track,
    seg: SpeechSegmenter,
}

fn fill_gap(lane: &mut Lane, target: usize, merger: &mut TurnMerger, emit: &mut impl FnMut(Chunk)) {
    let position = lane.seg.position();
    let slack = (GAP_SLACK_SECONDS * f64::from(lane.seg.rate())) as usize;
    if target > position + slack {
        let zeros = vec![0.0; target - position];
        push(lane, &zeros, merger, emit);
    }
}

fn push(lane: &mut Lane, samples: &[f32], merger: &mut TurnMerger, emit: &mut impl FnMut(Chunk)) {
    let (track, rate) = (lane.track, lane.seg.rate());
    lane.seg.push(samples, &mut |start_ms, seg| {
        let resampled = resample(&seg, rate);
        if !is_silent(&resampled) {
            merger.add(track, start_ms, resampled, emit);
        }
    });
}

fn flush_lane(lane: &mut Lane, merger: &mut TurnMerger, emit: &mut impl FnMut(Chunk)) {
    let (track, rate) = (lane.track, lane.seg.rate());
    lane.seg.flush(&mut |start_ms, seg| {
        let resampled = resample(&seg, rate);
        if !is_silent(&resampled) {
            merger.add(track, start_ms, resampled, emit);
        }
    });
}

/// Segments a whole 16 kHz mono recording as the "Ellos" track, like `fileToChunks` on the web.
pub fn chunks_from_samples(samples: &[f32], rate: u32) -> Vec<Chunk> {
    let mut chunks = Vec::new();
    let mut merger = TurnMerger::default();
    let mut emit = |c: Chunk| chunks.push(c);
    let mut lane = Lane { track: Track::Sys, seg: SpeechSegmenter::new(rate) };
    push(&mut lane, samples, &mut merger, &mut emit);
    flush_lane(&mut lane, &mut merger, &mut emit);
    merger.flush(&mut emit);
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// An audio host whose devices the test switches while a feeder thread plays into the streams.
    #[derive(Clone, Default)]
    struct Fake(Arc<Mutex<FakeState>>);

    #[derive(Default)]
    struct FakeState {
        rate: [u32; 2],
        id: [&'static str; 2],
        sink: [Option<Sink>; 2],
        opens: [usize; 2],
    }

    fn slot(track: Track) -> usize {
        match track {
            Track::Mic => 0,
            Track::Sys => 1,
        }
    }

    impl Devices for Fake {
        fn default_id(&self, track: Track) -> Option<String> {
            Some(self.0.lock().unwrap().id[slot(track)].to_string())
        }
        fn open(&self, track: Track, sink: Sink) -> Result<(LiveStream, u32, Option<String>), cpal::Error> {
            let mut f = self.0.lock().unwrap();
            let i = slot(track);
            f.sink[i] = Some(sink);
            f.opens[i] += 1;
            Ok((Box::new(()), f.rate[i], Some(f.id[i].to_string())))
        }
    }

    enum Switch {
        /// The device's sample rate changes and cpal reports the stream as invalidated.
        Invalidate,
        /// The user picks another output device; nothing is reported.
        NewDefault,
    }

    /// Plays a tone into "Ellos" from 0.5 s to 2.5 s, switching the output at 1.2 s to 24 kHz.
    fn run(switch: Switch) -> (Vec<(Track, u64, f64)>, Vec<String>, Fake) {
        let fake = Fake::default();
        {
            let mut f = fake.0.lock().unwrap();
            f.rate = [48_000, 48_000];
            f.id = ["mic", "speakers"];
        }
        let events = Arc::new(Mutex::new((Vec::new(), Vec::new())));
        let sink_events = events.clone();
        let recorder = Recorder::start_with(true, Box::new(fake.clone()), move |e| {
            let mut ev = sink_events.lock().unwrap();
            match e {
                AudioEvent::Chunk(c) => {
                    let seconds = (c.wav.len() - 44) as f64 / 2.0 / 16_000.0;
                    ev.0.push((c.track, c.start_ms, seconds));
                }
                AudioEvent::Reconnecting(t) => ev.1.push(format!("reconnecting {t:?}")),
                AudioEvent::Reconnected(t) => ev.1.push(format!("reconnected {t:?}")),
                AudioEvent::SysLost(e) => ev.1.push(format!("lost sys {e}")),
                AudioEvent::MicError(e) => ev.1.push(format!("lost mic {e}")),
            }
        })
        .unwrap();

        let start = Instant::now();
        let mut switched = false;
        let mut sent = [0.0f64; 2];
        while start.elapsed() < Duration::from_millis(3200) {
            std::thread::sleep(Duration::from_millis(10));
            let now = start.elapsed().as_secs_f64();
            if !switched && now >= 1.2 {
                switched = true;
                let mut f = fake.0.lock().unwrap();
                f.rate[1] = 24_000;
                match switch {
                    Switch::Invalidate => {
                        let sink = f.sink[1].take().unwrap();
                        sink.failed(ErrorKind::StreamInvalidated, "Device sample rate changed".into());
                    }
                    Switch::NewDefault => {
                        f.id[1] = "headphones";
                        f.sink[1] = None;
                    }
                }
            }
            let f = fake.0.lock().unwrap();
            for (i, sent) in sent.iter_mut().enumerate() {
                let Some(sink) = &f.sink[i] else {
                    *sent = now;
                    continue;
                };
                let rate = f64::from(f.rate[i]);
                let n = ((now - *sent) * rate) as usize;
                let samples = (0..n)
                    .map(|k| {
                        let t = *sent + k as f64 / rate;
                        if i == 1 && (0.5..2.5).contains(&t) { (t * 440.0 * std::f64::consts::TAU).sin() as f32 * 0.3 } else { 0.0 }
                    })
                    .collect();
                *sent += n as f64 / rate;
                sink.data(samples);
            }
        }
        recorder.stop();
        let (chunks, log) = std::mem::take(&mut *events.lock().unwrap());
        (chunks, log, fake)
    }

    fn check(switch: Switch) {
        let (chunks, log, fake) = run(switch);
        assert_eq!(log, ["reconnecting Sys", "reconnected Sys"], "{chunks:?}");
        assert_eq!(fake.0.lock().unwrap().opens, [1, 2]);
        // The reconnection gap is shorter than the pause that ends an utterance, so the tone stays
        // one block, starting where it started and lasting as long as it played.
        assert_eq!(chunks.len(), 1, "{chunks:?}");
        let (track, start_ms, seconds) = chunks[0];
        assert_eq!(track, Track::Sys);
        assert!((200..=320).contains(&start_ms), "{start_ms}");
        assert!((2.0..2.7).contains(&seconds), "{seconds}");
    }

    #[test]
    fn rebuilds_a_stream_invalidated_by_a_rate_change() {
        check(Switch::Invalidate);
    }

    #[test]
    fn follows_a_new_default_output() {
        check(Switch::NewDefault);
    }

    #[test]
    fn converts_rates_continuously_across_buffers() {
        let mut c = RateConverter::new(24_000, 48_000);
        let input: Vec<f32> = (0..2400).map(|i| i as f32).collect();
        let out: Vec<f32> = input.chunks(97).flat_map(|b| c.convert(b)).collect();
        assert!((4790..=4800).contains(&out.len()), "{}", out.len());
        assert!(out.windows(2).all(|w| (w[1] - w[0] - 0.5).abs() < 1e-3));
        let mut same = RateConverter::new(48_000, 48_000);
        assert_eq!(same.convert(&[1.0, 2.0]), [1.0, 2.0]);
    }
}
