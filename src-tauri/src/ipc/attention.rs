//! Desktop IPC mirror for the attention queue (`daemon/attention/rpc.rs`), the Jarvis Feed's one read of every
//! project's asks; same thin-wrapper pattern as `ipc/answers.rs`. Without it the webview's
//! `invoke("attention_queue")` is "Command not found" and no other chat's question reaches Jarvis.

use crate::state::AppState;
use serde_json::{json, Value};
use tauri::State;

#[tauri::command]
pub async fn attention_queue(state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("attention_queue", json!({})).await.map_err(|e| e.to_string())
}
