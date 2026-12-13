import { useCallback, type Ref } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { Bot, Calendar, GripVertical, Sparkles } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { Task, TaskStatus } from '../lib/client'
import { dueInfo, initialOf, projectHue } from '../lib/format'
import { EASE_OUT } from '../lib/motion'
import { arrivalLabel, statusOf, type Arrival } from '../lib/tasks'
import { AgentNote } from './AgentNote'
import { MoveMenu } from './MoveMenu'
import { scheduleDelete } from '../lib/deletes'

function TaskBody({ task }: { task: Task }) {
  const due = task.dueDate ? dueInfo(task.dueDate, statusOf(task) === 'DONE') : null
  return (
    <>
      <h4 className="task-title">{task.title}</h4>
      {(task.assignee || due) && (
        <div className="task-meta">
          {task.assignee && (
            <span className="task-person" title={`Responsable: ${task.assignee}`}>
              <span className="mini-avatar" aria-hidden="true">{initialOf(task.assignee)}</span>
              <span className="task-person-name">{task.assignee}</span>
            </span>
          )}
          {due && (
            <span className={`due due-${due.tone}`} title={due.full}>
              <Calendar className="icon" size={13} aria-hidden="true" />
              {due.label}
            </span>
          )}
        </div>
      )}
      {task.lastNote && <AgentNote note={task.lastNote} agent={task.lastNoteBy} />}
    </>
  )
}

function ProjectChip({ name, projectId }: { name: string; projectId: string }) {
  return (
    <span className="project-chip" style={{ '--chip-hue': projectHue(projectId) } as React.CSSProperties}>
      <span className="project-dot" aria-hidden="true" />
      <span className="project-chip-name">{name}</span>
    </span>
  )
}

// Floating copy that follows the pointer while dragging.
export function TaskCardOverlay({ task, projectName }: { task: Task; projectName: string }) {
  return (
    <article className="task-card is-overlay">
      <div className="task-head">
        <ProjectChip name={projectName} projectId={task.projectId} />
        <GripVertical className="icon grip-static" size={16} aria-hidden="true" />
      </div>
      <TaskBody task={task} />
    </article>
  )
}

// Cards that make room for the dragged one slide with the same curve as the rest of the app.
const SORT_TRANSITION = { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

export function TaskCard({ task, projectName, arrival, landing, flight, sorting, delay, onMove, ref }: {
  task: Task
  projectName: string
  arrival?: Arrival
  // True while the drag overlay is still settling into this card's slot.
  landing: boolean
  // Shared-element flight between columns. Off right after a manual drop, where the overlay already travelled.
  flight: boolean
  // True while any card is being dragged: dnd-kit moves the cards, so motion must not animate layout on top of it.
  sorting: boolean
  delay: number
  onMove: (task: Task, status: TaskStatus) => void
  ref?: Ref<HTMLDivElement>
}) {
  const reduceMotion = useReducedMotion()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    attributes: { roleDescription: 'tarea arrastrable' },
    transition: reduceMotion ? null : SORT_TRANSITION,
    // The overlay already travels to the drop slot, so the card itself never animates after a drop.
    animateLayoutChanges: () => false,
  })
  // dnd-kit and AnimatePresence (popLayout) both need the DOM node.
  const combinedRef = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node)
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [setNodeRef, ref],
  )
  const status = statusOf(task)

  const classes = ['task-card']
  if (isDragging) classes.push('is-dragging')
  if (landing) classes.push('is-landing')
  if (arrival) classes.push('is-fresh')
  if (task.lastNoteBy) classes.push('has-agent')

  return (
    <div
      ref={combinedRef}
      style={{ transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined, transition }}
    >
      <motion.article
        className={classes.join(' ')}
        layout={sorting ? false : 'position'}
        layoutId={flight && !sorting ? task.id : undefined}
        initial={flight && !sorting ? { opacity: 0, scale: 0.96 } : false}
        animate={{ opacity: 1, scale: 1, transition: { duration: 0.22, ease: EASE_OUT, delay } }}
        exit={sorting ? undefined : { opacity: 0, scale: 0.97, transition: { duration: 0.12, ease: EASE_OUT } }}
        transition={{ layout: { duration: 0.32, ease: EASE_OUT } }}
        {...listeners}
      >
        <AnimatePresence>
          {arrival && (
            <motion.span
              key="arrival"
              className="arrival-tag"
              role="status"
              initial={{ opacity: 0, y: 6, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.25, ease: EASE_OUT, delay: 0.1 } }}
              exit={{ opacity: 0, y: -2, transition: { duration: 0.15 } }}
            >
              {arrival.by ? <Bot className="icon" size={13} aria-hidden="true" /> : <Sparkles className="icon" size={13} aria-hidden="true" />}
              {arrivalLabel(arrival)}
            </motion.span>
          )}
        </AnimatePresence>
        <div className="task-head">
          <ProjectChip name={projectName} projectId={task.projectId} />
          <div className="task-actions">
            <button
              ref={setActivatorNodeRef}
              className="icon-btn grip"
              aria-label={`Arrastrar «${task.title}»`}
              title="Arrastrar"
              {...attributes}
            >
              <GripVertical className="icon" size={16} aria-hidden="true" />
            </button>
            <MoveMenu
              title={task.title}
              current={status}
              onSelect={(next) => onMove(task, next)}
              onDelete={() => scheduleDelete({ id: task.id, kind: 'task', title: task.title })}
            />
          </div>
        </div>
        <TaskBody task={task} />
      </motion.article>
    </div>
  )
}
