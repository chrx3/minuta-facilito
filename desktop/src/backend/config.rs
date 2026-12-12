//! Backend ids and URLs. They are not secrets, but they are not versioned either: the file is
//! generated from an `amplify_outputs.json` with `minuta-facilito import-config <file>`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const FILE_NAME: &str = "minuta-facilito.json";
pub const PRODUCTION_WEB_URL: &str = "https://main.d32v0mfvwuzke0.amplifyapp.com";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct BackendConfig {
    pub region: String,
    pub user_pool_id: String,
    pub user_pool_client_id: String,
    pub identity_pool_id: String,
    pub graphql_url: String,
    pub bucket: String,
    #[serde(default = "default_web_url")]
    pub web_url: String,
}

fn default_web_url() -> String {
    PRODUCTION_WEB_URL.to_string()
}

impl BackendConfig {
    pub fn from_amplify_outputs(outputs: &Value, web_url: Option<&str>) -> Result<Self, String> {
        let s = |v: &Value, what: &str| v.as_str().map(str::to_string).ok_or(format!("amplify_outputs.json sin {what}"));
        let auth = &outputs["auth"];
        Ok(Self {
            region: s(&auth["aws_region"], "auth.aws_region")?,
            user_pool_id: s(&auth["user_pool_id"], "auth.user_pool_id")?,
            user_pool_client_id: s(&auth["user_pool_client_id"], "auth.user_pool_client_id")?,
            identity_pool_id: s(&auth["identity_pool_id"], "auth.identity_pool_id")?,
            graphql_url: s(&outputs["data"]["url"], "data.url")?,
            bucket: s(&outputs["storage"]["bucket_name"], "storage.bucket_name")?,
            web_url: web_url.map(str::to_string).unwrap_or_else(default_web_url),
        })
    }
}

/// Where the app looks, in order: `$MINUTA_FACILITO_CONFIG`, next to the executable, the current
/// directory, then the user's config directory.
pub fn candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(p) = std::env::var_os("MINUTA_FACILITO_CONFIG") {
        out.push(PathBuf::from(p));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
        out.push(dir.join(FILE_NAME));
    }
    out.push(PathBuf::from(FILE_NAME));
    if let Some(p) = user_config_path() {
        out.push(p);
    }
    out
}

pub fn user_config_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("MinutaFacilito").join(FILE_NAME))
}

pub fn load() -> Result<BackendConfig, String> {
    let paths = candidates();
    for path in &paths {
        if let Ok(text) = std::fs::read_to_string(path) {
            return serde_json::from_str(&text).map_err(|e| format!("{} no es válido: {e}", path.display()));
        }
    }
    let list: Vec<String> = paths.iter().map(|p| format!("• {}", p.display())).collect();
    Err(format!(
        "No encuentro la configuración del servidor ({FILE_NAME}). Genérala con \
         \"minuta-facilito import-config amplify_outputs.json\" y déjala en:\n{}",
        list.join("\n")
    ))
}

/// `import-config <amplify_outputs.json> [--out PATH] [--web-url URL]`.
pub fn import_command(args: &[String]) -> Result<PathBuf, String> {
    let mut input = None;
    let mut out = None;
    let mut web_url = None;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--out" => out = it.next().map(PathBuf::from),
            "--web-url" => web_url = it.next().cloned(),
            other => input = Some(PathBuf::from(other)),
        }
    }
    let input = input.ok_or("Uso: minuta-facilito import-config <amplify_outputs.json> [--out RUTA] [--web-url URL]")?;
    let text = std::fs::read_to_string(&input).map_err(|e| format!("No pude leer {}: {e}", input.display()))?;
    let outputs: Value = serde_json::from_str(&text).map_err(|e| format!("{} no es JSON: {e}", input.display()))?;
    let cfg = BackendConfig::from_amplify_outputs(&outputs, web_url.as_deref())?;
    let out = out.or_else(user_config_path).ok_or("No hay directorio de configuración; usa --out")?;
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("No pude crear {}: {e}", dir.display()))?;
    }
    let json = serde_json::to_string_pretty(&cfg).expect("serializable");
    std::fs::write(&out, json + "\n").map_err(|e| format!("No pude escribir {}: {e}", out.display()))?;
    Ok(out)
}
