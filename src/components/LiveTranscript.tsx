import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { formatClock } from '../lib/format'
import type { LiveTurn } from './useLiveSegments'

/**
 * The conversation as it is transcribed. Follows the newest turn unless the user scrolled up to read,
 * and announces only finished turns to screen readers (pending ones are hidden from them).
 */
export function LiveTranscript({ turns, empty, className = '' }: { turns: LiveTurn[]; empty: string; className?: string }) {
  const listRef = useRef<HTMLOListElement>(null)
  const [following, setFollowing] = useState(true)
  // Finished turns the user had seen the last time the list was at its bottom.
  const [seenCount, setSeenCount] = useState(0)
  const reduceMotion = useReducedMotion()
  const doneCount = turns.filter((t) => t.text !== null).length
  const hasUnseen = !following && doneCount > seenCount

  useLayoutEffect(() => {
    const list = listRef.current
    if (!following || !list) return
    list.scrollTo({ top: list.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' })
  }, [turns.length, doneCount, following, reduceMotion])

  function onScroll() {
    const list = listRef.current
    if (!list) return
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48
    setFollowing(atBottom)
    if (atBottom) setSeenCount(doneCount)
  }

  return (
    <div className={`live ${className}`}>
      {turns.length === 0 && <p className="meta live-empty">{empty}</p>}
      <ol
        ref={listRef}
        className="live-turns"
        onScroll={onScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Transcripción en vivo"
        hidden={turns.length === 0}
      >
        {turns.map((turn) => {
          const isMe = turn.track === 'mic'
          const chip = <span className={`speaker-chip ${isMe ? 'is-me' : 'is-them'}`}>{isMe ? 'Tú' : 'Participantes'}</span>
          const time = <span className="meta turn-time num">{formatClock(Math.floor(turn.startMs / 1000))}</span>
          // Different keys for pending and finished turns, so the finished one is a new node the log announces.
          return turn.text === null ? (
            <li key={`p-${turn.id}`} className="live-turn is-pending" aria-hidden="true">
              {time}
              <span className="turn-body">{chip} <span className="live-pending">Transcribiendo…</span></span>
            </li>
          ) : (
            <li key={`d-${turn.id}`} className="live-turn">
              {time}
              <span className="turn-body">{chip} {turn.text}</span>
            </li>
          )
        })}
      </ol>
      {hasUnseen && (
        <button
          type="button"
          className="small live-jump"
          onClick={() => setFollowing(true)}
        >
          <ArrowDown className="icon" size={14} aria-hidden="true" />
          Ir a lo último
        </button>
      )}
    </div>
  )
}
