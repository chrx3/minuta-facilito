import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  MouseSensor,
  TouchSensor,
  closestCenter,
  getFirstCollision,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type CollisionDetection,
  type DragCancelEvent,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type Over,
  type ScreenReaderInstructions,
} from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { Bot, ClipboardCheck, Inbox, ListChecks, Sparkles, X } from 'lucide-react'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { client, TASK_COLUMNS, type Project, type Task, type TaskStatus } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import { EASE_OUT } from '../lib/motion'
import { AnimatedCount } from './ui/AnimatedCount'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'
import {
  arrangeFrozen,
  columnLabel,
  endSortOrder,
  groupByColumn,
  isProposal,
  isStatus,
  place,
  placementOver,
  planDrop,
  statusContaining,
  statusOf,
  toColumns,
  type Arrival,
  type Columns,
  type SortUpdate,
} from '../lib/tasks'
import { TaskCard, TaskCardOverlay } from './TaskCard'
import { hiddenIds, usePendingDeletes } from '../lib/deletes'

const FRESH_MS = 7000
const TOAST_MS = 6000
const DROP_MS = 220

type Toast = { id: string; by: string | null; text: string }
// What the board shows for a task until the server echoes our own write.
type Override = { status?: TaskStatus; sortOrder: number }
// Where the dragged card started, to tell a real move from a drop back in place.
type Origin = { status: TaskStatus; index: number }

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

// Whether the dragged card sits lower than the one it is over, which decides if it lands after it.
function isBelow(active: Active, over: Over) {
  const rect = active.rect.current.translated
  return rect ? rect.top + rect.height / 2 > over.rect.top + over.rect.height / 2 : false
}

const screenReaderInstructions: ScreenReaderInstructions = {
  draggable:
    'Para mover la tarea, presiona espacio. Con las flechas izquierda y derecha cambias de columna y con arriba y abajo, de posición. Presiona espacio otra vez para soltar o Escape para cancelar.',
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

function BoardColumn({ status, label, tasks, isTarget, sorting, projectName, arrivals, landingId, intro, onMove }: {
  status: TaskStatus
  label: string
  tasks: Task[]
  // The dragged card came from another column and is now sitting in this one.
  isTarget: boolean
  sorting: boolean
  projectName: Map<string, string>
  arrivals: Record<string, Arrival>
  landingId: string | null
  intro: boolean
  onMove: (task: Task, status: TaskStatus) => void
}) {
  const { setNodeRef } = useDroppable({ id: status })
  const headingId = `column-${status}`
  const ids = useMemo(() => tasks.map((t) => t.id), [tasks])

  return (
    <section
      ref={setNodeRef}
      className={`column column-${status.toLowerCase()}${isTarget ? ' is-target' : ''}`}
      aria-labelledby={headingId}
    >
      <header className="column-head">
        <span className={`status-dot status-${status.toLowerCase()}`} aria-hidden="true" />
        <h3 id={headingId}>{label}</h3>
        <AnimatedCount value={tasks.length} />
      </header>
      <div className="column-body">
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <AnimatePresence mode="popLayout">
            {tasks.map((task, index) => (
              <TaskCard
                key={task.id}
                task={task}
                projectName={projectName.get(task.projectId) ?? 'Proyecto'}
                arrival={arrivals[task.id]}
                landing={landingId === task.id}
                flight={landingId !== task.id}
                sorting={sorting}
                delay={intro ? Math.min(index, 8) * 0.035 : 0}
                onMove={onMove}
              />
            ))}
          </AnimatePresence>
        </SortableContext>
        {tasks.length === 0 && (
          <div className="column-empty">
            <Inbox className="icon" size={18} aria-hidden="true" />
            <span>Sin tareas aquí</span>
          </div>
        )}
      </div>
    </section>
  )
}

export function BoardView({ onGoToProjects, onOpenMeeting }: {
  onGoToProjects?: () => void
  onOpenMeeting?: (projectId: string, meetingId: string) => void
}) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [proposals, setProposals] = useState<Task[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [projectFilter, setProjectFilter] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  // Drag state and optimistic overrides (column and position), so a dropped card never jumps back while the server answers.
  const [activeId, setActiveId] = useState<string | null>(null)
  // Arrangement of the columns while dragging; frozen so live updates cannot reshuffle cards under the cursor.
  const [dragColumns, setDragColumns] = useState<Columns | null>(null)
  const [origin, setOrigin] = useState<Origin | null>(null)
  const [optimistic, setOptimistic] = useState<Record<string, Override>>({})
  const [landingId, setLandingId] = useState<string | null>(null)
  const [moveError, setMoveError] = useState<string | null>(null)

  // "A change just arrived" state: highlighted cards and the toasts announcing them.
  const [arrivals, setArrivals] = useState<Record<string, Arrival>>({})
  const [toasts, setToasts] = useState<Toast[]>([])
  const [intro, setIntro] = useState(true)

  const reduceMotion = useReducedMotion()
  // Same arrangement as dragColumns, readable by collision detection and the keyboard right after it changes.
  const columnsRef = useRef<Columns | null>(null)
  // dnd-kit reports the starting slot right after lifting; announcing it would replace «Levantaste…».
  const skipFirstOverAnnouncement = useRef(false)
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
        return !task || ((current[id].status === undefined || statusOf(task) === current[id].status) && task.sortOrder === current[id].sortOrder)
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
    const onError = () => setLoadError('Revisa tu conexión e inténtalo de nuevo.')
    const taskSub = subscribeSafely(() => client.models.Task.observeQuery(), {
      // Proposals live on their meeting page until approved; once approved they arrive here as new tasks.
      next: ({ items, isSynced }) => {
        setProposals(items.filter(isProposal))
        applySnapshot(items.filter((t) => !isProposal(t)), isSynced)
      },
      error: onError,
    })
    const projectSub = subscribeSafely(() => client.models.Project.observeQuery(), { next: ({ items }) => setProjects([...items]), error: onError })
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

  const pendingDeletes = usePendingDeletes()
  const displayTasks = useMemo(() => {
    const deleted = hiddenIds(pendingDeletes, 'task')
    return tasks.filter((t) => !deleted.has(t.id)).map((t) => (optimistic[t.id] ? { ...t, ...optimistic[t.id] } : t))
  }, [tasks, optimistic, pendingDeletes])
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const visible = useMemo(
    () => (projectFilter ? displayTasks.filter((t) => t.projectId === projectFilter) : displayTasks),
    [displayTasks, projectFilter],
  )
  const columns = useMemo(() => (dragColumns ? arrangeFrozen(visible, dragColumns) : groupByColumn(visible)), [visible, dragColumns])
  const activeTask = activeId ? displayTasks.find((t) => t.id === activeId) ?? null : null
  const activeColumn = dragColumns && activeId ? statusContaining(dragColumns, activeId) : null

  function retry() {
    setLoadError(null)
    setLoaded(false)
    syncedOnce.current = false
    previousTasks.current = null
    setAttempt((n) => n + 1)
  }

  // One write per move (plus the rewrites of a crowded column, which is rare). `updates` starts with the moved task.
  async function saveMove(task: Task, status: TaskStatus, updates: SortUpdate[]) {
    const changesColumn = status !== statusOf(task)
    if (changesColumn) ownMoves.current.set(task.id, { status, at: Date.now() })
    setMoveError(null)
    const overrides: Record<string, Override> = Object.fromEntries(
      updates.map(({ id, sortOrder }) => [id, id === task.id && changesColumn ? { status, sortOrder } : { sortOrder }]),
    )
    setOptimistic((current) => ({ ...current, ...overrides }))
    // Only drop our own overrides, never a newer one from a second move of the same task.
    const release = () =>
      setOptimistic((current) => {
        const held = Object.keys(overrides).filter((id) => current[id] === overrides[id])
        return held.length === 0 ? current : held.reduce(without, current)
      })
    try {
      const results = await Promise.all(
        updates.map(({ id, sortOrder }) =>
          client.models.Task.update(id === task.id && changesColumn ? { id, sortOrder, status } : { id, sortOrder }),
        ),
      )
      const failed = results.find((result) => result.errors?.length)
      if (failed) throw new Error(failed.errors?.[0].message)
      if (changesColumn) {
        await client.models.Activity.create({
          taskId: task.id,
          actorType: 'USER',
          actorName: 'Tú',
          action: `Movió la tarea a ${TASK_COLUMNS.find((c) => c.status === status)?.label}`,
        })
      }
      // If the subscription never echoes the update, stop holding the override.
      later(release, 5000)
    } catch {
      release()
      setMoveError(`No pudimos mover «${task.title}». Inténtalo de nuevo.`)
    }
  }

  // The "Mover a…" menu sends the task to the end of the chosen column.
  function moveToColumn(task: Task, status: TaskStatus) {
    const destination = displayTasks.filter((t) => statusOf(t) === status)
    void saveMove(task, status, [{ id: task.id, sortOrder: endSortOrder(destination) }])
  }

  function setArrangement(next: Columns | null) {
    columnsRef.current = next
    setDragColumns(next)
  }

  function onDragStart({ active }: DragStartEvent) {
    const id = String(active.id)
    const arranged = toColumns(groupByColumn(visible))
    const status = statusContaining(arranged, id)
    setOrigin(status ? { status, index: arranged[status].indexOf(id) } : null)
    setActiveId(id)
    setArrangement(arranged)
    skipFirstOverAnnouncement.current = true
  }

  // Crossing into another column moves the card there right away so that column opens a slot for it.
  // Reordering inside a column needs no state: the sortable list shifts the cards with transforms.
  function onDragOver({ active, over }: DragOverEvent) {
    const arranged = columnsRef.current
    if (!arranged || !over) return
    const id = String(active.id)
    const placement = placementOver(arranged, id, String(over.id), isBelow(active, over))
    if (placement && placement.status !== statusContaining(arranged, id)) setArrangement(place(arranged, id, placement))
  }

  function finishDrag(taskId: string) {
    setActiveId(null)
    setOrigin(null)
    setDragColumns(null)
    // The overlay flies into the new slot; keep the real card hidden until it lands.
    if (reduceMotion) return
    setLandingId(taskId)
    later(() => setLandingId(null), DROP_MS + 40)
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const id = String(active.id)
    const arranged = columnsRef.current
    const task = displayTasks.find((t) => t.id === id)
    finishDrag(id)
    // Dropped outside the columns: the card goes back where it was.
    const placement = arranged && over ? placementOver(arranged, id, String(over.id), isBelow(active, over)) : null
    if (!arranged || !task || !origin || !placement) return

    const final = place(arranged, id, placement)
    columnsRef.current = final
    const list = final[placement.status]
    const index = list.indexOf(id)
    if (placement.status === origin.status && index === origin.index) return

    const byId = new Map(displayTasks.map((t) => [t.id, t]))
    const destination = displayTasks.filter((t) => statusOf(t) === placement.status && t.id !== id)
    void saveMove(task, placement.status, planDrop(destination, id, byId.get(list[index - 1]), byId.get(list[index + 1])))
  }

  function onDragCancel({ active }: DragCancelEvent) {
    finishDrag(String(active.id))
  }

  // The column comes from the pointer (or from where the dragged card overlaps when using the keyboard), and the
  // card from whichever one of that column is nearest to the dragged card's centre.
  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const arranged = columnsRef.current
    if (!arranged) return []
    const columnArgs = { ...args, droppableContainers: args.droppableContainers.filter((c) => isStatus(String(c.id))) }
    const pointerHits = pointerWithin(columnArgs)
    const hit = getFirstCollision(pointerHits.length > 0 ? pointerHits : rectIntersection(columnArgs), 'id')
    const column = hit === null ? '' : String(hit)
    if (!isStatus(column)) return []
    const inColumn = new Set(arranged[column])
    const cards = args.droppableContainers.filter((c) => inColumn.has(String(c.id)))
    return cards.length > 0 ? closestCenter({ ...args, droppableContainers: cards }) : [{ id: column }]
  }, [])

  // Left and right arrows jump to the neighbouring column, up and down to the neighbouring card: the dragged card
  // is centred on the card it should take the place of, so collision detection picks exactly that one.
  const coordinateGetter = useCallback<KeyboardCoordinateGetter>((event, { active, currentCoordinates, context: { collisionRect, droppableRects, over } }) => {
    const arranged = columnsRef.current
    const stepColumn = event.code === 'ArrowRight' ? 1 : event.code === 'ArrowLeft' ? -1 : 0
    const stepCard = event.code === 'ArrowDown' ? 1 : event.code === 'ArrowUp' ? -1 : 0
    if (!arranged || !collisionRect || (stepColumn === 0 && stepCard === 0)) return undefined
    // dnd-kit only scrolls (without cancelling the key) when the target is off screen; the browser would then scroll too.
    event.preventDefault()
    const id = String(active)
    const status = statusContaining(arranged, id)
    if (!status) return undefined

    const columnIndex = TASK_COLUMNS.findIndex((c) => c.status === status)
    const targetStatus = TASK_COLUMNS[Math.max(0, Math.min(TASK_COLUMNS.length - 1, columnIndex + stepColumn))].status
    const here = arranged[status]
    const hovered = over && here.includes(String(over.id)) ? String(over.id) : id
    const index = here.indexOf(hovered)
    const targetCards = arranged[targetStatus].filter((cardId) => cardId !== id)

    const centreOn = (rect: { left: number; top: number; height: number }, offset = 0) => ({
      x: rect.left,
      y: rect.top + rect.height / 2 + offset - collisionRect.height / 2,
    })
    if (targetStatus === status) {
      const rect = droppableRects.get(here[Math.max(0, Math.min(here.length - 1, index + stepCard))])
      return rect ? centreOn(rect) : currentCoordinates
    }
    if (targetCards.length === 0) {
      const rect = droppableRects.get(targetStatus)
      return rect ? { x: rect.left + 9, y: rect.top + 56 } : currentCoordinates
    }
    // Same position in the neighbouring column; below its last card when it is shorter.
    const beyondEnd = index >= targetCards.length
    const rect = droppableRects.get(targetCards[beyondEnd ? targetCards.length - 1 : index])
    return rect ? centreOn(rect, beyondEnd ? 8 : 0) : currentCoordinates
  }, [])

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter, scrollBehavior: 'instant' }),
  )

  const titleOf = (id: string | number) => displayTasks.find((t) => t.id === id)?.title ?? 'tarea'
  const slotLabel = (status: TaskStatus, index: number, arranged: Columns) =>
    `${columnLabel(status)}, posición ${index + 1} de ${arranged[status].length}`
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const arranged = columnsRef.current
      const status = arranged && statusContaining(arranged, String(active.id))
      return `Levantaste «${titleOf(active.id)}».${arranged && status ? ` Está en ${slotLabel(status, arranged[status].indexOf(String(active.id)), arranged)}.` : ''}`
    },
    onDragOver: ({ active, over }) => {
      const arranged = columnsRef.current
      if (skipFirstOverAnnouncement.current) {
        skipFirstOverAnnouncement.current = false
        return undefined
      }
      if (!over) return 'Fuera de las columnas.'
      const placement = arranged && placementOver(arranged, String(active.id), String(over.id), isBelow(active, over))
      return arranged && placement ? `Sobre ${slotLabel(placement.status, placement.index, arranged)}.` : undefined
    },
    onDragEnd: ({ active, over }) => {
      const arranged = columnsRef.current
      const status = arranged && statusContaining(arranged, String(active.id))
      if (!over || !arranged || !status) return `«${titleOf(active.id)}» volvió a su lugar.`
      return `«${titleOf(active.id)}» quedó en ${slotLabel(status, arranged[status].indexOf(String(active.id)), arranged)}.`
    },
    onDragCancel: ({ active }) => `Cancelaste el movimiento de «${titleOf(active.id)}».`,
  }

  // Proposals are reviewed on their meeting page: the board says how many wait and opens the meeting with the newest one.
  const review = useMemo(() => {
    const waiting = proposals.filter((t) => t.meetingId && (!projectFilter || t.projectId === projectFilter))
    if (waiting.length === 0) return null
    const newest = waiting.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
    return {
      count: waiting.length,
      meetings: new Set(waiting.map((t) => t.meetingId)).size,
      projectId: newest.projectId,
      meetingId: newest.meetingId!,
    }
  }, [proposals, projectFilter])

  const boardTasks = displayTasks.filter((t) => TASK_COLUMNS.some((c) => c.status === statusOf(t)))
  const openCount = boardTasks.filter((t) => statusOf(t) !== 'DONE').length

  return (
    <section className="board-view">
      <div className="page-head board-head">
        <div>
          <h2>Mi tablero</h2>
          {loaded && tasks.length > 0 && (
            <p className="page-sub num">
              {openCount === 1 ? '1 tarea abierta' : `${openCount} tareas abiertas`} · {boardTasks.length} en total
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

      {loaded && !loadError && review && onOpenMeeting && (
        <div className="callout is-info board-alert board-review" role="status">
          <ClipboardCheck className="icon" size={16} aria-hidden="true" />
          <span>
            {review.count === 1 ? '1 tarea propuesta espera' : `${review.count} tareas propuestas esperan`} tu revisión
            {review.meetings > 1 ? ` en ${review.meetings} reuniones` : ''}. Llegan al tablero cuando las apruebas.
          </span>
          <button className="small" onClick={() => onOpenMeeting(review.projectId, review.meetingId)}>
            {review.meetings > 1 ? 'Revisar la más reciente' : 'Revisar'}
          </button>
        </div>
      )}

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
          Graba una reunión en un proyecto: las tareas que apruebes en su minuta aparecerán aquí. Tus agentes de IA también pueden crearlas y avanzarlas.
        </EmptyState>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={onDragCancel}
          accessibility={{ announcements, screenReaderInstructions }}
        >
          <LayoutGroup id="board">
            <div className="board">
              {TASK_COLUMNS.map((col) => (
                <BoardColumn
                  key={col.status}
                  status={col.status}
                  label={col.label}
                  tasks={columns[col.status]}
                  isTarget={activeColumn === col.status && activeColumn !== origin?.status}
                  sorting={activeId !== null}
                  projectName={projectName}
                  arrivals={arrivals}
                  landingId={landingId}
                  intro={intro}
                  onMove={moveToColumn}
                />
              ))}
            </div>
          </LayoutGroup>
          <DragOverlay
            dropAnimation={reduceMotion ? null : { duration: DROP_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', sideEffects: null }}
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
