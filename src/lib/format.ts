// Small presentation helpers shared by the views. Pure functions, no data access.

// A calm set of hues for project chips. Skips teal (accent), violet (agents) and red (errors).
const PROJECT_HUES = [215, 250, 340, 45, 125]

export function projectHue(projectId: string) {
  let hash = 0
  for (const char of projectId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PROJECT_HUES[hash % PROJECT_HUES.length]
}

export type DueTone = 'overdue' | 'today' | 'upcoming' | 'done'

export type DueInfo = { label: string; tone: DueTone; full: string }

const DAY_MS = 86_400_000

// dueDate is an AWSDate (YYYY-MM-DD). Parse the parts so the day never shifts with the time zone.
export function dueInfo(dueDate: string, done: boolean, now = new Date()): DueInfo | null {
  const [year, month, day] = dueDate.split('-').map(Number)
  if (!year || !month || !day) return null
  const due = new Date(year, month - 1, day)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diff = Math.round((due.getTime() - today.getTime()) / DAY_MS)

  const short = due.toLocaleDateString('es', {
    day: 'numeric',
    month: 'short',
    ...(due.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  })
  const full = due.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' })

  if (done) return { label: short, tone: 'done', full: `Fecha límite: ${full}` }
  if (diff < 0) return { label: `Vencida · ${short}`, tone: 'overdue', full: `Vencida. Era para el ${full}` }
  if (diff === 0) return { label: 'Hoy', tone: 'today', full: `Vence hoy, ${full}` }
  if (diff === 1) return { label: 'Mañana', tone: 'upcoming', full: `Vence mañana, ${full}` }
  return { label: short, tone: 'upcoming', full: `Vence el ${full}` }
}

export function formatClock(totalSeconds: number) {
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0')
  const ss = String(totalSeconds % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

// "45 s", "2 min", "2 min 5 s": a stretch of time said in passing. The spaces do not break, so a number never loses its unit.
export function formatDuration(totalSeconds: number) {
  const seconds = Math.max(1, totalSeconds)
  if (seconds < 60) return `${seconds}\u00a0s`
  // Past an hour the seconds are noise: "5 h 49 min".
  if (seconds >= 3600) {
    const hours = Math.floor(seconds / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    return mins ? `${hours}\u00a0h\u00a0${mins}\u00a0min` : `${hours}\u00a0h`
  }
  const rest = seconds % 60
  const minutes = `${Math.floor(seconds / 60)}\u00a0min`
  return rest ? `${minutes}\u00a0${rest}\u00a0s` : minutes
}

export function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })
}

// Visible speaker label: stored/backend values stay 'Yo'/'Ellos'. In a transcript "Ellos" may be a call or an
// uploaded file, so it reads "Participantes"; only the recorder's level meter, always a call, says "Llamada".
export function speakerDisplayLabel(speaker: string) {
  if (speaker === 'Yo' || speaker === 'Tú') return 'Tú'
  if (speaker === 'Ellos' || speaker === 'Llamada' || speaker === 'Participantes') return 'Participantes'
  return speaker
}

export function initialOf(text?: string | null) {
  return (text?.trim()[0] ?? '?').toUpperCase()
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
]

// "hace 2 horas", "ayer"… in Spanish, for last-used timestamps.
export function relativeTime(iso: string, now = Date.now()) {
  const diff = new Date(iso).getTime() - now
  const formatter = new Intl.RelativeTimeFormat('es', { numeric: 'auto' })
  for (const [unit, ms] of RELATIVE_UNITS) {
    if (Math.abs(diff) >= ms) return formatter.format(Math.round(diff / ms), unit)
  }
  return 'hace un momento'
}
