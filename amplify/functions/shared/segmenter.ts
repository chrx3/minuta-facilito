// Server copy of the browser's speech segmentation (src/lib/audio.ts: SpeechSegmenter + TurnMerger), for uploaded
// files, which have a single track. Same constants, so an upload is cut like a recording: at pauses, in blocks of
// up to 30 s. Voxtral transcribes clips of a few seconds much worse than longer ones, and makes up text for silence.
export const RATE = 16_000;

const FRAME_SAMPLES = Math.round(0.03 * RATE);
const SPEECH_RMS = 0.01;
const PREROLL_FRAMES = Math.ceil(0.25 / 0.03);
const END_SILENCE_SAMPLES = 0.4 * RATE;
const KEEP_SILENCE_SAMPLES = 0.25 * RATE;
const MIN_SEGMENT_SAMPLES = 2 * RATE;
const MIN_SPEECH_SAMPLES = 0.4 * RATE;
const MAX_SEGMENT_SAMPLES = 30 * RATE;
const MAX_BLOCK_SAMPLES = 30 * RATE;
const BLOCK_GAP_SAMPLES = Math.round(0.3 * RATE);

export type Block = { startMs: number; samples: Int16Array };

function loud(frame: Int16Array) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i] / 0x8000;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, frame.length)) > SPEECH_RMS;
}

function concat(parts: Int16Array[], length: number) {
  const out = new Int16Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Takes 16 kHz mono 16-bit PCM in pieces of any size (as ffmpeg streams it) and emits blocks of speech with
 * their offset in the recording. Keeps at most one block in memory, so the length of the file does not matter.
 */
export class FileSegmenter {
  private emit: (block: Block) => void;
  private carry = new Int16Array(0);
  private consumed = 0;
  private preroll: Int16Array[] = [];
  private parts: Int16Array[] = [];
  private segmentStart = 0;
  private segmentLength = 0;
  private speech = 0;
  private silenceRun = 0;
  private block: { startMs: number; parts: Int16Array[]; length: number } | null = null;

  constructor(emit: (block: Block) => void) {
    this.emit = emit;
  }

  /** Total audio read so far, in milliseconds. */
  get durationMs() {
    return Math.round((this.consumed / RATE) * 1000);
  }

  push(pcm: Int16Array) {
    const all = this.carry.length ? concat([this.carry, pcm], this.carry.length + pcm.length) : pcm;
    let offset = 0;
    for (; offset + FRAME_SAMPLES <= all.length; offset += FRAME_SAMPLES) this.frame(all.slice(offset, offset + FRAME_SAMPLES));
    this.carry = all.slice(offset);
  }

  flush() {
    if (this.carry.length) this.frame(this.carry);
    this.carry = new Int16Array(0);
    this.closeSegment();
    this.closeBlock();
  }

  private frame(frame: Int16Array) {
    const frameStart = this.consumed;
    this.consumed += frame.length;
    const isLoud = loud(frame);
    if (this.parts.length === 0) {
      if (!isLoud) {
        this.preroll.push(frame);
        if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
        return;
      }
      const prerollLength = this.preroll.reduce((n, p) => n + p.length, 0);
      this.parts = this.preroll;
      this.preroll = [];
      this.segmentStart = frameStart - prerollLength;
      this.segmentLength = prerollLength;
      this.speech = 0;
      this.silenceRun = 0;
    }
    this.parts.push(frame);
    this.segmentLength += frame.length;
    if (isLoud) {
      this.speech += frame.length;
      this.silenceRun = 0;
    } else {
      this.silenceRun += frame.length;
    }
    const endedBySilence = this.silenceRun >= END_SILENCE_SAMPLES && this.segmentLength >= MIN_SEGMENT_SAMPLES;
    if (endedBySilence || this.segmentLength >= MAX_SEGMENT_SAMPLES) this.closeSegment();
  }

  private closeSegment() {
    if (this.parts.length && this.speech >= MIN_SPEECH_SAMPLES) {
      const trailing = Math.max(0, this.silenceRun - KEEP_SILENCE_SAMPLES);
      const samples = concat(this.parts, this.segmentLength).subarray(0, this.segmentLength - trailing);
      this.addToBlock(Math.round((this.segmentStart / RATE) * 1000), samples);
    }
    this.parts = [];
    this.segmentLength = 0;
    this.speech = 0;
    this.silenceRun = 0;
  }

  // Consecutive utterances are joined, with a short silence between them, until the block would pass 30 s.
  private addToBlock(startMs: number, samples: Int16Array) {
    const block = this.block;
    if (block && block.length + BLOCK_GAP_SAMPLES + samples.length <= MAX_BLOCK_SAMPLES) {
      block.parts.push(new Int16Array(BLOCK_GAP_SAMPLES), samples);
      block.length += BLOCK_GAP_SAMPLES + samples.length;
      return;
    }
    this.closeBlock();
    this.block = { startMs, parts: [samples], length: samples.length };
  }

  private closeBlock() {
    if (!this.block) return;
    const { startMs, parts, length } = this.block;
    this.block = null;
    this.emit({ startMs, samples: concat(parts, length) });
  }
}

export function encodeWav(samples: Int16Array) {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(RATE, 24);
  buffer.writeUInt32LE(RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples.length * 2, 40);
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(buffer, 44);
  return buffer;
}
