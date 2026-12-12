import { useEffect, useState } from 'react'
import { Bot } from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { TASK_COLUMNS } from '../lib/client'
import { EASE_OUT } from '../lib/motion'

// Illustrative sample cards. One of them walks across the board, the way an agent moves a task.
const STATIC_CARDS = [
  { title: 'Revisar contrato con legal', column: 0 },
  { title: 'Agendar demo con el cliente', column: 0 },
  { title: 'Preparar presupuesto del trimestre', column: 2 },
]
const MOVING_TITLE = 'Enviar propuesta a Acme'
const AGENT_NOTES = ['', 'Borrador listo para tu revisión', 'Enviada y confirmada']

export function HeroBoard() {
  const reduceMotion = useReducedMotion()
  const [stage, setStage] = useState(0)

  useEffect(() => {
    if (reduceMotion) return
    const timer = setInterval(() => setStage((s) => (s + 1) % 3), 2800)
    return () => clearInterval(timer)
  }, [reduceMotion])

  const current = reduceMotion ? 1 : stage

  return (
    <>
      <div className="hero-board" aria-hidden="true">
        <LayoutGroup id="hero-board">
          {TASK_COLUMNS.map((col, index) => (
            <div key={col.status} className="hero-col">
              <h4><span className={`status-dot status-${col.status.toLowerCase()}`} />{col.label}</h4>
              {STATIC_CARDS.filter((c) => c.column === index).map((c) => (
                <div key={c.title} className="hero-card">{c.title}</div>
              ))}
              {current === index && (
                <motion.div
                  layoutId="hero-moving"
                  className="hero-card is-moving"
                  transition={{ duration: 0.5, ease: EASE_OUT }}
                >
                  {MOVING_TITLE}
                  {AGENT_NOTES[current] && (
                    <motion.div
                      className="hero-note"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: 0.35, duration: 0.25 }}
                    >
                      <Bot className="icon" size={13} aria-hidden="true" />
                      <span><strong>Claude Code:</strong> {AGENT_NOTES[current]}</span>
                    </motion.div>
                  )}
                </motion.div>
              )}
            </div>
          ))}
        </LayoutGroup>
      </div>
      <p className="hero-caption" aria-hidden="true">Ejemplo: tu agente mueve una tarea y lo ves en vivo.</p>
    </>
  )
}
