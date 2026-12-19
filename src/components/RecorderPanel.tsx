import { useState, type FormEvent } from 'react'
import { Info, LoaderCircle, Mic, Smartphone, Square, TriangleAlert, Upload, Users, X, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { formatClock } from '../lib/format'
import { EASE_OUT } from '../lib/motion'
import {
  UPLOAD_ACCEPT,
  backgroundCapture,
  isMobileRecorder,
  supportsSystemAudio,
  type SystemSource,
} from '../lib/audio'
import { dismissInterrupted, startRecording, stopRecording, uploadRecordingFile, useRecording } from '../lib/recording'
import { LiveTranscript } from './LiveTranscript'
import { RecordingNotices } from './RecordingNotices'
import { liveTurns, useLiveSegments } from './useLiveSegments'

// What to expect if the phone leaves this page while recording.
function mobileAdvice() {
  const stay = `Deja esta pantalla abierta mientras grabas${'wakeLock' in navigator ? ' (la mantenemos encendida)' : ''}.`
  const advice = {
    continues: 'Si cambias de app, la grabación sigue.',
    unreliable: `${stay} Si sales, el sistema puede pausar el micrófono.`,
    stops: `${stay} En iPhone o iPad el micrófono se pausa si sales o bloqueas la pantalla, y se retoma al volver.`,
    'stops-installed': `${stay} En la app instalada en iPhone o iPad el micrófono se pausa si sales o bloqueas la pantalla.`,
  }
  return `Ideal para reuniones presenciales: el teléfono capta a todos. ${advice[backgroundCapture()]}`
}

/** The form to start a meeting and, while it records, its live view. The recording itself lives in lib/recording. */
export function RecorderPanel({ projectId }: { projectId: string }) {
  // Phones record everyone in the room with their own microphone: no tab, no virtual device.
  const [mobile] = useState(isMobileRecorder)
  const [title, setTitle] = useState('')
  const [captureSystem, setCaptureSystem] = useState(() => !mobile && supportsSystemAudio())
  const [formError, setFormError] = useState('')
  const recording = useRecording()
  // Another project's meeting is recording: this panel shows the form, but it cannot start a second one.
  const busyElsewhere = recording.phase !== 'idle' && recording.projectId !== projectId
  const phase = busyElsewhere ? 'idle' : recording.phase
  const { elapsed, levels, uploaded, progress, recordingSystem, sent, interrupted } = recording
  const error = formError || (busyElsewhere ? '' : recording.error)
  const segments = useLiveSegments(phase === 'recording' ? recording.meetingId : null)

  async function start(e: FormEvent) {
    e.preventDefault()
    setFormError('')
    const source: SystemSource = !mobile && captureSystem && supportsSystemAudio() ? { kind: 'display' } : null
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
                  <span>{mobileAdvice()}</span>
                </p>
              ) : supportsSystemAudio() ? (
                <label className="switch-row">
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    checked={captureSystem}
                    onChange={(e) => setCaptureSystem(e.target.checked)}
                  />
                  <span className="switch-text">
                    <strong>Incluir el audio de la llamada</strong>
                    <span>Zoom, Meet, Teams… Chrome te pedirá compartir la pestaña con audio</span>
                  </span>
                </label>
              ) : (
                <p className="callout is-info">
                  <Info className="icon" size={16} aria-hidden="true" />
                  <span>Para grabar también una llamada usa Chrome o Edge, o sube la grabación después</span>
                </p>
              )}
              <p className="callout is-warn">
                <TriangleAlert className="icon" size={16} aria-hidden="true" />
                <span>Avisa a los participantes antes de grabar. No grabes datos sensibles.</span>
              </p>
              {interrupted && !busyElsewhere && (
                <div className="callout is-warn callout-action">
                  <TriangleAlert className="icon" size={16} aria-hidden="true" />
                  <span>
                    La grabación «{interrupted.title}» quedó sin terminar: la página se cerró mientras grababa.{' '}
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
                  <input type="file" accept={UPLOAD_ACCEPT} hidden disabled={busyElsewhere} onChange={(e) => onFile(e.target.files?.[0])} />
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
              <div className="meters">
                <LevelMeter label="Tú" icon={Mic} level={shown(levels.mic)} />
                {recordingSystem && <LevelMeter label="Llamada" icon={Users} level={shown(levels.sys)} />}
              </div>
              <p className="hint num">{uploaded} {uploaded === 1 ? 'tramo con voz subido' : 'tramos con voz subidos'}</p>
              <RecordingNotices />
              <section className="rec-transcript" aria-labelledby="rec-transcript-title">
                <h4 id="rec-transcript-title"><span className="live-dot" aria-hidden="true" />En vivo</h4>
                <LiveTranscript
                  turns={liveTurns(segments, sent, elapsed)}
                  empty={
                    recordingSystem
                      ? 'Los turnos aparecen aquí unos segundos después de cada pausa.'
                      : 'La conversación aparece aquí por tramos, más o menos cada medio minuto.'
                  }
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
                <p className="hint num">
                  {phase === 'processing'
                    ? 'Un momento, te llevamos a la minuta.'
                    : progress > 0
                      ? `${Math.floor(progress * 100)} % · no cierres esta página`
                      : `${uploaded} ${uploaded === 1 ? 'tramo subido' : 'tramos subidos'}`}
                </p>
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
