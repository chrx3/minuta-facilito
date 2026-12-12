export const TARGET_RATE = 16000
export const MAX_MINUTES = 60
/** Mirrors MAX_MEETINGS_PER_DAY in amplify/functions/shared/models.ts, which the backend enforces. */
export const MAX_MEETINGS_PER_DAY = 1000

// Set while a meeting is being recorded, so leaving the screen can ask before cutting the recording off.
export const recordingState = { active: false }
export const LEAVE_RECORDING_PROMPT = 'Estás grabando una reunión. Si sales de esta pantalla, la grabación se corta. ¿Salir igual?'
const SILENCE_RMS = 0.004

// Each track is cut at pauses in speech, and consecutive utterances of the same track are joined
// into blocks of up to MAX_BLOCK_SECONDS. A block closes as soon as the other track speaks, so the
// backend can order "Yo" and "Ellos" by start time, while Voxtral still gets enough context:
// it transcribes clips of a few seconds much worse than longer ones.
const FRAME_SECONDS = 0.03
const SPEECH_RMS = 0.01
const PREROLL_SECONDS = 0.25
const END_SILENCE_SECONDS = 0.4
const KEEP_SILENCE_SECONDS = 0.25
const MIN_SEGMENT_SECONDS = 2
const MIN_SPEECH_SECONDS = 0.4
const MAX_SEGMENT_SECONDS = 30
const MAX_BLOCK_SECONDS = 30
const BLOCK_GAP_SECONDS = 0.3

export type Track = 'mic' | 'sys'
// startMs: offset from the start of the recording.
export type Chunk = { startMs: number; track: Track; wav: Blob }

export function chunkPath(identityId: string, meetingId: string, chunk: Pick<Chunk, 'startMs' | 'track'>) {
  return `meetings/${identityId}/${meetingId}/${String(chunk.startMs).padStart(9, '0')}-${chunk.track}.wav`
}

function rms(samples: Float32Array) {
  let sum = 0
  for (const v of samples) sum += v * v
  return Math.sqrt(sum / Math.max(1, samples.length))
}

export function isSilent(samples: Float32Array) {
  return rms(samples) < SILENCE_RMS
}

// Averages each window of input samples (a simple low-pass) instead of skipping samples, which would alias.
export function resample(input: Float32Array, fromRate: number) {
  if (fromRate === TARGET_RATE) return input
  const ratio = fromRate / TARGET_RATE
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.max(start + 1, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = sum / (end - start)
  }
  return out
}

export function encodeWav(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const write = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  write(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, TARGET_RATE, true)
  view.setUint32(28, TARGET_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  const pcm = new Int16Array(buffer, 44)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

/** Splits a stream of samples into speech segments, emitting each with its start offset. */
export class SpeechSegmenter {
  private rate: number
  private emit: (startMs: number, samples: Float32Array) => void
  private frameSize: number
  private pending: Float32Array[] = []
  private pendingLength = 0
  private consumed = 0
  private preroll: Float32Array[] = []
  private parts: Float32Array[] = []
  private segmentStart = 0
  private segmentLength = 0
  private speech = 0
  private silenceRun = 0

  constructor(rate: number, emit: (startMs: number, samples: Float32Array) => void) {
    this.rate = rate
    this.emit = emit
    this.frameSize = Math.round(FRAME_SECONDS * rate)
  }

  push(samples: Float32Array) {
    this.pending.push(samples)
    this.pendingLength += samples.length
    if (this.pendingLength < this.frameSize) return
    const all = concat(this.pending, this.pendingLength)
    let offset = 0
    for (; offset + this.frameSize <= all.length; offset += this.frameSize) this.frame(all.subarray(offset, offset + this.frameSize))
    const rest = all.slice(offset)
    this.pending = rest.length ? [rest] : []
    this.pendingLength = rest.length
  }

  flush() {
    if (this.pendingLength) this.frame(concat(this.pending, this.pendingLength))
    this.pending = []
    this.pendingLength = 0
    this.close()
  }

  private frame(frame: Float32Array) {
    const frameStart = this.consumed
    this.consumed += frame.length
    const loud = rms(frame) > SPEECH_RMS
    if (this.parts.length === 0) {
      if (!loud) {
        this.preroll.push(frame.slice())
        const maxPreroll = Math.ceil(PREROLL_SECONDS / FRAME_SECONDS)
        if (this.preroll.length > maxPreroll) this.preroll.shift()
        return
      }
      const prerollLength = this.preroll.reduce((n, p) => n + p.length, 0)
      this.parts = [...this.preroll]
      this.preroll = []
      this.segmentStart = frameStart - prerollLength
      this.segmentLength = prerollLength
      this.speech = 0
      this.silenceRun = 0
    }
    this.parts.push(frame.slice())
    this.segmentLength += frame.length
    if (loud) {
      this.speech += frame.length
      this.silenceRun = 0
    } else {
      this.silenceRun += frame.length
    }
    const endedBySilence = this.silenceRun >= END_SILENCE_SECONDS * this.rate && this.segmentLength >= MIN_SEGMENT_SECONDS * this.rate
    if (endedBySilence || this.segmentLength >= MAX_SEGMENT_SECONDS * this.rate) this.close()
  }

  private close() {
    if (this.parts.length && this.speech >= MIN_SPEECH_SECONDS * this.rate) {
      const trailing = Math.max(0, this.silenceRun - KEEP_SILENCE_SECONDS * this.rate)
      const samples = concat(this.parts, this.segmentLength).subarray(0, this.segmentLength - trailing)
      this.emit(Math.round((this.segmentStart / this.rate) * 1000), samples)
    }
    this.parts = []
    this.segmentLength = 0
    this.speech = 0
    this.silenceRun = 0
  }
}

/** Joins consecutive 16 kHz utterances of a track into blocks that close when the other track speaks. */
export class TurnMerger {
  private emit: (chunk: Chunk) => void
  private blocks = new Map<Track, { startMs: number; parts: Float32Array[]; length: number }>()

  constructor(emit: (chunk: Chunk) => void) {
    this.emit = emit
  }

  add(track: Track, startMs: number, samples: Float32Array) {
    for (const other of this.blocks.keys()) if (other !== track) this.close(other)
    const block = this.blocks.get(track)
    const gap = new Float32Array(Math.round(BLOCK_GAP_SECONDS * TARGET_RATE))
    if (block && block.length + gap.length + samples.length <= MAX_BLOCK_SECONDS * TARGET_RATE) {
      block.parts.push(gap, samples)
      block.length += gap.length + samples.length
      return
    }
    this.close(track)
    this.blocks.set(track, { startMs, parts: [samples], length: samples.length })
  }

  flush() {
    for (const track of [...this.blocks.keys()]) this.close(track)
  }

  private close(track: Track) {
    const block = this.blocks.get(track)
    if (!block) return
    this.blocks.delete(track)
    this.emit({ startMs: block.startMs, track, wav: encodeWav(concat(block.parts, block.length)) })
  }
}

function concat(parts: Float32Array[], length: number) {
  const out = new Float32Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const TAP_WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0][0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('tap', Tap);`

export function supportsSystemAudio() {
  // Firefox and Safari do not return audio from getDisplayMedia.
  const ua = navigator.userAgent
  return /Chrome|Edg\//.test(ua) && !/Firefox|FxiOS/.test(ua) && 'getDisplayMedia' in navigator.mediaDevices
}

/**
 * Phones and tablets: no screen capture and a touch (coarse) pointer. There the others can only be recorded
 * by the device's own microphone, which is what in-person meetings need anyway.
 */
export function isMobileRecorder() {
  const canCaptureScreen = !!navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices
  return !canCaptureScreen && window.matchMedia('(pointer: coarse)').matches
}

/** Where the "Ellos" track comes from: a shared tab/screen (Chrome, Edge) or an audio input such as a virtual loopback device (any browser). */
export type SystemSource = { kind: 'display' } | { kind: 'device'; deviceId: string } | null

const VIRTUAL_DEVICE = /blackhole|vb-?cable|cable output|voicemeeter|loopback|soundflower|monitor of/i

export type AudioInput = { deviceId: string; label: string; isVirtual: boolean }

/**
 * Lists named audio inputs. Browsers hide the names until the microphone is allowed:
 * with `askPermission` it requests access first, otherwise unnamed inputs are left out.
 */
export async function listAudioInputs(askPermission: boolean): Promise<AudioInput[]> {
  let devices = await navigator.mediaDevices.enumerateDevices()
  if (askPermission && devices.some((d) => d.kind === 'audioinput' && !d.label)) {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true })
    probe.getTracks().forEach((t) => t.stop())
    devices = await navigator.mediaDevices.enumerateDevices()
  }
  return devices
    .filter((d) => d.kind === 'audioinput' && d.label && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d) => ({ deviceId: d.deviceId, label: d.label, isVirtual: VIRTUAL_DEVICE.test(d.label) }))
    .sort((a, b) => Number(b.isVirtual) - Number(a.isVirtual))
}

type RecorderEvents = {
  onChunk: (chunk: Chunk) => void
  onLevel: (track: Track, level: number) => void
  onSystemAudioLost: () => void
  /** The microphone delivered no audio for gapMs (the browser suspended the page): nothing was recorded meanwhile. */
  onGap?: (gapMs: number) => void
}

// Audio arrives every few milliseconds while the page runs; a longer silence from the tap means a suspension.
const GAP_MS = 2000

/** Records the microphone ("Yo") and, optionally, the other participants ("Ellos") as separate 16 kHz mono speech segments. */
export class MeetingRecorder {
  private ctx?: AudioContext
  private streams: MediaStream[] = []
  private cleanups: (() => void)[] = []
  private segmenters = new Map<Track, SpeechSegmenter>()
  private merger: TurnMerger
  private events: RecorderEvents

  constructor(events: RecorderEvents) {
    this.events = events
    this.merger = new TurnMerger(events.onChunk)
  }

  async start(source: SystemSource) {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    this.streams.push(mic)

    let system: MediaStream | undefined
    if (source?.kind === 'display') {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
        // Chrome-specific hints so the picker offers system/window audio.
        ...({ systemAudio: 'include', windowAudio: 'system' } as object),
      })
      this.streams.push(display)
      const audioTracks = display.getAudioTracks()
      if (audioTracks.length === 0) {
        this.stop()
        throw new Error('No se compartió audio. Vuelve a intentarlo y activa "Compartir audio" en el diálogo de Chrome.')
      }
      audioTracks[0].addEventListener('ended', () => this.events.onSystemAudioLost())
      system = new MediaStream(audioTracks)
    } else if (source?.kind === 'device') {
      // A virtual device (BlackHole, VB-Cable…) carries the meeting app's output: keep it unprocessed.
      system = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: source.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
      this.streams.push(system)
      system.getAudioTracks()[0]?.addEventListener('ended', () => this.events.onSystemAudioLost())
    }

    try {
      this.ctx = new AudioContext({ sampleRate: TARGET_RATE })
      this.ctx.createMediaStreamSource(mic).disconnect()
    } catch {
      // Some browsers refuse to resample a MediaStream; record at the native rate and resample ourselves.
      await this.ctx?.close()
      this.ctx = new AudioContext()
    }
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP_WORKLET], { type: 'text/javascript' })))

    this.tap('mic', mic)
    if (system) this.tap('sys', system)
  }

  private tap(track: Track, stream: MediaStream) {
    const ctx = this.ctx!
    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'tap')
    let lastAudioAt = 0
    const segmenter = new SpeechSegmenter(ctx.sampleRate, (startMs, samples) => {
      const resampled = resample(samples, ctx.sampleRate)
      if (!isSilent(resampled)) this.merger.add(track, startMs, resampled)
    })
    this.segmenters.set(track, segmenter)

    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const now = performance.now()
      if (track === 'mic' && lastAudioAt && now - lastAudioAt > GAP_MS) this.events.onGap?.(now - lastAudioAt)
      lastAudioAt = now
      segmenter.push(e.data)
      let peak = 0
      for (const v of e.data) peak = Math.max(peak, Math.abs(v))
      this.events.onLevel(track, peak)
    }
    source.connect(node)
    this.cleanups.push(() => {
      source.disconnect()
      node.disconnect()
    })
  }

  /** Mobile browsers may suspend audio while the page is hidden; call when it is visible again. */
  async resume() {
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') await this.ctx.resume().catch(() => {})
  }

  async stop() {
    for (const segmenter of this.segmenters.values()) segmenter.flush()
    this.segmenters.clear()
    this.merger.flush()
    this.cleanups.forEach((fn) => fn())
    this.cleanups = []
    this.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()))
    this.streams = []
    if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close()
  }
}

/** Decodes an uploaded audio/video file into 16 kHz mono speech segments (treated as the "Ellos" track). */
export async function fileToChunks(file: File): Promise<{ chunks: Chunk[]; durationSec: number }> {
  const decoder = new AudioContext()
  const decoded = await decoder.decodeAudioData(await file.arrayBuffer())
  await decoder.close()
  if (decoded.duration > MAX_MINUTES * 60) throw new Error(`El archivo supera los ${MAX_MINUTES} minutos permitidos.`)

  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * TARGET_RATE), TARGET_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  const rendered = (await offline.startRendering()).getChannelData(0)

  const chunks: Chunk[] = []
  const merger = new TurnMerger((chunk) => chunks.push(chunk))
  const segmenter = new SpeechSegmenter(TARGET_RATE, (startMs, samples) => {
    if (!isSilent(samples)) merger.add('sys', startMs, samples)
  })
  segmenter.push(rendered)
  segmenter.flush()
  merger.flush()
  return { chunks, durationSec: Math.round(decoded.duration) }
}

// ---------- Voice notes for the assistant ----------

/** Mirrors MAX_VOICE_NOTE_SECONDS in amplify/functions/shared/models.ts, which the backend enforces. */
export const MAX_VOICE_SECONDS = 60
const MIN_VOICE_SECONDS = 1
// Voxtral makes up text for clips with barely any speech, so those are never sent.
const MIN_VOICE_SPEECH_SECONDS = 0.5

export function voicePath(identityId: string, id: string) {
  return `meetings/${identityId}/voice/${id}.wav`
}

export type VoiceClip = { ok: true; wav: Blob; seconds: number } | { ok: false; reason: 'short' | 'silent' }

/** Records a single microphone clip and returns it as a 16 kHz WAV, or why it is not worth transcribing. */
export class VoiceRecorder {
  private ctx?: AudioContext
  private stream?: MediaStream
  private cleanup?: () => void
  private parts: Float32Array[] = []
  private length = 0
  private onLevel: (level: number) => void

  constructor(onLevel: (level: number) => void) {
    this.onLevel = onLevel
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    try {
      this.ctx = new AudioContext({ sampleRate: TARGET_RATE })
      this.ctx.createMediaStreamSource(this.stream).disconnect()
    } catch {
      await this.ctx?.close()
      this.ctx = new AudioContext()
    }
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP_WORKLET], { type: 'text/javascript' })))
    const source = this.ctx.createMediaStreamSource(this.stream)
    const node = new AudioWorkletNode(this.ctx, 'tap')
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      this.parts.push(e.data)
      this.length += e.data.length
      let peak = 0
      for (const v of e.data) peak = Math.max(peak, Math.abs(v))
      this.onLevel(peak)
    }
    source.connect(node)
    this.cleanup = () => {
      source.disconnect()
      node.disconnect()
    }
  }

  get seconds() {
    return this.ctx ? this.length / this.ctx.sampleRate : 0
  }

  /** Stops recording. Without `keep` the clip is thrown away. */
  async stop(keep = true): Promise<VoiceClip | null> {
    const rate = this.ctx?.sampleRate ?? TARGET_RATE
    this.cleanup?.()
    this.stream?.getTracks().forEach((t) => t.stop())
    if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close()
    if (!keep) return null

    const samples = resample(concat(this.parts, this.length), rate).subarray(0, MAX_VOICE_SECONDS * TARGET_RATE)
    this.parts = []
    const seconds = samples.length / TARGET_RATE
    if (seconds < MIN_VOICE_SECONDS) return { ok: false, reason: 'short' }

    const frame = Math.round(FRAME_SECONDS * TARGET_RATE)
    let speech = 0
    for (let offset = 0; offset + frame <= samples.length; offset += frame) {
      if (rms(samples.subarray(offset, offset + frame)) > SPEECH_RMS) speech += frame
    }
    if (speech < MIN_VOICE_SPEECH_SECONDS * TARGET_RATE) return { ok: false, reason: 'silent' }
    return { ok: true, wav: encodeWav(samples), seconds }
  }
}
