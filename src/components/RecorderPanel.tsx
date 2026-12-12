import { useEffect, useRef, useState, type FormEvent } from 'react'
import { fetchAuthSession } from 'aws-amplify/auth'
import { uploadData } from 'aws-amplify/storage'
import { AudioLines, Info, LoaderCircle, Mic, Monitor, Square, TriangleAlert, Upload, Users, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { client } from '../lib/client'
import { formatClock } from '../lib/format'
import { EASE_OUT } from '../lib/motion'
import {
  MAX_MEETINGS_PER_DAY,
  MAX_MINUTES,
  MeetingRecorder,
  chunkPath,
  fileToChunks,
  listAudioInputs,
  supportsSystemAudio,
  type AudioInput,
  type Chunk,
  type SystemSource,
  type Track,
} from '../lib/audio'

type Phase = 'idle' | 'recording' | 'uploading' | 'processing'

const SCAN = 'scan'
const DISPLAY = 'display'

export function RecorderPanel({ projectId, onCreated }: { projectId: string; onCreated: (meetingId: string) => void }) {
  const [title, setTitle] = useState('')
  const [captureSystem, setCaptureSystem] = useState(supportsSystemAudio())
  // 'display' (shared tab/screen) or the deviceId of an audio input carrying the meeting's sound.
  const [othersSource, setOthersSource] = useState(supportsSystemAudio() ? DISPLAY : '')
  const [inputs, setInputs] = useState<AudioInput[]>([])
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

  function applyInputs(found: AudioInput[]) {
    setInputs(found)
    setOthersSource((current) => {
      if (current && (current === DISPLAY || found.some((d) => d.deviceId === current))) return current
      return supportsSystemAudio() ? DISPLAY : (found.find((d) => d.isVirtual) ?? found[0])?.deviceId ?? ''
    })
  }

  function onInputsDenied() {
    setError('Necesito permiso para el micrófono para ver tus dispositivos de audio.')
  }

  // Outside Chrome/Edge a device is the only way to record the others, so ask for the names right away.
  useEffect(() => {
    if (!captureSystem || phase !== 'idle') return
    listAudioInputs(!supportsSystemAudio()).then(applyInputs, onInputsDenied)
    const refresh = () => void listAudioInputs(false).then(applyInputs, onInputsDenied)
    navigator.mediaDevices.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh)
  }, [captureSystem, phase])

  // The backend enforces the daily quota when processing; checking first avoids recording audio that cannot be processed.
  async function assertQuotaLeft() {
    const today = new Date().toISOString().slice(0, 10)
    let processed = 0
    let nextToken: string | null | undefined
    do {
      const page = await client.models.Meeting.list({
        filter: { createdAt: { beginsWith: today }, status: { ne: 'RECORDING' } },
        selectionSet: ['id'],
        nextToken,
      })
      processed += page.data.length
      nextToken = page.nextToken
    } while (nextToken && processed < MAX_MEETINGS_PER_DAY)
    if (processed >= MAX_MEETINGS_PER_DAY) {
      throw new Error(`Ya procesaste ${MAX_MEETINGS_PER_DAY} reuniones hoy, el máximo diario. El contador se reinicia a las 00:00 UTC.`)
    }
  }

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
      await assertQuotaLeft()
      const rec = new MeetingRecorder({
        onChunk: upload,
        onLevel: (track, level) => setLevels((l) => ({ ...l, [track]: level })),
        onSystemAudioLost: () => {
          setRecordingSystem(false)
          setNotice('Se perdió el audio de los demás. Sigo grabando solo tu micrófono.')
        },
      })
      let source: SystemSource = null
      if (captureSystem) {
        if (!othersSource) throw new Error('Elige de dónde viene el audio de los demás, o desactiva "Grabar también a los demás".')
        source = othersSource === DISPLAY ? { kind: 'display' } : { kind: 'device', deviceId: othersSource }
      }
      await rec.start(source)
      recorder.current = rec
      setRecordingSystem(source !== null)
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
      await assertQuotaLeft()
      setPhase('uploading')
      const { chunks, durationSec } = await fileToChunks(file)
      if (chunks.length === 0) throw new Error('No se detectó voz en el archivo.')
      await createMeeting(title.trim() || file.name.replace(/\.[^.]+$/, ''))
      chunks.forEach(upload)
      await finish(durationSec)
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
              <label className="switch-row">
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={captureSystem}
                  onChange={(e) => setCaptureSystem(e.target.checked)}
                />
                <span className="switch-text">
                  <strong>Grabar también a los demás</strong>
                  <span>{supportsSystemAudio() ? 'Audio de Zoom, Meet, Teams…' : 'Avanzado: con un dispositivo virtual como BlackHole o VB-Cable'}</span>
                </span>
              </label>
              {!supportsSystemAudio() && !captureSystem && (
                <p className="callout is-info">
                  <Info className="icon" size={16} aria-hidden="true" />
                  <span>
                    Este navegador no puede grabar el audio de otra pestaña. Para grabar a los demás, abre Minuta Facilito en <b>Chrome o Edge</b>,
                    o sube la grabación de tu reunión con <b>"Subir audio o video"</b>.
                  </span>
                </p>
              )}
              {captureSystem && (
                <label className="rec-source">
                  <span>De dónde sale su audio</span>
                  <select
                    value={othersSource}
                    onChange={(e) => {
                      if (e.target.value === SCAN) listAudioInputs(true).then(applyInputs, onInputsDenied)
                      else setOthersSource(e.target.value)
                    }}
                  >
                    {!othersSource && <option value="">Elige un dispositivo…</option>}
                    {supportsSystemAudio() && <option value={DISPLAY}>Pestaña o pantalla compartida</option>}
                    {inputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.isVirtual ? `Dispositivo virtual: ${d.label}` : d.label}
                      </option>
                    ))}
                    <option value={SCAN}>Buscar dispositivos de audio…</option>
                  </select>
                </label>
              )}
              {captureSystem && othersSource === DISPLAY && (
                <p className="callout is-info">
                  <Monitor className="icon" size={16} aria-hidden="true" />
                  <span>Chrome te pedirá qué compartir: elige la ventana de la reunión o la pantalla completa y activa <b>"Compartir audio"</b>.</span>
                </p>
              )}
              {captureSystem && othersSource !== DISPLAY && (
                <p className="callout is-info">
                  <AudioLines className="icon" size={16} aria-hidden="true" />
                  <span>
                    {inputs.some((d) => d.isVirtual)
                      ? 'Envía el audio de la reunión a ese dispositivo'
                      : 'Opción avanzada: instala un dispositivo virtual (BlackHole en Mac, VB-Cable en Windows) y envía ahí el audio de la reunión'}
                    {' '}(en Mac, con un "Dispositivo de salida múltiple" para seguir escuchando). Usa audífonos para no grabar dos veces a los demás.
                  </span>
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
