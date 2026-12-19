import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'
import { getUrl, list } from 'aws-amplify/storage'
import type { Track } from '../lib/audio'
import { speakerDisplayLabel } from '../lib/format'

export type Transcript = {
  speakers?: { label: string; probableName: string | null }[]
  turns?: { time: string; speaker: string; text: string }[]
  /** A long meeting: the turns are the automatic transcription as it came, by track, not rewritten for the minuta. */
  raw?: boolean
  /** Too long to keep in the meeting: the turns come from its TranscriptSegments. */
  fromSegments?: boolean
}

/** The raw transcript from the meeting's segments, as summarize-meeting writes it for long meetings. */
export function segmentTurns(segments: { startMs: number; track?: Track | null; text?: string | null; status?: string | null }[]) {
  return segments
    .filter((s) => s.status === 'DONE' && s.text)
    .sort((a, b) => a.startMs - b.startMs || (a.track ?? '').localeCompare(b.track ?? ''))
    .map((s) => {
      const seconds = Math.floor(s.startMs / 1000)
      const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
      return { time, speaker: s.track === 'mic' ? 'Tú' : 'Participantes', text: s.text! }
    })
}

type Block = { path: string; startMs: number; endMs: number; track: Track }

// 16 kHz, 16-bit mono WAV written by the recorder: 32 bytes per millisecond after the 44-byte header.
const BYTES_PER_MS = 32
export const AUDIO_RETENTION_DAYS = 7

function parseBlocks(items: { path: string; size?: number }[]): Block[] {
  return items
    .flatMap((item) => {
      // Recorded blocks ({startMs}-{track}.wav) or blocks cut from an uploaded file (parts/{startMs}.wav).
      const match = item.path.match(/\/(\d+)-(mic|sys)\.wav$/) ?? item.path.match(/\/parts\/(\d+)()\.wav$/)
      if (!match || !item.size) return []
      const startMs = Number(match[1])
      const track = (match[2] || 'sys') as Track
      return [{ path: item.path, startMs, endMs: startMs + Math.max(0, item.size - 44) / BYTES_PER_MS, track }]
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
 * All playback state for the meeting recording, shared by the sticky player bar and the transcript
 * (which now live in different places of the layout): the chained blocks, position, seek and the
 * turn currently being heard. The timeline is the recording's own clock (the silences between
 * blocks are skipped), the same clock the transcript times use.
 */
export function useMeetingPlayer({ meetingId, meetingDate, transcript, status }: {
  meetingId: string
  meetingDate: string
  transcript: Transcript
  /** The meeting status: the audio is listed again when it changes (a page opened while recording has none yet). */
  status?: string | null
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
  }, [meetingId, meetingDate, attempt, status])

  const speakerName = useMemo(
    () => new Map((transcript.speakers ?? []).map((s) => [s.label, speakerDisplayLabel(s.probableName ?? s.label)])),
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

  function onPlay() {
    setPlaying(true)
  }

  function onPause() {
    setPlaying(false)
  }

  function onTimeUpdate(e: React.SyntheticEvent<HTMLAudioElement>) {
    const block = blocks[blockIndex]
    if (block) setPositionMs(block.startMs + e.currentTarget.currentTime * 1000)
  }

  const currentTrack = started ? blocks[blockIndex]?.track : undefined

  function retryLoad() {
    setAudioState('loading')
    setAttempt((n) => n + 1)
  }

  return {
    audioState, audioRef, turnsRef, turns, speakerName, totalMs, hasAudio, activeTurn,
    positionMs, playing, playError, currentTrack, seek, toggle, onEnded, onPlay, onPause, onTimeUpdate, retryLoad,
  }
}

export type MeetingPlayerState = ReturnType<typeof useMeetingPlayer>
