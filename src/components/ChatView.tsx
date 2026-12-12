import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { client, type ChatMessage } from '../lib/client'
import { Markdown } from '../lib/markdown'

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
      setError(data?.error ?? 'No pudimos enviar el mensaje')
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
      <div className="section-head">
        <h2>Asistente</h2>
        {messages.length > 0 && (
          <button className="small" onClick={newConversation} disabled={waiting}>Nueva conversación</button>
        )}
      </div>

      <div className="chat-log" aria-live="polite">
        {messages.length === 0 && (
          <div className="chat-empty">
            <p>Pregúntale a tus reuniones y a tu tablero. También puedo crear tareas, moverlas o dejarles notas.</p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="small" onClick={() => send(s)} disabled={sending}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`bubble ${m.role === 'USER' ? 'from-user' : 'from-assistant'} ${m.status === 'ERROR' ? 'failed' : ''}`}>
            {m.role === 'ASSISTANT' && (m.steps ?? []).length > 0 && (
              <ul className="steps">
                {(m.steps ?? []).map((step, i) => <li key={i}>{step}</li>)}
              </ul>
            )}
            {m.status === 'PENDING' ? (
              <span className="thinking">Pensando…</span>
            ) : m.role === 'ASSISTANT' ? (
              <Markdown text={m.content ?? ''} />
            ) : (
              <p>{m.content}</p>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form className="chat-input" onSubmit={onSubmit}>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Escribe tu pregunta… (Enter para enviar, Shift+Enter para salto de línea)"
          maxLength={2000}
          rows={2}
          disabled={waiting}
        />
        <button type="submit" disabled={sending || waiting || !text.trim()}>Enviar</button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  )
}
