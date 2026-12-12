import { TASK_COLUMNS, type Task, type TaskStatus } from './client'

// A change that just arrived from outside this tab (an agent, another device or the meeting pipeline).
export type Arrival = { kind: 'new' | 'moved' | 'note'; by: string | null }

export function isProposal(task: Task) {
  return task.status === 'PROPOSED'
}

/** Board column of a task. Proposals are filtered out before reaching the board. */
export function statusOf(task: Task): TaskStatus {
  return task.status && task.status !== 'PROPOSED' ? task.status : 'TODO'
}

export function columnLabel(status: TaskStatus) {
  return TASK_COLUMNS.find((c) => c.status === status)?.label ?? status
}

export function arrivalLabel(arrival: Arrival) {
  if (arrival.kind === 'new') return 'Nueva tarea'
  if (arrival.kind === 'moved') return arrival.by ? `${arrival.by} la movió` : 'Movida ahora'
  return arrival.by ? `${arrival.by} comentó` : 'Nota nueva'
}

// ---------- Order inside a column ----------

const SORT_STEP = 1000
// Timestamps in milliseconds leave doubles with ~2.4e-4 of resolution, so anything closer than this cannot be told apart safely.
const MIN_SORT_GAP = 1e-3

export type SortUpdate = { id: string; sortOrder: number }

// Tasks nobody has ordered by hand (old ones, and the ones the pipeline or the agents create) fall back to their creation time.
export function effectiveOrder(task: Task) {
  return task.sortOrder ?? Date.parse(task.createdAt)
}

export function sortTasks(tasks: Task[]) {
  return [...tasks].sort((a, b) => effectiveOrder(a) - effectiveOrder(b) || a.id.localeCompare(b.id))
}

// Order for a task dropped at the end of a column (the "Mover a…" menu).
export function endSortOrder(column: Task[]) {
  const last = sortTasks(column).at(-1)
  return last ? effectiveOrder(last) + SORT_STEP : Date.now()
}

// Order for a task dropped between `above` and `below`; either may be missing at the edges of the column.
function sortOrderBetween(above?: Task, below?: Task) {
  if (above && below) return (effectiveOrder(above) + effectiveOrder(below)) / 2
  if (above) return effectiveOrder(above) + SORT_STEP
  if (below) return effectiveOrder(below) - SORT_STEP
  return Date.now()
}

// Writes needed to drop `movedId` between `above` and `below`, the moved task first. Normally that is a single
// write; when the neighbours are too close to fit a value between them, the whole column is spaced out again.
// `column` is every task in the destination column except the moved one.
export function planDrop(column: Task[], movedId: string, above?: Task, below?: Task): SortUpdate[] {
  const sortOrder = sortOrderBetween(above, below)
  const crowded = above && below && (effectiveOrder(below) - effectiveOrder(above) < MIN_SORT_GAP || sortOrder <= effectiveOrder(above) || sortOrder >= effectiveOrder(below))
  if (!crowded) return [{ id: movedId, sortOrder }]

  const sorted = sortTasks(column)
  const insertAt = sorted.findIndex((t) => t.id === above.id) + 1
  const ids = [...sorted.slice(0, insertAt).map((t) => t.id), movedId, ...sorted.slice(insertAt).map((t) => t.id)]
  // Anchor on the current last card so tasks created later still land after the whole column.
  const top = effectiveOrder(sorted[sorted.length - 1])
  const spaced = ids.map((id, i) => ({ id, sortOrder: top - (ids.length - 1 - i) * SORT_STEP }))
  const current = new Map(sorted.map((t) => [t.id, effectiveOrder(t)]))
  return [
    ...spaced.filter((u) => u.id === movedId),
    ...spaced.filter((u) => u.id !== movedId && current.get(u.id) !== u.sortOrder),
  ]
}

// ---------- Board arrangement while a card is being dragged ----------

export type Columns = Record<TaskStatus, string[]>

export function groupByColumn(tasks: Task[]): Record<TaskStatus, Task[]> {
  const columns = { TODO: [], IN_PROGRESS: [], DONE: [] } as Record<TaskStatus, Task[]>
  // Statuses outside the board columns (such as tasks still proposed by a meeting) are not shown.
  for (const task of tasks) columns[statusOf(task)]?.push(task)
  for (const col of TASK_COLUMNS) columns[col.status] = sortTasks(columns[col.status])
  return columns
}

export function toColumns(grouped: Record<TaskStatus, Task[]>): Columns {
  return { TODO: grouped.TODO.map((t) => t.id), IN_PROGRESS: grouped.IN_PROGRESS.map((t) => t.id), DONE: grouped.DONE.map((t) => t.id) }
}

export function isStatus(id: string): id is TaskStatus {
  return TASK_COLUMNS.some((c) => c.status === id)
}

export function statusContaining(columns: Columns, id: string) {
  return TASK_COLUMNS.find((c) => columns[c.status].includes(id))?.status ?? null
}

// What the board shows while a drag is in progress: the arrangement frozen at the start of the drag with the
// latest data of each task, so live updates never reshuffle cards under the cursor. Tasks that arrived in
// the meantime join the end of their column.
export function arrangeFrozen(tasks: Task[], frozen: Columns): Record<TaskStatus, Task[]> {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const placed = new Set(TASK_COLUMNS.flatMap((c) => frozen[c.status]))
  const late = groupByColumn(tasks.filter((t) => !placed.has(t.id)))
  const arranged = { TODO: [], IN_PROGRESS: [], DONE: [] } as Record<TaskStatus, Task[]>
  for (const col of TASK_COLUMNS) {
    const known = frozen[col.status].map((id) => byId.get(id)).filter((t): t is Task => t !== undefined)
    arranged[col.status] = [...known, ...late[col.status]]
  }
  return arranged
}

export type Placement = { status: TaskStatus; index: number }

// Where the dragged card ends up when it is over `overId`: another card, or an empty column.
// Within its own column it takes the slot of the card it is over; in another column it goes before that
// card, or after it when the dragged card is further down.
export function placementOver(columns: Columns, activeId: string, overId: string, belowOver: boolean): Placement | null {
  const from = statusContaining(columns, activeId)
  if (!from) return null
  if (isStatus(overId)) return { status: overId, index: columns[overId].filter((id) => id !== activeId).length }
  const status = statusContaining(columns, overId)
  if (!status) return null
  const overIndex = columns[status].indexOf(overId)
  return { status, index: status === from ? overIndex : overIndex + (belowOver ? 1 : 0) }
}

export function place(columns: Columns, activeId: string, { status, index }: Placement): Columns {
  const next = { TODO: [...columns.TODO], IN_PROGRESS: [...columns.IN_PROGRESS], DONE: [...columns.DONE] }
  for (const col of TASK_COLUMNS) next[col.status] = next[col.status].filter((id) => id !== activeId)
  next[status].splice(index, 0, activeId)
  return next
}
