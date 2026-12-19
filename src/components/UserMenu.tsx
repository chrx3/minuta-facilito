import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Bot, ChevronDown, FolderKanban, LogOut, User } from 'lucide-react'
import { initialOf } from '../lib/format'

export function UserMenu({ email, onGoToProjects, onGoToAgents, onSignOut }: {
  email?: string | null
  onGoToProjects: () => void
  onGoToAgents: () => void
  onSignOut: () => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const firstItemRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    firstItemRef.current?.focus()
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function close(returnFocus = false) {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }

  function onMenuKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    const items = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-menu-item]') ?? [])
    if (!items.length) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    let next: HTMLElement
    if (event.key === 'Home') next = items[0]
    else if (event.key === 'End') next = items[items.length - 1]
    else if (event.key === 'ArrowDown') next = items[(index + 1) % items.length] ?? items[0]
    else next = items[(index - 1 + items.length) % items.length] ?? items[0]
    next.focus()
  }

  function go(action: () => void) {
    setOpen(false)
    action()
  }

  return (
    <div className="user-menu-wrap" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="avatar user-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={email ? `Cuenta: ${email}` : 'Cuenta'}
        onClick={() => setOpen((value) => !value)}
      >
        {email ? initialOf(email) : <User className="icon" size={16} aria-hidden="true" />}
        <ChevronDown className="icon user-menu-chevron" size={12} aria-hidden="true" />
      </button>
      {open && (
        <div className="user-menu" role="menu" aria-label="Cuenta" onKeyDown={onMenuKeyDown}>
          {email && <p className="user-menu-email" title={email}>{email}</p>}
          <button
            ref={firstItemRef}
            type="button"
            role="menuitem"
            data-menu-item
            className="user-menu-item"
            onClick={() => go(onGoToProjects)}
          >
            <FolderKanban className="icon" size={16} aria-hidden="true" />Proyectos
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="user-menu-item"
            onClick={() => go(onGoToAgents)}
          >
            <Bot className="icon" size={16} aria-hidden="true" />Conectar agentes de IA
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="user-menu-item user-menu-item-danger"
            onClick={() => go(onSignOut)}
          >
            <LogOut className="icon" size={16} aria-hidden="true" />Salir
          </button>
        </div>
      )}
    </div>
  )
}
