import { useState } from 'react'
import { LoaderCircle, RotateCw, TriangleAlert } from 'lucide-react'
import { processInterruptedMeeting } from '../lib/recording'

/** A meeting whose minuta failed, or that has been processing for far too long: says so and offers to process it again. */
export function MeetingRetry({ meetingId, message }: { meetingId: string; message: string }) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function retry() {
    setWorking(true)
    setError(null)
    try {
      // On success the meeting goes back to processing and this card leaves the page.
      await processInterruptedMeeting(meetingId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="card error meeting-error" role="alert">
      <TriangleAlert className="icon" size={20} aria-hidden="true" />
      <div className="meeting-error-body">
        <strong>{message}</strong>
        <p className="hint">{error ?? 'Puedes generar la minuta otra vez con el audio que ya se subió.'}</p>
      </div>
      <button type="button" className="btn-secondary" disabled={working} onClick={() => void retry()}>
        {working
          ? <LoaderCircle className="icon spin" size={15} aria-hidden="true" />
          : <RotateCw className="icon" size={15} aria-hidden="true" />}
        Reintentar
      </button>
    </div>
  )
}
