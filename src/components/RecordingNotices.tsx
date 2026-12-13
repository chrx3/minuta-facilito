import { CircleCheck, Info, MicOff, TriangleAlert } from 'lucide-react'
import { reactivateMicrophone, useRecording } from '../lib/recording'

/** What happened to the audio of the meeting being recorded: shown wherever its recording is on screen. */
export function RecordingNotices() {
  const { notice, micLost, recoveredNotice, pausedNotice } = useRecording()
  if (!notice && !micLost && !recoveredNotice && !pausedNotice) return null

  return (
    <div className="rec-notices">
      {notice && (
        <p className="callout is-warn" role="status">
          <Info className="icon" size={16} aria-hidden="true" />
          <span>{notice}</span>
        </p>
      )}
      {micLost && (
        <div className="callout is-warn callout-action" role="alert">
          <MicOff className="icon" size={16} aria-hidden="true" />
          <span>El sistema pausó el micrófono y no pudimos retomarlo solos. Lo grabado hasta ahora está a salvo.</span>
          <button type="button" className="btn-secondary" onClick={reactivateMicrophone}>Reactivar micrófono</button>
        </div>
      )}
      {recoveredNotice && (
        <p className="callout is-info" role="status">
          <CircleCheck className="icon" size={16} aria-hidden="true" />
          <span>{recoveredNotice}</span>
        </p>
      )}
      {pausedNotice && (
        <p className="callout is-warn" role="status">
          <TriangleAlert className="icon" size={16} aria-hidden="true" />
          <span>{pausedNotice}</span>
        </p>
      )}
    </div>
  )
}
