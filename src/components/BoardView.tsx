import { useEffect, useMemo, useState } from 'react'
import { client, TASK_COLUMNS, type Project, type Task, type TaskStatus } from '../lib/client'

export function BoardView() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [projectFilter, setProjectFilter] = useState('')

  useEffect(() => {
    const taskSub = client.models.Task.observeQuery().subscribe({ next: ({ items }) => setTasks([...items]) })
    const projectSub = client.models.Project.observeQuery().subscribe({ next: ({ items }) => setProjects([...items]) })
    return () => {
      taskSub.unsubscribe()
      projectSub.unsubscribe()
    }
  }, [])

  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const visible = projectFilter ? tasks.filter((t) => t.projectId === projectFilter) : tasks

  async function moveTask(task: Task, status: TaskStatus) {
    await client.models.Task.update({ id: task.id, status })
    await client.models.Activity.create({
      taskId: task.id,
      actorType: 'USER',
      actorName: 'Tú',
      action: `Movió la tarea a ${TASK_COLUMNS.find((c) => c.status === status)?.label}`,
    })
  }

  return (
    <section>
      <div className="section-head">
        <h2>Mi tablero</h2>
        <select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
          <option value="">Todos los proyectos</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      {tasks.length === 0 && (
        <p className="empty">Todavía no hay tareas. Graba una reunión en un proyecto y aparecerán aquí.</p>
      )}
      <div className="board">
        {TASK_COLUMNS.map((col) => (
          <div key={col.status} className="column">
            <h3>{col.label} <span className="count">{visible.filter((t) => (t.status ?? 'TODO') === col.status).length}</span></h3>
            {visible
              .filter((t) => (t.status ?? 'TODO') === col.status)
              .map((t) => (
                <article key={t.id} className={t.lastNoteBy ? 'task agent-touched' : 'task'}>
                  <span className="tag">{projectName.get(t.projectId) ?? 'Proyecto'}</span>
                  <strong>{t.title}</strong>
                  {t.assignee && <span className="meta">👤 {t.assignee}</span>}
                  {t.dueDate && <span className="meta">📅 {t.dueDate}</span>}
                  {t.lastNote && (
                    <span className="note">{t.lastNoteBy ? <><strong>🤖 {t.lastNoteBy}:</strong> </> : ''}{t.lastNote}</span>
                  )}
                  <div className="actions">
                    {TASK_COLUMNS.filter((c) => c.status !== col.status).map((c) => (
                      <button key={c.status} className="small" onClick={() => moveTask(t, c.status)}>→ {c.label}</button>
                    ))}
                  </div>
                </article>
              ))}
          </div>
        ))}
      </div>
    </section>
  )
}
