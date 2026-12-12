//! App state and the actions the view triggers. Network work runs on a tokio runtime and lands
//! back in the state through `AppHandle::update`, fenced by a session generation counter so a late
//! reply from a signed-out session can't touch the next one.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rune::{AppHandle, TextEdit, Tx};

use crate::audio::capture::{AudioEvent, Recorder};
use crate::audio::dsp::{Chunk, MAX_MINUTES, Track, chunk_path};
use crate::backend::appsync::{Meeting, Project, Task};
use crate::backend::config::BackendConfig;
use crate::backend::session::Session;
use crate::permissions::{self, Perm};

pub const MIC_SILENT: &str = if cfg!(target_os = "macos") {
    "Tu micrófono no está entregando audio. Revisa que esta app tenga permiso en Configuración del Sistema › Privacidad y seguridad › Micrófono."
} else {
    "Tu micrófono no está entregando audio. Revisa Configuración › Privacidad y seguridad › Micrófono y que no esté silenciado."
};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Screen {
    /// No backend configuration was found; the message says where to put it.
    NoConfig,
    /// Restoring a saved session.
    Starting,
    Login,
    Main,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Idle,
    Starting,
    Recording,
    Uploading,
    Processing,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tab {
    Meetings,
    Tasks,
}

/// Chunks waiting for the meeting to exist, and uploads in flight or failed.
#[derive(Default)]
struct Uploads {
    target: Option<(String, String)>,
    queued: Vec<Chunk>,
    in_flight: Vec<tokio::task::JoinHandle<Result<(), (Chunk, String)>>>,
}

pub struct Recording {
    recorder: Option<Recorder>,
    uploads: Arc<Mutex<Uploads>>,
    started: Instant,
    meeting_id: Option<String>,
    /// Chunks whose upload failed, kept in memory to retry.
    failed: Vec<Chunk>,
}

/// The permissions screen: what the system allows, and a live level test of both tracks.
pub struct Onboarding {
    pub mic: Perm,
    pub sys: Perm,
    /// Whether this computer can record the other participants at all.
    pub sys_supported: bool,
    test: Option<Recorder>,
    /// A live test is running (kept next to `test` so headless scenes can show it).
    pub testing: bool,
    pub test_starting: bool,
    pub test_seconds: u64,
    pub level_mic: f32,
    pub level_sys: f32,
    pub heard_mic: bool,
    pub heard_sys: bool,
    pub test_error: Option<String>,
}

impl Onboarding {
    pub fn new(mic: Perm, sys: Perm, sys_supported: bool) -> Self {
        Onboarding {
            mic,
            sys,
            sys_supported,
            test: None,
            testing: false,
            test_starting: false,
            test_seconds: 0,
            level_mic: 0.0,
            level_sys: 0.0,
            heard_mic: false,
            heard_sys: false,
            test_error: None,
        }
    }

    /// Missing permissions that the system reports (unknown ones are left to the live test).
    fn missing(&self) -> bool {
        self.mic != Perm::Granted && self.mic != Perm::Unknown
            || self.sys_supported && matches!(self.sys, Perm::Denied | Perm::NotDetermined)
    }
}

pub struct State {
    pub screen: Screen,
    pub cfg: Option<Arc<BackendConfig>>,
    pub config_error: String,
    pub session: Option<Session>,
    generation: u64,

    pub email: TextEdit,
    pub password: TextEdit,
    pub login_busy: bool,
    pub login_error: Option<String>,
    pub notice: Option<String>,

    pub projects: Vec<Project>,
    pub project_id: Option<String>,
    pub project_open: bool,
    pub title: TextEdit,
    pub capture_sys: bool,

    pub phase: Phase,
    pub recording: Option<Recording>,
    pub elapsed: u64,
    pub level_mic: f32,
    pub level_sys: f32,
    pub recording_sys: bool,
    /// Tracks whose stream died and is being rebuilt.
    pub reconnecting_mic: bool,
    pub reconnecting_sys: bool,
    /// Whether the microphone has delivered any non-zero sample in this recording.
    pub mic_heard: bool,
    pub uploaded: usize,
    pub rec_error: Option<String>,
    pub rec_notice: Option<String>,
    /// The microphone has delivered only exact zeros for a while (no permission, or muted).
    pub mic_silent: bool,
    pub can_retry: bool,
    pub last_created: Option<String>,

    pub onboarding: Option<Onboarding>,

    pub tab: Tab,
    pub meetings: Vec<Meeting>,
    pub tasks: Vec<Task>,
    pub data_loaded: bool,
    pub data_error: Option<String>,

    handle: Option<AppHandle<State>>,
    rt: Option<tokio::runtime::Handle>,
}

impl State {
    pub fn new(cfg: Result<BackendConfig, String>, handle: Option<AppHandle<State>>, rt: Option<tokio::runtime::Handle>) -> Self {
        let (cfg, config_error) = match cfg {
            Ok(c) => (Some(Arc::new(c)), String::new()),
            Err(e) => (None, e),
        };
        Self {
            screen: if cfg.is_some() { Screen::Starting } else { Screen::NoConfig },
            cfg,
            config_error,
            session: None,
            generation: 0,
            email: TextEdit::new(""),
            password: TextEdit::new(""),
            login_busy: false,
            login_error: None,
            notice: None,
            projects: Vec::new(),
            project_id: None,
            project_open: false,
            title: TextEdit::new(""),
            capture_sys: cfg!(any(target_os = "windows", target_os = "macos")),
            phase: Phase::Idle,
            recording: None,
            elapsed: 0,
            level_mic: 0.0,
            level_sys: 0.0,
            recording_sys: false,
            reconnecting_mic: false,
            reconnecting_sys: false,
            mic_heard: false,
            uploaded: 0,
            rec_error: None,
            rec_notice: None,
            mic_silent: false,
            can_retry: false,
            last_created: None,
            onboarding: None,
            tab: Tab::Meetings,
            meetings: Vec::new(),
            tasks: Vec::new(),
            data_loaded: false,
            data_error: None,
            handle,
            rt,
        }
    }

    pub fn web_url(&self) -> String {
        self.cfg.as_ref().map(|c| c.web_url.clone()).unwrap_or_else(|| crate::backend::config::PRODUCTION_WEB_URL.into())
    }

    pub fn project_name(&self, id: &str) -> &str {
        self.projects.iter().find(|p| p.id == id).map(|p| p.name.as_str()).unwrap_or("")
    }

    /// Runs `fut` on the runtime and applies its result to the state if the session is still current.
    fn run<T: Send + 'static>(
        &self,
        fut: impl Future<Output = T> + Send + 'static,
        apply: impl FnOnce(&mut State, T, &mut Tx) + Send + 'static,
    ) {
        let (Some(rt), Some(handle)) = (self.rt.clone(), self.handle.clone()) else { return };
        let generation = self.generation;
        rt.spawn(async move {
            let out = fut.await;
            handle.update_if(move |s, tx| {
                if s.generation != generation {
                    return false;
                }
                apply(s, out, tx);
                true
            });
        });
    }
}

// --- Session -------------------------------------------------------------------------------

pub fn restore(s: &mut State) {
    let Some(cfg) = s.cfg.clone() else { return };
    s.run(Session::restore(cfg), |s, result, tx| {
        tx.instant();
        match result {
            Ok(Some(session)) => signed_in(s, session),
            Ok(None) => s.screen = Screen::Login,
            Err(e) => {
                s.screen = Screen::Login;
                s.login_error = Some(e);
            }
        }
    });
}

pub fn sign_in(s: &mut State) {
    let Some(cfg) = s.cfg.clone() else { return };
    let email = s.email.text.trim().to_string();
    let password = s.password.text.to_string();
    if email.is_empty() || password.is_empty() {
        s.login_error = Some("Escribe tu correo y tu contraseña.".into());
        return;
    }
    s.login_busy = true;
    s.login_error = None;
    // Zeroized when the login future is dropped.
    let password = zeroize::Zeroizing::new(password);
    let login = async move { Session::sign_in(cfg, &email, &password).await };
    s.run(login, |s, result, _| {
        s.login_busy = false;
        match result {
            Ok((session, warning)) => {
                s.password = TextEdit::new("");
                s.notice = warning;
                signed_in(s, session);
            }
            Err(e) => s.login_error = Some(e),
        }
    });
}

fn signed_in(s: &mut State, session: Session) {
    s.session = Some(session);
    s.screen = Screen::Main;
    refresh(s);
    start_polling(s);
    let o = check_permissions();
    if o.missing() || !onboarding_marker().is_some_and(|p| p.exists()) {
        s.onboarding = Some(o);
    }
}

pub fn sign_out(s: &mut State) {
    if s.phase != Phase::Idle {
        return;
    }
    if let (Some(session), Some(rt)) = (s.session.take(), s.rt.clone()) {
        rt.spawn(async move { session.sign_out().await });
    }
    s.generation += 1;
    s.screen = Screen::Login;
    s.projects.clear();
    s.meetings.clear();
    s.tasks.clear();
    s.project_id = None;
    s.data_loaded = false;
    s.notice = None;
    s.last_created = None;
    close_onboarding(s);
    discard(s);
}

// --- Data ------------------------------------------------------------------------------------

type Data = (Result<Vec<Project>, String>, Result<Vec<Meeting>, String>, Result<Vec<Task>, String>);

pub fn refresh(s: &mut State) {
    let Some(session) = s.session.clone() else { return };
    s.run(
        async move { tokio::join!(session.projects(), session.meetings(), session.tasks()) },
        |s, data: Data, _| apply_data(s, data),
    );
}

fn apply_data(s: &mut State, (projects, meetings, tasks): Data) {
    let mut errors = Vec::new();
    match projects {
        Ok(p) => {
            if s.project_id.as_ref().is_none_or(|id| !p.iter().any(|x| &x.id == id)) {
                s.project_id = p.first().map(|x| x.id.clone());
            }
            s.projects = p;
        }
        Err(e) => errors.push(e),
    }
    match meetings {
        Ok(m) => s.meetings = m,
        Err(e) => errors.push(e),
    }
    match tasks {
        Ok(t) => s.tasks = t,
        Err(e) => errors.push(e),
    }
    s.data_loaded = true;
    s.data_error = errors.into_iter().next();
}

/// Refreshes every 5 s while a minuta is being generated, otherwise every 30 s.
fn start_polling(s: &mut State) {
    let (Some(rt), Some(handle)) = (s.rt.clone(), s.handle.clone()) else { return };
    let generation = s.generation;
    rt.spawn(async move {
        let mut since = 0u32;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            since += 5;
            let (tx, rx) = tokio::sync::oneshot::channel();
            handle.update_if(move |s, _| {
                let alive = s.generation == generation;
                let busy = s.meetings.iter().any(|m| m.status.as_deref() == Some("PROCESSING"));
                let _ = tx.send((alive, busy));
                false
            });
            let Ok((alive, busy)) = rx.await else { return };
            if !alive {
                return;
            }
            if busy || since >= 30 {
                since = 0;
                handle.update_if(move |s, _| {
                    if s.generation == generation {
                        refresh(s);
                    }
                    false
                });
            }
        }
    });
}

// --- Recording -------------------------------------------------------------------------------

pub fn start_recording(s: &mut State) {
    if s.phase != Phase::Idle {
        return;
    }
    let (Some(session), Some(project_id)) = (s.session.clone(), s.project_id.clone()) else {
        s.rec_error = Some("Elige un proyecto antes de grabar.".into());
        return;
    };
    let (Some(rt), Some(handle)) = (s.rt.clone(), s.handle.clone()) else { return };
    s.rec_error = None;
    s.rec_notice = None;
    s.mic_silent = false;
    s.last_created = None;
    s.phase = Phase::Starting;
    let capture_sys = s.capture_sys;
    let title = match s.title.text.trim() {
        "" => format!("Reunión {}", chrono::Local::now().format("%d-%m-%Y %H:%M")),
        t => t.to_string(),
    };
    let uploads = Arc::new(Mutex::new(Uploads::default()));
    let events = event_sink(uploads.clone(), session.clone(), rt.clone(), handle.clone(), s.generation);
    let task_session = session.clone();

    s.run(
        async move {
            let recorder = tokio::task::spawn_blocking(move || Recorder::start(capture_sys, events))
                .await
                .map_err(|e| e.to_string())??;
            let created = async {
                let identity_id = task_session.identity_id().await?;
                let meeting_id = task_session.create_meeting(&project_id, &title).await?;
                Ok::<_, String>((meeting_id, identity_id))
            }
            .await;
            match created {
                Ok(ids) => Ok((recorder, ids)),
                Err(e) => {
                    tokio::task::spawn_blocking(move || recorder.stop()).await.ok();
                    Err(e)
                }
            }
        },
        move |s, result, _| match result {
            Ok((recorder, (meeting_id, identity_id))) => {
                s.recording_sys = recorder.capturing_sys;
                let levels = recorder.levels.clone();
                s.recording = Some(Recording {
                    recorder: Some(recorder),
                    uploads: uploads.clone(),
                    started: Instant::now(),
                    meeting_id: Some(meeting_id.clone()),
                    failed: Vec::new(),
                });
                s.phase = Phase::Recording;
                s.elapsed = 0;
                s.uploaded = 0;
                s.mic_heard = false;
                s.reconnecting_mic = false;
                s.reconnecting_sys = false;
                set_target(&uploads, &session, &rt, &handle, s.generation, meeting_id, identity_id);
                start_ticker(s, levels);
            }
            Err(e) => {
                s.phase = Phase::Idle;
                s.rec_error = Some(e);
            }
        },
    );
}

/// The recorder's callback: queues chunks until the meeting exists, then uploads them.
fn event_sink(
    uploads: Arc<Mutex<Uploads>>,
    session: Session,
    rt: tokio::runtime::Handle,
    handle: AppHandle<State>,
    generation: u64,
) -> impl Fn(AudioEvent) + Send + 'static {
    move |event| match event {
        AudioEvent::Chunk(chunk) => {
            let mut u = uploads.lock().expect("uploads");
            match u.target.clone() {
                Some((meeting_id, identity_id)) => {
                    let task = spawn_upload(&session, &rt, &handle, generation, &meeting_id, &identity_id, chunk);
                    u.in_flight.push(task);
                }
                None => u.queued.push(chunk),
            }
        }
        AudioEvent::Reconnecting(track) | AudioEvent::Reconnected(track) => {
            let on = matches!(event, AudioEvent::Reconnecting(_));
            handle.update_if(move |s, _| {
                if s.generation != generation {
                    return false;
                }
                match track {
                    Track::Mic => s.reconnecting_mic = on,
                    Track::Sys => s.reconnecting_sys = on,
                }
                true
            });
        }
        AudioEvent::SysLost(e) => {
            handle.update_if(move |s, _| {
                if s.generation != generation {
                    return false;
                }
                s.recording_sys = false;
                s.reconnecting_sys = false;
                s.rec_notice = Some(format!("Se perdió el audio de los demás ({e}). Sigo grabando solo tu micrófono."));
                true
            });
        }
        AudioEvent::MicError(e) => {
            handle.update_if(move |s, _| {
                if s.generation != generation {
                    return false;
                }
                s.reconnecting_mic = false;
                s.rec_notice = Some(format!("Se perdió el micrófono ({e}). Conéctalo de nuevo y vuelve a grabar."));
                true
            });
        }
    }
}

fn set_target(
    uploads: &Arc<Mutex<Uploads>>,
    session: &Session,
    rt: &tokio::runtime::Handle,
    handle: &AppHandle<State>,
    generation: u64,
    meeting_id: String,
    identity_id: String,
) {
    let mut u = uploads.lock().expect("uploads");
    let queued = std::mem::take(&mut u.queued);
    for chunk in queued {
        let task = spawn_upload(session, rt, handle, generation, &meeting_id, &identity_id, chunk);
        u.in_flight.push(task);
    }
    u.target = Some((meeting_id, identity_id));
}

fn spawn_upload(
    session: &Session,
    rt: &tokio::runtime::Handle,
    handle: &AppHandle<State>,
    generation: u64,
    meeting_id: &str,
    identity_id: &str,
    chunk: Chunk,
) -> tokio::task::JoinHandle<Result<(), (Chunk, String)>> {
    let key = chunk_path(identity_id, meeting_id, chunk.start_ms, chunk.track);
    let (session, handle) = (session.clone(), handle.clone());
    rt.spawn(async move {
        match session.upload(&key, chunk.wav.clone()).await {
            Ok(()) => {
                handle.update_if(move |s, _| {
                    if s.generation != generation {
                        return false;
                    }
                    s.uploaded += 1;
                    true
                });
                Ok(())
            }
            Err(e) => Err((chunk, e)),
        }
    })
}

/// Updates the clock and meters five times a second, and stops at the time limit.
fn start_ticker(s: &State, levels: Arc<crate::audio::capture::Levels>) {
    let (Some(rt), Some(handle)) = (s.rt.clone(), s.handle.clone()) else { return };
    rt.spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let (tx, rx) = tokio::sync::oneshot::channel();
            let levels = levels.clone();
            handle.update_if(move |s, _| {
                let Some(rec) = s.recording.as_ref().filter(|_| s.phase == Phase::Recording) else {
                    let _ = tx.send(false);
                    return false;
                };
                s.elapsed = rec.started.elapsed().as_secs();
                s.level_mic = levels.get(Track::Mic);
                s.level_sys = levels.get(Track::Sys);
                s.mic_heard |= s.level_mic > 0.0;
                // Exact digital silence is what a denied or muted microphone delivers.
                s.mic_silent = s.elapsed >= 5 && !s.mic_heard && !s.reconnecting_mic;
                let _ = tx.send(true);
                if s.elapsed >= MAX_MINUTES * 60 {
                    stop_recording(s);
                }
                true
            });
            if rx.await != Ok(true) {
                return;
            }
        }
    });
}

pub fn stop_recording(s: &mut State) {
    if s.phase != Phase::Recording {
        return;
    }
    let Some(rec) = s.recording.as_mut() else { return };
    let recorder = rec.recorder.take();
    let duration = rec.started.elapsed().as_secs();
    s.elapsed = duration;
    s.phase = Phase::Uploading;
    s.level_mic = 0.0;
    s.level_sys = 0.0;
    let uploads = rec.uploads.clone();
    s.run(
        async move {
            if let Some(r) = recorder {
                // Flushes the last blocks through the event sink before returning.
                tokio::task::spawn_blocking(move || r.stop()).await.ok();
            }
            wait_uploads(&uploads).await
        },
        move |s, failed, _| after_uploads(s, failed, duration),
    );
}

async fn wait_uploads(uploads: &Arc<Mutex<Uploads>>) -> Vec<(Chunk, String)> {
    let tasks = std::mem::take(&mut uploads.lock().expect("uploads").in_flight);
    let mut failed = Vec::new();
    for t in tasks {
        if let Ok(Err(f)) = t.await {
            failed.push(f);
        }
    }
    failed
}

fn after_uploads(s: &mut State, failed: Vec<(Chunk, String)>, duration: u64) {
    if let Some((_, e)) = failed.first() {
        let e = e.clone();
        if let Some(rec) = s.recording.as_mut() {
            rec.failed = failed.into_iter().map(|(c, _)| c).collect();
        }
        s.phase = Phase::Idle;
        s.can_retry = true;
        s.rec_error = Some(format!("{e} El audio sigue en memoria: puedes reintentar."));
        return;
    }
    let Some(session) = s.session.clone() else { return };
    let Some(meeting_id) = s.recording.as_ref().and_then(|r| r.meeting_id.clone()) else { return };
    s.phase = Phase::Processing;
    let id = meeting_id.clone();
    s.run(async move { session.finish_meeting(&id, duration).await }, move |s, result, _| match result {
        Ok(()) => {
            s.recording = None;
            s.phase = Phase::Idle;
            s.can_retry = false;
            s.title = TextEdit::new("");
            s.last_created = Some(meeting_id);
            s.tab = Tab::Meetings;
            refresh(s);
        }
        Err(e) => {
            s.phase = Phase::Idle;
            s.can_retry = true;
            s.rec_error = Some(e);
        }
    });
}

/// Retries failed uploads (still in memory) and then the processing call.
pub fn retry(s: &mut State) {
    let Some(rec) = s.recording.as_mut() else { return };
    let failed = std::mem::take(&mut rec.failed);
    let uploads = rec.uploads.clone();
    let duration = s.elapsed;
    let (Some(session), Some(rt), Some(handle)) = (s.session.clone(), s.rt.clone(), s.handle.clone()) else { return };
    {
        let mut u = uploads.lock().expect("uploads");
        if let Some((meeting_id, identity_id)) = u.target.clone() {
            for chunk in failed {
                let task = spawn_upload(&session, &rt, &handle, s.generation, &meeting_id, &identity_id, chunk);
                u.in_flight.push(task);
            }
        }
    }
    s.rec_error = None;
    s.can_retry = false;
    s.phase = Phase::Uploading;
    s.run(async move { wait_uploads(&uploads).await }, move |s, failed, _| after_uploads(s, failed, duration));
}

/// Abandons a failed recording (its audio is dropped from memory).
pub fn discard(s: &mut State) {
    s.recording = None;
    s.can_retry = false;
    s.rec_error = None;
    s.phase = Phase::Idle;
}

// --- Permissions -----------------------------------------------------------------------------

/// Written when the user closes the permissions screen, so it only opens again when something is missing.
fn onboarding_marker() -> Option<std::path::PathBuf> {
    if cfg!(test) {
        return None;
    }
    crate::backend::config::user_config_path().map(|p| p.with_file_name("permisos-revisados"))
}

fn check_permissions() -> Onboarding {
    let sys_supported = permissions::system_audio_supported();
    let sys = if sys_supported { permissions::system_audio() } else { Perm::Unsupported };
    Onboarding::new(permissions::microphone(), sys, sys_supported)
}

pub fn open_onboarding(s: &mut State) {
    if s.phase == Phase::Idle && s.onboarding.is_none() {
        s.onboarding = Some(check_permissions());
    }
}

pub fn close_onboarding(s: &mut State) {
    stop_test(s);
    if s.onboarding.take().is_some()
        && let Some(path) = onboarding_marker()
    {
        let _ = path.parent().map(std::fs::create_dir_all);
        let _ = std::fs::write(path, b"1");
    }
}

/// Reads the permissions again, keeping what the live test already proved.
pub fn recheck_permissions(s: &mut State) {
    let fresh = check_permissions();
    let Some(o) = s.onboarding.as_mut() else { return };
    o.mic = if o.heard_mic { Perm::Granted } else { fresh.mic };
    o.sys = if o.heard_sys { Perm::Granted } else { fresh.sys };
}

pub fn request_microphone(s: &mut State) {
    let Some(handle) = s.handle.clone() else { return };
    permissions::request_microphone(move |_| {
        handle.update(|s, _| recheck_permissions(s));
    });
}

/// Records both tracks without uploading anything, to show the levels. Starting the system audio
/// capture is also what makes macOS ask for "Grabación de audio del sistema".
pub fn start_test(s: &mut State) {
    let (Some(rt), Some(handle)) = (s.rt.clone(), s.handle.clone()) else { return };
    let Some(o) = s.onboarding.as_mut() else { return };
    if o.test.is_some() || o.test_starting {
        return;
    }
    o.test_starting = true;
    o.test_error = None;
    let capture_sys = o.sys_supported;
    let generation = s.generation;
    rt.spawn(async move {
        let started = tokio::task::spawn_blocking(move || Recorder::start(capture_sys, |_| {}))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        let (tx, rx) = tokio::sync::oneshot::channel();
        handle.update(move |s, _| {
            let Some(o) = s.onboarding.as_mut().filter(|_| s.generation == generation) else {
                // Closed meanwhile: hand the recorder back to be stopped off the UI thread.
                let _ = tx.send(started.ok());
                return;
            };
            o.test_starting = false;
            match started {
                Ok(recorder) => {
                    o.test_seconds = 0;
                    o.heard_mic = false;
                    o.heard_sys = false;
                    o.test = Some(recorder);
                    o.testing = true;
                }
                Err(e) => o.test_error = Some(e),
            }
            let _ = tx.send(None);
        });
        if let Ok(Some(orphan)) = rx.await {
            tokio::task::spawn_blocking(move || orphan.stop());
            return;
        }
        // Meters ten times a second, for up to two minutes.
        for tick in 0u64.. {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let (tx, rx) = tokio::sync::oneshot::channel();
            handle.update_if(move |s, _| {
                let Some(o) = s.onboarding.as_mut() else {
                    let _ = tx.send(false);
                    return false;
                };
                let Some(rec) = o.test.as_ref() else {
                    let _ = tx.send(false);
                    return false;
                };
                o.level_mic = rec.levels.get(Track::Mic);
                o.level_sys = rec.levels.get(Track::Sys);
                o.test_seconds = tick / 10;
                if o.level_mic > 0.0 {
                    o.heard_mic = true;
                    o.mic = Perm::Granted;
                }
                // A tap without permission delivers silence, so only real sound proves it.
                if o.level_sys > 0.0 {
                    o.heard_sys = true;
                    o.sys = Perm::Granted;
                }
                let _ = tx.send(true);
                if tick >= 1200 {
                    stop_test(s);
                }
                true
            });
            if rx.await != Ok(true) {
                return;
            }
        }
    });
}

pub fn stop_test(s: &mut State) {
    let Some(o) = s.onboarding.as_mut() else { return };
    o.level_mic = 0.0;
    o.level_sys = 0.0;
    o.testing = false;
    if let Some(recorder) = o.test.take() {
        match s.rt.as_ref() {
            Some(rt) => drop(rt.spawn_blocking(move || recorder.stop())),
            None => recorder.stop(),
        }
    }
}
