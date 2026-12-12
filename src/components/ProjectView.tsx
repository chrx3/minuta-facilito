import { useEffect, useState } from 'react'
import { client, type Meeting, type Project } from '../lib/client'
import { RecorderPanel } from './RecorderPanel'

const STATUS_LABEL: Record<NonNullable<Meeting['status']>, string> = {
  RECORDING: 'Grabando',
  PROCESSING: 'Procesando…',
  DONE: 'Lista',
  ERROR: 'Error',
}

export function ProjectView({ projectId, onOpenMeeting, onBack }: {
  projectId: string
  onOpenMeeting: (id: string) => void
  onBack: () => void
}) {
  const [project, setProject] = useState<Project | null>(null)
  const [meetings, setMeetings] = useState<Meeting[]>([])

  useEffect(() => {
    void client.models.Project.get({ id: projectId }).then(({ data }) => setProject(data))
    const sub = client.models.Meeting.observeQuery({ filter: { projectId: { eq: projectId } } }).subscribe({
      next: ({ items }) => setMeetings([...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
    })
    return () => sub.unsubscribe()
  }, [projectId])

  return (
    <section>
      <button className="link back" onClick={onBack}>← Proyectos</button>
      <h2>{project?.name ?? 'Proyecto'}</h2>
      {project?.description && <p className="empty">{project.description}</p>}
      <RecorderPanel projectId={projectId} onCreated={onOpenMeeting} />
      <h3>Reuniones</h3>
      {meetings.length === 0 ? (
        <p className="empty">Aún no hay reuniones en este proyecto.</p>
      ) : (
        <ul className="list">
          {meetings.map((m) => (
            <li key={m.id}>
              <button className="row-button" onClick={() => onOpenMeeting(m.id)}>
                <strong>{m.title}</strong>
                <span className={`status status-${m.status?.toLowerCase()}`}>{m.status ? STATUS_LABEL[m.status] : ''}</span>
                <span className="meta">{new Date(m.createdAt).toLocaleString('es')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
