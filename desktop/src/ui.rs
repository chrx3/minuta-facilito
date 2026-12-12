//! The view: login, the recorder and a side panel with recent meetings and tasks by column.

use rune::{Color, Cx, El, ScrollSpec, TextEdit, TextStyle, Tx, col, el, row, text, text_input};
use rune_kit_core::{Button, ButtonVariant, Callout, ControlSize, Kit, Select, SelectAppearance, SelectOption, Spinner, Switch};

use crate::app::{self, Onboarding, Phase, Screen, State, Tab};
use crate::audio::dsp::MAX_MINUTES;
use crate::permissions::{self, Perm};
use crate::theme::{Tokens, kit, tokens};

const H1: TextStyle = TextStyle::new(20.0, 650.0);
const H2: TextStyle = TextStyle::new(15.0, 600.0);
const BODY: TextStyle = TextStyle::new(13.5, 400.0);
const SMALL: TextStyle = TextStyle::new(12.0, 400.0);
const STRONG: TextStyle = TextStyle::new(13.5, 600.0);
const CLOCK: TextStyle = TextStyle::new(30.0, 600.0);

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let t = tokens(cx.system_dark());
    let k = kit(&t);
    let mut layer = Vec::new();
    let body = match s.screen {
        Screen::NoConfig => no_config(s, &t, &k),
        Screen::Starting => centered(&t, row().gap(10.0).center_y().child(Spinner::new().build(&k)).child(muted(&t, "Abriendo tu sesión…"))),
        Screen::Login => login(s, &t, &k),
        Screen::Main => main_screen(s, &t, &k, &mut layer),
    };
    col().key("root").w_full().h_full().fill(t.bg).child(body).children(layer)
}

fn muted(t: &Tokens, s: impl Into<String>) -> El {
    text(s.into()).font(SMALL).color(t.muted).wrap()
}

fn centered(t: &Tokens, child: El) -> El {
    col().w_full().h_full().center().fill(t.bg).child(child)
}

fn card(t: &Tokens) -> El {
    col().padding(20.0).gap(14.0).radius(14.0).fill(t.surface).border(1.0, t.border)
}

fn brand(t: &Tokens) -> El {
    row()
        .gap(8.0)
        .center_y()
        .child(el().size(10.0, 10.0).radius(5.0).fill(t.accent))
        .child(text("Minuta Facilito").font(H2).color(t.text))
}

/// A text label centered in a fixed-height capsule.
fn capsule(label: impl Into<String>, style: TextStyle, fg: Color, bg: Color, h: f32) -> El {
    row().h(h).px(h * 0.4).center().radius(h / 2.0).fill(bg).child(text(label.into()).font(style).color(fg))
}

/// A filled primary action (the kit's danger variant is outlined, the web's record button is solid).
fn solid_button(key: &str, label: &str, fill: Color, fg: Color, enabled: bool, dot: bool, on_press: fn(&mut State)) -> El {
    let mut b = row()
        .key(key)
        .role("button")
        .label(label)
        .focusable(enabled)
        .disabled(!enabled)
        .press_on_return()
        .h(48.0)
        .px(22.0)
        .gap(10.0)
        .center()
        .radius(12.0)
        .fill(if enabled { fill } else { fill.alpha(0.45) });
    if dot {
        b = b.child(el().size(10.0, 10.0).radius(5.0).fill(fg));
    }
    b = b.child(text(label.to_string()).font(TextStyle::new(15.0, 600.0)).color(fg));
    if enabled {
        b = b.hover_fill(fill.brightness(1.08)).press_fill(fill.brightness(0.92)).on_press(move |s: &mut State| on_press(s));
    }
    b
}

fn danger(e: &str, k: &Kit) -> El {
    Callout::danger().description(e.to_string()).role("alert").build(k)
}

fn field(t: &Tokens, edit: &TextEdit, key: &str, label: &str, placeholder: &str) -> El {
    text_input(edit, BODY)
        .single_line()
        .key(key)
        .label(label)
        .placeholder(placeholder, t.muted)
        .color(t.text)
        .w_full()
        .px(12.0)
        .py(10.0)
        .radius(10.0)
        .fill(t.surface)
        .border(1.0, t.border)
        .focus_ring(2.0, 1.0, t.accent)
}

// --- Screens ---------------------------------------------------------------------------------

fn no_config(s: &State, t: &Tokens, k: &Kit) -> El {
    centered(
        t,
        card(t)
            .w(560.0)
            .child(brand(t))
            .child(text("Falta la configuración del servidor").font(H1).color(t.text))
            .child(Callout::warning().description(s.config_error.clone()).build(k))
            .child(muted(t, "Revisa desktop/README.md: \"Configuración\".")),
    )
}

fn login(s: &State, t: &Tokens, k: &Kit) -> El {
    let email = field(t, &s.email, "login/email", "Correo", "tu@correo.com")
        .on_edit(|s: &mut State| &mut s.email)
        .on_submit(|_: &mut State, tx: &mut Tx| {
            tx.focus("login/password", false);
        });
    let password = field(t, &s.password, "login/password", "Contraseña", "Contraseña")
        .on_edit(|s: &mut State| &mut s.password)
        .on_submit(|s: &mut State, _: &mut Tx| app::sign_in(s))
        .secure();
    let submit = solid_button(
        "login/submit",
        if s.login_busy { "Entrando…" } else { "Entrar" },
        t.accent,
        t.on_accent,
        !s.login_busy,
        false,
        app::sign_in,
    )
    .h(42.0);
    let web = s.web_url();
    let mut form = card(t)
        .key("login")
        .w(380.0)
        .child(brand(t))
        .child(
            col()
                .gap(4.0)
                .child(text("Inicia sesión").font(H1).color(t.text))
                .child(muted(t, "Usa la misma cuenta que en la web.")),
        )
        .child(label(t, "Correo"))
        .child(email)
        .child(label(t, "Contraseña"))
        .child(password);
    if let Some(e) = &s.login_error {
        form = form.child(danger(e, k));
    }
    form = form.child(submit.w_full()).child(
        text("¿No tienes cuenta? Créala en la web")
            .key("login/signup")
            .role("link")
            .focusable(true)
            .font(SMALL)
            .color(t.accent_text)
            .on_press(move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url(&web);
            }),
    );
    centered(t, form)
}

fn label(t: &Tokens, s: &str) -> El {
    text(s.to_string()).font(TextStyle::new(12.5, 550.0)).color(t.text)
}

fn main_screen(s: &State, t: &Tokens, k: &Kit, layer: &mut Vec<El>) -> El {
    let email = s.session.as_ref().map(|x| x.email.clone()).unwrap_or_default();
    let web = s.web_url();
    let top = row()
        .key("topbar")
        .w_full()
        .h(56.0)
        .px(20.0)
        .gap(12.0)
        .center_y()
        .fill(t.surface)
        .border(1.0, t.border)
        .child(brand(t))
        .child(el().grow(1.0))
        .child(text(email).font(SMALL).color(t.muted).shrink().truncate())
        .child(
            Button::new("Permisos y audio")
                .variant(ButtonVariant::Ghost)
                .disabled(s.phase != Phase::Idle || s.onboarding.is_some())
                .on_press(|s: &mut State| app::open_onboarding(s))
                .build(k)
                .key("help"),
        )
        .child(
            Button::new("Abrir en la web")
                .variant(ButtonVariant::Outline)
                .on_press(move |_: &mut State, tx: &mut Tx| {
                    let _ = tx.open_url(&web);
                })
                .build(k),
        )
        .child(
            Button::new("Cerrar sesión")
                .variant(ButtonVariant::Ghost)
                .disabled(s.phase != Phase::Idle)
                .on_press(|s: &mut State| app::sign_out(s))
                .build(k),
        );
    if let Some(o) = &s.onboarding {
        let content = col()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .padding(20.0)
            .child(
                col()
                    .w_full()
                    .grow(1.0)
                    .min_h(0.0)
                    .child(row().w_full().child(el().grow(1.0)).child(onboarding(o, t, k)).child(el().grow(1.0)))
                    .scroll(ScrollSpec { stick_bottom: false }),
            );
        return col().w_full().h_full().child(top).child(content);
    }
    let mut main = col().grow(1.0).shrink().min_h(0.0).gap(14.0);
    if let Some(n) = &s.notice {
        main = main.child(Callout::warning().description(n.clone()).build(k));
    }
    main = main.child(recorder(s, t, k, layer));
    let content = row()
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .padding(20.0)
        .gap(20.0)
        .child(main.scroll(ScrollSpec { stick_bottom: false }))
        .child(side_panel(s, t, k));
    col().w_full().h_full().child(top).child(content)
}

// --- Permissions ---------------------------------------------------------------------------

fn perm_pill(t: &Tokens, perm: Perm, unknown: &str) -> El {
    let (label, fg, bg) = match perm {
        Perm::Granted => ("Concedido", t.accent_text, t.accent_soft),
        Perm::Denied => ("Falta", t.danger, t.danger_soft),
        Perm::NotDetermined => ("Sin pedir", t.warn, t.warn_soft),
        Perm::Unknown => (unknown, t.muted, t.surface_3),
        Perm::Unsupported => ("No disponible", t.muted, t.surface_3),
    };
    capsule(label, TextStyle::new(12.0, 600.0), fg, bg, 24.0)
}

fn permission_row(t: &Tokens, key: &str, title: &str, description: &str, status: El, actions: Vec<El>) -> El {
    let has_actions = !actions.is_empty();
    let r = col()
        .key(key)
        .gap(10.0)
        .padding(12.0)
        .radius(12.0)
        .border(1.0, t.border)
        .child(
            row()
                .gap(12.0)
                .center_y()
                .child(
                    col()
                        .gap(3.0)
                        .grow(1.0)
                        .shrink()
                        .child(text(title.to_string()).font(STRONG).color(t.text))
                        .child(muted(t, description.to_string())),
                )
                .child(status),
        );
    if has_actions { r.child(row().gap(8.0).children(actions)) } else { r }
}

fn settings_button(k: &Kit, url: &'static str) -> El {
    Button::new("Abrir Configuración")
        .variant(ButtonVariant::Outline)
        .on_press(move |_: &mut State| permissions::open_settings(url))
        .build(k)
}

fn onboarding(o: &Onboarding, t: &Tokens, k: &Kit) -> El {
    let mac = cfg!(target_os = "macos");
    let busy = o.testing || o.test_starting;

    let mut mic_actions = Vec::new();
    if o.mic == Perm::NotDetermined && mac {
        mic_actions.push(
            Button::new("Permitir")
                .variant(ButtonVariant::Contrast)
                .on_press(|s: &mut State| app::request_microphone(s))
                .build(k)
                .key("allow-mic"),
        );
    }
    if o.mic != Perm::Granted {
        mic_actions.push(settings_button(k, permissions::MIC_SETTINGS).key("settings-mic"));
    }
    let mic_text = if mac {
        "Para grabar tu voz (Yo)."
    } else {
        "Para grabar tu voz (Yo). En Configuración activa también \"Permitir que las aplicaciones de escritorio accedan al micrófono\"."
    };
    let mic = permission_row(t, "perm-mic", "Micrófono", mic_text, perm_pill(t, o.mic, "Se confirma con la prueba"), mic_actions);

    let sys = if !o.sys_supported {
        permission_row(
            t,
            "perm-sys",
            "Audio de los demás",
            "Tu macOS es anterior a 14.2: solo se grabará tu micrófono. Actualiza macOS para grabar también a los demás.",
            perm_pill(t, Perm::Unsupported, ""),
            Vec::new(),
        )
    } else if mac {
        let mut actions = Vec::new();
        if matches!(o.sys, Perm::NotDetermined | Perm::Unknown) && !busy {
            actions.push(
                Button::new("Permitir")
                    .variant(ButtonVariant::Contrast)
                    .on_press(|s: &mut State| app::start_test(s))
                    .build(k)
                    .key("allow-sys"),
            );
        }
        if o.sys != Perm::Granted {
            actions.push(settings_button(k, permissions::SYSTEM_AUDIO_SETTINGS).key("settings-sys"));
        }
        permission_row(
            t,
            "perm-sys",
            "Grabación de audio del sistema",
            "Para grabar a los demás (Ellos): lo que suena en tu Mac. macOS lo pide al iniciar la prueba.",
            perm_pill(t, o.sys, "Se confirma con la prueba"),
            actions,
        )
    } else {
        permission_row(
            t,
            "perm-sys",
            "Audio de los demás",
            "Windows no pide permiso para esto. Confírmalo con la prueba: pon un video y mira la barra Ellos.",
            perm_pill(t, if o.heard_sys { Perm::Granted } else { Perm::Unknown }, "Pendiente de prueba"),
            Vec::new(),
        )
    };

    let silent = o.testing && o.test_seconds >= 4;
    let mic_note = if o.heard_mic {
        Some("Te escuchamos")
    } else if silent {
        Some("Silencio total: revisa el permiso")
    } else {
        None
    };
    let sys_note = if o.heard_sys {
        Some("Escuchamos a los demás")
    } else if silent {
        Some("Pon un video o música")
    } else {
        None
    };
    let test_button = if o.test_starting {
        Button::new("Preparando…").variant(ButtonVariant::Contrast).disabled(true).build(k)
    } else if o.testing {
        Button::new("Detener prueba").variant(ButtonVariant::Outline).on_press(|s: &mut State| app::stop_test(s)).build(k)
    } else {
        Button::new("Probar audio").variant(ButtonVariant::Contrast).on_press(|s: &mut State| app::start_test(s)).build(k)
    };
    let mut test = col()
        .key("level-test")
        .gap(10.0)
        .padding(12.0)
        .radius(12.0)
        .fill(t.surface_2)
        .child(
            col()
                .gap(3.0)
                .child(text("Prueba de audio").font(STRONG).color(t.text))
                .child(muted(t, "Habla y pon un video: las dos barras deberían moverse. No se sube nada. Usa audífonos, así tu micrófono no capta a los demás.")),
        )
        .child(meter(t, "test-mic", "Yo", o.level_mic, mic_note));
    if o.sys_supported {
        test = test.child(meter(t, "test-sys", "Ellos", o.level_sys, sys_note));
    }
    test = test.child(row().child(test_button.key("test")));
    if let Some(e) = &o.test_error {
        test = test.child(danger(e, k));
    }

    card(t)
        .key("onboarding")
        .gap(12.0)
        .w(640.0)
        .child(
            col()
                .gap(4.0)
                .child(text("Antes de grabar").font(H1).color(t.text))
                .child(muted(t, "Revisa que la app pueda escucharte a ti y a los demás. Vuelve aquí cuando quieras desde \"Permisos y audio\".")),
        )
        .child(mic)
        .child(sys)
        .child(test)
        .child(
            row()
                .gap(8.0)
                .center_y()
                .child(Button::new("Volver a comprobar").variant(ButtonVariant::Ghost).on_press(|s: &mut State| app::recheck_permissions(s)).build(k).key("recheck"))
                .child(el().grow(1.0))
                .child(solid_button("onboarding-done", "Listo", t.accent, t.on_accent, true, false, app::close_onboarding).h(42.0)),
        )
}

// --- Recorder --------------------------------------------------------------------------------

fn recorder(s: &State, t: &Tokens, k: &Kit, layer: &mut Vec<El>) -> El {
    let mut c = card(t).key("recorder").w_full();
    if s.phase == Phase::Recording {
        c = c.border(1.5, t.rec.alpha(0.6));
    }
    c = match s.phase {
        Phase::Idle | Phase::Starting => c.child(recorder_form(s, t, k, layer)),
        Phase::Recording => c.child(recording_live(s, t, k)),
        Phase::Uploading | Phase::Processing => c.child(waiting(s, t, k)),
    };
    if let Some(e) = &s.rec_error {
        c = c.child(danger(e, k));
        if s.can_retry {
            c = c.child(
                row()
                    .gap(8.0)
                    .child(Button::new("Reintentar").variant(ButtonVariant::Contrast).on_press(|s: &mut State| app::retry(s)).build(k))
                    .child(Button::new("Descartar grabación").variant(ButtonVariant::Ghost).on_press(|s: &mut State| app::discard(s)).build(k)),
            );
        }
    }
    c
}

fn recorder_form(s: &State, t: &Tokens, k: &Kit, layer: &mut Vec<El>) -> El {
    let head = row()
        .gap(12.0)
        .child(col().size(40.0, 40.0).radius(12.0).center().fill(t.accent_soft).child(el().size(12.0, 12.0).radius(6.0).fill(t.accent)))
        .child(
            col()
                .gap(3.0)
                .shrink()
                .child(text("Nueva reunión").font(H2).color(t.text))
                .child(muted(t, "Graba tu micrófono y, si quieres, a los demás participantes. Al terminar, generamos la minuta.")),
        );

    let options: Vec<SelectOption> = s.projects.iter().map(|p| SelectOption::new(p.id.clone(), p.name.clone())).collect();
    let project = if s.projects.is_empty() && s.data_loaded {
        Callout::info().description("Aún no tienes proyectos. Crea uno en la web y vuelve.".to_string()).build(k)
    } else {
        Select::options("project", &options)
            .label("Proyecto")
            .appearance(SelectAppearance::Field)
            .control_size(ControlSize::Large)
            .placeholder("Elige un proyecto")
            .current(s.project_id.as_deref())
            .open(s.project_open)
            .on_toggle(|s: &mut State| s.project_open = !s.project_open)
            .on_close(|s: &mut State| s.project_open = false)
            .on_choose(|s: &mut State, id: &str, _: &mut Tx| {
                s.project_id = Some(id.to_string());
                s.project_open = false;
            })
            .build(k, layer)
    };

    let title = field(t, &s.title, "title", "Título de la reunión", "Título (opcional)").on_edit(|s: &mut State| &mut s.title);

    let others_hint = if cfg!(target_os = "macos") {
        "Todo lo que suena en tu Mac (Zoom, Meet, Teams…). Requiere macOS 14.2 o superior."
    } else {
        "Todo lo que suena en tu PC (Zoom, Meet, Teams…)."
    };
    let switch = row()
        .gap(12.0)
        .center_y()
        .child(
            col()
                .gap(2.0)
                .grow(1.0)
                .shrink()
                .child(text("Grabar también a los demás").font(STRONG).color(t.text))
                .child(muted(t, others_hint)),
        )
        .child(
            Switch::new(s.capture_sys)
                .label("Grabar también a los demás")
                .hide_label()
                .on_toggle(|s: &mut State| s.capture_sys = !s.capture_sys)
                .build(k),
        );

    let starting = s.phase == Phase::Starting;
    let start = solid_button(
        "record",
        if starting { "Preparando…" } else { "Grabar" },
        t.rec,
        t.on_accent,
        !starting && !s.can_retry && s.project_id.is_some(),
        true,
        app::start_recording,
    );

    let mut form = col()
        .gap(14.0)
        .child(head)
        .child(col().gap(6.0).child(label(t, "Proyecto")).child(project))
        .child(col().gap(6.0).child(label(t, "Título")).child(title))
        .child(switch);
    if s.capture_sys {
        form = form.child(
            Callout::info()
                .description("Usa audífonos: así tu micrófono no vuelve a grabar a los demás.".to_string())
                .build(k),
        );
    }
    form = form.child(
        Callout::warning()
            .description("Avisa a los participantes antes de grabar. No grabes datos sensibles.".to_string())
            .build(k),
    );
    if let Some(id) = &s.last_created {
        let name = s.meetings.iter().find(|m| &m.id == id).map(|m| m.title.clone()).unwrap_or_default();
        form = form.child(
            Callout::success()
                .title("Listo: estamos generando la minuta")
                .description(if name.is_empty() {
                    "La verás en Reuniones y en la web en unos minutos.".to_string()
                } else {
                    format!("\"{name}\" aparecerá como lista en unos minutos.")
                })
                .role("status")
                .build(k),
        );
    }
    form.child(row().child(start))
}

fn clock(seconds: u64) -> String {
    format!("{:02}:{:02}", seconds / 60, seconds % 60)
}

/// The raw peak is small for normal speech; a square root curve makes the bar read like a level meter.
fn shown(level: f32) -> f32 {
    (level.sqrt() * 1.15).min(1.0)
}

fn meter(t: &Tokens, key: &str, name: &str, level: f32, note: Option<&str>) -> El {
    let width = 260.0;
    let r = row()
        .gap(10.0)
        .center_y()
        .child(text(name.to_string()).font(STRONG).color(t.text).w(48.0))
        .child(
            el().key(format!("{key}-track"))
                .role("meter")
                .label(format!("Nivel de {name}"))
                .w(width)
                .h(8.0)
                .radius(4.0)
                .fill(t.surface_3)
                .child(el().key(format!("{key}-bar")).w(width * shown(level)).h(8.0).radius(4.0).fill(t.accent)),
        );
    match note {
        Some(n) => r.child(text(n.to_string()).key(format!("{key}-note")).role("status").font(SMALL).color(t.muted)),
        None => r,
    }
}

fn recording_live(s: &State, t: &Tokens, k: &Kit) -> El {
    let limit = (MAX_MINUTES * 60) as f32;
    let progress = (s.elapsed as f32 / limit).min(1.0);
    let badge = row()
        .gap(8.0)
        .px(12.0)
        .h(28.0)
        .center()
        .radius(13.0)
        .fill(t.danger_soft)
        .child(el().size(8.0, 8.0).radius(4.0).fill(t.rec))
        .child(text("Grabando").font(TextStyle::new(12.5, 600.0)).color(t.danger));
    let mut c = col()
        .gap(16.0)
        .child(
            row()
                .w_full()
                .justify_between()
                .center_y()
                .child(badge)
                .child(text(clock(s.elapsed)).key("timer").role("timer").font(CLOCK.mono()).color(t.text)),
        )
        .child(
            el().key("limit")
                .role("progressbar")
                .label("Tiempo usado del máximo de grabación")
                .w_full()
                .h(4.0)
                .radius(2.0)
                .fill(t.surface_3)
                .child(el().h(4.0).grow(progress).radius(2.0).fill(t.rec))
                .child(el().h(4.0).grow(1.0 - progress)),
        )
        .child(meter(t, "meter-mic", "Yo", s.level_mic, s.reconnecting_mic.then_some("Reconectando tu micrófono…")));
    if s.recording_sys {
        c = c.child(meter(t, "meter-sys", "Ellos", s.level_sys, s.reconnecting_sys.then_some("Reconectando el audio de los demás…")));
    }
    let uploaded = match s.uploaded {
        // Blocks close when the other side speaks or after 30 s of voice, so the first takes a while.
        0 => "Los tramos con voz se suben cuando cambia quien habla o cada 30 s de voz".to_string(),
        n => format!("{n} tramos con voz subidos"),
    };
    c = c.child(muted(t, format!("{uploaded} · máximo {MAX_MINUTES} minutos")));
    if s.mic_silent {
        c = c.child(Callout::warning().description(app::MIC_SILENT).role("status").build(k).key("mic-silent"));
    }
    if let Some(n) = &s.rec_notice {
        c = c.child(Callout::warning().description(n.clone()).role("status").build(k));
    }
    c.child(
        row().child(
            Button::new("Terminar y generar minuta")
                .variant(ButtonVariant::Contrast)
                .control_size(ControlSize::ExtraLarge)
                .on_press(|s: &mut State| app::stop_recording(s))
                .build(k)
                .key("stop"),
        ),
    )
}

fn waiting(s: &State, t: &Tokens, k: &Kit) -> El {
    let (title, hint) = if s.phase == Phase::Uploading {
        ("Subiendo audio…", format!("{} tramos subidos", s.uploaded))
    } else {
        ("Iniciando la transcripción…", "Un momento, ya casi.".to_string())
    };
    row()
        .key("waiting")
        .role("status")
        .gap(14.0)
        .center_y()
        .py(10.0)
        .child(Spinner::new().size(22.0).color(t.accent).essential(true).build(k))
        .child(col().gap(3.0).child(text(title).font(STRONG).color(t.text)).child(muted(t, hint)))
}

// --- Side panel ------------------------------------------------------------------------------

fn side_panel(s: &State, t: &Tokens, k: &Kit) -> El {
    let tab = |key: &str, name: &str, which: Tab| {
        let on = s.tab == which;
        row()
            .key(key)
            .role("tab")
            .label(name)
            .a11y_selected(on)
            .focusable(true)
            .child(text(name.to_string()).font(TextStyle::new(13.0, if on { 600.0 } else { 500.0 })).color(if on { t.text } else { t.muted }))
            .grow(1.0)
            .h(30.0)
            .center()
            .radius(8.0)
            .fill(if on { t.surface } else { t.surface_2.alpha(0.0) })
            .hover_fill(if on { t.surface } else { t.surface_3 })
            .on_press(move |s: &mut State| s.tab = which)
    };
    let tabs = row()
        .role("tablist")
        .gap(4.0)
        .padding(4.0)
        .radius(10.0)
        .fill(t.surface_2)
        .child(tab("tab-meetings", "Reuniones", Tab::Meetings))
        .child(tab("tab-tasks", "Mis tareas", Tab::Tasks));
    let mut list = col().key(if s.tab == Tab::Meetings { "meetings" } else { "tasks" }).gap(8.0);
    if !s.data_loaded {
        list = list.child(row().gap(8.0).center_y().child(Spinner::new().build(k)).child(muted(t, "Cargando…")));
    } else {
        list = match s.tab {
            Tab::Meetings => meetings_list(s, t, list),
            Tab::Tasks => tasks_board(s, t, list),
        };
    }
    let mut panel = col()
        .key("side")
        .w(340.0)
        .min_h(0.0)
        .gap(12.0)
        .padding(14.0)
        .radius(14.0)
        .fill(t.surface)
        .border(1.0, t.border)
        .child(
            row()
                .justify_between()
                .center_y()
                .child(tabs.grow(1.0))
                .child(
                    Button::new("Actualizar")
                        .variant(ButtonVariant::Ghost)
                        .on_press(|s: &mut State| app::refresh(s))
                        .build(k),
                ),
        );
    if let Some(e) = &s.data_error {
        panel = panel.child(Callout::danger().description(e.clone()).build(k));
    }
    panel.child(list.scroll(ScrollSpec { stick_bottom: false }).grow(1.0).shrink().min_h(0.0))
}

fn status_pill(t: &Tokens, status: Option<&str>) -> El {
    let (label, fg, bg) = match status {
        Some("RECORDING") => ("Grabando", t.danger, t.danger_soft),
        Some("PROCESSING") => ("Procesando…", t.progress, t.progress_soft),
        Some("DONE") => ("Lista", t.accent_text, t.accent_soft),
        Some("ERROR") => ("Error", t.danger, t.danger_soft),
        _ => ("—", t.muted, t.surface_2),
    };
    capsule(label, TextStyle::new(11.5, 600.0), fg, bg, 22.0)
}

fn short_date(iso: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(iso)
        .map(|d| d.with_timezone(&chrono::Local).format("%d-%m-%Y %H:%M").to_string())
        .unwrap_or_default()
}

fn meetings_list(s: &State, t: &Tokens, mut list: El) -> El {
    if s.meetings.is_empty() {
        return list.child(muted(t, "Todavía no hay reuniones."));
    }
    for m in s.meetings.iter().take(30) {
        let when = m.started_at.as_deref().or(m.created_at.as_deref()).map(short_date).unwrap_or_default();
        let mut meta = format!("{} · {when}", s.project_name(&m.project_id));
        if let Some(d) = m.duration_sec.filter(|d| *d > 0) {
            meta.push_str(&format!(" · {}", clock(d as u64)));
        }
        let mut item = col()
            .key(format!("meeting-{}", m.id))
            .gap(6.0)
            .padding(12.0)
            .radius(10.0)
            .fill(t.surface_2)
            .child(
                row()
                    .gap(8.0)
                    .center_y()
                    .child(text(m.title.clone()).font(STRONG).color(t.text).grow(1.0).shrink().truncate())
                    .child(status_pill(t, m.status.as_deref())),
            )
            .child(text(meta).font(SMALL).color(t.muted).truncate());
        if m.status.as_deref() == Some("ERROR")
            && let Some(e) = &m.error_message
        {
            item = item.child(text(e.clone()).font(SMALL).color(t.danger).wrap().max_lines(3));
        }
        list = list.child(item);
    }
    list
}

fn tasks_board(s: &State, t: &Tokens, mut list: El) -> El {
    const COLUMNS: [(&str, &str); 3] = [("TODO", "Pendiente"), ("IN_PROGRESS", "En progreso"), ("DONE", "Hecho")];
    if s.tasks.is_empty() {
        return list.child(muted(t, "No tienes tareas todavía. Aparecen al generar una minuta."));
    }
    for (status, name) in COLUMNS {
        let tasks: Vec<_> = s.tasks.iter().filter(|x| x.status.as_deref().unwrap_or("TODO") == status).collect();
        list = list.child(
            row()
                .key(format!("col-{status}"))
                .gap(8.0)
                .center_y()
                .pt(6.0)
                .child(text(name).font(TextStyle::new(12.5, 650.0)).color(t.text))
                .child(text(tasks.len().to_string()).font(SMALL).color(t.muted)),
        );
        for task in tasks.iter().take(if status == "DONE" { 10 } else { 50 }) {
            let mut meta = vec![s.project_name(&task.project_id).to_string()];
            if let Some(a) = task.assignee.as_ref().filter(|a| !a.is_empty()) {
                meta.push(a.clone());
            }
            if let Some(d) = &task.due_date {
                meta.push(format!("vence {d}"));
            }
            let accent = if task.source.as_deref() == Some("AGENT") { t.agent } else { t.accent };
            list = list.child(
                row()
                    .key(format!("task-{}", task.id))
                    .gap(10.0)
                    .padding(10.0)
                    .radius(10.0)
                    .fill(t.surface_2)
                    .child(el().w(3.0).h(32.0).radius(2.0).fill(if status == "DONE" { t.border } else { accent }))
                    .child(
                        col()
                            .gap(3.0)
                            .grow(1.0)
                            .shrink()
                            .child(
                                text(task.title.clone())
                                    .font(BODY)
                                    .color(if status == "DONE" { t.muted } else { t.text })
                                    .wrap()
                                    .max_lines(2),
                            )
                            .child(text(meta.join(" · ")).font(SMALL).color(t.muted).truncate()),
                    ),
            );
        }
    }
    list
}
