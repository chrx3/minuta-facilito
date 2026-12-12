//! AppSync GraphQL over HTTPS with the user pool ID token, against the same schema the web uses.

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::cognito::network_error;

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Meeting {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub status: Option<String>,
    pub started_at: Option<String>,
    pub duration_sec: Option<i64>,
    pub error_message: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub status: Option<String>,
    pub assignee: Option<String>,
    pub due_date: Option<String>,
    pub source: Option<String>,
    pub sort_order: Option<f64>,
    pub created_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<T> {
    items: Vec<Option<T>>,
    next_token: Option<String>,
}

pub async fn graphql(http: &reqwest::Client, url: &str, id_token: &str, query: &str, variables: Value) -> Result<Value, String> {
    let resp = http
        .post(url)
        .header("Authorization", id_token)
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(|e| network_error(&e))?;
    let status = resp.status();
    let body: Value = resp.json().await.map_err(|e| network_error(&e))?;
    if let Some(err) = body["errors"].as_array().and_then(|e| e.first()) {
        let msg = err["message"].as_str().unwrap_or("error desconocido");
        if err["errorType"] == "UnauthorizedException" || status == reqwest::StatusCode::UNAUTHORIZED {
            return Err("Tu sesión expiró. Vuelve a iniciar sesión.".into());
        }
        return Err(format!("Error del servidor: {msg}"));
    }
    if !status.is_success() {
        return Err(format!("Error del servidor (HTTP {status})."));
    }
    Ok(body["data"].clone())
}

/// Follows nextToken until the list is complete (bounded, in case of a runaway list).
async fn list_all<T: DeserializeOwned>(http: &reqwest::Client, url: &str, token: &str, field: &str, selection: &str) -> Result<Vec<T>, String> {
    let query = format!("query($nextToken: String) {{ {field}(limit: 1000, nextToken: $nextToken) {{ items {{ {selection} }} nextToken }} }}");
    let mut out = Vec::new();
    let mut next: Option<String> = None;
    for _ in 0..20 {
        let data = graphql(http, url, token, &query, json!({ "nextToken": next })).await?;
        let page: Page<T> = serde_json::from_value(data[field].clone()).map_err(|e| format!("Respuesta inesperada ({field}): {e}"))?;
        out.extend(page.items.into_iter().flatten());
        next = page.next_token;
        if next.is_none() {
            break;
        }
    }
    Ok(out)
}

pub async fn list_projects(http: &reqwest::Client, url: &str, token: &str) -> Result<Vec<Project>, String> {
    let mut projects: Vec<Project> = list_all(http, url, token, "listProjects", "id name").await?;
    projects.sort_by_key(|p| p.name.to_lowercase());
    Ok(projects)
}

pub async fn list_meetings(http: &reqwest::Client, url: &str, token: &str) -> Result<Vec<Meeting>, String> {
    let mut meetings: Vec<Meeting> = list_all(
        http,
        url,
        token,
        "listMeetings",
        "id projectId title status startedAt durationSec errorMessage createdAt",
    )
    .await?;
    meetings.sort_by(|a, b| b.started_at.as_ref().or(b.created_at.as_ref()).cmp(&a.started_at.as_ref().or(a.created_at.as_ref())));
    Ok(meetings)
}

pub async fn list_tasks(http: &reqwest::Client, url: &str, token: &str) -> Result<Vec<Task>, String> {
    let mut tasks: Vec<Task> = list_all(
        http,
        url,
        token,
        "listTasks",
        "id projectId title status assignee dueDate source sortOrder createdAt",
    )
    .await?;
    // Same order as the web board: explicit sortOrder first, otherwise by creation time.
    tasks.sort_by(|a, b| match (a.sort_order, b.sort_order) {
        (Some(x), Some(y)) => x.total_cmp(&y),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.created_at.cmp(&b.created_at),
    });
    Ok(tasks)
}

pub async fn create_meeting(http: &reqwest::Client, url: &str, token: &str, project_id: &str, title: &str, started_at: &str) -> Result<String, String> {
    let data = graphql(
        http,
        url,
        token,
        "mutation($input: CreateMeetingInput!) { createMeeting(input: $input) { id } }",
        json!({ "input": { "projectId": project_id, "title": title, "status": "RECORDING", "startedAt": started_at } }),
    )
    .await?;
    data["createMeeting"]["id"].as_str().map(str::to_string).ok_or("No se pudo crear la reunión".into())
}

pub async fn set_duration(http: &reqwest::Client, url: &str, token: &str, meeting_id: &str, duration_sec: u64) -> Result<(), String> {
    graphql(
        http,
        url,
        token,
        "mutation($input: UpdateMeetingInput!) { updateMeeting(input: $input) { id } }",
        json!({ "input": { "id": meeting_id, "durationSec": duration_sec } }),
    )
    .await
    .map(|_| ())
}

pub async fn process_meeting(http: &reqwest::Client, url: &str, token: &str, meeting_id: &str, identity_id: &str) -> Result<(), String> {
    let data = graphql(
        http,
        url,
        token,
        "mutation($meetingId: ID!, $identityId: String!) { processMeeting(meetingId: $meetingId, identityId: $identityId) { ok error } }",
        json!({ "meetingId": meeting_id, "identityId": identity_id }),
    )
    .await?;
    let result = &data["processMeeting"];
    if result["ok"].as_bool() == Some(true) {
        Ok(())
    } else {
        Err(result["error"].as_str().unwrap_or("No se pudo iniciar el procesamiento").to_string())
    }
}

/// The finished minuta, for the end-to-end self test.
pub async fn meeting_summary(http: &reqwest::Client, url: &str, token: &str, meeting_id: &str) -> Result<Value, String> {
    let data = graphql(
        http,
        url,
        token,
        "query($id: ID!) { getMeeting(id: $id) { id status summary decisions errorMessage } }",
        json!({ "id": meeting_id }),
    )
    .await?;
    Ok(data["getMeeting"].clone())
}
