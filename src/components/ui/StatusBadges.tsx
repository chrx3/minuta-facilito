import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react'
import { TASK_COLUMNS, type Meeting, type TaskStatus } from '../../lib/client'

const MEETING_LABEL: Record<NonNullable<Meeting['status']>, string> = {
  RECORDING: 'Grabando',
  PROCESSING: 'Procesando…',
  DONE: 'Lista',
  ERROR: 'Error',
}

export function MeetingStatusBadge({ status }: { status: Meeting['status'] }) {
  if (!status) return null
  return (
    <span className={`status status-${status.toLowerCase()}`}>
      {status === 'PROCESSING' && <LoaderCircle className="icon spin" aria-hidden="true" />}
      {status === 'DONE' && <CircleCheck className="icon" aria-hidden="true" />}
      {status === 'ERROR' && <CircleAlert className="icon" aria-hidden="true" />}
      {status === 'RECORDING' && <span className="status-dot" aria-hidden="true" />}
      {MEETING_LABEL[status]}
    </span>
  )
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return (
    <span className={`status status-${status.toLowerCase()}`}>
      <span className="status-dot" aria-hidden="true" />
      {TASK_COLUMNS.find((c) => c.status === status)?.label}
    </span>
  )
}
