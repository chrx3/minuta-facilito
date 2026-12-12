import { generateClient } from 'aws-amplify/data'
import type { Schema } from '../../amplify/data/resource'

export const client = generateClient<Schema>()

export type Project = Schema['Project']['type']
export type Meeting = Schema['Meeting']['type']
export type Task = Schema['Task']['type']
export type ApiToken = Schema['ApiToken']['type']
export type ChatMessage = Schema['ChatMessage']['type']
export type TaskState = NonNullable<Task['status']>
// Board columns. PROPOSED tasks wait for review on their meeting page and are never on the board.
export type TaskStatus = Exclude<TaskState, 'PROPOSED'>

export const TASK_COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: 'TODO', label: 'Pendiente' },
  { status: 'IN_PROGRESS', label: 'En progreso' },
  { status: 'DONE', label: 'Hecho' },
]
export type TranscriptSegment = Schema['TranscriptSegment']['type']
