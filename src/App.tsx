import { useState } from 'react'
import { Authenticator, useAuthenticator } from '@aws-amplify/ui-react'
import { ProjectsView } from './components/ProjectsView'
import { BoardView } from './components/BoardView'

type View = 'board' | 'projects'

export default function App() {
  const { authStatus, user, signOut } = useAuthenticator((ctx) => [ctx.authStatus, ctx.user])
  const [view, setView] = useState<View>('board')

  if (authStatus !== 'authenticated') {
    return (
      <main className="auth">
        <h1 className="brand">Minuta Facilito</h1>
        <p className="tagline">Tus reuniones se convierten en tareas que tú y tus agentes de IA pueden seguir.</p>
        <Authenticator />
      </main>
    )
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Minuta Facilito</span>
        <nav>
          <button className={view === 'board' ? 'active' : ''} onClick={() => setView('board')}>Mi tablero</button>
          <button className={view === 'projects' ? 'active' : ''} onClick={() => setView('projects')}>Proyectos</button>
        </nav>
        <span className="user">
          {user?.signInDetails?.loginId}
          <button className="link" onClick={signOut}>Salir</button>
        </span>
      </header>
      <main className="content">
        {view === 'board' ? <BoardView /> : <ProjectsView />}
      </main>
    </div>
  )
}
