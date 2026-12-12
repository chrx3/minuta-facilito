import type { LucideIcon } from 'lucide-react'
import { motion } from 'motion/react'
import { enter } from '../../lib/motion'

export function EmptyState({ icon: Icon, title, children, action }: {
  icon: LucideIcon
  title: string
  children?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <motion.div className="state" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: enter }}>
      <span className="state-icon"><Icon className="icon" aria-hidden="true" /></span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div className="state-actions">{action}</div>}
    </motion.div>
  )
}
