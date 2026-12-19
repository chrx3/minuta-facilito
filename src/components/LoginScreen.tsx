import { Authenticator } from '@aws-amplify/ui-react'
import { FileText, ListChecks, Mic } from 'lucide-react'
import { motion } from 'motion/react'
import { enter } from '../lib/motion'
import { BrandMark } from './ui/BrandMark'
import { HeroBoard } from './HeroBoard'

const FLOW = [
  { icon: Mic, label: 'Grabas o subes' },
  { icon: FileText, label: 'Recibes la minuta' },
  { icon: ListChecks, label: 'Apruebas las tareas' },
]

export function LoginScreen() {
  return (
    <main className="auth-page">
      <div className="auth-bg" aria-hidden="true" />
      <motion.section className="auth-hero" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: enter }}>
        <span className="auth-brand"><BrandMark size={32} />Minuta Facilito</span>
        <h1 className="auth-title">
          Graba o sube tu reunión. <span className="hl">Recibe la minuta y las tareas.</span>
        </h1>
        <ul className="auth-flow">
          {FLOW.map(({ icon: Icon, label }) => (
            <li key={label}><Icon className="icon" size={16} aria-hidden="true" />{label}</li>
          ))}
        </ul>
        <HeroBoard />
      </motion.section>

      <motion.section
        className="auth-card"
        aria-label="Acceso"
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0, transition: { ...enter, delay: 0.08 } }}
      >
        <Authenticator />
      </motion.section>
    </main>
  )
}
