import { AudioLines, Pause, Play, RotateCw } from 'lucide-react'
import { formatClock, speakerDisplayLabel } from '../lib/format'
import { Skeleton } from './ui/Skeleton'
import { AUDIO_RETENTION_DAYS, useMeetingPlayer, type MeetingPlayerState, type Transcript } from './useMeetingPlayer'

export type { Transcript }

/** The sticky recording bar: play/pause, progress, times and the current speaker, above everything else. */
export function MeetingPlayerBar({ player }: { player: MeetingPlayerState }) {
  const {
    audioState, audioRef, totalMs, hasAudio, positionMs, playing, playError, currentTrack,
    seek, toggle, onEnded, onPlay, onPause, onTimeUpdate, retryLoad,
  } = player

  return (
    <div className="player-bar" role="region" aria-label="Grabación de la reunión">
      <p className="player-bar-title">
        <AudioLines className="icon" size={18} aria-hidden="true" />
        <span>Grabación</span>
      </p>

      {audioState === 'loading' && (
        <div className="player" aria-busy="true" aria-label="Cargando la grabación…">
          <Skeleton className="player-skeleton-button" />
          <Skeleton className="skeleton-line" style={{ flex: 1 }} />
        </div>
      )}
      {(audioState === 'missing' || audioState === 'expired') && (
        <p className="callout">
          <AudioLines className="icon" size={16} aria-hidden="true" />
          {audioState === 'expired'
            ? `El audio ya no está disponible: se borra ${AUDIO_RETENTION_DAYS} días después de la reunión. La transcripción se conserva.`
            : 'No encontramos el audio de esta reunión. La transcripción se conserva.'}
        </p>
      )}
      {audioState === 'error' && (
        <p className="callout is-danger">
          <AudioLines className="icon" size={16} aria-hidden="true" />
          <span>No pudimos cargar la grabación.</span>
          <button className="small" onClick={retryLoad}><RotateCw className="icon" size={14} aria-hidden="true" />Reintentar</button>
        </p>
      )}
      {hasAudio && (
        <div className="player">
          <button className="player-toggle" onClick={toggle} aria-label={playing ? 'Pausar' : 'Reproducir'}>
            {playing ? <Pause className="icon" size={18} aria-hidden="true" fill="currentColor" /> : <Play className="icon" size={18} aria-hidden="true" fill="currentColor" />}
          </button>
          <div className="player-track">
            <input
              type="range"
              className="player-range"
              min={0}
              max={Math.round(totalMs)}
              step={500}
              value={Math.min(Math.round(positionMs), Math.round(totalMs))}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Posición en la grabación"
              aria-valuetext={`${formatClock(Math.floor(positionMs / 1000))} de ${formatClock(Math.floor(totalMs / 1000))}`}
              style={{ '--progress': `${totalMs ? (positionMs / totalMs) * 100 : 0}%` } as React.CSSProperties}
            />
            <div className="player-times meta num">
              <span>{formatClock(Math.floor(positionMs / 1000))}</span>
              {currentTrack && (
                <span className="player-now">
                  <span className="player-now-word">Hablando:</span> <span className={`speaker-chip ${currentTrack === 'mic' ? 'is-me' : 'is-them'}`}>{currentTrack === 'mic' ? 'Tú' : 'Participantes'}</span>
                </span>
              )}
              <span>{formatClock(Math.floor(totalMs / 1000))}</span>
            </div>
          </div>
          <audio
            ref={audioRef}
            preload="auto"
            onPlay={onPlay}
            onPause={onPause}
            onEnded={onEnded}
            onTimeUpdate={onTimeUpdate}
          />
        </div>
      )}
      {playError && <p className="error" role="alert">{playError}</p>}
    </div>
  )
}

/** The transcript turns, in their own column with their own scroll, synced with the player bar. */
export function MeetingTranscript({ player, raw = false }: { player: MeetingPlayerState; raw?: boolean }) {
  const { turnsRef, turns, speakerName, hasAudio, activeTurn, seek } = player

  return (
    <section className="card meeting-transcript" aria-label="Transcripción de la reunión">
      <div className="player-head">
        <h3><AudioLines className="icon" size={18} aria-hidden="true" />Transcripción</h3>
        <p className="speaker-legend meta">
          <span><span className="speaker-chip is-me">Tú</span> tu micrófono</span>
          <span><span className="speaker-chip is-them">Participantes</span> el resto de la reunión</span>
        </p>
        {raw && <p className="meta player-note">Reunión larga: la transcripción se muestra tal como se transcribió, sin separar a cada persona.</p>}
      </div>

      {turns.length > 0 ? (
        <ol className={`turns player-turns${hasAudio ? ' is-seekable' : ''}`} ref={turnsRef} aria-label="Transcripción de la reunión">
          {turns.map((turn, i) => {
            const isMe = turn.speaker === 'Yo' || turn.speaker === 'Tú'
            const name = isMe ? 'Tú' : speakerDisplayLabel(speakerName.get(turn.speaker) ?? turn.speaker)
            const body = (
              <>
                <span className="meta turn-time num">{turn.time}</span>
                <span className="turn-body">
                  <span className={`speaker-chip ${isMe ? 'is-me' : 'is-them'}`} title={isMe ? 'Tu micrófono' : 'El resto de la reunión'}>{name}</span>
                  {' '}{turn.text}
                </span>
              </>
            )
            return (
              <li key={i} data-turn={i} className={`turn${i === activeTurn ? ' is-active' : ''}`} aria-current={i === activeTurn ? 'true' : undefined}>
                {hasAudio && turn.ms !== null ? (
                  <button className="turn-seek" onClick={() => seek(turn.ms!)} aria-label={`Escuchar desde ${turn.time}: ${name}`}>
                    {body}
                  </button>
                ) : (
                  <div className="turn-static">{body}</div>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="meta player-empty">La transcripción aparecerá aquí cuando la minuta esté lista.</p>
      )}
    </section>
  )
}

/** Bar plus transcript stacked, for any place that still wants the player as one block. */
export function MeetingPlayer(props: {
  meetingId: string
  meetingDate: string
  transcript: Transcript
}) {
  const player = useMeetingPlayer(props)
  return (
    <>
      <MeetingPlayerBar player={player} />
      <MeetingTranscript player={player} raw={props.transcript.raw} />
    </>
  )
}
