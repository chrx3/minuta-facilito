import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, Check, LoaderCircle, Sparkles } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { client, type ChatMessage } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import { Markdown } from '../lib/markdown'
import { itemVariants } from '../lib/motion'
import { VoiceButton } from './VoiceButton'

export type ChatState = { hasMessages: boolean; waiting: boolean }

// The assistant answers within two minutes or marks its reply as failed. A reply still pending after this was lost,
// and must not keep the conversation waiting forever.
const REPLY_TIMEOUT_MS = 3 * 60_000
const SEND_FAILED = 'No pudimos enviar el mensaje. Revisa tu conexión e inténtalo de nuevo.'

/**
 * A conversation with the assistant: the live message log, suggestions while it is empty, and the input with dictation.
 * `meetingId` tells the agent which meeting the user is looking at. `contained` keeps the log scrolling inside the panel.
 * Give it a `key` per conversation so switching conversations starts from a clean state.
 */
export function ChatPanel({ conversationId, meetingId, suggestions, placeholder, contained = false, header }: {
  conversationId: string
  meetingId?: string
  suggestions: string[]
  placeholder: string
  contained?: boolean
  header?: (state: ChatState) => ReactNode
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const logRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const sub = subscribeSafely(() => client.models.ChatMessage.observeQuery({ filter: { conversationId: { eq: conversationId } } }), {
      next: ({ items }) => setMessages([...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt))),
      error: () => setError('No pudimos cargar la conversación. Revisa tu conexión y vuelve a abrir esta pantalla.'),
    })
    return () => sub.unsubscribe()
  }, [conversationId])

  useEffect(() => {
    if (contained) {
      const log = logRef.current
      if (log) log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' })
    } else {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [messages, contained])

  const isLost = (m: ChatMessage) => m.status === 'PENDING' && now - Date.parse(m.createdAt) > REPLY_TIMEOUT_MS
  const waiting = messages.some((m) => m.status === 'PENDING' && !isLost(m))

  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [waiting])

  async function send(question: string) {
    const trimmed = question.trim()
    if (!trimmed || sending || waiting) return
    setSending(true)
    setError(null)
    try {
      const { data, errors } = await client.mutations.sendChatMessage({
        conversationId,
        text: trimmed,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        meetingId,
      })
      if (errors || !data?.ok) setError(data?.error ?? SEND_FAILED)
      else setText('')
    } catch {
      setError(SEND_FAILED)
    } finally {
      setSending(false)
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    send(text)
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send(text)
    }
  }

  // Dictated text lands in the box to be reviewed, never sent on its own.
  function addDictation(dictated: string) {
    setText((current) => (current.trim() ? `${current.trimEnd()} ${dictated}` : dictated))
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }

  return (
    <>
      {header?.({ hasMessages: messages.length > 0, waiting })}
      <div className="chat-log" ref={logRef} aria-live="polite">
        {messages.length === 0 && (
          <div className="chat-empty">
            <span className="chat-empty-icon" aria-hidden="true"><Sparkles className="icon" size={22} /></span>
            <p>Prueba con una de estas preguntas:</p>
            <div className="suggestions">
              {suggestions.map((s) => (
                <button key={s} className="small" onClick={() => send(s)} disabled={sending}>{s}</button>
              ))}
            </div>
          </div>
        )}
        <AnimatePresence initial={false}>
          {messages.map((m) => {
            const lost = isLost(m)
            const pending = m.status === 'PENDING' && !lost
            return (
            <motion.div
              key={m.id}
              layout="position"
              variants={itemVariants}
              initial="initial"
              animate="animate"
              className={`bubble ${m.role === 'USER' ? 'from-user' : 'from-assistant'}${m.status === 'ERROR' || lost ? ' failed' : ''}`}
            >
              {m.role === 'ASSISTANT' && (m.steps ?? []).length > 0 && (
                <ul className="steps">
                  {(m.steps ?? []).map((step, i) => (
                    <li key={i}>
                      {pending && i === (m.steps ?? []).length - 1 ? (
                        <LoaderCircle className="icon spin" size={13} aria-hidden="true" />
                      ) : (
                        <Check className="icon" size={13} aria-hidden="true" />
                      )}
                      {step}
                    </li>
                  ))}
                </ul>
              )}
              {lost ? (
                <p>No pude responder esta vez. Vuelve a enviar tu pregunta.</p>
              ) : pending ? (
                (m.steps ?? []).length === 0 && <span className="thinking"><LoaderCircle className="icon spin" size={14} aria-hidden="true" />Pensando…</span>
              ) : m.role === 'ASSISTANT' ? (
                <Markdown text={m.content ?? ''} />
              ) : (
                <p>{m.content}</p>
              )}
            </motion.div>
            )
          })}
        </AnimatePresence>
        <div ref={endRef} />
      </div>

      <div className="chat-dock">
        <form className="chat-input" onSubmit={onSubmit}>
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label="Mensaje para el asistente"
            maxLength={2000}
            rows={2}
            disabled={waiting}
          />
          <VoiceButton onText={addDictation} onError={setError} disabled={sending} />
          <button type="submit" className="chat-send" disabled={sending || waiting || !text.trim()} aria-label="Enviar">
            <ArrowUp className="icon" size={18} aria-hidden="true" />
          </button>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </>
  )
}
