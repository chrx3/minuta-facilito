import type { LucideIcon } from 'lucide-react'
import { motion } from 'motion/react'

export type NavItem = { key: string; label: string; icon: LucideIcon; active: boolean; go: () => void }

// The active pill slides between tabs (shared layoutId). Add a tab by adding one item in App.tsx.
export function AppNav({ items }: { items: NavItem[] }) {
  return (
    <nav className="nav" aria-label="Secciones">
      {items.map(({ key, label, icon: Icon, active, go }) => (
        <button key={key} className={active ? 'nav-item active' : 'nav-item'} onClick={go} aria-current={active ? 'page' : undefined}>
          {active && (
            <motion.span
              layoutId="nav-pill"
              className="nav-pill"
              transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
            />
          )}
          <Icon className="icon" size={17} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}
