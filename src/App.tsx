import { useEffect, useRef, useState } from 'react'
import { useAuthenticator } from '@aws-amplify/ui-react'
import { fetchUserAttributes, signOut } from 'aws-amplify/auth'
import { CalendarDays, LayoutGrid, Mic, Sparkles } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { viewVariants } from './lib/motion'
import { onRecordingFinished } from './lib/recording'
import { RecordingBar } from './components/RecordingBar'
import { DeleteToasts } from './components/DeleteToasts'
import { forgetPendingDeletes } from './lib/deletes'
import { AppNav, type NavItem } from './components/AppNav'
import { UserMenu } from './components/UserMenu'
import { MeetingsHome } from './components/MeetingsHome'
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
  | { name: 'meetings' }
  | { name: 'board' }
  | { name: 'projects' }
  | { name: 'settings' }
  | { name: 'chat' }
  | { name: 'record' }
  | { name: 'project'; projectId: string }
  | { name: 'meeting'; projectId: string; meetingId: string }

// The route lives in the URL hash so the browser's back and forward buttons move between screens.
function routeFromHash(hash: string): Route {
  const [name, projectId, , meetingId] = hash.replace(/^#\/?/, '').split('/')
  if (name === 'projects' && projectId && meetingId) return { name: 'meeting', projectId, meetingId }
  if (name === 'projects' && projectId) return { name: 'project', projectId }
  if (name === 'projects' || name === 'chat' || name === 'record' || name === 'board') return { name }
  if (name === 'settings' || name === 'agents') return { name: 'settings' }
  return { name: 'meetings' }
}

function hashOf(route: Route) {
  if (route.name === 'project') return `#/projects/${route.projectId}`
  if (route.name === 'meeting') return `#/projects/${route.projectId}/meetings/${route.meetingId}`
  return `#/${route.name}`
}

export default function App() {
  const { authStatus, user } = useAuthenticator((ctx) => [ctx.authStatus, ctx.user])
  const [email, setEmail] = useState<string | undefined>()
  useEffect(() => {
    if (authStatus !== 'authenticated' || user?.signInDetails?.loginId) return
    fetchUserAttributes().then((attributes) => setEmail(attributes.email), () => setEmail(undefined))
  }, [authStatus, user])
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

  const inMeetings = route.name === 'meetings' || route.name === 'project' || route.name === 'meeting' || route.name === 'record'
  // Google sign-ins have no loginId: their email comes from the user's attributes.
  const loginId = user?.signInDetails?.loginId ?? email

  const navItems: NavItem[] = [
    { key: 'meetings', label: 'Reuniones', icon: CalendarDays, active: inMeetings, go: () => setRoute({ name: 'meetings' }) },
    { key: 'board', label: 'Tareas', icon: LayoutGrid, active: route.name === 'board', go: () => setRoute({ name: 'board' }) },
    { key: 'chat', label: 'Asistente', icon: Sparkles, active: route.name === 'chat', go: () => setRoute({ name: 'chat' }) },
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
          <UserMenu
            email={loginId}
            onGoToProjects={() => setRoute({ name: 'projects' })}
            onGoToAgents={() => setRoute({ name: 'settings' })}
            onSignOut={() => { forgetPendingDeletes(); signOut() }}
          />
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
            {route.name === 'meetings' && (
              <MeetingsHome
                onOpenMeeting={(projectId, meetingId) => setRoute({ name: 'meeting', projectId, meetingId })}
                onGoToRecord={() => setRoute({ name: 'record' })}
              />
            )}
            {route.name === 'board' && (
              <BoardView
                onGoToProjects={() => setRoute({ name: 'projects' })}
                onOpenMeeting={(projectId, meetingId) => setRoute({ name: 'meeting', projectId, meetingId })}
              />
            )}
            {route.name === 'chat' && <ChatView />}
            {route.name === 'record' && <RecordView />}
            {route.name === 'settings' && <AgentsView />}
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
                onBack={() => setRoute({ name: 'meetings' })}
                onOpenBoard={() => setRoute({ name: 'board' })}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  )
}
