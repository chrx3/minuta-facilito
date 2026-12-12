export const TARGET_RATE = 16000
// Must match CHUNK_SECONDS in amplify/functions/shared/models.ts
export const CHUNK_SECONDS = 30
export const MAX_MINUTES = 60
const SILENCE_RMS = 0.004

export type Track = 'mic' | 'sys'
export type Chunk = { index: number; track: Track; wav: Blob }

export function chunkPath(identityId: string, meetingId: string, chunk: Pick<Chunk, 'index' | 'track'>) {
  return `meetings/${identityId}/${meetingId}/${String(chunk.index).padStart(4, '0')}-${chunk.track}.wav`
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

type RecorderEvents = {
  onChunk: (chunk: Chunk) => void
  onLevel: (track: Track, level: number) => void
  onSystemAudioLost: () => void
}

/** Records the microphone ("Yo") and, optionally, system audio ("Ellos") as separate 16 kHz mono WAV chunks. */
export class MeetingRecorder {
  private ctx?: AudioContext
  private streams: MediaStream[] = []
  private cleanups: (() => void)[] = []
  private buffers = new Map<Track, { parts: Float32Array[]; length: number; index: number }>()
  private events: RecorderEvents

  constructor(events: RecorderEvents) {
    this.events = events
  }

  async start(captureSystem: boolean) {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    this.streams.push(mic)

    let system: MediaStream | undefined
    if (captureSystem) {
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
    const state = { parts: [] as Float32Array[], length: 0, index: 0 }
    const samplesPerChunk = CHUNK_SECONDS * ctx.sampleRate
    this.buffers.set(track, state)

    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      state.parts.push(e.data)
      state.length += e.data.length
      let peak = 0
      for (const v of e.data) peak = Math.max(peak, Math.abs(v))
      this.events.onLevel(track, peak)
      if (state.length >= samplesPerChunk) this.flush(track)
    }
    source.connect(node)
    this.cleanups.push(() => {
      source.disconnect()
      node.disconnect()
    })
  }

  private flush(track: Track) {
    const state = this.buffers.get(track)
    if (!state || state.length === 0) return
    const merged = new Float32Array(state.length)
    let offset = 0
    for (const part of state.parts) {
      merged.set(part, offset)
      offset += part.length
    }
    const index = state.index++
    state.parts = []
    state.length = 0
    const samples = resample(merged, this.ctx!.sampleRate)
    if (samples.length < TARGET_RATE || isSilent(samples)) return
    this.events.onChunk({ index, track, wav: encodeWav(samples) })
  }

  async stop() {
    for (const track of this.buffers.keys()) this.flush(track)
    this.cleanups.forEach((fn) => fn())
    this.cleanups = []
    this.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()))
    this.streams = []
    if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close()
  }
}

/** Decodes an uploaded audio/video file into 16 kHz mono chunks (treated as the "Ellos" track). */
export async function fileToChunks(file: File): Promise<Chunk[]> {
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

  const perChunk = CHUNK_SECONDS * TARGET_RATE
  const chunks: Chunk[] = []
  for (let index = 0; index * perChunk < rendered.length; index++) {
    const samples = rendered.slice(index * perChunk, (index + 1) * perChunk)
    if (samples.length < TARGET_RATE || isSilent(samples)) continue
    chunks.push({ index, track: 'sys', wav: encodeWav(samples) })
  }
  return chunks
}
