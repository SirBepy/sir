//! Desktop IPC mirror for rodge's Gmail drafts and the send key (`daemon/methods/rodge_drafts.rs`,
//! `rodge_send.rs`), same thin-wrapper pattern as `ipc/answers.rs`. These methods have no phone row, so
//! the desktop webview is their only caller and a missing wrapper is "Command not found": the Feed's rodge
//! list reads as "nothing waiting" and the editor and Send never open.

use crate::state::AppState;
use serde_json::{json, Value};
use tauri::State;

/// The pointer rows of rodge's waiting drafts (ids and headers, never the text).
#[tauri::command]
pub async fn rodge_drafts_list(state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("rodge_drafts_list", json!({})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rodge_draft_read(id: String, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("rodge_draft_read", json!({"id": id})).await.map_err(|e| e.to_string())
}

/// `text` and `subject` are each optional; the daemon refuses a call that carries neither.
#[tauri::command]
pub async fn rodge_draft_update(
    id: String,
    text: Option<String>,
    subject: Option<String>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client
        .call("rodge_draft_update", json!({"id": id, "text": text, "subject": subject}))
        .await
        .map_err(|e| e.to_string())
}

/// Sends the draft the editor showed: `digest` names that exact wording, so a draft changed under it is not sent.
#[tauri::command]
pub async fn rodge_draft_send(id: String, digest: String, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("rodge_draft_send", json!({"id": id, "digest": digest})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rodge_send_key_state(state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("rodge_send_key_state", json!({})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rodge_send_key_set(key: String, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("rodge_send_key_set", json!({"key": key})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rodge_send_key_clear(state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("rodge_send_key_clear", json!({})).await.map_err(|e| e.to_string())
}
