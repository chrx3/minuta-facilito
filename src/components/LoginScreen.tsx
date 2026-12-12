import { useState } from 'react'
import { Authenticator } from '@aws-amplify/ui-react'
import { signIn } from 'aws-amplify/auth'
import { FileText, ListChecks, LoaderCircle, Mic, Bot, Sparkles } from 'lucide-react'
import { motion } from 'motion/react'
import { enter } from '../lib/motion'
import { BrandMark } from './ui/BrandMark'
import { HeroBoard } from './HeroBoard'

// Shared demo account so judges can try the app without signing up. Set at build time, never committed.
const DEMO_EMAIL = import.meta.env.VITE_DEMO_EMAIL as string | undefined
const DEMO_PASSWORD = import.meta.env.VITE_DEMO_PASSWORD as string | undefined

function DemoLogin() {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function enterDemo() {
    setLoading(true)
    setError(null)
    try {
      await signIn({ username: DEMO_EMAIL!, password: DEMO_PASSWORD! })
    } catch {
      setError('No pudimos entrar con la cuenta demo. Intenta de nuevo o crea tu cuenta.')
      setLoading(false)
    }
  }

  return (
    <div className="demo-login">
      <button className="btn-lg" onClick={enterDemo} disabled={loading}>
        {loading
          ? <><LoaderCircle className="icon spin" size={18} aria-hidden="true" />Entrando…</>
          : <><Sparkles className="icon" size={18} aria-hidden="true" />Entrar con la cuenta demo</>}
      </button>
      <p className="hint">Cuenta compartida con datos de prueba. Para tus propias reuniones, crea tu cuenta abajo.</p>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  )
}

const FLOW = [
  { icon: Mic, label: 'Grabas la reunión' },
  { icon: FileText, label: 'Recibes la minuta' },
  { icon: ListChecks, label: 'Las tareas llegan a tu tablero' },
  { icon: Bot, label: 'Tus agentes las avanzan' },
]

export function LoginScreen() {
  const hasDemo = Boolean(DEMO_EMAIL && DEMO_PASSWORD)
  return (
    <main className="auth-page">
      <div className="auth-bg" aria-hidden="true" />
      <motion.section className="auth-hero" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: enter }}>
        <span className="auth-brand"><BrandMark size={32} />Minuta Facilito</span>
        <h1 className="auth-title">
          Tus reuniones se convierten en tareas que tú y <span className="hl">tus agentes de IA</span> pueden seguir.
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
        {hasDemo && (
          <>
            <DemoLogin />
            <div className="auth-divider">o entra con tu cuenta</div>
          </>
        )}
        <Authenticator />
      </motion.section>
    </main>
  )
}
