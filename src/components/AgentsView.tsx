import { useEffect, useState, type FormEvent } from 'react'
import { Bot, Check, Copy, KeyRound, LoaderCircle, Plug, TriangleAlert } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import outputs from '../../amplify_outputs.json'
import { client, type ApiToken } from '../lib/client'
import { subscribeSafely } from '../lib/observe'
import { relativeTime } from '../lib/format'
import { EASE_OUT, itemVariants } from '../lib/motion'
import { EmptyState } from './ui/EmptyState'
import { ErrorState } from './ui/ErrorState'
import { Skeleton, SkeletonGroup } from './ui/Skeleton'

const MCP_URL: string = (outputs as { custom?: { mcpUrl?: string } }).custom?.mcpUrl ?? ''

const TOOLS = [
  ['listar_proyectos', 'tus proyectos y cuántas tareas tiene cada uno'],
  ['listar_reuniones / ver_reunion', 'resúmenes, decisiones, tareas y transcripción'],
  ['buscar_en_reuniones', 'qué se dijo sobre un tema'],
  ['listar_tareas / ver_tarea', 'tu tablero, con filtros e historial'],
  ['crear_tarea / actualizar_tarea / comentar_tarea', 'el agente avanza tareas y deja notas que ves en vivo'],
  ['descartar_tarea', 'borra una tarea propuesta que no quieres en tu tablero'],
]

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <button className="small copy-btn" onClick={copy} aria-label={copied ? 'Copiado' : label}>
      <span className="copy-icon">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={copied ? 'done' : 'copy'}
            initial={{ opacity: 0, scale: 0.25, filter: 'blur(4px)' }}
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.25, filter: 'blur(4px)' }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
          >
            {copied ? <Check className="icon" size={15} aria-hidden="true" /> : <Copy className="icon" size={15} aria-hidden="true" />}
          </motion.span>
        </AnimatePresence>
      </span>
      {copied ? 'Copiado' : 'Copiar'}
    </button>
  )
}

function CopyBlock({ value, label, className = '' }: { value: string; label: string; className?: string }) {
  return (
    <div className={className ? `copy-block ${className}` : 'copy-block'}>
      <pre>{value}</pre>
      <CopyButton value={value} label={label} />
    </div>
  )
}

export function AgentsView() {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [label, setLabel] = useState('Claude Code')
  const [newToken, setNewToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  useEffect(() => {
    const sub = subscribeSafely(() => client.models.ApiToken.observeQuery(), {
      next: ({ items }) => {
        setTokens([...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
        setLoaded(true)
      },
      error: () => setLoadError('Revisa tu conexión e inténtalo de nuevo.'),
    })
    return () => sub.unsubscribe()
  }, [attempt])

  async function createToken(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setNewToken(null)
    setCreating(true)
    try {
      const { data, errors } = await client.mutations.issueApiToken({ label: label.trim() })
      if (errors || !data?.ok || !data.token) setError(data?.error ?? 'No pudimos crear el token. Inténtalo de nuevo.')
      else setNewToken(data.token)
    } catch {
      setError('No pudimos crear el token. Revisa tu conexión e inténtalo de nuevo.')
    } finally {
      setCreating(false)
    }
  }

  async function revoke(token: ApiToken) {
    setConfirmingId(null)
    setError(null)
    try {
      const { errors } = await client.models.ApiToken.delete({ id: token.id })
      if (errors?.length) throw new Error(errors[0].message)
    } catch {
      setError(`No pudimos revocar el token «${token.label}». Inténtalo de nuevo.`)
    }
  }

  const serverName = 'minuta-facilito'
  const claudeCommand = (token: string) =>
    `claude mcp add --transport http ${serverName} ${MCP_URL} --header "Authorization: Bearer ${token}"`
  const jsonConfig = (token: string) =>
    JSON.stringify(
      { mcpServers: { [serverName]: { type: 'http', url: MCP_URL, headers: { Authorization: `Bearer ${token}` } } } },
      null,
      2,
    )

  return (
    <section className="agents">
      <div className="page-head">
        <div>
          <h2>Agentes</h2>
          <p className="page-sub">
            Conecta tu agente de IA (Claude Code, Cursor, Codex…) por MCP: podrá leer tus reuniones y tareas, y avanzar
            tareas dejando notas que verás en tu tablero en tiempo real.
          </p>
        </div>
      </div>

      <div className="agents-grid">
        <div className="agents-main">
          <div className="card">
            <h3><KeyRound className="icon" size={18} aria-hidden="true" />Nuevo token</h3>
            <form className="inline-form" onSubmit={createToken}>
              <div className="field">
                <Bot className="icon" size={18} aria-hidden="true" />
                <input
                  placeholder="Nombre del agente (se muestra en el tablero)"
                  aria-label="Nombre del agente"
                  value={label}
                  maxLength={40}
                  onChange={(e) => setLabel(e.target.value)}
                  required
                />
              </div>
              <button type="submit" disabled={creating}>
                {creating ? <LoaderCircle className="icon spin" size={17} aria-hidden="true" /> : <KeyRound className="icon" size={17} aria-hidden="true" />}
                {creating ? 'Creando…' : 'Crear token'}
              </button>
            </form>
            {error && (
              <p className="callout is-danger" role="alert">
                <TriangleAlert className="icon" size={16} aria-hidden="true" />
                <span>{error}</span>
              </p>
            )}
            <AnimatePresence>
              {newToken && (
                <motion.div
                  className="new-token"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0, transition: { duration: 0.22, ease: EASE_OUT } }}
                  exit={{ opacity: 0, transition: { duration: 0.12 } }}
                >
                  <div className="copy-group">
                    <p className="callout is-warn">
                      <TriangleAlert className="icon" size={16} aria-hidden="true" />
                      <span><strong>Copia el token ahora:</strong> no lo volveremos a mostrar.</span>
                    </p>
                    <CopyBlock value={newToken} label="Copiar token" className="is-token" />
                  </div>
                  <div className="copy-group">
                    <p className="copy-label">Claude Code:</p>
                    <CopyBlock value={claudeCommand(newToken)} label="Copiar comando de Claude Code" />
                  </div>
                  <div className="copy-group">
                    <p className="copy-label">Otros clientes MCP (Cursor, VS Code…):</p>
                    <CopyBlock value={jsonConfig(newToken)} label="Copiar configuración JSON" />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="card">
            <h3><Plug className="icon" size={18} aria-hidden="true" />Tokens activos</h3>
            {loadError ? (
              <ErrorState title="No pudimos cargar tus tokens" message={loadError} onRetry={() => { setLoadError(null); setLoaded(false); setAttempt((n) => n + 1) }} />
            ) : !loaded ? (
              <SkeletonGroup label="Cargando tokens…" className="list">
                {[0, 1].map((i) => (
                  <div key={i} className="token-row is-skeleton">
                    <Skeleton className="row-tile" />
                    <Skeleton className="skeleton-title" style={{ flex: 1 }} />
                  </div>
                ))}
              </SkeletonGroup>
            ) : tokens.length === 0 ? (
              <EmptyState icon={KeyRound} title="Aún no tienes tokens">Crea uno arriba y pégalo en tu agente para conectarlo.</EmptyState>
            ) : (
              <ul className="list">
                <AnimatePresence initial={false}>
                  {tokens.map((t, index) => (
                    <motion.li key={t.id} layout="position" custom={index} variants={itemVariants} initial="initial" animate="animate" exit="exit" className="token-row">
                      <span className="row-tile"><Bot className="icon" size={18} aria-hidden="true" /></span>
                      <span className="token-main">
                        <strong>{t.label}</strong>
                        <span className="meta">
                          <code>{t.tokenPreview}</code> · {t.lastUsedAt ? `Usado ${relativeTime(t.lastUsedAt)}` : 'Sin usar'}
                        </span>
                      </span>
                      {confirmingId === t.id ? (
                        <span className="token-confirm" role="group" aria-label={`Confirmar revocación de ${t.label}`}>
                          <span className="hint">El agente que lo use dejará de tener acceso.</span>
                          <button className="small btn-danger-solid" onClick={() => revoke(t)}>Sí, revocar</button>
                          <button className="small" onClick={() => setConfirmingId(null)}>Cancelar</button>
                        </span>
                      ) : (
                        <button className="small btn-danger" onClick={() => setConfirmingId(t.id)} aria-label={`Revocar el token ${t.label}`}>Revocar</button>
                      )}
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            )}
            <p className="hint endpoint">Endpoint MCP: <code>{MCP_URL || 'no disponible'}</code></p>
          </div>
        </div>

        <aside className="card agents-tools">
          <h3><Bot className="icon" size={18} aria-hidden="true" />Qué puede hacer</h3>
          <ul className="tool-list">
            {TOOLS.map(([name, what]) => (
              <li key={name}>
                <code>{name}</code>
                <span>{what}</span>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </section>
  )
}
