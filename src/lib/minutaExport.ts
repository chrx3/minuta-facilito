import type { Meeting, Task } from './client'
import { speakerDisplayLabel } from './format'
import type { Transcript } from '../components/useMeetingPlayer'

type MinutaInput = {
  meeting: Meeting
  projectName: string | null
  decisions: string[]
  tasks: Task[]
  transcript: Transcript
}

const STATUS: Record<string, string> = { PROPOSED: 'Propuesta', TODO: 'Pendiente', IN_PROGRESS: 'En progreso', DONE: 'Hecha' }

function day(date: string) {
  return new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`))
}

/** The minuta as Markdown, ready to paste in a document, a chat or another AI. */
export function minutaMarkdown({ meeting, projectName, decisions, tasks, transcript }: MinutaInput, withTranscript = true) {
  const date = new Date(meeting.startedAt ?? meeting.createdAt).toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' })
  const lines = [`# ${meeting.title}`, '', [projectName && `**Proyecto:** ${projectName}`, `**Fecha:** ${date}`].filter(Boolean).join(' · ')]

  if (meeting.summary) lines.push('', '## Resumen', '', meeting.summary)
  if (decisions.length) lines.push('', '## Decisiones', '', ...decisions.map((d) => `- ${d}`))
  if (tasks.length) {
    lines.push('', '## Tareas', '')
    for (const task of tasks) {
      const extra = [task.assignee && `responsable: ${task.assignee}`, task.dueDate && `para el ${day(task.dueDate)}`, task.status && STATUS[task.status]]
        .filter(Boolean)
        .join(' · ')
      lines.push(`- [${task.status === 'DONE' ? 'x' : ' '}] ${task.title}${extra ? ` (${extra})` : ''}`)
    }
  }

  const turns = transcript.turns ?? []
  if (withTranscript && turns.length) {
    const names = new Map((transcript.speakers ?? []).map((s) => [s.label, speakerDisplayLabel(s.probableName ?? s.label)]))
    lines.push('', '## Transcripción', '', ...turns.map((t) => `**${speakerDisplayLabel(names.get(t.speaker) ?? t.speaker)}** (${t.time}): ${t.text}`))
  }
  lines.push('', '---', '_Minuta generada con Minuta Facilito._')
  return lines.join('\n')
}

export function minutaFileName(meeting: Meeting) {
  const slug = meeting.title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
  return `minuta-${slug || meeting.id}.md`
}

// A link carries the prompt in its URL, and long URLs get cut: the transcript goes only if it fits.
const MAX_PROMPT_CHARS = 4000

const AI_INTRO =
  'Te comparto la minuta de una reunión. Léela y luego ayúdame con lo que te pida: por ejemplo, redactar un correo de seguimiento para los participantes o detectar riesgos y pendientes.'

export function aiPrompt(input: MinutaInput) {
  const full = `${AI_INTRO}\n\n${minutaMarkdown(input)}`
  if (full.length <= MAX_PROMPT_CHARS) return full
  const short = `${AI_INTRO}\n\n${minutaMarkdown(input, false)}`
  return short.length <= MAX_PROMPT_CHARS ? short : `${short.slice(0, MAX_PROMPT_CHARS - 60)}\n\n(Minuta recortada por largo.)`
}

export const AI_TARGETS = [
  { id: 'chatgpt', label: 'ChatGPT', url: (prompt: string) => `https://chatgpt.com/?q=${encodeURIComponent(prompt)}` },
  { id: 'claude', label: 'Claude', url: (prompt: string) => `https://claude.ai/new?q=${encodeURIComponent(prompt)}` },
] as const
