mod audio;
mod backend;
mod selftest;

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
        _ => {}
    }
}
