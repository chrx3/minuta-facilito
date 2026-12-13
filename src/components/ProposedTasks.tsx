import { useEffect, useRef, useState } from 'react'
import { ArrowRight, CalendarDays, CircleCheck, ClipboardCheck, ListChecks, LoaderCircle, Trash2, UserRound } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { client, type Task } from '../lib/client'
import { dueInfo } from '../lib/format'
import { itemVariants } from '../lib/motion'
import { isProposal, sortTasks, statusOf } from '../lib/tasks'
import { TaskStatusBadge } from './ui/StatusBadges'

type Field = 'title' | 'assignee' | 'dueDate'
type Draft = Record<Field, string>

function draftOf(task: Task): Draft {
  return { title: task.title, assignee: task.assignee ?? '', dueDate: task.dueDate ?? '' }
}

async function deleteWithActivity(taskId: string) {
  let nextToken: string | null = null
  do {
    const page: { data: { id: string }[]; nextToken?: string | null } = await client.models.Activity.list({
      filter: { taskId: { eq: taskId } },
      selectionSet: ['id'],
      nextToken,
    })
    await Promise.all(page.data.map((a) => client.models.Activity.delete({ id: a.id })))
    nextToken = page.nextToken ?? null
  } while (nextToken)
  const { errors } = await client.models.Task.delete({ id: taskId })
  if (errors?.length) throw new Error(errors[0].message)
}

/** One proposal, edited in place. Changes from the agent show up live unless the user is typing in that field. */
function ProposalRow({ task, checked, onCheck, onError }: {
  task: Task
  checked: boolean
  onCheck: (checked: boolean) => void
  onError: (message: string | null) => void
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(task))
  const [saving, setSaving] = useState(false)
  const [fresh, setFresh] = useState(false)
  const editing = useRef<Field | null>(null)
  const ownSaveAt = useRef(0)
  const lastUpdate = useRef(task.updatedAt)

  useEffect(() => {
    if (lastUpdate.current === task.updatedAt) return
    lastUpdate.current = task.updatedAt
    setDraft((current) => {
      const next = draftOf(task)
      return editing.current ? { ...next, [editing.current]: current[editing.current] } : next
    })
    // Someone else (the agent) changed it: flash the row for a moment.
    if (Date.now() - ownSaveAt.current > 4000) {
      setFresh(true)
      const timer = setTimeout(() => setFresh(false), 2400)
      return () => clearTimeout(timer)
    }
  }, [task])

  async function save(field: Field) {
    editing.current = null
    const value = draft[field].trim()
    const current = draftOf(task)[field]
    if (value === current) return
    if (field === 'title' && !value) {
      setDraft((d) => ({ ...d, title: task.title }))
      return
    }
    setSaving(true)
    onError(null)
    ownSaveAt.current = Date.now()
    try {
      const { errors } = await client.models.Task.update({ id: task.id, [field]: value || null })
      if (errors?.length) throw new Error(errors[0].message)
    } catch {
      setDraft((d) => ({ ...d, [field]: current }))
      onError(`No pudimos guardar «${task.title}». Inténtalo de nuevo.`)
    } finally {
      setSaving(false)
    }
  }

  const field = (name: Field) => ({
    value: draft[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [name]: e.target.value })),
    onFocus: () => {
      editing.current = name
    },
    onBlur: () => void save(name),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'Escape') {
        const input = e.currentTarget
        setDraft((d) => ({ ...d, [name]: draftOf(task)[name] }))
        editing.current = null
        requestAnimationFrame(() => input.blur())
      }
    },
  })

  return (
    <motion.li
      layout="position"
      variants={itemVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      className={`proposal${checked ? ' is-checked' : ''}${fresh ? ' is-fresh' : ''}`}
    >
      <input
        type="checkbox"
        className="proposal-check"
        checked={checked}
        onChange={(e) => onCheck(e.target.checked)}
        aria-label={`Seleccionar «${task.title}»`}
      />
      <div className="proposal-body">
        <input className="proposal-title" {...field('title')} maxLength={200} aria-label="Título de la tarea" />
        {task.details && <p className="proposal-details meta">{task.details}</p>}
        <div className="proposal-fields">
          <label className="proposal-field">
            <UserRound className="icon" size={14} aria-hidden="true" />
            <span className="visually-hidden">Responsable</span>
            <input {...field('assignee')} placeholder="Sin responsable" maxLength={100} />
          </label>
          <label className="proposal-field">
            <CalendarDays className="icon" size={14} aria-hidden="true" />
            <span className="visually-hidden">Fecha límite</span>
            <input type="date" {...field('dueDate')} />
          </label>
          {saving && <span className="meta proposal-saving"><LoaderCircle className="icon spin" size={13} aria-hidden="true" />Guardando…</span>}
          {fresh && !saving && <span className="proposal-fresh-label">Actualizada por el asistente</span>}
        </div>
      </div>
    </motion.li>
  )
}

/**
 * Review of the tasks a meeting proposed: edit them, then add the selected ones to the board or discard them.
 * Below, the tasks of this meeting that are already on the board.
 */
export function ProposedTasks({ meetingTitle, tasks, onOpenBoard }: {
  meetingTitle: string
  tasks: Task[]
  onOpenBoard: () => void
}) {
  // Unselected ids rather than selected ones, so proposals that arrive later (from the agent) start selected.
  const [unselected, setUnselected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<'approve' | 'discard' | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [approved, setApproved] = useState<number | null>(null)

  const proposals = sortTasks(tasks.filter(isProposal))
  const onBoard = sortTasks(tasks.filter((t) => !isProposal(t)))
  const selected = proposals.filter((t) => !unselected.has(t.id))
  const allChecked = proposals.length > 0 && selected.length === proposals.length

  function check(id: string, checked: boolean) {
    setUnselected((current) => {
      const next = new Set(current)
      if (checked) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function checkAll(checked: boolean) {
    setUnselected(checked ? new Set() : new Set(proposals.map((t) => t.id)))
  }

  async function approve() {
    if (selected.length === 0) return
    setBusy('approve')
    setError(null)
    setApproved(null)
    const now = Date.now()
    const results = await Promise.all(
      selected.map(async (task, i) => {
        try {
          // Joins the end of the Pendiente column, in the order shown here.
          const { errors } = await client.models.Task.update({ id: task.id, status: 'TODO', sortOrder: now + i })
          if (errors?.length) return false
          // The task is on the board already: a history entry that fails to save must not report the move as failed.
          await client.models.Activity.create({
            taskId: task.id,
            actorType: 'USER',
            actorName: 'Tú',
            action: `La agregó al tablero desde la reunión «${meetingTitle}»`,
          }).catch(() => undefined)
          return true
        } catch {
          return false
        }
      }),
    )
    setBusy(null)
    const ok = results.filter(Boolean).length
    if (ok) setApproved(ok)
    if (ok < results.length) setError('Algunas tareas no se pudieron agregar. Inténtalo de nuevo.')
  }

  async function discard() {
    if (selected.length === 0) return
    setBusy('discard')
    setError(null)
    setApproved(null)
    const results = await Promise.allSettled(selected.map((t) => deleteWithActivity(t.id)))
    setBusy(null)
    setConfirmDiscard(false)
    if (results.some((r) => r.status === 'rejected')) setError('Algunas propuestas no se pudieron descartar. Inténtalo de nuevo.')
  }

  const count = selected.length
  const plural = count === 1 ? '' : 's'

  return (
    <div className="card meeting-card proposals-card">
      <div className="proposals-head">
        <h3><ClipboardCheck className="icon" size={18} aria-hidden="true" />Tareas propuestas <span className="count num">{proposals.length}</span></h3>
        {proposals.length > 1 && (
          <label className="check-all meta">
            <input type="checkbox" checked={allChecked} onChange={(e) => checkAll(e.target.checked)} />
            Seleccionar todas
          </label>
        )}
      </div>

      {proposals.length > 0 ? (
        <>
          <p className="meta proposals-hint">Revisa y corrige lo que haga falta. Solo las que agregues llegarán a tu tablero.</p>
          <ul className="proposal-list">
            <AnimatePresence initial={false}>
              {proposals.map((task) => (
                <ProposalRow key={task.id} task={task} checked={!unselected.has(task.id)} onCheck={(c) => check(task.id, c)} onError={setError} />
              ))}
            </AnimatePresence>
          </ul>
          <div className="proposal-actions">
            {confirmDiscard ? (
              <>
                <span className="proposal-confirm">¿Descartar {count} propuesta{plural}? No se puede deshacer.</span>
                <button className="btn-danger-solid" onClick={discard} disabled={busy !== null}>
                  {busy === 'discard' && <LoaderCircle className="icon spin" size={16} aria-hidden="true" />}
                  Descartar
                </button>
                <button className="btn-ghost" onClick={() => setConfirmDiscard(false)} disabled={busy !== null}>Cancelar</button>
              </>
            ) : (
              <>
                <button onClick={approve} disabled={count === 0 || busy !== null}>
                  {busy === 'approve' ? <LoaderCircle className="icon spin" size={16} aria-hidden="true" /> : <ListChecks className="icon" size={16} aria-hidden="true" />}
                  {count === 0 ? 'Añadir al tablero' : `Añadir ${count} al tablero`}
                </button>
                <button className="btn-danger" onClick={() => setConfirmDiscard(true)} disabled={count === 0 || busy !== null}>
                  <Trash2 className="icon" size={16} aria-hidden="true" />
                  Descartar
                </button>
              </>
            )}
          </div>
        </>
      ) : (
        <p className="meta proposals-hint">
          {onBoard.length > 0 ? 'Revisaste todas las propuestas de esta reunión.' : 'Esta reunión no dejó tareas propuestas.'}
        </p>
      )}

      <AnimatePresence>
        {approved !== null && (
          <motion.p className="callout is-success" role="status" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <CircleCheck className="icon" size={16} aria-hidden="true" />
            <span>{approved === 1 ? 'La tarea llegó' : `${approved} tareas llegaron`} a tu tablero, en Pendiente.</span>
            <button className="link" onClick={onOpenBoard}>Ver tablero<ArrowRight className="icon" size={14} aria-hidden="true" /></button>
          </motion.p>
        )}
      </AnimatePresence>
      {error && <p className="error" role="alert">{error}</p>}

      {onBoard.length > 0 && (
        <div className="on-board">
          <h4 className="on-board-title">En tu tablero <span className="count num">{onBoard.length}</span></h4>
          <ul className="task-list">
            {onBoard.map((t) => {
              const due = t.dueDate ? dueInfo(t.dueDate, statusOf(t) === 'DONE') : null
              return (
                <li key={t.id}>
                  <TaskStatusBadge status={statusOf(t)} />
                  <strong className="task-list-title">{t.title}</strong>
                  {t.assignee && <span className="meta">{t.assignee}</span>}
                  {due && <span className={`due due-${due.tone}`} title={due.full}><CalendarDays className="icon" size={13} aria-hidden="true" />{due.label}</span>}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
