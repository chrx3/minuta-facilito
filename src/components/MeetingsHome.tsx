import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { CalendarDays, ChevronRight, Clock, Folder, LoaderCircle, Mic, TriangleAlert, Upload } from 'lucide-react'
import { motion } from 'motion/react'
import { client, type Meeting, type Project } from '../lib/client'
import { UPLOAD_ACCEPT } from '../lib/audio'
import { formatDateTime, formatDuration } from '../lib/format'
import { getDefaultProjectId } from '../lib/projects'
import { uploadRecordingFile, useRecording } from '../lib/recording'
import { itemVariants } from '../lib/motion'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'
import { MeetingStatusBadge } from './ui/StatusBadges'

const ALL_PROJECTS = ''

export function MeetingsHome({ onOpenMeeting, onGoToRecord }: {
  onOpenMeeting: (projectId: string, meetingId: string) => void
  onGoToRecord: () => void
}) {
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [filterProjectId, setFilterProjectId] = useState(ALL_PROJECTS)
  const [dragOver, setDragOver] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const recording = useRecording()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const busy = recording.phase === 'uploading' || recording.phase === 'processing'
  const phase = recording.phase

  useEffect(() => {
    const onError = () => setLoadError('Revisa tu conexión e inténtalo de nuevo.')
    const meetingSub = client.models.Meeting.observeQuery().subscribe({
      next: ({ items }) => {
        setMeetings([...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
        setLoaded(true)
      },
      error: onError,
    })
    const projectSub = client.models.Project.observeQuery().subscribe({
      next: ({ items }) => setProjects([...items].sort((a, b) => a.name.localeCompare(b.name))),
      error: onError,
    })
    return () => {
      meetingSub.unsubscribe()
      projectSub.unsubscribe()
    }
  }, [attempt])

  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const visibleMeetings = filterProjectId ? meetings.filter((m) => m.projectId === filterProjectId) : meetings

  async function handleFile(file: File | undefined) {
    if (!file || phase !== 'idle') return
    setUploadError('')
    try {
      const projectId = await getDefaultProjectId()
      void uploadRecordingFile(projectId, '', file)
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'No pudimos subir el archivo. Inténtalo de nuevo.')
    }
  }

  function onDragOver(e: DragEvent) {
    e.preventDefault()
    if (phase === 'idle') setDragOver(true)
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragOver(false)
    void handleFile(e.dataTransfer.files?.[0])
  }

  const percent = Math.round(Math.min(1, Math.max(0, recording.progress)) * 100)
  const shownError = uploadError || recording.error

  const uploadAction = (labelledByMain = false) => (
    <label className="home-action file-button">
      <span className="home-action-icon"><Upload className="icon" size={22} aria-hidden="true" /></span>
      <span className="home-action-text">
        <strong>Subir audio o video</strong>
        <span>MP3, MP4, WAV… o arrastra el archivo aquí</span>
      </span>
      <input
        ref={labelledByMain ? fileInputRef : undefined}
        type="file"
        accept={UPLOAD_ACCEPT}
        hidden
        disabled={phase !== 'idle'}
        aria-label="Subir audio o video"
        onChange={(e) => {
          void handleFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
    </label>
  )

  return (
    <section
      className={`meetings-home${dragOver ? ' is-drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <div className="page-head">
        <div>
          <h2>Reuniones</h2>
          <p className="page-sub">Graba o sube una reunión y recibe su minuta y sus tareas.</p>
        </div>
      </div>

      <div className="home-actions">
        <button type="button" className="home-action btn-rec" onClick={onGoToRecord}>
          <span className="home-action-icon"><Mic className="icon" size={22} aria-hidden="true" /></span>
          <span className="home-action-text">
            <strong>Grabar reunión</strong>
            <span>Desde este dispositivo, en vivo</span>
          </span>
        </button>
        {uploadAction(true)}
      </div>

      {busy && (
        <div className="card home-progress" role="status">
          <LoaderCircle className="icon spin" size={22} aria-hidden="true" />
          <div className="home-progress-body">
            <strong>{phase === 'processing' ? 'Procesando tu reunión…' : 'Subiendo tu archivo…'}</strong>
            <p className="hint num">
              {phase === 'processing' ? 'Te llevamos a la reunión en cuanto empiece. ' : `${percent} % · `}
              No cierres esta página.
            </p>
            <span
              className="home-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={phase === 'processing' ? 100 : percent}
              aria-label={phase === 'processing' ? 'Procesando' : `Subiendo: ${percent} por ciento`}
            >
              <span className="home-progress-fill" style={{ width: `${phase === 'processing' ? 100 : percent}%` }} />
            </span>
          </div>
        </div>
      )}

      {shownError && (
        <p className="callout is-danger" role="alert">
          <TriangleAlert className="icon" size={16} aria-hidden="true" />
          <span>{shownError}</span>
        </p>
      )}

      <div className="section-head home-list-head">
        <h3 className="section-title">Todas las reuniones{loaded && visibleMeetings.length > 0 && <span className="count num">{visibleMeetings.length}</span>}</h3>
        {projects.length > 0 && (
          <label className="home-filter">
            <span><Folder className="icon" size={15} aria-hidden="true" /> Proyecto</span>
            <select
              id="meetings-project-filter"
              value={filterProjectId}
              onChange={(e) => setFilterProjectId(e.target.value)}
              aria-label="Filtrar reuniones por proyecto"
            >
              <option value={ALL_PROJECTS}>Todos</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
      </div>

      {loadError ? (
        <ErrorState
          title="No pudimos cargar tus reuniones"
          message={loadError}
          onRetry={() => { setLoadError(null); setLoaded(false); setAttempt((n) => n + 1) }}
        />
      ) : !loaded ? (
        <SkeletonGroup label="Cargando reuniones…" className="list">
          {[0, 1, 2].map((i) => (
            <div key={i} className="row-button is-skeleton" aria-hidden="true">
              <Skeleton className="row-tile" />
              <Skeleton className="skeleton-title" style={{ flex: 1 }} />
              <Skeleton className="skeleton-chip" />
            </div>
          ))}
        </SkeletonGroup>
      ) : visibleMeetings.length === 0 ? (
        <EmptyState
          icon={Mic}
          title={filterProjectId ? 'Sin reuniones en este proyecto' : 'Aún no tienes reuniones'}
          action={(
            <>
              <button type="button" onClick={onGoToRecord}><Mic className="icon" size={17} aria-hidden="true" />Grabar reunión</button>
              {filterProjectId ? (
                <button type="button" className="btn-secondary" onClick={() => setFilterProjectId(ALL_PROJECTS)}>Ver todas</button>
              ) : (
                uploadAction()
              )}
            </>
          )}
        >
          {filterProjectId
            ? 'Prueba con otro proyecto o graba una reunión nueva.'
            : 'Graba tu primera reunión o sube un audio o video: generamos la minuta y las tareas por ti.'}
        </EmptyState>
      ) : (
        <ul className="list">
          {visibleMeetings.map((m, index) => {
            const duration = m.durationSec ? formatDuration(Math.round(m.durationSec)) : null
            return (
              <motion.li key={m.id} custom={index} variants={itemVariants} initial="initial" animate="animate">
                <button type="button" className="row-button" onClick={() => onOpenMeeting(m.projectId, m.id)}>
                  <span className="row-tile"><Mic className="icon" size={18} aria-hidden="true" /></span>
                  <span className="row-main">
                    <strong>{m.title}</strong>
                    <span className="meta row-date">
                      <span>{projectName.get(m.projectId) ?? 'Sin proyecto'}</span>
                      <span aria-hidden="true">·</span>
                      <CalendarDays className="icon" size={13} aria-hidden="true" />
                      <span>{formatDateTime(m.createdAt)}</span>
                      {duration && (
                        <>
                          <span aria-hidden="true">·</span>
                          <Clock className="icon" size={13} aria-hidden="true" />
                          <span className="num">{duration}</span>
                        </>
                      )}
                    </span>
                  </span>
                  <MeetingStatusBadge status={m.status} />
                  <ChevronRight className="icon row-arrow" size={18} aria-hidden="true" />
                </button>
              </motion.li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
