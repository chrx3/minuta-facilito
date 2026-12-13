import { useEffect } from 'react'
import { AlertCircle, Trash2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { dismissDeleteNotice, resumePendingDeletes, undoDelete, usePendingDeletes } from '../lib/deletes'

/** "Reunión (o tarea) eliminada · Deshacer" while a delete waits, and a notice if it fails. Lives above every screen. */
export function DeleteToasts() {
  const pending = usePendingDeletes()
  useEffect(() => resumePendingDeletes(), [])
  return (
    <div className="undo-toasts" role="status" aria-live="polite">
      <AnimatePresence initial={false}>
        {pending.map((item) => (
          <motion.div
            key={item.id}
            layout
            className={`undo-toast${item.phase === 'failed' ? ' is-error' : ''}`}
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.22 } }}
            exit={{ opacity: 0, y: 6, transition: { duration: 0.15 } }}
          >
            {item.phase === 'failed'
              ? <AlertCircle className="icon" size={16} aria-hidden="true" />
              : <Trash2 className="icon" size={16} aria-hidden="true" />}
            <span className="undo-toast-text">
              {item.phase === 'failed'
                ? <>No pudimos eliminar <strong>«{item.title}»</strong>. Inténtalo de nuevo.</>
                : <>{item.kind === 'task' ? 'Tarea' : 'Reunión'} <strong>«{item.title}»</strong> eliminada</>}
            </span>
            {item.phase === 'waiting' && <button className="small undo-toast-action" onClick={() => undoDelete(item.id)}>Deshacer</button>}
            {item.phase === 'failed' && <button className="small undo-toast-action" onClick={() => dismissDeleteNotice(item.id)}>Cerrar</button>}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
