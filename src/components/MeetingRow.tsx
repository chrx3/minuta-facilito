import { useState } from 'react'
import { CalendarDays, ChevronRight, Clock, Mic, Trash2 } from 'lucide-react'
import type { Meeting } from '../lib/client'
import { formatDateTime, formatDuration } from '../lib/format'
import { deleteBlocker, scheduleDelete } from '../lib/deletes'
import { useRecording } from '../lib/recording'
import { MeetingStatusBadge } from './ui/StatusBadges'

/** A meeting in a list, with its delete button (undoable for a few seconds, see lib/deletes). */
export function MeetingRow({ meeting, onOpen, projectName, showDuration = false }: {
  meeting: Meeting
  onOpen: () => void
  /** Shown before the date where meetings of several projects are listed together. */
  projectName?: string
  showDuration?: boolean
}) {
  const recording = useRecording()
  const [blocker, setBlocker] = useState<string | null>(null)
  const duration = showDuration && meeting.durationSec ? formatDuration(Math.round(meeting.durationSec)) : null

  function requestDelete() {
    const reason = deleteBlocker(meeting, recording.phase === 'idle' ? null : recording.meetingId)
    if (reason) setBlocker(reason)
    else scheduleDelete({ id: meeting.id, kind: 'meeting', title: meeting.title })
  }

  return (
    <>
      <div className="meeting-row">
        <button type="button" className="row-button" onClick={onOpen}>
          <span className="row-tile"><Mic className="icon" size={18} aria-hidden="true" /></span>
          <span className="row-main">
            <strong>{meeting.title}</strong>
            <span className="meta row-date">
              {projectName !== undefined && (
                <>
                  <span>{projectName}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <CalendarDays className="icon" size={13} aria-hidden="true" />
              <span>{formatDateTime(meeting.createdAt)}</span>
              {duration && (
                <>
                  <span aria-hidden="true">·</span>
                  <Clock className="icon" size={13} aria-hidden="true" />
                  <span className="num">{duration}</span>
                </>
              )}
            </span>
          </span>
          <MeetingStatusBadge status={meeting.status} />
          <ChevronRight className="icon row-arrow" size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn meeting-delete"
          onClick={requestDelete}
          aria-label={`Eliminar la reunión ${meeting.title}`}
          title="Eliminar reunión"
        >
          <Trash2 className="icon" size={16} aria-hidden="true" />
        </button>
      </div>
      {blocker && (
        <div className="meeting-confirm" role="status">
          <span className="hint">{blocker}</span>
          <button className="small" onClick={() => setBlocker(null)}>Entendido</button>
        </div>
      )}
    </>
  )
}
