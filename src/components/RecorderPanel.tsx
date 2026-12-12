import { useEffect, useRef, useState, type FormEvent } from 'react'
import { fetchAuthSession } from 'aws-amplify/auth'
import { uploadData } from 'aws-amplify/storage'
import { Info, LoaderCircle, Mic, Monitor, Square, TriangleAlert, Upload, Users, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { client } from '../lib/client'
import { formatClock } from '../lib/format'
import { EASE_OUT } from '../lib/motion'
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

  // The raw peak is small for normal speech; a square root curve makes the bar read like a level meter.
  const shown = (level: number) => Math.min(1, Math.sqrt(level) * 1.15)

  return (
    <div className={phase === 'recording' ? 'recorder card is-recording' : 'recorder card'}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={phase}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
          exit={{ opacity: 0, transition: { duration: 0.1 } }}
        >
          {phase === 'idle' && (
            <form className="rec-form" onSubmit={start}>
              <div className="rec-head">
                <span className="rec-icon"><Mic className="icon" size={20} aria-hidden="true" /></span>
                <div>
                  <h3>Nueva reunión</h3>
                  <p className="hint">Graba tu micrófono y, si quieres, a los demás participantes. Al terminar, generamos la minuta.</p>
                </div>
              </div>
              <input placeholder="Título (opcional)" aria-label="Título de la reunión" value={title} onChange={(e) => setTitle(e.target.value)} />
              <label className={supportsSystemAudio() ? 'switch-row' : 'switch-row is-disabled'}>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={captureSystem}
                  disabled={!supportsSystemAudio()}
                  onChange={(e) => setCaptureSystem(e.target.checked)}
                />
                <span className="switch-text">
                  <strong>Grabar también a los demás</strong>
                  <span>Audio de Zoom, Meet, Teams…</span>
                </span>
              </label>
              {!supportsSystemAudio() && (
                <p className="callout is-info">
                  <Info className="icon" size={16} aria-hidden="true" />
                  <span>Para grabar a los demás participantes usa Chrome o Edge. Aquí puedes grabar tu micrófono o subir un archivo.</span>
                </p>
              )}
              {captureSystem && (
                <p className="callout is-info">
                  <Monitor className="icon" size={16} aria-hidden="true" />
                  <span>Chrome te pedirá qué compartir: elige la ventana de la reunión o la pantalla completa y activa <b>"Compartir audio"</b>.</span>
                </p>
              )}
              <p className="callout is-warn">
                <TriangleAlert className="icon" size={16} aria-hidden="true" />
                <span>Avisa a los participantes antes de grabar. No grabes datos sensibles.</span>
              </p>
              <div className="row rec-actions">
                <button type="submit" className="btn-lg btn-rec"><span className="rec-dot-static" aria-hidden="true" />Grabar</button>
                <label className="file-button btn-secondary btn-lg">
                  <Upload className="icon" size={18} aria-hidden="true" />
                  Subir audio o video
                  <input type="file" accept="audio/*,video/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
                </label>
              </div>
            </form>
          )}

          {phase === 'recording' && (
            <div className="rec-live">
              <div className="rec-top">
                <span className="rec-badge"><span className="rec-dot" aria-hidden="true" />Grabando</span>
                <span className="rec-timer num" role="timer">{formatClock(elapsed)}</span>
              </div>
              <div
                className="rec-progress"
                role="progressbar"
                aria-label="Tiempo usado del máximo de grabación"
                aria-valuemin={0}
                aria-valuemax={MAX_MINUTES * 60}
                aria-valuenow={elapsed}
              >
                <span style={{ transform: `scaleX(${Math.min(1, elapsed / (MAX_MINUTES * 60))})` }} />
              </div>
              <div className="meters">
                <LevelMeter label="Yo" icon={Mic} level={shown(levels.mic)} />
                {recordingSystem && <LevelMeter label="Ellos" icon={Users} level={shown(levels.sys)} />}
              </div>
              <p className="hint num">{uploaded} tramos con voz subidos · máximo {MAX_MINUTES} minutos</p>
              {notice && (
                <p className="callout is-warn" role="status">
                  <Info className="icon" size={16} aria-hidden="true" />
                  <span>{notice}</span>
                </p>
              )}
              <button className="btn-stop btn-lg" onClick={stop}>
                <Square className="icon" size={16} fill="currentColor" aria-hidden="true" />
                Terminar y generar minuta
              </button>
            </div>
          )}

          {(phase === 'uploading' || phase === 'processing') && (
            <div className="rec-wait" role="status">
              <LoaderCircle className="icon spin" size={22} aria-hidden="true" />
              <div>
                <strong>{phase === 'uploading' ? 'Subiendo audio…' : 'Iniciando la transcripción…'}</strong>
                <p className="hint num">{phase === 'uploading' ? `${uploaded} tramos subidos` : 'Un momento, te llevamos a la minuta.'}</p>
              </div>
              <span className="indeterminate" aria-hidden="true" />
            </div>
          )}
        </motion.div>
      </AnimatePresence>
      {error && (
        <p className="callout is-danger" role="alert">
          <TriangleAlert className="icon" size={16} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  )
}

function LevelMeter({ label, icon: Icon, level }: { label: string; icon: LucideIcon; level: number }) {
  return (
    <div className="meter-row">
      <span className="meter-label"><Icon className="icon" size={15} aria-hidden="true" />{label}</span>
      <div
        className="meter"
        role="meter"
        aria-label={`Nivel de ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        style={{ '--level': level } as React.CSSProperties}
      >
        <span className="meter-off" />
      </div>
    </div>
  )
}
