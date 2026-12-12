import { useEffect, useRef, useState, type FormEvent } from 'react'
import { fetchAuthSession } from 'aws-amplify/auth'
import { uploadData } from 'aws-amplify/storage'
import { client } from '../lib/client'
import {
  CHUNK_SECONDS,
  MAX_MINUTES,
  MeetingRecorder,
  chunkPath,
  fileToChunks,
  supportsSystemAudio,
  type Chunk,
  type Track,
} from '../lib/audio'

type Phase = 'idle' | 'recording' | 'uploading' | 'processing'

export function RecorderPanel({ projectId, onCreated }: { projectId: string; onCreated: (meetingId: string) => void }) {
  const [title, setTitle] = useState('')
  const [captureSystem, setCaptureSystem] = useState(supportsSystemAudio())
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [levels, setLevels] = useState<Record<Track, number>>({ mic: 0, sys: 0 })
  const [uploaded, setUploaded] = useState(0)
  const [recordingSystem, setRecordingSystem] = useState(false)

  const recorder = useRef<MeetingRecorder | null>(null)
  const session = useRef<{ meetingId: string; identityId: string; uploads: Promise<unknown>[] } | null>(null)

  useEffect(() => {
    if (phase !== 'recording') return
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [phase])

  const stopRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    stopRef.current = stop
  })
  useEffect(() => {
    if (phase === 'recording' && elapsed >= MAX_MINUTES * 60) void stopRef.current()
  }, [elapsed, phase])

  useEffect(() => () => void recorder.current?.stop(), [])

  async function createMeeting(meetingTitle: string) {
    const { identityId } = await fetchAuthSession()
    if (!identityId) throw new Error('No se pudo obtener tu identidad. Vuelve a iniciar sesión.')
    const { data: meeting, errors } = await client.models.Meeting.create({
      projectId,
      title: meetingTitle,
      status: 'RECORDING',
      startedAt: new Date().toISOString(),
    })
    if (!meeting) throw new Error(errors?.[0]?.message ?? 'No se pudo crear la reunión')
    session.current = { meetingId: meeting.id, identityId, uploads: [] }
    return meeting.id
  }

  function upload(chunk: Chunk) {
    const s = session.current!
    const task = uploadData({
      path: chunkPath(s.identityId, s.meetingId, chunk),
      data: chunk.wav,
      options: { contentType: 'audio/wav' },
    }).result.then(() => setUploaded((n) => n + 1))
    s.uploads.push(task)
  }

  async function finish(durationSec: number) {
    const s = session.current!
    setPhase('uploading')
    await Promise.all(s.uploads)
    setPhase('processing')
    await client.models.Meeting.update({ id: s.meetingId, durationSec })
    const { data, errors } = await client.mutations.processMeeting({ meetingId: s.meetingId, identityId: s.identityId })
    if (!data?.ok) throw new Error(data?.error ?? errors?.[0]?.message ?? 'No se pudo iniciar el procesamiento')
    onCreated(s.meetingId)
    reset()
  }

  function reset() {
    setPhase('idle')
    setTitle('')
    setElapsed(0)
    setUploaded(0)
    setLevels({ mic: 0, sys: 0 })
    setNotice('')
    setRecordingSystem(false)
    recorder.current = null
    session.current = null
  }

  async function start(e: FormEvent) {
    e.preventDefault()
    setError('')
    try {
      const rec = new MeetingRecorder({
        onChunk: upload,
        onLevel: (track, level) => setLevels((l) => ({ ...l, [track]: level })),
        onSystemAudioLost: () => {
          setRecordingSystem(false)
          setNotice('Se dejó de compartir el audio del sistema. Sigo grabando solo tu micrófono.')
        },
      })
      await rec.start(captureSystem)
      recorder.current = rec
      setRecordingSystem(captureSystem)
      await createMeeting(title.trim() || `Reunión ${new Date().toLocaleString('es')}`)
      setPhase('recording')
    } catch (err) {
      await recorder.current?.stop()
      recorder.current = null
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function stop() {
    try {
      await recorder.current?.stop()
      await finish(elapsed)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setPhase('idle')
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return
    setError('')
    try {
      setPhase('uploading')
      const chunks = await fileToChunks(file)
      if (chunks.length === 0) throw new Error('No se detectó voz en el archivo.')
      await createMeeting(title.trim() || file.name.replace(/\.[^.]+$/, ''))
      chunks.forEach(upload)
      await finish(Math.round((chunks[chunks.length - 1].index + 1) * CHUNK_SECONDS))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setPhase('idle')
    }
  }

  const mm = String(Math.floor(elapsed / 60)).padStart(2, '0')
  const ss = String(elapsed % 60).padStart(2, '0')

  return (
    <div className="recorder card">
      {phase === 'idle' && (
        <form onSubmit={start}>
          <h3>Nueva reunión</h3>
          <input placeholder="Título (opcional)" value={title} onChange={(e) => setTitle(e.target.value)} />
          <label className="check">
            <input
              type="checkbox"
              checked={captureSystem}
              disabled={!supportsSystemAudio()}
              onChange={(e) => setCaptureSystem(e.target.checked)}
            />
            Grabar también a los demás (audio de Zoom, Meet, Teams…)
          </label>
          {!supportsSystemAudio() && (
            <p className="hint">Para grabar a los demás participantes usa Chrome o Edge. Aquí puedes grabar tu micrófono o subir un archivo.</p>
          )}
          {captureSystem && (
            <p className="hint">Chrome te pedirá qué compartir: elige la ventana de la reunión o la pantalla completa y activa <b>"Compartir audio"</b>.</p>
          )}
          <p className="hint">⚠️ Avisa a los participantes antes de grabar. No grabes datos sensibles.</p>
          <div className="row">
            <button type="submit">● Grabar</button>
            <label className="file-button">
              Subir audio o video
              <input type="file" accept="audio/*,video/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
          </div>
        </form>
      )}

      {phase === 'recording' && (
        <div>
          <h3><span className="rec-dot" /> Grabando · {mm}:{ss}</h3>
          <div className="level"><span>Yo</span><meter max={1} value={levels.mic} /></div>
          {recordingSystem && (
            <div className="level"><span>Ellos</span><meter max={1} value={levels.sys} /></div>
          )}
          <p className="hint">{uploaded} tramos con voz subidos · máximo {MAX_MINUTES} minutos</p>
          {notice && <p className="hint">{notice}</p>}
          <button onClick={stop}>■ Terminar y generar minuta</button>
        </div>
      )}

      {phase === 'uploading' && <p>Subiendo audio… ({uploaded} tramos)</p>}
      {phase === 'processing' && <p>Iniciando la transcripción…</p>}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
