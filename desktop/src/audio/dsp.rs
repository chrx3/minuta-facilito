//! Port of `src/lib/audio.ts` (SpeechSegmenter, TurnMerger, resample, encodeWav, isSilent,
//! chunkPath) with the same parameters, so the backend receives the same blocks as from the web.

pub const TARGET_RATE: u32 = 16_000;
pub const MAX_MINUTES: u64 = 60;
const SILENCE_RMS: f32 = 0.004;

const FRAME_SECONDS: f64 = 0.03;
const SPEECH_RMS: f32 = 0.01;
const PREROLL_SECONDS: f64 = 0.25;
const END_SILENCE_SECONDS: f64 = 0.4;
const KEEP_SILENCE_SECONDS: f64 = 0.25;
const MIN_SEGMENT_SECONDS: f64 = 2.0;
const MIN_SPEECH_SECONDS: f64 = 0.4;
const MAX_SEGMENT_SECONDS: f64 = 30.0;
const MAX_BLOCK_SECONDS: f64 = 30.0;
const BLOCK_GAP_SECONDS: f64 = 0.3;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Track {
    Mic,
    Sys,
}

impl Track {
    pub fn as_str(self) -> &'static str {
        match self {
            Track::Mic => "mic",
            Track::Sys => "sys",
        }
    }
}

/// A block ready to upload. `start_ms` is the offset from the start of the recording.
#[derive(Clone, Debug)]
pub struct Chunk {
    pub start_ms: u64,
    pub track: Track,
    pub wav: Vec<u8>,
}

pub fn chunk_path(identity_id: &str, meeting_id: &str, start_ms: u64, track: Track) -> String {
    format!("meetings/{identity_id}/{meeting_id}/{start_ms:09}-{}.wav", track.as_str())
}

fn rms(samples: &[f32]) -> f32 {
    let sum: f64 = samples.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
    (sum / samples.len().max(1) as f64).sqrt() as f32
}

pub fn is_silent(samples: &[f32]) -> bool {
    rms(samples) < SILENCE_RMS
}

/// Averages each window of input samples (a simple low-pass) instead of skipping samples.
pub fn resample(input: &[f32], from_rate: u32) -> Vec<f32> {
    if from_rate == TARGET_RATE {
        return input.to_vec();
    }
    let ratio = f64::from(from_rate) / f64::from(TARGET_RATE);
    let len = (input.len() as f64 / ratio).floor() as usize;
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let start = (i as f64 * ratio).floor() as usize;
        let end = (start + 1).max(((i + 1) as f64 * ratio).floor() as usize).min(input.len());
        let sum: f32 = input[start..end].iter().sum();
        out.push(sum / (end - start) as f32);
    }
    out
}

pub fn encode_wav(samples: &[f32]) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&TARGET_RATE.to_le_bytes());
    out.extend_from_slice(&(TARGET_RATE * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for &s in samples {
        let v = s.clamp(-1.0, 1.0);
        // Same rounding as an Int16Array store in JS: truncation toward zero.
        let pcm = if v < 0.0 { (v * 32768.0) as i16 } else { (v * 32767.0) as i16 };
        out.extend_from_slice(&pcm.to_le_bytes());
    }
    out
}

/// Splits a stream of samples into speech segments, emitting each with its start offset (ms).
pub struct SpeechSegmenter {
    rate: u32,
    frame_size: usize,
    pending: Vec<f32>,
    consumed: usize,
    preroll: Vec<Vec<f32>>,
    parts: Vec<f32>,
    in_segment: bool,
    segment_start: usize,
    speech: usize,
    silence_run: usize,
}

impl SpeechSegmenter {
    pub fn new(rate: u32) -> Self {
        Self {
            rate,
            frame_size: (FRAME_SECONDS * f64::from(rate)).round() as usize,
            pending: Vec::new(),
            consumed: 0,
            preroll: Vec::new(),
            parts: Vec::new(),
            in_segment: false,
            segment_start: 0,
            speech: 0,
            silence_run: 0,
        }
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Samples consumed so far (including any still pending a full frame).
    pub fn position(&self) -> usize {
        self.consumed + self.pending.len()
    }

    pub fn push(&mut self, samples: &[f32], emit: &mut impl FnMut(u64, Vec<f32>)) {
        self.pending.extend_from_slice(samples);
        if self.pending.len() < self.frame_size {
            return;
        }
        let all = std::mem::take(&mut self.pending);
        let mut offset = 0;
        while offset + self.frame_size <= all.len() {
            self.frame(&all[offset..offset + self.frame_size], emit);
            offset += self.frame_size;
        }
        self.pending = all[offset..].to_vec();
    }

    pub fn flush(&mut self, emit: &mut impl FnMut(u64, Vec<f32>)) {
        if !self.pending.is_empty() {
            let rest = std::mem::take(&mut self.pending);
            self.frame(&rest, emit);
        }
        self.close(emit);
    }

    fn frame(&mut self, frame: &[f32], emit: &mut impl FnMut(u64, Vec<f32>)) {
        let frame_start = self.consumed;
        self.consumed += frame.len();
        let loud = rms(frame) > SPEECH_RMS;
        if !self.in_segment {
            if !loud {
                self.preroll.push(frame.to_vec());
                let max_preroll = (PREROLL_SECONDS / FRAME_SECONDS).ceil() as usize;
                if self.preroll.len() > max_preroll {
                    self.preroll.remove(0);
                }
                return;
            }
            let preroll_len: usize = self.preroll.iter().map(Vec::len).sum();
            self.parts = self.preroll.drain(..).flatten().collect();
            self.in_segment = true;
            self.segment_start = frame_start - preroll_len;
            self.speech = 0;
            self.silence_run = 0;
        }
        self.parts.extend_from_slice(frame);
        if loud {
            self.speech += frame.len();
            self.silence_run = 0;
        } else {
            self.silence_run += frame.len();
        }
        let rate = f64::from(self.rate);
        let len = self.parts.len() as f64;
        let ended_by_silence = self.silence_run as f64 >= END_SILENCE_SECONDS * rate && len >= MIN_SEGMENT_SECONDS * rate;
        if ended_by_silence || len >= MAX_SEGMENT_SECONDS * rate {
            self.close(emit);
        }
    }

    fn close(&mut self, emit: &mut impl FnMut(u64, Vec<f32>)) {
        let rate = f64::from(self.rate);
        if self.in_segment && self.speech as f64 >= MIN_SPEECH_SECONDS * rate {
            let trailing = (self.silence_run as f64 - KEEP_SILENCE_SECONDS * rate).max(0.0) as usize;
            let mut samples = std::mem::take(&mut self.parts);
            samples.truncate(samples.len().saturating_sub(trailing));
            let start_ms = (self.segment_start as f64 / rate * 1000.0).round() as u64;
            emit(start_ms, samples);
        }
        self.parts = Vec::new();
        self.in_segment = false;
        self.speech = 0;
        self.silence_run = 0;
    }
}

struct Block {
    start_ms: u64,
    samples: Vec<f32>,
}

/// Joins consecutive 16 kHz utterances of a track into blocks that close when the other track speaks.
#[derive(Default)]
pub struct TurnMerger {
    // At most one open block per track; Vec keeps insertion order like the JS Map.
    blocks: Vec<(Track, Block)>,
}

impl TurnMerger {
    pub fn add(&mut self, track: Track, start_ms: u64, samples: Vec<f32>, emit: &mut impl FnMut(Chunk)) {
        let others: Vec<Track> = self.blocks.iter().map(|(t, _)| *t).filter(|t| *t != track).collect();
        for other in others {
            self.close(other, emit);
        }
        let gap = (BLOCK_GAP_SECONDS * f64::from(TARGET_RATE)).round() as usize;
        let max = (MAX_BLOCK_SECONDS * f64::from(TARGET_RATE)) as usize;
        if let Some((_, block)) = self.blocks.iter_mut().find(|(t, _)| *t == track)
            && block.samples.len() + gap + samples.len() <= max
        {
            block.samples.resize(block.samples.len() + gap, 0.0);
            block.samples.extend_from_slice(&samples);
            return;
        }
        self.close(track, emit);
        self.blocks.push((track, Block { start_ms, samples }));
    }

    pub fn flush(&mut self, emit: &mut impl FnMut(Chunk)) {
        let tracks: Vec<Track> = self.blocks.iter().map(|(t, _)| *t).collect();
        for track in tracks {
            self.close(track, emit);
        }
    }

    fn close(&mut self, track: Track, emit: &mut impl FnMut(Chunk)) {
        if let Some(i) = self.blocks.iter().position(|(t, _)| *t == track) {
            let (_, block) = self.blocks.remove(i);
            emit(Chunk { start_ms: block.start_ms, track, wav: encode_wav(&block.samples) });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(seconds: f64, rate: u32, amp: f32) -> Vec<f32> {
        let n = (seconds * f64::from(rate)) as usize;
        (0..n).map(|i| amp * ((i as f32) * 0.05).sin()).collect()
    }

    #[test]
    fn chunk_path_matches_the_web() {
        assert_eq!(chunk_path("id", "m", 1234, Track::Sys), "meetings/id/m/000001234-sys.wav");
    }

    #[test]
    fn wav_header_is_16k_mono_pcm16() {
        let wav = encode_wav(&[0.0, 1.0, -1.0]);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
        assert_eq!(wav.len(), 44 + 6);
        assert_eq!(i16::from_le_bytes([wav[46], wav[47]]), 32767);
        assert_eq!(i16::from_le_bytes([wav[48], wav[49]]), -32768);
    }

    #[test]
    fn resample_averages_windows() {
        let out = resample(&[1.0, 3.0, 5.0, 7.0, 9.0, 11.0], 48_000);
        assert_eq!(out, vec![3.0, 9.0]);
    }

    #[test]
    fn segmenter_emits_speech_with_preroll_and_start_offset() {
        let rate = 48_000;
        let mut seg = SpeechSegmenter::new(rate);
        let mut out = Vec::new();
        let mut emit = |ms, s: Vec<f32>| out.push((ms, s.len()));
        seg.push(&vec![0.0; rate as usize], &mut emit); // 1 s silence
        seg.push(&tone(3.0, rate, 0.3), &mut emit); // 3 s speech
        seg.push(&vec![0.0; rate as usize], &mut emit); // 1 s silence closes it
        seg.flush(&mut emit);
        assert_eq!(out.len(), 1);
        let (ms, len) = out[0];
        // Speech starts inside the frame at 990 ms; preroll is ceil(0.25/0.03) = 9 frames (270 ms).
        assert_eq!(ms, 720);
        // 270 ms preroll + 3 s speech + 250 ms kept silence.
        let expected = (0.27 + 3.0 + 0.25) * f64::from(rate);
        assert!((len as f64 - expected).abs() < 0.04 * f64::from(rate), "{len}");
    }

    #[test]
    fn short_noise_is_dropped() {
        let mut seg = SpeechSegmenter::new(TARGET_RATE);
        let mut out = 0;
        let mut emit = |_, _| out += 1;
        seg.push(&tone(0.2, TARGET_RATE, 0.3), &mut emit);
        seg.push(&vec![0.0; 48_000], &mut emit);
        seg.flush(&mut emit);
        assert_eq!(out, 0);
    }

    #[test]
    fn merger_joins_same_track_and_closes_on_turn_change() {
        let mut merger = TurnMerger::default();
        let mut chunks = Vec::new();
        let mut emit = |c: Chunk| chunks.push((c.start_ms, c.track, c.wav.len()));
        merger.add(Track::Mic, 0, vec![0.1; 16_000], &mut emit);
        merger.add(Track::Mic, 2000, vec![0.1; 16_000], &mut emit);
        merger.add(Track::Sys, 5000, vec![0.1; 16_000], &mut emit);
        merger.flush(&mut emit);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].0, 0);
        assert_eq!(chunks[0].1, Track::Mic);
        assert_eq!(chunks[0].2, 44 + (16_000 * 2 + 4_800) * 2);
        assert_eq!((chunks[1].0, chunks[1].1), (5000, Track::Sys));
    }

    #[test]
    fn merger_splits_past_thirty_seconds() {
        let mut merger = TurnMerger::default();
        let mut starts = Vec::new();
        let mut emit = |c: Chunk| starts.push(c.start_ms);
        merger.add(Track::Mic, 0, vec![0.1; 16_000 * 20], &mut emit);
        merger.add(Track::Mic, 21_000, vec![0.1; 16_000 * 15], &mut emit);
        merger.flush(&mut emit);
        assert_eq!(starts, vec![0, 21_000]);
    }
}
