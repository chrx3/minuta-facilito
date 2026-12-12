import { RotateCw, TriangleAlert } from 'lucide-react'
import { motion } from 'motion/react'
import { enter } from '../../lib/motion'

export function ErrorState({ title = 'No pudimos cargar esta información', message, onRetry }: {
  title?: string
  message?: string
  onRetry?: () => void
}) {
  return (
    <motion.div className="state is-error" role="alert" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: enter }}>
      <span className="state-icon"><TriangleAlert className="icon" aria-hidden="true" /></span>
      <h3>{title}</h3>
      <p>{message ?? 'Revisa tu conexión e inténtalo de nuevo.'}</p>
      {onRetry && (
        <div className="state-actions">
          <button className="btn-secondary" onClick={onRetry}><RotateCw className="icon" size={16} aria-hidden="true" />Reintentar</button>
        </div>
      )}
    </motion.div>
  )
}
