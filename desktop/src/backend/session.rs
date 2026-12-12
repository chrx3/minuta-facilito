//! A signed-in user: Cognito tokens (refreshed on demand), the identity pool identity and its
//! temporary AWS credentials for S3, and the refresh token kept in the OS keychain.

use std::sync::Arc;

use tokio::sync::Mutex;

use super::appsync;
use super::cognito::{self, AwsCredentials, Tokens};
use super::config::BackendConfig;

const KEYRING_SERVICE: &str = "MinutaFacilito";
/// Refresh tokens and credentials this many seconds before they expire.
const EARLY_SECONDS: i64 = 300;

struct Inner {
    tokens: Tokens,
    identity_id: Option<String>,
    credentials: Option<AwsCredentials>,
    s3: Option<aws_sdk_s3::Client>,
}

#[derive(Clone)]
pub struct Session {
    pub cfg: Arc<BackendConfig>,
    pub http: reqwest::Client,
    pub email: String,
    inner: Arc<Mutex<Inner>>,
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .user_agent(concat!("MinutaFacilitoDesktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("http client")
}

fn keyring_entry(cfg: &BackendConfig) -> Result<keyring::Entry, String> {
    // One entry per user pool, so sandbox and production sessions don't overwrite each other.
    keyring::Entry::new(KEYRING_SERVICE, &cfg.user_pool_id).map_err(|e| format!("Llavero no disponible: {e}"))
}

fn save_refresh_token(cfg: &BackendConfig, token: &str) -> Result<(), String> {
    // As UTF-8 bytes: Windows Credential Manager caps a secret at 2560 bytes, and a refresh token
    // stored as a UTF-16 password would not fit.
    keyring_entry(cfg)?.set_secret(token.as_bytes()).map_err(|e| format!("No pude guardar la sesión en el llavero: {e}"))
}

fn load_refresh_token(cfg: &BackendConfig) -> Option<String> {
    let bytes = keyring_entry(cfg).ok()?.get_secret().ok()?;
    String::from_utf8(bytes).ok().filter(|t| !t.is_empty())
}

fn delete_refresh_token(cfg: &BackendConfig) {
    if let Ok(entry) = keyring_entry(cfg) {
        let _ = entry.delete_credential();
    }
}

impl Session {
    fn new(cfg: Arc<BackendConfig>, http: reqwest::Client, tokens: Tokens) -> Self {
        let email = cognito::email_of(&tokens.id_token).unwrap_or_default();
        Self {
            cfg,
            http,
            email,
            inner: Arc::new(Mutex::new(Inner { tokens, identity_id: None, credentials: None, s3: None })),
        }
    }

    /// Signs in and remembers the session. A keychain failure is returned as a warning.
    pub async fn sign_in(cfg: Arc<BackendConfig>, email: &str, password: &str) -> Result<(Self, Option<String>), String> {
        let http = http_client();
        let tokens = cognito::sign_in(&http, &cfg, email.trim(), password).await?;
        let warning = save_refresh_token(&cfg, &tokens.refresh_token).err();
        Ok((Self::new(cfg, http, tokens), warning))
    }

    /// Restores the session saved in the keychain, if any and still valid.
    pub async fn restore(cfg: Arc<BackendConfig>) -> Result<Option<Self>, String> {
        let Some(refresh_token) = load_refresh_token(&cfg) else { return Ok(None) };
        let http = http_client();
        match cognito::refresh(&http, &cfg, &refresh_token).await {
            Ok(tokens) => Ok(Some(Self::new(cfg, http, tokens))),
            Err(e) if e.contains("sesión expiró") || e.contains("incorrectos") => {
                delete_refresh_token(&cfg);
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    pub async fn sign_out(&self) {
        let refresh_token = self.inner.lock().await.tokens.refresh_token.clone();
        delete_refresh_token(&self.cfg);
        let _ = cognito::revoke(&self.http, &self.cfg, &refresh_token).await;
    }

    /// A valid ID token, refreshed when close to expiry.
    pub async fn id_token(&self) -> Result<String, String> {
        let mut inner = self.inner.lock().await;
        if inner.tokens.expires_at - chrono::Utc::now().timestamp() < EARLY_SECONDS {
            inner.tokens = cognito::refresh(&self.http, &self.cfg, &inner.tokens.refresh_token).await?;
        }
        Ok(inner.tokens.id_token.clone())
    }

    pub async fn identity_id(&self) -> Result<String, String> {
        let token = self.id_token().await?;
        let mut inner = self.inner.lock().await;
        if let Some(id) = &inner.identity_id {
            return Ok(id.clone());
        }
        let id = cognito::identity_id(&self.http, &self.cfg, &token).await?;
        inner.identity_id = Some(id.clone());
        Ok(id)
    }

    async fn s3(&self) -> Result<aws_sdk_s3::Client, String> {
        let identity_id = self.identity_id().await?;
        let token = self.id_token().await?;
        let mut inner = self.inner.lock().await;
        let fresh = inner
            .credentials
            .as_ref()
            .is_some_and(|c| c.expiration - chrono::Utc::now().timestamp() > EARLY_SECONDS);
        if !fresh || inner.s3.is_none() {
            let c = cognito::credentials(&self.http, &self.cfg, &identity_id, &token).await?;
            let creds = aws_credential_types::Credentials::new(
                c.access_key_id.clone(),
                c.secret_key.clone(),
                Some(c.session_token.clone()),
                None,
                "cognito-identity",
            );
            let config = aws_sdk_s3::Config::builder()
                .region(aws_sdk_s3::config::Region::new(self.cfg.region.clone()))
                .credentials_provider(creds)
                .behavior_version(aws_sdk_s3::config::BehaviorVersion::latest())
                .build();
            inner.s3 = Some(aws_sdk_s3::Client::from_conf(config));
            inner.credentials = Some(c);
        }
        Ok(inner.s3.clone().expect("set above"))
    }

    pub async fn upload(&self, key: &str, wav: Vec<u8>) -> Result<(), String> {
        let s3 = self.s3().await?;
        let mut last = String::new();
        for attempt in 0..3 {
            let put = s3
                .put_object()
                .bucket(&self.cfg.bucket)
                .key(key)
                .content_type("audio/wav")
                .body(wav.clone().into())
                .send()
                .await;
            match put {
                Ok(_) => return Ok(()),
                Err(e) => last = aws_sdk_s3::error::DisplayErrorContext(&e).to_string(),
            }
            tokio::time::sleep(std::time::Duration::from_millis(500 * (attempt + 1))).await;
        }
        Err(format!("No se pudo subir un tramo de audio: {last}"))
    }

    pub async fn gql_token(&self) -> Result<(String, String), String> {
        Ok((self.cfg.graphql_url.clone(), self.id_token().await?))
    }

    pub async fn projects(&self) -> Result<Vec<appsync::Project>, String> {
        let (url, t) = self.gql_token().await?;
        appsync::list_projects(&self.http, &url, &t).await
    }

    pub async fn meetings(&self) -> Result<Vec<appsync::Meeting>, String> {
        let (url, t) = self.gql_token().await?;
        appsync::list_meetings(&self.http, &url, &t).await
    }

    pub async fn tasks(&self) -> Result<Vec<appsync::Task>, String> {
        let (url, t) = self.gql_token().await?;
        appsync::list_tasks(&self.http, &url, &t).await
    }

    pub async fn create_meeting(&self, project_id: &str, title: &str) -> Result<String, String> {
        let (url, t) = self.gql_token().await?;
        let started_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        appsync::create_meeting(&self.http, &url, &t, project_id, title, &started_at).await
    }

    pub async fn finish_meeting(&self, meeting_id: &str, duration_sec: u64) -> Result<(), String> {
        let (url, t) = self.gql_token().await?;
        appsync::set_duration(&self.http, &url, &t, meeting_id, duration_sec).await?;
        let identity_id = self.identity_id().await?;
        appsync::process_meeting(&self.http, &url, &t, meeting_id, &identity_id).await
    }
}
