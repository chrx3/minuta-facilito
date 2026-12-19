import { useEffect } from 'react'
import { Authenticator } from '@aws-amplify/ui-react'
import { signInWithRedirect } from 'aws-amplify/auth'
import { Hub } from 'aws-amplify/utils'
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

// The first Google sign-in of someone who already had an email account links both (see the pre-sign-up trigger),
// and Cognito rejects that very attempt with this error; the second one enters the linked account.
const LINKED_ON_FIRST_TRY = /already found an entry for username/i
const RETRIED_KEY = 'minuta.googleLinkRetry'

function useRetryLinkedGoogleSignIn() {
  useEffect(
    () =>
      Hub.listen('auth', ({ payload }) => {
        if (payload.event !== 'signInWithRedirect_failure') return
        const message = String((payload.data as { error?: { message?: string } } | undefined)?.error?.message ?? '')
        if (!LINKED_ON_FIRST_TRY.test(message) || sessionStorage.getItem(RETRIED_KEY)) return
        sessionStorage.setItem(RETRIED_KEY, '1')
        void signInWithRedirect({ provider: 'Google' })
      }),
    [],
  )
}

export function LoginScreen() {
  useRetryLinkedGoogleSignIn()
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
