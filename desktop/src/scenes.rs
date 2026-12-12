//! Headless scenes for `--snap` / `--tree`: fixed sample data, no network.

use crate::app::{Onboarding, Phase, Screen, State, Tab};
use crate::permissions::Perm;
use crate::backend::appsync::{Meeting, Project, Task};

type Scene = (&'static str, fn(&mut State));

pub const SCENES: &[Scene] = &[
    ("login", login),
    ("login-error", login_error),
    ("main", main),
    ("recording", recording),
    ("recording-reconnecting", recording_reconnecting),
    ("processing", processing),
    ("upload-error", upload_error),
    ("tasks", tasks),
    ("no-config", no_config),
    ("permissions", permissions),
    ("permissions-test", permissions_test),
    ("permissions-denied", permissions_denied),
    ("permissions-old-macos", permissions_old_macos),
];

fn login(s: &mut State) {
    s.screen = Screen::Login;
}

fn login_error(s: &mut State) {
    s.screen = Screen::Login;
    s.email = rune::TextEdit::new("ana@ejemplo.com");
    s.login_error = Some("Correo o contraseña incorrectos.".into());
}

fn sample(s: &mut State) {
    s.screen = Screen::Main;
    s.data_loaded = true;
    s.projects = vec![
        Project { id: "p1".into(), name: "Lanzamiento app".into() },
        Project { id: "p2".into(), name: "Operaciones".into() },
    ];
    s.project_id = Some("p1".into());
    let meeting = |id: &str, title: &str, status: &str, at: &str, dur: i64, err: Option<&str>| Meeting {
        id: id.into(),
        project_id: "p1".into(),
        title: title.into(),
        status: Some(status.into()),
        started_at: Some(at.into()),
        duration_sec: Some(dur),
        error_message: err.map(Into::into),
        created_at: None,
    };
    s.meetings = vec![
        meeting("m1", "Planificación semanal", "PROCESSING", "2026-12-12T15:00:00Z", 1820, None),
        meeting("m2", "Revisión de diseño", "DONE", "2026-12-11T13:30:00Z", 2410, None),
        meeting("m3", "Llamada con proveedor", "ERROR", "2026-12-10T18:00:00Z", 300, Some("No se detectó voz en la grabación.")),
    ];
    let task = |id: &str, title: &str, status: &str, who: Option<&str>, due: Option<&str>, source: &str| Task {
        id: id.into(),
        project_id: "p1".into(),
        title: title.into(),
        status: Some(status.into()),
        assignee: who.map(Into::into),
        due_date: due.map(Into::into),
        source: Some(source.into()),
        sort_order: None,
        created_at: None,
    };
    s.tasks = vec![
        task("t1", "Preparar el instalador de Windows", "TODO", Some("Marta"), Some("2026-12-18"), "MEETING"),
        task("t2", "Revisar el manual de usuario", "TODO", None, Some("2026-12-17"), "USER"),
        task("t3", "Resumir comentarios del piloto", "IN_PROGRESS", Some("Agente"), None, "AGENT"),
        task("t4", "Enviar la minuta al cliente", "DONE", Some("Luis"), None, "MEETING"),
    ];
}

fn main(s: &mut State) {
    sample(s);
}

fn recording(s: &mut State) {
    sample(s);
    s.phase = Phase::Recording;
    s.elapsed = 754;
    s.level_mic = 0.18;
    s.level_sys = 0.05;
    s.recording_sys = true;
    s.uploaded = 7;
}

fn recording_reconnecting(s: &mut State) {
    recording(s);
    s.level_sys = 0.0;
    s.reconnecting_sys = true;
    s.uploaded = 0;
}

fn processing(s: &mut State) {
    sample(s);
    s.phase = Phase::Uploading;
    s.uploaded = 12;
}

fn upload_error(s: &mut State) {
    sample(s);
    s.rec_error = Some("No se pudo subir un tramo de audio: sin conexión. El audio sigue en memoria: puedes reintentar.".into());
    s.can_retry = true;
}

fn tasks(s: &mut State) {
    sample(s);
    s.tab = Tab::Tasks;
}

fn no_config(s: &mut State) {
    s.screen = Screen::NoConfig;
    s.config_error = "No encuentro la configuración del servidor (minuta-facilito.json). Genérala con \"minuta-facilito import-config amplify_outputs.json\" y déjala en:\n• C:\\Program Files\\MinutaFacilito\\minuta-facilito.json\n• C:\\Users\\ana\\AppData\\Roaming\\MinutaFacilito\\minuta-facilito.json".into();
}

fn permissions(s: &mut State) {
    sample(s);
    s.onboarding = Some(Onboarding::new(Perm::NotDetermined, Perm::NotDetermined, true));
}

fn permissions_test(s: &mut State) {
    sample(s);
    let mut o = Onboarding::new(Perm::Granted, Perm::Granted, true);
    o.testing = true;
    o.test_seconds = 6;
    o.level_mic = 0.21;
    o.level_sys = 0.06;
    o.heard_mic = true;
    o.heard_sys = true;
    s.onboarding = Some(o);
}

fn permissions_denied(s: &mut State) {
    sample(s);
    let mut o = Onboarding::new(Perm::Denied, Perm::Denied, true);
    o.testing = true;
    o.test_seconds = 5;
    s.onboarding = Some(o);
}

fn permissions_old_macos(s: &mut State) {
    sample(s);
    s.onboarding = Some(Onboarding::new(Perm::Granted, Perm::Unsupported, false));
}
