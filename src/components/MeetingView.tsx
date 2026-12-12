import { useEffect, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, CircleCheck, FileQuestion, FileText, Gavel, ListChecks, LoaderCircle, MessageSquareText, Timer, TriangleAlert } from 'lucide-react'
import { motion } from 'motion/react'
import { client, type Meeting, type Task } from '../lib/client'
import { dueInfo, formatDateTime } from '../lib/format'
import { itemVariants } from '../lib/motion'
import { statusOf } from '../lib/tasks'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'
import { MeetingStatusBadge, TaskStatusBadge } from './ui/StatusBadges'

type Transcript = {
  speakers?: { label: string; probableName: string | null }[]
  turns?: { time: string; speaker: string; text: string }[]
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return (value as T) ?? fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function TranscriptPanel({ transcript, speakerName }: { transcript: Transcript; speakerName: Map<string, string> }) {
  const [open, setOpen] = useState(false)
  const turns = transcript.turns ?? []
  return (
    <div className="card transcript">
      <button className="accordion-trigger" aria-expanded={open} aria-controls="transcript-panel" onClick={() => setOpen((v) => !v)}>
        <h3><MessageSquareText className="icon" size={18} aria-hidden="true" />Transcripción <span className="count num">{turns.length}</span></h3>
        <ChevronDown className="icon accordion-chevron" size={18} aria-hidden="true" />
      </button>
      <div id="transcript-panel" className="accordion-panel" data-open={open} role="region" aria-label="Transcripción de la reunión">
        <div className="accordion-inner">
          {open && (
            <ol className="turns">
              {turns.map((turn, i) => (
                <li key={i} className="turn">
                  <span className="meta turn-time num">{turn.time}</span>
                  <span><strong className="turn-speaker">{speakerName.get(turn.speaker) ?? turn.speaker}:</strong> {turn.text}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  )
}

export function MeetingView({ meetingId, onBack }: { meetingId: string; onBack: () => void }) {
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [tasks, setTasks] = useState<Task[]>([])

  useEffect(() => {
    const onError = (error: unknown) => setLoadError(error instanceof Error ? error.message : 'No pudimos cargar la reunión.')
    const meetingSub = client.models.Meeting.observeQuery({ filter: { id: { eq: meetingId } } }).subscribe({
      next: ({ items }) => {
        setMeeting(items[0] ?? null)
        setLoaded(true)
      },
      error: onError,
    })
    const taskSub = client.models.Task.observeQuery({ filter: { meetingId: { eq: meetingId } } }).subscribe({
      next: ({ items }) => setTasks([...items]),
      error: onError,
    })
    return () => {
      meetingSub.unsubscribe()
      taskSub.unsubscribe()
    }
  }, [meetingId, attempt])

  const back = <button className="link back" onClick={onBack}><ChevronLeft className="icon" size={16} aria-hidden="true" />Volver al proyecto</button>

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

  const transcript = parseJson<Transcript>(meeting.transcript, {})
  const speakerName = new Map((transcript.speakers ?? []).map((s) => [s.label, s.probableName ?? s.label]))
  const decisions = (meeting.decisions ?? []).filter(Boolean)
  const hasContent = Boolean(meeting.summary) || decisions.length > 0 || tasks.length > 0

  return (
    <section className="meeting">
      {back}
      <div className="page-head">
        <div>
          <h2>{meeting.title}</h2>
          <p className="meta meeting-meta">
            <span><CalendarDays className="icon" size={14} aria-hidden="true" />{formatDateTime(meeting.startedAt ?? meeting.createdAt)}</span>
            {meeting.durationSec ? <span className="num"><Timer className="icon" size={14} aria-hidden="true" />{Math.max(1, Math.round(meeting.durationSec / 60))} min</span> : null}
            <MeetingStatusBadge status={meeting.status} />
          </p>
        </div>
      </div>

      {meeting.status === 'PROCESSING' && (
        <div className="card processing" role="status">
          <LoaderCircle className="icon spin" size={22} aria-hidden="true" />
          <div>
            <strong>Transcribiendo y redactando la minuta</strong>
            <p className="hint">Esta pantalla se actualiza sola. Puedes dejarla abierta.</p>
          </div>
          <span className="indeterminate" aria-hidden="true" />
        </div>
      )}
      {meeting.status === 'ERROR' && (
        <div className="card error meeting-error" role="alert">
          <TriangleAlert className="icon" size={20} aria-hidden="true" />
          <span>{meeting.errorMessage ?? 'Hubo un error al procesar la reunión.'}</span>
        </div>
      )}

      {meeting.status === 'DONE' && !hasContent && (
        <EmptyState icon={FileText} title="La minuta quedó vacía">No detectamos resumen, decisiones ni tareas en esta reunión.</EmptyState>
      )}

      <div className="meeting-grid">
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

        {tasks.length > 0 && (
          <motion.div className="card meeting-card" custom={2} variants={itemVariants} initial="initial" animate="animate">
            <h3><ListChecks className="icon" size={18} aria-hidden="true" />Tareas <span className="count num">{tasks.length}</span></h3>
            <ul className="task-list">
              {tasks.map((t) => {
                const due = t.dueDate ? dueInfo(t.dueDate, statusOf(t) === 'DONE') : null
                return (
                  <li key={t.id}>
                    <TaskStatusBadge status={statusOf(t)} />
                    <strong className="task-list-title">{t.title}</strong>
                    {t.assignee && <span className="meta">{t.assignee}</span>}
                    {due && <span className={`due due-${due.tone}`} title={due.full}><CalendarDays className="icon" size={13} aria-hidden="true" />{due.label}</span>}
                  </li>
                )
              })}
            </ul>
          </motion.div>
        )}

        {(transcript.turns?.length ?? 0) > 0 && <TranscriptPanel transcript={transcript} speakerName={speakerName} />}
      </div>
    </section>
  )
}
