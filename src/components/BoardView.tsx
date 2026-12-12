import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type ScreenReaderInstructions,
} from '@dnd-kit/core'
import { Bot, Inbox, ListChecks, Sparkles, X } from 'lucide-react'
import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { client, TASK_COLUMNS, type Project, type Task, type TaskStatus } from '../lib/client'
import { EASE_OUT } from '../lib/motion'
import { AnimatedCount } from './ui/AnimatedCount'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'
import { columnLabel, statusOf, type Arrival } from '../lib/tasks'
import { TaskCard, TaskCardOverlay } from './TaskCard'

const FRESH_MS = 7000
const TOAST_MS = 6000
const DROP_MS = 220

type Toast = { id: string; by: string | null; text: string }

function without<T>(record: Record<string, T>, key: string) {
  const next = { ...record }
  delete next[key]
  return next
}

// Sentence for the toast: "<agent> movió «x» a En progreso" when we know who, a neutral one when we do not.
function describeArrival(task: Task, arrival: Arrival) {
  const name = `«${task.title}»`
  if (arrival.kind === 'new') return `Nueva tarea: ${name}`
  if (arrival.kind === 'moved') return arrival.by ? `movió ${name} a ${columnLabel(statusOf(task))}` : `${name} pasó a ${columnLabel(statusOf(task))}`
  return arrival.by ? `comentó en ${name}` : `Nueva nota en ${name}`
}

// Pointer first (the column under the cursor); keyboard has no pointer, so fall back to rect distance.
const collisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args)
  return hits.length > 0 ? hits : closestCorners(args)
}

// Arrow left/right jump to the neighbouring column; up/down nudge the card.
const coordinateGetter: KeyboardCoordinateGetter = (event, { currentCoordinates, context: { over, droppableRects } }) => {
  const step = event.code === 'ArrowRight' ? 1 : event.code === 'ArrowLeft' ? -1 : 0
  if (step === 0) {
    if (event.code === 'ArrowDown') return { x: currentCoordinates.x, y: currentCoordinates.y + 40 }
    if (event.code === 'ArrowUp') return { x: currentCoordinates.x, y: currentCoordinates.y - 40 }
    return undefined
  }
  const index = TASK_COLUMNS.findIndex((c) => c.status === over?.id)
  const target = TASK_COLUMNS[Math.max(0, Math.min(TASK_COLUMNS.length - 1, (index === -1 ? 0 : index) + step))]
  const rect = droppableRects.get(target.status)
  return rect ? { x: rect.left + 16, y: rect.top + 64 } : undefined
}

const screenReaderInstructions: ScreenReaderInstructions = {
  draggable:
    'Para mover la tarea, presiona espacio. Con las flechas izquierda y derecha cambias de columna. Presiona espacio otra vez para soltar o Escape para cancelar.',
}

function BoardSkeleton() {
  return (
    <SkeletonGroup label="Cargando tus tareas…" className="board">
      {TASK_COLUMNS.map((col, i) => (
        <div key={col.status} className="column">
          <div className="column-head"><Skeleton className="skeleton-line" style={{ width: 96 }} /></div>
          <div className="column-body">
            {Array.from({ length: 3 - i }, (_, n) => (
              <div key={n} className="task-card is-skeleton">
                <Skeleton className="skeleton-chip" />
                <Skeleton className="skeleton-title" style={{ width: `${82 - n * 14}%` }} />
                <Skeleton className="skeleton-line" style={{ width: '46%' }} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </SkeletonGroup>
  )
}

function BoardColumn({ status, label, tasks, activeFrom, projectName, arrivals, landingId, intro, onMove }: {
  status: TaskStatus
  label: string
  tasks: Task[]
  // Column the dragged card came from, or null when nothing is being dragged.
  activeFrom: TaskStatus | null
  projectName: Map<string, string>
  arrivals: Record<string, Arrival>
  landingId: string | null
  intro: boolean
  onMove: (task: Task, status: TaskStatus) => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status })
  const dragging = activeFrom !== null
  const showGhost = isOver && dragging && activeFrom !== status
  const headingId = `column-${status}`

  return (
    <section
      ref={setNodeRef}
      className={`column column-${status.toLowerCase()}${showGhost ? ' is-target' : ''}`}
      aria-labelledby={headingId}
    >
      <header className="column-head">
        <span className={`status-dot status-${status.toLowerCase()}`} aria-hidden="true" />
        <h3 id={headingId}>{label}</h3>
        <AnimatedCount value={tasks.length} />
      </header>
      <div className="column-body">
        <AnimatePresence mode="popLayout">
          {tasks.map((task, index) => (
            <TaskCard
              key={task.id}
              task={task}
              projectName={projectName.get(task.projectId) ?? 'Proyecto'}
              arrival={arrivals[task.id]}
              landing={landingId === task.id}
              flight={landingId !== task.id}
              delay={intro ? Math.min(index, 8) * 0.035 : 0}
              onMove={onMove}
            />
          ))}
        </AnimatePresence>
        {tasks.length === 0 && !showGhost && (
          <div className="column-empty">
            <Inbox className="icon" size={18} aria-hidden="true" />
            <span>Sin tareas aquí</span>
          </div>
        )}
        {showGhost && (
          <motion.div
            className="drop-ghost"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1, transition: { duration: 0.15, ease: EASE_OUT } }}
          >
            Soltar en «{label}»
          </motion.div>
        )}
      </div>
    </section>
  )
}

export function BoardView({ onGoToProjects }: { onGoToProjects?: () => void }) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [projectFilter, setProjectFilter] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  // Drag state and optimistic status overrides, so a dropped card never jumps back while the server answers.
  const [activeId, setActiveId] = useState<string | null>(null)
  const [optimistic, setOptimistic] = useState<Record<string, TaskStatus>>({})
  const [landingId, setLandingId] = useState<string | null>(null)
  const [moveError, setMoveError] = useState<string | null>(null)

  // "A change just arrived" state: highlighted cards and the toasts announcing them.
  const [arrivals, setArrivals] = useState<Record<string, Arrival>>({})
  const [toasts, setToasts] = useState<Toast[]>([])
  const [intro, setIntro] = useState(true)

  const previousTasks = useRef<Map<string, Task> | null>(null)
  const syncedOnce = useRef(false)
  const ownMoves = useRef(new Map<string, { status: TaskStatus; at: number }>())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const arrivalTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  const later = useCallback((fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      fn()
    }, ms)
    timers.current.add(timer)
    return timer
  }, [])

  useEffect(() => {
    const pending = timers.current
    const arrivalPending = arrivalTimers.current
    return () => {
      pending.forEach(clearTimeout)
      arrivalPending.forEach(clearTimeout)
    }
  }, [])

  // Every snapshot from the live query lands here: keep the list, release settled optimistic moves and
  // flag what changed from outside this tab. Only touches refs and state setters, so it is safe to reuse.
  const applySnapshot = useCallback((items: Task[], isSynced: boolean) => {
    setTasks([...items])
    setLoaded(true)
    setOptimistic((current) => {
      const ids = Object.keys(current)
      const settled = ids.filter((id) => {
        const task = items.find((t) => t.id === id)
        return !task || statusOf(task) === current[id]
      })
      return settled.length === 0 ? current : settled.reduce(without, current)
    })

    const before = previousTasks.current
    previousTasks.current = new Map(items.map((t) => [t.id, t]))
    // The first synced snapshot is the baseline; changes are only flagged after it.
    if (!syncedOnce.current) {
      syncedOnce.current = isSynced
      return
    }
    if (!before) return

    const incoming: { task: Task; arrival: Arrival }[] = []
    for (const task of items) {
      const old = before.get(task.id)
      if (old && old.updatedAt === task.updatedAt) continue
      if (!old) {
        incoming.push({ task, arrival: { kind: 'new', by: task.lastNoteBy ?? null } })
        continue
      }
      const noteChanged = old.lastNote !== task.lastNote || old.lastNoteBy !== task.lastNoteBy
      const moved = statusOf(old) !== statusOf(task)
      const own = ownMoves.current.get(task.id)
      const isOwnEcho = moved && !noteChanged && own?.status === statusOf(task) && Date.now() - own.at < 10_000
      if (isOwnEcho || (!moved && !noteChanged)) continue
      const by = noteChanged ? (task.lastNoteBy ?? null) : null
      incoming.push({ task, arrival: { kind: moved ? 'moved' : 'note', by } })
    }
    if (incoming.length === 0) return

    setArrivals((current) => {
      const next = { ...current }
      for (const { task, arrival } of incoming) next[task.id] = arrival
      return next
    })
    setToasts((current) => {
      const replaced = current.filter((t) => !incoming.some((i) => i.task.id === t.id))
      const added = incoming.map(({ task, arrival }) => ({ id: task.id, by: arrival.by, text: describeArrival(task, arrival) }))
      return [...replaced, ...added].slice(-3)
    })
    for (const { task } of incoming) {
      clearTimeout(arrivalTimers.current.get(task.id))
      arrivalTimers.current.set(
        task.id,
        later(() => {
          arrivalTimers.current.delete(task.id)
          setArrivals((current) => without(current, task.id))
        }, FRESH_MS),
      )
      later(() => setToasts((current) => current.filter((t) => t.id !== task.id)), TOAST_MS)
    }
  }, [later])

  useEffect(() => {
    const onError = (error: unknown) => setLoadError(error instanceof Error ? error.message : 'No pudimos cargar tus tareas.')
    const taskSub = client.models.Task.observeQuery().subscribe({
      next: ({ items, isSynced }) => applySnapshot(items, isSynced),
      error: onError,
    })
    const projectSub = client.models.Project.observeQuery().subscribe({ next: ({ items }) => setProjects([...items]), error: onError })
    return () => {
      taskSub.unsubscribe()
      projectSub.unsubscribe()
    }
  }, [attempt, applySnapshot])

  // Entrance stagger only on the very first reveal.
  useEffect(() => {
    if (!loaded) return
    const timer = later(() => setIntro(false), 700)
    return () => clearTimeout(timer)
  }, [loaded, later])

  const displayTasks = useMemo(
    () => tasks.map((t) => (optimistic[t.id] ? { ...t, status: optimistic[t.id] } : t)),
    [tasks, optimistic],
  )
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const visible = projectFilter ? displayTasks.filter((t) => t.projectId === projectFilter) : displayTasks
  const activeTask = activeId ? displayTasks.find((t) => t.id === activeId) ?? null : null

  function retry() {
    setLoadError(null)
    setLoaded(false)
    syncedOnce.current = false
    previousTasks.current = null
    setAttempt((n) => n + 1)
  }

  async function moveTask(task: Task, status: TaskStatus) {
    ownMoves.current.set(task.id, { status, at: Date.now() })
    setMoveError(null)
    setOptimistic((current) => ({ ...current, [task.id]: status }))
    // Only drop our own override, never a newer one from a second move of the same task.
    const release = () => setOptimistic((current) => (current[task.id] === status ? without(current, task.id) : current))
    try {
      const { errors } = await client.models.Task.update({ id: task.id, status })
      if (errors?.length) throw new Error(errors[0].message)
      await client.models.Activity.create({
        taskId: task.id,
        actorType: 'USER',
        actorName: 'Tú',
        action: `Movió la tarea a ${TASK_COLUMNS.find((c) => c.status === status)?.label}`,
      })
      // If the subscription never echoes the update, stop holding the override.
      later(release, 5000)
    } catch {
      release()
      setMoveError(`No pudimos mover «${task.title}». Inténtalo de nuevo.`)
    }
  }

  function onDragStart({ active }: DragStartEvent) {
    setActiveId(String(active.id))
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    setActiveId(null)
    const task = displayTasks.find((t) => t.id === active.id)
    const target = over ? (String(over.id) as TaskStatus) : null
    if (!task || !target || target === statusOf(task)) return
    // The overlay flies into the new slot; keep the real card hidden until it lands.
    setLandingId(task.id)
    later(() => setLandingId(null), DROP_MS + 40)
    void moveTask(task, target)
  }

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  )

  const titleOf = (id: string | number) => displayTasks.find((t) => t.id === id)?.title ?? 'tarea'
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Levantaste «${titleOf(active.id)}».`,
    onDragOver: ({ over }) => (over ? `Sobre la columna ${columnLabel(over.id as TaskStatus)}.` : 'Fuera de las columnas.'),
    onDragEnd: ({ active, over }) =>
      over ? `«${titleOf(active.id)}» quedó en ${columnLabel(over.id as TaskStatus)}.` : `«${titleOf(active.id)}» volvió a su lugar.`,
    onDragCancel: ({ active }) => `Cancelaste el movimiento de «${titleOf(active.id)}».`,
  }

  const openCount = tasks.filter((t) => statusOf(t) !== 'DONE').length

  return (
    <section className="board-view">
      <div className="page-head">
        <div>
          <h2>Mi tablero</h2>
          {loaded && tasks.length > 0 && (
            <p className="page-sub num">
              {openCount === 1 ? '1 tarea abierta' : `${openCount} tareas abiertas`} · {tasks.length} en total
            </p>
          )}
        </div>
        <div className="page-actions">
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            aria-label="Filtrar por proyecto"
            disabled={projects.length === 0}
          >
            <option value="">Todos los proyectos</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      </div>

      <AnimatePresence>
        {moveError && (
          <motion.div
            key="move-error"
            className="callout is-danger board-alert"
            role="alert"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
          >
            <span>{moveError}</span>
            <button className="icon-btn" aria-label="Cerrar aviso" onClick={() => setMoveError(null)}><X className="icon" size={16} aria-hidden="true" /></button>
          </motion.div>
        )}
      </AnimatePresence>

      {loadError ? (
        <ErrorState title="No pudimos cargar tu tablero" message={loadError} onRetry={retry} />
      ) : !loaded ? (
        <BoardSkeleton />
      ) : tasks.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="Tu tablero está vacío"
          action={onGoToProjects && <button onClick={onGoToProjects}>Ir a Proyectos</button>}
        >
          Graba una reunión en un proyecto y las tareas aparecerán aquí. Tus agentes de IA también pueden crearlas y avanzarlas.
        </EmptyState>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setActiveId(null)}
          accessibility={{ announcements, screenReaderInstructions }}
        >
          <LayoutGroup id="board">
            <div className="board">
              {TASK_COLUMNS.map((col) => (
                <BoardColumn
                  key={col.status}
                  status={col.status}
                  label={col.label}
                  tasks={visible.filter((t) => statusOf(t) === col.status)}
                  activeFrom={activeTask ? statusOf(activeTask) : null}
                  projectName={projectName}
                  arrivals={arrivals}
                  landingId={landingId}
                  intro={intro}
                  onMove={moveTask}
                />
              ))}
            </div>
          </LayoutGroup>
          <DragOverlay
            dropAnimation={{ duration: DROP_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', sideEffects: null }}
          >
            {activeTask && <TaskCardOverlay task={activeTask} projectName={projectName.get(activeTask.projectId) ?? 'Proyecto'} />}
          </DragOverlay>
        </DndContext>
      )}

      <div className="toasts" role="status" aria-live="polite">
        <AnimatePresence initial={false}>
          {toasts.map((toast) => (
            <motion.button
              key={toast.id}
              layout
              className="toast"
              onClick={() => setToasts((current) => current.filter((t) => t.id !== toast.id))}
              initial={{ opacity: 0, y: 16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.25, ease: EASE_OUT } }}
              exit={{ opacity: 0, y: 6, transition: { duration: 0.15 } }}
            >
              <span className="toast-icon">{toast.by ? <Bot className="icon" size={16} aria-hidden="true" /> : <Sparkles className="icon" size={16} aria-hidden="true" />}</span>
              <span className="toast-text">{toast.by && <strong>{toast.by} </strong>}{toast.text}</span>
            </motion.button>
          ))}
        </AnimatePresence>
      </div>
    </section>
  )
}
