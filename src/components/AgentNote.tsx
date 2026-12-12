import { Bot, MessageSquareText } from 'lucide-react'

// A note left through MCP gets its own look: bot icon and the agent's name. People's notes stay neutral.
export function AgentNote({ note, agent }: { note: string; agent?: string | null }) {
  if (!agent) {
    return (
      <div className="human-note" title={note}>
        <MessageSquareText className="icon" size={14} aria-hidden="true" />
        <p>{note}</p>
      </div>
    )
  }
  return (
    <div className="agent-note" title={note}>
      <span className="agent-avatar"><Bot className="icon" size={13} aria-hidden="true" /></span>
      <div className="agent-note-body">
        <strong>{agent}</strong>
        <p>{note}</p>
      </div>
    </div>
  )
}
