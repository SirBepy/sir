//! Desktop IPC mirror for the daemon-owned draft-message store (todo 666).
//! Proxies to the daemon over its RPC/pipe connection, same pattern as
//! `ipc/hidden_chats.rs` - the daemon is a SEPARATE process from this app's
//! `AppState`, so these commands never touch the store directly.

use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct MessageDraftsView {
    pub drafts: Vec<crate::sessions::message_drafts::MessageDraft>,
}

#[tauri::command]
pub async fn list_message_drafts(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<MessageDraftsView, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    let v = client.list_message_drafts(&session_id).await.map_err(|e| e.to_string())?;
    serde_json::from_value(v).map_err(|e| e.to_string())
}

/// The user's edit from the panel. `recipient` may be empty on a card with a
/// single variant; the daemon refuses to guess on a multi-recipient one.
#[tauri::command]
pub async fn set_draft_body(
    session_id: String,
    id: String,
    recipient: String,
    body: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.set_draft_body(&session_id, &id, &recipient, &body).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn set_draft_version(
    session_id: String,
    id: String,
    recipient: String,
    n: u32,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.set_draft_version(&session_id, &id, &recipient, n).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// `next` is `needs-you`/`ready`/`copied`. The panel sets `copied` when Copy is
/// actually pressed, which is the only evidence this app can ever have.
#[tauri::command]
pub async fn set_draft_state(
    session_id: String,
    id: String,
    next: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client.set_draft_state(&session_id, &id, &next).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Joe's click on Send: the daemon posts the shown version through the API broker. `client_msg_id` makes a
/// repeated press one post; `ticket` refuses a draft whose target changed under the hold.
#[tauri::command]
pub async fn send_message_draft(
    session_id: String,
    id: String,
    recipient: String,
    version: u32,
    ticket: String,
    client_msg_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client
        .call(
            "send_message_draft",
            serde_json::json!({"session_id": session_id, "id": id, "recipient": recipient, "version": version, "ticket": ticket, "client_msg_id": client_msg_id}),
        )
        .await
        .map_err(|e| e.to_string())
}

/// "Send after Claude checks": arms one wording for the chat's `checked` answer, or with `disarm` only forgets
/// the armed mark. Missing fields read as the daemon's own defaults.
#[tauri::command]
pub async fn arm_draft_send(
    session_id: String,
    id: String,
    recipient: Option<String>,
    version: Option<u32>,
    ticket: Option<String>,
    disarm: Option<bool>,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let client = state.client().await.ok_or_else(|| "daemon client not connected".to_string())?;
    client
        .call(
            "arm_draft_send",
            serde_json::json!({
                "session_id": session_id,
                "id": id,
                "recipient": recipient.unwrap_or_default(),
                "version": version.unwrap_or(0),
                "ticket": ticket.unwrap_or_default(),
                "disarm": disarm.unwrap_or(false),
            }),
        )
        .await
        .map_err(|e| e.to_string())
}
