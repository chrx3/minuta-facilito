import { useEffect, useRef, useState } from 'react'
import { useAuthenticator } from '@aws-amplify/ui-react'
import { signOut } from 'aws-amplify/auth'
import { Bot, FolderKanban, LayoutGrid, LogOut, Mic, Sparkles, User } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { viewVariants } from './lib/motion'
import { onRecordingFinished } from './lib/recording'
import { RecordingBar } from './components/RecordingBar'
import { DeleteToasts } from './components/DeleteToasts'
import { forgetPendingDeletes } from './lib/deletes'
import { initialOf } from './lib/format'
import { AppNav, type NavItem } from './components/AppNav'
import { LoginScreen } from './components/LoginScreen'
import { BrandMark } from './components/ui/BrandMark'
import { ProjectsView } from './components/ProjectsView'
import { BoardView } from './components/BoardView'
import { ProjectView } from './components/ProjectView'
import { MeetingView } from './components/MeetingView'
import { AgentsView } from './components/AgentsView'
import { ChatView } from './components/ChatView'
import { RecordView } from './components/RecordView'

type Route =
  | { name: 'board' }
  | { name: 'projects' }
  | { name: 'agents' }
  | { name: 'chat' }
  | { name: 'record' }
  | { name: 'project'; projectId: string }
  | { name: 'meeting'; projectId: string; meetingId: string }

// The route lives in the URL hash so the browser's back and forward buttons move between screens.
function routeFromHash(hash: string): Route {
  const [name, projectId, , meetingId] = hash.replace(/^#\/?/, '').split('/')
  if (name === 'projects' && projectId && meetingId) return { name: 'meeting', projectId, meetingId }
  if (name === 'projects' && projectId) return { name: 'project', projectId }
  if (name === 'projects' || name === 'agents' || name === 'chat' || name === 'record') return { name }
  return { name: 'board' }
}

function hashOf(route: Route) {
  if (route.name === 'project') return `#/projects/${route.projectId}`
  if (route.name === 'meeting') return `#/projects/${route.projectId}/meetings/${route.meetingId}`
  return `#/${route.name}`
}

export default function App() {
  const { authStatus, user } = useAuthenticator((ctx) => [ctx.authStatus, ctx.user])
  const [route, setRouteState] = useState<Route>(() => routeFromHash(window.location.hash))
  const setRoute = (next: Route) => {
    window.location.hash = hashOf(next)
  }

  // A finished recording opens its meeting, from whichever screen it was stopped.
  useEffect(() => onRecordingFinished((projectId, meetingId) => setRoute({ name: 'meeting', projectId, meetingId })), [])

  useEffect(() => {
    const onHashChange = () => setRouteState(routeFromHash(window.location.hash))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  const mainRef = useRef<HTMLElement>(null)

  const viewKey = [route.name, 'projectId' in route && route.projectId, 'meetingId' in route && route.meetingId].filter(Boolean).join(':')

  // Each screen starts at the top, and keyboard focus follows the navigation.
  const firstRender = useRef(true)
  useEffect(() => {
    window.scrollTo({ top: 0 })
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    mainRef.current?.focus({ preventScroll: true })
  }, [viewKey])

  if (authStatus !== 'authenticated') return <LoginScreen />

  const inProjects = route.name === 'projects' || route.name === 'project' || route.name === 'meeting'
  const loginId = user?.signInDetails?.loginId

  const navItems: NavItem[] = [
    { key: 'board', label: 'Mi tablero', icon: LayoutGrid, active: route.name === 'board', go: () => setRoute({ name: 'board' }) },
    { key: 'projects', label: 'Proyectos', icon: FolderKanban, active: inProjects, go: () => setRoute({ name: 'projects' }) },
    { key: 'chat', label: 'Asistente', icon: Sparkles, active: route.name === 'chat', go: () => setRoute({ name: 'chat' }) },
    { key: 'agents', label: 'Agentes', icon: Bot, active: route.name === 'agents', go: () => setRoute({ name: 'agents' }) },
  ]

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand"><BrandMark size={28} /><span className="brand-name">Minuta Facilito</span></span>
        <AppNav items={navItems} />
        <span className="user">
          <button className="record-cta" onClick={() => setRoute({ name: 'record' })} aria-label="Grabar reunión">
            <Mic className="icon" size={16} aria-hidden="true" />
            <span className="record-cta-label">Grabar reunión</span>
          </button>
          <span className="avatar" aria-hidden="true">{loginId ? initialOf(loginId) : <User className="icon" size={16} />}</span>
          <span className="user-email">{loginId}</span>
          <button className="icon-btn" onClick={() => { forgetPendingDeletes(); signOut() }} aria-label="Salir" title="Salir">
            <LogOut className="icon" size={18} aria-hidden="true" />
          </button>
        </span>
      </header>
      <RecordingBar
        hiddenOn={route.name === 'record' ? 'record' : route.name === 'project' ? route.projectId : route.name === 'meeting' ? route.meetingId : null}
        onOpen={(projectId, meetingId) => setRoute({ name: 'meeting', projectId, meetingId })}
      />
      <DeleteToasts />
      <main className="content" ref={mainRef} tabIndex={-1}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={viewKey} variants={viewVariants} initial="initial" animate="animate" exit="exit">
            {route.name === 'board' && (
              <BoardView
                onGoToProjects={() => setRoute({ name: 'projects' })}
                onOpenMeeting={(projectId, meetingId) => setRoute({ name: 'meeting', projectId, meetingId })}
              />
            )}
            {route.name === 'chat' && <ChatView />}
            {route.name === 'record' && <RecordView />}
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
              <MeetingView
                meetingId={route.meetingId}
                onBack={() => setRoute({ name: 'project', projectId: route.projectId })}
                onOpenBoard={() => setRoute({ name: 'board' })}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  )
}
