import { useSyncExternalStore } from 'react'
import { fetchAuthSession } from 'aws-amplify/auth'
import { uploadData } from 'aws-amplify/storage'
import { client } from './client'
import { MAX_MEETINGS_PER_DAY, MAX_MINUTES, MeetingRecorder, chunkPath, fileToChunks, type Chunk, type SystemSource, type Track } from './audio'
import type { SentBlock } from '../components/useLiveSegments'

/**
 * The meeting being recorded lives here, outside any screen, so it keeps recording while the user
 * moves around the app. Screens read it with useRecording() and act through the exported functions.
 */
export type RecordingPhase = 'idle' | 'recording' | 'uploading' | 'processing'

export type RecordingState = {
  phase: RecordingPhase
  projectId: string | null
  meetingId: string | null
  title: string
  elapsed: number
  levels: Record<Track, number>
  uploaded: number
  recordingSystem: boolean
  notice: string
  pausedNotice: string
  sent: SentBlock[]
  error: string
}

const IDLE: RecordingState = {
  phase: 'idle',
  projectId: null,
  meetingId: null,
  title: '',
  elapsed: 0,
  levels: { mic: 0, sys: 0 },
  uploaded: 0,
  recordingSystem: false,
  notice: '',
  pausedNotice: '',
  sent: [],
  error: '',
}

let state = IDLE
const listeners = new Set<() => void>()
let finishedListener: ((projectId: string, meetingId: string) => void) | null = null

let recorder: MeetingRecorder | null = null
let session: { meetingId: string; identityId: string; uploads: Promise<unknown>[] } | null = null
// Blocks the recorder hands over before the meeting exists; uploaded as soon as it does.
let early: Chunk[] = []
let stopBackground: (() => void) | null = null

function set(patch: Partial<RecordingState>) {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRecording() {
  return useSyncExternalStore(subscribe, () => state)
}

export function isRecording() {
  return state.phase === 'recording'
}

/** Called once the minuta starts processing; the app uses it to open the meeting. */
export function onRecordingFinished(listener: (projectId: string, meetingId: string) => void) {
  finishedListener = listener
  return () => {
    if (finishedListener === listener) finishedListener = null
  }
}

export function clearRecordingError() {
  if (state.error) set({ error: '' })
}

// The backend enforces the daily quota when processing; checking first avoids recording audio that cannot be processed.
async function assertQuotaLeft() {
  const today = new Date().toISOString().slice(0, 10)
  let processed = 0
  let nextToken: string | null | undefined
  do {
    const page = await client.models.Meeting.list({
      filter: { createdAt: { beginsWith: today }, status: { ne: 'RECORDING' } },
      selectionSet: ['id'],
      nextToken,
    })
    processed += page.data.length
    nextToken = page.nextToken
  } while (nextToken && processed < MAX_MEETINGS_PER_DAY)
  if (processed >= MAX_MEETINGS_PER_DAY) {
    throw new Error(`Ya procesaste ${MAX_MEETINGS_PER_DAY} reuniones hoy, el máximo diario. El contador se reinicia a las 00:00 UTC.`)
  }
}

async function createMeeting(projectId: string, title: string) {
  const { identityId } = await fetchAuthSession()
  if (!identityId) throw new Error('No se pudo obtener tu identidad. Vuelve a iniciar sesión.')
  const { data: meeting, errors } = await client.models.Meeting.create({
    projectId,
    title,
    status: 'RECORDING',
    startedAt: new Date().toISOString(),
  })
  if (!meeting) throw new Error(errors?.[0]?.message ?? 'No se pudo crear la reunión')
  session = { meetingId: meeting.id, identityId, uploads: [] }
  set({ meetingId: meeting.id, projectId, title })
  early.forEach(upload)
  early = []
}

function upload(chunk: Chunk) {
  const s = session
  if (!s) {
    early.push(chunk)
    return
  }
  const task = uploadData({
    path: chunkPath(s.identityId, s.meetingId, chunk),
    data: chunk.wav,
    options: { contentType: 'audio/wav' },
  }).result.then(() => {
    if (session !== s) return
    set({ uploaded: state.uploaded + 1, sent: [...state.sent, { startMs: chunk.startMs, track: chunk.track, sentAt: state.elapsed }] })
  })
  s.uploads.push(task)
}

async function finish(durationSec: number) {
  const s = session!
  const projectId = state.projectId!
  set({ phase: 'uploading' })
  await Promise.all(s.uploads)
  set({ phase: 'processing' })
  await client.models.Meeting.update({ id: s.meetingId, durationSec })
  const { data, errors } = await client.mutations.processMeeting({ meetingId: s.meetingId, identityId: s.identityId })
  if (!data?.ok) throw new Error(data?.error ?? errors?.[0]?.message ?? 'No se pudo iniciar el procesamiento')
  reset()
  finishedListener?.(projectId, s.meetingId)
}

function reset(error = '') {
  stopBackground?.()
  stopBackground = null
  recorder = null
  session = null
  early = []
  state = { ...IDLE, error }
  listeners.forEach((listener) => listener())
}

/** Timer, wake lock, resume after the page was hidden, and a warning before closing the tab: only while recording. */
function startBackground() {
  let wasHidden = false
  let lock: WakeLockSentinel | null = null
  let active = true

  const timer = setInterval(() => {
    set({ elapsed: state.elapsed + 1 })
    if (state.elapsed >= MAX_MINUTES * 60) void stopRecording()
  }, 1000)

  // Keeps the screen on (a locked phone may stop the microphone). The lock drops whenever the page is hidden.
  async function acquireLock() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || (lock && !lock.released)) return
    try {
      lock = await navigator.wakeLock.request('screen')
      if (!active) void lock.release()
    } catch {
      // Denied (battery saver, iframe policy…): recording goes on without it.
    }
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') wasHidden = true
    else {
      void recorder?.resume()
      void acquireLock()
    }
  }

  const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()

  void acquireLock()
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('beforeunload', onBeforeUnload)

  stopBackground = () => {
    active = false
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('beforeunload', onBeforeUnload)
    void lock?.release().catch(() => {})
  }

  return (gapMs: number) => {
    const seconds = Math.max(1, Math.round(gapMs / 1000))
    set({
      pausedNotice: wasHidden
        ? `La grabación se pausó mientras estuviste fuera de la página (unos ${seconds} s). Lo que se dijo en ese momento no quedó grabado.`
        : `La grabación se interrumpió unos ${seconds} s. Lo que se dijo en ese momento no quedó grabado.`,
    })
    wasHidden = false
  }
}

export async function startRecording(projectId: string, title: string, source: SystemSource) {
  if (state.phase !== 'idle') return
  set({ error: '' })
  let rec: MeetingRecorder | null = null
  try {
    await assertQuotaLeft()
    let onGap: (gapMs: number) => void = () => {}
    rec = new MeetingRecorder({
      onChunk: upload,
      onLevel: (track, level) => set({ levels: { ...state.levels, [track]: level } }),
      onSystemAudioLost: () => set({ recordingSystem: false, notice: 'Se perdió el audio de los demás. Sigo grabando solo tu micrófono.' }),
      onGap: (gapMs) => onGap(gapMs),
    })
    await rec.start(source)
    await createMeeting(projectId, title)
    recorder = rec
    onGap = startBackground()
    set({ phase: 'recording', recordingSystem: source !== null })
  } catch (err) {
    await rec?.stop()
    reset(err instanceof Error ? err.message : String(err))
  }
}

export async function stopRecording() {
  if (state.phase !== 'recording') return
  try {
    stopBackground?.()
    stopBackground = null
    await recorder?.stop()
    await finish(state.elapsed)
  } catch (err) {
    // The audio already uploaded stays in the meeting: it can be processed later from the meeting page.
    reset(err instanceof Error ? err.message : String(err))
  }
}

export async function uploadRecordingFile(projectId: string, title: string, file: File) {
  if (state.phase !== 'idle') return
  set({ error: '' })
  try {
    await assertQuotaLeft()
    set({ phase: 'uploading', projectId })
    const { chunks, durationSec } = await fileToChunks(file)
    if (chunks.length === 0) throw new Error('No se detectó voz en el archivo.')
    await createMeeting(projectId, title || file.name.replace(/\.[^.]+$/, ''))
    chunks.forEach(upload)
    await finish(durationSec)
  } catch (err) {
    reset(err instanceof Error ? err.message : String(err))
  }
}

/** A meeting left in RECORDING (the page was closed mid-recording): turns the audio already uploaded into its minuta. */
export async function processInterruptedMeeting(meetingId: string) {
  const { identityId } = await fetchAuthSession()
  if (!identityId) throw new Error('No se pudo obtener tu identidad. Vuelve a iniciar sesión.')
  const { data, errors } = await client.mutations.processMeeting({ meetingId, identityId })
  if (!data?.ok) throw new Error(data?.error ?? errors?.[0]?.message ?? 'No se pudo iniciar el procesamiento')
}
