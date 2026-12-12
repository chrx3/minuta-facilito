import { useEffect, useState, type FormEvent } from 'react'
import { client, type Project } from '../lib/client'

export function ProjectsView({ onOpen }: { onOpen: (projectId: string) => void }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')

  useEffect(() => {
    const sub = client.models.Project.observeQuery().subscribe({
      next: ({ items }) => setProjects([...items].sort((a, b) => a.name.localeCompare(b.name))),
    })
    return () => sub.unsubscribe()
  }, [])

  async function createProject(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    await client.models.Project.create({ name: name.trim(), description: description.trim() || undefined })
    setName('')
    setDescription('')
  }

  return (
    <section>
      <h2>Proyectos</h2>
      <form className="inline-form" onSubmit={createProject}>
        <input placeholder="Nombre del proyecto" value={name} onChange={(e) => setName(e.target.value)} required />
        <input placeholder="Descripción (opcional)" value={description} onChange={(e) => setDescription(e.target.value)} />
        <button type="submit">Crear proyecto</button>
      </form>
      {projects.length === 0 ? (
        <p className="empty">Aún no tienes proyectos. Crea uno para asociarle reuniones y tareas.</p>
      ) : (
        <ul className="cards">
          {projects.map((p) => (
            <li key={p.id}>
              <button className="card card-button" onClick={() => onOpen(p.id)}>
                <strong>{p.name}</strong>
                {p.description && <p>{p.description}</p>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
