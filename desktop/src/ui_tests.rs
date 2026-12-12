//! Headless UI tests: no window and no network (the state has no runtime, so actions that would
//! call the backend stop before doing so).

use rune::{Env, Key, KeyEvent, Runtime};

use crate::app::{Onboarding, Screen, State, Tab};
use crate::permissions::Perm;
use crate::backend::config::BackendConfig;
use crate::ui::view;

const DT: f64 = 1.0 / 60.0;

fn config() -> BackendConfig {
    BackendConfig {
        region: "us-east-2".into(),
        user_pool_id: "us-east-2_test".into(),
        user_pool_client_id: "client".into(),
        identity_pool_id: "us-east-2:pool".into(),
        graphql_url: "https://example.invalid/graphql".into(),
        bucket: "bucket".into(),
        web_url: "https://example.invalid".into(),
    }
}

fn runtime(setup: impl FnOnce(&mut State)) -> Runtime<State> {
    let mut state = State::new(Ok(config()), None, None);
    setup(&mut state);
    let rt = Runtime::new(state, view, (980.0, 680.0), Env::new(false, 1.0));
    let mut rt = rt.strict_keys(true);
    rt.frame(0.0);
    rt
}

fn type_text(rt: &mut Runtime<State>, text: &str) {
    for ch in text.chars() {
        rt.key(KeyEvent::from(Key::Text(ch.to_string())));
        rt.frame(DT);
    }
}

#[test]
fn enter_in_the_password_field_submits_the_form() {
    let mut rt = runtime(|s| s.screen = Screen::Login);
    rt.click("login/password");
    rt.frame(DT);
    type_text(&mut rt, "secreta");
    rt.key(KeyEvent::from(Key::Enter));
    rt.frame(DT);
    assert_eq!(rt.state.password.text.as_str(), "secreta");
    assert_eq!(rt.state.login_error.as_deref(), Some("Escribe tu correo y tu contraseña."));
}

#[test]
fn enter_in_the_email_field_moves_to_the_password() {
    let mut rt = runtime(|s| s.screen = Screen::Login);
    rt.click("login/email");
    rt.frame(DT);
    type_text(&mut rt, "a@b.c");
    rt.key(KeyEvent::from(Key::Enter));
    rt.frame(DT);
    type_text(&mut rt, "x");
    assert_eq!(rt.state.email.text.as_str(), "a@b.c");
    assert_eq!(rt.state.password.text.as_str(), "x");
}

#[test]
fn the_password_is_not_exposed_to_accessibility() {
    let mut rt = runtime(|s| s.screen = Screen::Login);
    rt.click("login/password");
    rt.frame(DT);
    type_text(&mut rt, "secreta");
    assert!(!rt.accessibility_json().to_string().contains("secreta"));
}

#[test]
fn tabs_switch_between_meetings_and_tasks() {
    let mut rt = runtime(|s| {
        s.screen = Screen::Main;
        s.data_loaded = true;
    });
    rt.click("tab-tasks");
    rt.frame(DT);
    assert_eq!(rt.state.tab, Tab::Tasks);
}

#[test]
fn the_permissions_screen_replaces_the_recorder_until_closed() {
    let mut rt = runtime(|s| {
        s.screen = Screen::Main;
        s.onboarding = Some(Onboarding::new(Perm::Denied, Perm::NotDetermined, true));
    });
    assert!(rt.find("settings-mic").is_some());
    assert!(rt.find("record").is_none());
    rt.click("onboarding-done");
    rt.frame(DT);
    assert!(rt.state.onboarding.is_none());
    assert!(rt.find("record").is_some());
}
