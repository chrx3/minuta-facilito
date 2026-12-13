import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRightLeft, Check, Trash2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { TASK_COLUMNS, type TaskStatus } from '../lib/client'
import { EASE_OUT } from '../lib/motion'

type Position = { top?: number; bottom?: number; right: number }

// Accessible alternative to dragging: a small menu to send the task to another column, or delete it.
// Rendered in a portal so neither the card's transforms nor the column's overflow can clip it.
export function MoveMenu({ title, current, onSelect, onDelete }: {
  title: string
  current: TaskStatus
  onSelect: (status: TaskStatus) => void
  onDelete?: () => void
}) {
  const [position, setPosition] = useState<Position | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const open = position !== null

  // Keep the card's drag sensors from treating menu clicks as the start of a drag.
  const stop = (e: SyntheticEvent) => e.stopPropagation()

  function close(returnFocus = true) {
    setPosition(null)
    if (returnFocus) trigger.current?.focus()
  }

  function toggle() {
    if (open) return close(false)
    const rect = trigger.current!.getBoundingClientRect()
    const right = window.innerWidth - rect.right
    // Open upward when there is not enough room below.
    setPosition(window.innerHeight - rect.bottom < 170 ? { bottom: window.innerHeight - rect.top + 6, right } : { top: rect.bottom + 6, right })
  }

  useEffect(() => {
    if (!open) return
    const menu = panel.current
    ;(menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>('[role="menuitemradio"]'))?.focus()
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!panel.current?.contains(target) && !trigger.current?.contains(target)) setPosition(null)
    }
    const dismiss = () => setPosition(null)
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [open])

  function onKeyDown(e: React.KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') return close()
    if (e.key === 'Tab') return close(false)
    const items = Array.from(panel.current!.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]'))
    const index = items.indexOf(document.activeElement as HTMLElement)
    const keyMove: Record<string, number> = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }
    if (e.key in keyMove) {
      e.preventDefault()
      items[keyMove[e.key]].focus()
    }
  }

  return (
    <>
      <button
        ref={trigger}
        className="icon-btn move-trigger"
        aria-label={onDelete ? `Mover o eliminar «${title}»` : `Mover «${title}» a otra columna`}
        title={onDelete ? 'Mover o eliminar' : 'Mover a…'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
        onPointerDown={stop}
        onMouseDown={stop}
        onTouchStart={stop}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <ArrowRightLeft className="icon" size={16} aria-hidden="true" />
      </button>
      {createPortal(
        <AnimatePresence>
          {position && (
            <motion.div
              key="menu"
              id={menuId}
              ref={panel}
              role="menu"
              aria-label="Mover a"
              className="menu"
              style={{ ...position, transformOrigin: position.top === undefined ? 'bottom right' : 'top right' }}
              initial={{ opacity: 0, scale: 0.96, y: position.top === undefined ? 4 : -4 }}
              animate={{ opacity: 1, scale: 1, y: 0, transition: { duration: 0.18, ease: EASE_OUT } }}
              exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: EASE_OUT } }}
              onKeyDown={onKeyDown}
              onPointerDown={stop}
              onMouseDown={stop}
              onTouchStart={stop}
            >
              <p className="menu-label">Mover a</p>
              {TASK_COLUMNS.map((col) => (
                <button
                  key={col.status}
                  role="menuitemradio"
                  aria-checked={col.status === current}
                  className="menu-item"
                  onClick={() => {
                    if (col.status !== current) onSelect(col.status)
                    close()
                  }}
                >
                  <span className={`status-dot status-${col.status.toLowerCase()}`} />
                  <span className="menu-item-label">{col.label}</span>
                  {col.status === current && <Check className="icon" size={15} aria-hidden="true" />}
                </button>
              ))}
              {onDelete && (
                <>
                  <div className="menu-separator" role="separator" />
                  <button
                    role="menuitem"
                    className="menu-item menu-item-danger"
                    onClick={() => {
                      close(false)
                      onDelete()
                    }}
                  >
                    <Trash2 className="icon" size={15} aria-hidden="true" />
                    <span className="menu-item-label">Eliminar tarea</span>
                  </button>
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  )
}
