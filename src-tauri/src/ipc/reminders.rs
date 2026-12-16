//! Desktop IPC mirror for the Feed's reminder cards (`daemon/reminders/rpc.rs`): the same thin wrappers as
//! `ipc/answers.rs`. A refusal comes back whole as `{ok:false, error}`, so the caller reads it.
//!
//! Done, Snooze and undo carry the chat's `session_id` beside the reminder id: for a chat mirrored from a paired
//! machine it is what lets the daemon forward the call to the host that holds the reminder.

use crate::state::AppState;
use serde_json::{json, Value};
use tauri::State;

#[tauri::command]
pub async fn reminders_list(session_id: String, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("reminders_list", json!({"session_id": session_id})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reminder_done(id: String, session_id: Option<String>, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("reminder_done", json!({"id": id, "session_id": session_id})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reminder_snooze(id: String, minutes: Option<i64>, session_id: Option<String>, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("reminder_snooze", json!({"id": id, "minutes": minutes, "session_id": session_id})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reminder_undo(id: String, session_id: Option<String>, state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.call("reminder_undo", json!({"id": id, "session_id": session_id})).await.map_err(|e| e.to_string())
}
