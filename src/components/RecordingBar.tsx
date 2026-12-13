import { Eye, LoaderCircle, MicOff, Square } from 'lucide-react'
import { formatClock } from '../lib/format'
import { stopRecording, useRecording } from '../lib/recording'

/** Shown on every other screen while a meeting records, so leaving the recorder never cuts it off. */
// hiddenOn: 'record', or the id of the project or meeting on screen: those already show the recording themselves.
export function RecordingBar({ hiddenOn, onOpen }: { hiddenOn: string | null; onOpen: (projectId: string, meetingId: string) => void }) {
  const recording = useRecording()
  if (recording.phase === 'idle' || !recording.meetingId || !recording.projectId) return null
  if (hiddenOn === 'record' || hiddenOn === recording.projectId || hiddenOn === recording.meetingId) return null
  const { projectId, meetingId } = recording
  const busy = recording.phase !== 'recording'
  // The microphone needs the user's tap to come back: "Ver en vivo" leads to the button that does it.
  const micLost = !busy && recording.micLost

  return (
    <div className={micLost ? 'recording-bar is-mic-lost' : 'recording-bar'} role="status">
      <span className="rec-badge">
        {busy ? (
          <LoaderCircle className="icon spin" size={14} aria-hidden="true" />
        ) : micLost ? (
          <MicOff className="icon" size={14} aria-hidden="true" />
        ) : (
          <span className="rec-dot" aria-hidden="true" />
        )}
        {busy ? 'Generando minuta…' : micLost ? 'Micrófono en pausa' : 'Grabando'}
      </span>
      {!busy && <span className="rec-timer num" role="timer">{formatClock(recording.elapsed)}</span>}
      <span className="recording-bar-title">{recording.title}</span>
      <span className="recording-bar-actions">
        <button type="button" className="btn-secondary" onClick={() => onOpen(projectId, meetingId)}>
          <Eye className="icon" size={15} aria-hidden="true" />
          Ver en vivo
        </button>
        {!busy && (
          <button type="button" className="btn-stop" onClick={() => void stopRecording()}>
            <Square className="icon" size={13} fill="currentColor" aria-hidden="true" />
            Terminar
          </button>
        )}
      </span>
    </div>
  )
}
