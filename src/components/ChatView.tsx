import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ArrowUp, Check, LoaderCircle, RotateCcw, Sparkles } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { client, type ChatMessage } from '../lib/client'
import { Markdown } from '../lib/markdown'
import { itemVariants } from '../lib/motion'

const CONVERSATION_KEY = 'minuta-chat-conversation'
const SUGGESTIONS = [
  '¿Qué tareas tengo pendientes y cuáles vencen pronto?',
  '¿Qué se decidió en mi última reunión?',
  '¿Qué tiene asignado cada persona?',
]

function currentConversation() {
  const saved = localStorage.getItem(CONVERSATION_KEY)
  if (saved) return saved
  const id = crypto.randomUUID()
  localStorage.setItem(CONVERSATION_KEY, id)
  return id
}

export function ChatView() {
  const [conversationId, setConversationId] = useState(currentConversation)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const sub = client.models.ChatMessage.observeQuery({ filter: { conversationId: { eq: conversationId } } }).subscribe({
      next: ({ items }) => setMessages([...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt))),
    })
    return () => sub.unsubscribe()
  }, [conversationId])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  const waiting = messages.some((m) => m.status === 'PENDING')

  async function send(question: string) {
    const trimmed = question.trim()
    if (!trimmed || sending || waiting) return
    setSending(true)
    setError(null)
    const { data, errors } = await client.mutations.sendChatMessage({
      conversationId,
      text: trimmed,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
    setSending(false)
    if (errors || !data?.ok) {
      setError(data?.error ?? 'No pudimos enviar el mensaje. Revisa tu conexión e inténtalo de nuevo.')
      return
    }
    setText('')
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

  function newConversation() {
    const id = crypto.randomUUID()
    localStorage.setItem(CONVERSATION_KEY, id)
    setConversationId(id)
    setMessages([])
    setError(null)
  }

  return (
    <section className="chat">
      <div className="page-head">
        <div>
          <h2>Asistente</h2>
          <p className="page-sub">Pregúntale a tus reuniones y a tu tablero. También puede crear, mover y comentar tareas.</p>
        </div>
        {messages.length > 0 && (
          <button className="small" onClick={newConversation} disabled={waiting}>
            <RotateCcw className="icon" size={14} aria-hidden="true" />
            Nueva conversación
          </button>
        )}
      </div>

      <div className="chat-log" aria-live="polite">
        {messages.length === 0 && (
          <div className="chat-empty">
            <span className="chat-empty-icon" aria-hidden="true"><Sparkles className="icon" size={22} /></span>
            <p>Prueba con una de estas preguntas:</p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="small" onClick={() => send(s)} disabled={sending}>{s}</button>
              ))}
            </div>
          </div>
        )}
        <AnimatePresence initial={false}>
          {messages.map((m) => (
            <motion.div
              key={m.id}
              layout="position"
              variants={itemVariants}
              initial="initial"
              animate="animate"
              className={`bubble ${m.role === 'USER' ? 'from-user' : 'from-assistant'}${m.status === 'ERROR' ? ' failed' : ''}`}
            >
              {m.role === 'ASSISTANT' && (m.steps ?? []).length > 0 && (
                <ul className="steps">
                  {(m.steps ?? []).map((step, i) => (
                    <li key={i}>
                      {m.status === 'PENDING' && i === (m.steps ?? []).length - 1 ? (
                        <LoaderCircle className="icon spin" size={13} aria-hidden="true" />
                      ) : (
                        <Check className="icon" size={13} aria-hidden="true" />
                      )}
                      {step}
                    </li>
                  ))}
                </ul>
              )}
              {m.status === 'PENDING' ? (
                (m.steps ?? []).length === 0 && <span className="thinking"><LoaderCircle className="icon spin" size={14} aria-hidden="true" />Pensando…</span>
              ) : m.role === 'ASSISTANT' ? (
                <Markdown text={m.content ?? ''} />
              ) : (
                <p>{m.content}</p>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
        <div ref={endRef} />
      </div>

      <div className="chat-dock">
        <form className="chat-input" onSubmit={onSubmit}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Escribe tu pregunta… (Enter envía, Shift+Enter hace un salto de línea)"
            aria-label="Mensaje para el asistente"
            maxLength={2000}
            rows={2}
            disabled={waiting}
          />
          <button type="submit" className="chat-send" disabled={sending || waiting || !text.trim()} aria-label="Enviar">
            <ArrowUp className="icon" size={18} aria-hidden="true" />
          </button>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </section>
  )
}
