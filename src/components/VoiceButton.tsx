import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Mic, Square, X } from 'lucide-react'
import { fetchAuthSession } from 'aws-amplify/auth'
import { uploadData } from 'aws-amplify/storage'
import { client } from '../lib/client'
import { MAX_VOICE_SECONDS, VoiceRecorder, voicePath } from '../lib/audio'
import { formatClock } from '../lib/format'

type Phase = 'idle' | 'starting' | 'recording' | 'transcribing'

const SKIPPED = {
  short: 'La grabación fue muy corta. Mantén el micrófono abierto mientras hablas.',
  silent: 'No escuchamos voz. Revisa tu micrófono e inténtalo de nuevo.',
}

async function transcribe(wav: Blob) {
  const session = await fetchAuthSession()
  const sub = session.tokens?.accessToken.payload.sub
  if (!session.identityId || !sub) throw new Error('No autenticado')
  const path = voicePath(session.identityId, crypto.randomUUID())
  // The backend only transcribes clips tagged with the caller's sub, and deletes them afterwards.
  await uploadData({ path, data: wav, options: { contentType: 'audio/wav', metadata: { sub } } }).result
  const { data, errors } = await client.mutations.transcribeVoice({ path })
  if (errors || !data) throw new Error(errors?.[0]?.message)
  if (!data.ok || !data.text) return { error: data.error ?? 'No pudimos transcribir la nota de voz.' }
  return { text: data.text }
}

/** Dictation for the chat box: records up to a minute and hands back the transcribed text to review before sending. */
export function VoiceButton({ onText, onError, disabled }: {
  onText: (text: string) => void
  onError: (message: string | null) => void
  disabled?: boolean
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [seconds, setSeconds] = useState(0)
  const [level, setLevel] = useState(0)
  const recorder = useRef<VoiceRecorder | null>(null)

  useEffect(() => () => void recorder.current?.stop(false), [])

  async function start() {
    onError(null)
    setPhase('starting')
    const next = new VoiceRecorder((peak) => setLevel((current) => Math.max(peak, current * 0.85)))
    try {
      await next.start()
    } catch {
      await next.stop(false)
      setPhase('idle')
      onError('No pudimos usar el micrófono. Revisa el permiso del navegador.')
      return
    }
    recorder.current = next
    setSeconds(0)
    setPhase('recording')
  }

  async function finish(keep: boolean) {
    const current = recorder.current
    recorder.current = null
    if (!current) return
    setLevel(0)
    if (!keep) {
      await current.stop(false)
      setPhase('idle')
      return
    }
    setPhase('transcribing')
    const clip = await current.stop()
    if (!clip || !clip.ok) {
      setPhase('idle')
      if (clip) onError(SKIPPED[clip.reason])
      return
    }
    try {
      const result = await transcribe(clip.wav)
      if ('text' in result && result.text) onText(result.text)
      else onError(result.error ?? null)
    } catch {
      onError('No pudimos transcribir la nota de voz. Revisa tu conexión e inténtalo de nuevo.')
    }
    setPhase('idle')
  }

  // Elapsed time, and the automatic stop at the limit.
  const finishRef = useRef(finish)
  useEffect(() => {
    finishRef.current = finish
  })
  useEffect(() => {
    if (phase !== 'recording') return
    const timer = setInterval(() => {
      const elapsed = Math.floor(recorder.current?.seconds ?? 0)
      setSeconds(elapsed)
      if (elapsed >= MAX_VOICE_SECONDS) void finishRef.current(true)
    }, 250)
    return () => clearInterval(timer)
  }, [phase])

  if (phase === 'recording') {
    return (
      <div className="voice-live" role="group" aria-label="Grabando nota de voz">
        <button type="button" className="icon-btn" onClick={() => finish(false)} aria-label="Descartar grabación" title="Descartar">
          <X className="icon" size={16} aria-hidden="true" />
        </button>
        <span className="voice-dot" aria-hidden="true" style={{ transform: `scale(${1 + Math.min(level * 4, 0.8)})` }} />
        <span className="voice-time num" aria-live="off">{formatClock(seconds)}<span className="meta"> / {formatClock(MAX_VOICE_SECONDS)}</span></span>
        <button type="button" className="voice-stop" onClick={() => finish(true)} aria-label="Terminar y transcribir" title="Terminar y transcribir">
          <Square className="icon" size={14} aria-hidden="true" fill="currentColor" />
        </button>
      </div>
    )
  }

  const busy = phase === 'starting' || phase === 'transcribing'
  return (
    <button
      type="button"
      className="icon-btn voice-btn"
      onClick={start}
      disabled={disabled || busy}
      aria-label={phase === 'transcribing' ? 'Transcribiendo nota de voz' : 'Dictar mensaje'}
      title={phase === 'transcribing' ? 'Transcribiendo…' : `Dictar (hasta ${MAX_VOICE_SECONDS} s)`}
    >
      {busy ? <LoaderCircle className="icon spin" size={18} aria-hidden="true" /> : <Mic className="icon" size={18} aria-hidden="true" />}
    </button>
  )
}
