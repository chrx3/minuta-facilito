import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { client, type Project } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import { mostRecentProjectId, getDefaultProjectId } from '../lib/projects'
import { RecorderPanel } from './RecorderPanel'
import { ErrorState } from './ui/ErrorState'

const NEW_PROJECT = '__new__'

/** Shortcut to record a meeting from anywhere: the project defaults to the last one used, or "General". */
export function RecordView() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [editingProject, setEditingProject] = useState(false)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const defaultRequested = useRef(false)

  useEffect(() => {
    const sub = subscribeSafely(() => client.models.Project.observeQuery(), {
      next: ({ items, isSynced }) => {
        // The first emission can be an empty local snapshot; wait for the synced list before picking a default.
        if (!isSynced && items.length === 0) return
        const sorted = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        setProjects(sorted)
        setProjectId((current) => {
          if (current) return current
          return mostRecentProjectId(sorted) ?? ''
        })
      },
      error: () => setLoadError(true),
    })
    return () => sub.unsubscribe()
  }, [])

  // No projects yet: create the default ("General") and use it.
  useEffect(() => {
    if (projects === null || projects.length > 0 || projectId || defaultRequested.current) return
    defaultRequested.current = true
    void getDefaultProjectId()
      .then((id) => setProjectId((current) => current || id))
      .catch(() => setLoadError(true))
  }, [projects, projectId])

  async function createProject(e: FormEvent) {
    e.preventDefault()
    if (!newName.trim()) return
    setCreating(true)
    setCreateError(null)
    try {
      const { data } = await client.models.Project.create({ name: newName.trim() })
      if (!data) throw new Error('Project not created')
      setProjectId(data.id)
      setNewName('')
      setEditingProject(false)
    } catch {
      setCreateError('No pudimos crear el proyecto. Inténtalo de nuevo.')
    } finally {
      setCreating(false)
    }
  }

  if (loadError) return <ErrorState onRetry={() => window.location.reload()} />

  const selected = projects?.find((p) => p.id === projectId)
  const selectedLabel = projectId === NEW_PROJECT ? 'Nuevo proyecto' : selected?.name ?? 'General'

  return (
    <section className="record-view">
      <div className="page-head">
        <div>
          <h2>Grabar reunión</h2>
          <p className="page-sub">Graba tu reunión: la minuta y las tareas aparecen solas al terminar.</p>
        </div>
      </div>

      <div className="card record-project">
        {!editingProject ? (
          <div className="record-project-row">
            <span className="record-project-name">
              <span className="meta">Proyecto:</span> <strong>{projects === null ? 'Cargando…' : selectedLabel}</strong>
            </span>
            <button
              type="button"
              className="link record-project-toggle"
              aria-expanded={editingProject}
              aria-controls="record-project-picker"
              disabled={!projects}
              onClick={() => setEditingProject(true)}
            >
              Cambiar <ChevronDown className="icon" size={14} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div id="record-project-picker" className="record-project-picker">
            <label htmlFor="record-project">Proyecto</label>
            <div className="record-project-controls">
              <select
                id="record-project"
                value={projectId}
                disabled={!projects}
                onChange={(e) => {
                  setProjectId(e.target.value)
                  if (e.target.value !== NEW_PROJECT) setEditingProject(false)
                }}
              >
                {(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value={NEW_PROJECT}>+ Nuevo proyecto…</option>
              </select>
              <button type="button" className="btn-secondary" onClick={() => setEditingProject(false)}>Listo</button>
            </div>
            {projectId === NEW_PROJECT && (
              <form className="inline-form" onSubmit={createProject}>
                <input placeholder="Nombre del proyecto" aria-label="Nombre del proyecto" value={newName} onChange={(e) => setNewName(e.target.value)} required />
                <button type="submit" disabled={creating}>
                  <Plus className="icon" size={16} aria-hidden="true" />
                  Crear
                </button>
              </form>
            )}
            {createError && <p className="error" role="alert">{createError}</p>}
          </div>
        )}
      </div>

      {projectId && projectId !== NEW_PROJECT && (
        <RecorderPanel key={projectId} projectId={projectId} />
      )}
    </section>
  )
}
