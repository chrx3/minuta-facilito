import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { ChatPanel } from './ChatPanel'

const CONVERSATION_KEY = 'minuta-chat-conversation'
const SUGGESTIONS = [
  '¿Qué tareas tengo pendientes y cuáles vencen pronto?',
  '¿Qué se decidió en mi última reunión?',
  '¿Qué tiene asignado cada persona?',
]

// Phones have no Shift+Enter, and the longer hint did not fit the box on a narrow screen.
const PLACEHOLDER = window.matchMedia('(hover: hover) and (pointer: fine)').matches
  ? 'Escribe o dicta tu pregunta… (Enter envía, Shift+Enter hace un salto de línea)'
  : 'Escribe o dicta tu pregunta…'

function currentConversation() {
  const saved = localStorage.getItem(CONVERSATION_KEY)
  if (saved) return saved
  const id = crypto.randomUUID()
  localStorage.setItem(CONVERSATION_KEY, id)
  return id
}

export function ChatView() {
  const [conversationId, setConversationId] = useState(currentConversation)

  function newConversation() {
    const id = crypto.randomUUID()
    localStorage.setItem(CONVERSATION_KEY, id)
    setConversationId(id)
  }

  return (
    <section className="chat">
      <ChatPanel
        key={conversationId}
        conversationId={conversationId}
        suggestions={SUGGESTIONS}
        placeholder={PLACEHOLDER}
        header={({ hasMessages, waiting }) => (
          <div className="page-head">
            <div>
              <h2>Asistente</h2>
              <p className="page-sub">Pregúntale a tus reuniones y a tu tablero. También puede crear, mover y comentar tareas.</p>
            </div>
            {hasMessages && (
              <button className="small" onClick={newConversation} disabled={waiting}>
                <RotateCcw className="icon" size={14} aria-hidden="true" />
                Nueva conversación
              </button>
            )}
          </div>
        )}
      />
    </section>
  )
}
