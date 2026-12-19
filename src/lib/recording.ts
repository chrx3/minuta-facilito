import { useSyncExternalStore } from 'react'
import { fetchAuthSession } from 'aws-amplify/auth'
import { uploadData } from 'aws-amplify/storage'
import { client } from './client'
import {
  MAX_MEETINGS_PER_DAY,
  MAX_RECORDING_HOURS,
  MAX_UPLOAD_BYTES,
  MeetingRecorder,
  chunkPath,
  isMobileRecorder,
  sourcePath,
  type Chunk,
  type SystemSource,
  type Track,
} from './audio'
import { formatDuration } from './format'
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
  /** Share of an uploaded file already sent, from 0 to 1. */
  progress: number
  recordingSystem: boolean
  notice: string
  /** Audio that was not recorded (the system paused the microphone). */
  pausedNotice: string
  /** Audio the live path missed while the page was away, rescued from the backup recording. */
  recoveredNotice: string
  /** The microphone stopped and could not be reopened automatically: the user can ask again with reactivateMicrophone(). */
  micLost: boolean
  sent: SentBlock[]
  error: string
  /** A recording of this device that never finished (the system closed the page): its audio can still become a minuta. */
  interrupted: InterruptedRecording | null
}

export type InterruptedRecording = { projectId: string; meetingId: string; title: string }

// Survives the page being closed, so the next visit can offer to finish what was recorded.
const INTERRUPTED_KEY = 'minuta.recording'

function readInterrupted(): InterruptedRecording | null {
  try {
    const saved = JSON.parse(localStorage.getItem(INTERRUPTED_KEY) ?? 'null') as Partial<InterruptedRecording> | null
    return saved?.projectId && saved.meetingId ? { projectId: saved.projectId, meetingId: saved.meetingId, title: saved.title ?? '' } : null
  } catch {
    return null
  }
}

function saveInterrupted(recording: InterruptedRecording | null) {
  try {
    if (recording) localStorage.setItem(INTERRUPTED_KEY, JSON.stringify(recording))
    else localStorage.removeItem(INTERRUPTED_KEY)
  } catch {
    // Storage blocked (private mode): the recording works the same, only without this reminder.
  }
}

const IDLE: RecordingState = {
  phase: 'idle',
  projectId: null,
  meetingId: null,
  title: '',
  elapsed: 0,
  levels: { mic: 0, sys: 0 },
  uploaded: 0,
  progress: 0,
  recordingSystem: false,
  notice: '',
  pausedNotice: '',
  recoveredNotice: '',
  micLost: false,
  sent: [],
  error: '',
  interrupted: null,
}

let state: RecordingState = { ...IDLE, interrupted: readInterrupted() }
const listeners = new Set<() => void>()
let finishedListener: ((projectId: string, meetingId: string) => void) | null = null

let recorder: MeetingRecorder | null = null
let session: { meetingId: string; identityId: string; uploads: Promise<unknown>[] } | null = null
// Blocks the recorder hands over before the meeting exists; uploaded as soon as it does.
let early: Chunk[] = []
let stopBackground: (() => void) | null = null
// Wall-clock start of the recording: timers are slowed down or paused while the page is hidden, the clock is not.
let startedAt = 0

function elapsedNow() {
  return Math.floor((Date.now() - startedAt) / 1000)
}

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

/** Forgets the reminder of a recording that never finished. */
export function dismissInterrupted() {
  saveInterrupted(null)
  if (state.interrupted) set({ interrupted: null })
}

/** Forgets the reminder only when it points at this meeting (for example, after deleting it). */
export function dismissInterruptedMeeting(meetingId: string) {
  if (state.interrupted?.meetingId === meetingId) dismissInterrupted()
}

/** The user asks for the microphone again after the system stopped it: their tap lets the browser reopen it. */
export function reactivateMicrophone() {
  void recorder?.reactivate()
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
    identityId,
  })
  if (!meeting) throw new Error(errors?.[0]?.message ?? 'No se pudo crear la reunión')
  session = { meetingId: meeting.id, identityId, uploads: [] }
  set({ meetingId: meeting.id, projectId, title })
  early.forEach(upload)
  early = []
}

// Relative dates in the minuta ("mañana") count from the user's day, not from UTC's.
function userTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

// Phones change networks mid-meeting (Wi-Fi to mobile data, a lift): a block that fails is tried again before giving up.
const UPLOAD_RETRY_MS = [1500, 4000, 10_000]

async function putChunk(path: string, wav: Blob) {
  for (let attempt = 0; ; attempt++) {
    try {
      await uploadData({ path, data: wav, options: { contentType: 'audio/wav' } }).result
      return
    } catch (error) {
      if (attempt >= UPLOAD_RETRY_MS.length) throw error
      await new Promise((resolve) => setTimeout(resolve, UPLOAD_RETRY_MS[attempt]))
    }
  }
}

function upload(chunk: Chunk) {
  const s = session
  if (!s) {
    early.push(chunk)
    return
  }
  const task = putChunk(chunkPath(s.identityId, s.meetingId, chunk), chunk.wav).then(() => {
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
  // An uploaded file's length is known only once the backend reads it, and it writes it then.
  if (durationSec) await client.models.Meeting.update({ id: s.meetingId, durationSec })
  const { data, errors } = await client.mutations.processMeeting({ meetingId: s.meetingId, identityId: s.identityId, timeZone: userTimeZone() })
  if (!data?.ok) throw new Error(data?.error ?? errors?.[0]?.message ?? 'No se pudo iniciar el procesamiento')
  saveInterrupted(null)
  reset()
  finishedListener?.(projectId, s.meetingId)
}

function reset(error = '') {
  stopBackground?.()
  stopBackground = null
  recorder = null
  session = null
  early = []
  state = { ...IDLE, error, interrupted: readInterrupted() }
  listeners.forEach((listener) => listener())
}

// Shorter rescues are not worth telling: they are hiccups, not time away from the page.
const MIN_RECOVERED_NOTICE_MS = 3000
// A gap reported this soon after the page was hidden is blamed on that.
const AWAY_WINDOW_MS = 60_000

/**
 * The back button or gesture must not take the user out of the app mid-recording (on a phone that closes the page).
 * The screen where the recording starts gets a twin entry in the history: going back past it lands on the first of
 * the two, and from there the user is sent forward again. Both show the same screen, so nothing seems to happen.
 */
function guardBackNavigation() {
  const FLOOR = 'recording-floor'
  history.replaceState(FLOOR, '')
  history.pushState(null, '')
  const onPopState = (event: PopStateEvent) => {
    if (event.state === FLOOR) history.forward()
  }
  window.addEventListener('popstate', onPopState)
  return () => window.removeEventListener('popstate', onPopState)
}

/** Timer, wake lock, resume after the page was hidden, and guards against leaving the page: only while recording. */
function startBackground() {
  let lock: WakeLockSentinel | null = null
  let active = true
  let lastAwayAt = 0
  let recoveredMs = 0
  let lostMs = 0
  let lostWhileAway = false

  startedAt = Date.now()
  const tick = () => {
    const elapsed = elapsedNow()
    if (elapsed !== state.elapsed) set({ elapsed })
    if (elapsed >= MAX_RECORDING_HOURS * 3600) void stopRecording()
  }
  const timer = setInterval(tick, 1000)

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
    lastAwayAt = Date.now()
    if (document.visibilityState !== 'visible') return
    tick()
    recorder?.resume()
    void acquireLock()
  }

  const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()

  void acquireLock()
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('beforeunload', onBeforeUnload)
  // Desktop browsers already ask before leaving the site; on phones the back gesture just closes the page.
  const releaseBack = isMobileRecorder() ? guardBackNavigation() : () => {}
  // Lets the styles switch off pull-to-refresh, which would reload the page and cut the recording.
  document.documentElement.toggleAttribute('data-recording', true)

  stopBackground = () => {
    active = false
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('beforeunload', onBeforeUnload)
    releaseBack()
    document.documentElement.removeAttribute('data-recording')
    void lock?.release().catch(() => {})
  }

  return (recovered: number, lost: number) => {
    recoveredMs += recovered
    lostMs += lost
    const away = document.visibilityState !== 'visible' || Date.now() - lastAwayAt < AWAY_WINDOW_MS
    if (lost > 0 && away) lostWhileAway = true
    const lostFor = formatDuration(Math.round(lostMs / 1000))
    set({
      recoveredNotice:
        recoveredMs >= MIN_RECOVERED_NOTICE_MS
          ? `Seguimos grabando mientras estuviste fuera: recuperamos ${formatDuration(Math.round(recoveredMs / 1000))} de audio y ya se está transcribiendo.`
          : '',
      pausedNotice: !lostMs
        ? ''
        : lostWhileAway
          ? `El micrófono se pausó mientras la app estuvo en segundo plano: no se grabaron unos ${lostFor}. Para no perder nada, deja esta pantalla abierta mientras grabas.`
          : `La grabación se interrumpió unos ${lostFor}. Lo que se dijo en ese momento no quedó grabado.`,
    })
  }
}

export async function startRecording(projectId: string, title: string, source: SystemSource) {
  if (state.phase !== 'idle') return
  set({ error: '' })
  let rec: MeetingRecorder | null = null
  try {
    await assertQuotaLeft()
    let onGap: (recoveredMs: number, lostMs: number) => void = () => {}
    rec = new MeetingRecorder({
      onChunk: upload,
      onLevel: (track, level) => set({ levels: { ...state.levels, [track]: level } }),
      onSystemAudioLost: () => set({ recordingSystem: false, notice: 'Se perdió el audio de los demás. Sigo grabando solo tu micrófono.' }),
      onGap: (recoveredMs, lostMs) => onGap(recoveredMs, lostMs),
      onMicLost: (micLost) => set({ micLost }),
    })
    // On phones the system may suspend audio processing or take the microphone away while the page is hidden.
    await rec.start(source, { resilient: isMobileRecorder() })
    await createMeeting(projectId, title)
    saveInterrupted({ projectId, meetingId: session!.meetingId, title })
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
    const durationSec = elapsedNow()
    set({ elapsed: durationSec, phase: 'uploading' })
    // Stopping also brings in whatever the backup recording still holds, as more blocks to upload.
    await recorder?.stop()
    await finish(durationSec)
  } catch (err) {
    // The audio already uploaded stays in the meeting: it can be processed later from the meeting page.
    reset(err instanceof Error ? err.message : String(err))
  }
}

/**
 * Sends a file as it is, whatever its format or length: the backend converts it with ffmpeg and cuts it into
 * blocks. Nothing is decoded here, so a two-hour recording does not fill the browser's memory.
 */
export async function uploadRecordingFile(projectId: string, title: string, file: File) {
  if (state.phase !== 'idle') return
  set({ error: '' })
  try {
    if (file.size > MAX_UPLOAD_BYTES) throw new Error('El archivo pesa más de 5 GB, el máximo que puedes subir.')
    if (file.size === 0) throw new Error('El archivo está vacío.')
    await assertQuotaLeft()
    set({ phase: 'uploading', projectId, progress: 0 })
    await createMeeting(projectId, title || file.name.replace(/\.[^.]+$/, ''))
    const s = session!
    await uploadData({
      path: sourcePath(s.identityId, s.meetingId, file.name),
      data: file,
      options: {
        contentType: file.type || 'application/octet-stream',
        // The backend starts processing on its own when the file lands (the page may be gone by then).
        metadata: { timezone: userTimeZone() },
        onProgress: ({ transferredBytes, totalBytes }) => set({ progress: totalBytes ? transferredBytes / totalBytes : 0 }),
      },
    }).result
    await finish(0)
  } catch (err) {
    reset(err instanceof Error ? err.message : String(err))
  }
}

/** A meeting left in RECORDING (the page was closed mid-recording): turns the audio already uploaded into its minuta. */
export async function processInterruptedMeeting(meetingId: string) {
  const { identityId } = await fetchAuthSession()
  if (!identityId) throw new Error('No se pudo obtener tu identidad. Vuelve a iniciar sesión.')
  const { data, errors } = await client.mutations.processMeeting({ meetingId, identityId, timeZone: userTimeZone() })
  if (!data?.ok) throw new Error(data?.error ?? errors?.[0]?.message ?? 'No se pudo iniciar el procesamiento')
  dismissInterruptedMeeting(meetingId)
}
