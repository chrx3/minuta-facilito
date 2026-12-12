import { useEffect, useState } from 'react'
import { Bot, CalendarDays, ChevronLeft, CircleCheck, FileQuestion, FileText, FolderKanban, Gavel, LoaderCircle, Timer, TriangleAlert } from 'lucide-react'
import { motion } from 'motion/react'
import { client, type Meeting, type Task } from '../lib/client'
import { formatDateTime } from '../lib/format'
import { itemVariants } from '../lib/motion'
import { ChatPanel } from './ChatPanel'
import { MeetingPlayer, type Transcript } from './MeetingPlayer'
import { ProposedTasks } from './ProposedTasks'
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

export function MeetingView({ meetingId, onBack, onOpenBoard }: { meetingId: string; onBack: () => void; onOpenBoard: () => void }) {
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [projectName, setProjectName] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [tasks, setTasks] = useState<Task[]>([])

  useEffect(() => {
    const onError = () => setLoadError('Revisa tu conexión e inténtalo de nuevo.')
    const meetingSub = client.models.Meeting.observeQuery({ filter: { id: { eq: meetingId } } }).subscribe({
      next: ({ items }) => {
        setMeeting(items[0] ?? null)
        setLoaded(true)
      },
      error: onError,
    })
    // Live: proposals edited by the agent or approved here update at once.
    const taskSub = client.models.Task.observeQuery({ filter: { meetingId: { eq: meetingId } } }).subscribe({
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
  const decisions = (meeting.decisions ?? []).filter(Boolean)
  const done = meeting.status === 'DONE'
  const meetingDate = meeting.startedAt ?? meeting.createdAt

  return (
    <section className="meeting">
      {back}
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

      <div className={done ? 'meeting-layout' : undefined}>
        <div className="meeting-grid">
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

          {meeting.status !== 'RECORDING' && (
            <motion.div custom={3} variants={itemVariants} initial="initial" animate="animate">
              <MeetingPlayer meetingId={meeting.id} meetingDate={meetingDate} transcript={transcript} />
            </motion.div>
          )}
        </div>

        {done && (
          <aside className="card meeting-agent" aria-label="Agente de la reunión">
            <div className="meeting-agent-head">
              <span className="row-tile" aria-hidden="true"><Bot className="icon" size={18} /></span>
              <div>
                <h3>Agente de la reunión</h3>
                <p className="meta">Pregúntale por lo que se habló o pídele que ajuste las propuestas.</p>
              </div>
            </div>
            <div className="chat meeting-chat">
              <ChatPanel
                conversationId={`meeting-${meeting.id}`}
                meetingId={meeting.id}
                suggestions={MEETING_SUGGESTIONS}
                placeholder="Escribe o dicta… (Enter envía)"
                contained
              />
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
