import { useEffect, useState } from 'react'
import { client, TASK_COLUMNS, type Meeting, type Task } from '../lib/client'

type Transcript = {
  speakers?: { label: string; probableName: string | null }[]
  turns?: { time: string; speaker: string; text: string }[]
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return (value as T) ?? fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

export function MeetingView({ meetingId, onBack }: { meetingId: string; onBack: () => void }) {
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])

  useEffect(() => {
    const meetingSub = client.models.Meeting.observeQuery({ filter: { id: { eq: meetingId } } }).subscribe({
      next: ({ items }) => setMeeting(items[0] ?? null),
    })
    const taskSub = client.models.Task.observeQuery({ filter: { meetingId: { eq: meetingId } } }).subscribe({
      next: ({ items }) => setTasks([...items]),
    })
    return () => {
      meetingSub.unsubscribe()
      taskSub.unsubscribe()
    }
  }, [meetingId])

  if (!meeting) return <p className="empty">Cargando…</p>

  const transcript = parseJson<Transcript>(meeting.transcript, {})
  const speakerName = new Map((transcript.speakers ?? []).map((s) => [s.label, s.probableName ?? s.label]))
  const decisions = (meeting.decisions ?? []).filter(Boolean)

  return (
    <section className="meeting">
      <button className="link back" onClick={onBack}>← Volver al proyecto</button>
      <h2>{meeting.title}</h2>
      <p className="meta">
        {new Date(meeting.startedAt ?? meeting.createdAt).toLocaleString('es')}
        {meeting.durationSec ? ` · ${Math.round(meeting.durationSec / 60)} min` : ''}
      </p>

      {meeting.status === 'PROCESSING' && (
        <div className="card processing">⏳ Transcribiendo y redactando la minuta. Esta pantalla se actualiza sola.</div>
      )}
      {meeting.status === 'ERROR' && <div className="card error">{meeting.errorMessage ?? 'Hubo un error al procesar la reunión.'}</div>}

      {meeting.summary && (
        <div className="card">
          <h3>Resumen</h3>
          <p>{meeting.summary}</p>
        </div>
      )}

      {decisions.length > 0 && (
        <div className="card">
          <h3>Decisiones</h3>
          <ul>{decisions.map((d, i) => <li key={i}>{d}</li>)}</ul>
        </div>
      )}

      {tasks.length > 0 && (
        <div className="card">
          <h3>Tareas ({tasks.length})</h3>
          <ul className="task-list">
            {tasks.map((t) => (
              <li key={t.id}>
                <span className={`status status-${(t.status ?? 'TODO').toLowerCase()}`}>
                  {TASK_COLUMNS.find((c) => c.status === (t.status ?? 'TODO'))?.label}
                </span>
                <strong>{t.title}</strong>
                {t.assignee && <span className="meta"> · 👤 {t.assignee}</span>}
                {t.dueDate && <span className="meta"> · 📅 {t.dueDate}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(transcript.turns?.length ?? 0) > 0 && (
        <details className="card">
          <summary><h3>Transcripción</h3></summary>
          {transcript.turns!.map((turn, i) => (
            <p key={i} className="turn">
              <span className="meta">{turn.time}</span> <strong>{speakerName.get(turn.speaker) ?? turn.speaker}:</strong> {turn.text}
            </p>
          ))}
        </details>
      )}
    </section>
  )
}
