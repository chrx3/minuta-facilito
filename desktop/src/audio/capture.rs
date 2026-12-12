//! Microphone ("Yo") and system output ("Ellos") capture with cpal.
//!
//! "Ellos" uses cpal's loopback: on Windows an output device opened for input is captured with
//! WASAPI loopback; on macOS 14.2+ cpal records the default output through a Core Audio process tap.
//! WASAPI loopback delivers no packets while nothing plays, so each track is padded with silence
//! by wall clock: otherwise the offsets of "Ellos" would drift and the backend would misorder turns.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};

use super::dsp::{is_silent, resample, Chunk, SpeechSegmenter, Track, TurnMerger};

/// Extra latency tolerated before a silent gap is filled.
const GAP_SLACK_SECONDS: f64 = 0.5;
/// How far behind "now" the filler stops, so real packets still in flight land after it.
const FILL_BEHIND_SECONDS: f64 = 0.3;

pub enum AudioEvent {
    Chunk(Chunk),
    /// The "Ellos" stream failed; recording continues with the microphone only.
    SysLost(String),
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
    Data(Track, Vec<f32>, Instant),
    Failed(Track, String),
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
        let levels = Arc::new(Levels::default());
        let (ctl, rx) = mpsc::channel::<Msg>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<bool, String>>();
        let thread_levels = levels.clone();
        let data_tx = ctl.clone();
        let thread = std::thread::Builder::new()
            .name("audio".into())
            .spawn(move || {
                let opened = open_streams(capture_sys, &data_tx, &thread_levels);
                let (streams, rates) = match opened {
                    Ok(v) => v,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                let _ = ready_tx.send(Ok(rates.len() > 1));
                process(rx, rates, &on_event);
                drop(streams);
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

type Opened = (Vec<cpal::Stream>, Vec<(Track, u32)>);

fn open_streams(capture_sys: bool, tx: &Sender<Msg>, levels: &Arc<Levels>) -> Result<Opened, String> {
    let host = cpal::default_host();
    let mic = host
        .default_input_device()
        .ok_or("No encontré un micrófono. Conecta uno y vuelve a intentarlo.")?;
    let mic_config = mic
        .default_input_config()
        .map_err(|e| format!("No pude abrir el micrófono: {e}"))?;
    let mut streams = vec![build(&mic, mic_config.clone(), Track::Mic, tx, levels)
        .map_err(|e| format!("No pude abrir el micrófono: {e}"))?];
    let mut rates = vec![(Track::Mic, mic_config.sample_rate())];

    if capture_sys {
        let out = host
            .default_output_device()
            .ok_or("No encontré una salida de audio para grabar a los demás.")?;
        let config = out
            .default_output_config()
            .map_err(|e| format!("No pude leer la salida de audio: {e}"))?;
        let stream = build(&out, config.clone(), Track::Sys, tx, levels).map_err(|e| {
            if cfg!(target_os = "macos") {
                format!(
                    "No pude grabar el audio del sistema ({e}). En macOS necesitas la versión 14.2 o superior \
                     y permitir \"Grabación de audio del sistema\" en Privacidad y seguridad."
                )
            } else {
                format!("No pude grabar el audio del sistema: {e}")
            }
        })?;
        streams.push(stream);
        rates.push((Track::Sys, config.sample_rate()));
    }
    for s in &streams {
        s.play().map_err(|e| format!("No pude iniciar la grabación: {e}"))?;
    }
    Ok((streams, rates))
}

fn build(
    device: &cpal::Device,
    config: cpal::SupportedStreamConfig,
    track: Track,
    tx: &Sender<Msg>,
    levels: &Arc<Levels>,
) -> Result<cpal::Stream, cpal::Error> {
    match config.sample_format() {
        SampleFormat::F32 => build_typed::<f32>(device, config, track, tx, levels),
        SampleFormat::I16 => build_typed::<i16>(device, config, track, tx, levels),
        SampleFormat::I32 => build_typed::<i32>(device, config, track, tx, levels),
        SampleFormat::U16 => build_typed::<u16>(device, config, track, tx, levels),
        SampleFormat::U8 => build_typed::<u8>(device, config, track, tx, levels),
        SampleFormat::F64 => build_typed::<f64>(device, config, track, tx, levels),
        _ => build_typed::<i16>(device, config, track, tx, levels),
    }
}

fn build_typed<T>(
    device: &cpal::Device,
    config: cpal::SupportedStreamConfig,
    track: Track,
    tx: &Sender<Msg>,
    levels: &Arc<Levels>,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels()).max(1);
    let data_tx = tx.clone();
    let err_tx = tx.clone();
    let levels = levels.clone();
    let failed = Arc::new(AtomicBool::new(false));
    device.build_input_stream(
        config.into(),
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            // Downmix to mono, as the browser does for a one-channel AudioWorklet input.
            let mono: Vec<f32> = data
                .chunks(channels)
                .map(|frame| frame.iter().map(|s| f32::from_sample(*s)).sum::<f32>() / channels as f32)
                .collect();
            let peak = mono.iter().fold(0.0f32, |m, v| m.max(v.abs()));
            levels.store(track, peak);
            let _ = data_tx.send(Msg::Data(track, mono, Instant::now()));
        },
        move |err: cpal::Error| {
            if !failed.swap(true, Ordering::Relaxed) {
                let _ = err_tx.send(Msg::Failed(track, err.to_string()));
            }
        },
        None,
    )
}

struct Lane {
    track: Track,
    seg: SpeechSegmenter,
    lost: bool,
}

fn process(rx: mpsc::Receiver<Msg>, rates: Vec<(Track, u32)>, on_event: &impl Fn(AudioEvent)) {
    let start = Instant::now();
    let mut lanes: Vec<Lane> = rates
        .into_iter()
        .map(|(track, rate)| Lane { track, seg: SpeechSegmenter::new(rate), lost: false })
        .collect();
    let mut merger = TurnMerger::default();
    let mut emit_chunk = |c: Chunk| on_event(AudioEvent::Chunk(c));

    loop {
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Msg::Data(track, samples, at)) => {
                let Some(lane) = lanes.iter_mut().find(|l| l.track == track && !l.lost) else { continue };
                let rate = f64::from(lane.seg.rate());
                let expected_before = (at.duration_since(start).as_secs_f64() * rate) as usize;
                let expected_before = expected_before.saturating_sub(samples.len());
                fill_gap(lane, expected_before, &mut merger, &mut emit_chunk);
                push(lane, &samples, &mut merger, &mut emit_chunk);
            }
            Ok(Msg::Failed(track, error)) => {
                if let Some(lane) = lanes.iter_mut().find(|l| l.track == track) {
                    lane.lost = true;
                    flush_lane(lane, &mut merger, &mut emit_chunk);
                }
                on_event(match track {
                    Track::Sys => AudioEvent::SysLost(error),
                    Track::Mic => AudioEvent::MicError(error),
                });
            }
            Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        let now = start.elapsed().as_secs_f64();
        for lane in lanes.iter_mut().filter(|l| !l.lost) {
            let rate = f64::from(lane.seg.rate());
            if (lane.seg.position() as f64) < (now - GAP_SLACK_SECONDS) * rate {
                let target = ((now - FILL_BEHIND_SECONDS) * rate) as usize;
                fill_gap(lane, target, &mut merger, &mut emit_chunk);
            }
        }
    }
    for lane in lanes.iter_mut().filter(|l| !l.lost) {
        flush_lane(lane, &mut merger, &mut emit_chunk);
    }
    merger.flush(&mut emit_chunk);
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
    let mut lane = Lane { track: Track::Sys, seg: SpeechSegmenter::new(rate), lost: false };
    push(&mut lane, samples, &mut merger, &mut emit);
    flush_lane(&mut lane, &mut merger, &mut emit);
    merger.flush(&mut emit);
    chunks
}
