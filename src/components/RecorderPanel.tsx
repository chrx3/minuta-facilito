import { useEffect, useState, type FormEvent } from 'react'
import { AudioLines, CircleCheck, Info, LoaderCircle, Mic, MicOff, Monitor, Smartphone, Square, TriangleAlert, Upload, Users, X, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { formatClock } from '../lib/format'
import { EASE_OUT } from '../lib/motion'
import {
  MAX_MINUTES,
  backgroundCapture,
  isMobileRecorder,
  listAudioInputs,
  supportsSystemAudio,
  type AudioInput,
  type SystemSource,
} from '../lib/audio'
import { dismissInterrupted, reactivateMicrophone, startRecording, stopRecording, uploadRecordingFile, useRecording } from '../lib/recording'
import { LiveTranscript } from './LiveTranscript'
import { liveTurns, useLiveSegments } from './useLiveSegments'

const SCAN = 'scan'
const DISPLAY = 'display'

// What to expect if the phone leaves this page while recording; iOS stops the microphone of installed web apps.
const MOBILE_ADVICE = {
  continues:
    'Ideal para reuniones presenciales: el teléfono capta a todos. Si cambias de app, la grabación sigue y la transcripción se pone al día cuando vuelves.',
  unreliable:
    'Ideal para reuniones presenciales: el teléfono capta a todos. Deja esta pantalla abierta mientras grabas (la mantenemos encendida): si sales, el sistema puede pausar el micrófono.',
  stops:
    'Ideal para reuniones presenciales: el teléfono capta a todos. Deja esta pantalla abierta mientras grabas (la mantenemos encendida): en iPhone y iPad el micrófono se pausa si cambias de app o bloqueas la pantalla, y se retoma al volver.',
}

/** The form to start a meeting and, while it records, its live view. The recording itself lives in lib/recording. */
export function RecorderPanel({ projectId }: { projectId: string }) {
  // Phones record everyone in the room with their own microphone: no tab, no virtual device.
  const [mobile] = useState(isMobileRecorder)
  const [title, setTitle] = useState('')
  const [captureSystem, setCaptureSystem] = useState(() => !mobile && supportsSystemAudio())
  // 'display' (shared tab/screen) or the deviceId of an audio input carrying the meeting's sound.
  const [othersSource, setOthersSource] = useState(supportsSystemAudio() ? DISPLAY : '')
  const [inputs, setInputs] = useState<AudioInput[]>([])
  const [formError, setFormError] = useState('')
  const recording = useRecording()
  // Another project's meeting is recording: this panel shows the form, but it cannot start a second one.
  const busyElsewhere = recording.phase !== 'idle' && recording.projectId !== projectId
  const phase = busyElsewhere ? 'idle' : recording.phase
  const { elapsed, levels, uploaded, recordingSystem, notice, pausedNotice, recoveredNotice, micLost, sent, interrupted } = recording
  const error = formError || (busyElsewhere ? '' : recording.error)
  const segments = useLiveSegments(phase === 'recording' ? recording.meetingId : null)

  function applyInputs(found: AudioInput[]) {
    setInputs(found)
    setOthersSource((current) => {
      if (current && (current === DISPLAY || found.some((d) => d.deviceId === current))) return current
      return supportsSystemAudio() ? DISPLAY : (found.find((d) => d.isVirtual) ?? found[0])?.deviceId ?? ''
    })
  }

  function onInputsDenied() {
    setFormError('Necesito permiso para el micrófono para ver tus dispositivos de audio.')
  }

  // Outside Chrome/Edge a device is the only way to record the others, so ask for the names right away.
  useEffect(() => {
    if (!captureSystem || phase !== 'idle') return
    listAudioInputs(!supportsSystemAudio()).then(applyInputs, onInputsDenied)
    const refresh = () => void listAudioInputs(false).then(applyInputs, onInputsDenied)
    navigator.mediaDevices.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh)
  }, [captureSystem, phase])

  async function start(e: FormEvent) {
    e.preventDefault()
    setFormError('')
    let source: SystemSource = null
    if (captureSystem) {
      if (!othersSource) {
        setFormError('Elige de dónde viene el audio de los demás, o desactiva "Grabar también a los demás".')
        return
      }
      source = othersSource === DISPLAY ? { kind: 'display' } : { kind: 'device', deviceId: othersSource }
    }
    await startRecording(projectId, title.trim() || `Reunión ${new Date().toLocaleString('es')}`, source)
    setTitle('')
  }

  function onFile(file: File | undefined) {
    if (!file) return
    setFormError('')
    void uploadRecordingFile(projectId, title.trim(), file)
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
                  <p className="hint">
                    {mobile
                      ? 'Graba con el micrófono de este dispositivo. Al terminar, generamos la minuta.'
                      : 'Graba tu micrófono y, si quieres, a los demás participantes. Al terminar, generamos la minuta.'}
                  </p>
                </div>
              </div>
              <input placeholder="Título (opcional)" aria-label="Título de la reunión" value={title} onChange={(e) => setTitle(e.target.value)} />
              {mobile ? (
                <p className="callout is-info">
                  <Smartphone className="icon" size={16} aria-hidden="true" />
                  <span>{MOBILE_ADVICE[backgroundCapture()]}</span>
                </p>
              ) : (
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
              )}
              {!mobile && !supportsSystemAudio() && !captureSystem && (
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
              {interrupted && !busyElsewhere && (
                <div className="callout is-warn rec-interrupted">
                  <TriangleAlert className="icon" size={16} aria-hidden="true" />
                  <span>
                    La grabación «{interrupted.title}» se cortó antes de terminar (el sistema cerró la página).{' '}
                    <a href={`#/projects/${interrupted.projectId}/meetings/${interrupted.meetingId}`}>Ábrela para generar su minuta</a> con lo que alcanzó a subirse.
                  </span>
                  <button type="button" className="icon-btn" onClick={dismissInterrupted} aria-label="Descartar este aviso">
                    <X className="icon" size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
              {busyElsewhere && (
                <p className="callout is-info">
                  <Mic className="icon" size={16} aria-hidden="true" />
                  <span>Ya estás grabando «{recording.title}» en otro proyecto. Termínala para empezar otra.</span>
                </p>
              )}
              <div className="row rec-actions">
                <button type="submit" className="btn-lg btn-rec" disabled={busyElsewhere}><span className="rec-dot-static" aria-hidden="true" />Grabar</button>
                <label className="file-button btn-secondary btn-lg">
                  <Upload className="icon" size={18} aria-hidden="true" />
                  Subir audio o video
                  <input type="file" accept="audio/*,video/*" hidden disabled={busyElsewhere} onChange={(e) => onFile(e.target.files?.[0])} />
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
              {micLost && (
                <div className="callout is-warn rec-mic-lost" role="alert">
                  <MicOff className="icon" size={16} aria-hidden="true" />
                  <span>El sistema pausó el micrófono y no pudimos retomarlo solos. Lo grabado hasta ahora está a salvo.</span>
                  <button type="button" className="btn-secondary" onClick={reactivateMicrophone}>Reactivar micrófono</button>
                </div>
              )}
              {recoveredNotice && (
                <p className="callout is-info" role="status">
                  <CircleCheck className="icon" size={16} aria-hidden="true" />
                  <span>{recoveredNotice}</span>
                </p>
              )}
              {pausedNotice && (
                <p className="callout is-warn" role="status">
                  <TriangleAlert className="icon" size={16} aria-hidden="true" />
                  <span>{pausedNotice}</span>
                </p>
              )}
              <section className="rec-transcript" aria-labelledby="rec-transcript-title">
                <h4 id="rec-transcript-title"><span className="live-dot" aria-hidden="true" />En vivo</h4>
                <LiveTranscript
                  turns={liveTurns(segments, sent, elapsed)}
                  empty="Los turnos aparecen aquí unos segundos después de cada pausa."
                />
              </section>
              <button className="btn-stop btn-lg" onClick={() => void stopRecording()}>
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
