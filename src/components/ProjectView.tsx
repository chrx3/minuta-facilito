import { useEffect, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Mic } from 'lucide-react'
import { motion } from 'motion/react'
import { client, type Meeting, type Project } from '../lib/client'
import { formatDateTime } from '../lib/format'
import { itemVariants } from '../lib/motion'
import { RecorderPanel } from './RecorderPanel'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'
import { MeetingStatusBadge } from './ui/StatusBadges'

export function ProjectView({ projectId, onOpenMeeting, onBack }: {
  projectId: string
  onOpenMeeting: (id: string) => void
  onBack: () => void
}) {
  const [project, setProject] = useState<Project | null>(null)
  const [projectLoaded, setProjectLoaded] = useState(false)
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [meetingsLoaded, setMeetingsLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const onError = () => setLoadError('Revisa tu conexión e inténtalo de nuevo.')
    client.models.Project.get({ id: projectId })
      .then(({ data }) => {
        setProject(data)
        setProjectLoaded(true)
      })
      .catch(onError)
    const sub = client.models.Meeting.observeQuery({ filter: { projectId: { eq: projectId } } }).subscribe({
      next: ({ items }) => {
        setMeetings([...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
        setMeetingsLoaded(true)
      },
      error: onError,
    })
    return () => sub.unsubscribe()
  }, [projectId, attempt])

  return (
    <section className="project-view">
      <button className="link back" onClick={onBack}><ChevronLeft className="icon" size={16} aria-hidden="true" />Proyectos</button>
      <div className="page-head">
        <div>
          {projectLoaded ? <h2>{project?.name ?? 'Proyecto'}</h2> : <Skeleton className="skeleton-heading" />}
          {project?.description && <p className="page-sub">{project.description}</p>}
        </div>
      </div>

      <div className="project-layout">
        <div className="project-recorder">
          <RecorderPanel projectId={projectId} onCreated={onOpenMeeting} />
        </div>

        <div className="project-meetings">
          <div className="section-head">
            <h3 className="section-title">Reuniones{meetingsLoaded && meetings.length > 0 && <span className="count num">{meetings.length}</span>}</h3>
          </div>
          {loadError ? (
            <ErrorState title="No pudimos cargar las reuniones" message={loadError} onRetry={() => { setLoadError(null); setMeetingsLoaded(false); setProjectLoaded(false); setAttempt((n) => n + 1) }} />
          ) : !meetingsLoaded ? (
            <SkeletonGroup label="Cargando reuniones…" className="list">
              {[0, 1, 2].map((i) => (
                <div key={i} className="row-button is-skeleton">
                  <Skeleton className="row-tile" />
                  <Skeleton className="skeleton-title" style={{ flex: 1 }} />
                  <Skeleton className="skeleton-chip" />
                </div>
              ))}
            </SkeletonGroup>
          ) : meetings.length === 0 ? (
          <EmptyState icon={Mic} title="Aún no hay reuniones en este proyecto">
            Graba tu primera reunión con el panel de grabación, o sube un audio o video. Generamos la minuta y las tareas por ti.
          </EmptyState>
        ) : (
          <ul className="list">
            {meetings.map((m, index) => (
              <motion.li key={m.id} custom={index} variants={itemVariants} initial="initial" animate="animate">
                <button className="row-button" onClick={() => onOpenMeeting(m.id)}>
                  <span className="row-tile"><Mic className="icon" size={18} aria-hidden="true" /></span>
                  <span className="row-main">
                    <strong>{m.title}</strong>
                    <span className="meta row-date"><CalendarDays className="icon" size={13} aria-hidden="true" />{formatDateTime(m.createdAt)}</span>
                  </span>
                  <MeetingStatusBadge status={m.status} />
                  <ChevronRight className="icon row-arrow" size={18} aria-hidden="true" />
                </button>
              </motion.li>
            ))}
          </ul>
        )}
        </div>
      </div>
    </section>
  )
}
