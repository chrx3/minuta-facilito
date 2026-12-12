import { useEffect, useState, type FormEvent } from 'react'
import outputs from '../../amplify_outputs.json'
import { client, type ApiToken } from '../lib/client'

const MCP_URL: string = (outputs as { custom?: { mcpUrl?: string } }).custom?.mcpUrl ?? ''

const TOOLS = [
  ['listar_proyectos', 'tus proyectos y cuántas tareas tiene cada uno'],
  ['listar_reuniones / ver_reunion', 'resúmenes, decisiones, tareas y transcripción'],
  ['buscar_en_reuniones', 'qué se dijo sobre un tema'],
  ['listar_tareas / ver_tarea', 'tu tablero, con filtros e historial'],
  ['crear_tarea / actualizar_tarea / comentar_tarea', 'el agente avanza tareas y deja notas que ves en vivo'],
]

function CopyBlock({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    await navigator.clipboard.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="copy-block">
      <pre>{value}</pre>
      <button className="small" onClick={copy}>{copied ? 'Copiado' : 'Copiar'}</button>
    </div>
  )
}

export function AgentsView() {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [label, setLabel] = useState('Claude Code')
  const [newToken, setNewToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    const sub = client.models.ApiToken.observeQuery().subscribe({
      next: ({ items }) => setTokens([...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
    })
    return () => sub.unsubscribe()
  }, [])

  async function createToken(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setNewToken(null)
    setCreating(true)
    const { data, errors } = await client.mutations.issueApiToken({ label: label.trim() })
    setCreating(false)
    if (errors || !data?.ok || !data.token) {
      setError(data?.error ?? 'No pudimos crear el token')
      return
    }
    setNewToken(data.token)
  }

  async function revoke(token: ApiToken) {
    if (!confirm(`¿Revocar el token "${token.label}"? El agente que lo use dejará de tener acceso.`)) return
    await client.models.ApiToken.delete({ id: token.id })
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
      <h2>Agentes</h2>
      <p className="hint">
        Conecta tu agente de IA (Claude Code, Cursor, Codex…) por MCP: podrá leer tus reuniones y tareas, y avanzar
        tareas dejando notas que verás en tu tablero en tiempo real.
      </p>

      <div className="card">
        <h3>Qué puede hacer</h3>
        <ul className="tool-list">
          {TOOLS.map(([name, what]) => (
            <li key={name}><code>{name}</code> — {what}</li>
          ))}
        </ul>
      </div>

      <div className="card">
        <h3>Nuevo token</h3>
        <form className="inline-form" onSubmit={createToken}>
          <input
            placeholder="Nombre del agente (se muestra en el tablero)"
            value={label}
            maxLength={40}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
          <button type="submit" disabled={creating}>{creating ? 'Creando…' : 'Crear token'}</button>
        </form>
        {error && <p className="error">{error}</p>}
        {newToken && (
          <div className="new-token">
            <p><strong>Copia el token ahora:</strong> no lo volveremos a mostrar.</p>
            <CopyBlock value={newToken} />
            <p className="hint">Claude Code:</p>
            <CopyBlock value={claudeCommand(newToken)} />
            <p className="hint">Otros clientes MCP (Cursor, VS Code…):</p>
            <CopyBlock value={jsonConfig(newToken)} />
          </div>
        )}
      </div>

      <div className="card">
        <h3>Tokens activos</h3>
        {tokens.length === 0 ? (
          <p className="empty">Aún no tienes tokens.</p>
        ) : (
          <ul className="list">
            {tokens.map((t) => (
              <li key={t.id} className="row token-row">
                <strong>{t.label}</strong>
                <code>{t.tokenPreview}</code>
                <span className="meta">
                  {t.lastUsedAt ? `Usado ${new Date(t.lastUsedAt).toLocaleString('es')}` : 'Sin usar'}
                </span>
                <button className="small" onClick={() => revoke(t)}>Revocar</button>
              </li>
            ))}
          </ul>
        )}
        <p className="hint">Endpoint MCP: <code>{MCP_URL || 'no disponible'}</code></p>
      </div>
    </section>
  )
}
