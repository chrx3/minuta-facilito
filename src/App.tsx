import { useState } from 'react'
import { Authenticator, useAuthenticator } from '@aws-amplify/ui-react'
import { signIn } from 'aws-amplify/auth'
import { ProjectsView } from './components/ProjectsView'
import { BoardView } from './components/BoardView'
import { ProjectView } from './components/ProjectView'
import { MeetingView } from './components/MeetingView'
import { AgentsView } from './components/AgentsView'
import { ChatView } from './components/ChatView'

type Route =
  | { name: 'board' }
  | { name: 'projects' }
  | { name: 'agents' }
  | { name: 'chat' }
  | { name: 'project'; projectId: string }
  | { name: 'meeting'; projectId: string; meetingId: string }

// Shared demo account so judges can try the app without signing up. Set at build time, never committed.
const DEMO_EMAIL = import.meta.env.VITE_DEMO_EMAIL as string | undefined
const DEMO_PASSWORD = import.meta.env.VITE_DEMO_PASSWORD as string | undefined

function DemoLogin() {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function enter() {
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
      <button onClick={enter} disabled={loading}>{loading ? 'Entrando…' : 'Entrar con la cuenta demo'}</button>
      <p className="hint">Cuenta compartida con datos de prueba. Para tus propias reuniones, crea tu cuenta abajo.</p>
      {error && <p className="error">{error}</p>}
    </div>
  )
}

export default function App() {
  const { authStatus, user, signOut } = useAuthenticator((ctx) => [ctx.authStatus, ctx.user])
  const [route, setRoute] = useState<Route>({ name: 'board' })

  if (authStatus !== 'authenticated') {
    return (
      <main className="auth">
        <h1 className="brand">Minuta Facilito</h1>
        <p className="tagline">Tus reuniones se convierten en tareas que tú y tus agentes de IA pueden seguir.</p>
        {DEMO_EMAIL && DEMO_PASSWORD && <DemoLogin />}
        <Authenticator />
      </main>
    )
  }

  const inProjects = route.name === 'projects' || route.name === 'project' || route.name === 'meeting'

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Minuta Facilito</span>
        <nav>
          <button className={route.name === 'board' ? 'active' : ''} onClick={() => setRoute({ name: 'board' })}>Mi tablero</button>
          <button className={inProjects ? 'active' : ''} onClick={() => setRoute({ name: 'projects' })}>Proyectos</button>
          <button className={route.name === 'chat' ? 'active' : ''} onClick={() => setRoute({ name: 'chat' })}>Asistente</button>
          <button className={route.name === 'agents' ? 'active' : ''} onClick={() => setRoute({ name: 'agents' })}>Agentes</button>
        </nav>
        <span className="user">
          {user?.signInDetails?.loginId}
          <button className="link" onClick={signOut}>Salir</button>
        </span>
      </header>
      <main className="content">
        {route.name === 'board' && <BoardView />}
        {route.name === 'chat' && <ChatView />}
        {route.name === 'agents' && <AgentsView />}
        {route.name === 'projects' && <ProjectsView onOpen={(projectId) => setRoute({ name: 'project', projectId })} />}
        {route.name === 'project' && (
          <ProjectView
            projectId={route.projectId}
            onBack={() => setRoute({ name: 'projects' })}
            onOpenMeeting={(meetingId) => setRoute({ name: 'meeting', projectId: route.projectId, meetingId })}
          />
        )}
        {route.name === 'meeting' && (
          <MeetingView meetingId={route.meetingId} onBack={() => setRoute({ name: 'project', projectId: route.projectId })} />
        )}
      </main>
    </div>
  )
}
