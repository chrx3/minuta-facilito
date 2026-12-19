import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronRight, Folder, FolderOpen, LoaderCircle, Plus, TextCursorInput } from 'lucide-react'
import { motion } from 'motion/react'
import { client, type Project } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import { projectHue } from '../lib/format'
import { itemVariants } from '../lib/motion'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'

export function ProjectsView({ onOpen }: { onOpen: (projectId: string) => void }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const sub = subscribeSafely(() => client.models.Project.observeQuery(), {
      next: ({ items }) => {
        setProjects([...items].sort((a, b) => a.name.localeCompare(b.name)))
        setLoaded(true)
      },
      error: () => setLoadError('Revisa tu conexión e inténtalo de nuevo.'),
    })
    return () => sub.unsubscribe()
  }, [attempt])

  async function createProject(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setSaving(true)
    setCreateError(null)
    try {
      const { errors } = await client.models.Project.create({ name: name.trim(), description: description.trim() || undefined })
      if (errors?.length) throw new Error(errors[0].message)
      setName('')
      setDescription('')
    } catch {
      setCreateError('No pudimos crear el proyecto. Inténtalo de nuevo.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h2>Proyectos</h2>
          <p className="page-sub">Cada proyecto reúne sus reuniones, minutas y tareas.</p>
        </div>
        {loaded && projects.length > 0 && (
          <p className="meta num project-count">{projects.length} {projects.length === 1 ? 'proyecto' : 'proyectos'}</p>
        )}
      </div>

      <form className="card create-card" onSubmit={createProject}>
        <div className="inline-form">
          <div className="field project-create-name">
            <Folder className="icon" size={18} aria-hidden="true" />
            <input ref={nameInput} placeholder="Nombre del proyecto" aria-label="Nombre del proyecto" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="field project-create-description">
            <TextCursorInput className="icon" size={18} aria-hidden="true" />
            <input placeholder="Descripción (opcional)" aria-label="Descripción del proyecto" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <button type="submit" disabled={saving}>
            {saving ? <LoaderCircle className="icon spin" size={17} aria-hidden="true" /> : <Plus className="icon" size={17} aria-hidden="true" />}
            {saving ? 'Creando…' : 'Crear proyecto'}
          </button>
        </div>
        {createError && <p className="error" role="alert">{createError}</p>}
      </form>

      {loadError ? (
        <ErrorState title="No pudimos cargar tus proyectos" message={loadError} onRetry={() => { setLoadError(null); setLoaded(false); setAttempt((n) => n + 1) }} />
      ) : !loaded ? (
        <SkeletonGroup label="Cargando proyectos…" className="cards">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card project-card is-skeleton">
              <Skeleton className="project-tile" />
              <span className="project-card-body">
                <Skeleton className="skeleton-title" />
                <Skeleton className="skeleton-line" style={{ width: '85%' }} />
              </span>
              <Skeleton className="project-skeleton-arrow" />
            </div>
          ))}
        </SkeletonGroup>
      ) : projects.length === 0 ? (
        <EmptyState
          icon={FolderOpen}
          title="Aún no tienes proyectos"
          action={<button onClick={() => nameInput.current?.focus()}><Plus className="icon" size={17} aria-hidden="true" />Crear el primero</button>}
        >
          Crea uno para asociarle reuniones y tareas. Después podrás grabar una reunión y ver sus tareas en tu tablero.
        </EmptyState>
      ) : (
        <ul className="cards">
          {projects.map((p, index) => (
            <motion.li key={p.id} custom={index} variants={itemVariants} initial="initial" animate="animate">
              <button className="card card-button project-card" onClick={() => onOpen(p.id)}>
                <span className="project-tile" style={{ '--chip-hue': projectHue(p.id) } as React.CSSProperties}>
                  <Folder className="icon" size={20} aria-hidden="true" />
                </span>
                <span className="project-card-body">
                  <strong>{p.name}</strong>
                  {p.description && <span className="project-card-desc">{p.description}</span>}
                </span>
                <ChevronRight className="icon project-card-arrow" size={18} aria-hidden="true" />
              </button>
            </motion.li>
          ))}
        </ul>
      )}
    </section>
  )
}
