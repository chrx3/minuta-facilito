import { useEffect, useId, useRef, useState } from 'react'
import { Check, Copy, Download, ExternalLink, LoaderCircle, Pause, Share2, Volume2 } from 'lucide-react'
import { client, type Meeting, type Task } from '../lib/client'
import { AI_TARGETS, aiPrompt, minutaFileName, minutaMarkdown } from '../lib/minutaExport'
import type { Transcript } from './useMeetingPlayer'

type Props = { meeting: Meeting; projectName: string | null; decisions: string[]; tasks: Task[]; transcript: Transcript }

/** Listen to the minuta (Amazon Polly) and take it out of the app: copy, download, share or open it in another AI. */
export function MeetingActions(props: Props) {
  return (
    <div className="meeting-actions">
      <ListenButton meetingId={props.meeting.id} />
      <ShareMenu {...props} />
    </div>
  )
}

function ListenButton({ meetingId }: { meetingId: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle')
  const [error, setError] = useState('')
  const audio = useRef<HTMLAudioElement | null>(null)

  useEffect(
    () => () => {
      audio.current?.pause()
      if (audio.current?.src) URL.revokeObjectURL(audio.current.src)
    },
    [],
  )

  async function toggle() {
    setError('')
    if (audio.current) {
      if (audio.current.paused) await audio.current.play().catch(() => setError('No se pudo reproducir el audio.'))
      else audio.current.pause()
      return
    }
    setState('loading')
    try {
      const { data, errors } = await client.mutations.speakMeeting({ meetingId })
      if (!data?.ok || !data.audio) throw new Error(data?.error ?? errors?.[0]?.message ?? 'No se pudo generar el audio.')
      const bytes = Uint8Array.from(atob(data.audio), (c) => c.charCodeAt(0))
      const player = new Audio(URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' })))
      player.onplay = () => setState('playing')
      player.onpause = () => setState('paused')
      player.onended = () => setState('idle')
      audio.current = player
      await player.play()
    } catch (err) {
      setState('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const playing = state === 'playing'
  return (
    <span className="meeting-action-wrap">
      <button type="button" className="btn-secondary" onClick={() => void toggle()} disabled={state === 'loading'} aria-pressed={playing}>
        {state === 'loading' ? (
          <LoaderCircle className="icon spin" size={16} aria-hidden="true" />
        ) : playing ? (
          <Pause className="icon" size={16} aria-hidden="true" />
        ) : (
          <Volume2 className="icon" size={16} aria-hidden="true" />
        )}
        {state === 'loading' ? 'Preparando audio…' : playing ? 'Pausar' : state === 'paused' ? 'Seguir escuchando' : 'Escuchar minuta'}
      </button>
      {error && <span className="meeting-action-error" role="alert">{error}</span>}
    </span>
  )
}

function ShareMenu(props: Props) {
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState('')
  const wrap = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const canShare = typeof navigator.share === 'function'

  useEffect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(''), 2500)
    return () => clearTimeout(timer)
  }, [done])

  function finish(message: string) {
    setOpen(false)
    setDone(message)
    trigger.current?.focus()
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(minutaMarkdown(props))
      finish('Minuta copiada')
    } catch {
      finish('No se pudo copiar')
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([minutaMarkdown(props)], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = minutaFileName(props.meeting)
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    finish('Minuta descargada')
  }

  async function share() {
    try {
      await navigator.share({ title: props.meeting.title, text: minutaMarkdown(props, false) })
      finish('')
    } catch {
      // Closing the share sheet without choosing is not an error.
      setOpen(false)
    }
  }

  function openIn(url: string) {
    window.open(url, '_blank', 'noopener,noreferrer')
    finish('')
  }

  return (
    <span className="meeting-action-wrap" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="btn-secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
      >
        {done ? <Check className="icon" size={16} aria-hidden="true" /> : <Share2 className="icon" size={16} aria-hidden="true" />}
        {done || 'Compartir'}
      </button>
      {open && (
        <div className="menu meeting-share-menu" id={menuId} role="menu" aria-label="Compartir la minuta">
          <button type="button" className="menu-item" role="menuitem" onClick={() => void copy()}>
            <Copy className="icon" size={15} aria-hidden="true" />Copiar minuta
          </button>
          <button type="button" className="menu-item" role="menuitem" onClick={download}>
            <Download className="icon" size={15} aria-hidden="true" />Descargar (.md)
          </button>
          {canShare && (
            <button type="button" className="menu-item" role="menuitem" onClick={() => void share()}>
              <Share2 className="icon" size={15} aria-hidden="true" />Compartir…
            </button>
          )}
          <p className="menu-label" role="presentation">Abrir en otra IA</p>
          {AI_TARGETS.map((target) => (
            <button key={target.id} type="button" className="menu-item" role="menuitem" onClick={() => openIn(target.url(aiPrompt(props)))}>
              <ExternalLink className="icon" size={15} aria-hidden="true" />{target.label}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}
