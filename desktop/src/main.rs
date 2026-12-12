mod app;
mod audio;
mod backend;
mod scenes;
mod selftest;
mod theme;
mod ui;
#[cfg(test)]
mod ui_tests;

use rune::{App, AppSpec};

use app::State;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("import-config") => match backend::config::import_command(&args[2..]) {
            Ok(path) => println!("Configuración guardada en {}", path.display()),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        },
        Some("selftest") => {
            if let Err(e) = selftest::run(&args[2..]) {
                eprintln!("selftest falló: {e}");
                std::process::exit(1);
            }
        }
        Some("record-test") => {
            if let Err(e) = selftest::record(&args[2..]) {
                eprintln!("record-test falló: {e}");
                std::process::exit(1);
            }
        }
        _ => run_app(),
    }
}

fn run_app() {
    #[cfg(target_os = "macos")]
    rune::prewarm_gpu();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("tokio runtime");
    let rt = runtime.handle().clone();
    let spec = AppSpec {
        scenes: scenes::SCENES,
        ..AppSpec::new("Minuta Facilito", (980.0, 680.0), || unreachable!(), ui::view)
    };
    let app = App::new(spec);
    let handle = app.handle();
    let init_handle = handle.clone();
    app.init(move || State::new(backend::config::load(), Some(init_handle), Some(rt)))
        .on_ready(move |_| handle.update(|s, tx| {
            tx.instant();
            app::restore(s);
        }))
        .run();
    drop(runtime);
}
