import { useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Bot, CalendarDays, ChevronLeft, CircleCheck, FileQuestion, FileText, FolderKanban, Gavel, LoaderCircle, Mic, Square, Timer, X } from 'lucide-react'
import { motion } from 'motion/react'
import { client, type Meeting, type Task } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import { formatDateTime } from '../lib/format'
import { itemVariants } from '../lib/motion'
import { ChatPanel } from './ChatPanel'
import { LiveTranscript } from './LiveTranscript'
import { MeetingRetry } from './MeetingRetry'
import { liveTurns, useLiveSegments } from './useLiveSegments'
import { MeetingPlayerBar, MeetingTranscript } from './MeetingPlayer'
import { segmentTurns, useMeetingPlayer, type Transcript } from './useMeetingPlayer'
import { ProposedTasks } from './ProposedTasks'
import { MeetingActions } from './MeetingActions'
import { RecordingNotices } from './RecordingNotices'
import { processInterruptedMeeting, stopRecording, useRecording } from '../lib/recording'
import { formatClock } from '../lib/format'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'
import { MeetingStatusBadge } from './ui/StatusBadges'

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return (value as T) ?? fallback
  try {
    const parsed = JSON.parse(value)
    // a.json() fields may come back JSON-encoded twice.
    return (typeof parsed === 'string' ? JSON.parse(parsed) : parsed) as T
  } catch {
    return fallback
  }
}

const MEETING_SUGGESTIONS = [
  '¿Qué me comprometí a hacer yo?',
  'Resume las decisiones en tres puntos',
  'Asigna las propuestas sin responsable a mí',
]

// The pipeline gives up after 3 hours: a meeting still processing well past that was left behind.
const STUCK_AFTER_MS = 201 * 60_000

const FOCUSABLE = 'button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'

export function MeetingView({ meetingId, onBack, onOpenBoard }: { meetingId: string; onBack: () => void; onOpenBoard: () => void }) {
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [projectName, setProjectName] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [tasks, setTasks] = useState<Task[]>([])

  useEffect(() => {
    const onError = () => setLoadError('Revisa tu conexión e inténtalo de nuevo.')
    const meetingSub = subscribeSafely(() => client.models.Meeting.observeQuery({ filter: { id: { eq: meetingId } } }), {
      next: ({ items }) => {
        setMeeting(items[0] ?? null)
        setLoaded(true)
      },
      error: onError,
    })
    // Live: proposals edited by the agent or approved here update at once.
    const taskSub = subscribeSafely(() => client.models.Task.observeQuery({ filter: { meetingId: { eq: meetingId } } }), {
      next: ({ items }) => setTasks([...items]),
      error: onError,
    })
    return () => {
      meetingSub.unsubscribe()
      taskSub.unsubscribe()
    }
  }, [meetingId, attempt])

  const projectId = meeting?.projectId
  useEffect(() => {
    if (!projectId) return
    client.models.Project.get({ id: projectId }).then(({ data }) => setProjectName(data?.name ?? null), () => setProjectName(null))
  }, [projectId])

  const back = <button className="link back" onClick={onBack}><ChevronLeft className="icon" size={16} aria-hidden="true" />Volver a reuniones</button>

  if (loadError) {
    return (
      <section className="meeting">
        {back}
        <ErrorState title="No pudimos cargar la reunión" message={loadError} onRetry={() => { setLoadError(null); setLoaded(false); setAttempt((n) => n + 1) }} />
      </section>
    )
  }

  if (!loaded) {
    return (
      <section className="meeting">
        {back}
        <SkeletonGroup label="Cargando la reunión…">
          <Skeleton className="skeleton-heading" />
          <Skeleton className="skeleton-line" style={{ width: 220, margin: '12px 0 24px' }} />
          {[0, 1].map((i) => (
            <div key={i} className="card meeting-card">
              <Skeleton className="skeleton-title" style={{ width: 120, marginBottom: 14 }} />
              <Skeleton className="skeleton-line" style={{ marginBottom: 8 }} />
              <Skeleton className="skeleton-line" style={{ width: '92%', marginBottom: 8 }} />
              <Skeleton className="skeleton-line" style={{ width: '70%' }} />
            </div>
          ))}
        </SkeletonGroup>
      </section>
    )
  }

  if (!meeting) {
    return (
      <section className="meeting">
        {back}
        <EmptyState icon={FileQuestion} title="No encontramos esta reunión">Puede que se haya eliminado. Vuelve al proyecto para ver las demás.</EmptyState>
      </section>
    )
  }

  return (
    <MeetingDetail meeting={meeting} projectName={projectName} tasks={tasks} onBack={onBack} onOpenBoard={onOpenBoard} />
  )
}

function MeetingDetail({ meeting, projectName, tasks, onBack, onOpenBoard }: {
  meeting: Meeting
  projectName: string | null
  tasks: Task[]
  onBack: () => void
  onOpenBoard: () => void
}) {
  const [agentOpen, setAgentOpen] = useState(false)
  const agentTriggerRef = useRef<HTMLButtonElement>(null)
  const agentDrawerRef = useRef<HTMLElement>(null)

  const stored = useMemo(() => parseJson<Transcript>(meeting.transcript, {}), [meeting.transcript])
  const decisions = (meeting.decisions ?? []).filter((d): d is string => Boolean(d))
  const done = meeting.status === 'DONE'
  const meetingDate = meeting.startedAt ?? meeting.createdAt
  const showRecording = meeting.status !== 'RECORDING'
  const failed = meeting.status === 'ERROR'
  const processing = meeting.status === 'PROCESSING'
  // Until the minuta is ready, the transcript column follows the segments transcribed live
  // (also when the meeting is being recorded on another device, such as the desktop app).
  // A meeting whose minuta failed keeps that draft: it is all the transcript there is.
  const live = meeting.status === 'RECORDING' || processing || failed
  // A transcript too long to keep in the meeting is rebuilt from its segments (see summarize-meeting).
  const segments = useLiveSegments(live || stored.fromSegments ? meeting.id : null)
  const transcript = useMemo(
    () => (stored.fromSegments ? { ...stored, turns: segmentTurns(segments) } : stored),
    [stored, segments],
  )
  const player = useMeetingPlayer({ meetingId: meeting.id, meetingDate, transcript, status: meeting.status })

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!processing) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [processing])
  const stuck = processing && now - Date.parse(meeting.updatedAt) > STUCK_AFTER_MS
  const audioGone = player.audioState === 'missing' || player.audioState === 'expired'

  function closeAgent() {
    agentTriggerRef.current?.focus({ preventScroll: true })
    setAgentOpen(false)
  }

  // While the drawer is open: Escape closes it, Tab stays inside it, and on mobile (full-screen sheet) the page behind does not scroll.
  useEffect(() => {
    if (!agentOpen) return
    const drawer = agentDrawerRef.current
    if (!drawer) return

    const focusFrame = requestAnimationFrame(() => {
      const field = drawer.querySelector<HTMLTextAreaElement>('textarea')
      ;(field ?? drawer.querySelector<HTMLElement>(FOCUSABLE))?.focus()
    })
    const lockScroll = window.matchMedia('(max-width: 720px)').matches
    const previousOverflow = document.body.style.overflow
    if (lockScroll) document.body.style.overflow = 'hidden'

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeAgent()
        return
      }
      if (event.key !== 'Tab' || !drawer) return
      const focusable = Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      cancelAnimationFrame(focusFrame)
      document.removeEventListener('keydown', onKeyDown, true)
      if (lockScroll) document.body.style.overflow = previousOverflow
    }
    // closeAgent only reads refs and calls setState, so agentOpen is the only real dependency.
  }, [agentOpen])

  return (
    <section className="meeting">
      <button className="link back" onClick={onBack}><ChevronLeft className="icon" size={16} aria-hidden="true" />Volver a reuniones</button>
      <div className="page-head">
        <div>
          <h2>{meeting.title}</h2>
          <p className="meta meeting-meta">
            {projectName && <span><FolderKanban className="icon" size={14} aria-hidden="true" />{projectName}</span>}
            <span><CalendarDays className="icon" size={14} aria-hidden="true" />{formatDateTime(meetingDate)}</span>
            {meeting.durationSec ? <span className="num"><Timer className="icon" size={14} aria-hidden="true" />{Math.max(1, Math.round(meeting.durationSec / 60))} min</span> : null}
            <MeetingStatusBadge status={meeting.status} />
          </p>
        </div>
        {done && (
          <div className="meeting-head-actions">
            <MeetingActions meeting={meeting} projectName={projectName} decisions={decisions} tasks={tasks} transcript={transcript} />
            <button
              ref={agentTriggerRef}
              type="button"
              className="meeting-agent-open"
              aria-expanded={agentOpen}
              aria-controls="meeting-agent-drawer"
              onClick={() => (agentOpen ? closeAgent() : setAgentOpen(true))}
            >
              <Bot className="icon" size={17} aria-hidden="true" />
              Preguntar a la reunión
            </button>
          </div>
        )}
      </div>

      {processing && !stuck && (
        <div className="card processing" role="status">
          <LoaderCircle className="icon spin" size={22} aria-hidden="true" />
          <div>
            <strong>Transcribiendo y redactando la minuta</strong>
            <p className="hint">Esta pantalla se actualiza sola. Puedes dejarla abierta.</p>
          </div>
          <span className="indeterminate" aria-hidden="true" />
        </div>
      )}
      {meeting.status === 'RECORDING' && <RecordingStatus meetingId={meeting.id} />}
      {stuck && <MeetingRetry meetingId={meeting.id} message="La minuta está tardando más de lo normal." audioGone={audioGone} />}
      {failed && (
        <MeetingRetry meetingId={meeting.id} message={meeting.errorMessage ?? 'Hubo un error al procesar la reunión.'} audioGone={audioGone} />
      )}

      {showRecording && <MeetingPlayerBar player={player} />}

      {live ? (
        <div className="meeting-layout is-single">
          <section className="card meeting-transcript meeting-live" aria-labelledby="meeting-live-title">
            <div className="player-head">
              <h3 id="meeting-live-title"><AudioLines className="icon" size={18} aria-hidden="true" />{failed ? 'Transcripción' : 'Transcripción en vivo'}</h3>
              <p className="meta">{failed ? 'Borrador transcrito durante la grabación.' : 'Borrador: la versión final llega con la minuta.'}</p>
            </div>
            <LiveTranscript
              turns={liveTurns(segments)}
              empty={failed ? 'No hay transcripción de esta reunión.' : 'Los turnos aparecen aquí a medida que se transcriben.'}
            />
          </section>
        </div>
      ) : (
        <div className={`meeting-layout${showRecording ? '' : ' is-single'}`}>
          <div className="meeting-grid meeting-main">
            {done && !meeting.summary && decisions.length === 0 && tasks.length === 0 && (
              <EmptyState icon={FileText} title="La minuta quedó vacía">No detectamos resumen, decisiones ni tareas en esta reunión.</EmptyState>
            )}

            {meeting.summary && (
              <motion.div className="card meeting-card" custom={0} variants={itemVariants} initial="initial" animate="animate">
                <h3><FileText className="icon" size={18} aria-hidden="true" />Resumen</h3>
                <p className="prose">{meeting.summary}</p>
              </motion.div>
            )}

            {decisions.length > 0 && (
              <motion.div className="card meeting-card" custom={1} variants={itemVariants} initial="initial" animate="animate">
                <h3><Gavel className="icon" size={18} aria-hidden="true" />Decisiones</h3>
                <ul className="decisions">
                  {decisions.map((d, i) => (
                    <li key={i}><CircleCheck className="icon" size={17} aria-hidden="true" /><span>{d}</span></li>
                  ))}
                </ul>
              </motion.div>
            )}

            {done && (
              <motion.div custom={2} variants={itemVariants} initial="initial" animate="animate">
                <ProposedTasks meetingTitle={meeting.title} tasks={tasks} onOpenBoard={onOpenBoard} />
              </motion.div>
            )}
          </div>

          {showRecording && <MeetingTranscript player={player} raw={transcript.raw} />}
        </div>
      )}

      {done && (
        <aside
          ref={agentDrawerRef}
          id="meeting-agent-drawer"
          className={`card meeting-agent meeting-drawer${agentOpen ? ' is-open' : ''}`}
          role="dialog"
          aria-modal="false"
          aria-label="Agente de la reunión"
          aria-hidden={!agentOpen}
        >
          <div className="meeting-agent-head">
            <span className="row-tile" aria-hidden="true"><Bot className="icon" size={18} /></span>
            <div>
              <h3>Agente de la reunión</h3>
              <p className="meta">Pregúntale por lo que se habló o pídele que ajuste las propuestas.</p>
            </div>
            <button
              className="icon-btn meeting-agent-close"
              onClick={closeAgent}
              aria-label="Cerrar el agente de la reunión"
              tabIndex={agentOpen ? undefined : -1}
            >
              <X className="icon" size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="chat meeting-chat">
            <ChatPanel
              conversationId={`meeting-${meeting.id}`}
              meetingId={meeting.id}
              suggestions={MEETING_SUGGESTIONS}
              placeholder="Escribe o dicta…"
              contained
            />
          </div>
        </aside>
      )}
    </section>
  )
}

/** A meeting still marked as recording: live on this device, on another one, or cut off when its page was closed. */
function RecordingStatus({ meetingId }: { meetingId: string }) {
  const recording = useRecording()
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle')
  const [error, setError] = useState('')

  if (recording.meetingId === meetingId) {
    return (
      <>
        <div className="card processing" role="status">
          <span className="rec-dot" aria-hidden="true" />
          <div>
            <strong>Grabando en este dispositivo · <span className="num">{formatClock(recording.elapsed)}</span></strong>
            <p className="hint">La conversación aparece abajo a medida que se transcribe.</p>
          </div>
          {recording.phase === 'recording' && (
            <button type="button" className="btn-stop" onClick={() => void stopRecording()}>
              <Square className="icon" size={13} fill="currentColor" aria-hidden="true" />
              Terminar y generar minuta
            </button>
          )}
        </div>
        <RecordingNotices />
      </>
    )
  }

  async function processNow() {
    setState('working')
    setError('')
    try {
      await processInterruptedMeeting(meetingId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setState('error')
    }
  }

  // Recorded on this device, but the recorder is gone: the system closed the page mid-recording.
  const cutOff = recording.interrupted?.meetingId === meetingId

  return (
    <div className="card processing" role="status">
      <Mic className="icon" size={22} aria-hidden="true" />
      <div>
        <strong>{cutOff ? 'La grabación se cortó antes de terminar' : 'Grabando en otro dispositivo'}</strong>
        <p className="hint">
          {cutOff
            ? 'La página se cerró mientras grababas. Genera la minuta con lo que alcanzó a subirse.'
            : 'La conversación aparece abajo a medida que se transcribe. Si la grabación se cortó (por ejemplo, se cerró la página), genera la minuta con lo que alcanzó a subirse.'}
        </p>
        {error && <p className="callout is-danger" role="alert">{error}</p>}
      </div>
      <button type="button" className="btn-secondary" disabled={state === 'working'} onClick={() => void processNow()}>
        {state === 'working' && <LoaderCircle className="icon spin" size={15} aria-hidden="true" />}
        Generar la minuta con lo grabado
      </button>
    </div>
  )
}
