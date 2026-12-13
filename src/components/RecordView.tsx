import { useEffect, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { client, type Project } from '../lib/client'
import { RecorderPanel } from './RecorderPanel'
import { ErrorState } from './ui/ErrorState'

const NEW_PROJECT = '__new__'

/** Shortcut to record a meeting from anywhere: pick (or create) the project, then record. */
export function RecordView() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  useEffect(() => {
    const sub = client.models.Project.observeQuery().subscribe({
      next: ({ items, isSynced }) => {
        // The first emission can be an empty local snapshot; wait for the synced list before picking a default.
        if (!isSynced && items.length === 0) return
        const sorted = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        setProjects(sorted)
        setProjectId((current) => current || sorted[0]?.id || NEW_PROJECT)
      },
      error: () => setLoadError(true),
    })
    return () => sub.unsubscribe()
  }, [])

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
    } catch {
      setCreateError('No pudimos crear el proyecto. Inténtalo de nuevo.')
    } finally {
      setCreating(false)
    }
  }

  if (loadError) return <ErrorState onRetry={() => window.location.reload()} />

  return (
    <section className="record-view">
      <div className="page-head">
        <div>
          <h2>Grabar reunión</h2>
          <p className="page-sub">Elige el proyecto y graba: la minuta y las tareas aparecen solas al terminar.</p>
        </div>
      </div>

      <div className="card record-project">
        <label htmlFor="record-project">Proyecto</label>
        <select
          id="record-project"
          value={projectId}
          disabled={!projects}
          onChange={(e) => setProjectId(e.target.value)}
        >
          {(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value={NEW_PROJECT}>+ Nuevo proyecto…</option>
        </select>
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

      {projectId && projectId !== NEW_PROJECT && (
        <RecorderPanel key={projectId} projectId={projectId} />
      )}
    </section>
  )
}
