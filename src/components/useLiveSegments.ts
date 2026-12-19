import { useEffect, useState } from 'react'
import { client, type TranscriptSegment } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import type { Track } from '../lib/audio'

/** A block uploaded by this recorder, so it reads "Transcribiendo…" before its segment exists. */
export type SentBlock = { startMs: number; track: Track; sentAt: number }

export type LiveTurn = { id: string; startMs: number; track: Track; text: string | null }

// A block with no news after this long is dropped from view: the final pipeline transcribes it anyway.
const PENDING_TIMEOUT_SEC = 90

/** The meeting's live segments, kept up to date. A failing subscription leaves the list empty rather than breaking the page. */
export function useLiveSegments(meetingId: string | null) {
  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  useEffect(() => {
    if (!meetingId) return
    const sub = subscribeSafely(() => client.models.TranscriptSegment.observeQuery({ filter: { meetingId: { eq: meetingId } } }), {
      next: ({ items }) => setSegments([...items]),
      error: (error) => console.warn('Live transcript unavailable', error),
    })
    return () => {
      sub.unsubscribe()
      setSegments([])
    }
  }, [meetingId])
  return segments
}

/**
 * Turns in recording order: finished segments with their text, pending ones (text null) while Voxtral works.
 * Failed segments and blocks without speech are left out; the final pipeline retries the failed ones.
 * nowSec is on the same clock as SentBlock.sentAt.
 */
export function liveTurns(segments: TranscriptSegment[], sent: SentBlock[] = [], nowSec = 0): LiveTurn[] {
  const byId = new Map<string, LiveTurn>()
  for (const block of sent) {
    if (nowSec - block.sentAt > PENDING_TIMEOUT_SEC) continue
    const id = `${block.startMs}-${block.track}`
    byId.set(id, { id, startMs: block.startMs, track: block.track, text: null })
  }
  for (const segment of segments) {
    const id = `${segment.startMs}-${segment.track}`
    if (segment.status === 'DONE' && segment.text) {
      byId.set(id, { id, startMs: segment.startMs, track: segment.track ?? 'mic', text: segment.text })
    } else if (segment.status === 'PENDING' && (!sent.length || byId.has(id))) {
      byId.set(id, { id, startMs: segment.startMs, track: segment.track ?? 'mic', text: null })
    } else {
      byId.delete(id)
    }
  }
  return [...byId.values()].sort((a, b) => a.startMs - b.startMs || a.track.localeCompare(b.track))
}
