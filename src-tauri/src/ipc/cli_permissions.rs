//! Desktop IPC mirror for the CLI permission rules (`daemon/methods/cli_permissions.rs`), same thin
//! wrapper as `ipc/attention.rs`. Without it the Permissions page's `invoke` is "Command not found".

use crate::state::AppState;
use serde_json::Value;
use tauri::State;

async fn forward(state: &State<'_, AppState>, method: &str, params: Value) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call(method, params).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cli_permissions_get(state: State<'_, AppState>, cwds: Option<Vec<String>>) -> Result<Value, String> {
    forward(&state, "cli_permissions_get", serde_json::json!({ "cwds": cwds.unwrap_or_default() })).await
}

#[tauri::command]
pub async fn cli_permissions_add(state: State<'_, AppState>, scope: String, cwd: Option<String>, rule: String) -> Result<Value, String> {
    forward(&state, "cli_permissions_add", serde_json::json!({ "scope": scope, "cwd": cwd, "rule": rule })).await
}

#[tauri::command]
pub async fn cli_permissions_remove(state: State<'_, AppState>, scope: String, cwd: Option<String>, rule: String) -> Result<Value, String> {
    forward(&state, "cli_permissions_remove", serde_json::json!({ "scope": scope, "cwd": cwd, "rule": rule })).await
}
