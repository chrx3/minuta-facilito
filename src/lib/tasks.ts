import { TASK_COLUMNS, type Task, type TaskStatus } from './client'

// A change that just arrived from outside this tab (an agent, another device or the meeting pipeline).
export type Arrival = { kind: 'new' | 'moved' | 'note'; by: string | null }

export function statusOf(task: Task): TaskStatus {
  return task.status ?? 'TODO'
}

export function columnLabel(status: TaskStatus) {
  return TASK_COLUMNS.find((c) => c.status === status)?.label ?? status
}

export function arrivalLabel(arrival: Arrival) {
  if (arrival.kind === 'new') return 'Nueva tarea'
  if (arrival.kind === 'moved') return arrival.by ? `${arrival.by} la movió` : 'Movida ahora'
  return arrival.by ? `${arrival.by} comentó` : 'Nota nueva'
}
