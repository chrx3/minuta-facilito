import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Pause, Play, RotateCw } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { getUrl, list } from 'aws-amplify/storage'
import { formatClock } from '../lib/format'
import type { Track } from '../lib/audio'
import { Skeleton } from './ui/Skeleton'

export type Transcript = {
  speakers?: { label: string; probableName: string | null }[]
  turns?: { time: string; speaker: string; text: string }[]
}

type Block = { path: string; startMs: number; endMs: number; track: Track }

// 16 kHz, 16-bit mono WAV written by the recorder: 32 bytes per millisecond after the 44-byte header.
const BYTES_PER_MS = 32
const AUDIO_RETENTION_DAYS = 7

function parseBlocks(items: { path: string; size?: number }[]): Block[] {
  return items
    .flatMap((item) => {
      const match = item.path.match(/\/(\d+)-(mic|sys)\.wav$/)
      if (!match || !item.size) return []
      const startMs = Number(match[1])
      return [{ path: item.path, startMs, endMs: startMs + Math.max(0, item.size - 44) / BYTES_PER_MS, track: match[2] as Track }]
    })
    .sort((a, b) => a.startMs - b.startMs || a.track.localeCompare(b.track))
}

// "mm:ss" or "hh:mm:ss" from the minuta, in milliseconds.
function turnMs(time: string) {
  const parts = time.split(':').map(Number)
  if (parts.some(Number.isNaN)) return null
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000
}

type AudioState = 'loading' | 'ready' | 'missing' | 'expired' | 'error'

/**
 * The meeting recording, played as one continuous track from its speech blocks, next to the transcript.
 * The timeline is the recording's own clock (the silences between blocks are skipped), the same clock the
 * transcript times use, so the turn being heard is highlighted and a click on a turn jumps to it.
 */
export function MeetingPlayer({ meetingId, meetingDate, transcript }: {
  meetingId: string
  meetingDate: string
  transcript: Transcript
}) {
  const [audioState, setAudioState] = useState<AudioState>('loading')
  const [blocks, setBlocks] = useState<Block[]>([])
  const [attempt, setAttempt] = useState(0)
  const [blockIndex, setBlockIndex] = useState(-1)
  const [positionMs, setPositionMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [playError, setPlayError] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const urls = useRef(new Map<string, Promise<string>>())
  const turnsRef = useRef<HTMLOListElement>(null)
  const reduceMotion = useReducedMotion()

  useEffect(() => {
    let cancelled = false
    list({ path: ({ identityId }) => `meetings/${identityId}/${meetingId}/`, options: { listAll: true } })
      .then(({ items }) => {
        if (cancelled) return
        const parsed = parseBlocks(items)
        setBlocks(parsed)
        const ageDays = (Date.now() - new Date(meetingDate).getTime()) / 86_400_000
        setAudioState(parsed.length ? 'ready' : ageDays >= AUDIO_RETENTION_DAYS ? 'expired' : 'missing')
      })
      .catch(() => !cancelled && setAudioState('error'))
    return () => {
      cancelled = true
    }
  }, [meetingId, meetingDate, attempt])

  const speakerName = useMemo(
    () => new Map((transcript.speakers ?? []).map((s) => [s.label, s.probableName ?? s.label])),
    [transcript.speakers],
  )
  const turns = useMemo(
    () => (transcript.turns ?? []).map((turn) => ({ ...turn, ms: turnMs(turn.time) })),
    [transcript.turns],
  )
  const totalMs = blocks.length ? Math.max(...blocks.map((b) => b.endMs)) : 0
  const hasAudio = audioState === 'ready'
  const started = blockIndex >= 0

  // The turn being heard: the last one that started at or before the current position.
  const activeTurn = useMemo(() => {
    if (!hasAudio || !started) return -1
    let active = -1
    turns.forEach((turn, i) => {
      if (turn.ms !== null && turn.ms <= positionMs + 250) active = i
    })
    return active
  }, [turns, positionMs, hasAudio, started])

  useEffect(() => {
    if (!playing || activeTurn < 0) return
    const list = turnsRef.current
    const item = list?.querySelector<HTMLElement>(`[data-turn="${activeTurn}"]`)
    if (!list || !item) return
    // Scroll only the transcript box, never the page.
    const top = item.offsetTop - list.clientHeight / 3
    list.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' })
  }, [activeTurn, playing, reduceMotion])

  const urlFor = useCallback((path: string) => {
    let url = urls.current.get(path)
    if (!url) {
      url = getUrl({ path, options: { expiresIn: 3600 } }).then(({ url }) => url.toString())
      urls.current.set(path, url)
    }
    return url
  }, [])

  const playFrom = useCallback(
    async (index: number, offsetMs: number) => {
      const audio = audioRef.current
      const block = blocks[index]
      if (!audio || !block) return
      setPlayError(null)
      setBlockIndex(index)
      setPositionMs(block.startMs + offsetMs)
      try {
        const url = await urlFor(block.path)
        if (audio.src !== url) {
          audio.src = url
          await new Promise<void>((resolve, reject) => {
            audio.addEventListener('loadedmetadata', () => resolve(), { once: true })
            audio.addEventListener('error', () => reject(new Error('load')), { once: true })
          })
        }
        audio.currentTime = offsetMs / 1000
        await audio.play()
      } catch {
        urls.current.delete(block.path)
        setPlaying(false)
        setPlayError('No pudimos reproducir este tramo. Inténtalo de nuevo.')
      }
    },
    [blocks, urlFor],
  )

  // Jumps to a point of the recording; inside a silence it starts at the next block.
  const seek = useCallback(
    (ms: number) => {
      const index = blocks.findIndex((b) => b.endMs > ms)
      if (index < 0) {
        audioRef.current?.pause()
        setPositionMs(totalMs)
        return
      }
      void playFrom(index, Math.max(0, ms - blocks[index].startMs))
    },
    [blocks, playFrom, totalMs],
  )

  function toggle() {
    const audio = audioRef.current
    if (!audio) return
    if (playing) {
      audio.pause()
      return
    }
    if (!started || positionMs >= totalMs) {
      void playFrom(0, 0)
      return
    }
    void audio.play().catch(() => seek(positionMs))
  }

  function onEnded() {
    if (blockIndex + 1 < blocks.length) void playFrom(blockIndex + 1, 0)
    else {
      setPlaying(false)
      setPositionMs(totalMs)
    }
  }

  const currentTrack = started ? blocks[blockIndex]?.track : undefined

  return (
    <div className="card player-card">
      <div className="player-head">
        <h3><AudioLines className="icon" size={18} aria-hidden="true" />Grabación y transcripción</h3>
        <p className="speaker-legend meta">
          <span><span className="speaker-chip is-me">Yo</span> tu micrófono</span>
          <span><span className="speaker-chip is-them">Ellos</span> los demás participantes</span>
        </p>
      </div>

      {audioState === 'loading' && (
        <div className="player" aria-busy="true" aria-label="Cargando la grabación…">
          <Skeleton className="player-skeleton-button" />
          <Skeleton className="skeleton-line" style={{ flex: 1 }} />
        </div>
      )}
      {(audioState === 'missing' || audioState === 'expired') && (
        <p className="callout">
          <AudioLines className="icon" size={16} aria-hidden="true" />
          {audioState === 'expired'
            ? `El audio ya no está disponible: se borra ${AUDIO_RETENTION_DAYS} días después de la reunión. La transcripción se conserva.`
            : 'No encontramos el audio de esta reunión. La transcripción se conserva.'}
        </p>
      )}
      {audioState === 'error' && (
        <p className="callout is-danger">
          <AudioLines className="icon" size={16} aria-hidden="true" />
          <span>No pudimos cargar la grabación.</span>
          <button className="small" onClick={() => { setAudioState('loading'); setAttempt((n) => n + 1) }}><RotateCw className="icon" size={14} aria-hidden="true" />Reintentar</button>
        </p>
      )}
      {hasAudio && (
        <div className="player">
          <button className="player-toggle" onClick={toggle} aria-label={playing ? 'Pausar' : 'Reproducir'}>
            {playing ? <Pause className="icon" size={18} aria-hidden="true" fill="currentColor" /> : <Play className="icon" size={18} aria-hidden="true" fill="currentColor" />}
          </button>
          <div className="player-track">
            <input
              type="range"
              className="player-range"
              min={0}
              max={Math.round(totalMs)}
              step={500}
              value={Math.min(Math.round(positionMs), Math.round(totalMs))}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Posición en la grabación"
              aria-valuetext={`${formatClock(Math.floor(positionMs / 1000))} de ${formatClock(Math.floor(totalMs / 1000))}`}
              style={{ '--progress': `${totalMs ? (positionMs / totalMs) * 100 : 0}%` } as React.CSSProperties}
            />
            <div className="player-times meta num">
              <span>{formatClock(Math.floor(positionMs / 1000))}</span>
              {currentTrack && (
                <span className="player-now">
                  Hablando: <span className={`speaker-chip ${currentTrack === 'mic' ? 'is-me' : 'is-them'}`}>{currentTrack === 'mic' ? 'Yo' : 'Ellos'}</span>
                </span>
              )}
              <span>{formatClock(Math.floor(totalMs / 1000))}</span>
            </div>
          </div>
          <audio
            ref={audioRef}
            preload="auto"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={onEnded}
            onTimeUpdate={(e) => {
              const block = blocks[blockIndex]
              if (block) setPositionMs(block.startMs + e.currentTarget.currentTime * 1000)
            }}
          />
        </div>
      )}
      {playError && <p className="error" role="alert">{playError}</p>}

      {turns.length > 0 ? (
        <ol className={`turns player-turns${hasAudio ? ' is-seekable' : ''}`} ref={turnsRef} aria-label="Transcripción de la reunión">
          {turns.map((turn, i) => {
            const isMe = turn.speaker === 'Yo'
            const name = isMe ? 'Yo' : (speakerName.get(turn.speaker) ?? turn.speaker)
            const body = (
              <>
                <span className="meta turn-time num">{turn.time}</span>
                <span className="turn-body">
                  <span className={`speaker-chip ${isMe ? 'is-me' : 'is-them'}`} title={isMe ? 'Tu micrófono' : 'Ellos: los demás participantes'}>{name}</span>
                  {' '}{turn.text}
                </span>
              </>
            )
            return (
              <li key={i} data-turn={i} className={`turn${i === activeTurn ? ' is-active' : ''}`} aria-current={i === activeTurn ? 'true' : undefined}>
                {hasAudio && turn.ms !== null ? (
                  <button className="turn-seek" onClick={() => seek(turn.ms!)} aria-label={`Escuchar desde ${turn.time}: ${name}`}>
                    {body}
                  </button>
                ) : (
                  <div className="turn-static">{body}</div>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="meta player-empty">La transcripción aparecerá aquí cuando la minuta esté lista.</p>
      )}
    </div>
  )
}
