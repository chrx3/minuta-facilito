export const TARGET_RATE = 16000
export const MAX_MINUTES = 60
/** Mirrors MAX_MEETINGS_PER_DAY in amplify/functions/shared/models.ts, which the backend enforces. */
export const MAX_MEETINGS_PER_DAY = 1000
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

  /** True between utterances: nothing is being collected. */
  get idle() {
    return this.parts.length === 0
  }

  /** Where the next sample falls, in milliseconds from the start of the stream. */
  get positionMs() {
    return ((this.consumed + this.pendingLength) / this.rate) * 1000
  }

  /** Jumps the clock forward to `ms` after audio was missed, closing whatever was being collected. */
  seek(ms: number) {
    this.flush()
    this.preroll = []
    this.consumed = Math.max(this.consumed, Math.round((ms / 1000) * this.rate))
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

function isIos() {
  // iPadOS presents itself as a Mac; only the touch points give it away.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

/**
 * Phones and tablets: there the others can only be recorded by the device's own microphone, which is what
 * in-person meetings need anyway. Android and iOS are named because some of their browsers expose
 * getDisplayMedia without implementing it; anything else counts when it has a touch (coarse) pointer and no screen capture.
 */
export function isMobileRecorder() {
  if (isIos() || /Android/.test(navigator.userAgent)) return true
  const canCaptureScreen = !!navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices
  return !canCaptureScreen && window.matchMedia('(pointer: coarse)').matches
}

/**
 * What happens to the microphone when the page leaves the screen (another app, locked phone):
 * - 'continues': Chrome on Android keeps capturing; only the live processing stops, and the backup recording fills it in.
 * - 'stops': iOS ends the capture of browsers other than Safari. The recorder reopens the microphone on return.
 * - 'stops-installed': the same for a web app added to the iOS home screen, where opening it in Safari is the way out.
 * - 'unreliable': Safari on iOS and the rest usually go on, but the system may pause the microphone.
 */
export function backgroundCapture(): 'continues' | 'stops' | 'stops-installed' | 'unreliable' {
  const ua = navigator.userAgent
  if (isIos()) {
    const installed = (navigator as { standalone?: boolean }).standalone === true || window.matchMedia('(display-mode: standalone)').matches
    if (installed) return 'stops-installed'
    return /CriOS|FxiOS|EdgiOS/.test(ua) ? 'stops' : 'unreliable'
  }
  return /Android/.test(ua) && /Chrome\//.test(ua) && !/Firefox/.test(ua) ? 'continues' : 'unreliable'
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

// The meeting tap sends ~60 ms of audio per message (a message per render quantum floods the main thread on phones)
// and stamps each one with the wall-clock time of its first sample, so a suspension shows up as a jump in time.
const MEETING_TAP_WORKLET = `
class MeetingTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.ceil((sampleRate * 0.06) / 128) * 128;
    this.buffer = new Float32Array(this.size);
    this.filled = 0;
    this.at = 0;
  }
  send() {
    this.port.postMessage({ at: this.at, samples: this.buffer.slice(0, this.filled) });
    this.filled = 0;
  }
  process(inputs) {
    const channel = inputs[0][0];
    if (!channel || channel.length > this.size) return true;
    if (this.filled + channel.length > this.size) this.send();
    if (this.filled === 0) this.at = Date.now();
    this.buffer.set(channel, this.filled);
    this.filled += channel.length;
    if (this.filled >= this.size) this.send();
    return true;
  }
}
registerProcessor('meeting-tap', MeetingTap);`

type TapBatch = { at: number; samples: Float32Array }

type RecorderEvents = {
  onChunk: (chunk: Chunk) => void
  onLevel: (track: Track, level: number) => void
  onSystemAudioLost: () => void
  /**
   * The microphone delivered no live audio for a while (the system suspended the page or took the microphone away).
   * recoveredMs of it were rescued from the backup recording and arrive as chunks; lostMs were not recorded at all.
   */
  onGap?: (recoveredMs: number, lostMs: number) => void
  /** The microphone stopped and reopening it did not bring the audio back (true), or it works again (false). */
  onMicLost?: (lost: boolean) => void
}

export type RecorderOptions = {
  /** Phones: keep a backup recording of the microphone to fill what the live path misses, and reopen the microphone when the system stops it. */
  resilient?: boolean
}

// All in wall-clock milliseconds (Date.now()).
type Span = { from: number; to: number }
type BackupPart = Span & { blob: Blob }

// Audio arrives every few milliseconds while the page runs; a longer silence from the tap means a suspension.
const GAP_MS = 1000
// The segmenter's clock follows the samples it receives; past this lag behind the wall clock it is moved forward.
const RESYNC_MS = 500
// Shorter stretches of backup audio are not worth a chunk of their own.
const MIN_FILL_MS = 500
// A backup part with nothing to fill is thrown away at this age, which bounds the memory it takes.
const BACKUP_PART_MS = 120_000
// While live audio is missing, the backup is read this often, so it keeps reaching the server from the background.
const FILL_EVERY_MS = 20_000
const WATCHDOG_MS = 2000
// With the page in view, this long without microphone audio means the system stopped it.
const STALL_MS = 2500
// A muted microphone (a phone call, another app) usually comes back on its own.
const MUTED_GRACE_MS = 6000
const REOPEN_EVERY_MS = 8000
const MAX_REOPENS = 5
const RECORDER_STOP_TIMEOUT_MS = 3000

function openMicrophone() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
}

// A microphone the system paused is recorded as digital silence for as long as it lasts; a real room, however quiet,
// is not, and a short run of zeros is just a pause between words. Returns how many milliseconds of 16 kHz samples
// belong to runs of such silence of at least PAUSED_RUN_MS, measured in windows of a tenth of a second.
const PAUSED_RUN_MS = 3000

function pausedMs(samples: Float32Array) {
  const window = TARGET_RATE / 10
  let paused = 0
  let run = 0
  const closeRun = () => {
    if (run >= PAUSED_RUN_MS) paused += run
    run = 0
  }
  for (let start = 0; start + window <= samples.length; start += window) {
    let live = false
    for (let i = start; i < start + window && !live; i += 4) live = Math.abs(samples[i]) > 1e-4
    if (live) closeRun()
    else run += 100
  }
  closeRun()
  return paused
}

/**
 * A second, continuous recording of the microphone made by the browser's own MediaRecorder. It does not depend on
 * the AudioContext, so it keeps capturing where phones suspend audio processing for pages in the background.
 * It is cut into consecutive parts; each is only decoded if the live path missed something during it.
 */
class MicBackup {
  private stream: MediaStream
  private current?: { recorder: MediaRecorder; from: number; blobs: Blob[] }

  private constructor(stream: MediaStream) {
    this.stream = stream
  }

  static start(stream: MediaStream) {
    if (typeof MediaRecorder === 'undefined') return undefined
    const backup = new MicBackup(stream)
    backup.current = backup.begin()
    return backup.current ? backup : undefined
  }

  /** When the part being recorded started. */
  get since() {
    return this.current?.from ?? Date.now()
  }

  private begin() {
    try {
      const recorder = new MediaRecorder(this.stream, { audioBitsPerSecond: 48_000 })
      const part = { recorder, from: Date.now(), blobs: [] as Blob[] }
      recorder.ondataavailable = (event) => {
        if (event.data.size) part.blobs.push(event.data)
      }
      // Data is handed over every second, so a recorder that breaks still leaves what it had.
      recorder.start(1000)
      return part
    } catch (error) {
      console.warn('Backup recording unavailable', error)
      return undefined
    }
  }

  /** Closes the part being recorded and returns it; with `restart`, the next one starts first so nothing falls between them. */
  rotate(restart: boolean): Promise<BackupPart | null> {
    const previous = this.current
    this.current = restart ? this.begin() : undefined
    if (!previous) return Promise.resolve(null)
    const to = Date.now()
    return new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        const { recorder, from, blobs } = previous
        // An empty part still counts: it tells that nothing was recorded during its time.
        resolve({ from, to, blob: new Blob(blobs, { type: recorder.mimeType }) })
      }
      if (previous.recorder.state === 'inactive') return done()
      previous.recorder.onstop = done
      previous.recorder.onerror = done
      // A recorder the system broke may never report that it stopped.
      setTimeout(done, RECORDER_STOP_TIMEOUT_MS)
      try {
        previous.recorder.stop()
      } catch {
        done()
      }
    })
  }
}

/** Records the microphone ("Yo") and, optionally, the other participants ("Ellos") as separate 16 kHz mono speech segments. */
export class MeetingRecorder {
  private ctx?: AudioContext
  private mic?: MediaStream
  private system?: MediaStream
  private streams: MediaStream[] = []
  private taps = new Map<Track, { segmenter: SpeechSegmenter; disconnect: () => void }>()
  private merger: TurnMerger
  private events: RecorderEvents
  private stopped = false
  // The recording's clock is the wall clock: startMs of every chunk is the time since startWall.
  private startWall = 0
  private lastAudioEnd = new Map<Track, number>()

  // Only on phones (options.resilient):
  private resilient = false
  private backup?: MicBackup
  private parts: BackupPart[] = []
  // Stretches without live microphone audio, already over, still to be filled from the backup.
  private gaps: Span[] = []
  // Up to when the backup parts already read reach: a gap beyond it that no later part covers was not recorded at all.
  private backupReadUntil = 0
  private collecting: Promise<void> = Promise.resolve()
  private filling: Promise<void> = Promise.resolve()
  private fill?: { segmenter: SpeechSegmenter; endWall: number }
  private fillMerger: TurnMerger
  private watchdog?: ReturnType<typeof setInterval>
  // Since when audio is expected to arrive: the page came into view, or something was just done to bring it back.
  private waitingSince = 0
  private reviving = false
  private nudged = false
  private reopens = 0
  private lastReopenAt = 0
  private micLost = false

  constructor(events: RecorderEvents) {
    this.events = events
    this.merger = new TurnMerger(events.onChunk)
    this.fillMerger = new TurnMerger(events.onChunk)
  }

  async start(source: SystemSource, options: RecorderOptions = {}) {
    this.resilient = !!options.resilient
    this.mic = await openMicrophone()
    this.streams.push(this.mic)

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
      this.system = new MediaStream(audioTracks)
    } else if (source?.kind === 'device') {
      // A virtual device (BlackHole, VB-Cable…) carries the meeting app's output: keep it unprocessed.
      this.system = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: source.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
      this.streams.push(this.system)
      this.system.getAudioTracks()[0]?.addEventListener('ended', () => this.events.onSystemAudioLost())
    }

    await this.openContext(this.mic)
    this.startWall = this.waitingSince = this.backupReadUntil = Date.now()
    this.lastAudioEnd.set('mic', this.startWall)
    this.tap('mic', this.mic)
    if (this.system) this.tap('sys', this.system)

    if (this.resilient) {
      this.watchMic(this.mic)
      this.backup = MicBackup.start(this.mic)
      this.watchdog = setInterval(() => this.keepAlive(), WATCHDOG_MS)
    }
  }

  private async openContext(mic: MediaStream) {
    try {
      this.ctx = new AudioContext({ sampleRate: TARGET_RATE })
      this.ctx.createMediaStreamSource(mic).disconnect()
    } catch {
      // Some browsers refuse to resample a MediaStream; record at the native rate and resample ourselves.
      await this.ctx?.close()
      this.ctx = new AudioContext()
    }
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([MEETING_TAP_WORKLET], { type: 'text/javascript' })))
  }

  private tap(track: Track, stream: MediaStream) {
    const ctx = this.ctx!
    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'meeting-tap')
    const segmenter = new SpeechSegmenter(ctx.sampleRate, (startMs, samples) => {
      const resampled = resample(samples, ctx.sampleRate)
      if (!isSilent(resampled)) this.merger.add(track, startMs, resampled)
    })
    node.port.onmessage = (e: MessageEvent<TapBatch>) => this.onAudio(track, segmenter, ctx.sampleRate, e.data)
    source.connect(node)
    this.taps.set(track, {
      segmenter,
      disconnect: () => {
        node.port.onmessage = null
        source.disconnect()
        node.disconnect()
      },
    })
  }

  private micIsLive() {
    const track = this.mic?.getAudioTracks()[0]
    return track?.readyState === 'live' && !track.muted
  }

  private onAudio(track: Track, segmenter: SpeechSegmenter, rate: number, { at, samples }: TapBatch) {
    if (this.stopped) return
    // A microphone the system muted or ended still "delivers" silence: it counts as no audio, so the gap is seen and filled.
    if (this.resilient && track === 'mic' && !this.micIsLive()) {
      this.events.onLevel('mic', 0)
      return
    }
    // Audio that stopped arriving leaves the segmenter's clock behind the wall clock. A long stop is a gap;
    // a small lag (dropped buffers) is corrected between utterances, so no one is cut mid-sentence.
    const clockMs = at - this.startWall
    const behindMs = clockMs - segmenter.positionMs
    if (behindMs > GAP_MS || (behindMs > RESYNC_MS && segmenter.idle)) {
      const lastEnd = this.lastAudioEnd.get(track)
      if (track === 'mic' && lastEnd !== undefined && at - lastEnd > GAP_MS) this.onGapClosed({ from: lastEnd, to: at })
      // Blocks close too: what comes next must not be joined to audio from before the jump.
      segmenter.seek(clockMs)
      this.merger.flush()
    }
    this.lastAudioEnd.set(track, at + (samples.length / rate) * 1000)
    segmenter.push(samples)
    let peak = 0
    for (const v of samples) peak = Math.max(peak, Math.abs(v))
    this.events.onLevel(track, peak)
  }

  private onGapClosed(gap: Span) {
    if (!this.backup) {
      this.events.onGap?.(0, gap.to - gap.from)
      return
    }
    this.gaps.push(gap)
    // The backup holds what was said meanwhile: bring it in now rather than at its next turn.
    void this.rotateBackup()
  }

  /** The stretch without microphone audio that is still going on at `now`, if it is longer than minMs. */
  private openGap(now: number, minMs: number): Span | null {
    const lastEnd = this.lastAudioEnd.get('mic')
    return lastEnd !== undefined && now - lastEnd > minMs ? { from: lastEnd, to: now } : null
  }

  /** Closes the backup part being recorded and queues it. One at a time, so the parts stay in order. */
  private collectPart(backup: MicBackup | undefined, restart: boolean) {
    this.collecting = this.collecting.then(async () => {
      const part = await backup?.rotate(restart)
      if (part) this.parts.push(part)
    })
    return this.collecting
  }

  private async rotateBackup(final = false) {
    await this.collectPart(this.backup, !final)
    if (final) return this.drain(true)
    // A part is read once the live audio had time to show whether it kept up until the part's end.
    setTimeout(() => void this.drain(false), GAP_MS + 500)
  }

  private drain(final: boolean) {
    this.filling = this.filling
      .then(async () => {
        while (this.parts.length && (final || Date.now() - this.parts[0].to > GAP_MS)) {
          const part = this.parts.shift()!
          await this.fillFrom(part, final)
          this.gaps = this.gaps.filter((gap) => gap.to > part.to)
          // A hidden page may be closed by the system at any moment: what was rescued is sent now, not held for a longer block.
          if (document.visibilityState !== 'visible') this.fillMerger.flush()
        }
        if (final) {
          // No part is left to cover what is still missing: the backup was not recording either.
          const now = Date.now()
          this.reportGap(0, this.missedBetween(this.missing(now, MIN_FILL_MS), this.backupReadUntil, now))
          this.gaps = []
        }
        if (final || (this.parts.length === 0 && this.gaps.length === 0 && !this.openGap(Date.now(), GAP_MS))) this.closeFill()
      })
      .catch((error) => console.warn('Backup audio could not be used', error))
    return this.filling
  }

  /** Every stretch without live microphone audio still to be filled, including the one going on at `now` if it is longer than openMinMs. */
  private missing(now: number, openMinMs: number) {
    const open = this.openGap(now, openMinMs)
    return open ? [...this.gaps, open] : this.gaps
  }

  /** How much of the given gaps falls between two moments. */
  private missedBetween(gaps: Span[], from: number, to: number) {
    return gaps.reduce((total, gap) => total + Math.max(0, Math.min(gap.to, to) - Math.max(gap.from, from)), 0)
  }

  private reportGap(recoveredMs: number, lostMs: number) {
    const lost = lostMs < GAP_MS ? 0 : lostMs
    if (recoveredMs > 0 || lost > 0) this.events.onGap?.(recoveredMs, lost)
  }

  /** Turns the stretches of a backup part that the live path missed into chunks, at their place in the recording. */
  private async fillFrom(part: BackupPart, final: boolean) {
    const gaps = final ? this.missing(part.to, MIN_FILL_MS) : this.missing(Date.now(), GAP_MS)
    // Between the previous part and this one no backup was recording (the system had ended the microphone).
    let lostMs = this.missedBetween(gaps, this.backupReadUntil, part.from)
    this.backupReadUntil = Math.max(this.backupReadUntil, part.to)
    const lengthOf = (span: Span) => span.to - span.from
    const spans = gaps
      .map((gap) => ({ from: Math.max(gap.from, part.from), to: Math.min(gap.to, part.to) }))
      .filter((gap) => lengthOf(gap) >= MIN_FILL_MS)
    if (spans.length === 0) return this.reportGap(0, lostMs)

    let pcm: Float32Array
    try {
      pcm = part.blob.size ? await this.decode(part.blob) : new Float32Array(0)
    } catch (error) {
      console.warn('Backup audio could not be decoded', error)
      return this.reportGap(0, lostMs + spans.reduce((total, span) => total + lengthOf(span), 0))
    }

    const perMs = TARGET_RATE / 1000
    const pcmMs = pcm.length / perMs
    // The backup may have stopped for a while too (a frozen page, an ended microphone). That time is taken out of
    // the longest gap, where it most likely happened, so the audio before and after it keeps its place.
    const missingMs = Math.max(0, lengthOf(part) - pcmMs)
    const longest = spans.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a))
    let shiftMs = 0
    let recoveredMs = 0
    for (const span of spans) {
      const fromMs = Math.max(0, span.from - part.from - shiftMs)
      if (span === longest && missingMs > RESYNC_MS) shiftMs = missingMs
      const toMs = Math.min(span.to - part.from - shiftMs, pcmMs)
      const samples = pcm.subarray(Math.round(fromMs * perMs), Math.round(Math.max(fromMs, toMs) * perMs))
      const gotMs = samples.length / perMs - pausedMs(samples)
      if (gotMs >= MIN_FILL_MS) {
        this.feedFill(span.from, samples)
        recoveredMs += gotMs
      }
      lostMs += Math.max(0, lengthOf(span) - (gotMs >= MIN_FILL_MS ? gotMs : 0))
    }
    this.reportGap(recoveredMs, lostMs)
  }

  private async decode(blob: Blob) {
    const data = await blob.arrayBuffer()
    let decoded: AudioBuffer
    try {
      // decodeAudioData takes the buffer away, hence the copy for the second attempt.
      decoded = await this.ctx!.decodeAudioData(data.slice(0))
    } catch {
      decoded = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(data)
    }
    // A microphone recording carries the same signal on every channel.
    return resample(decoded.getChannelData(0), decoded.sampleRate)
  }

  /** Backup audio that follows the previous piece goes through the same segmenter, so speech is not cut where parts meet. */
  private feedFill(fromWall: number, samples: Float32Array) {
    if (!this.fill || Math.abs(fromWall - this.fill.endWall) > RESYNC_MS) {
      this.fill?.segmenter.flush()
      const baseMs = fromWall - this.startWall
      const segmenter = new SpeechSegmenter(TARGET_RATE, (startMs, speech) => {
        if (!isSilent(speech)) this.fillMerger.add('mic', Math.round(baseMs + startMs), speech)
      })
      this.fill = { segmenter, endWall: fromWall }
    }
    this.fill.segmenter.push(samples)
    this.fill.endWall += samples.length / (TARGET_RATE / 1000)
  }

  private closeFill() {
    this.fill?.segmenter.flush()
    this.fill = undefined
    this.fillMerger.flush()
  }

  private watchMic(mic: MediaStream) {
    // An ended microphone never comes back: open it again (at once if the page is in view, otherwise on return).
    mic.getAudioTracks()[0]?.addEventListener('ended', () => void this.revive())
  }

  private keepAlive() {
    if (this.stopped) return
    const now = Date.now()
    const missing = this.gaps.length > 0 || this.openGap(now, GAP_MS) !== null
    if (this.backup && now - this.backup.since >= (missing ? FILL_EVERY_MS : BACKUP_PART_MS)) void this.rotateBackup()
    void this.revive()
  }

  /**
   * With the page in view the microphone must be delivering audio. If it is not, the system stopped it while the page
   * was away: first the AudioContext is restarted and, if that is not enough, the microphone is opened again.
   * `force` skips the waiting: the user asked for it, and their tap lets the browser start audio again.
   */
  private async revive(force = false) {
    if (this.reviving || this.stopped || document.visibilityState !== 'visible') return
    const now = Date.now()
    const track = this.mic?.getAudioTracks()[0]
    const ended = track?.readyState !== 'live'
    if (!force) {
      if (!ended && now - (this.lastAudioEnd.get('mic') ?? 0) < STALL_MS) {
        this.nudged = false
        this.reopens = 0
        if (this.micLost) this.events.onMicLost?.((this.micLost = false))
        return
      }
      if (!ended) {
        // Audio may be about to return on its own: the page just came back, or something was just tried.
        if (now - this.waitingSince < (track?.muted ? MUTED_GRACE_MS : STALL_MS)) return
        if (!track?.muted && !this.nudged) {
          // iOS can leave the context stopped, even while reporting it as running: suspend and resume restarts it.
          // Not awaited: on iOS these promises may never settle.
          this.nudged = true
          this.waitingSince = now
          if (this.ctx?.state === 'running') void this.ctx.suspend().catch(() => {})
          void this.ctx?.resume().catch(() => {})
          return
        }
      }
      // Reopening already failed to bring the audio back: the user's tap may be what the browser is waiting for.
      if (this.reopens > 0 && !this.micLost) this.events.onMicLost?.((this.micLost = true))
      if (this.reopens >= MAX_REOPENS || now - this.lastReopenAt < REOPEN_EVERY_MS) return
    }
    this.reviving = true
    this.lastReopenAt = now
    this.reopens++
    try {
      await this.reopenMicrophone()
    } catch (error) {
      console.warn('Microphone could not be reopened', error)
      if (!this.micLost) this.events.onMicLost?.((this.micLost = true))
    } finally {
      this.reviving = false
    }
  }

  private async reopenMicrophone() {
    const mic = await openMicrophone()
    if (this.stopped) {
      mic.getTracks().forEach((t) => t.stop())
      return
    }
    // What the old backup holds stays in line to fill the gap that is about to close.
    void this.collectPart(this.backup, false)
    for (const tap of this.taps.values()) {
      tap.segmenter.flush()
      tap.disconnect()
    }
    this.taps.clear()
    this.merger.flush()
    this.mic?.getTracks().forEach((t) => t.stop())
    this.streams = this.streams.filter((s) => s !== this.mic)
    this.mic = mic
    this.streams.push(mic)

    // A fresh context: the old one may be the part that is stuck.
    const previous = this.ctx
    await this.openContext(mic)
    void previous?.close().catch(() => {})
    void this.ctx?.resume().catch(() => {})
    this.waitingSince = Date.now()
    this.tap('mic', mic)
    if (this.system) this.tap('sys', this.system)
    this.watchMic(mic)
    this.backup = MicBackup.start(mic)
  }

  /** Call when the page is visible again: mobile browsers suspend audio while it is hidden. */
  resume() {
    this.waitingSince = Date.now()
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') void this.ctx.resume().catch(() => {})
    if (this.resilient) void this.revive()
  }

  /** The user asked to get the microphone back after it could not be reopened automatically. */
  reactivate() {
    return this.revive(true)
  }

  async stop() {
    if (this.stopped) return
    this.stopped = true
    clearInterval(this.watchdog)
    for (const tap of this.taps.values()) tap.segmenter.flush()
    this.merger.flush()
    // Whatever the live path missed up to this moment is still in the backup: it needs the context to be decoded.
    if (this.backup) await this.rotateBackup(true)
    for (const tap of this.taps.values()) tap.disconnect()
    this.taps.clear()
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
