//! Cognito user pool (USER_SRP_AUTH, refresh, revoke) and identity pool calls over plain HTTPS.
//! These operations are unsigned JSON calls, so no AWS SDK is needed for them.

use serde_json::{Value, json};

use super::config::BackendConfig;
use super::srp::{SrpClient, signature, timestamp};

#[derive(Clone)]
pub struct Tokens {
    pub id_token: String,
    pub access_token: String,
    pub refresh_token: String,
    /// Unix seconds when the ID/access tokens expire.
    pub expires_at: i64,
}

impl std::fmt::Debug for Tokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tokens").field("expires_at", &self.expires_at).finish_non_exhaustive()
    }
}

#[derive(Clone)]
pub struct AwsCredentials {
    pub access_key_id: String,
    pub secret_key: String,
    pub session_token: String,
    pub expiration: i64,
}

async fn call(http: &reqwest::Client, url: &str, target: &str, body: Value) -> Result<Value, String> {
    let resp = http
        .post(url)
        .header("Content-Type", "application/x-amz-json-1.1")
        .header("X-Amz-Target", target)
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| network_error(&e))?;
    let status = resp.status();
    let value: Value = resp.json().await.map_err(|e| network_error(&e))?;
    if status.is_success() {
        return Ok(value);
    }
    let kind = value["__type"].as_str().unwrap_or("").rsplit('#').next().unwrap_or("").to_string();
    let message = value["message"].as_str().or(value["Message"].as_str()).unwrap_or("").to_string();
    Err(friendly_error(&kind, &message))
}

pub fn network_error(e: &reqwest::Error) -> String {
    if e.is_connect() || e.is_timeout() {
        "No hay conexión con el servidor. Revisa tu internet e inténtalo de nuevo.".into()
    } else {
        format!("Error de red: {e}")
    }
}

fn friendly_error(kind: &str, message: &str) -> String {
    match kind {
        "NotAuthorizedException" if message.contains("Refresh Token") => "Tu sesión expiró. Vuelve a iniciar sesión.".into(),
        "NotAuthorizedException" => "Correo o contraseña incorrectos.".into(),
        "UserNotFoundException" => "Correo o contraseña incorrectos.".into(),
        "UserNotConfirmedException" => "Tu cuenta no está confirmada. Confírmala desde la web.".into(),
        "PasswordResetRequiredException" => "Debes restablecer tu contraseña desde la web.".into(),
        "TooManyRequestsException" | "LimitExceededException" => "Demasiados intentos. Espera un momento.".into(),
        _ if message.is_empty() => format!("Error de autenticación ({kind})."),
        _ => format!("Error de autenticación: {message}"),
    }
}

fn idp_url(cfg: &BackendConfig) -> String {
    format!("https://cognito-idp.{}.amazonaws.com/", cfg.region)
}

fn tokens_from(result: &Value, refresh_fallback: Option<&str>) -> Result<Tokens, String> {
    let r = &result["AuthenticationResult"];
    let get = |k: &str| r[k].as_str().map(str::to_string);
    Ok(Tokens {
        id_token: get("IdToken").ok_or("Respuesta sin IdToken")?,
        access_token: get("AccessToken").ok_or("Respuesta sin AccessToken")?,
        refresh_token: get("RefreshToken").or(refresh_fallback.map(str::to_string)).ok_or("Respuesta sin RefreshToken")?,
        expires_at: chrono::Utc::now().timestamp() + r["ExpiresIn"].as_i64().unwrap_or(3600),
    })
}

pub async fn sign_in(http: &reqwest::Client, cfg: &BackendConfig, email: &str, password: &str) -> Result<Tokens, String> {
    let url = idp_url(cfg);
    let srp = SrpClient::new();
    let init = call(
        http,
        &url,
        "AWSCognitoIdentityProviderService.InitiateAuth",
        json!({
            "AuthFlow": "USER_SRP_AUTH",
            "ClientId": cfg.user_pool_client_id,
            "AuthParameters": { "USERNAME": email, "SRP_A": srp.srp_a_hex() },
        }),
    )
    .await?;
    if init["ChallengeName"] != "PASSWORD_VERIFIER" {
        return Err(format!("Desafío inesperado: {}", init["ChallengeName"]));
    }
    let p = &init["ChallengeParameters"];
    let field = |k: &str| p[k].as_str().ok_or(format!("Falta {k} en la respuesta"));
    let user_id = field("USER_ID_FOR_SRP")?;
    let secret_block = field("SECRET_BLOCK")?;
    let pool_name = cfg.user_pool_id.split_once('_').map(|(_, n)| n).ok_or("user_pool_id inválido")?;
    let key = srp.password_key(pool_name, user_id, password, field("SALT")?, field("SRP_B")?)?;
    let ts = timestamp(chrono::Utc::now());
    let sig = signature(&key, pool_name, user_id, secret_block, &ts)?;
    let mut body = json!({
        "ChallengeName": "PASSWORD_VERIFIER",
        "ClientId": cfg.user_pool_client_id,
        "ChallengeResponses": {
            "USERNAME": user_id,
            "PASSWORD_CLAIM_SECRET_BLOCK": secret_block,
            "PASSWORD_CLAIM_SIGNATURE": sig,
            "TIMESTAMP": ts,
        },
    });
    if let Some(session) = init["Session"].as_str() {
        body["Session"] = json!(session);
    }
    let resp = call(http, &url, "AWSCognitoIdentityProviderService.RespondToAuthChallenge", body).await?;
    match resp["ChallengeName"].as_str() {
        None => tokens_from(&resp, None),
        Some("NEW_PASSWORD_REQUIRED") => Err("Debes cambiar tu contraseña: entra una vez desde la web y vuelve.".into()),
        Some(other) if other.contains("MFA") => Err("Tu cuenta pide un segundo factor; esta app aún no lo soporta.".into()),
        Some(other) => Err(format!("Desafío no soportado: {other}")),
    }
}

pub async fn refresh(http: &reqwest::Client, cfg: &BackendConfig, refresh_token: &str) -> Result<Tokens, String> {
    let resp = call(
        http,
        &idp_url(cfg),
        "AWSCognitoIdentityProviderService.InitiateAuth",
        json!({
            "AuthFlow": "REFRESH_TOKEN_AUTH",
            "ClientId": cfg.user_pool_client_id,
            "AuthParameters": { "REFRESH_TOKEN": refresh_token },
        }),
    )
    .await?;
    tokens_from(&resp, Some(refresh_token))
}

/// Revokes the refresh token (and the tokens issued from it). Best effort on sign-out.
pub async fn revoke(http: &reqwest::Client, cfg: &BackendConfig, refresh_token: &str) -> Result<(), String> {
    call(
        http,
        &idp_url(cfg),
        "AWSCognitoIdentityProviderService.RevokeToken",
        json!({ "Token": refresh_token, "ClientId": cfg.user_pool_client_id }),
    )
    .await
    .map(|_| ())
}

fn identity_url(cfg: &BackendConfig) -> String {
    format!("https://cognito-identity.{}.amazonaws.com/", cfg.region)
}

fn logins(cfg: &BackendConfig, id_token: &str) -> Value {
    let provider = format!("cognito-idp.{}.amazonaws.com/{}", cfg.region, cfg.user_pool_id);
    json!({ provider: id_token })
}

pub async fn identity_id(http: &reqwest::Client, cfg: &BackendConfig, id_token: &str) -> Result<String, String> {
    let resp = call(
        http,
        &identity_url(cfg),
        "AWSCognitoIdentityService.GetId",
        json!({ "IdentityPoolId": cfg.identity_pool_id, "Logins": logins(cfg, id_token) }),
    )
    .await?;
    resp["IdentityId"].as_str().map(str::to_string).ok_or("Respuesta sin IdentityId".into())
}

pub async fn credentials(http: &reqwest::Client, cfg: &BackendConfig, identity_id: &str, id_token: &str) -> Result<AwsCredentials, String> {
    let resp = call(
        http,
        &identity_url(cfg),
        "AWSCognitoIdentityService.GetCredentialsForIdentity",
        json!({ "IdentityId": identity_id, "Logins": logins(cfg, id_token) }),
    )
    .await?;
    let c = &resp["Credentials"];
    let get = |k: &str| c[k].as_str().map(str::to_string).ok_or(format!("Credenciales sin {k}"));
    Ok(AwsCredentials {
        access_key_id: get("AccessKeyId")?,
        secret_key: get("SecretKey")?,
        session_token: get("SessionToken")?,
        expiration: c["Expiration"].as_f64().unwrap_or(0.0) as i64,
    })
}

/// The `email` claim of an ID token (shown in the UI; the token is not verified here).
pub fn email_of(id_token: &str) -> Option<String> {
    use base64::Engine;
    let payload = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims["email"].as_str().map(str::to_string)
}
